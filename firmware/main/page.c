/*
 * The diagnostics page as HTML. Depends only on bridge_state.h, so it also
 * builds on the host (firmware/test/render_page.c) for reviewing the layout.
 */
#include "page.h"

#include "ble_json.h"
#include "net_api.h"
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

/* A long constant piece (CSS, script): sent as it is, not through printf. */
static void outs(out_t *o, const char *text)
{
    flush_out(o);
    o->write(o->ctx, text, strlen(text));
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
        outf(o, " (attempt %" PRIu32 " failed: %s, reason %u; next in %" PRId32 " s)", n->retries,
             wifi_reason_text(n->last_reason), n->last_reason, left > 0 ? (left + 999) / 1000 : 0);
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

static const char CSS_COMMON[] =
    ":root{color-scheme:light dark;--bg:#fff;--fg:#1a1a1a;--mu:#666;--ln:#d4d4d4;--th:#f1f1f1;--cd:#f6f7f9;--ac:#0b62c4;--on:#fff;--bad:#b3261e;--ok:#1b7a3a;--busy:#9a6200}\n"
    "@media(prefers-color-scheme:dark){:root{--bg:#141414;--fg:#e9e9e9;--mu:#a0a0a0;--ln:#3b3b3b;--th:#222;--cd:#1d1f22;--ac:#7ab2ff;--on:#0c1a2c;--bad:#ff8a80;--ok:#6fd08f;--busy:#f0c060}}\n"
    "*{box-sizing:border-box}\n"
    "body{font:15px/1.45 system-ui,-apple-system,\"Segoe UI\",sans-serif;margin:0 auto;max-width:980px;padding:0 12px 32px;background:var(--bg);color:var(--fg)}\n"
    "header{position:sticky;top:0;z-index:2;display:flex;align-items:center;gap:6px;background:var(--bg);border-bottom:1px solid var(--ln);padding:6px 0;margin-bottom:10px}\n"
    "header b{flex:1;font-size:16px}\n"
    "nav a{display:inline-block;padding:9px 14px;border-radius:8px;text-decoration:none;color:var(--fg)}\n"
    "nav a.on{background:var(--th);font-weight:600}\n"
    "a{color:var(--ac)}\n"
    "h2{font-size:17px;margin:22px 0 6px}\n"
    "table{border-collapse:collapse;margin:4px 0 12px;display:block;overflow-x:auto;max-width:100%}\n"
    "td,th{border:1px solid var(--ln);padding:4px 8px;text-align:left;vertical-align:top}\n"
    "th{background:var(--th);font-weight:600}\n"
    "code{font:12px ui-monospace,Menlo,monospace;white-space:pre}\n"
    "small{color:var(--mu)}\n"
    ".w{color:var(--bad)}.ok{color:var(--ok)}\n"
    "tr.s td{color:var(--mu);background:var(--th)}tr.s td.h{color:var(--bad)}\n"
    "[hidden]{display:none!important}\n";

static const char CSS_WIFI[] =
    ".card{border:1px solid var(--ln);border-left:6px solid var(--mu);border-radius:10px;padding:12px 14px;background:var(--cd);margin:4px 0 8px}\n"
    ".card.good{border-left-color:var(--ok)}.card.bad{border-left-color:var(--bad)}.card.busy{border-left-color:var(--busy)}\n"
    ".card .t{font-size:19px;font-weight:600;margin:0 0 4px;overflow-wrap:anywhere}\n"
    ".card p{margin:4px 0;overflow-wrap:anywhere}\n"
    "label{display:block;font-weight:600;margin:14px 0 4px}\n"
    "input[type=text],input[type=password]{width:100%;font:inherit;font-size:17px;padding:11px 12px;border:1px solid var(--ln);border-radius:8px;background:var(--bg);color:var(--fg)}\n"
    ".pw{display:flex;gap:8px}.pw input{flex:1;min-width:0}\n"
    "button{font:inherit;font-size:16px;min-height:46px;padding:10px 16px;border-radius:8px;border:1px solid var(--ac);background:var(--ac);color:var(--on);cursor:pointer}\n"
    "button.sec{background:transparent;color:var(--ac)}\n"
    "button:disabled{opacity:.5;cursor:default}\n"
    "#go{width:100%;margin-top:16px;font-weight:600}\n"
    "label.chk{font-weight:400;display:flex;gap:10px;align-items:center;min-height:44px;margin:6px 0}\n"
    "label.chk input{width:22px;height:22px;margin:0}\n"
    ".row{display:flex;align-items:center;gap:8px;justify-content:space-between;margin:4px 0 8px}\n"
    ".net{display:flex;width:100%;align-items:center;gap:8px;text-align:left;background:var(--cd);color:var(--fg);border:1px solid var(--ln);margin:0 0 6px;padding:12px 14px}\n"
    ".net .nm{flex:1;font-weight:600;overflow-wrap:anywhere}\n"
    ".net .in{color:var(--mu);font-size:14px;text-align:right}\n"
    ".net.sel{border-color:var(--ac);box-shadow:inset 0 0 0 2px var(--ac)}\n"
    ".net .tag{font-size:12px;border:1px solid var(--mu);border-radius:10px;padding:0 6px;color:var(--mu)}\n"
    "button.danger{background:transparent;color:var(--bad);border-color:var(--bad)}\n";

static const char JS_WIFI[] =
    "(function(){\n"
    "var $=function(i){return document.getElementById(i)},f=$('f'),last=S0,want=null,lost=0,timer=0,tries=0,stm=0;\n"
    "function el(t,c,x){var e=document.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e}\n"
    "function J(u,o){o=o||{cache:'no-store'};var c=window.AbortController&&new AbortController(),t;\n"
    "if(c){o.signal=c.signal;t=setTimeout(function(){c.abort()},6000)}\n"
    "return fetch(u,o).then(function(r){clearTimeout(t);return r.json()})}\n"
    "function cap(s){s=s||'';return s.charAt(0).toUpperCase()+s.slice(1)}\n"
    "function sig(r){return r>=-55?'strong':r>=-67?'good':r>=-78?'weak':'very weak'}\n"
    "function A(u){var a=el('a',null,u);a.href=u;return a}\n"
    "function P(c,x){var p=el('p');[].concat(x).forEach(function(y){p.appendChild(typeof y=='string'?document.createTextNode(y):y)});c.appendChild(p)}\n"
    "function card(s,gone){\n"
    "var c=$('st'),t,d=[],k='',n=s.ssid;c.textContent='';\n"
    "if(gone){k='bad';s={ap_ssid:s.ap_ssid};t='No answer from the bridge';\n"
    "d.push('If it has just joined a network, its own WiFi may have moved to that network\\u2019s channel and this phone may have dropped off. Rejoin '+s.ap_ssid+' in this phone\\u2019s WiFi settings; this page carries on by itself.');}\n"
    "else if(s.sta=='connected'){k='good';t='Connected to '+n;\n"
    "d.push('Address on '+n+': '+s.ip+(s.rssi?' \\u00b7 signal '+sig(s.rssi)+' ('+s.rssi+' dBm)':''));\n"
    "d.push(['From a phone or computer on '+n+', open ',A('http://'+s.hostname+'.local/'),' or ',A('http://'+s.ip+'/'),'.']);\n"
    "if(f&&want===n)d.push('This phone is still on '+s.ap_ssid+'. To use the bridge over '+n+', switch this phone to '+n+' first.');}\n"
    "else if(s.sta=='connecting'){k='busy';t=s.step=='address'?'Joined '+n+', getting an address\\u2026':'Connecting to '+n+'\\u2026';\n"
    "if(s.why&&s.step!='address')d.push('Last attempt: '+s.why+'.');}\n"
    "else if(s.sta=='retry_wait'){k='bad';t='Can\\u2019t connect to '+n;\n"
    "d.push(cap(s.why||'disconnected')+'.');\n"
    "if(s.password_problem&&f)d.push('Check the password and save it again below.');\n"
    "d.push('Trying again in '+s.retry_in_s+' s (attempt '+(s.retries+1)+').');}\n"
    "else{t='Not on a WiFi network';if(f)d.push('Pick a network below to connect the bridge to it.');}\n"
    "if(!gone)d.push('The bridge\\u2019s own WiFi, '+s.ap_ssid+', stays on.');\n"
    "c.className='card '+k;c.appendChild(el('div','t',t));d.forEach(function(x){P(c,x)});\n"
    "var fg=$('fg');if(fg&&!gone)fg.hidden=s.sta=='not_configured';}\n"
    "function poll(){clearTimeout(timer);J('/wifi/state').then(function(s){lost=0;card(last=s)})\n"
    ".catch(function(){if(++lost>1)card(last,1)})\n"
    ".then(function(){timer=setTimeout(poll,last.sta=='connecting'?1000:3000)})}\n"
    "card(S0);timer=setTimeout(poll,1000);\n"
    "if(!f)return;\n"
    "var pw=$('pw'),op=$('open'),go=$('go'),nets=$('nets'),scs=$('scs'),rs=$('rescan');\n"
    "function ferr(m){$('fe').textContent=m;$('fe').hidden=!m}\n"
    "function setOpen(o){op.checked=o;pw.disabled=o;if(o)pw.value='';$('pwrow').hidden=o}\n"
    "op.onchange=function(){setOpen(op.checked)};\n"
    "$('eye').onclick=function(){var h=pw.type=='password';pw.type=h?'text':'password';this.textContent=h?'Hide':'Show'};\n"
    "f.onsubmit=function(e){e.preventDefault();\n"
    "var ss=$('ssid').value,p=pw.value,o=op.checked,m='';\n"
    "if(!ss)m='Enter the network name.';\n"
    "else if(!o&&!p)m='Enter the password, or tick \\u201cOpen network\\u201d.';\n"
    "else if(!o&&p.length<8)m='The password needs at least 8 characters.';\n"
    "else if(!o&&p.length>63&&!/^[0-9a-fA-F]{64}$/.test(p))m='The password can be at most 63 characters (or the 64-digit hex key).';\n"
    "if(m)return ferr(m);\n"
    "ferr('');go.disabled=true;go.textContent='Saving\\u2026';\n"
    "J('/wifi',{method:'POST',headers:{Accept:'application/json'},body:new URLSearchParams(new FormData(f))})\n"
    ".then(function(j){if(!j.ok)return ferr(cap(j.error)+'.');\n"
    "want=ss;pw.value='';last=Object.assign({},last,{sta:'connecting',step:'joining',ssid:ss,why:null,retries:0});card(last);\n"
    "window.scrollTo(0,0);poll()})\n"
    ".catch(function(){ferr('No answer from the bridge. Is this phone still on its WiFi ('+last.ap_ssid+')?')})\n"
    ".then(function(){go.disabled=false;go.textContent='Save and connect'})};\n"
    "var ff=$('ff');if(ff)ff.onsubmit=function(){return confirm('Forget '+last.ssid+'? The bridge leaves it and stops trying to join it.')};\n"
    "function pick(x,b){$('ssid').value=x.ssid;setOpen(x.sec=='open');\n"
    "[].forEach.call(nets.children,function(c){c.classList.toggle('sel',c===b)});\n"
    "window.scrollTo(0,f.offsetTop-70);if(x.sec!='open')pw.focus({preventScroll:true})}\n"
    "var NS={wep:'WEP',wpa:'WPA1',enterprise:'Enterprise'};\n"
    "function list(j){var a=j.networks||[];nets.textContent='';\n"
    "a.forEach(function(x){var b=el('button','net');b.type='button';b.appendChild(el('span','nm',x.ssid));\n"
    "if(last.ssid===x.ssid)b.appendChild(el('span','tag','saved'));\n"
    "b.appendChild(el('span','in',x.ok?(x.sec=='open'?'open':'secured')+' \\u00b7 '+sig(x.rssi):(NS[x.sec]||'This type')+': not supported'));\n"
    "b.disabled=!x.ok;b.onclick=function(){pick(x,b)};nets.appendChild(b)});\n"
    "scs.textContent=a.length?a.length+' network'+(a.length>1?'s':'')+' found':'No networks found. The bridge only sees 2.4 GHz networks.'}\n"
    "function done(m){rs.disabled=false;if(m!=null)scs.textContent=m}\n"
    "function scan(){clearTimeout(stm);rs.disabled=true;scs.textContent='Looking for networks\\u2026';\n"
    "J('/wifi/scan',{method:'POST',headers:{Accept:'application/json'}}).then(function(j){\n"
    "if(j.scan=='busy'){if(++tries<8){scs.textContent='The bridge is busy connecting; looking again in a moment\\u2026';stm=setTimeout(scan,3000)}else done('The bridge is busy connecting. Try \\u201cScan again\\u201d in a moment.');return}\n"
    "if(j.scan!='running')return done('Could not scan: '+(j.detail||j.scan)+'.');\n"
    "tries=0;setTimeout(sp,1500)}).catch(function(){done('No answer from the bridge.')})}\n"
    "function sp(){J('/wifi/scan').then(function(j){if(j.scan=='running')return setTimeout(sp,700);\n"
    "if(j.scan=='failed')return done('The scan was interrupted. Try \\u201cScan again\\u201d.');done();list(j)}).catch(function(){done('No answer from the bridge.')})}\n"
    "rs.onclick=function(){tries=0;scan()};\n"
    "$('scan').hidden=false;$('sh').textContent='Tap a network above, or type the name of a hidden network.';\n"
    "J('/wifi/scan').then(function(j){if(j.scan=='done'&&j.age_s<30){list(j);done()}else scan()}).catch(scan);\n"
    "})();\n";

/* Shared head: phone-sized, light and dark, no external files (the phone may have no internet). */
static void page_head(out_t *o, const char *title, bool refresh, const char *extra_css, bool wifi)
{
    outf(o, "<!DOCTYPE html><html lang=en><head><meta charset=utf-8>"
            "<meta name=viewport content='width=device-width,initial-scale=1'>"
            "<meta name=color-scheme content='light dark'>%s<title>%s</title><style>",
         refresh ? "<meta http-equiv=refresh content=2>" : "", title);
    outs(o, CSS_COMMON);
    if (extra_css) outs(o, extra_css);
    outf(o, "</style></head><body><header><b>COBRA bridge</b><nav><a href=/%s>Status</a>"
            "<a href=/wifi%s>WiFi</a></nav></header>",
         wifi ? "" : " class=on", wifi ? " class=on" : "");
}

/* The saved network and its state as a table: the WiFi page without its script. */
static void render_sta_table(out_t *o, const net_status_t *n, uint32_t now)
{
    outf(o, "<table><tr><th>saved network</th><td>");
    if (n->sta == STA_NOT_CONFIGURED) {
        outf(o, "none");
    } else {
        out_attr(o, n->sta_ssid, sizeof(n->sta_ssid));
        outf(o, " <small>(%s)</small>", n->sta_pass_set ? "password set" : "open network");
    }
    outf(o, "</td></tr><tr><th>state</th><td>%s", sta_state_name(n->sta));
    if (n->sta == STA_RETRY_WAIT) {
        int32_t left = (int32_t)(n->retry_at_ms - now);
        outf(o, ": <span class=w>%s</span>; next attempt in %" PRId32 " s", wifi_reason_text(n->last_reason),
             left > 0 ? (left + 999) / 1000 : 0);
    }
    outf(o, "</td></tr>");
    if (n->sta == STA_CONNECTED)
        outf(o, "<tr><th>IP address</th><td>%u.%u.%u.%u</td></tr>", n->sta_ip[0], n->sta_ip[1], n->sta_ip[2],
             n->sta_ip[3]);
    outf(o, "</table>");
}

void page_render_wifi(const net_status_t *n, uint32_t now, bool from_softap, const char *msg, bool msg_ok,
                      page_write_fn write, void *ctx)
{
    out_t ob = { .write = write, .ctx = ctx, .len = 0 }, *o = &ob;
    page_head(o, "cobra bridge: WiFi", false, CSS_WIFI, true);
    if (msg) {
        outf(o, "<p class=%s>", msg_ok ? "ok" : "w");
        out_attr(o, msg, 160);
        outf(o, "</p>");
    }

    /* State card: filled by the script from S0, then kept up to date from /wifi/state. */
    outf(o, "<h2>Home network</h2><div id=st class=card></div><noscript>");
    render_sta_table(o, n, now);
    outf(o, "</noscript>");

    if (!from_softap) {
        outf(o, "<p>The network can only be changed on the bridge's own WiFi: join <b>");
        out_attr(o, n->ap_ssid, sizeof(n->ap_ssid));
        outf(o, "</b> and open <b>http://192.168.4.1/wifi</b>.</p>");
    } else {
        outf(o, "<h2>Join a network</h2>"
                "<div id=scan hidden><div class=row><span id=scs></span>"
                "<button type=button id=rescan class=sec>Scan again</button></div><div id=nets></div></div>"
                "<form id=f method=post action=/wifi>"
                "<label for=ssid>Network name</label>"
                "<input type=text id=ssid name=ssid maxlength=32 required autocapitalize=none autocorrect=off "
                "spellcheck=false value=\"");
        if (n->sta != STA_NOT_CONFIGURED) out_attr(o, n->sta_ssid, sizeof(n->sta_ssid));
        outf(o, "\"><small id=sh>Type the network's name exactly (capitals count).</small>"
                "<div id=pwrow><label for=pw>Password</label><div class=pw>"
                "<input type=password id=pw name=password maxlength=64 autocomplete=new-password "
                "autocapitalize=none autocorrect=off spellcheck=false>"
                "<button type=button id=eye class=sec>Show</button></div></div>"
                "<label class=chk><input type=checkbox id=open name=open value=1> Open network (no password)</label>"
                "<p id=fe class=w hidden></p>"
                "<button id=go>Save and connect</button></form>"
                "<p><small>The bridge joins 2.4 GHz networks that are open or use WPA2 or WPA3 (Personal); "
                "not 5 GHz, WEP or Enterprise. The password needs 8-63 characters (or the 64-digit hex key); "
                "it stays on the bridge and is never shown again. The bridge's own WiFi stays on.</small></p>");
        outf(o, "<div id=fg%s><h2>Forget</h2><form id=ff method=post action=/wifi/forget>"
                "<button class=danger>Forget this network</button></form>"
                "<p><small>The bridge leaves the network and stops trying to join it.</small></p></div>",
             n->sta == STA_NOT_CONFIGURED ? " hidden" : "");
    }

    /* Initial state for the script (the same JSON as GET /wifi/state; names have < > & escaped). */
    char line[BLEJ_LINE_MAX + 1];
    size_t len = api_wifi_state_json(line, sizeof(line), n, now);
    if (len) line[len - 1] = 0;   /* drop the newline */
    outf(o, "<script>var S0=%s;\n", len ? line : "{\"sta\":\"?\",\"ap_ssid\":\"\"}");
    outs(o, JS_WIFI);
    outf(o, "</script></body></html>");
    flush_out(o);
}

void page_render(const bridge_state_t *s, uint32_t now, page_write_fn write, void *ctx)
{
    out_t ob = { .write = write, .ctx = ctx, .len = 0 }, *o = &ob;
    char t[24];

    page_head(o, "cobra bridge", true, NULL, false);
    fmt_time(t, sizeof(t), now);
    outf(o, "COBRA 18R2 bridge &middot; milestone 1, %s &middot; uptime %s s",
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
    /* Home network in one line; details in the Network table and on the WiFi page. */
    const net_status_t *nw = &s->net;
    outf(o, "<br>Home WiFi: ");
    if (nw->sta == STA_NOT_CONFIGURED) {
        outf(o, "not set up");
    } else {
        outf(o, "%s", nw->sta == STA_CONNECTED ? "connected to " : nw->sta == STA_RETRY_WAIT ? "<span class=w>can't "
                      "connect to " : "connecting to ");
        out_attr(o, nw->sta_ssid, sizeof(nw->sta_ssid));
        if (nw->sta == STA_CONNECTED)
            outf(o, " (%u.%u.%u.%u)", nw->sta_ip[0], nw->sta_ip[1], nw->sta_ip[2], nw->sta_ip[3]);
        if (nw->sta == STA_RETRY_WAIT) outf(o, ": %s</span>", wifi_reason_text(nw->last_reason));
    }
    outf(o, " &middot; <a href=/wifi>WiFi settings</a>");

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
