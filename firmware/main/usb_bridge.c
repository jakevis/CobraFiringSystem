/*
 * USB host side: finds the 18R2 (a CDC-ACM device), runs the read-only
 * status session from docs/protocol/verified.md and keeps it alive.
 *
 * Tasks:
 *   usb_lib   - services the ESP-IDF USB Host Library.
 *   cobra     - opens the device, runs the session, watchdog.
 *   usb_scan  - diagnostics only: its own USB host client lists every
 *               enumerated device (cached descriptors, no bus traffic).
 *   (the CDC-ACM driver's own task calls rx_cb/event_cb below)
 *
 * Behind a hub: the 18R2 is opened by VID/PID at any address, retried every
 * OPEN_RETRY_MS whatever else enumerates. A root port power cycle resets the
 * hub and everything on it, so when a hub is on the bus the watchdog closes
 * and re-opens several times before it falls back to one.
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
#include "sdkconfig.h"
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
#define WALK_REPLY_MS      1500  /* no 0x45 this long after a 0x6C: the walk ends ("no reply") */
#define NOTICE_STATUS_MS   2000  /* at most one heartbeat-triggered status request this often */
#define AGE_EVERY_MS       1000  /* how often the module table is aged */

/* Module list timing (main/Kconfig.projbuild). */
#define REFRESH_WAIT_MS      ((uint32_t)CONFIG_BRIDGE_REFRESH_WAIT_MS)
#define WALK_MIN_INTERVAL_MS ((uint32_t)CONFIG_BRIDGE_WALK_MIN_INTERVAL_MS)
#define PERIODIC_REFRESH_MS  ((uint32_t)CONFIG_BRIDGE_PERIODIC_REFRESH_S * 1000u)
#define PORT_OFF_MS        1000  /* root port power-off time when re-enumerating */
#define OPEN_TIMEOUT_MS    1500  /* cdc_acm_host_open() polls the device list this long */
#define OPEN_RETRY_MS      2000  /* one open attempt this often while the 18R2 is not open */
#define POWER_CYCLE_AFTER_DIRECT 2   /* failed recoveries before a root port power cycle: no hub */
#define POWER_CYCLE_AFTER_HUB    5   /* ... and with a hub on the bus (it resets the whole hub) */
#define SCAN_EVERY_MS      2000  /* USB device table refresh */

/* -------------------------------------------------------- driver callbacks */

static StreamBufferHandle_t s_rx;           /* bytes from the CDC driver task */
static atomic_bool s_disconnected;
static atomic_uint_fast32_t s_rx_overflow;  /* bytes lost because the stream buffer was full */

static void set_err_name(char *dst, esp_err_t err)
{
    snprintf(dst, USB_ERR_NAME_LEN, "%s", esp_err_to_name(err));
}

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

/* Diagnostics only: the open loop does not depend on this (it polls by VID/PID). */
static void new_dev_cb(usb_device_handle_t dev)
{
    const usb_device_desc_t *d;
    uint16_t vid = 0, pid = 0;
    if (usb_host_get_device_descriptor(dev, &d) == ESP_OK && d) {
        vid = d->idVendor;
        pid = d->idProduct;
        ESP_LOGI(TAG, "USB device enumerated: VID 0x%04X PID 0x%04X", vid, pid);
    }
    bridge_state_t *st = bridge_state_lock();
    st->cdc_new_dev_cbs++;
    st->cdc_new_dev_vid = vid;
    st->cdc_new_dev_pid = pid;
    st->cdc_new_dev_t_ms = bridge_now_ms();
    bridge_state_unlock();
}

static void usb_lib_task(void *arg)
{
    for (;;) {
        uint32_t flags = 0;
        usb_host_lib_handle_events(portMAX_DELAY, &flags);
        if (flags) {
            bridge_state_t *st = bridge_state_lock();
            st->lib_flag_events++;
            st->lib_flags_seen |= flags;
            if (flags & USB_HOST_LIB_EVENT_FLAGS_NO_CLIENTS) st->lib_no_clients++;
            if (flags & USB_HOST_LIB_EVENT_FLAGS_ALL_FREE) st->lib_all_free++;
            bridge_state_unlock();
            ESP_LOGW(TAG, "USB host library event flags 0x%02" PRIX32, flags);
        }
        if (flags & USB_HOST_LIB_EVENT_FLAGS_NO_CLIENTS) usb_host_device_free_all();
    }
}

/* ------------------------------------------------ device table (diagnostics) */

static void scan_client_cb(const usb_host_client_event_msg_t *msg, void *arg)
{
    bridge_state_t *st = bridge_state_lock();
    if (msg->event == USB_HOST_CLIENT_EVENT_NEW_DEV) st->host_new_dev_events++;
    else if (msg->event == USB_HOST_CLIENT_EVENT_DEV_GONE) st->host_dev_gone_events++;
    bridge_state_unlock();
}

/* UTF-16LE string descriptor to printable ASCII ('?' for anything else). */
static void str_desc(char *dst, size_t cap, const usb_str_desc_t *sd)
{
    size_t k = 0;
    if (sd && sd->bLength >= 2) {
        size_t n = (size_t)(sd->bLength - 2) / 2;
        for (size_t i = 0; i < n && k + 1 < cap; i++) {
            uint16_t c = sd->wData[i];
            dst[k++] = c >= 0x20 && c < 0x7f ? (char)c : '?';
        }
    }
    dst[k] = 0;
}

/* Interface classes (alternate setting 0) of the active configuration, from the cached descriptor. */
static void iface_classes(usb_device_handle_t h, usb_dev_entry_t *e)
{
    const usb_config_desc_t *cfg;
    e->n_if = 0;
    if (usb_host_get_active_config_descriptor(h, &cfg) != ESP_OK || !cfg) return;
    const uint8_t *p = (const uint8_t *)cfg;
    size_t total = cfg->wTotalLength, off = 0;
    while (off + 2 <= total && p[off] >= 2) {
        if (p[off + 1] == USB_B_DESCRIPTOR_TYPE_INTERFACE && off + 6 <= total && p[off + 3] == 0) {
            if (e->n_if < USB_DEV_IFACES) e->if_class[e->n_if] = p[off + 5];
            if (e->n_if < 255) e->n_if++;
        }
        off += p[off];
    }
}

static void scan_devices(usb_host_client_handle_t client)
{
    uint8_t addrs[32];
    int listed = 0;
    esp_err_t lerr = usb_host_device_addr_list_fill(sizeof(addrs), addrs, &listed);
    if (lerr != ESP_OK) listed = 0;
    if (listed > (int)sizeof(addrs)) listed = (int)sizeof(addrs);

    static usb_dev_entry_t ents[USB_DEVS_MAX];
    usb_device_handle_t hdls[USB_DEVS_MAX] = { 0 };
    usb_device_handle_t parents[USB_DEVS_MAX] = { 0 };
    int n = listed < USB_DEVS_MAX ? listed : USB_DEVS_MAX;

    /* Open them all first so parent handles can be matched to addresses, then close them all. */
    for (int i = 0; i < n; i++) {
        usb_dev_entry_t *e = &ents[i];
        memset(e, 0, sizeof(*e));
        e->addr = addrs[i];
        esp_err_t err = usb_host_device_open(client, addrs[i], &hdls[i]);
        if (err != ESP_OK) {
            hdls[i] = NULL;
            set_err_name(e->err, err);
            continue;
        }
        const usb_device_desc_t *d;
        if (usb_host_get_device_descriptor(hdls[i], &d) == ESP_OK && d) {
            e->vid = d->idVendor;
            e->pid = d->idProduct;
            e->dev_class = d->bDeviceClass;
        }
        usb_device_info_t info;
        if (usb_host_device_info(hdls[i], &info) == ESP_OK) {
            e->speed = (uint8_t)info.speed;
            parents[i] = info.parent.dev_hdl;
            e->parent_port = info.parent.port_num;
            str_desc(e->manufacturer, sizeof(e->manufacturer), info.str_desc_manufacturer);
            str_desc(e->product, sizeof(e->product), info.str_desc_product);
        }
        iface_classes(hdls[i], e);
    }
    for (int i = 0; i < n; i++) {
        if (!hdls[i]) continue;
        ents[i].parent_addr = parents[i] ? 0xFF : 0;
        for (int j = 0; j < n && parents[i]; j++)
            if (hdls[j] == parents[i]) ents[i].parent_addr = ents[j].addr;
    }
    for (int i = 0; i < n; i++)
        if (hdls[i]) usb_host_device_close(client, hdls[i]);

    usb_host_lib_info_t li;
    bool have_li = usb_host_lib_info(&li) == ESP_OK;

    bridge_state_t *st = bridge_state_lock();
    st->usb_scan_t_ms = bridge_now_ms();
    st->usb_scans++;
    if (lerr != ESP_OK) set_err_name(st->usb_scan_err, lerr);
    else st->usb_scan_err[0] = 0;
    st->usb_dev_listed = (uint8_t)listed;
    st->usb_dev_n = (uint8_t)n;
    memcpy(st->usb_devs, ents, sizeof(ents[0]) * (size_t)n);
    st->lib_num_devices = have_li ? (int8_t)li.num_devices : -1;
    st->lib_num_clients = have_li ? (int8_t)li.num_clients : -1;
    bridge_state_unlock();
}

/*
 * Lists every enumerated device with its own client. Opening a device here only
 * takes a reference and reads descriptors cached at enumeration: no transfers,
 * no pipes (so no host channels), and the CDC session's own handle is untouched.
 */
static void scan_task(void *arg)
{
    const usb_host_client_config_t cfg = {
        .is_synchronous = false,
        .max_num_event_msg = 8,
        .async = { .client_event_callback = scan_client_cb, .callback_arg = NULL },
    };
    usb_host_client_handle_t client;
    esp_err_t err = usb_host_client_register(&cfg, &client);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "scanner client: %s", esp_err_to_name(err));
        set_err_name(bridge_state_lock()->usb_scan_err, err);
        bridge_state_unlock();
        vTaskDelete(NULL);
        return;
    }
    uint32_t last = bridge_now_ms() - SCAN_EVERY_MS;
    for (;;) {
        usb_host_client_handle_events(client, pdMS_TO_TICKS(100));
        if (bridge_now_ms() - last >= SCAN_EVERY_MS) {
            last = bridge_now_ms();
            scan_devices(client);
        }
    }
}

/* A hub is on the bus (the 18R2 behind one, or any hub in the latest scan). */
static bool hub_on_bus(void)
{
    bool hub = false;
    bridge_state_t *st = bridge_state_lock();
    for (int i = 0; i < st->usb_dev_n; i++) {
        const usb_dev_entry_t *e = &st->usb_devs[i];
        if (!e->err[0] && (e->dev_class == USB_CLASS_HUB || e->parent_addr != 0)) hub = true;
    }
    bridge_state_unlock();
    return hub;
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

    /* Module list: refresh at connect, wait, walk; then walk on heartbeats. */
    cobra_walk_t walk;
    uint32_t walk_sent_ms;       /* last 0x6C sent */
    uint32_t walk_started_ms;    /* for the heartbeat rate limit */
    bool first_walk_done;        /* heartbeat walks only start after the first walk */
    bool refresh_waiting;        /* 0x63 queued or sent; walk when walk_due_ms passes */
    bool refresh_sent;
    uint32_t walk_due_ms;
    uint32_t refresh_ms;         /* last 0x63 sent */
    uint32_t notice_status_ms;   /* last heartbeat-triggered status request */
    uint32_t aged_ms;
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
        /* A failed refresh still starts the wait: the walk after it works without one. */
        if (op == COBRA_TX_REFRESH) {
            s->refresh_sent = true;
            s->walk_due_ms = s->last_tx_ms + REFRESH_WAIT_MS;
        }
        return;
    }
    ESP_LOGI(TAG, "TX %s  (%s)", h, cobra_tx_name(op));
    bridge_state_lock()->tx_frames++;
    bridge_state_unlock();
    bridge_log_frame(true, frame, n);

    if (op == COBRA_TX_DEVINFO) s->devinfo_sent_ms = s->last_tx_ms;
    if (op == COBRA_TX_STATUS) s->status_sent_ms = s->last_tx_ms;
    if (op == COBRA_TX_MODULE) s->walk_sent_ms = s->last_tx_ms;
    if (op == COBRA_TX_REFRESH) {
        s->refresh_sent = true;
        s->refresh_ms = s->last_tx_ms;
        s->walk_due_ms = s->last_tx_ms + REFRESH_WAIT_MS;
        bridge_state_lock()->refresh_t_ms = s->last_tx_ms;
        bridge_state_unlock();
    }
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

static bool walking(const session_t *s)
{
    return cobra_walk_running(&s->walk);
}

static void start_walk(session_t *s, const char *why)
{
    cobra_walk_start(&s->walk);
    s->walk_sent_ms = s->walk_started_ms = bridge_now_ms();
    bridge_state_lock()->walk_running = true;
    bridge_state_unlock();
    ESP_LOGI(TAG, "module walk (%s)", why);
    request_module(s, s->walk.next_id);   /* 0xFFFF asks for the first record */
}

static void end_walk(session_t *s)
{
    s->first_walk_done = true;
    bridge_state_t *st = bridge_state_lock();
    st->walk_running = false;
    st->walk_t_ms = bridge_now_ms();
    st->walk_end = s->walk.state;
    st->walk_records = s->walk.n_records;
    st->walks++;
    uint8_t n = st->modules.n;
    uint32_t refused = st->modules.refused;
    bridge_state_unlock();
    ESP_LOGI(TAG, "module walk ended (%s): %u record(s) returned, %u in the table",
             cobra_walk_state_str(s->walk.state), s->walk.n_records, n);
    if (refused) ESP_LOGW(TAG, "module table full: %" PRIu32 " record(s) not stored", refused);
}

/* Refresh (0x63), then walk once REFRESH_WAIT_MS has passed since it was sent. */
static void request_refresh(session_t *s)
{
    if (s->refresh_waiting) return;
    s->refresh_waiting = true;
    s->refresh_sent = false;
    enqueue(s, COBRA_TX_REFRESH, NULL, 0);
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
    uint8_t ack[3];
    if (cobra_ack_payload(n, ack)) enqueue(s, COBRA_TX_ACK, ack, 3);   /* only 0/1 values, see cobra_proto.h */
    if (!s->devinfo_ok) return;          /* the connect sequence follows device info anyway */

    uint32_t now = bridge_now_ms();
    if (n->device && now - s->notice_status_ms >= NOTICE_STATUS_MS) {
        s->notice_status_ms = now;
        request_status(s);
    }
    /* Module byte non-zero (it reads 1 or 2): walk again, without a refresh, rate-limited. */
    if (n->module && s->first_walk_done && !walking(s) && !s->refresh_waiting &&
        now - s->walk_started_ms >= WALK_MIN_INTERVAL_MS)
        start_walk(s, "heartbeat module byte set");
    /* fired-cue flag: not handled in this milestone (0x42 retrieval is unknown) */
}

static void on_module(session_t *s, const uint8_t *f, size_t len)
{
    cobra_module_t m;
    if (!walking(s) || !cobra_decode_module(f, len, &m)) return;
    bridge_state_t *st = bridge_state_lock();
    cobra_walk_state_t ws = cobra_walk_reply(&s->walk, &st->modules, &m, bridge_now_ms());
    bridge_state_unlock();
    if (ws == COBRA_WALK_RUNNING) request_module(s, s->walk.next_id);   /* the record after this one */
    else end_walk(s);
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
            request_status(s);   /* connect: device info, status, refresh, wait, walk */
            request_refresh(s);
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

    if (walking(s) && !queued(s, COBRA_TX_MODULE) && now - s->walk_sent_ms >= WALK_REPLY_MS) {
        cobra_walk_no_reply(&s->walk);
        end_walk(s);
    }

    if (s->refresh_waiting && !s->refresh_sent && !queued(s, COBRA_TX_REFRESH))
        enqueue(s, COBRA_TX_REFRESH, NULL, 0);   /* dropped from a full queue: try again */

    if (s->refresh_waiting && s->refresh_sent && !walking(s) && (int32_t)(now - s->walk_due_ms) >= 0) {
        s->refresh_waiting = false;
        start_walk(s, "after refresh");
    }

#if CONFIG_BRIDGE_PERIODIC_REFRESH_S > 0
    if (s->first_walk_done && !s->refresh_waiting && !walking(s) && now - s->refresh_ms >= PERIODIC_REFRESH_MS) {
        ESP_LOGI(TAG, "periodic module refresh");
        request_refresh(s);
    }
#endif

    if (now - s->aged_ms >= AGE_EVERY_MS) {
        s->aged_ms = now;
        unsigned dropped = cobra_table_age(&bridge_state_lock()->modules, now);
        bridge_state_unlock();
        if (dropped)
            ESP_LOGW(TAG, "%u module record(s) dropped: not heard for %u s", dropped,
                     (unsigned)(COBRA_MODULE_DROP_MS / 1000));
    }
}

/* The module list belongs to one connection: cleared on every open and close. */
static void reset_modules(void)
{
    bridge_state_t *st = bridge_state_lock();
    cobra_table_clear(&st->modules);
    st->walk_running = false;
    st->walk_t_ms = 0;
    st->walk_end = COBRA_WALK_IDLE;
    st->walk_records = 0;
    st->walks = 0;
    st->refresh_t_ms = 0;
    bridge_state_unlock();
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
    bridge_state_lock()->root_power_cycles++;
    bridge_state_unlock();
    esp_err_t err = usb_host_lib_set_root_port_power(false);
    if (err != ESP_OK) ESP_LOGE(TAG, "root port power off: %s", esp_err_to_name(err));
    vTaskDelay(pdMS_TO_TICKS(PORT_OFF_MS));
    err = usb_host_lib_set_root_port_power(true);
    if (err != ESP_OK) ESP_LOGE(TAG, "root port power on: %s", esp_err_to_name(err));
}

static void note_open(esp_err_t err)
{
    bridge_state_t *st = bridge_state_lock();
    st->open_attempts++;
    if (err == ESP_OK) {
        st->open_fails_in_row = 0;
    } else {
        st->open_fails_in_row++;
        set_err_name(st->open_err, err);
        st->open_err_t_ms = bridge_now_ms();
    }
    bridge_state_unlock();
}

static void set_recover_failures(int n)
{
    bridge_state_lock()->recover_failures = (uint32_t)n;
    bridge_state_unlock();
}

/*
 * One more failed recovery (watchdog trip, or a failed re-open after one).
 * Returns true if it led to a root port power cycle. With a hub on the bus a
 * power cycle resets the hub and every device behind it, so it comes later.
 */
static bool recovery_failed(int *failures, const char *what)
{
    bool hub = hub_on_bus();
    int limit = hub ? POWER_CYCLE_AFTER_HUB : POWER_CYCLE_AFTER_DIRECT;
    (*failures)++;
    if (*failures >= limit) {
        bridge_log_event("%s; port power cycle (%d fails%s)", what, *failures, hub ? ", hub" : "");
        *failures = 0;
        set_recover_failures(0);
        reenumerate();
        return true;
    }
    bridge_log_event("%s; close and re-open (%d of %d%s)", what, *failures, limit, hub ? ", hub" : "");
    set_recover_failures(*failures);
    return false;
}

static void cobra_task(void *arg)
{
    static session_t s;   /* large; keep it off the stack */
    int failures = 0;     /* failed recoveries in a row; 0 = not recovering */

    ESP_ERROR_CHECK(cdc_acm_host_install(&(cdc_acm_host_driver_config_t){
        .driver_task_stack_size = 4096,
        .driver_task_priority = 10,
        .xCoreID = 0,
        .new_dev_cb = new_dev_cb,
    }));
    ESP_LOGI(TAG, "waiting for the 18R2 (%04X:%04X) at any address, directly or behind a hub", COBRA_VID, COBRA_PID);

    for (;;) {
        bridge_set_usb(USB_WAITING, 0, 0);
        memset(&s, 0, sizeof(s));

        /*
         * Only the 18R2, by VID/PID at any address, every OPEN_RETRY_MS. No
         * "any CDC-ACM device" fallback: behind a dock that would open the
         * dock's own devices (a CDC Ethernet adapter, say), spend host
         * channels on them and send them 0x61. Other devices show in the
         * page's USB device table instead.
         */
        uint32_t t0 = bridge_now_ms();
        esp_err_t err = open_device(&s, COBRA_VID, COBRA_PID, OPEN_TIMEOUT_MS);
        note_open(err);
        if (err != ESP_OK) {
            if (err != ESP_ERR_NOT_FOUND) ESP_LOGW(TAG, "open 18R2: %s", esp_err_to_name(err));
            if (failures) {
                char what[48];
                snprintf(what, sizeof(what), "re-open: %s", esp_err_to_name(err));
                if (recovery_failed(&failures, what)) continue;
            }
            uint32_t spent = bridge_now_ms() - t0;
            if (spent < OPEN_RETRY_MS) vTaskDelay(pdMS_TO_TICKS(OPEN_RETRY_MS - spent));
            continue;
        }

        ESP_LOGI(TAG, "opened COBRA 18R2 (%04X:%04X)", COBRA_VID, COBRA_PID);
        cdc_acm_host_desc_print(s.dev);
        setup_line(&s);

        reset_modules();
        bridge_state_t *st = bridge_state_lock();
        st->usb = USB_OPEN;
        st->vid = COBRA_VID;
        st->pid = COBRA_PID;
        st->opens++;
        st->open_t_ms = bridge_now_ms();
        bridge_state_unlock();
        bridge_log_event("opened %04X:%04X", COBRA_VID, COBRA_PID);

        s.opened_ms = bridge_now_ms();
        s.last_tx_ms = s.opened_ms - TX_GAP_MS;
        cobra_reader_init(&s.reader);
        enqueue(&s, COBRA_TX_DEVINFO, NULL, 0);

        session_end_t end = run_session(&s);
        bool heard = s.last_frame_ms != 0;
        close_device(&s);
        reset_modules();
        uint32_t lost = (uint32_t)atomic_exchange(&s_rx_overflow, 0);
        if (lost) ESP_LOGW(TAG, "%" PRIu32 " received byte(s) were lost (rx buffer full)", lost);

        if (end == END_DISCONNECTED) {
            bridge_log_event("device disconnected");
            failures = 0;
            set_recover_failures(0);
            continue;
        }

        /* Watchdog. A session that heard frames resets the count: this trip is the first. */
        bridge_state_lock()->watchdog_trips++;
        bridge_state_unlock();
        if (heard) failures = 0;
        char what[48];
        snprintf(what, sizeof(what), "watchdog: no valid frame for %d s", WATCHDOG_MS / 1000);
        recovery_failed(&failures, what);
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
    xTaskCreatePinnedToCore(scan_task, "usb_scan", 4096, NULL, 3, NULL, 0);
}
