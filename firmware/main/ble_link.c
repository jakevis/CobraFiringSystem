/*
 * Bluetooth LE status link: a NimBLE peripheral with one custom service and
 * a Nordic-UART-style pair of characteristics. See firmware/README.md,
 * "Bluetooth LE interface".
 *
 *   TX (notify): newline-delimited JSON status lines (ble_json.c), each line
 *                split across notifications to fit the negotiated MTU.
 *   RX (write):  newline-terminated commands: snapshot, frames, ping.
 *
 * READ-ONLY. This file only READS bridge_state (and writes its own `ble`
 * field for the page). It does not include usb_bridge.h and must never call
 * into the USB transmit path: nothing received over Bluetooth may cause a
 * transmission to the 18R2. The commands only choose which status lines are
 * sent back over BLE. There is no pairing or bonding; a future feature that
 * changes anything must require an authenticated, bonded connection first.
 *
 * One client at a time; advertising restarts when it disconnects.
 */
#include "ble_link.h"

#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "ble_json.h"
#include "bridge_state.h"
#include "esp_app_desc.h"
#include "esp_err.h"
#include "esp_log.h"
#include "esp_mac.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"
#include "host/ble_hs.h"
#include "host/util/util.h"
#include "nimble/nimble_port.h"
#include "nimble/nimble_port_freertos.h"
#include "services/gap/ble_svc_gap.h"
#include "services/gatt/ble_svc_gatt.h"
#include "version.h"

static const char *TAG = "ble";

#define CHECK_EVERY_MS     250    /* change detection: at most 4 pushes a second per line */
#define HEARTBEAT_MS       5000   /* a bridge line at least this often while subscribed */
#define SHOW_MIN_MS        200    /* script progress (show line): at most 5 pushes a second */
#define NOTIFY_RETRY_MS    10
#define NOTIFY_TRIES       200    /* ~2 s without buffer space: give up on the line */

/* UUIDs in little-endian byte order (BLE_UUID128_INIT). Same values as tools/ble_status.py.
   service d1221a04-aec7-4c9b-9290-d1d237f1a73b */
static const ble_uuid128_t SVC_UUID = BLE_UUID128_INIT(
    0x3b, 0xa7, 0xf1, 0x37, 0xd2, 0xd1, 0x90, 0x92, 0x9b, 0x4c, 0xc7, 0xae, 0x04, 0x1a, 0x22, 0xd1);
/* TX, notify: ca92cb9d-05fa-421e-baf2-9f3e1beb4b53 */
static const ble_uuid128_t TX_UUID = BLE_UUID128_INIT(
    0x53, 0x4b, 0xeb, 0x1b, 0x3e, 0x9f, 0xf2, 0xba, 0x1e, 0x42, 0xfa, 0x05, 0x9d, 0xcb, 0x92, 0xca);
/* RX, write / write without response: f97195f8-417e-43f9-812b-e622042fce68 */
static const ble_uuid128_t RX_UUID = BLE_UUID128_INIT(
    0x68, 0xce, 0x2f, 0x04, 0x22, 0xe6, 0x2b, 0x81, 0xf9, 0x43, 0x7e, 0x41, 0xf8, 0x95, 0x71, 0xf9);

#define CMD_SUBSCRIBED 100   /* internal: a client turned notifications on */

typedef struct {
    int kind;                        /* blej_cmd_t or CMD_SUBSCRIBED */
    char text[BLEJ_CMD_MAX + 1];     /* the command line as received, for error lines */
} cmd_item_t;

static char s_name[24];
static uint8_t s_own_addr_type;
static uint16_t s_tx_handle;
static atomic_uint s_conn = BLE_HS_CONN_HANDLE_NONE;
static atomic_bool s_subscribed;
static atomic_uint s_mtu = BLE_ATT_MTU_DFLT;
static QueueHandle_t s_cmdq;
static blej_cmd_reader_t s_reader;   /* NimBLE host task only */

static void advertise(void);

/* ------------------------------------------------------------ state (page) */

static void publish_link_state(void)
{
    bridge_state_t *st = bridge_state_lock();
    st->ble.connected = atomic_load(&s_conn) != BLE_HS_CONN_HANDLE_NONE;
    st->ble.subscribed = atomic_load(&s_subscribed);
    st->ble.mtu = (uint16_t)atomic_load(&s_mtu);
    bridge_state_unlock();
}

/* --------------------------------------------------------------------- GATT */

/* Called on the NimBLE host task for every completed command line. Only queues it. */
static void on_cmd(void *ctx, blej_cmd_t cmd, const char *text, size_t len)
{
    (void)ctx;
    cmd_item_t it = { .kind = (int)cmd };
    size_t n = len < BLEJ_CMD_MAX ? len : BLEJ_CMD_MAX;
    memcpy(it.text, text, n);
    it.text[n] = 0;
    bridge_state_lock()->ble.cmds_received++;
    bridge_state_unlock();
    if (xQueueSend(s_cmdq, &it, 0) != pdTRUE) ESP_LOGW(TAG, "command queue full; command dropped");
}

static int chr_access(uint16_t conn, uint16_t attr, struct ble_gatt_access_ctxt *ctxt, void *arg)
{
    (void)conn;
    (void)attr;
    if (ctxt->op != BLE_GATT_ACCESS_OP_WRITE_CHR || arg != &RX_UUID) return BLE_ATT_ERR_UNLIKELY;
    /* Written bytes go to the command parser and nowhere else. */
    uint8_t buf[64];
    uint16_t total = OS_MBUF_PKTLEN(ctxt->om);
    for (uint16_t off = 0; off < total;) {
        uint16_t n = (uint16_t)(total - off < sizeof(buf) ? total - off : sizeof(buf));
        if (os_mbuf_copydata(ctxt->om, off, n, buf) != 0) return BLE_ATT_ERR_UNLIKELY;
        blej_cmd_feed(&s_reader, buf, n, on_cmd, NULL);
        off = (uint16_t)(off + n);
    }
    return 0;
}

static const struct ble_gatt_svc_def s_svcs[] = {
    {
        .type = BLE_GATT_SVC_TYPE_PRIMARY,
        .uuid = &SVC_UUID.u,
        .characteristics = (struct ble_gatt_chr_def[]) {
            { .uuid = &TX_UUID.u, .access_cb = chr_access, .flags = BLE_GATT_CHR_F_NOTIFY,
              .val_handle = &s_tx_handle },
            { .uuid = &RX_UUID.u, .access_cb = chr_access, .arg = (void *)&RX_UUID,
              .flags = BLE_GATT_CHR_F_WRITE | BLE_GATT_CHR_F_WRITE_NO_RSP },
            { 0 },
        },
    },
    { 0 },
};

/* ---------------------------------------------------------------------- GAP */

static int gap_event(struct ble_gap_event *ev, void *arg)
{
    (void)arg;
    switch (ev->type) {
    case BLE_GAP_EVENT_CONNECT:
        if (ev->connect.status == 0) {
            atomic_store(&s_conn, ev->connect.conn_handle);
            atomic_store(&s_mtu, BLE_ATT_MTU_DFLT);
            atomic_store(&s_subscribed, false);
            blej_cmd_reader_init(&s_reader);
            bridge_state_lock()->ble.connections++;
            bridge_state_unlock();
            ESP_LOGI(TAG, "client connected");
        } else {
            advertise();
        }
        publish_link_state();
        return 0;
    case BLE_GAP_EVENT_DISCONNECT:
        ESP_LOGI(TAG, "client disconnected (reason 0x%x)", ev->disconnect.reason);
        atomic_store(&s_conn, BLE_HS_CONN_HANDLE_NONE);
        atomic_store(&s_subscribed, false);
        blej_cmd_reader_init(&s_reader);
        publish_link_state();
        advertise();
        return 0;
    case BLE_GAP_EVENT_ADV_COMPLETE:
        if (atomic_load(&s_conn) == BLE_HS_CONN_HANDLE_NONE) advertise();
        return 0;
    case BLE_GAP_EVENT_SUBSCRIBE:
        if (ev->subscribe.attr_handle == s_tx_handle) {
            bool on = ev->subscribe.cur_notify;
            bool was = atomic_exchange(&s_subscribed, on);
            if (on && !was) {
                cmd_item_t it = { .kind = CMD_SUBSCRIBED };
                xQueueSend(s_cmdq, &it, 0);
            }
            publish_link_state();
        }
        return 0;
    case BLE_GAP_EVENT_MTU:
        atomic_store(&s_mtu, ev->mtu.value);
        publish_link_state();
        return 0;
    default:
        return 0;
    }
}

static void advertise(void)
{
    /* Advertising data: flags + the 128-bit service UUID (fills most of the 31 bytes).
       The name goes in the scan response; active scanners (macOS, iOS) get both. */
    struct ble_hs_adv_fields f = { 0 };
    f.flags = BLE_HS_ADV_F_DISC_GEN | BLE_HS_ADV_F_BREDR_UNSUP;
    f.uuids128 = &SVC_UUID;
    f.num_uuids128 = 1;
    f.uuids128_is_complete = 1;
    int rc = ble_gap_adv_set_fields(&f);
    if (rc) {
        ESP_LOGE(TAG, "adv fields: %d", rc);
        return;
    }
    struct ble_hs_adv_fields r = { 0 };
    r.name = (uint8_t *)s_name;
    r.name_len = (uint8_t)strlen(s_name);
    r.name_is_complete = 1;
    rc = ble_gap_adv_rsp_set_fields(&r);
    if (rc) {
        ESP_LOGE(TAG, "scan response fields: %d", rc);
        return;
    }
    struct ble_gap_adv_params p = { 0 };
    p.conn_mode = BLE_GAP_CONN_MODE_UND;
    p.disc_mode = BLE_GAP_DISC_MODE_GEN;
    p.itvl_min = BLE_GAP_ADV_ITVL_MS(100);
    p.itvl_max = BLE_GAP_ADV_ITVL_MS(150);
    rc = ble_gap_adv_start(s_own_addr_type, NULL, BLE_HS_FOREVER, &p, gap_event, NULL);
    if (rc && rc != BLE_HS_EALREADY) ESP_LOGE(TAG, "advertising start: %d", rc);
}

static void on_sync(void)
{
    int rc = ble_hs_util_ensure_addr(0);
    if (rc == 0) rc = ble_hs_id_infer_auto(0, &s_own_addr_type);
    if (rc) {
        ESP_LOGE(TAG, "no usable BLE address: %d", rc);
        bridge_state_t *st = bridge_state_lock();
        snprintf(st->ble.err, sizeof(st->ble.err), "no BLE address (%d)", rc);
        bridge_state_unlock();
        return;
    }
    advertise();
    bridge_state_lock()->ble.up = true;
    bridge_state_unlock();
    ESP_LOGI(TAG, "advertising as \"%s\" (read-only status, no pairing)", s_name);
}

static void on_reset(int reason)
{
    ESP_LOGW(TAG, "NimBLE host reset, reason %d", reason);
}

static void host_task(void *arg)
{
    (void)arg;
    nimble_port_run();
    nimble_port_freertos_deinit();
}

/* ------------------------------------------------------------- status task */

static bool live(void)
{
    return atomic_load(&s_conn) != BLE_HS_CONN_HANDLE_NONE && atomic_load(&s_subscribed);
}

static bool notify_chunk(void *ctx, const char *data, size_t len)
{
    (void)ctx;
    for (int tries = 0; tries < NOTIFY_TRIES; tries++) {
        uint16_t conn = (uint16_t)atomic_load(&s_conn);
        if (conn == BLE_HS_CONN_HANDLE_NONE || !atomic_load(&s_subscribed)) return false;
        struct os_mbuf *om = ble_hs_mbuf_from_flat(data, (uint16_t)len);
        if (om) {
            int rc = ble_gatts_notify_custom(conn, s_tx_handle, om);   /* consumes om */
            if (rc == 0) return true;
            if (rc != BLE_HS_ENOMEM && rc != BLE_HS_EBUSY) return false;
        }
        vTaskDelay(pdMS_TO_TICKS(NOTIFY_RETRY_MS));   /* out of buffers: let the stack drain */
    }
    ESP_LOGW(TAG, "notification buffers stayed full; line dropped");
    return false;
}

static bool send_line(const char *line, size_t len)
{
    if (!len) return false;   /* serialiser overflow; cannot happen with the current limits */
    if (!blej_chunk_line(line, len, (uint16_t)atomic_load(&s_mtu), notify_chunk, NULL)) return false;
    bridge_state_lock()->ble.lines_sent++;
    bridge_state_unlock();
    return true;
}

/* What was last sent, as hashes of the change-detection form of each line. */
typedef struct {
    bool primed;                 /* a snapshot has been sent on this subscription */
    uint32_t bridge, remote, ids, show;
    uint32_t show_ms;            /* last show line sent */
    uint8_t n;
    uint32_t mod[COBRA_TABLE_MAX];
    uint8_t fired_n;
    uint32_t fired[COBRA_FIRED_MAX];
    uint32_t shots;              /* hash over the cmp forms of fired_session and every fired_cues line */
    uint32_t last_bridge_ms;
} sent_t;

static char s_line[BLEJ_LINE_MAX + 1];   /* status task only */

static uint32_t cmp_hash(size_t len)
{
    return blej_hash(s_line, len);
}

static void send_bridge(const bridge_state_t *s, uint32_t now, sent_t *c)
{
    c->bridge = cmp_hash(blej_bridge(s_line, sizeof(s_line), s, now, true));
    send_line(s_line, blej_bridge(s_line, sizeof(s_line), s, now, false));
    c->last_bridge_ms = now;
}

static void send_show(const bridge_state_t *s, uint32_t now, sent_t *c)
{
    c->show = cmp_hash(blej_show(s_line, sizeof(s_line), &s->show, now, true));
    send_line(s_line, blej_show(s_line, sizeof(s_line), &s->show, now, false));
    c->show_ms = now;
}

static void send_modules(const bridge_state_t *s, uint32_t now, sent_t *c)
{
    for (unsigned i = 0; i < s->modules.n; i++) {
        c->mod[i] = cmp_hash(blej_module(s_line, sizeof(s_line), &s->modules.e[i], now, true));
        send_line(s_line, blej_module(s_line, sizeof(s_line), &s->modules.e[i], now, false));
    }
    c->n = s->modules.n;
    size_t n = blej_modules_end(s_line, sizeof(s_line), &s->modules);
    c->ids = cmp_hash(n);
    send_line(s_line, n);
}

/* Fired-cue lines: all of them (force), or the ones that changed. */
static void send_fired(const bridge_state_t *s, uint32_t now, sent_t *c, bool force)
{
    if (s->fired.n != c->fired_n) force = true;
    for (unsigned i = 0; i < s->fired.n && i < COBRA_FIRED_MAX; i++) {
        uint32_t h = cmp_hash(blej_fired(s_line, sizeof(s_line), &s->fired.e[i], now, true));
        if (!force && h == c->fired[i]) continue;
        c->fired[i] = h;
        send_line(s_line, blej_fired(s_line, sizeof(s_line), &s->fired.e[i], now, false));
    }
    c->fired_n = s->fired.n;
}

/* Fired this session: fired_session and every fired_cues line, all of them when anything in them changed. */
static uint32_t shots_hash(const bridge_state_t *s, uint32_t now)
{
    uint32_t h = cmp_hash(blej_fired_session(s_line, sizeof(s_line), s, now, true));
    for (unsigned i = 0; i < s->shots.n && i < COBRA_SHOT_CHANNELS; i++)
        h = h * 16777619u ^ cmp_hash(blej_fired_cues(s_line, sizeof(s_line), &s->shots.ch[i], now, true));
    return h;
}

static void send_shots(const bridge_state_t *s, uint32_t now, sent_t *c, bool force)
{
    uint32_t h = shots_hash(s, now);
    if (!force && h == c->shots) return;
    c->shots = h;
    send_line(s_line, blej_fired_session(s_line, sizeof(s_line), s, now, false));
    for (unsigned i = 0; i < s->shots.n && i < COBRA_SHOT_CHANNELS; i++)
        send_line(s_line, blej_fired_cues(s_line, sizeof(s_line), &s->shots.ch[i], now, false));
}

static void send_snapshot(bridge_state_t *s, sent_t *c)
{
    bridge_state_snapshot(s);
    uint32_t now = bridge_now_ms();
    send_bridge(s, now, c);
    c->remote = cmp_hash(blej_remote(s_line, sizeof(s_line), s, now, true));
    send_line(s_line, blej_remote(s_line, sizeof(s_line), s, now, false));
    send_show(s, now, c);
    for (unsigned i = 0; i < s->usb_dev_n && i < USB_DEVS_MAX; i++)
        send_line(s_line, blej_usbdev(s_line, sizeof(s_line), &s->usb_devs[i]));
    send_fired(s, now, c, true);
    send_shots(s, now, c, true);
    send_modules(s, now, c);   /* modules_end comes last: the snapshot is complete */
    c->primed = true;
}

static void send_frames(bridge_state_t *s)
{
    bridge_state_snapshot(s);
    uint32_t n = s->frame_count;
    for (uint32_t i = 0; i < n; i++) {   /* oldest first */
        const frame_log_t *f = &s->frames[(s->frame_head + LOG_FRAMES - n + i) % LOG_FRAMES];
        if (!send_line(s_line, blej_frame(s_line, sizeof(s_line), f))) return;
    }
    send_line(s_line, blej_frames_end(s_line, sizeof(s_line), n));
}

static void push_changes(bridge_state_t *s, sent_t *c)
{
    bridge_state_snapshot(s);
    uint32_t now = bridge_now_ms();

    if (cmp_hash(blej_bridge(s_line, sizeof(s_line), s, now, true)) != c->bridge) send_bridge(s, now, c);

    uint32_t h = cmp_hash(blej_remote(s_line, sizeof(s_line), s, now, true));
    if (h != c->remote) {
        c->remote = h;
        send_line(s_line, blej_remote(s_line, sizeof(s_line), s, now, false));
    }

    /* Script progress changes about every 100 ms while a script plays: rate-limited. A change held back
       here still differs at the next check, so the last state (running false) is always sent. */
    if (now - c->show_ms >= SHOW_MIN_MS &&
        cmp_hash(blej_show(s_line, sizeof(s_line), &s->show, now, true)) != c->show)
        send_show(s, now, c);

    send_fired(s, now, c, false);
    send_shots(s, now, c, false);

    /* A module added or removed: the whole list again, ending in modules_end (its ids). */
    if (cmp_hash(blej_modules_end(s_line, sizeof(s_line), &s->modules)) != c->ids || c->n != s->modules.n) {
        send_modules(s, now, c);
        return;
    }
    for (unsigned i = 0; i < s->modules.n; i++) {
        h = cmp_hash(blej_module(s_line, sizeof(s_line), &s->modules.e[i], now, true));
        if (h == c->mod[i]) continue;
        c->mod[i] = h;
        send_line(s_line, blej_module(s_line, sizeof(s_line), &s->modules.e[i], now, false));
    }
}

static void status_task(void *arg)
{
    (void)arg;
    bridge_state_t *snap = malloc(sizeof(*snap));   /* ~8 KB: kept for the life of the task */
    if (!snap) {
        ESP_LOGE(TAG, "no memory for the state snapshot; BLE status link stopped");
        vTaskDelete(NULL);
        return;
    }
    const esp_app_desc_t *app = esp_app_get_description();
    sent_t sent = { 0 };
    uint32_t last_check = 0;

    for (;;) {
        cmd_item_t it;
        bool got = xQueueReceive(s_cmdq, &it, pdMS_TO_TICKS(50)) == pdTRUE;
        if (!live()) {
            sent.primed = false;   /* the next subscription starts with a full snapshot */
            continue;
        }
        if (got) {
            switch (it.kind) {
            case CMD_SUBSCRIBED: {
                /* The hello says whether the bridge has HTTP control, and of which classes. */
                const char *ctl = control_word(&bridge_state_lock()->ctl);   /* a string literal */
                bridge_state_unlock();
                send_line(s_line, blej_hello(s_line, sizeof(s_line), app->project_name, app->version,
                                             bridge_device_id(), bridge_now_ms(), ctl));
                send_snapshot(snap, &sent);
                break;
            }
            case BLEJ_CMD_SNAPSHOT:
                send_snapshot(snap, &sent);
                break;
            case BLEJ_CMD_FRAMES:
                send_frames(snap);
                break;
            case BLEJ_CMD_PING:
                send_line(s_line, blej_pong(s_line, sizeof(s_line), bridge_now_ms()));
                break;
            case BLEJ_CMD_TOO_LONG:
                send_line(s_line, blej_error(s_line, sizeof(s_line), "command too long", it.text));
                break;
            default:
                send_line(s_line, blej_error(s_line, sizeof(s_line), "unknown command", it.text));
                break;
            }
            continue;
        }
        if (!sent.primed) continue;
        uint32_t now = bridge_now_ms();
        if (now - last_check >= CHECK_EVERY_MS) {
            last_check = now;
            push_changes(snap, &sent);
        }
        if (now - sent.last_bridge_ms >= HEARTBEAT_MS) {
            bridge_state_snapshot(snap);
            send_bridge(snap, bridge_now_ms(), &sent);
        }
    }
}

/* ---------------------------------------------------------------- start-up */

static void fail(const char *what, int code)
{
    ESP_LOGE(TAG, "%s failed: %d; Bluetooth status link not running", what, code);
    bridge_state_t *st = bridge_state_lock();
    snprintf(st->ble.err, sizeof(st->ble.err), "%s (%d)", what, code);
    bridge_state_unlock();
}

void ble_link_start(void)
{
    uint8_t mac[6];
    esp_read_mac(mac, ESP_MAC_WIFI_SOFTAP);   /* same suffix as the soft-AP SSID */
    snprintf(s_name, sizeof(s_name), "cobra-bridge-%02X%02X", mac[4], mac[5]);
    bridge_state_t *st = bridge_state_lock();
    memcpy(st->ble.name, s_name, sizeof(st->ble.name));
    st->ble.mtu = BLE_ATT_MTU_DFLT;
    bridge_state_unlock();

    s_cmdq = xQueueCreate(8, sizeof(cmd_item_t));
    if (!s_cmdq) {
        fail("queue", 0);
        return;
    }
    blej_cmd_reader_init(&s_reader);

    esp_err_t err = nimble_port_init();   /* also starts the controller */
    if (err != ESP_OK) {
        fail("nimble init", err);
        return;
    }
    ble_hs_cfg.sync_cb = on_sync;
    ble_hs_cfg.reset_cb = on_reset;

    ble_svc_gap_init();
    ble_svc_gatt_init();
    int rc = ble_gatts_count_cfg(s_svcs);
    if (rc == 0) rc = ble_gatts_add_svcs(s_svcs);
    if (rc) {
        fail("gatt services", rc);
        return;
    }
    rc = ble_svc_gap_device_name_set(s_name);
    if (rc) ESP_LOGW(TAG, "device name: %d", rc);

    if (xTaskCreate(status_task, "ble_status", 4096, NULL, 3, NULL) != pdPASS) {
        fail("status task", 0);
        return;
    }
    nimble_port_freertos_init(host_task);
}
