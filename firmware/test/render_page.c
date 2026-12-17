/*
 * Renders the diagnostics page on the host from the verified session frames,
 * for reviewing the layout without hardware:
 *     make -C firmware/test page      -> firmware/test/build/page.html
 * The state is filled by the same decoders and module walk/merge code the
 * firmware uses. The module table shows one fresh module (36M, continuity on
 * cues 2 and 18 on bank A) and one stale one (18M, not heard for 42 s, wire on
 * cue 1). Frames are the verified ones; timestamps, counters and the
 * continuity on the 36M are made up.
 * The USB device table shows a dock: a hub on the root port, an Ethernet
 * adapter and the 18R2 behind it (18R2 strings from docs/investigation.md;
 * the hub, the Ethernet adapter and the host counters are made up).
 */
#include <stdio.h>
#include <string.h>

#include "page.h"

static bridge_state_t st;

static void frame(uint32_t t, bool tx, const uint8_t *f, size_t n)
{
    frame_log_t *e = &st.frames[st.frame_head];
    e->t_ms = t;
    e->tx = tx;
    e->len = (uint8_t)n;
    memcpy(e->bytes, f, n < LOG_FRAME_BYTES ? n : LOG_FRAME_BYTES);
    st.frame_head = (st.frame_head + 1) % LOG_FRAMES;
    if (st.frame_count < LOG_FRAMES) st.frame_count++;
}

static void event(uint32_t t, const char *text)
{
    event_log_t *e = &st.events[st.event_head];
    e->t_ms = t;
    snprintf(e->text, sizeof(e->text), "%s", text);
    st.event_head = (st.event_head + 1) % LOG_EVENTS;
    if (st.event_count < LOG_EVENTS) st.event_count++;
}

static void usb_dev(uint8_t addr, uint16_t vid, uint16_t pid, uint8_t cls, uint8_t parent, uint8_t port,
                    const uint8_t *ifs, uint8_t n_if, const char *manu, const char *prod)
{
    usb_dev_entry_t *e = &st.usb_devs[st.usb_dev_n++];
    memset(e, 0, sizeof(*e));
    e->addr = addr;
    e->vid = vid;
    e->pid = pid;
    e->dev_class = cls;
    e->speed = 1;
    e->parent_addr = parent;
    e->parent_port = port;
    e->n_if = n_if;
    memcpy(e->if_class, ifs, n_if < USB_DEV_IFACES ? n_if : USB_DEV_IFACES);
    snprintf(e->manufacturer, sizeof(e->manufacturer), "%s", manu);
    snprintf(e->product, sizeof(e->product), "%s", prod);
}

static void write_file(void *ctx, const char *d, size_t n)
{
    fwrite(d, 1, n, ctx);
}

#define F(t, tx, ...) do { static const uint8_t b[] = { __VA_ARGS__ }; frame(t, tx, b, sizeof b); \
                           if (!(tx)) last = b, lastn = sizeof b; } while (0)

/* Real module records (verified.md). A cont row overrides the low six bits of bytes 6-8
   (continuity); a first value of 0xff keeps the record as it is. */
static const uint8_t REC_36A[] = { 0x45,0x13,0x01,0x01,0x00,0x00,0x80,0x00,0x00,0x07,0x00,0x00,0x99,0x0a,0x00,0x00,0x00,0xa4,0x28 };
static const uint8_t REC_36B[] = { 0x45,0x13,0x01,0x01,0x00,0x01,0x80,0x00,0x40,0x07,0x00,0x01,0x99,0x0a,0x00,0x00,0x00,0xa4,0x6a };
static const uint8_t REC_18M[] = { 0x45,0x13,0x01,0x01,0x00,0x02,0x00,0x00,0x40,0x16,0x00,0x02,0x88,0x0a,0x00,0x00,0x02,0xa4,0xec };
static const uint8_t REC_START[] = { 0x45,0x13,0x01,0x01,0xff,0xfe,0,0,0,0,0,0,0,0,0,0xff,0xff,0xa4,0xf9 };
static const uint8_t REC_END[] = { 0x45,0x13,0x01,0x01,0xff,0xff,0,0,0,0,0,0,0,0,0,0xff,0xff,0xa4,0xfa };

/* One walk through the same core code the firmware uses: TX 6c <id>, RX record, ... */
static void walk(uint32_t t, const uint8_t *const *recs, const uint8_t (*cont)[3], size_t n)
{
    cobra_walk_t w;
    cobra_walk_start(&w);
    for (size_t i = 0; i < n && cobra_walk_running(&w); i++, t += 300) {
        uint8_t tx[4] = { 0x6c, (uint8_t)(w.next_id >> 8), (uint8_t)w.next_id, 0 };
        tx[3] = cobra_checksum(tx, 3);
        frame(t, true, tx, sizeof tx);
        uint8_t rx[19];
        memcpy(rx, recs[i], sizeof rx);
        if (cont && cont[i][0] != 0xff) {
            rx[6] = (uint8_t)((rx[6] & 0xC0) | cont[i][0]);
            rx[7] = (uint8_t)((rx[7] & 0xC0) | cont[i][1]);
            rx[8] = (uint8_t)((rx[8] & 0xC0) | cont[i][2]);
            rx[18] = cobra_checksum(rx, 18);
        }
        frame(t + 1, false, rx, sizeof rx);
        cobra_module_t m;
        cobra_decode_module(rx, sizeof rx, &m);
        cobra_walk_reply(&w, &st.modules, &m, t + 1);
    }
    st.walk_t_ms = t - 299;
    st.walk_end = w.state;
    st.walk_records = w.n_records;
    st.walks++;
}

int main(int argc, char **argv)
{
    const uint8_t *last = NULL;
    size_t lastn = 0;
    uint8_t devinfo[19] = { 0x61,0x13,0x01,0x01,0x01,0x06,0x01,0x09,0x72,0,0,0,0x03,0,0,0,0,0,0 };
    devinfo[18] = cobra_checksum(devinfo, 18);

    event(2100, "opened 2504:0300");
    event(1400000, "watchdog: no valid frame for 5 s; closing and re-opening");
    event(1400400, "opened 2504:0300");
    event(1500900, "ctl 192.168.1.20 flash module 1 off: sent 3x to address 0 (parent)");

    /* Connect: device info, ack, status, pingback, refresh, wait 5 s, walk. */
    F(1400700, true, 0x61, 0x61);
    frame(1400702, false, devinfo, sizeof devinfo);
    cobra_decode_devinfo(devinfo, sizeof devinfo, &st.devinfo);
    st.have_devinfo = true;
    F(1401000, true, 0x31,0x01,0x01,0x00,0x33);
    F(1401300, true, 0x66, 0x66);
    F(1401301, false, 0x41,0x10,0x01,0x01,0x00,0x00,0x09,0x01,0x00,0x00,0x00,0x00,0x01,0x00,0x65,0xc3);
    st.have_status = cobra_decode_status(last, lastn, &st.status);
    st.status_t_ms = 1401301;
    F(1401600, true, 0x60, 0x60);
    F(1401900, true, 0x63, 0x63);
    st.refresh_t_ms = 1401900;
    {   /* After the refresh only the 36M is back: FFFE, 0, 1, FFFF. */
        const uint8_t *r[] = { REC_START, REC_36A, REC_36B, REC_END };
        walk(1406900, r, NULL, 4);
    }
    {   /* Heartbeat module byte 2 later: rotating queue 2, 0, 1, 2. 18M with a wire on cue 1. */
        const uint8_t *r[] = { REC_18M, REC_36A, REC_36B, REC_18M };
        const uint8_t c[][3] = { { 0x01, 0x00, 0x00 }, { 0x00, 0x00, 0x00 }, { 0x00, 0x00, 0x00 }, { 0x01, 0x00, 0x00 } };
        walk(1487900, r, c, 4);
    }
    {   /* Latest walk: 0, 1, 0 - the 18M was left out and goes stale (42 s). 36M bank A: cues 2 and 18. */
        const uint8_t *r[] = { REC_36A, REC_36B, REC_36A };
        const uint8_t c[][3] = { { 0x02, 0x00, 0x20 }, { 0xff, 0, 0 }, { 0x02, 0x00, 0x20 } };
        walk(1527800, r, c, 3);
    }
    F(1530000, false, 0x30,0x09,0x01,0x01,0x00,0x02,0x00,0x20,0x5d);
    st.have_notice = cobra_decode_notice(last, lastn, &st.notice);

    st.started = true;
    st.usb = USB_OPEN;
    st.open_t_ms = 1400400;
    st.vid = 0x2504;
    st.pid = 0x0300;
    st.opens = 2;
    st.rx_frames = 1534; st.tx_frames = 41; st.rx_by_type_notice = 1520; st.rx_by_type_status = 3;
    st.rx_by_type_module = 10; st.rx_by_type_devinfo = 1; st.watchdog_trips = 1;
    st.last_rx_ms = 1530000;
    st.first_rx_ms = 2350;
    st.root_power_cycles = 1;

    {   /* USB host: a dock (hub + Ethernet) with the 18R2 behind it. */
        static const uint8_t hub_if[] = { 0x09 }, eth_if[] = { 0xFF }, cobra_if[] = { 0x02, 0x0A };
        usb_dev(1, 0x2109, 0x2817, 0x09, 0, 1, hub_if, 1, "VIA Labs, Inc.", "USB2.0 Hub");
        usb_dev(2, 0x0BDA, 0x8153, 0x00, 1, 2, eth_if, 1, "Realtek", "USB 10/100/1000 LAN");
        usb_dev(3, 0x2504, 0x0300, 0x02, 1, 4, cobra_if, 2, "COBRA FIRING SYSTEMS", "COBRA 18R2");
        st.usb_dev_listed = 3;
        st.usb_scans = 715;
        st.usb_scan_t_ms = 1530100;
        st.lib_num_devices = 3;
        st.lib_num_clients = 2;
        st.cdc_new_dev_cbs = 3;
        st.cdc_new_dev_vid = 0x2504;
        st.cdc_new_dev_pid = 0x0300;
        st.cdc_new_dev_t_ms = 1900;
        st.host_new_dev_events = 3;
        st.open_attempts = 3;
        snprintf(st.open_err, sizeof(st.open_err), "ESP_ERR_NOT_FOUND");
        st.open_err_t_ms = 1400000;
    }

    /* Bluetooth: one client connected (made-up counters). */
    st.ble.up = true;
    snprintf(st.ble.name, sizeof(st.ble.name), "cobra-bridge-1A2B");
    st.ble.connected = true;
    st.ble.subscribed = true;
    st.ble.mtu = 185;
    st.ble.connections = 2;
    st.ble.lines_sent = 412;
    st.ble.cmds_received = 3;

    /* WiFi: joined a home network (made-up SSID, address and RSSI); firmware after an OTA update. */
    snprintf(st.net.ap_ssid, sizeof(st.net.ap_ssid), "cobra-bridge-1A2B");
    snprintf(st.net.hostname, sizeof(st.net.hostname), "cobra-bridge");
    st.net.mdns_up = true;
    st.net.sta = STA_CONNECTED;
    snprintf(st.net.sta_ssid, sizeof(st.net.sta_ssid), "Home <WiFi> \"5G\"");
    st.net.sta_pass_set = true;
    st.net.sta_ip[0] = 192, st.net.sta_ip[1] = 168, st.net.sta_ip[2] = 1, st.net.sta_ip[3] = 50;
    st.net.rssi = -61;
    static const uint8_t BSSID[6] = { 0xa4, 0x2b, 0xb0, 0x01, 0xfe, 0x0c };
    memcpy(st.net.bssid, BSSID, 6);
    st.net.channel = 6;
    st.ctl.enabled = true;
    st.ctl.settings = true;
    st.ctl.firing = true;
    st.ctl.maint = true;
    /* Fired cues read after the fire below, and the verified BridgeTest script. */
    cobra_fired_t fc = { .channel = 5, .width = 2, .fired = 1u | 1u << 17, .last = 1u | 1u << 17 };
    cobra_fired_merge(&st.fired, &fc, 1501000);
    fc.channel = 2, fc.fired = 1u, fc.last = 0;
    cobra_fired_merge(&st.fired, &fc, 1501000);
    st.fired_walk_t_ms = 1501200;
    st.fired_walk_replies = 3;
    snprintf(st.fired_walk_end, sizeof(st.fired_walk_end), "end marker");
    cobra_script_hdr_t sh = { .id = 0, .button1 = -1, .button2 = -1, .events = 5, .length_cs = 500 };
    snprintf(sh.name, sizeof(sh.name), "BridgeTest");
    int slot = cobra_scripts_add(&st.scripts, &sh);
    st.scripts.s[slot].stored = 5;
    st.scripts.s[slot].events_done = true;
    st.scripts_t_ms = 1400000;
    {   /* BridgeTest playing: the 0x46 frame verified on 6.1.9 (4.83 s, next event 3), 40 ms before the render. */
        static const uint8_t P1[] = { 0x46, 0x13, 0x01, 0x01, 0x00, 0x00, 0x01, 0xe3, 0x00, 0x00, 0x03, 0x00, 0x00,
                                      0x00, 0x00, 0x00, 0x05, 0x57, 0x9e };
        st.show.count = 48;
        st.show.t_ms = 1530860;
        st.show.raw_n = sizeof P1;
        memcpy(st.show.raw, P1, sizeof P1);
        st.show.decoded = cobra_decode_progress(P1, sizeof P1, &st.show.p);
        st.show.have_script = true;
        st.show.script = 0;
    }
    snprintf(st.scripts_end, sizeof(st.scripts_end), "done");
    st.ctl.accepted = 2;
    st.ctl.refused = 1;
    st.ctl.have_last = true;
    st.ctl.last_t_ms = 1500900;   /* 30 s before the render time */
    st.ctl.last_src[0] = 192, st.ctl.last_src[1] = 168, st.ctl.last_src[2] = 1, st.ctl.last_src[3] = 20;
    snprintf(st.ctl.last_cmd, sizeof(st.ctl.last_cmd), "fire channel 5 cues 1,18");
    snprintf(st.ctl.last_result, sizeof(st.ctl.last_result),
             "sent 1x; status read at 0.3 s and 1.5 s, module walk at 0.6 s");
    snprintf(st.ctl.last_frame, sizeof(st.ctl.last_frame), "67 00 05 01 00 02 6f");
    snprintf(st.fw.version, sizeof(st.fw.version), "d8d8ed6-dirty+20261204.153012");
    snprintf(st.fw.partition, sizeof(st.fw.partition), "ota_1");
    snprintf(st.fw.last_result, sizeof(st.fw.last_result), "accepted into ota_1, rebooting");

    FILE *f = fopen(argc > 1 ? argv[1] : "page.html", "w");
    if (!f) return 1;
    page_render(&st, 1530900, write_file, f);
    fclose(f);

    /* The WiFi page: as seen over the soft-AP (scan and forms) and over the LAN (state only). */
    f = fopen(argc > 2 ? argv[2] : "wifi.html", "w");
    if (!f) return 1;
    page_render_wifi(&st.net, 1530900, true, NULL, false, write_file, f);
    fclose(f);
    f = fopen(argc > 3 ? argv[3] : "wifi_lan.html", "w");
    if (!f) return 1;
    page_render_wifi(&st.net, 1530900, false, NULL, false, write_file, f);
    fclose(f);

    /* The soft-AP page in the other states, next to wifi.html: nothing saved; joining (address step,
       after a failed attempt); and failing with a wrong password (the made-up network from above). */
    const char *dir = argc > 2 ? argv[2] : "wifi.html";
    const char *slash = strrchr(dir, '/');
    int dlen = slash ? (int)(slash - dir + 1) : 0;
    static const struct { const char *name; sta_state_t sta; bool assoc; uint32_t retries; uint8_t reason; } V[] = {
        { "wifi_new.html", STA_NOT_CONFIGURED, false, 0, 0 },
        { "wifi_joining.html", STA_CONNECTING, true, 1, 201 },
        { "wifi_fail.html", STA_RETRY_WAIT, false, 3, 15 },
    };
    for (size_t i = 0; i < sizeof(V) / sizeof(V[0]); i++) {
        net_status_t n = st.net;
        n.sta = V[i].sta;
        n.sta_associated = V[i].assoc;
        n.retries = V[i].retries;
        n.last_reason = V[i].reason;
        n.retry_at_ms = 1530900 + 3500;
        if (n.sta == STA_NOT_CONFIGURED) n.sta_ssid[0] = 0;
        char path[512];
        snprintf(path, sizeof(path), "%.*s%s", dlen, dir, V[i].name);
        f = fopen(path, "w");
        if (!f) return 1;
        page_render_wifi(&n, 1530900, true, NULL, false, write_file, f);
        fclose(f);
    }
    return 0;
}
