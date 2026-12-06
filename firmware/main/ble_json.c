/*
 * JSON lines for the Bluetooth LE status link. See ble_json.h and
 * firmware/README.md ("Bluetooth LE interface"). Plain C, host-tested.
 */
#include "ble_json.h"

#include <inttypes.h>
#include <stdarg.h>
#include <stdio.h>
#include <string.h>

#include "status_led_logic.h"

/* ------------------------------------------------------------- the builder */

typedef struct {
    char *p;
    size_t cap, len;
    bool over;
} jb_t;

static void jb_init(jb_t *b, char *out, size_t cap)
{
    b->p = out;
    b->cap = cap;
    b->len = 0;
    b->over = cap == 0;
    if (cap) out[0] = 0;
}

static void jb_fmt(jb_t *b, const char *fmt, ...) __attribute__((format(printf, 2, 3)));
static void jb_fmt(jb_t *b, const char *fmt, ...)
{
    if (b->over) return;
    size_t room = b->cap - b->len;
    va_list ap;
    va_start(ap, fmt);
    int n = vsnprintf(b->p + b->len, room, fmt, ap);
    va_end(ap);
    if (n < 0 || (size_t)n >= room) {
        b->over = true;
        return;
    }
    b->len += (size_t)n;
}

static void jb_ch(jb_t *b, char c)
{
    if (b->over) return;
    if (b->len + 1 >= b->cap) {
        b->over = true;
        return;
    }
    b->p[b->len++] = c;
    b->p[b->len] = 0;
}

/* A JSON string: quotes and backslashes escaped; control characters and
   anything outside printable ASCII become '?', so the line stays plain ASCII.
   At most max input bytes are used. */
static void jb_str_n(jb_t *b, const char *s, size_t max)
{
    jb_ch(b, '"');
    for (size_t i = 0; s && i < max && s[i]; i++) {
        unsigned char c = (unsigned char)s[i];
        if (c == '"' || c == '\\') {
            jb_ch(b, '\\');
            jb_ch(b, (char)c);
        } else if (c < 0x20 || c >= 0x7f) {
            jb_ch(b, '?');
        } else {
            jb_ch(b, (char)c);
        }
    }
    jb_ch(b, '"');
}

static void jb_str(jb_t *b, const char *s)
{
    jb_str_n(b, s, SIZE_MAX);
}

/* Ends the line: '\n', returns its length or 0 (and "") if anything did not fit. */
static size_t jb_end(jb_t *b)
{
    jb_ch(b, '\n');
    if (b->over || b->len > BLEJ_LINE_MAX) {
        if (b->cap) b->p[0] = 0;
        return 0;
    }
    return b->len;
}

/* ---------------------------------------------------------------- messages */

size_t blej_hello(char *out, size_t cap, const char *fw_name, const char *fw_version, const char *device,
                  uint32_t now_ms, const char *control)
{
    bool none = !control || !strcmp(control, "none");
    jb_t b;
    jb_init(&b, out, cap);
    jb_fmt(&b, "{\"t\":\"hello\",\"v\":%d,\"fw\":", BLEJ_PROTO_VERSION);
    jb_str_n(&b, fw_name, 32);
    jb_fmt(&b, ",\"fw_ver\":");
    jb_str_n(&b, fw_version, 32);
    jb_fmt(&b, ",\"device\":");
    if (device && device[0]) jb_str_n(&b, device, 16);
    else jb_fmt(&b, "null");
    jb_fmt(&b, ",\"up_ms\":%" PRIu32 ",\"read_only\":%s,\"control\":", now_ms, none ? "true" : "false");
    jb_str_n(&b, none ? "none" : control, 32);
    jb_ch(&b, '}');
    return jb_end(&b);
}

static const char *led_code(led_state_t st)
{
    switch (st) {
    case LED_STARTING:      return "starting";
    case LED_NO_REMOTE:     return "no_remote";
    case LED_NOT_ANSWERING: return "not_answering";
    case LED_ANSWERING:     return "answering";
    case LED_MODULES_STALE: return "modules_stale";
    case LED_DRIVE_WAITING: return "drive_waiting";
    case LED_DRIVE_READ:    return "drive_read";
    case LED_STATE_COUNT:   break;
    }
    return "?";
}

static const char *usb_code(usb_state_t u)
{
    switch (u) {
    case USB_STARTING:      return "starting";
    case USB_WAITING:       return "waiting";
    case USB_OPEN:          return "open";
    case USB_REENUMERATING: return "reenumerating";
    case USB_ERROR:         return "error";
    }
    return "?";
}

size_t blej_bridge(char *out, size_t cap, const bridge_state_t *s, uint32_t now_ms, bool cmp)
{
    jb_t b;
    jb_init(&b, out, cap);
    led_inputs_t in;
    led_inputs_from_state(s, now_ms, &in);
    led_state_t led = led_classify(&in);

    jb_fmt(&b, "{\"t\":\"bridge\"");
    if (!cmp) jb_fmt(&b, ",\"up_ms\":%" PRIu32, now_ms);
    jb_fmt(&b, ",\"usb\":\"%s\"", usb_code(s->usb));
    if (s->vid || s->pid) jb_fmt(&b, ",\"vid\":\"%04X\",\"pid\":\"%04X\"", s->vid, s->pid);
    else jb_fmt(&b, ",\"vid\":null,\"pid\":null");
    jb_fmt(&b, ",\"led\":\"%s\",\"led_words\":", led_code(led));
    jb_str(&b, led_state_words(led));
    jb_fmt(&b, ",\"opens\":%" PRIu32, s->opens);
    if (s->first_rx_ms) jb_fmt(&b, ",\"first_rx_ms\":%" PRIu32, s->first_rx_ms);   /* boot to first valid frame */
    else jb_fmt(&b, ",\"first_rx_ms\":null");
    if (!cmp) {
        jb_fmt(&b, ",\"rx\":%" PRIu32 ",\"tx\":%" PRIu32 ",\"junk\":%" PRIu32, s->rx_frames, s->tx_frames,
               s->rx_junk_bytes);
        if (s->last_rx_ms) jb_fmt(&b, ",\"last_rx_ago_ms\":%" PRIu32, now_ms - s->last_rx_ms);
        else jb_fmt(&b, ",\"last_rx_ago_ms\":null");
    }
    jb_fmt(&b, ",\"refused\":%" PRIu32 ",\"tx_err\":%" PRIu32 ",\"watchdog\":%" PRIu32, s->tx_refused, s->tx_errors,
           s->watchdog_trips);
    jb_fmt(&b, ",\"modules\":%u,\"stale\":%u", s->modules.n, cobra_table_stale_count(&s->modules, now_ms));
    jb_fmt(&b, ",\"open_err\":");
    if (s->open_err[0]) {
        jb_str_n(&b, s->open_err, sizeof(s->open_err));
        if (!cmp) jb_fmt(&b, ",\"open_err_ago_ms\":%" PRIu32, now_ms - s->open_err_t_ms);
    } else {
        jb_fmt(&b, "null");
    }
    jb_ch(&b, '}');
    return jb_end(&b);
}

static const char *mode_code(const cobra_status_t *st)
{
    if (st->test) return "TEST";
    if (st->armed) return "ARMED";
    return "unknown";
}

size_t blej_remote(char *out, size_t cap, const bridge_state_t *s, uint32_t now_ms, bool cmp)
{
    jb_t b;
    jb_init(&b, out, cap);
    jb_fmt(&b, "{\"t\":\"remote\"");
    if (s->have_devinfo) {
        const cobra_devinfo_t *d = &s->devinfo;
        char fw[16];
        snprintf(fw, sizeof(fw), "%u.%u.%u%c", d->fw_major, d->fw_minor, d->fw_rev, d->fw_sub);
        jb_fmt(&b, ",\"type\":%u,\"type_name\":\"%s\",\"fw\":", d->device_type,
               d->device_type == 1 ? "18R2" : "other");
        jb_str_n(&b, fw, sizeof(fw));
    } else {
        jb_fmt(&b, ",\"type\":null,\"type_name\":null,\"fw\":null");
    }
    if (s->have_status) {
        const cobra_status_t *st = &s->status;
        jb_fmt(&b, ",\"channel\":%u,\"mode\":\"%s\",\"mode_raw\":%u,\"battery\":%u,\"status_hex\":\"", st->channel,
               mode_code(st), st->mode, st->battery);
        for (unsigned i = 0; i < st->raw8_n && i < sizeof(st->raw8); i++) jb_fmt(&b, i ? " %02x" : "%02x", st->raw8[i]);
        jb_ch(&b, '"');
        if (!cmp) jb_fmt(&b, ",\"status_age_ms\":%" PRIu32, now_ms - s->status_t_ms);
    } else {
        jb_fmt(&b, ",\"channel\":null,\"mode\":null,\"mode_raw\":null,\"battery\":null,\"status_hex\":null");
        if (!cmp) jb_fmt(&b, ",\"status_age_ms\":null");
    }
    if (s->have_notice)
        jb_fmt(&b, ",\"hb\":{\"device\":%u,\"module\":%u,\"fired\":%u,\"extra\":%u}", s->notice.device,
               s->notice.module, s->notice.fired, s->notice.extra);
    else
        jb_fmt(&b, ",\"hb\":null");
    /* Script state from the 0x41 (mode bits; alternates and event index inferred, see cobra_proto.h). */
    cobra_script_state_t ss;
    if (s->have_status && cobra_status_script(&s->status, &ss)) {
        jb_fmt(&b, ",\"script\":{\"started\":%s,\"running\":%s,\"awaiting_timecode\":%s,\"awaiting_deadman\":%s",
               ss.started ? "true" : "false", ss.running ? "true" : "false", ss.awaiting_timecode ? "true" : "false",
               ss.awaiting_deadman ? "true" : "false");
        if (ss.have_alt) jb_fmt(&b, ",\"alt1\":%u,\"alt2\":%u", ss.alt1, ss.alt2);
        else jb_fmt(&b, ",\"alt1\":null,\"alt2\":null");
        if (ss.have_event_index) jb_fmt(&b, ",\"event_index\":%u}", ss.event_index);
        else jb_fmt(&b, ",\"event_index\":null}");
    } else {
        jb_fmt(&b, ",\"script\":null");
    }
    jb_ch(&b, '}');
    return jb_end(&b);
}

size_t blej_show(char *out, size_t cap, const show_status_t *sh, uint32_t now_ms, bool cmp)
{
    jb_t b;
    jb_init(&b, out, cap);
    jb_fmt(&b, "{\"t\":\"show\",\"running\":%s,\"script\":", show_running(sh, now_ms) ? "true" : "false");
    if (sh->have_script) jb_fmt(&b, "%u", sh->script);
    else jb_fmt(&b, "null");
    if (sh->count && sh->decoded) {
        jb_fmt(&b, ",\"elapsed_cs\":%" PRIu32 ",\"next_event\":", sh->p.elapsed_cs);
        if (sh->p.next_event == COBRA_PROGRESS_NONE) jb_fmt(&b, "null");
        else jb_fmt(&b, "%u", sh->p.next_event);
    } else {
        jb_fmt(&b, ",\"elapsed_cs\":null,\"next_event\":null");
    }
    if (!cmp) {
        if (sh->count) jb_fmt(&b, ",\"age_ms\":%" PRIu32, now_ms - sh->t_ms);
        else jb_fmt(&b, ",\"age_ms\":null");
        jb_fmt(&b, ",\"count\":%" PRIu32, sh->count);
    }
    jb_fmt(&b, ",\"raw\":");
    if (sh->count) {
        jb_ch(&b, '"');
        unsigned shown = sh->raw_n < SHOW_RAW_MAX ? sh->raw_n : SHOW_RAW_MAX;
        for (unsigned i = 0; i < shown; i++) jb_fmt(&b, i ? " %02x" : "%02x", sh->raw[i]);
        jb_ch(&b, '"');
    } else {
        jb_fmt(&b, "null");
    }
    jb_ch(&b, '}');
    return jb_end(&b);
}

static void jb_cues(jb_t *b, uint32_t mask)
{
    jb_ch(b, '[');
    bool first = true;
    for (unsigned cue = 0; cue < 32; cue++) {
        if (!(mask & (1u << cue))) continue;
        jb_fmt(b, "%s%u", first ? "" : ",", cue + 1);
        first = false;
    }
    jb_ch(b, ']');
}

size_t blej_fired(char *out, size_t cap, const cobra_fired_entry_t *e, uint32_t now_ms, bool cmp)
{
    jb_t b;
    jb_init(&b, out, cap);
    jb_fmt(&b, "{\"t\":\"fired\",\"channel\":%u,\"fired\":", e->channel);
    jb_cues(&b, e->fired);
    jb_fmt(&b, ",\"last\":");
    jb_cues(&b, e->last);
    if (!cmp) jb_fmt(&b, ",\"heard_ms\":%" PRIu32, now_ms - e->heard_ms);
    jb_ch(&b, '}');
    return jb_end(&b);
}

size_t blej_fired_session(char *out, size_t cap, const bridge_state_t *s, uint32_t now_ms, bool cmp)
{
    jb_t b;
    jb_init(&b, out, cap);
    jb_fmt(&b, "{\"t\":\"fired_session\",\"channels\":%u,\"cues\":%u,\"refused\":%" PRIu32 ",\"cleared\":",
           s->shots.n, cobra_shots_count(&s->shots), s->shots.refused);
    jb_str_n(&b, s->shots_cleared, sizeof(s->shots_cleared));
    if (!cmp) jb_fmt(&b, ",\"cleared_ago_ms\":%" PRIu32, now_ms - s->shots_cleared_ms);
    jb_ch(&b, '}');
    return jb_end(&b);
}

static void jb_src_cues(jb_t *b, const char *name, const cobra_shot_ch_t *c, uint8_t src)
{
    uint32_t m = 0;
    for (unsigned k = 0; k < COBRA_SHOT_CUES; k++)
        if ((c->mask & (1u << k)) && c->src[k] == src) m |= 1u << k;
    jb_fmt(b, ",\"%s\":", name);
    jb_cues(b, m);
}

size_t blej_fired_cues(char *out, size_t cap, const cobra_shot_ch_t *c, uint32_t now_ms, bool cmp)
{
    jb_t b;
    jb_init(&b, out, cap);
    jb_fmt(&b, "{\"t\":\"fired_cues\",\"channel\":%u,\"cues\":", c->channel);
    jb_cues(&b, c->mask);
    if (!cmp) {
        jb_fmt(&b, ",\"ago_ms\":[");
        bool first = true;
        for (unsigned k = 0; k < COBRA_SHOT_CUES; k++) {
            if (!(c->mask & (1u << k))) continue;
            jb_fmt(&b, "%s%" PRIu32, first ? "" : ",", now_ms - c->t_ms[k]);
            first = false;
        }
        jb_ch(&b, ']');
    }
    jb_src_cues(&b, "app", c, COBRA_SHOT_APP);
    jb_src_cues(&b, "remote", c, COBRA_SHOT_REMOTE);
    jb_src_cues(&b, "script", c, COBRA_SHOT_SCRIPT);
    jb_fmt(&b, ",\"pending\":");
    jb_cues(&b, c->mask & ~c->confirmed);
    if (!cmp) {
        if (c->read_ms) jb_fmt(&b, ",\"read_ms\":%" PRIu32, now_ms - c->read_ms);
        else jb_fmt(&b, ",\"read_ms\":null");
    }
    jb_ch(&b, '}');
    return jb_end(&b);
}

size_t blej_script(char *out, size_t cap, const cobra_script_info_t *si)
{
    const cobra_script_hdr_t *h = &si->hdr;
    jb_t b;
    jb_init(&b, out, cap);
    jb_fmt(&b, "{\"t\":\"script\",\"id\":%u,\"name\":", h->id);
    jb_str_n(&b, h->name, sizeof(h->name));
    jb_fmt(&b, ",\"trigger_channel\":%u,\"button\":", h->trig_channel);
    if (h->button1 >= 0) jb_fmt(&b, "%d", h->button1 + 1); else jb_fmt(&b, "null");
    jb_fmt(&b, ",\"button2_raw\":%d,\"events\":%u,\"length_cs\":%" PRIu32 ",\"step\":%s,\"timecode\":%u",
           h->button2, h->events, h->length_cs, h->step ? "true" : "false", h->timecode);
    jb_fmt(&b, ",\"stored\":%u,\"events_truncated\":%s,\"events_lost\":%s,\"groups\":[", si->stored,
           si->events_truncated ? "true" : "false", si->events_lost ? "true" : "false");
    bool cut = false;
    for (unsigned g = 0; g < si->n_groups && g < COBRA_SCRIPT_GROUPS; g++) {
        /* Worst case (every character escaped) a full set does not fit in one line: stop before it would. */
        if (b.len + 2 * COBRA_GROUP_NAME_MAX + 4 + 24 > BLEJ_LINE_MAX) {
            cut = true;
            break;
        }
        if (g) jb_ch(&b, ',');
        jb_str_n(&b, si->group[g], COBRA_GROUP_NAME_MAX);
    }
    jb_fmt(&b, "]%s}", cut ? ",\"groups_cut\":true" : "");
    return jb_end(&b);
}

size_t blej_event(char *out, size_t cap, const cobra_script_event_t *e)
{
    jb_t b;
    jb_init(&b, out, cap);
    jb_fmt(&b, "{\"t\":\"event\",\"script\":%u,\"index\":%u,\"time_cs\":%" PRIu32 ",\"step\":%s,\"channel\":%u,"
               "\"cues\":", e->script, e->index, e->time_cs, e->step ? "true" : "false", e->channel);
    jb_cues(&b, e->cues);
    jb_fmt(&b, ",\"group\":%u,\"row\":%u,\"desc\":", e->group, e->row);
    jb_str_n(&b, e->desc, sizeof(e->desc));
    jb_ch(&b, '}');
    return jb_end(&b);
}

size_t blej_scripts_end(char *out, size_t cap, const cobra_script_index_t *ix, bool running, const char *end)
{
    jb_t b;
    jb_init(&b, out, cap);
    jb_fmt(&b, "{\"t\":\"scripts_end\",\"n\":%u,\"truncated\":%s,\"reading\":%s,\"end\":", ix->n,
           ix->truncated ? "true" : "false", running ? "true" : "false");
    if (end && end[0]) jb_str_n(&b, end, 32);
    else jb_fmt(&b, "null");
    jb_ch(&b, '}');
    return jb_end(&b);
}

size_t blej_module(char *out, size_t cap, const cobra_module_entry_t *e, uint32_t now_ms, bool cmp)
{
    const cobra_module_t *m = &e->rec;
    jb_t b;
    jb_init(&b, out, cap);
    jb_fmt(&b, "{\"t\":\"module\",\"id\":%u,\"type\":\"%s\",\"bank\":", m->id, cobra_module_type_name(m->type));
    /* Same rule as the page: banks of a 36M-90M are consecutive ids from the parent's. */
    if (m->has_parent && m->type >= COBRA_MOD_36M && m->type <= COBRA_MOD_90M && m->id >= m->parent_id &&
        m->id - m->parent_id < 5)
        jb_fmt(&b, "\"%c\"", 'A' + (m->id - m->parent_id));
    else
        jb_fmt(&b, "null");
    jb_fmt(&b, ",\"channel\":%u,\"batt\":[%u,%u],\"signal_dbm\":-%u,\"igniter\":\"%s\",\"volts\":%u.%u",
           m->channel, m->batt1, m->batt2, m->signal_dbm, m->ematch ? "eMatch" : "clip-on", m->volts_x10 / 10u,
           m->volts_x10 % 10u);
    jb_fmt(&b, ",\"key\":\"%s\",\"armed\":%s,\"cont\":[", m->key_arm ? "ARM" : "TEST", m->armed ? "true" : "false");
    bool first = true;
    for (unsigned cue = 0; cue < 18; cue++) {
        if (!(m->continuity & (1u << cue))) continue;
        jb_fmt(&b, "%s%u", first ? "" : ",", cue + 1);
        first = false;
    }
    jb_ch(&b, ']');
    if (!cmp) jb_fmt(&b, ",\"heard_ms\":%" PRIu32, now_ms - e->heard_ms);
    jb_fmt(&b, ",\"stale\":%s}", cobra_entry_stale(e, now_ms) ? "true" : "false");
    return jb_end(&b);
}

size_t blej_modules_end(char *out, size_t cap, const cobra_module_table_t *t)
{
    jb_t b;
    jb_init(&b, out, cap);
    jb_fmt(&b, "{\"t\":\"modules_end\",\"n\":%u,\"ids\":[", t->n);
    for (unsigned i = 0; i < t->n && i < COBRA_TABLE_MAX; i++) jb_fmt(&b, "%s%u", i ? "," : "", t->e[i].rec.id);
    jb_fmt(&b, "]}");
    return jb_end(&b);
}

size_t blej_frame(char *out, size_t cap, const frame_log_t *f)
{
    jb_t b;
    jb_init(&b, out, cap);
    jb_fmt(&b, "{\"t\":\"frame\",\"t_ms\":%" PRIu32 ",\"dir\":\"%s\",\"len\":%u,\"hex\":\"", f->t_ms,
           f->tx ? "tx" : "rx", f->len);
    unsigned shown = f->len < LOG_FRAME_BYTES ? f->len : LOG_FRAME_BYTES;
    for (unsigned k = 0; k < shown; k++) jb_fmt(&b, "%02x", f->bytes[k]);
    jb_fmt(&b, "\",\"cut\":%s}", f->len > LOG_FRAME_BYTES ? "true" : "false");
    return jb_end(&b);
}

size_t blej_frames_end(char *out, size_t cap, uint32_t n)
{
    jb_t b;
    jb_init(&b, out, cap);
    jb_fmt(&b, "{\"t\":\"frames_end\",\"n\":%" PRIu32 "}", n);
    return jb_end(&b);
}

static const char *speed_code(uint8_t sp)
{
    return sp == 0 ? "low" : sp == 1 ? "full" : sp == 2 ? "high" : "?";
}

size_t blej_usbdev(char *out, size_t cap, const usb_dev_entry_t *e)
{
    jb_t b;
    jb_init(&b, out, cap);
    jb_fmt(&b, "{\"t\":\"usbdev\",\"addr\":%u", e->addr);
    if (e->err[0]) {
        jb_fmt(&b, ",\"err\":");
        jb_str_n(&b, e->err, sizeof(e->err));
        jb_ch(&b, '}');
        return jb_end(&b);
    }
    jb_fmt(&b, ",\"vid\":\"%04X\",\"pid\":\"%04X\",\"class\":%u,\"speed\":\"%s\",\"parent\":", e->vid, e->pid,
           e->dev_class, speed_code(e->speed));
    if (e->parent_addr == 0xFF) jb_fmt(&b, "null");
    else jb_fmt(&b, "%u", e->parent_addr);   /* 0 = root port */
    jb_fmt(&b, ",\"port\":%u,\"ifaces\":[", e->parent_port);
    unsigned shown = e->n_if < USB_DEV_IFACES ? e->n_if : USB_DEV_IFACES;
    for (unsigned k = 0; k < shown; k++) jb_fmt(&b, "%s%u", k ? "," : "", e->if_class[k]);
    jb_fmt(&b, "],\"n_if\":%u,\"mfr\":", e->n_if);
    jb_str_n(&b, e->manufacturer, sizeof(e->manufacturer));
    jb_fmt(&b, ",\"product\":");
    jb_str_n(&b, e->product, sizeof(e->product));
    jb_fmt(&b, ",\"cobra\":%s}", e->vid == 0x2504 && e->pid == 0x0300 ? "true" : "false");
    return jb_end(&b);
}

size_t blej_pong(char *out, size_t cap, uint32_t now_ms)
{
    jb_t b;
    jb_init(&b, out, cap);
    jb_fmt(&b, "{\"t\":\"pong\",\"up_ms\":%" PRIu32 "}", now_ms);
    return jb_end(&b);
}

size_t blej_error(char *out, size_t cap, const char *msg, const char *detail)
{
    jb_t b;
    jb_init(&b, out, cap);
    jb_fmt(&b, "{\"t\":\"error\",\"msg\":");
    jb_str_n(&b, msg, 80);
    if (detail) {
        jb_fmt(&b, ",\"cmd\":");
        jb_str_n(&b, detail, BLEJ_CMD_MAX);
    }
    jb_ch(&b, '}');
    return jb_end(&b);
}

uint32_t blej_hash(const char *s, size_t n)
{
    uint32_t h = 2166136261u;
    for (size_t i = 0; i < n; i++) {
        h ^= (uint8_t)s[i];
        h *= 16777619u;
    }
    return h;
}

/* ------------------------------------------------------------------ chunks */

size_t blej_chunk_size(uint16_t mtu)
{
    return mtu < 23 ? 20 : (size_t)mtu - 3;
}

bool blej_chunk_line(const char *line, size_t len, uint16_t mtu, blej_send_fn send, void *ctx)
{
    size_t cs = blej_chunk_size(mtu);
    for (size_t off = 0; off < len; off += cs) {
        size_t n = len - off < cs ? len - off : cs;
        if (!send(ctx, line + off, n)) return false;
    }
    return true;
}

/* ---------------------------------------------------------------- commands */

blej_cmd_t blej_cmd_parse(const char *line, size_t len)
{
    size_t a = 0, z = len;
    while (a < z && (line[a] == ' ' || line[a] == '\t' || line[a] == '\r')) a++;
    while (z > a && (line[z - 1] == ' ' || line[z - 1] == '\t' || line[z - 1] == '\r')) z--;
    size_t n = z - a;
    if (n > BLEJ_CMD_MAX) return BLEJ_CMD_TOO_LONG;
    if (n == 8 && !memcmp(line + a, "snapshot", 8)) return BLEJ_CMD_SNAPSHOT;
    if (n == 6 && !memcmp(line + a, "frames", 6)) return BLEJ_CMD_FRAMES;
    if (n == 4 && !memcmp(line + a, "ping", 4)) return BLEJ_CMD_PING;
    return BLEJ_CMD_UNKNOWN;
}

void blej_cmd_reader_init(blej_cmd_reader_t *r)
{
    r->len = 0;
    r->overflow = false;
    r->buf[0] = 0;
}

static bool blank(const char *s, size_t n)
{
    for (size_t i = 0; i < n; i++)
        if (s[i] != ' ' && s[i] != '\t' && s[i] != '\r') return false;
    return true;
}

void blej_cmd_feed(blej_cmd_reader_t *r, const uint8_t *data, size_t n, blej_cmd_fn cb, void *ctx)
{
    for (size_t i = 0; i < n; i++) {
        char c = (char)data[i];
        if (c == '\n') {
            if (r->overflow) {
                r->buf[r->len] = 0;
                cb(ctx, BLEJ_CMD_TOO_LONG, r->buf, r->len);
            } else if (!blank(r->buf, r->len)) {
                r->buf[r->len] = 0;
                cb(ctx, blej_cmd_parse(r->buf, r->len), r->buf, r->len);
            }
            blej_cmd_reader_init(r);
            continue;
        }
        if (r->overflow) continue;          /* drop the rest of an over-long line */
        if (r->len >= BLEJ_CMD_MAX) {
            r->overflow = true;             /* keep the first BLEJ_CMD_MAX bytes for the message */
            continue;
        }
        r->buf[r->len++] = c;
    }
}
