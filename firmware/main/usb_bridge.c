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
 * OPEN_RETRY_MS whatever else enumerates.
 *
 * Recovery: the root port starts unpowered at every boot and is held off for
 * PORT_OFF_MS (covers crashes and resets). A session that goes silent
 * (watchdog) or whose write fails ends at once and the root port is power
 * cycled (off PORT_OFF_MS), with no close/re-open steps in between (they did
 * not help on the bench). Further cycles in the same recovery wait
 * CYCLE_BACKOFF_MS; after each one the hub gets SETTLE_MS to enumerate.
 * usb_bridge_shutdown() takes the link down cleanly before a planned restart.
 *
 * The only code path that writes to the remote is bridge_transmit(), which
 * goes through cobra_build_tx_auth() and therefore the compile-time policy
 * table in components/cobra_proto. The session's own queue only ever passes
 * COBRA_TX_AUTH_NONE (read-only messages). The bench control path
 * (control_*() below) takes one request at a time from control_slot.c and is
 * the only caller that passes COBRA_TX_AUTH_SETTINGS or COBRA_TX_AUTH_FIRING
 * (each command its own flag, ctl_cmd_auth()). Firing messages are sent as
 * requested: no armed check here (what the remote does is under test). The
 * remote cannot be armed over USB, so a person at the remote always arms.
 *
 * Fired cues: 0x6D walks (from 0xFF, feeding back each returned channel) run
 * on a 0x30 with the fired byte set, 1 s after a fire / step / play /
 * alternate command, and on {"cmd":"fired_walk"}; 0x42 replies are merged
 * into the fired table. Scripts: read once after the first module walk and on
 * {"cmd":"scripts"} (0x48 index, 0x49 events, 0x50 group names, as
 * tools/probe.py walk_scripts), never while a control request is in flight.
 * 0x6B is sent with a 1-byte channel below remote firmware 7.0 (verified on
 * 6.1.9), BE16 from 7.0 (assumed; cobra_fired_request()).
 *
 * Script progress: while a script plays the remote sends 0x46 about every
 * 100 ms by itself. Each one updates bridge_state.show and is counted, but
 * at most one a second goes into the 50-frame log (it would flush everything
 * else out); the start and end of a run go to the event log.
 */
#include "usb_bridge.h"

#include <inttypes.h>
#include <stdatomic.h>
#include <string.h>

#include "bridge_state.h"
#include "cobra_proto.h"
#include "control.h"
#include "control_slot.h"
#include "esp_log.h"
#include "sdkconfig.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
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
#define POST_WALK_MS       600   /* after a firing-class control send: module walk this long after it */
#define POST_FIRED_MS      1000  /* after a fire / step / play / alternate send: fired-cue walk this long after it */
#define FIRED_REPLY_MS     1500  /* no 0x42 this long after a 0x6D: the fired walk ends ("no reply") */
#define FIRED_WALK_MAX     20    /* 0x42 replies per fired walk */
#define FIRED_NOTICE_MS    3000  /* at most one heartbeat-triggered fired read round this often */
#define FIRED_POLL_MS      5000  /* fired-cue read round (0x6B per channel) this often while idle ... */
#define FIRED_POLL_SHOW_MS 2000  /* ... and this often while a script runs */
#define FIRED_READ_MS      1500  /* no 0x42 this long after a 0x6B: go on with the next channel */
#define FIRED_POLL_CH      COBRA_SHOT_CHANNELS   /* channels read per round */
#define SCRIPT_SRC_MS      5000  /* a cue first seen in a read within this long of a 0x46: source "script" */
#define PLAY_BASELINE_MS   5000  /* first 0x46 within this long of our play: the run started at the play's row */
#define SCRIPT_REPLY_MS    2000  /* script read: no reply this long, ask again ... */
#define SCRIPT_TRIES       2     /* ... this many times in all, then stop */
#define SCRIPT_INDEX_MAX   32    /* 0x44 replies per index walk (loop guard; COBRA_SCRIPTS_MAX are kept) */
#define CLEAR_REREAD_MS    10000 /* after clear_scripts: read the scripts again this long after */
#define REBOOT_GRACE_MS    30000 /* after 0x24: a silent or failed link is the reboot, not a fault */
#define PROGRESS_LOG_MS    1000  /* at most one 0x46 into the frame log this often */

/* After a firing-class control send: status requests (0x66) this long after it. */
static const uint32_t POST_STATUS_MS[] = { 300, 1500 };
#define POST_STATUS_N (sizeof(POST_STATUS_MS) / sizeof(POST_STATUS_MS[0]))

/* Module list timing (main/Kconfig.projbuild). */
#define REFRESH_WAIT_MS      ((uint32_t)CONFIG_BRIDGE_REFRESH_WAIT_MS)
#define WALK_MIN_INTERVAL_MS ((uint32_t)CONFIG_BRIDGE_WALK_MIN_INTERVAL_MS)
#define PERIODIC_REFRESH_MS  ((uint32_t)CONFIG_BRIDGE_PERIODIC_REFRESH_S * 1000u)
#define PORT_OFF_MS        ((uint32_t)CONFIG_BRIDGE_USB_PORT_OFF_MS)   /* root port off: boot, cycle, shutdown */
#define SETTLE_MS          3000  /* after a recovery power-on: hub + devices enumerate before the next open */
#define REAPPEAR_MS        20000 /* recovering and the 18R2 not back this long after a cycle: cycle again */
#define SHUTDOWN_ACK_MS    2000  /* usb_bridge_shutdown(): wait this long for the cobra task */
#define OPEN_TIMEOUT_MS    1500  /* cdc_acm_host_open() polls the device list this long */
#define OPEN_RETRY_MS      2000  /* one open attempt this often while the 18R2 is not open */
#define SCAN_EVERY_MS      2000  /* USB device table refresh */

/* Minimum time from one recovery power cycle to the next, by cycles so far (last entry repeats). */
static const uint32_t CYCLE_BACKOFF_MS[] = { 5000, 10000, 20000, 30000 };

/* -------------------------------------------------------- driver callbacks */

static StreamBufferHandle_t s_rx;           /* bytes from the CDC driver task */
static atomic_bool s_disconnected;
static atomic_bool s_shutdown_req;          /* usb_bridge_shutdown() asked the cobra task to stop */
static SemaphoreHandle_t s_shutdown_done;   /* given by the cobra task once the port is off */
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

/* ---------------------------------------------------------------- recovery */

/* Cobra task only (on_frame runs in it too). */
static struct {
    int cycles;           /* root port power cycles in this recovery, 0 = not recovering */
    uint32_t cycle_ms;    /* when the last one ended (port back on) */
} s_rec;

static uint32_t cycle_backoff_ms(int cycles)
{
    size_t n = sizeof(CYCLE_BACKOFF_MS) / sizeof(CYCLE_BACKOFF_MS[0]);
    size_t i = cycles <= 1 ? 0 : (size_t)(cycles - 1);
    return CYCLE_BACKOFF_MS[i < n ? i : n - 1];
}

static void publish_recovery(void)
{
    bridge_state_t *st = bridge_state_lock();
    st->recover_cycles = (uint32_t)s_rec.cycles;
    st->recover_cycle_t_ms = s_rec.cycles ? s_rec.cycle_ms : 0;
    st->recover_next_ms = s_rec.cycles ? s_rec.cycle_ms + cycle_backoff_ms(s_rec.cycles) : 0;
    bridge_state_unlock();
}

/* ------------------------------------------------------------- the session */

typedef struct {
    uint8_t op, len, payload[3];
} tx_item_t;

typedef enum { SC_IDLE, SC_INDEX, SC_EVENTS, SC_GROUPS } script_phase_t;

typedef struct {
    cdc_acm_dev_hdl_t dev;
    cobra_reader_t reader;
    cobra_assembler_t asm_;      /* joins multi-fragment 0x42 / 0x44 / 0x50 / 0x65 replies */
    uint32_t opened_ms, last_tx_ms, last_byte_ms, last_frame_ms;
    esp_err_t tx_err;            /* a USB write failed: the session is broken (ends at once) */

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

    uint8_t last_fired;          /* 0x30 fired byte last seen (changes go to the event log) */

    /* Script progress (0x46). */
    bool prog_running;           /* a run is in progress (a 0x46 within SHOW_RUNNING_MS) */
    uint32_t prog_ms;            /* last 0x46 */
    uint32_t prog_logged_ms;     /* last 0x46 put in the frame log, 0 = none yet */
    uint32_t play_ms;            /* last play (0x78 / 0x68) sent */
    uint16_t play_row;           /* its row (0 for 0x68) */
    bool prog_have_next;         /* prog_next is set for this run */
    uint16_t prog_next;          /* script events below this index are marked fired (this run) */

    /* Fired-cue read rounds: 0x6B for each channel that has a module (and each channel in the session's
       record), one at a time. The remote's record is the truth for "fired this session". */
    bool fp_round;               /* a round is in progress */
    bool fp_due;                 /* start a round as soon as nothing else is running */
    uint32_t fp_round_ms;        /* when the last round started */
    uint8_t fp_n, fp_i;          /* channels in this round, next to read */
    uint16_t fp_ch[FIRED_POLL_CH];
    bool fp_waiting;             /* a 0x6B is out */
    uint16_t fp_channel;
    uint32_t fp_sent_ms;

    /* Bench control: one request at a time, taken from control_slot. */
    bool ctl_active;
    ctl_request_t ctl_req;
    ctl_result_t ctl_res;
    uint8_t ctl_payload[5];
    size_t ctl_len;
    unsigned ctl_sends_total;
    uint32_t ctl_next_ms;
    /* Follow-up reads after a firing-class send, timed from post_t0_ms. */
    uint32_t post_t0_ms;
    uint8_t post_status_done;    /* POST_STATUS_MS entries done; POST_STATUS_N = none pending */
    bool post_walk;              /* a module walk is still to start */
    bool post_fired;             /* a fired-cue walk is still to start (POST_FIRED_MS) */

    /* Fired-cue walk (0x6D from 0xFF, feeding back each channel). */
    bool fw_running;
    uint8_t fw_replies;
    uint16_t fw_last_channel;
    uint32_t fw_sent_ms, fw_started_ms;

    /* Script read: index (0x48), then per script events (0x49) and group names (0x50). */
    script_phase_t sc_phase;
    bool sc_want;                /* a read is to start at sc_due_ms */
    uint32_t sc_due_ms;
    bool sc_need_send;           /* sc_op/sc_p are to be sent (held while a control request runs) */
    uint8_t sc_op, sc_p[3], sc_len;
    uint32_t sc_sent_ms;
    uint8_t sc_tries;
    uint8_t sc_slot;             /* script being read (store slot) */
    uint8_t sc_index_replies;
    uint16_t sc_got;             /* events read for this script */
    uint16_t sc_last_index;
    uint8_t sc_group;            /* group asked (1-based) */
} session_t;

static uint32_t s_reboot_ms;     /* last 0x24 sent, 0 = never (survives the session) */
static bool s_remote_gone;       /* the remote dropped off USB (or rebooted): clear "fired this session" at the next open */

static void shots_clear(const char *why)
{
    bridge_state_t *st = bridge_state_lock();
    cobra_shots_clear(&st->shots);
    st->shots_cleared_ms = bridge_now_ms();
    snprintf(st->shots_cleared, sizeof(st->shots_cleared), "%s", why);
    bridge_state_unlock();
}

static void hex(char *out, size_t cap, const uint8_t *b, size_t n)
{
    size_t k = 0;
    for (size_t i = 0; i < n && k + 4 <= cap; i++) k += (size_t)snprintf(out + k, cap - k, "%02x ", b[i]);
    if (k) out[k - 1] = 0; else if (cap) out[0] = 0;
}

typedef struct {
    cobra_tx_result_t r;          /* policy result */
    esp_err_t err;                /* USB write result (when r == COBRA_TX_OK) */
    uint8_t frame[COBRA_MAX_TX];
    size_t n;
} tx_report_t;

/*
 * The single function that transmits to the remote. Refuses anything the
 * policy table does not allow, and enforces the minimum gap between sends.
 * flags is COBRA_TX_AUTH_NONE except from the settings control path.
 * Returns true if the frame was written; rep (may be NULL) gets the details.
 */
static bool bridge_transmit(session_t *s, uint8_t op, const uint8_t *payload, size_t len, unsigned flags,
                            tx_report_t *rep)
{
    tx_report_t local;
    if (!rep) rep = &local;
    uint8_t *frame = rep->frame;
    size_t n;
    cobra_tx_result_t r = cobra_build_tx_auth(op, payload, len, flags, frame, sizeof(rep->frame), &n);
    rep->r = r;
    rep->err = ESP_OK;
    rep->n = n;
    if (r != COBRA_TX_OK) {
        ESP_LOGE(TAG, "REFUSED to send opcode 0x%02X (%u payload bytes): %s", op, (unsigned)len,
                 cobra_tx_result_str(r));
        bridge_state_lock()->tx_refused++;
        bridge_state_unlock();
        bridge_log_event("refused tx 0x%02X: %s", op, cobra_tx_result_str(r));
        return false;
    }
    uint32_t since = bridge_now_ms() - s->last_tx_ms;
    if (since < TX_GAP_MS) vTaskDelay(pdMS_TO_TICKS(TX_GAP_MS - since));

    esp_err_t err = cdc_acm_host_data_tx_blocking(s->dev, frame, n, TX_TIMEOUT_MS);
    rep->err = err;
    s->last_tx_ms = bridge_now_ms();
    char h[3 * COBRA_MAX_TX + 1];
    hex(h, sizeof(h), frame, n);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "TX %s failed: %s", h, esp_err_to_name(err));
        bridge_state_lock()->tx_errors++;
        bridge_state_unlock();
        s->tx_err = err;   /* run_session() ends the session: no more writes to a dead link */
        /* A failed refresh still starts the wait: the walk after it works without one. */
        if (op == COBRA_TX_REFRESH) {
            s->refresh_sent = true;
            s->walk_due_ms = s->last_tx_ms + REFRESH_WAIT_MS;
        }
        return false;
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
    return true;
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

/* Drop every waiting item with this opcode. */
static void unqueue(session_t *s, uint8_t op)
{
    int k = 0;
    for (int i = 0; i < s->qn; i++)
        if (s->q[i].op != op) s->q[k++] = s->q[i];
    s->qn = k;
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

static void script_read_schedule(session_t *s, uint32_t delay_ms)
{
    s->sc_want = true;
    s->sc_due_ms = bridge_now_ms() + delay_ms;
}

static void end_walk(session_t *s)
{
    if (!s->first_walk_done) script_read_schedule(s, 0);   /* connect: scripts after the first module walk */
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

/* ------------------------------------------------------ fired-cue walk */

static void fired_walk_end(session_t *s, const char *why)
{
    s->fw_running = false;
    bridge_state_t *st = bridge_state_lock();
    st->fired_walk_running = false;
    st->fired_walk_t_ms = bridge_now_ms();
    st->fired_walk_replies = s->fw_replies;
    snprintf(st->fired_walk_end, sizeof(st->fired_walk_end), "%s", why);
    uint8_t n = st->fired.n;
    bridge_state_unlock();
    ESP_LOGI(TAG, "fired walk ended (%s): %u repl%s, %u channel(s) in the table", why, s->fw_replies,
             s->fw_replies == 1 ? "y" : "ies", n);
}

/* already_sent: the control path sent the first 0x6D FF itself. */
static void fired_walk_start(session_t *s, const char *why, bool already_sent)
{
    if (s->fw_running) return;
    s->fw_running = true;
    s->fw_replies = 0;
    s->fw_last_channel = 0xFFFF;
    s->fw_sent_ms = s->fw_started_ms = bridge_now_ms();
    bridge_state_lock()->fired_walk_running = true;
    bridge_state_unlock();
    ESP_LOGI(TAG, "fired walk (%s)", why);
    if (!already_sent) {
        uint8_t first = 0xFF;
        enqueue(s, COBRA_TX_FIRED_NEXT, &first, 1);
    }
}

static void on_fired(session_t *s, const cobra_msg_t *m)
{
    cobra_fired_t f;
    if (!cobra_decode_fired(m, &f)) {
        bridge_log_event("0x42 not decoded (%u data bytes)", (unsigned)m->len);
        if (s->fw_running) fired_walk_end(s, "bad reply");
        return;
    }
    if (!f.end) {
        uint32_t now = bridge_now_ms();
        bridge_state_t *st = bridge_state_lock();
        uint32_t before = 0, before_last = 0;
        for (unsigned i = 0; i < st->fired.n && i < COBRA_FIRED_MAX; i++)
            if (st->fired.e[i].channel == f.channel) {
                before = st->fired.e[i].fired;
                before_last = st->fired.e[i].last;
            }
        cobra_fired_merge(&st->fired, &f, now);
        /* New cues in the remote's record: "script" while a script runs (or just ran), else "remote". */
        bool show = st->show.count && now - st->show.t_ms < SCRIPT_SRC_MS;
        cobra_shots_read(&st->shots, f.channel, f.fired, show ? COBRA_SHOT_SCRIPT : COBRA_SHOT_REMOTE, now);
        bridge_state_unlock();
        /* The remote's record changed: the raw reply goes to the event log too. */
        if (f.fired != before || f.last != before_last) {
            char raw[3 * 16 + 1];
            hex(raw, sizeof(raw), m->data, m->len < 16 ? m->len : 16);
            bridge_log_event("0x42 channel %u fired 0x%05" PRIX32 " last 0x%05" PRIX32 ", data %s", f.channel,
                             f.fired, f.last, raw);
        }
    }
    if (s->fp_waiting && (f.end || f.channel == s->fp_channel)) s->fp_waiting = false;
    if (!s->fw_running) return;
    s->fw_replies++;
    if (f.end) fired_walk_end(s, "end marker");
    else if (f.channel == s->fw_last_channel) fired_walk_end(s, "repeat");
    else if (s->fw_replies >= FIRED_WALK_MAX) fired_walk_end(s, "20 replies");
    else {
        s->fw_last_channel = f.channel;
        uint8_t ch = (uint8_t)f.channel;   /* 0x6D takes one byte: channels are 0-199 */
        s->fw_sent_ms = bridge_now_ms();
        enqueue(s, COBRA_TX_FIRED_NEXT, &ch, 1);
    }
}

/* ------------------------------------------------- fired-cue read rounds */

/* Start a round now: the channels that have a module, then any other channel in the session's record. */
static void fired_poll_start(session_t *s, uint32_t now)
{
    s->fp_due = false;
    s->fp_round = true;
    s->fp_round_ms = now;
    s->fp_n = s->fp_i = 0;
    s->fp_waiting = false;
    bridge_state_t *st = bridge_state_lock();
    for (unsigned i = 0; i < st->modules.n && i < COBRA_TABLE_MAX; i++) {
        uint16_t ch = st->modules.e[i].rec.channel;
        bool seen = ch > COBRA_SET_CHANNEL_MAX;
        for (unsigned k = 0; k < s->fp_n && !seen; k++) seen = s->fp_ch[k] == ch;
        if (!seen && s->fp_n < FIRED_POLL_CH) s->fp_ch[s->fp_n++] = ch;
    }
    for (unsigned i = 0; i < st->shots.n && i < COBRA_SHOT_CHANNELS; i++) {
        uint16_t ch = st->shots.ch[i].channel;
        bool seen = ch > COBRA_SET_CHANNEL_MAX;
        for (unsigned k = 0; k < s->fp_n && !seen; k++) seen = s->fp_ch[k] == ch;
        if (!seen && s->fp_n < FIRED_POLL_CH) s->fp_ch[s->fp_n++] = ch;
    }
    bridge_state_unlock();
    if (!s->fp_n) s->fp_round = false;
}

/* Called every loop: start rounds when due, send one 0x6B at a time. Holds off while anything else talks. */
static void fired_poll(session_t *s, uint32_t now, bool busy)
{
    if (!s->devinfo_ok || !s->first_walk_done) return;
    if (s->fp_waiting) {
        if (!queued(s, COBRA_TX_FIRED) && now - s->fp_sent_ms >= FIRED_READ_MS) s->fp_waiting = false;   /* no reply */
        return;
    }
    if (busy) return;
    if (!s->fp_round) {
        bridge_state_t *st = bridge_state_lock();
        bool show = show_running(&st->show, now);
        bridge_state_unlock();
        if (s->fp_due || now - s->fp_round_ms >= (show ? FIRED_POLL_SHOW_MS : FIRED_POLL_MS))
            fired_poll_start(s, now);
        if (!s->fp_round) return;
    }
    if (s->fp_i >= s->fp_n) {
        s->fp_round = false;
        return;
    }
    bridge_state_t *st = bridge_state_lock();
    cobra_devinfo_t d = st->devinfo;
    bool have = st->have_devinfo;
    st->fired_reads++;
    bridge_state_unlock();
    uint8_t p[2];
    s->fp_channel = s->fp_ch[s->fp_i++];
    size_t n = cobra_fired_request(s->fp_channel, have ? &d : NULL, p);
    s->fp_waiting = true;
    s->fp_sent_ms = now;
    enqueue(s, COBRA_TX_FIRED, p, (uint8_t)n);
}

/* --------------------------------------------------------- script read */

static void script_ask(session_t *s, uint8_t op, const uint8_t *p, uint8_t len)
{
    s->sc_op = op;
    memcpy(s->sc_p, p, len);
    s->sc_len = len;
    s->sc_tries = 0;
    s->sc_need_send = true;
}

static void script_read_end(session_t *s, const char *why)
{
    s->sc_phase = SC_IDLE;
    s->sc_need_send = false;
    bridge_state_t *st = bridge_state_lock();
    st->scripts_running = false;
    st->scripts_t_ms = bridge_now_ms();
    snprintf(st->scripts_end, sizeof(st->scripts_end), "%s", why);
    uint8_t n = st->scripts.n;
    bool trunc = st->scripts.truncated;
    bridge_state_unlock();
    ESP_LOGI(TAG, "script read ended (%s): %u script(s)%s", why, n, trunc ? ", more not kept" : "");
}

/* already_sent: the control path sent the first 0x48 FF itself. */
static void script_read_start(session_t *s, const char *why, bool already_sent)
{
    s->sc_want = false;
    s->sc_phase = SC_INDEX;
    s->sc_index_replies = 0;
    s->sc_slot = 0;
    script_store_clear(script_store_lock());
    script_store_unlock();
    bridge_state_t *st = bridge_state_lock();
    cobra_scripts_clear(&st->scripts);
    st->scripts_running = true;
    st->scripts_end[0] = 0;
    bridge_state_unlock();
    ESP_LOGI(TAG, "script read (%s)", why);
    uint8_t first = 0xFF;
    script_ask(s, COBRA_TX_SCRIPT_NEXT, &first, 1);
    if (already_sent) {
        s->sc_need_send = false;
        s->sc_tries = 1;
        s->sc_sent_ms = bridge_now_ms();
    }
}

/* Events, then group names, of store slot s->sc_slot; past the last slot: done. */
static void script_next_slot(session_t *s)
{
    bridge_state_t *st = bridge_state_lock();
    uint8_t n = st->scripts.n;
    uint8_t id = s->sc_slot < n ? st->scripts.s[s->sc_slot].hdr.id : 0;
    bridge_state_unlock();
    if (s->sc_slot >= n) {
        script_read_end(s, "done");
        return;
    }
    s->sc_phase = SC_EVENTS;
    s->sc_got = 0;
    uint8_t p[3] = { id, 0xFF, 0xFF };   /* 0xFFFF = first event */
    script_ask(s, COBRA_TX_EVENT_NEXT, p, 3);
}

static void script_groups_or_next(session_t *s)
{
    bridge_state_t *st = bridge_state_lock();
    cobra_script_info_t *si = &st->scripts.s[s->sc_slot];
    si->events_done = true;
    uint8_t id = si->hdr.id, groups = si->hdr.groups;
    bridge_state_unlock();
    if (groups && s->sc_phase == SC_EVENTS) {
        s->sc_phase = SC_GROUPS;
        s->sc_group = 1;
        uint8_t p[2] = { id, 1 };
        script_ask(s, COBRA_TX_GROUP_NAME, p, 2);
        return;
    }
    s->sc_slot++;
    script_next_slot(s);
}

static void on_script_msg(session_t *s, const cobra_msg_t *m)
{
    switch (s->sc_phase) {
    case SC_IDLE:
        return;
    case SC_INDEX: {
        if (m->type != COBRA_RX_SCRIPT) return;
        s->sc_need_send = false;
        cobra_script_hdr_t h;
        if (!cobra_decode_script(m, &h)) {
            bridge_log_event("0x44 not decoded (%u data bytes, %u fragment(s))", (unsigned)m->len, m->frags);
            s->sc_slot = 0;
            script_next_slot(s);
            return;
        }
        if (h.end || ++s->sc_index_replies > SCRIPT_INDEX_MAX) {
            s->sc_slot = 0;
            script_next_slot(s);
            return;
        }
        bridge_state_t *st = bridge_state_lock();
        bool repeat = cobra_scripts_find(&st->scripts, h.id) >= 0;
        int slot = repeat ? -1 : cobra_scripts_add(&st->scripts, &h);
        bridge_state_unlock();
        if (repeat || slot < 0) {   /* id repeated, or the store is full (truncated set) */
            s->sc_slot = 0;
            script_next_slot(s);
            return;
        }
        script_store_reserve(script_store_lock(), slot, h.events);   /* failure: counted, not kept (events_lost) */
        script_store_unlock();
        script_ask(s, COBRA_TX_SCRIPT_NEXT, &h.id, 1);
        return;
    }
    case SC_EVENTS: {
        if (m->type != COBRA_RX_EVENT) return;
        s->sc_need_send = false;
        cobra_script_event_t e;
        bridge_state_t *st = bridge_state_lock();
        cobra_script_info_t *si = &st->scripts.s[s->sc_slot];
        uint8_t id = si->hdr.id;
        uint16_t count = si->hdr.events;
        bridge_state_unlock();
        if (!cobra_decode_event(m, &e) || e.index > COBRA_EVENT_END_ABOVE || e.script != id ||
            (s->sc_got && e.index == s->sc_last_index)) {
            script_groups_or_next(s);
            return;
        }
        s->sc_got++;
        s->sc_last_index = e.index;
        cobra_script_events_t *ev = script_store_lock();
        st = bridge_state_lock();
        bool kept = cobra_scripts_add_event(&st->scripts, ev, s->sc_slot, &e);
        if (kept && st->scripts.s[s->sc_slot].stored >= COBRA_SCRIPT_EVENTS_MAX && s->sc_got < count) {
            st->scripts.s[s->sc_slot].events_truncated = true;   /* more in the header than kept */
            kept = false;
        }
        bridge_state_unlock();
        script_store_unlock();
        if (!kept || s->sc_got >= count) {
            script_groups_or_next(s);
            return;
        }
        uint8_t p[3] = { id, (uint8_t)(e.index >> 8), (uint8_t)e.index };
        script_ask(s, COBRA_TX_EVENT_NEXT, p, 3);
        return;
    }
    case SC_GROUPS: {
        if (m->type != COBRA_RX_GROUP) return;
        s->sc_need_send = false;
        char name[COBRA_GROUP_NAME_MAX];
        bool ok = cobra_decode_group_name(m, name, sizeof(name));
        bridge_state_t *st = bridge_state_lock();
        cobra_script_info_t *si = &st->scripts.s[s->sc_slot];
        if (ok && si->n_groups < COBRA_SCRIPT_GROUPS) memcpy(si->group[si->n_groups++], name, sizeof(name));
        uint8_t id = si->hdr.id;
        unsigned want = si->hdr.groups < COBRA_SCRIPT_GROUPS ? si->hdr.groups : COBRA_SCRIPT_GROUPS;
        bridge_state_unlock();
        if (ok && s->sc_group < want) {
            s->sc_group++;
            uint8_t p[2] = { id, s->sc_group };
            script_ask(s, COBRA_TX_GROUP_NAME, p, 2);
            return;
        }
        s->sc_slot++;
        script_next_slot(s);
        return;
    }
    }
}

/* A complete 0x42 / 0x44 / 0x50 / 0x65 message from the assembler. */
static void on_message(session_t *s, const cobra_msg_t *m)
{
    if (m->type == COBRA_RX_FIRED) on_fired(s, m);
    else on_script_msg(s, m);
}

/* Script read: send the pending request (not while a control request runs), retry, give up. */
static void script_timers(session_t *s, uint32_t now)
{
    if (s->sc_want && s->sc_phase == SC_IDLE && (int32_t)(now - s->sc_due_ms) >= 0 && !s->ctl_active)
        script_read_start(s, "scheduled", false);
    if (s->sc_phase == SC_IDLE) return;
    if (!s->sc_need_send && now - s->sc_sent_ms >= SCRIPT_REPLY_MS) {
        if (s->sc_tries >= SCRIPT_TRIES) {
            /* No reply: this part ends, the read goes on with the next part. */
            if (s->sc_phase == SC_INDEX) {
                s->sc_slot = 0;
                bridge_log_event("script index: no reply to 0x48 after %d tries", SCRIPT_TRIES);
                script_next_slot(s);
            } else if (s->sc_phase == SC_EVENTS) {
                bridge_log_event("script events: no reply to 0x49 after %d tries", SCRIPT_TRIES);
                script_groups_or_next(s);
            } else {
                s->sc_slot++;
                script_next_slot(s);
            }
            if (s->sc_phase == SC_IDLE) return;
        } else {
            s->sc_need_send = true;   /* ask again */
        }
    }
    if (s->sc_need_send && !s->ctl_active && !queued(s, s->sc_op)) {
        uint8_t tries = s->sc_tries;
        enqueue(s, s->sc_op, s->sc_p, s->sc_len);
        s->sc_need_send = false;
        s->sc_tries = (uint8_t)(tries + 1);
        s->sc_sent_ms = now;
    }
}

static void on_notice(session_t *s, const cobra_notice_t *n)
{
    uint8_t ack[3];
    if (cobra_ack_payload(n, ack)) enqueue(s, COBRA_TX_ACK, ack, 3);   /* only 0/1 values, see cobra_proto.h */
    if (n->fired != s->last_fired) {    /* bench firing tests: every change of the fired byte is logged */
        bridge_log_event("heartbeat fired byte %u -> %u (device %u, module %u, extra 0x%02X)", s->last_fired,
                         n->fired, n->device, n->module, n->extra);
        s->last_fired = n->fired;
    }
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
    /* Fired-cue flag set (never seen so far): read the fired cues now, rate-limited. The 0x6D walk only ever
       returns its end marker on 6.1.9, so the per-channel reads are used instead. */
    if (n->fired && !s->fp_round && now - s->fp_round_ms >= FIRED_NOTICE_MS) s->fp_due = true;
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

/* The first 0x46 of a run (the last one was more than SHOW_RUNNING_MS ago). */
static void progress_started(session_t *s)
{
    bridge_state_t *st = bridge_state_lock();
    show_status_t sh = st->show;
    bridge_state_unlock();
    s->prog_running = true;
    if (sh.decoded)
        bridge_log_event("script progress (0x46) started: %" PRIu32 ".%02" PRIu32 " s, next event %d",
                         sh.p.elapsed_cs / 100, sh.p.elapsed_cs % 100,
                         sh.p.next_event == COBRA_PROGRESS_NONE ? -1 : (int)sh.p.next_event);
    else
        bridge_log_event("script progress (0x46) started, %u bytes, not decoded", sh.raw_n);
}

/*
 * Script events the run has passed are marked in "fired this session" (source "script", pending until a read
 * of the remote lists them). Needs the script's events (read from the remote) and its id: the one the bridge
 * sent play for, or the only script on the remote. A run's first frame sets the baseline: the play's row if
 * the bridge sent play just before, row 0 if the run is under a second old, else the frame's own next event.
 */
static void progress_mark(session_t *s, uint32_t now, bool first)
{
    bridge_state_t *st = bridge_state_lock();
    bool ok = st->show.decoded;
    uint32_t elapsed = st->show.p.elapsed_cs;
    uint16_t next = st->show.p.next_event;
    int slot = -1;
    if (st->show.have_script) slot = cobra_scripts_find(&st->scripts, st->show.script);
    else if (st->scripts.n == 1) slot = 0;
    uint16_t count = slot >= 0 ? st->scripts.s[slot].hdr.events : 0;
    bridge_state_unlock();
    if (!ok || slot < 0) return;
    uint16_t to = next == COBRA_PROGRESS_NONE ? count : next;   /* finished: every event */
    if (first || !s->prog_have_next) {
        s->prog_have_next = true;
        if (s->play_ms && now - s->play_ms < PLAY_BASELINE_MS) s->prog_next = s->play_row;
        else if (elapsed < 100) s->prog_next = 0;
        else s->prog_next = to;
    }
    if (to < s->prog_next) s->prog_next = to;   /* jumped back */
    if (to == s->prog_next) return;
    uint16_t from = s->prog_next;
    s->prog_next = to;
    /* Copy the passed events' channel and cues under the store lock, mark them under the state lock. */
    struct { uint16_t channel; uint32_t cues; } hit[32];
    unsigned nh = 0;
    cobra_script_events_t *ev = script_store_lock();
    if (ev->e[slot])
        for (unsigned i = 0; i < ev->n[slot] && nh < 32; i++) {
            const cobra_script_event_t *e = &ev->e[slot][i];
            if (e->index >= from && e->index < to) {
                hit[nh].channel = e->channel;
                hit[nh].cues = e->cues;
                nh++;
            }
        }
    script_store_unlock();
    if (!nh) return;
    st = bridge_state_lock();
    for (unsigned i = 0; i < nh; i++) cobra_shots_mark(&st->shots, hit[i].channel, hit[i].cues, COBRA_SHOT_SCRIPT, now);
    bridge_state_unlock();
}

/* No 0x46 for SHOW_RUNNING_MS: the run ended (finished, stopped or paused). */
static void progress_stopped(session_t *s)
{
    s->prog_running = false;
    bridge_state_t *st = bridge_state_lock();
    show_status_t sh = st->show;
    bool finished = sh.decoded && sh.p.next_event == COBRA_PROGRESS_NONE;
    /* A paused run keeps its script id; so does a play sent after the run's last frame. */
    if (finished && (int32_t)(s->prog_ms - s->play_ms) >= 0) st->show.have_script = false;
    bridge_state_unlock();
    bridge_log_event("script progress (0x46) stopped at %" PRIu32 ".%02" PRIu32 " s, next event %s (%" PRIu32
                     " frames so far)", sh.p.elapsed_cs / 100, sh.p.elapsed_cs % 100,
                     finished ? "none (finished)" : "not none (stopped or paused?)", sh.count);
}

static void on_frame(const uint8_t *f, size_t len, void *ctx)
{
    session_t *s = ctx;
    uint32_t now = bridge_now_ms();
    s->last_frame_ms = now;
    /* 0x46 comes ~10 times a second while a script plays: at most one a second into the frame log. */
    bool progress = f[0] == COBRA_RX_PROGRESS;
    bool logged = !progress || !s->prog_logged_ms || now - s->prog_logged_ms >= PROGRESS_LOG_MS;
    if (logged) bridge_log_frame(false, f, len);
    if (progress && logged) s->prog_logged_ms = now ? now : 1;

    char h[3 * 24 + 1];
    hex(h, sizeof(h), f, len < 24 ? len : 24);
    bool quiet_heartbeat = f[0] == COBRA_RX_NOTICE && len >= 7 && !(f[4] | f[5] | f[6]);
    if (quiet_heartbeat || !logged) ESP_LOGD(TAG, "RX %s  (%s)", h, cobra_rx_name(f[0]));
    else ESP_LOGI(TAG, "RX %s%s  (%s)", h, len > 24 ? " ..." : "", cobra_rx_name(f[0]));

    if (s_rec.cycles) {   /* a valid frame ends a recovery */
        bridge_log_event("remote answering again after %d root port power cycle(s)", s_rec.cycles);
        s_rec.cycles = 0;
        publish_recovery();
    }

    bridge_state_t *st = bridge_state_lock();
    st->rx_frames++;
    st->last_rx_ms = now;
    if (!st->first_rx_ms) {
        st->first_rx_ms = now ? now : 1;
        ESP_LOGI(TAG, "first valid frame %" PRIu32 " ms after boot", now);
    }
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
    case COBRA_RX_FIRED:
    case COBRA_RX_SCRIPT:
    case COBRA_RX_GROUP:
    case COBRA_RX_EVENT:
        st->rx_other++;
        kind = 6;
        break;
    case COBRA_RX_PROGRESS: {
        st->rx_other++;
        show_status_t *sh = &st->show;
        sh->count++;
        sh->t_ms = now;
        sh->decoded = cobra_decode_progress(f, len, &sh->p);
        sh->raw_n = (uint8_t)len;
        memcpy(sh->raw, f, len < SHOW_RAW_MAX ? len : SHOW_RAW_MAX);
        kind = 7;
        break;
    }
    default:
        st->rx_other++;
        kind = 5;
        break;
    }
    bridge_state_unlock();
    if (kind == 5)   /* a reply type the session does not ask for (0x42 fired cues, ...): worth seeing */
        bridge_log_event("rx unrequested type 0x%02X (%s), %u bytes", f[0], cobra_rx_name(f[0]), (unsigned)len);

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
    case 7:
        s->prog_ms = now;
        {
            bool first = !s->prog_running;
            if (first) progress_started(s);
            progress_mark(s, now, first);
        }
        break;
    case 6: {
        if (f[0] == COBRA_RX_FIRED) {   /* layout partly inferred: the raw frame, whole (also in the frame log) */
            char raw[3 * 40 + 1];
            hex(raw, sizeof(raw), f, len < 40 ? len : 40);
            ESP_LOGW(TAG, "0x42 fired cues, %u bytes: %s", (unsigned)len, raw);
        }
        uint32_t abandoned = s->asm_.abandoned;
        cobra_asm_result_t r = cobra_asm_push(&s->asm_, f, len, now);
        if (s->asm_.abandoned != abandoned)
            bridge_log_event("partial message abandoned (%s)", cobra_abandon_str(s->asm_.last_abandon));
        if (r == COBRA_ASM_COMPLETE) on_message(s, &s->asm_.msg);
        break;
    }
    }
}

/* ---------------------------------------------------------- bench control */

/* Report the request's result: state, event log, and back to the web handler. */
static void control_finish(const ctl_request_t *req, const ctl_result_t *res)
{
    char cmd[CTL_DESC_MAX], result[128], frame[3 * COBRA_MAX_TX + 1] = "";
    ctl_cmd_describe(&req->cmd, cmd, sizeof(cmd));
    if (res->frame_len && res->sends) hex(frame, sizeof(frame), res->frame, res->frame_len);
    if (res->code == CTL_RES_SENT) {
        if (ctl_cmd_has_module(req->cmd.kind))
            snprintf(result, sizeof(result), "sent %ux to address %u (%s)", res->sends, res->address,
                     res->rule == CTL_ADDR_PARENT ? "parent" : res->rule == CTL_ADDR_OWN ? "own" : "not in table");
        else if (res->detail[0])
            snprintf(result, sizeof(result), "sent %ux; %s", res->sends, res->detail);
        else
            snprintf(result, sizeof(result), "sent %ux", res->sends);
    } else {
        snprintf(result, sizeof(result), "%s: %s", ctl_res_code(res->code), res->detail);
    }
    ctl_record(req->src, cmd, res->code == CTL_RES_SENT, result, frame);
    ctl_slot_finish(res);
}

/* No device open: answer a waiting request at once. */
static void control_refuse_usb_down(void)
{
    ctl_request_t req;
    if (!ctl_slot_take(&req)) return;
    ctl_result_t res = { .code = CTL_RES_USB_DOWN, .bank_of_id = 0xFF };
    snprintf(res.detail, sizeof(res.detail), "the 18R2 is not open over USB");
    control_finish(&req, &res);
}

/* Start a request: resolve the module address and build the payload. */
static void control_start(session_t *s, const ctl_request_t *req)
{
    s->ctl_req = *req;
    ctl_result_t *res = &s->ctl_res;
    memset(res, 0, sizeof(*res));
    res->bank_of_id = 0xFF;
    const ctl_cmd_t *c = &req->cmd;
    uint16_t addr = 0;
    if (ctl_cmd_has_module(c->kind)) {
        cobra_module_t rec = { 0 };
        bool found = false;
        bridge_state_t *st = bridge_state_lock();
        for (unsigned i = 0; i < st->modules.n && i < COBRA_TABLE_MAX; i++)
            if (st->modules.e[i].rec.id == c->module) {
                rec = st->modules.e[i].rec;
                found = true;
            }
        bridge_state_unlock();
        addr = ctl_module_address(c->module, found ? &rec : NULL, &res->rule, &res->bank_of_id);
        res->address = addr;
    }
    s->ctl_len = ctl_payload(c, addr, s->ctl_payload, sizeof(s->ctl_payload));
    s->ctl_sends_total = ctl_cmd_sends(c);
    s->ctl_next_ms = bridge_now_ms();
    s->ctl_active = true;
    ESP_LOGW(TAG, "control request: %s (%u send(s))%s", ctl_cmd_name(c->kind), s->ctl_sends_total,
             ctl_cmd_is_firing(c->kind) ? " FIRING CLASS" : "");
}

/* Called every loop of the session: take a request, send it (repeats for flash off), finish. */
static void control_poll(session_t *s, uint32_t now)
{
    if (!s->ctl_active) {
        ctl_request_t req;
        if (!ctl_slot_take(&req)) return;
        control_start(s, &req);
    }
    ctl_result_t *res = &s->ctl_res;
    if ((int32_t)(now - s->ctl_next_ms) < 0) return;
    if (queued(s, COBRA_TX_PINGBACK)) return;   /* the pingback must follow its 0x41 directly */
    if (atomic_load(&s_disconnected) || !s->dev) {
        res->code = res->sends ? CTL_RES_TX_FAILED : CTL_RES_USB_DOWN;
        snprintf(res->detail, sizeof(res->detail), "device gone after %u of %u send(s)", res->sends,
                 s->ctl_sends_total);
        s->ctl_active = false;
        control_finish(&s->ctl_req, res);
        return;
    }

    ctl_kind_t kind = s->ctl_req.cmd.kind;
    uint8_t op = ctl_cmd_op(&s->ctl_req.cmd);
    /* Remote firmware gates (0x80 / 0x81 need 7.2.0): nothing is sent below them. */
    if (res->sends == 0) {
        bridge_state_t *st = bridge_state_lock();
        cobra_devinfo_t d = st->devinfo;
        bool have = st->have_devinfo;
        bridge_state_unlock();
        if (!cobra_tx_fw_check(op, have ? &d : NULL, res->detail, sizeof(res->detail))) {
            res->code = CTL_RES_FIRMWARE;
            s->ctl_active = false;
            control_finish(&s->ctl_req, res);
            return;
        }
        /* 0x6B: 1-byte channel below remote firmware 7.0 (and while it is not known), BE16 from 7.0. */
        if (kind == CTL_CMD_FIRED) s->ctl_len = cobra_fired_request(s->ctl_req.cmd.channel, have ? &d : NULL,
                                                                    s->ctl_payload);
    }
    /* Refresh: this send replaces any 0x63 still waiting in the queue (periodic refresh). */
    if (kind == CTL_CMD_REFRESH) unqueue(s, COBRA_TX_REFRESH);
    /* The walks' own requests give way to the same request from the control path. */
    if (kind == CTL_CMD_FIRED_WALK) unqueue(s, COBRA_TX_FIRED_NEXT);
    if (kind == CTL_CMD_SCRIPTS) unqueue(s, COBRA_TX_SCRIPT_NEXT);
    tx_report_t rep;
    bool ok = bridge_transmit(s, op, s->ctl_payload, s->ctl_len, ctl_cmd_auth(kind), &rep);
    if (rep.n) {
        memcpy(res->frame, rep.frame, rep.n);
        res->frame_len = rep.n;
    }
    if (!ok) {
        if (rep.r != COBRA_TX_OK) {
            res->code = CTL_RES_POLICY;
            snprintf(res->detail, sizeof(res->detail), "%s", cobra_tx_result_str(rep.r));
        } else {
            res->code = CTL_RES_TX_FAILED;
            snprintf(res->detail, sizeof(res->detail), "USB write failed (%s) after %u of %u send(s)",
                     esp_err_to_name(rep.err), res->sends, s->ctl_sends_total);
        }
        s->ctl_active = false;
        control_finish(&s->ctl_req, res);
        return;
    }
    res->sends++;
    if (res->sends < s->ctl_sends_total) {
        s->ctl_next_ms = s->last_tx_ms + CTL_FLASH_OFF_GAP_MS;   /* never retried: only flash off repeats */
        return;
    }
    res->code = CTL_RES_SENT;
    if (kind == CTL_CMD_MODULE_CHANNEL && res->bank_of_id != 0xFF && res->bank_of_id != s->ctl_req.cmd.bank)
        snprintf(res->detail, sizeof(res->detail), "module %u is bank %c; bank %c sent as given",
                 s->ctl_req.cmd.module, 'A' + res->bank_of_id, 'A' + s->ctl_req.cmd.bank);
    if (kind == CTL_CMD_REFRESH) {
        /* Same as at connect: the walk follows once REFRESH_WAIT_MS has passed (timers()). */
        s->refresh_waiting = true;
        snprintf(res->detail, sizeof(res->detail), "module walk in %" PRIu32 " ms", REFRESH_WAIT_MS);
    }
    if (ctl_cmd_is_firing(kind)) {
        /* Read back promptly: status twice (the mode shows up), then a module walk. */
        s->post_t0_ms = s->last_tx_ms;
        s->post_status_done = 0;
        s->post_walk = true;
        s->post_fired = ctl_cmd_fires(kind);
        snprintf(res->detail, sizeof(res->detail), "status read at 0.3 s and 1.5 s, module walk at 0.6 s%s",
                 s->post_fired ? ", fired-cue reads at 1 s" : "");
    }
    /* Fired this session: a fire command marks its cues at once (pending until a read of the remote lists them). */
    if (kind == CTL_CMD_FIRE) {
        bridge_state_t *st = bridge_state_lock();
        cobra_shots_mark(&st->shots, s->ctl_req.cmd.channel, s->ctl_req.cmd.cues, COBRA_SHOT_APP, s->last_tx_ms);
        bridge_state_unlock();
    }
    /* The script id for the show line: the one the bridge asked to play, until stop or the run finishes. */
    if (kind == CTL_CMD_PLAY || kind == CTL_CMD_PLAY_LEGACY || kind == CTL_CMD_STOP) {
        bridge_state_t *st = bridge_state_lock();
        st->show.have_script = kind != CTL_CMD_STOP;
        st->show.script = s->ctl_req.cmd.script;
        bridge_state_unlock();
        if (kind != CTL_CMD_STOP) {
            s->play_ms = s->last_tx_ms;
            s->play_row = kind == CTL_CMD_PLAY ? s->ctl_req.cmd.row : 0;
        }
    }
    bool reads_only = kind == CTL_CMD_REFRESH || kind == CTL_CMD_FIRED || kind == CTL_CMD_FIRED_WALK ||
                      kind == CTL_CMD_SCRIPTS;
    if (kind == CTL_CMD_FIRED_WALK) {
        if (s->fw_running) s->fw_running = false;   /* restart from the first channel */
        fired_walk_start(s, "control request", true);
        snprintf(res->detail, sizeof(res->detail), "walk runs until 0xFF, %d replies or no reply", FIRED_WALK_MAX);
    }
    if (kind == CTL_CMD_FIRED) snprintf(res->detail, sizeof(res->detail), "reply goes to the fired table");
    if (kind == CTL_CMD_SCRIPTS) {
        script_read_start(s, "control request", true);
        snprintf(res->detail, sizeof(res->detail), "script read started: GET /api/scripts");
    }
    if (kind == CTL_CMD_REBOOT) {
        s_reboot_ms = s->last_tx_ms ? s->last_tx_ms : 1;
        shots_clear("reboot_remote");   /* the remote's lights and fired record reset with the restart */
        snprintf(res->detail, sizeof(res->detail), "remote restarts; the bridge reconnects when it is back");
    }
    if (kind == CTL_CMD_CLEAR_SCRIPTS) {
        script_read_schedule(s, CLEAR_REREAD_MS);
        snprintf(res->detail, sizeof(res->detail), "scripts read again in %d s", CLEAR_REREAD_MS / 1000);
    }
    s->ctl_active = false;
    control_finish(&s->ctl_req, res);
    if (!ctl_cmd_is_firing(kind) && !reads_only && kind != CTL_CMD_REBOOT)
        request_status(s);   /* read-only: lets the page show a channel change sooner */
}

/* The session ended with a request still running. */
static void control_abort(session_t *s)
{
    if (!s->ctl_active) return;
    ctl_result_t *res = &s->ctl_res;
    res->code = res->sends ? CTL_RES_TX_FAILED : CTL_RES_USB_DOWN;
    snprintf(res->detail, sizeof(res->detail), "USB session ended after %u of %u send(s)", res->sends,
             s->ctl_sends_total);
    s->ctl_active = false;
    control_finish(&s->ctl_req, res);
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

    /* Follow-up reads after a firing-class control send. */
    if (s->post_status_done < POST_STATUS_N && now - s->post_t0_ms >= POST_STATUS_MS[s->post_status_done]) {
        s->post_status_done++;
        s->status_pending = false;   /* a fresh request even if one is still being retried */
        request_status(s);
    }
    if (s->post_fired && now - s->post_t0_ms >= POST_FIRED_MS) {
        s->post_fired = false;
        s->fp_due = true;   /* the fired-cue reads, at once (the 0x6D walk returns nothing on 6.1.9) */
    }
    if (s->fw_running && !queued(s, COBRA_TX_FIRED_NEXT) && now - s->fw_sent_ms >= FIRED_REPLY_MS)
        fired_walk_end(s, "no reply");
    fired_poll(s, now, s->ctl_active || s->sc_phase != SC_IDLE || walking(s) || s->fw_running || s->qn > 1);
    if (s->prog_running && now - s->prog_ms >= SHOW_RUNNING_MS) progress_stopped(s);
    if (cobra_asm_expire(&s->asm_, now)) {
        cobra_reader_break_chain(&s->reader);
        bridge_log_event("partial message abandoned (%s)", cobra_abandon_str(s->asm_.last_abandon));
    }
    script_timers(s, now);

    if (s->post_walk && now - s->post_t0_ms >= POST_WALK_MS) {
        if (s->refresh_waiting) {
            s->post_walk = false;    /* the refresh's own walk follows */
        } else if (!walking(s)) {
            s->post_walk = false;
            start_walk(s, "after control command");
        }
    }

#if CONFIG_BRIDGE_PERIODIC_REFRESH_S > 0
    /* Not while a control request is being sent or its follow-up reads are still pending. */
    bool ctl_busy = s->ctl_active || s->post_walk || s->post_status_done < POST_STATUS_N || s->post_fired;
    if (s->first_walk_done && !s->refresh_waiting && !walking(s) && !ctl_busy &&
        now - s->refresh_ms >= PERIODIC_REFRESH_MS) {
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
    cobra_fired_clear(&st->fired);
    st->fired_walk_running = false;
    st->fired_walk_t_ms = 0;
    st->fired_walk_replies = 0;
    st->fired_walk_end[0] = 0;
    cobra_scripts_clear(&st->scripts);
    st->scripts_running = false;
    st->scripts_t_ms = 0;
    st->scripts_end[0] = 0;
    memset(&st->show, 0, sizeof(st->show));
    bridge_state_unlock();
    script_store_clear(script_store_lock());
    script_store_unlock();
}

typedef enum { END_DISCONNECTED, END_WATCHDOG, END_TX_FAILED, END_SHUTDOWN } session_end_t;

static session_end_t run_session(session_t *s)
{
    uint8_t buf[128];
    for (;;) {
        if (atomic_load(&s_shutdown_req)) return END_SHUTDOWN;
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
        control_poll(s, now);
        if (s->tx_err != ESP_OK) return END_TX_FAILED;
        now = bridge_now_ms();
        if (s->qn && now - s->last_tx_ms >= TX_GAP_MS) {
            tx_item_t it = s->q[0];
            memmove(s->q, s->q + 1, sizeof(s->q[0]) * (size_t)--s->qn);
            bridge_transmit(s, it.op, it.payload, it.len, COBRA_TX_AUTH_NONE, NULL);
            if (s->tx_err != ESP_OK) return END_TX_FAILED;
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


/* Wait ms, answering control requests meanwhile (USB down). Returns false at once on a shutdown request. */
static bool wait_ms(uint32_t ms)
{
    uint32_t t0 = bridge_now_ms();
    while (bridge_now_ms() - t0 < ms) {
        if (atomic_load(&s_shutdown_req)) return false;
        control_refuse_usb_down();
        vTaskDelay(pdMS_TO_TICKS(50));
    }
    return !atomic_load(&s_shutdown_req);
}

/*
 * Root port power through the USB Host Library. On the ESP32-S3 this is a
 * logical port power state in the USB controller; off disconnects everything
 * on the port (a hub and all behind it), on enumerates again (bus reset). It
 * does NOT remove 5 V from VBUS: the board has no VBUS switch the controller
 * drives. Cutting VBUS needs external hardware (README).
 */
static void port_power(bool on)
{
    esp_err_t err = usb_host_lib_set_root_port_power(on);
    if (err != ESP_OK) ESP_LOGW(TAG, "root port power %s: %s", on ? "on" : "off", esp_err_to_name(err));
}

/*
 * One recovery power cycle. Waits out the backoff since the previous cycle of
 * this recovery, powers the root port off for PORT_OFF_MS and on again, then
 * gives the hub and its devices SETTLE_MS to enumerate before the next open.
 * Returns false if a shutdown was requested meanwhile.
 */
static bool recover_power_cycle(const char *why)
{
    bridge_set_usb(USB_REENUMERATING, 0, 0);
    if (s_rec.cycles) {
        uint32_t since = bridge_now_ms() - s_rec.cycle_ms, need = cycle_backoff_ms(s_rec.cycles);
        if (since < need) {
            bridge_log_event("%s; power cycle %d in %" PRIu32 " s (backoff)", why, s_rec.cycles + 1,
                             (need - since + 999) / 1000);
            if (!wait_ms(need - since)) return false;
            why = "backoff over";
        }
    }
    bridge_log_event("%s; root port power cycle %d (off %" PRIu32 " ms)", why, s_rec.cycles + 1, PORT_OFF_MS);
    bridge_state_lock()->root_power_cycles++;
    bridge_state_unlock();
    port_power(false);
    if (!wait_ms(PORT_OFF_MS)) return false;
    port_power(true);
    s_rec.cycles++;
    s_rec.cycle_ms = bridge_now_ms();
    publish_recovery();
    return wait_ms(SETTLE_MS);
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

/* usb_bridge_shutdown() asked: drop DTR/RTS, close, port off, report, then stay idle. Never returns. */
static void do_shutdown(session_t *s)
{
    control_abort(s);
    if (s->dev) {
        esp_err_t err = cdc_acm_host_set_control_line_state(s->dev, false, false);
        if (err != ESP_OK) ESP_LOGW(TAG, "drop DTR/RTS: %s", esp_err_to_name(err));
        close_device(s);
    }
    reset_modules();
    esp_err_t err = usb_host_lib_set_root_port_power(false);
    if (err != ESP_OK && err != ESP_ERR_INVALID_STATE)   /* INVALID_STATE: already off (mid power cycle) */
        ESP_LOGW(TAG, "root port power off: %s", esp_err_to_name(err));
    bridge_set_usb(USB_WAITING, 0, 0);
    bridge_log_event("USB shut down for restart: DTR/RTS dropped, device closed, root port off");
    xSemaphoreGive(s_shutdown_done);
    for (;;) {
        control_refuse_usb_down();
        vTaskDelay(pdMS_TO_TICKS(50));
    }
}

static void cobra_task(void *arg)
{
    static session_t s;   /* large; keep it off the stack */

    ESP_ERROR_CHECK(cdc_acm_host_install(&(cdc_acm_host_driver_config_t){
        .driver_task_stack_size = 4096,
        .driver_task_priority = 10,
        .xCoreID = 0,
        .new_dev_cb = new_dev_cb,
    }));

    /* The root port was installed unpowered: hold it off so that a remote left
       running across a soft restart or crash sees the host go away, then on. */
    ESP_LOGI(TAG, "root port held off for %" PRIu32 " ms at boot", PORT_OFF_MS);
    if (wait_ms(PORT_OFF_MS)) port_power(true);
    ESP_LOGI(TAG, "waiting for the 18R2 (%04X:%04X) at any address, directly or behind a hub", COBRA_VID, COBRA_PID);

    for (;;) {
        if (atomic_load(&s_shutdown_req)) do_shutdown(&s);
        bridge_set_usb(s_rec.cycles ? USB_REENUMERATING : USB_WAITING, 0, 0);
        memset(&s, 0, sizeof(s));
        control_refuse_usb_down();

        /*
         * Only the 18R2, by VID/PID at any address, every OPEN_RETRY_MS. No
         * "any CDC-ACM device" fallback: behind a dock that would open the
         * dock's own devices (a CDC Ethernet adapter, say), spend host
         * channels on them and send them 0x61. Other devices show in the
         * page's USB device table instead. A failed open is not a recovery
         * step: it only leads to a power cycle if the 18R2 has not come back
         * REAPPEAR_MS after the last one.
         */
        uint32_t t0 = bridge_now_ms();
        esp_err_t err = open_device(&s, COBRA_VID, COBRA_PID, OPEN_TIMEOUT_MS);
        note_open(err);
        if (err != ESP_OK) {
            if (err != ESP_ERR_NOT_FOUND) ESP_LOGW(TAG, "open 18R2: %s", esp_err_to_name(err));
            if (s_rec.cycles && bridge_now_ms() - s_rec.cycle_ms >= REAPPEAR_MS) {
                char what[80];
                snprintf(what, sizeof(what), "18R2 not back %d s after a power cycle (open: %s)", REAPPEAR_MS / 1000,
                         esp_err_to_name(err));
                recover_power_cycle(what);
                continue;
            }
            uint32_t spent = bridge_now_ms() - t0;
            wait_ms(spent < OPEN_RETRY_MS ? OPEN_RETRY_MS - spent : 0);
            continue;
        }

        ESP_LOGI(TAG, "opened COBRA 18R2 (%04X:%04X)", COBRA_VID, COBRA_PID);
        cdc_acm_host_desc_print(s.dev);
        setup_line(&s);

        reset_modules();
        if (s_remote_gone) {
            s_remote_gone = false;
            shots_clear("remote reconnected");
        }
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
        s.post_status_done = POST_STATUS_N;   /* no follow-up reads pending */
        cobra_reader_init(&s.reader);
        cobra_asm_init(&s.asm_, COBRA_ASM_TIMEOUT_MS);
        enqueue(&s, COBRA_TX_DEVINFO, NULL, 0);

        session_end_t end = run_session(&s);
        if (end == END_SHUTDOWN) do_shutdown(&s);
        control_abort(&s);
        esp_err_t tx_err = s.tx_err;
        close_device(&s);
        reset_modules();
        uint32_t lost = (uint32_t)atomic_exchange(&s_rx_overflow, 0);
        if (lost) ESP_LOGW(TAG, "%" PRIu32 " received byte(s) were lost (rx buffer full)", lost);

        /* After a 0x24 the remote restarts: it drops off USB (a disconnect) or goes silent first.
           Either way that is the reboot, not a fault: reconnect without a power cycle. */
        bool rebooting = s_reboot_ms && bridge_now_ms() - s_reboot_ms < REBOOT_GRACE_MS;
        if (end == END_DISCONNECTED || rebooting) {
            s_remote_gone = true;
            if (rebooting)
                bridge_log_event("remote rebooting (0x24 sent %" PRIu32 " s ago): %s, reconnecting",
                                 (bridge_now_ms() - s_reboot_ms) / 1000,
                                 end == END_DISCONNECTED ? "disconnected" : end == END_WATCHDOG ? "silent" : "write failed");
            else
                bridge_log_event("device disconnected");
            s_rec.cycles = 0;
            publish_recovery();
            continue;
        }

        /* Silent or a failed write: power cycle now (first time) or after the backoff (still not answering). */
        char what[64];
        st = bridge_state_lock();
        if (end == END_WATCHDOG) st->watchdog_trips++;
        else st->tx_fail_ends++;
        bridge_state_unlock();
        if (end == END_WATCHDOG) snprintf(what, sizeof(what), "watchdog: no valid frame for %d s", WATCHDOG_MS / 1000);
        else snprintf(what, sizeof(what), "USB write failed (%s)", esp_err_to_name(tx_err));
        recover_power_cycle(what);
    }
}

bool usb_bridge_shutdown(void)
{
    if (!s_shutdown_done) return false;   /* USB host never started */
    ESP_LOGW(TAG, "taking USB down before restart");
    atomic_store(&s_shutdown_req, true);
    bool ack = xSemaphoreTake(s_shutdown_done, pdMS_TO_TICKS(SHUTDOWN_ACK_MS)) == pdTRUE;
    if (!ack) {
        ESP_LOGE(TAG, "USB task did not stop within %d ms: powering the root port off from here", SHUTDOWN_ACK_MS);
        esp_err_t err = usb_host_lib_set_root_port_power(false);
        if (err != ESP_OK && err != ESP_ERR_INVALID_STATE)
            ESP_LOGW(TAG, "root port power off: %s", esp_err_to_name(err));
    }
    vTaskDelay(pdMS_TO_TICKS(PORT_OFF_MS));   /* let the hub suspend its ports: the remote sees the host leave */
    return ack;
}

void usb_bridge_start(void)
{
    s_rx = xStreamBufferCreate(2048, 1);
    configASSERT(s_rx);
    s_shutdown_done = xSemaphoreCreateBinary();
    configASSERT(s_shutdown_done);

    const usb_host_config_t host_cfg = {
        .skip_phy_setup = false,
        .root_port_unpowered = true,   /* cobra_task holds it off PORT_OFF_MS, then powers it */
        .intr_flags = ESP_INTR_FLAG_LEVEL1,
    };
    ESP_ERROR_CHECK(usb_host_install(&host_cfg));
    xTaskCreatePinnedToCore(usb_lib_task, "usb_lib", 4096, NULL, 20, NULL, 0);
    xTaskCreatePinnedToCore(cobra_task, "cobra", 6144, NULL, 5, NULL, 1);
    xTaskCreatePinnedToCore(scan_task, "usb_scan", 4096, NULL, 3, NULL, 0);
}
