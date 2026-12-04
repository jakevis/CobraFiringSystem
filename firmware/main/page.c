/*
 * The diagnostics page as HTML. Depends only on bridge_state.h, so it also
 * builds on the host (firmware/test/render_page.c) for reviewing the layout.
 */
#include "page.h"

#include "status_led_logic.h"

#include <inttypes.h>
#include <stdarg.h>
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

void page_render(const bridge_state_t *s, uint32_t now, page_write_fn write, void *ctx)
{
    out_t ob = { .write = write, .ctx = ctx, .len = 0 }, *o = &ob;
    char t[24];

    outf(o, "<!DOCTYPE html><html><head><meta charset=utf-8>"
            "<meta name=viewport content='width=device-width,initial-scale=1'>"
            "<meta http-equiv=refresh content=2><title>cobra bridge</title><style>"
            "body{font:14px system-ui,sans-serif;margin:8px}table{border-collapse:collapse;margin:4px 0 12px;display:block;overflow-x:auto}"
            "td,th{border:1px solid #ccc;padding:2px 6px;text-align:left}th{background:#eee}"
            "code{font:12px ui-monospace,monospace;white-space:pre}h2{font-size:16px;margin:12px 0 4px}"
            ".w{color:#b00}tr.s td{color:#888;background:#f4f4f4}tr.s td.h{color:#b00}</style></head><body>");
    fmt_time(t, sizeof(t), now);
    outf(o, "<b>COBRA 18R2 bridge</b> &middot; milestone 1, read-only &middot; uptime %s s", t);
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
    } else {
        outf(o, "<tr><th>status</th><td>not received</td></tr>");
    }
    if (s->have_notice)
        outf(o, "<tr><th>last 0x30 flags</th><td>device %u, module %u, fired %u, byte 7 0x%02X</td></tr>",
             s->notice.device, s->notice.module, s->notice.fired, s->notice.extra);
    outf(o, "</table>");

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

    /* Counters */
    outf(o, "<h2>Counters</h2><table><tr><th>rx frames</th><td>%" PRIu32 "</td><th>tx frames</th><td>%" PRIu32
            "</td></tr><tr><th>rx 0x30</th><td>%" PRIu32 "</td><th>rx 0x41</th><td>%" PRIu32 "</td></tr>"
            "<tr><th>rx 0x45</th><td>%" PRIu32 "</td><th>rx 0x61</th><td>%" PRIu32 "</td></tr>"
            "<tr><th>rx other</th><td>%" PRIu32 "</td><th>rx junk bytes</th><td>%" PRIu32 "</td></tr>"
            "<tr><th>tx refused</th><td>%" PRIu32 "</td><th>tx errors</th><td>%" PRIu32 "</td></tr>"
            "<tr><th>watchdog trips</th><td>%" PRIu32 "</td><th></th><td></td></tr></table>",
         s->rx_frames, s->tx_frames, s->rx_by_type_notice, s->rx_by_type_status, s->rx_by_type_module,
         s->rx_by_type_devinfo, s->rx_other, s->rx_junk_bytes, s->tx_refused, s->tx_errors, s->watchdog_trips);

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
    outf(o, "</table></body></html>");
    flush_out(o);
}
