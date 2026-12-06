/*
 * The diagnostics page as HTML. Depends only on bridge_state.h, so it also
 * builds on the host (firmware/test/render_page.c) for reviewing the layout.
 */
#include "page.h"

#include "status_led_logic.h"

#include <inttypes.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>

typedef struct {
    page_write_fn write;
    void *ctx;
    char buf[1024];
    size_t len;
} out_t;

static void flush_out(out_t *o)
{
    if (o->len) o->write(o->ctx, o->buf, o->len);
    o->len = 0;
}

static void outf(out_t *o, const char *fmt, ...) __attribute__((format(printf, 2, 3)));
static void outf(out_t *o, const char *fmt, ...)
{
    /* Format straight into the buffer; if it does not fit, send what is there and retry.
       A single piece longer than the whole buffer is cut (none is, by design). */
    for (int attempt = 0; attempt < 2; attempt++) {
        size_t room = sizeof(o->buf) - o->len;
        va_list ap;
        va_start(ap, fmt);
        int n = vsnprintf(o->buf + o->len, room, fmt, ap);
        va_end(ap);
        if (n < 0) return;
        if ((size_t)n < room) {
            o->len += (size_t)n;
            return;
        }
        if (attempt == 0 && o->len) {
            flush_out(o);
            continue;
        }
        o->len = sizeof(o->buf) - 1;   /* cut */
        return;
    }
}

static void fmt_time(char *b, size_t cap, uint32_t ms)
{
    snprintf(b, cap, "%" PRIu32 ".%03" PRIu32, ms / 1000, ms % 1000);
}

static const char *mode_name(const cobra_status_t *s)
{
    if (s->test) return "TEST";
    if (s->armed) return "ARMED";
    return "unknown";
}

static void continuity(char *b, size_t cap, uint32_t bits)
{
    size_t k = 0;
    b[0] = 0;
    for (int cue = 0; cue < 18 && k + 4 < cap; cue++)
        if (bits & (1u << cue)) k += (size_t)snprintf(b + k, cap - k, "%s%d", k ? "," : "", cue + 1);
    if (!k) snprintf(b, cap, "none");
}

static const char *class_name(uint8_t c)
{
    switch (c) {
    case 0x00: return "per interface";
    case 0x01: return "audio";
    case 0x02: return "CDC";
    case 0x03: return "HID";
    case 0x08: return "mass storage";
    case 0x09: return "hub";
    case 0x0A: return "CDC data";
    case 0x0E: return "video";
    case 0x11: return "billboard";
    case 0xE0: return "wireless";
    case 0xEF: return "misc";
    case 0xFF: return "vendor";
    }
    return "";
}

static const char *speed_name(uint8_t sp)
{
    return sp == 0 ? "low" : sp == 1 ? "full" : sp == 2 ? "high" : "?";
}

static bool is_cobra(uint16_t vid, uint16_t pid)
{
    return vid == 0x2504 && pid == 0x0300;
}

static void out_escaped(out_t *o, const char *text)
{
    for (const char *c = text; *c; c++) {
        if (*c == '<') outf(o, "&lt;");
        else if (*c == '>') outf(o, "&gt;");
        else if (*c == '&') outf(o, "&amp;");
        else outf(o, "%c", *c);
    }
}

/* For text inside an attribute value in double quotes (and anywhere else). */
static void out_attr(out_t *o, const char *text, size_t max)
{
    for (size_t i = 0; i < max && text[i]; i++) {
        char c = text[i];
        if (c == '<') outf(o, "&lt;");
        else if (c == '>') outf(o, "&gt;");
        else if (c == '&') outf(o, "&amp;");
        else if (c == '"') outf(o, "&quot;");
        else if (c == '\'') outf(o, "&#39;");
        else if ((unsigned char)c < 0x20) outf(o, "?");
        else outf(o, "%c", c);
    }
}

static void fmt_ago(char *b, size_t cap, uint32_t now, uint32_t t_ms)
{
    uint32_t d = now - t_ms;
    snprintf(b, cap, "%" PRIu32 ".%" PRIu32 " s ago", d / 1000, d % 1000 / 100);
}

/* Host side: open attempts, callbacks, library flags, and every device the host library has. */
static void render_usb_host(out_t *o, const bridge_state_t *s, uint32_t now)
{
    char t[24];
    outf(o, "<h2>USB host</h2><table>");
    outf(o, "<tr><th>18R2 open attempts</th><td>%" PRIu32 " (%" PRIu32 " failed in a row)</td></tr>",
         s->open_attempts, s->open_fails_in_row);
    if (s->open_err[0]) {
        fmt_ago(t, sizeof(t), now, s->open_err_t_ms);
        outf(o, "<tr><th>last open error</th><td>%s, %s%s</td></tr>", s->open_err, t,
             !strcmp(s->open_err, "ESP_ERR_NOT_FOUND") ? " <small>(no 2504:0300 in the device list)</small>"
             : !strcmp(s->open_err, "ESP_ERR_NOT_SUPPORTED") ? " <small>(often: no free host channel)</small>" : "");
    } else {
        outf(o, "<tr><th>last open error</th><td>none</td></tr>");
    }
    outf(o, "<tr><th>CDC new-device callbacks</th><td>%" PRIu32, s->cdc_new_dev_cbs);
    if (s->cdc_new_dev_cbs) {
        fmt_ago(t, sizeof(t), now, s->cdc_new_dev_t_ms);
        outf(o, ", last %04X:%04X %s", s->cdc_new_dev_vid, s->cdc_new_dev_pid, t);
    }
    outf(o, "</td></tr><tr><th>host client events</th><td>new device %" PRIu32 ", device gone %" PRIu32 "</td></tr>",
         s->host_new_dev_events, s->host_dev_gone_events);
    outf(o, "<tr><th>host library flags</th><td>%" PRIu32 " event(s): NO_CLIENTS %" PRIu32 ", ALL_FREE %" PRIu32
            " (seen 0x%02" PRIX32 ")</td></tr>",
         s->lib_flag_events, s->lib_no_clients, s->lib_all_free, s->lib_flags_seen);
    outf(o, "<tr><th>recovery</th><td>");
    if (s->recover_cycles) {
        fmt_ago(t, sizeof(t), now, s->recover_cycle_t_ms);
        outf(o, "<span class=w>recovering</span>: %" PRIu32 " power cycle(s) so far, last %s", s->recover_cycles, t);
        if ((int32_t)(s->recover_next_ms - now) > 0)
            outf(o, "; next allowed in %" PRIu32 " s", (s->recover_next_ms - now + 999) / 1000);
    } else {
        outf(o, "not recovering");
    }
    outf(o, "; %" PRIu32 " root port power cycle(s) since boot; %" PRIu32 " session(s) ended by a failed write</td></tr>",
         s->root_power_cycles, s->tx_fail_ends);
    if (s->first_rx_ms) {
        fmt_time(t, sizeof(t), s->first_rx_ms);
        outf(o, "<tr><th>first frame after boot</th><td>%s s</td></tr>", t);
    } else {
        outf(o, "<tr><th>first frame after boot</th><td>none yet</td></tr>");
    }
    if (s->usb_scans)
        outf(o, "<tr><th>host library</th><td>%d device(s), %d client(s)</td></tr>", s->lib_num_devices, s->lib_num_clients);
    outf(o, "</table>");

    /* Devices */
    outf(o, "<h2>USB devices seen</h2>");
    if (!s->usb_scans) {
        outf(o, "no scan yet%s%s", s->usb_scan_err[0] ? ": " : "", s->usb_scan_err);
        return;
    }
    fmt_ago(t, sizeof(t), now, s->usb_scan_t_ms);
    outf(o, "%u device(s) listed, scanned %s", s->usb_dev_listed, t);
    if (s->usb_scan_err[0]) outf(o, " &middot; <span class=w>list error %s</span>", s->usb_scan_err);
    if (s->usb_dev_listed > s->usb_dev_n) outf(o, " &middot; %u not shown", s->usb_dev_listed - s->usb_dev_n);
    if (s->lib_num_devices > (int)s->usb_dev_listed)
        outf(o, " &middot; <span class=w>%d more in the host library, not fully enumerated</span>",
             s->lib_num_devices - (int)s->usb_dev_listed);
    outf(o, "<table><tr><th>addr</th><th>VID:PID</th><th>class</th><th>speed</th><th>parent</th>"
            "<th>interfaces</th><th>manufacturer / product</th></tr>");
    unsigned hubs = 0;
    bool cobra_listed = false;
    for (int i = 0; i < s->usb_dev_n; i++) {
        const usb_dev_entry_t *e = &s->usb_devs[i];
        if (e->err[0]) {
            outf(o, "<tr><td>%u</td><td colspan=6 class=w>open failed: %s</td></tr>", e->addr, e->err);
            continue;
        }
        bool cobra = is_cobra(e->vid, e->pid);
        cobra_listed |= cobra;
        if (e->dev_class == 0x09) hubs++;
        outf(o, "<tr><td>%u</td><td>%s%04X:%04X%s</td><td>%02X %s</td><td>%s</td><td>", e->addr,
             cobra ? "<b>" : "", e->vid, e->pid, cobra ? " (18R2)</b>" : "", e->dev_class, class_name(e->dev_class),
             speed_name(e->speed));
        if (e->parent_addr == 0) outf(o, "root");
        else if (e->parent_addr == 0xFF) outf(o, "? port %u", e->parent_port);
        else outf(o, "hub %u port %u", e->parent_addr, e->parent_port);
        outf(o, "</td><td>");
        int shown = e->n_if < USB_DEV_IFACES ? e->n_if : USB_DEV_IFACES;
        for (int k = 0; k < shown; k++) {
            const char *cn = class_name(e->if_class[k]);
            outf(o, "%s%02X%s%s", k ? ", " : "", e->if_class[k], *cn ? " " : "", cn);
        }
        if (e->n_if > shown) outf(o, ", +%u", e->n_if - shown);
        if (!e->n_if) outf(o, "-");
        outf(o, "</td><td>");
        out_escaped(o, e->manufacturer[0] ? e->manufacturer : "-");
        outf(o, " / ");
        out_escaped(o, e->product[0] ? e->product : "-");
        outf(o, "</td></tr>");
    }
    if (!s->usb_dev_n) outf(o, "<tr><td colspan=7>none</td></tr>");
    outf(o, "</table>");

    /* Host channel budget: every enumerated device keeps one for its control endpoint,
       every hub one more for its interrupt endpoint, and the open 18R2 two or three more. */
    bool open = s->usb == USB_OPEN;
    unsigned est = s->usb_dev_listed + hubs + (open ? 3u : 0u);
    outf(o, "Host channels in use (estimate): <b>%u of %d</b> &middot; 1 per device, +1 per hub, +3 while the "
            "18R2 is open.", est, USB_HOST_CHANNELS);
    if (!open && est + 3 > USB_HOST_CHANNELS)
        outf(o, " <span class=w>Not enough left to open the 18R2 (needs 3)%s.</span>",
             cobra_listed ? "" : est >= USB_HOST_CHANNELS ? "; none left to enumerate another device" : "");
    outf(o, "<br><small>Scanning reads descriptors cached at enumeration; it sends nothing on the bus "
            "and does not touch the 18R2 session.</small>");
}

static void render_network(out_t *o, const bridge_state_t *s, uint32_t now)
{
    const net_status_t *n = &s->net;
    outf(o, "<h2>Network</h2><table><tr><th>station</th><td>%s", sta_state_name(n->sta));
    if (n->sta == STA_RETRY_WAIT) {
        int32_t left = (int32_t)(n->retry_at_ms - now);
        outf(o, " (attempt %" PRIu32 " failed, reason %u; next in %" PRId32 " s)", n->retries, n->last_reason,
             left > 0 ? (left + 999) / 1000 : 0);
    }
    outf(o, "</td></tr><tr><th>SSID</th><td>");
    if (n->sta == STA_NOT_CONFIGURED) {
        outf(o, "-");
    } else {
        out_attr(o, n->sta_ssid, sizeof(n->sta_ssid));
        outf(o, " <small>(%s)</small>", n->sta_pass_set ? "password set" : "open network");
    }
    outf(o, "</td></tr>");
    if (n->sta == STA_CONNECTED) {
        outf(o, "<tr><th>IP address</th><td>%u.%u.%u.%u</td></tr>", n->sta_ip[0], n->sta_ip[1], n->sta_ip[2],
             n->sta_ip[3]);
        if (n->rssi) outf(o, "<tr><th>RSSI</th><td>%d dBm</td></tr>", n->rssi);
        else outf(o, "<tr><th>RSSI</th><td>-</td></tr>");
        if (n->channel)
            outf(o, "<tr><th>access point</th><td>%02x:%02x:%02x:%02x:%02x:%02x, channel %u</td></tr>", n->bssid[0],
                 n->bssid[1], n->bssid[2], n->bssid[3], n->bssid[4], n->bssid[5], n->channel);
        else
            outf(o, "<tr><th>access point</th><td>-</td></tr>");
    } else {
        outf(o, "<tr><th>IP address</th><td>-</td></tr><tr><th>RSSI</th><td>-</td></tr>"
                "<tr><th>access point</th><td>-</td></tr>");
    }
    outf(o, "<tr><th>hostname</th><td>");
    out_attr(o, n->hostname, sizeof(n->hostname));
    outf(o, "%s</td></tr><tr><th>soft-AP</th><td>", n->mdns_up ? ".local (mDNS)" : " <small>(mDNS not running)</small>");
    out_attr(o, n->ap_ssid, sizeof(n->ap_ssid));
    outf(o, ", always on</td></tr></table><a href=/wifi>WiFi settings</a> "
            "<small>(can only be changed from the bridge's own WiFi)</small>");
}

static void render_control(out_t *o, const bridge_state_t *s, uint32_t now)
{
    const control_status_t *c = &s->ctl;
    outf(o, "<h2>Control</h2><table><tr><th>settings control</th><td>%s</td></tr>",
         c->settings ? "<span class=w>enabled, no authentication</span> (POST /api/control/send)" : "no (not built in)");
    outf(o, "<tr><th>firing control</th><td>%s</td></tr>",
         c->firing ? "<span class=w>ENABLED, no authentication, no armed check</span> (POST /api/control/send)"
                   : "no (not built in)");
    outf(o, "<tr><th>maintenance</th><td>%s</td></tr>",
         c->maint ? "<span class=w>ENABLED, no authentication</span> (reboot remote, clear all scripts)"
                  : "no (not built in)");
    outf(o, "<tr><th>requests</th><td>%" PRIu32 " sent, %" PRIu32 " refused</td></tr>", c->accepted, c->refused);
    if (c->have_last) {
        char t[24];
        fmt_ago(t, sizeof(t), now, c->last_t_ms);
        outf(o, "<tr><th>last command</th><td>");
        out_attr(o, c->last_cmd, sizeof(c->last_cmd));
        outf(o, " <small>(from %u.%u.%u.%u, %s)</small></td></tr><tr><th>result</th><td>", c->last_src[0],
             c->last_src[1], c->last_src[2], c->last_src[3], t);
        out_attr(o, c->last_result, sizeof(c->last_result));
        outf(o, "</td></tr><tr><th>frame sent</th><td><code>");
        out_attr(o, c->last_frame[0] ? c->last_frame : "-", sizeof(c->last_frame));
        outf(o, "</code></td></tr>");
    } else {
        outf(o, "<tr><th>last command</th><td>none since boot</td></tr>");
    }
    outf(o, "</table><small>Settings: flash cues (0x81), remote channel (0x23), module channel (0x80), module "
            "mode (0x27), group disable (0x28), deadman (0x29), timecode (0x2A), module disable (0x32). Firing "
            "(bench only): TEST/ARM mode (0x21/0x22), fire cues (0x67), stop (0x71), fire disable (0x25), play "
            "(0x78/0x68), pause (0x69), resume (0x70), step (0x64), jump (0x72/0x73), alternates (0x74/0x75). "
            "Maintenance: reboot remote (0x24), clear all scripts (0x77). Reads: fired cues (0x6B/0x6D), "
            "scripts, refresh. All sent straight to the remote. The remote ignores the USB arm command: a "
            "person at the remote always arms. Anyone on this network can use it.</small>");
}

static void render_firmware(out_t *o, const bridge_state_t *s)
{
    const fw_status_t *f = &s->fw;
    outf(o, "<h2>Firmware</h2><table><tr><th>version</th><td>");
    out_attr(o, f->version, sizeof(f->version));
    outf(o, "</td></tr><tr><th>partition</th><td>");
    out_attr(o, f->partition, sizeof(f->partition));
    outf(o, "</td></tr><tr><th>state</th><td>%s</td></tr>",
         f->pending_verify ? "<span class=w>new image, pending verification (rolls back if it resets)</span>"
                           : "verified");
    if (f->rolled_back[0]) {
        outf(o, "<tr><th>rolled back</th><td class=w>the image in ");
        out_attr(o, f->rolled_back, sizeof(f->rolled_back));
        outf(o, " was rejected or rolled back</td></tr>");
    }
    if (f->upload_running)
        outf(o, "<tr><th>upload</th><td>%" PRIu32 " of %" PRIu32 " bytes</td></tr>", f->upload_done, f->upload_total);
    if (f->last_result[0]) {
        outf(o, "<tr><th>last upload</th><td>");
        out_attr(o, f->last_result, sizeof(f->last_result));
        outf(o, "</td></tr>");
    }
    outf(o, "</table><small>Updates: signed images only, via POST /api/ota (tools/deploy.py).</small>");
}

static void page_head(out_t *o, const char *title, bool refresh)
{
    outf(o, "<!DOCTYPE html><html><head><meta charset=utf-8>"
            "<meta name=viewport content='width=device-width,initial-scale=1'>"
            "%s<title>%s</title><style>"
            "body{font:14px system-ui,sans-serif;margin:8px}table{border-collapse:collapse;margin:4px 0 12px;display:block;overflow-x:auto}"
            "td,th{border:1px solid #ccc;padding:2px 6px;text-align:left}th{background:#eee}"
            "code{font:12px ui-monospace,monospace;white-space:pre}h2{font-size:16px;margin:12px 0 4px}"
            ".w{color:#b00}.ok{color:#070}tr.s td{color:#888;background:#f4f4f4}tr.s td.h{color:#b00}"
            "label{display:block;margin:6px 0}input[type=text],input[type=password]{width:16em}</style></head><body>",
         refresh ? "<meta http-equiv=refresh content=2>" : "", title);
}

void page_render_wifi(const net_status_t *n, bool from_softap, const char *msg, bool msg_ok, page_write_fn write,
                      void *ctx)
{
    out_t ob = { .write = write, .ctx = ctx, .len = 0 }, *o = &ob;
    page_head(o, "cobra bridge: WiFi", false);
    outf(o, "<b>COBRA 18R2 bridge</b> &middot; WiFi settings &middot; <a href=/>status page</a>");
    if (msg) {
        outf(o, "<p class=%s>", msg_ok ? "ok" : "w");
        out_attr(o, msg, 160);
        outf(o, "</p>");
    }
    outf(o, "<h2>Home network (station)</h2><table><tr><th>saved network</th><td>");
    if (n->sta == STA_NOT_CONFIGURED) {
        outf(o, "none");
    } else {
        out_attr(o, n->sta_ssid, sizeof(n->sta_ssid));
        outf(o, " <small>(%s)</small>", n->sta_pass_set ? "password set" : "open network");
    }
    outf(o, "</td></tr><tr><th>state</th><td>%s</td></tr>", sta_state_name(n->sta));
    if (n->sta == STA_CONNECTED)
        outf(o, "<tr><th>IP address</th><td>%u.%u.%u.%u</td></tr>", n->sta_ip[0], n->sta_ip[1], n->sta_ip[2],
             n->sta_ip[3]);
    outf(o, "</table>");

    if (!from_softap) {
        outf(o, "<p>WiFi settings can only be changed from the bridge's own network (");
        out_attr(o, n->ap_ssid, sizeof(n->ap_ssid));
        outf(o, ", http://192.168.4.1/wifi), not over the home network.</p></body></html>");
        flush_out(o);
        return;
    }

    outf(o, "<h2>Join a network</h2><form method=post action=/wifi>"
            "<label>Network name (SSID)<br><input type=text name=ssid maxlength=32 required value=\"");
    if (n->sta != STA_NOT_CONFIGURED) out_attr(o, n->sta_ssid, sizeof(n->sta_ssid));
    outf(o, "\"></label><label>Password<br><input type=password name=password maxlength=64 "
            "autocomplete=new-password></label>"
            "<label><input type=checkbox name=open value=1> open network (no password)</label>"
            "<button>Save and connect</button></form>"
            "<small>8-63 characters, or the 64-digit hex key. The password is stored on the bridge and never "
            "shown again. The bridge's own network stays on.</small>");
    if (n->sta != STA_NOT_CONFIGURED)
        outf(o, "<h2>Forget</h2><form method=post action=/wifi/forget>"
                "<button>Forget network</button></form>");
    outf(o, "</body></html>");
    flush_out(o);
}

void page_render(const bridge_state_t *s, uint32_t now, page_write_fn write, void *ctx)
{
    out_t ob = { .write = write, .ctx = ctx, .len = 0 }, *o = &ob;
    char t[24];

    page_head(o, "cobra bridge", true);
    fmt_time(t, sizeof(t), now);
    outf(o, "<b>COBRA 18R2 bridge</b> &middot; milestone 1, %s &middot; uptime %s s",
         s->ctl.firing     ? "status + <span class=w>FIRING, script and settings control (no auth)</span>"
         : s->ctl.enabled ? "status + <span class=w>bench control (no auth)</span>"
                          : "read-only", t);
    outf(o, "<br>firmware ");
    out_attr(o, s->fw.version[0] ? s->fw.version : "?", sizeof(s->fw.version));
    outf(o, " on ");
    out_attr(o, s->fw.partition[0] ? s->fw.partition : "?", sizeof(s->fw.partition));
    if (s->fw.pending_verify) outf(o, " <span class=w>(new image, not yet marked valid)</span>");
    led_inputs_t led;
    led_inputs_from_state(s, now, &led);
    outf(o, "<br>LED: %s <small>(connection only; says nothing about armed/safe)</small>",
         led_state_words(led_classify(&led)));

    /* USB */
    outf(o, "<h2>USB</h2><table><tr><th>state</th><td>%s</td></tr>", usb_state_name(s->usb));
    if (s->vid || s->pid)
        outf(o, "<tr><th>device</th><td>%04X:%04X%s</td></tr>", s->vid, s->pid,
             s->vid == 0x2504 && s->pid == 0x0300 ? " (COBRA 18R2)" : " <span class=w>(not an 18R2)</span>");
    if (s->last_rx_ms) {
        fmt_time(t, sizeof(t), now - s->last_rx_ms);
        outf(o, "<tr><th>last valid frame</th><td>%s s ago</td></tr>", t);
    }
    outf(o, "<tr><th>opens since boot</th><td>%" PRIu32 "</td></tr></table>", s->opens);
    render_usb_host(o, s, now);

    /* Remote */
    outf(o, "<h2>Remote</h2><table>");
    if (s->have_devinfo) {
        const cobra_devinfo_t *d = &s->devinfo;
        char sub = d->fw_sub >= 0x21 && d->fw_sub < 0x7f && d->fw_sub != '<' && d->fw_sub != '&' ? d->fw_sub : '?';
        outf(o, "<tr><th>type</th><td>%s (%u)</td></tr><tr><th>firmware</th><td>%u.%u.%u %c</td></tr>",
             d->device_type == 1 ? "18R2" : "other", d->device_type, d->fw_major, d->fw_minor, d->fw_rev, sub);
    } else {
        outf(o, "<tr><th>device info</th><td>not received</td></tr>");
    }
    if (s->have_status) {
        fmt_time(t, sizeof(t), now - s->status_t_ms);
        outf(o, "<tr><th>channel</th><td>%u</td></tr><tr><th>mode</th><td>%s (0x%02X)</td></tr>"
                "<tr><th>battery</th><td>P%u</td></tr><tr><th>status age</th><td>%s s</td></tr>",
             s->status.channel, mode_name(&s->status), s->status.mode, s->status.battery, t);
        outf(o, "<tr><th>status bytes 8-15</th><td><code>");
        for (unsigned i = 0; i < s->status.raw8_n && i < sizeof(s->status.raw8); i++)
            outf(o, i ? " %02x" : "%02x", s->status.raw8[i]);
        outf(o, "</code></td></tr>");
    } else {
        outf(o, "<tr><th>status</th><td>not received</td></tr>");
    }
    if (s->have_notice)
        outf(o, "<tr><th>last 0x30 flags</th><td>device %u, module %u, fired %u, byte 7 0x%02X</td></tr>",
             s->notice.device, s->notice.module, s->notice.fired, s->notice.extra);
    cobra_script_state_t ss;
    if (s->have_status && cobra_status_script(&s->status, &ss)) {
        outf(o, "<tr><th>script</th><td class=w>%s%s%s</td></tr>", ss.running ? "running" : "started (not running)",
             ss.awaiting_timecode ? ", awaiting timecode" : "", ss.awaiting_deadman ? ", awaiting deadman" : "");
        if (ss.have_event_index)
            outf(o, "<tr><th>script detail</th><td>event index %u (layout unverified), alternates %u / %u</td></tr>",
                 ss.event_index, ss.alt1, ss.alt2);
    }
    outf(o, "</table>");

    /* Script progress: the remote's own 0x46 frames while a script plays. */
    const show_status_t *sh = &s->show;
    outf(o, "<h2>Script progress</h2><table><tr><th>running</th><td>%s</td></tr>",
         show_running(sh, now) ? "<b class=w>yes</b>" : sh->count ? "no" : "no (no 0x46 since the USB open)");
    if (sh->have_script) outf(o, "<tr><th>script</th><td>%u <small>(as sent in play)</small></td></tr>", sh->script);
    if (sh->count) {
        if (sh->decoded) {
            outf(o, "<tr><th>elapsed</th><td>%" PRIu32 ".%02" PRIu32 " s</td></tr><tr><th>next event</th><td>",
                 sh->p.elapsed_cs / 100, sh->p.elapsed_cs % 100);
            if (sh->p.next_event == COBRA_PROGRESS_NONE) outf(o, "none (finished)</td></tr>");
            else outf(o, "%u</td></tr>", sh->p.next_event);
        }
        fmt_time(t, sizeof(t), now - sh->t_ms);
        outf(o, "<tr><th>last 0x46</th><td>%s s ago, %" PRIu32 " since the USB open</td></tr>"
                "<tr><th>last frame</th><td><code>", t, sh->count);
        for (unsigned i = 0; i < sh->raw_n && i < SHOW_RAW_MAX; i++) outf(o, i ? " %02x" : "%02x", sh->raw[i]);
        outf(o, "</code></td></tr>");
    }
    outf(o, "</table><small>Elapsed time (bytes 4-7) and next event (bytes 9-10) are decoded; the other bytes "
            "are unknown. At most one 0x46 a second goes into the frame log.</small>");

    /* Modules: merged by id; entries not heard for 30 s stay, dimmed, until 5 min. */
    outf(o, "<h2>Modules</h2>");
    unsigned stale = cobra_table_stale_count(&s->modules, now);
    outf(o, "%u record(s)", s->modules.n);
    if (stale) outf(o, ", %u not heard recently", stale);
    if (s->walk_t_ms) {
        fmt_time(t, sizeof(t), now - s->walk_t_ms);
        outf(o, " &middot; last walk %s s ago, %u returned (%s)", t, s->walk_records, cobra_walk_state_str(s->walk_end));
    }
    if (s->walk_running) outf(o, " &middot; walk in progress");
    else if (!s->walk_t_ms) outf(o, " &middot; no walk yet%s", s->refresh_t_ms ? ", waiting after refresh" : "");
    outf(o, "<table><tr><th>id</th><th>type</th><th>bank</th><th>channel</th><th>batteries</th>"
            "<th>signal dBm</th><th>igniter</th><th>key</th><th>armed</th><th>continuity</th><th>heard</th></tr>");
    for (int i = 0; i < s->modules.n; i++) {
        const cobra_module_entry_t *e = &s->modules.e[i];
        const cobra_module_t *m = &e->rec;
        bool old = cobra_entry_stale(e, now);
        char bank[8] = "-", cont[64];
        if (m->has_parent && m->type >= COBRA_MOD_36M && m->type <= COBRA_MOD_90M && m->id >= m->parent_id &&
            m->id - m->parent_id < 5)
            snprintf(bank, sizeof(bank), "%c", 'A' + (m->id - m->parent_id));
        continuity(cont, sizeof(cont), m->continuity);
        outf(o, "<tr%s><td>%u</td><td>%s</td><td>%s</td><td>%u</td><td>%u / %u</td><td>-%u</td>"
                "<td>%s %u.%u V</td><td>%s</td><td>%s</td><td>%s</td>",
             old ? " class=s" : "", m->id, cobra_module_type_name(m->type), bank, m->channel, m->batt1, m->batt2,
             m->signal_dbm, m->ematch ? "eMatch" : "clip-on", m->volts_x10 / 10, m->volts_x10 % 10,
             m->key_arm ? "ARM" : "TEST", m->armed ? "<b class=w>yes</b>" : "no", cont);
        uint32_t ago = (now - e->heard_ms) / 1000;
        if (old) outf(o, "<td class=h>not heard for %" PRIu32 " s</td></tr>", ago);
        else outf(o, "<td>%" PRIu32 " s ago</td></tr>", ago);
    }
    if (!s->modules.n) outf(o, "<tr><td colspan=11>none heard yet</td></tr>");
    outf(o, "</table><small>Batteries are 0-9 levels. Signal is dBm; closer to 0 is stronger. "
            "Dimmed rows have not been heard for %u s or more: they show the last values heard and are "
            "removed after %u minutes.</small>",
         (unsigned)(COBRA_MODULE_STALE_MS / 1000), (unsigned)(COBRA_MODULE_DROP_MS / 60000));

    /* Fired cues: 0x42 replies to 0x6B / 0x6D walks. */
    outf(o, "<h2>Fired cues</h2>%u channel(s)", s->fired.n);
    if (s->fired_walk_running) outf(o, " &middot; walk in progress");
    else if (s->fired_walk_t_ms) {
        fmt_time(t, sizeof(t), now - s->fired_walk_t_ms);
        outf(o, " &middot; last walk %s s ago, %u repl%s (", t, s->fired_walk_replies,
             s->fired_walk_replies == 1 ? "y" : "ies");
        out_attr(o, s->fired_walk_end, sizeof(s->fired_walk_end));
        outf(o, ")");
    }
    outf(o, "<table><tr><th>channel</th><th>fired</th><th>last fired</th><th>heard</th></tr>");
    for (unsigned i = 0; i < s->fired.n && i < COBRA_FIRED_MAX; i++) {
        const cobra_fired_entry_t *e = &s->fired.e[i];
        char f[64], l[64];
        continuity(f, sizeof(f), e->fired);
        continuity(l, sizeof(l), e->last);
        outf(o, "<tr><td>%u</td><td>%s</td><td>%s</td><td>%" PRIu32 " s ago</td></tr>", e->channel, f, l,
             (now - e->heard_ms) / 1000);
    }
    if (!s->fired.n) outf(o, "<tr><td colspan=4>none read yet</td></tr>");
    outf(o, "</table><small>The remote's record, read with 0x6B per channel (%" PRIu32 " reads since boot).</small>",
         s->fired_reads);

    /* Fired this session: the bridge's record (marks + the remote's record). */
    fmt_time(t, sizeof(t), now - s->shots_cleared_ms);
    outf(o, "<h2>Fired this session</h2>%u cue(s) &middot; cleared %s s ago (", cobra_shots_count(&s->shots), t);
    out_attr(o, s->shots_cleared, sizeof(s->shots_cleared));
    outf(o, ")<table><tr><th>channel</th><th>cue</th><th>source</th><th>since</th><th>read back</th></tr>");
    for (unsigned i = 0; i < s->shots.n && i < COBRA_SHOT_CHANNELS; i++) {
        const cobra_shot_ch_t *c = &s->shots.ch[i];
        for (unsigned k = 0; k < COBRA_SHOT_CUES; k++) {
            if (!(c->mask & (1u << k))) continue;
            outf(o, "<tr><td>%u</td><td>%u</td><td>%s</td><td>%" PRIu32 " s ago</td><td>%s</td></tr>", c->channel,
                 k + 1, cobra_shot_src_name(c->src[k]), (now - c->t_ms[k]) / 1000,
                 (c->confirmed & (1u << k)) ? "yes" : "pending");
        }
    }
    if (!s->shots.n) outf(o, "<tr><td colspan=5>none</td></tr>");
    outf(o, "</table>");

    /* Scripts: headers only here; events at GET /api/scripts. */
    outf(o, "<h2>Scripts</h2>%u script(s)%s", s->scripts.n, s->scripts.truncated ? " <span class=w>(more on the "
                                                                                    "remote, not kept)</span>" : "");
    if (s->scripts_running) outf(o, " &middot; read in progress");
    else if (s->scripts_t_ms) {
        fmt_time(t, sizeof(t), now - s->scripts_t_ms);
        outf(o, " &middot; read %s s ago (", t);
        out_attr(o, s->scripts_end, sizeof(s->scripts_end));
        outf(o, ")");
    }
    outf(o, "<table><tr><th>id</th><th>name</th><th>trigger</th><th>events</th><th>length (s)</th>"
            "<th>groups</th><th>events read</th></tr>");
    for (unsigned i = 0; i < s->scripts.n && i < COBRA_SCRIPTS_MAX; i++) {
        const cobra_script_info_t *si = &s->scripts.s[i];
        const cobra_script_hdr_t *h = &si->hdr;
        outf(o, "<tr><td>%u</td><td>", h->id);
        out_attr(o, h->name, sizeof(h->name));
        outf(o, "</td><td>channel %u", h->trig_channel);
        if (h->button1 >= 0) outf(o, ", button %d", h->button1 + 1);
        outf(o, "</td><td>%u%s</td><td>%" PRIu32 ".%02" PRIu32 "</td><td>", h->events, h->step ? " (step)" : "",
             h->length_cs / 100, h->length_cs % 100);
        for (unsigned g = 0; g < si->n_groups && g < COBRA_SCRIPT_GROUPS; g++) {
            if (g) outf(o, ", ");
            out_attr(o, si->group[g], COBRA_GROUP_NAME_MAX);
        }
        if (!si->n_groups) outf(o, "%u", h->groups);
        outf(o, "</td><td>%u%s</td></tr>", si->stored,
             si->events_lost ? " <span class=w>(not kept: no memory)</span>"
                             : si->events_truncated ? " <span class=w>(truncated)</span>" : "");
    }
    if (!s->scripts.n) outf(o, "<tr><td colspan=7>none read</td></tr>");
    outf(o, "</table><small>Events: <a href=/api/scripts>/api/scripts</a>.</small>");

    /* Counters */
    outf(o, "<h2>Counters</h2><table><tr><th>rx frames</th><td>%" PRIu32 "</td><th>tx frames</th><td>%" PRIu32
            "</td></tr><tr><th>rx 0x30</th><td>%" PRIu32 "</td><th>rx 0x41</th><td>%" PRIu32 "</td></tr>"
            "<tr><th>rx 0x45</th><td>%" PRIu32 "</td><th>rx 0x61</th><td>%" PRIu32 "</td></tr>"
            "<tr><th>rx other</th><td>%" PRIu32 "</td><th>rx junk bytes</th><td>%" PRIu32 "</td></tr>"
            "<tr><th>tx refused</th><td>%" PRIu32 "</td><th>tx errors</th><td>%" PRIu32 "</td></tr>"
            "<tr><th>watchdog trips</th><td>%" PRIu32 "</td><th></th><td></td></tr></table>",
         s->rx_frames, s->tx_frames, s->rx_by_type_notice, s->rx_by_type_status, s->rx_by_type_module,
         s->rx_by_type_devinfo, s->rx_other, s->rx_junk_bytes, s->tx_refused, s->tx_errors, s->watchdog_trips);

    /* Bluetooth LE status link */
    outf(o, "<h2>Bluetooth</h2><table>");
    if (s->ble.err[0]) {
        outf(o, "<tr><th>state</th><td class=w>not running: %s</td></tr>", s->ble.err);
    } else if (!s->ble.up) {
        outf(o, "<tr><th>state</th><td>starting</td></tr>");
    } else {
        outf(o, "<tr><th>advertised name</th><td>");
        out_escaped(o, s->ble.name);
        outf(o, "</td></tr>");
        if (s->ble.connected)
            outf(o, "<tr><th>connected</th><td>yes, MTU %u%s</td></tr>", s->ble.mtu,
                 s->ble.subscribed ? ", subscribed" : ", not subscribed");
        else
            outf(o, "<tr><th>connected</th><td>no (advertising)</td></tr>");
        outf(o, "<tr><th>lines sent</th><td>%" PRIu32 "</td></tr><tr><th>commands received</th><td>%" PRIu32
                "</td></tr><tr><th>connections</th><td>%" PRIu32 "</td></tr>",
             s->ble.lines_sent, s->ble.cmds_received, s->ble.connections);
    }
    outf(o, "</table><small>Read-only status over BLE, no pairing. Nothing received over Bluetooth "
            "can send anything to the remote.</small>");

    render_control(o, s, now);
    render_network(o, s, now);
    render_firmware(o, s);

    /* Events, newest first */
    outf(o, "<h2>Watchdog and connection events</h2><table><tr><th>time (s)</th><th>event</th></tr>");
    for (uint32_t i = 0; i < s->event_count; i++) {
        const event_log_t *e = &s->events[(s->event_head + LOG_EVENTS - 1 - i) % LOG_EVENTS];
        fmt_time(t, sizeof(t), e->t_ms);
        outf(o, "<tr><td>%s</td><td>", t);
        for (const char *c = e->text; *c; c++) {   /* text is ours, but escape anyway */
            if (*c == '<') outf(o, "&lt;");
            else if (*c == '&') outf(o, "&amp;");
            else outf(o, "%c", *c);
        }
        outf(o, "</td></tr>");
    }
    if (!s->event_count) outf(o, "<tr><td colspan=2>none</td></tr>");
    outf(o, "</table>");

    /* Raw frames, newest first */
    outf(o, "<h2>Last %d frames</h2><table><tr><th>time (s)</th><th>dir</th><th>bytes</th></tr>", LOG_FRAMES);
    for (uint32_t i = 0; i < s->frame_count; i++) {
        const frame_log_t *f = &s->frames[(s->frame_head + LOG_FRAMES - 1 - i) % LOG_FRAMES];
        fmt_time(t, sizeof(t), f->t_ms);
        outf(o, "<tr><td>%s</td><td>%s</td><td><code>", t, f->tx ? "TX" : "RX");
        int shown = f->len < LOG_FRAME_BYTES ? f->len : LOG_FRAME_BYTES;
        for (int k = 0; k < shown; k++) outf(o, "%02x ", f->bytes[k]);
        if (f->len > LOG_FRAME_BYTES) outf(o, "... (%u bytes)", f->len);
        outf(o, "</code></td></tr>");
    }
    outf(o, "</table><p><small>Restart the bridge: <code>POST /api/restart</code> (USB taken down cleanly, then a "
            "restart in 1 s); <code>POST /api/restart?hard=1</code> (full chip reset, as the RESET button)."
            "</small></p></body></html>");
    flush_out(o);
}
