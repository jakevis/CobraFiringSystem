/*
 * USB host side: finds the 18R2 (a CDC-ACM device), runs the read-only
 * status session from docs/protocol/verified.md and keeps it alive.
 *
 * Tasks:
 *   usb_lib   - services the ESP-IDF USB Host Library.
 *   cobra     - opens the device, runs the session, watchdog.
 *   (the CDC-ACM driver's own task calls rx_cb/event_cb below)
 *
 * The only code path that writes to the remote is bridge_transmit(), which
 * goes through cobra_build_tx() and therefore the compile-time policy table
 * in components/cobra_proto.
 */
#include "usb_bridge.h"

#include <inttypes.h>
#include <stdatomic.h>
#include <string.h>

#include "bridge_state.h"
#include "cobra_proto.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/stream_buffer.h"
#include "freertos/task.h"
#include "usb/cdc_acm_host.h"
#include "usb/usb_host.h"

static const char *TAG = "usb";

#define COBRA_VID 0x2504
#define COBRA_PID 0x0300

#define TX_GAP_MS          300   /* minimum time between transmissions */
#define TX_TIMEOUT_MS      200
#define IDLE_FLUSH_MS      250   /* line quiet this long: unfinished bytes are junk */
#define WATCHDOG_MS        5000  /* no valid frame this long while open: watchdog trips */
#define DEVINFO_RETRY_MS   2000
#define STATUS_RETRY_MS    500
#define STATUS_TRIES       4
#define WALK_STALL_MS      3000
#define WALK_RESTARTS      2
#define PORT_OFF_MS        1000  /* root port power-off time when re-enumerating */
#define OPEN_TIMEOUT_MS    1000

/* -------------------------------------------------------- driver callbacks */

static StreamBufferHandle_t s_rx;           /* bytes from the CDC driver task */
static atomic_bool s_disconnected;
static atomic_uint_fast32_t s_rx_overflow;  /* bytes lost because the stream buffer was full */
static atomic_uint_fast32_t s_last_vid_pid; /* VID << 16 | PID of the last enumerated device */

static bool rx_cb(const uint8_t *data, size_t len, void *arg)
{
    size_t sent = xStreamBufferSend(s_rx, data, len, 0);
    if (sent < len) atomic_fetch_add(&s_rx_overflow, len - sent);
    return true;
}

static void event_cb(const cdc_acm_host_dev_event_data_t *ev, void *ctx)
{
    switch (ev->type) {
    case CDC_ACM_HOST_DEVICE_DISCONNECTED:
        ESP_LOGW(TAG, "device disconnected");
        atomic_store(&s_disconnected, true);   /* the cobra task closes the handle */
        atomic_store(&s_last_vid_pid, 0);
        break;
    case CDC_ACM_HOST_ERROR:
        ESP_LOGE(TAG, "CDC-ACM error %d", ev->data.error);
        break;
    case CDC_ACM_HOST_SERIAL_STATE:
        ESP_LOGI(TAG, "serial state 0x%04X", ev->data.serial_state.val);
        break;
    default:
        break;
    }
}

static void new_dev_cb(usb_device_handle_t dev)
{
    const usb_device_desc_t *d;
    if (usb_host_get_device_descriptor(dev, &d) == ESP_OK) {
        ESP_LOGI(TAG, "USB device enumerated: VID 0x%04X PID 0x%04X", d->idVendor, d->idProduct);
        atomic_store(&s_last_vid_pid, (uint32_t)d->idVendor << 16 | d->idProduct);
    }
}

static void usb_lib_task(void *arg)
{
    for (;;) {
        uint32_t flags;
        usb_host_lib_handle_events(portMAX_DELAY, &flags);
        if (flags & USB_HOST_LIB_EVENT_FLAGS_NO_CLIENTS) usb_host_device_free_all();
    }
}

/* ------------------------------------------------------------- the session */

typedef struct {
    uint8_t op, len, payload[3];
} tx_item_t;

typedef struct {
    cdc_acm_dev_hdl_t dev;
    cobra_reader_t reader;
    uint32_t opened_ms, last_tx_ms, last_byte_ms, last_frame_ms;

    tx_item_t q[8];
    int qn;

    bool devinfo_ok;
    uint32_t devinfo_sent_ms;
    bool status_pending;
    int status_tries;
    uint32_t status_sent_ms;

    bool walking;
    int walk_restarts;
    uint32_t walk_sent_ms;
    uint8_t n_walk;
    cobra_module_t walk[MAX_MODULES];
} session_t;

static void hex(char *out, size_t cap, const uint8_t *b, size_t n)
{
    size_t k = 0;
    for (size_t i = 0; i < n && k + 4 <= cap; i++) k += (size_t)snprintf(out + k, cap - k, "%02x ", b[i]);
    if (k) out[k - 1] = 0; else if (cap) out[0] = 0;
}

/*
 * The single function that transmits to the remote. Refuses anything the
 * policy table does not allow, and enforces the minimum gap between sends.
 */
static void bridge_transmit(session_t *s, uint8_t op, const uint8_t *payload, size_t len)
{
    uint8_t frame[COBRA_MAX_TX];
    size_t n;
    cobra_tx_result_t r = cobra_build_tx(op, payload, len, frame, sizeof(frame), &n);
    if (r != COBRA_TX_OK) {
        ESP_LOGE(TAG, "REFUSED to send opcode 0x%02X (%u payload bytes): %s", op, (unsigned)len,
                 cobra_tx_result_str(r));
        bridge_state_lock()->tx_refused++;
        bridge_state_unlock();
        bridge_log_event("refused tx 0x%02X: %s", op, cobra_tx_result_str(r));
        return;
    }
    uint32_t since = bridge_now_ms() - s->last_tx_ms;
    if (since < TX_GAP_MS) vTaskDelay(pdMS_TO_TICKS(TX_GAP_MS - since));

    esp_err_t err = cdc_acm_host_data_tx_blocking(s->dev, frame, n, TX_TIMEOUT_MS);
    s->last_tx_ms = bridge_now_ms();
    char h[3 * COBRA_MAX_TX + 1];
    hex(h, sizeof(h), frame, n);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "TX %s failed: %s", h, esp_err_to_name(err));
        bridge_state_lock()->tx_errors++;
        bridge_state_unlock();
        return;
    }
    ESP_LOGI(TAG, "TX %s  (%s)", h, cobra_tx_name(op));
    bridge_state_lock()->tx_frames++;
    bridge_state_unlock();
    bridge_log_frame(true, frame, n);

    if (op == COBRA_TX_DEVINFO) s->devinfo_sent_ms = s->last_tx_ms;
    if (op == COBRA_TX_STATUS) s->status_sent_ms = s->last_tx_ms;
    if (op == COBRA_TX_MODULE) s->walk_sent_ms = s->last_tx_ms;
}

static bool queued(const session_t *s, uint8_t op)
{
    for (int i = 0; i < s->qn; i++)
        if (s->q[i].op == op) return true;
    return false;
}

/* Queue a transmission. front = send next (the pingback must follow its 0x41 directly). */
static void enqueue_at(session_t *s, bool front, uint8_t op, const uint8_t *payload, uint8_t len)
{
    for (int i = 0; i < s->qn; i++)      /* identical item already waiting */
        if (s->q[i].op == op && s->q[i].len == len && !memcmp(s->q[i].payload, payload, len)) return;
    if (s->qn == (int)(sizeof(s->q) / sizeof(s->q[0]))) {
        ESP_LOGW(TAG, "tx queue full, dropping 0x%02X", op);
        return;
    }
    if (front) memmove(s->q + 1, s->q, sizeof(s->q[0]) * (size_t)s->qn);
    tx_item_t *it = front ? &s->q[0] : &s->q[s->qn];
    s->qn++;
    it->op = op;
    it->len = len;
    if (len) memcpy(it->payload, payload, len);
}

static void enqueue(session_t *s, uint8_t op, const uint8_t *payload, uint8_t len)
{
    enqueue_at(s, false, op, payload, len);
}

static void request_module(session_t *s, uint16_t id)
{
    uint8_t p[2] = { (uint8_t)(id >> 8), (uint8_t)id };
    enqueue(s, COBRA_TX_MODULE, p, 2);
}

static void start_walk(session_t *s)
{
    s->walking = true;
    s->n_walk = 0;
    s->walk_sent_ms = bridge_now_ms();
    bridge_state_lock()->walk_running = true;
    bridge_state_unlock();
    request_module(s, COBRA_MODULE_END);   /* 0xFFFF asks for the first record */
}

static void end_walk(session_t *s, bool complete)
{
    s->walking = false;
    bridge_state_t *st = bridge_state_lock();
    st->walk_running = false;
    if (complete) {
        st->n_modules = s->n_walk;
        memcpy(st->modules, s->walk, sizeof(cobra_module_t) * s->n_walk);
        st->modules_t_ms = bridge_now_ms();
    }
    bridge_state_unlock();
    if (complete) {
        s->walk_restarts = 0;
        ESP_LOGI(TAG, "module walk complete: %u record(s)", s->n_walk);
    }
}

static void request_status(session_t *s)
{
    if (s->status_pending) return;
    s->status_pending = true;
    s->status_tries = 1;
    s->status_sent_ms = bridge_now_ms();
    enqueue(s, COBRA_TX_STATUS, NULL, 0);
}

static void on_notice(session_t *s, const cobra_notice_t *n)
{
    if (!(n->device || n->module || n->fired)) return;
    if (n->device > 1 || n->module > 1 || n->fired > 1) {
        ESP_LOGW(TAG, "0x30 flags %u %u %u are not 0/1; not acknowledging", n->device, n->module, n->fired);
        return;
    }
    uint8_t ack[3] = { n->device, n->module, n->fired };
    enqueue(s, COBRA_TX_ACK, ack, 3);
    if (!s->devinfo_ok) return;          /* full read follows device info anyway */
    if (n->device) request_status(s);
    if (n->module && !s->walking) start_walk(s);
    /* fired-cue flag: not handled in this milestone (0x42 retrieval is unknown) */
}

static void on_module(session_t *s, const uint8_t *f, size_t len)
{
    cobra_module_t m;
    if (!s->walking || !cobra_decode_module(f, len, &m)) return;
    if (m.id == COBRA_MODULE_END) {
        end_walk(s, true);
        return;
    }
    if (m.id != COBRA_MODULE_START) {
        for (int i = 0; i < s->n_walk; i++) {
            if (s->walk[i].id == m.id) {
                ESP_LOGW(TAG, "module walk: id 0x%04X repeated, stopping", m.id);
                end_walk(s, true);
                return;
            }
        }
        if (s->n_walk == MAX_MODULES) {
            ESP_LOGW(TAG, "module walk: %d-record limit reached, stopping", MAX_MODULES);
            end_walk(s, true);
            return;
        }
        s->walk[s->n_walk++] = m;
    }
    request_module(s, m.id);   /* ask for the record after this one */
}

static void on_frame(const uint8_t *f, size_t len, void *ctx)
{
    session_t *s = ctx;
    uint32_t now = bridge_now_ms();
    s->last_frame_ms = now;
    bridge_log_frame(false, f, len);

    char h[3 * 24 + 1];
    hex(h, sizeof(h), f, len < 24 ? len : 24);
    bool quiet_heartbeat = f[0] == COBRA_RX_NOTICE && len >= 7 && !(f[4] | f[5] | f[6]);
    if (quiet_heartbeat) ESP_LOGD(TAG, "RX %s  (%s)", h, cobra_rx_name(f[0]));
    else ESP_LOGI(TAG, "RX %s%s  (%s)", h, len > 24 ? " ..." : "", cobra_rx_name(f[0]));

    bridge_state_t *st = bridge_state_lock();
    st->rx_frames++;
    st->last_rx_ms = now;
    union {
        cobra_notice_t n;
        cobra_status_t s;
        cobra_devinfo_t d;
    } u;
    int kind = 0;
    switch (f[0]) {
    case COBRA_RX_NOTICE:
        st->rx_by_type_notice++;
        if (cobra_decode_notice(f, len, &u.n)) { st->have_notice = true; st->notice = u.n; kind = 1; }
        break;
    case COBRA_RX_STATUS:
        st->rx_by_type_status++;
        if (cobra_decode_status(f, len, &u.s)) {
            st->have_status = true; st->status = u.s; st->status_t_ms = now; kind = 2;
        }
        break;
    case COBRA_RX_DEVINFO:
        st->rx_by_type_devinfo++;
        if (cobra_decode_devinfo(f, len, &u.d)) { st->have_devinfo = true; st->devinfo = u.d; kind = 3; }
        break;
    case COBRA_RX_MODULE:
        st->rx_by_type_module++;
        kind = 4;
        break;
    default:
        st->rx_other++;
        break;
    }
    bridge_state_unlock();

    switch (kind) {
    case 1:
        on_notice(s, &u.n);
        break;
    case 2:
        s->status_pending = false;
        enqueue_at(s, true, COBRA_TX_PINGBACK, NULL, 0);   /* the app answers every 0x41 with 60 60 */
        break;
    case 3:
        if (!s->devinfo_ok) {
            s->devinfo_ok = true;
            ESP_LOGI(TAG, "remote: type %u, firmware %u.%u.%u%c", u.d.device_type, u.d.fw_major,
                     u.d.fw_minor, u.d.fw_rev, u.d.fw_sub >= 0x21 && u.d.fw_sub < 0x7f ? u.d.fw_sub : '?');
            request_status(s);
            if (!s->walking) start_walk(s);
        }
        break;
    case 4:
        on_module(s, f, len);
        break;
    }
}

/* Retries and stall handling. */
static void timers(session_t *s, uint32_t now)
{
    if (!s->devinfo_ok && !queued(s, COBRA_TX_DEVINFO) && now - s->devinfo_sent_ms >= DEVINFO_RETRY_MS)
        enqueue(s, COBRA_TX_DEVINFO, NULL, 0);

    if (s->status_pending && !queued(s, COBRA_TX_STATUS) && now - s->status_sent_ms >= STATUS_RETRY_MS) {
        if (s->status_tries >= STATUS_TRIES) {
            ESP_LOGW(TAG, "no 0x41 after %d requests, giving up until the next change notice", STATUS_TRIES);
            s->status_pending = false;
        } else {
            s->status_tries++;
            enqueue(s, COBRA_TX_STATUS, NULL, 0);
        }
    }

    if (s->walking && !queued(s, COBRA_TX_MODULE) && now - s->walk_sent_ms >= WALK_STALL_MS) {
        end_walk(s, false);
        if (s->walk_restarts++ < WALK_RESTARTS) {
            ESP_LOGW(TAG, "module walk stalled, restarting");
            start_walk(s);
        } else {
            ESP_LOGW(TAG, "module walk stalled %d times, waiting for the next change notice", WALK_RESTARTS + 1);
        }
    }
}

typedef enum { END_DISCONNECTED, END_WATCHDOG } session_end_t;

static session_end_t run_session(session_t *s)
{
    uint8_t buf[128];
    for (;;) {
        if (atomic_load(&s_disconnected)) return END_DISCONNECTED;

        size_t n = xStreamBufferReceive(s_rx, buf, sizeof(buf), pdMS_TO_TICKS(20));
        uint32_t now = bridge_now_ms();
        uint32_t junk_before = s->reader.junk;
        if (n) {
            s->last_byte_ms = now;
            cobra_reader_feed(&s->reader, buf, n, on_frame, s);
        } else if (s->reader.len && now - s->last_byte_ms >= IDLE_FLUSH_MS) {
            cobra_reader_flush(&s->reader, on_frame, s);
        }
        if (s->reader.junk != junk_before) {
            ESP_LOGW(TAG, "discarded %" PRIu32 " unframed byte(s)", s->reader.junk - junk_before);
            bridge_state_lock()->rx_junk_bytes += s->reader.junk - junk_before;
            bridge_state_unlock();
        }

        now = bridge_now_ms();
        timers(s, now);
        if (s->qn && now - s->last_tx_ms >= TX_GAP_MS) {
            tx_item_t it = s->q[0];
            memmove(s->q, s->q + 1, sizeof(s->q[0]) * (size_t)--s->qn);
            bridge_transmit(s, it.op, it.payload, it.len);
        }

        uint32_t since = bridge_now_ms() - (s->last_frame_ms ? s->last_frame_ms : s->opened_ms);
        if (since >= WATCHDOG_MS) return END_WATCHDOG;
    }
}

/* ------------------------------------------------------------ open / close */

static esp_err_t open_device(session_t *s, uint16_t vid, uint16_t pid, uint32_t timeout_ms)
{
    const cdc_acm_host_open_config_t cfg = {
        .vid = vid,
        .pid = pid,
        .interface_idx = 0,
        .dev_addr = CDC_HOST_ANY_DEV_ADDR,
        .connection_timeout_ms = timeout_ms,
        .out_buffer_size = 64,
        .in_buffer_size = 0,          /* endpoint max packet size */
        .event_cb = event_cb,
        .data_cb = rx_cb,
        .user_arg = NULL,
    };
    atomic_store(&s_disconnected, false);
    xStreamBufferReset(s_rx);
    return cdc_acm_host_open(&cfg, &s->dev);
}

static void setup_line(session_t *s)
{
    const cdc_acm_line_coding_t lc = {
        .dwDTERate = 115200, .bCharFormat = 0 /* 1 stop bit */, .bParityType = 0, .bDataBits = 8,
    };
    esp_err_t err = cdc_acm_host_line_coding_set(s->dev, &lc);
    if (err != ESP_OK) ESP_LOGW(TAG, "set line coding failed: %s (continuing)", esp_err_to_name(err));
    err = cdc_acm_host_set_control_line_state(s->dev, true, true);
    if (err != ESP_OK) ESP_LOGW(TAG, "set DTR/RTS failed: %s (continuing)", esp_err_to_name(err));
}

static void close_device(session_t *s)
{
    if (!s->dev) return;
    esp_err_t err = cdc_acm_host_close(s->dev);
    if (err != ESP_OK) ESP_LOGW(TAG, "close: %s", esp_err_to_name(err));
    s->dev = NULL;
}

/*
 * Re-enumeration: power the root port off and on through the USB Host
 * Library. On the ESP32-S3 this is a logical port power state in the USB
 * controller; it disconnects the device and enumerates it again (bus reset),
 * but it does NOT remove 5 V from VBUS, because the board has no VBUS switch
 * the controller drives. Cutting VBUS needs external hardware (README).
 */
static void reenumerate(void)
{
    bridge_set_usb(USB_REENUMERATING, 0, 0);
    esp_err_t err = usb_host_lib_set_root_port_power(false);
    if (err != ESP_OK) ESP_LOGE(TAG, "root port power off: %s", esp_err_to_name(err));
    vTaskDelay(pdMS_TO_TICKS(PORT_OFF_MS));
    err = usb_host_lib_set_root_port_power(true);
    if (err != ESP_OK) ESP_LOGE(TAG, "root port power on: %s", esp_err_to_name(err));
}

static void cobra_task(void *arg)
{
    static session_t s;   /* large; keep it off the stack */
    int silent_trips = 0; /* watchdog trips in a row with no valid frame between them */
    bool reopen = false;  /* watchdog asked to re-open the same device */

    ESP_ERROR_CHECK(cdc_acm_host_install(&(cdc_acm_host_driver_config_t){
        .driver_task_stack_size = 4096,
        .driver_task_priority = 10,
        .xCoreID = 0,
        .new_dev_cb = new_dev_cb,
    }));

    for (;;) {
        bridge_set_usb(USB_WAITING, 0, 0);
        memset(&s, 0, sizeof(s));
        if (!reopen) ESP_LOGI(TAG, "waiting for a CDC-ACM device (18R2 is %04X:%04X)", COBRA_VID, COBRA_PID);

        /* The 18R2 first; failing that, any CDC-ACM device (its VID/PID is logged and shown). */
        uint16_t vid = COBRA_VID, pid = COBRA_PID;
        esp_err_t err = open_device(&s, COBRA_VID, COBRA_PID, OPEN_TIMEOUT_MS);
        if (err != ESP_OK) {
            err = open_device(&s, CDC_HOST_ANY_VID, CDC_HOST_ANY_PID, 100);
            if (err == ESP_OK) {
                /* VID/PID come from new_dev_cb, which runs in the driver task; give it a moment. */
                for (int i = 0; i < 10 && !atomic_load(&s_last_vid_pid); i++) vTaskDelay(pdMS_TO_TICKS(20));
                uint32_t vp = atomic_load(&s_last_vid_pid);
                vid = (uint16_t)(vp >> 16);
                pid = (uint16_t)vp;
            }
        }
        if (err != ESP_OK) {
            if (reopen) {
                bridge_log_event("re-open after watchdog failed (%s); re-enumerating", esp_err_to_name(err));
                reopen = false;
                silent_trips = 0;
                reenumerate();
            }
            continue;   /* open already waited */
        }
        reopen = false;

        if (vid == COBRA_VID && pid == COBRA_PID) ESP_LOGI(TAG, "opened COBRA 18R2 (%04X:%04X)", vid, pid);
        else ESP_LOGW(TAG, "opened a CDC-ACM device that is not an 18R2: %04X:%04X (0000 = unknown)", vid, pid);
        cdc_acm_host_desc_print(s.dev);
        setup_line(&s);

        bridge_state_t *st = bridge_state_lock();
        st->usb = USB_OPEN;
        st->vid = vid;
        st->pid = pid;
        st->opens++;
        bridge_state_unlock();
        bridge_log_event("opened %04X:%04X", vid, pid);

        s.opened_ms = bridge_now_ms();
        s.last_tx_ms = s.opened_ms - TX_GAP_MS;
        cobra_reader_init(&s.reader);
        enqueue(&s, COBRA_TX_DEVINFO, NULL, 0);

        session_end_t end = run_session(&s);
        bool heard = s.last_frame_ms != 0;
        close_device(&s);
        uint32_t lost = (uint32_t)atomic_exchange(&s_rx_overflow, 0);
        if (lost) ESP_LOGW(TAG, "%" PRIu32 " received byte(s) were lost (rx buffer full)", lost);

        if (end == END_DISCONNECTED) {
            bridge_log_event("device disconnected");
            silent_trips = 0;
            continue;
        }

        /* Watchdog. */
        bridge_state_lock()->watchdog_trips++;
        bridge_state_unlock();
        silent_trips = heard ? 1 : silent_trips + 1;
        if (silent_trips == 1) {
            bridge_log_event("watchdog: no valid frame for %d s; closing and re-opening", WATCHDOG_MS / 1000);
            reopen = true;
        } else {
            bridge_log_event("watchdog: still silent after re-open; re-enumerating (port power cycle)");
            silent_trips = 0;
            reenumerate();
        }
    }
}

void usb_bridge_start(void)
{
    s_rx = xStreamBufferCreate(2048, 1);
    configASSERT(s_rx);

    const usb_host_config_t host_cfg = {
        .skip_phy_setup = false,
        .intr_flags = ESP_INTR_FLAG_LEVEL1,
    };
    ESP_ERROR_CHECK(usb_host_install(&host_cfg));
    xTaskCreatePinnedToCore(usb_lib_task, "usb_lib", 4096, NULL, 20, NULL, 0);
    xTaskCreatePinnedToCore(cobra_task, "cobra", 6144, NULL, 5, NULL, 1);
}
