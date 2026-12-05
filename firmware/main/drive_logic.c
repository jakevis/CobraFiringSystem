/*
 * Drive mode, hardware-free parts. See drive_logic.h.
 */
#include "drive_logic.h"

#include <inttypes.h>
#include <stdarg.h>
#include <stdio.h>
#include <string.h>

/* ------------------------------------------------------------- options */

void drive_cfg_default(drive_cfg_t *c)
{
    memset(c, 0, sizeof(*c));
    c->version = DRIVE_CFG_VERSION;
    c->fat = 32;
    c->mbr = 1;
    c->size_mb = 64;
    c->cluster = 0;
    c->names = VDISK_NAMES_LFN;
    c->readonly = 0;
    c->timeout_s = DRIVE_TIMEOUT_S_DEF;
    c->leave_when_done = 1;
    c->done_grace_s = DRIVE_GRACE_S_DEF;
    c->wifi_delay_s = 0;
    c->soft_exit = 0;
}

/* A flat JSON object: "key": string | number | true | false. */
typedef struct {
    const char *p, *end;
} cur_t;

static void ws(cur_t *c)
{
    while (c->p < c->end && (*c->p == ' ' || *c->p == '\t' || *c->p == '\r' || *c->p == '\n')) c->p++;
}

static bool take(cur_t *c, char ch)
{
    ws(c);
    if (c->p < c->end && *c->p == ch) {
        c->p++;
        return true;
    }
    return false;
}

/* A string without escapes (none of the keys or values need them). */
static bool read_str(cur_t *c, char *dst, size_t cap)
{
    if (!take(c, '"')) return false;
    size_t n = 0;
    while (c->p < c->end && *c->p != '"') {
        char ch = *c->p++;
        if (ch == '\\' || (unsigned char)ch < 0x20) return false;
        if (n + 1 >= cap) return false;
        dst[n++] = ch;
    }
    if (c->p >= c->end) return false;
    c->p++;
    dst[n] = 0;
    return true;
}

typedef enum { V_STR, V_NUM, V_BOOL } vtype_t;

typedef struct {
    vtype_t t;
    char s[16];
    uint32_t n;
    bool b;
} val_t;

static bool read_val(cur_t *c, val_t *v)
{
    ws(c);
    if (c->p >= c->end) return false;
    if (*c->p == '"') {
        v->t = V_STR;
        return read_str(c, v->s, sizeof(v->s));
    }
    if (*c->p >= '0' && *c->p <= '9') {
        uint64_t n = 0;
        while (c->p < c->end && *c->p >= '0' && *c->p <= '9') {
            n = n * 10u + (uint64_t)(*c->p++ - '0');
            if (n > 0xFFFFFFFFu) return false;
        }
        v->t = V_NUM;
        v->n = (uint32_t)n;
        return true;
    }
    size_t left = (size_t)(c->end - c->p);
    if (left >= 4 && !memcmp(c->p, "true", 4)) {
        c->p += 4;
        v->t = V_BOOL;
        v->b = true;
        return true;
    }
    if (left >= 5 && !memcmp(c->p, "false", 5)) {
        c->p += 5;
        v->t = V_BOOL;
        v->b = false;
        return true;
    }
    return false;
}

static const char *set_num(const val_t *v, uint32_t lo, uint32_t hi, uint32_t *dst, const char *range)
{
    if (v->t != V_NUM || v->n < lo || v->n > hi) return range;
    *dst = v->n;
    return NULL;
}

static const char *set_bool(const val_t *v, uint32_t *dst, const char *what)
{
    if (v->t != V_BOOL) return what;
    *dst = v->b ? 1u : 0u;
    return NULL;
}

static const char *apply(drive_cfg_t *c, const char *key, const val_t *v, bool *restart)
{
    if (!strcmp(key, "layout")) {
        if (v->t != V_STR) return "layout must be fat32_mbr, fat32, fat16_mbr or fat16";
        if (!strcmp(v->s, "fat32_mbr")) { c->fat = 32; c->mbr = 1; }
        else if (!strcmp(v->s, "fat32")) { c->fat = 32; c->mbr = 0; }
        else if (!strcmp(v->s, "fat16_mbr")) { c->fat = 16; c->mbr = 1; }
        else if (!strcmp(v->s, "fat16")) { c->fat = 16; c->mbr = 0; }
        else return "layout must be fat32_mbr, fat32, fat16_mbr or fat16";
        return NULL;
    }
    if (!strcmp(key, "fat")) {
        if (v->t != V_NUM || (v->n != 16 && v->n != 32)) return "fat must be 16 or 32";
        c->fat = v->n;
        return NULL;
    }
    if (!strcmp(key, "mbr")) return set_bool(v, &c->mbr, "mbr must be true or false");
    if (!strcmp(key, "size_mb"))
        return set_num(v, VDISK_SIZE_MB_MIN, VDISK_SIZE_MB_MAX, &c->size_mb, "size_mb must be 8-32768");
    if (!strcmp(key, "cluster")) return set_num(v, 0, 32768, &c->cluster, "cluster must be 0 (auto) or 512-32768");
    if (!strcmp(key, "names")) {
        if (v->t == V_STR && !strcmp(v->s, "lfn")) c->names = VDISK_NAMES_LFN;
        else if (v->t == V_STR && !strcmp(v->s, "short")) c->names = VDISK_NAMES_SHORT;
        else if (v->t == V_STR && !strcmp(v->s, "lower")) c->names = VDISK_NAMES_LOWER;
        else return "names must be lfn, short or lower";
        return NULL;
    }
    if (!strcmp(key, "readonly")) return set_bool(v, &c->readonly, "readonly must be true or false");
    if (!strcmp(key, "timeout_s"))
        return set_num(v, DRIVE_TIMEOUT_S_MIN, DRIVE_TIMEOUT_S_MAX, &c->timeout_s, "timeout_s must be 10-3600");
    if (!strcmp(key, "leave_when_done")) return set_bool(v, &c->leave_when_done, "leave_when_done must be true or false");
    if (!strcmp(key, "done_grace_s"))
        return set_num(v, 1, DRIVE_GRACE_S_MAX, &c->done_grace_s, "done_grace_s must be 1-120");
    if (!strcmp(key, "wifi_delay_s"))
        return set_num(v, 0, DRIVE_WIFI_DELAY_S_MAX, &c->wifi_delay_s, "wifi_delay_s must be 0-600");
    if (!strcmp(key, "exit")) {
        if (v->t == V_STR && !strcmp(v->s, "hard")) c->soft_exit = 0;
        else if (v->t == V_STR && !strcmp(v->s, "soft")) c->soft_exit = 1;
        else return "exit must be hard or soft";
        return NULL;
    }
    if (!strcmp(key, "restart")) {
        if (v->t != V_BOOL) return "restart must be true or false";
        if (restart) *restart = v->b;
        return NULL;
    }
    return "unknown option (see firmware/README.md, Drive mode)";
}

const char *drive_cfg_parse(const char *body, size_t len, drive_cfg_t *c, bool *restart)
{
    cur_t cur = { body, body + len };
    ws(&cur);
    if (cur.p == cur.end) return NULL;   /* no body: defaults */
    if (!take(&cur, '{')) return "body must be a JSON object";
    if (take(&cur, '}')) {
        ws(&cur);
        return cur.p == cur.end ? NULL : "trailing bytes after the JSON object";
    }
    for (;;) {
        char key[24];
        val_t v;
        ws(&cur);
        if (!read_str(&cur, key, sizeof(key)) || !take(&cur, ':') || !read_val(&cur, &v))
            return "malformed JSON (flat object of strings, numbers and booleans expected)";
        const char *err = apply(c, key, &v, restart);
        if (err) return err;
        if (take(&cur, ',')) continue;
        if (take(&cur, '}')) break;
        return "malformed JSON (expected , or })";
    }
    ws(&cur);
    if (cur.p != cur.end) return "trailing bytes after the JSON object";
    if (c->cluster && (c->cluster < 512 || (c->cluster & (c->cluster - 1))))
        return "cluster must be 0 (auto) or a power of two 512-32768";
    return NULL;
}

const char *drive_layout_word(const drive_cfg_t *c)
{
    if (c->fat == 16) return c->mbr ? "fat16_mbr" : "fat16";
    return c->mbr ? "fat32_mbr" : "fat32";
}

void drive_cfg_vdisk(const drive_cfg_t *c, uint32_t file_size, uint32_t volume_id, vdisk_opts_t *o)
{
    memset(o, 0, sizeof(*o));
    o->fat = c->fat == 16 ? VDISK_FAT16 : VDISK_FAT32;
    o->mbr = c->mbr != 0;
    o->size_mb = c->size_mb;
    o->cluster = c->cluster;
    o->names = c->names <= VDISK_NAMES_LOWER ? (vdisk_names_t)c->names : VDISK_NAMES_LFN;
    o->file_size = file_size;
    o->volume_id = volume_id;
}

/* ------------------------------------------------------- tiny writer */

typedef struct {
    char *out;
    size_t cap, n;
    bool over;
} wb_t;

static void wb_fmt(wb_t *w, const char *fmt, ...) __attribute__((format(printf, 2, 3)));
static void wb_fmt(wb_t *w, const char *fmt, ...)
{
    if (w->over) return;
    va_list ap;
    va_start(ap, fmt);
    int k = vsnprintf(w->out + w->n, w->cap - w->n, fmt, ap);
    va_end(ap);
    if (k < 0 || (size_t)k >= w->cap - w->n) {
        w->over = true;
        return;
    }
    w->n += (size_t)k;
}

/* A JSON string from text that holds no quotes or backslashes (all ours); others are replaced. */
static void wb_str(wb_t *w, const char *s)
{
    wb_fmt(w, "\"");
    for (; *s && !w->over; s++) {
        char ch = *s == '"' || *s == '\\' || (unsigned char)*s < 0x20 ? '?' : *s;
        wb_fmt(w, "%c", ch);
    }
    wb_fmt(w, "\"");
}

static size_t wb_end(wb_t *w)
{
    if (w->over) {
        if (w->cap) w->out[0] = 0;
        return 0;
    }
    return w->n;
}

size_t drive_cfg_json(char *out, size_t cap, const drive_cfg_t *c, uint32_t cluster_used)
{
    wb_t w = { out, cap, 0, false };
    if (cap) out[0] = 0;
    wb_fmt(&w, "{\"layout\":\"%s\",\"size_mb\":%" PRIu32 ",\"cluster\":%" PRIu32, drive_layout_word(c), c->size_mb,
           cluster_used ? cluster_used : c->cluster);
    wb_fmt(&w, ",\"names\":\"%s\",\"readonly\":%s,\"timeout_s\":%" PRIu32 ",\"leave_when_done\":%s",
           vdisk_names_word((vdisk_names_t)c->names), c->readonly ? "true" : "false", c->timeout_s,
           c->leave_when_done ? "true" : "false");
    wb_fmt(&w, ",\"done_grace_s\":%" PRIu32 ",\"wifi_delay_s\":%" PRIu32 ",\"exit\":\"%s\"}", c->done_grace_s,
           c->wifi_delay_s, c->soft_exit ? "soft" : "hard");
    return wb_end(&w);
}

/* ---------------------------------------------------------- CSV check */

void csv_scan_init(csv_scan_t *s)
{
    memset(s, 0, sizeof(*s));
    s->in_first = true;
}

static void line_end(csv_scan_t *s)
{
    s->lines++;
    if (s->cur_len > s->longest) s->longest = s->cur_len;
    if (s->cur_text) {
        s->last_text_line = s->lines;
        if (s->first_n == 3 && !memcmp(s->first, "end", 3)) {
            s->end_lines++;
            s->last_end_line = s->lines;
        }
    }
    s->cur_len = 0;
    s->first_n = 0;
    s->in_first = true;
    s->cur_text = false;
}

void csv_scan_feed(csv_scan_t *s, const uint8_t *p, size_t n)
{
    for (size_t i = 0; i < n; i++) {
        uint8_t b = p[i];
        s->bytes++;
        if (b == '\n') {
            if (s->prev_cr) s->crlf++;
            else s->lf_only++;
            if (s->prev_cr && s->cur_len) s->cur_len--;   /* the CR is not part of the line */
            line_end(s);
            s->prev_cr = false;
            s->final_newline = true;
            continue;
        }
        s->final_newline = false;
        s->prev_cr = b == '\r';
        s->cur_len++;
        if (b == 0) s->nul++;
        if (b >= 0x80) s->non_ascii++;
        bool blank = b == ' ' || b == '\t' || b == '\r';
        if (!blank && b != ',') s->cur_text = true;
        if (s->in_first) {
            if (b == ',') s->in_first = false;
            else if (!blank) {
                if (s->first_n < sizeof(s->first)) {
                    char ch = (char)(b >= 'A' && b <= 'Z' ? b + 32 : b);
                    s->first[s->first_n++] = ch;
                } else {
                    s->first_n = (uint8_t)sizeof(s->first);   /* too long to be "end" */
                }
            }
        }
    }
}

void csv_scan_end(csv_scan_t *s)
{
    if (s->cur_len || s->cur_text) line_end(s);   /* a last line without a line ending */
}

const char *csv_scan_error(const csv_scan_t *s)
{
    if (!s->bytes) return "empty file";
    if (s->nul) return "the file holds NUL bytes: not a text file";
    if (!s->last_text_line) return "the file holds only blank lines";
    return NULL;
}

size_t csv_scan_warnings_json(const csv_scan_t *s, char *out, size_t cap)
{
    wb_t w = { out, cap, 0, false };
    if (cap) out[0] = 0;
    bool any = false;
    char t[160];
#define WARN(...) do { snprintf(t, sizeof(t), __VA_ARGS__); wb_fmt(&w, any ? "," : "["); wb_str(&w, t); any = true; } while (0)
    if (s->non_ascii) WARN("%" PRIu32 " non-ASCII byte(s): the format is plain ASCII", s->non_ascii);
    if (!s->end_lines) WARN("no end line: the format wants the word end in column A of the last line");
    else if (s->last_end_line != s->last_text_line)
        WARN("end is on line %" PRIu32 ", not on the last line (%" PRIu32 ")", s->last_end_line, s->last_text_line);
    if (s->end_lines > 1) WARN("end appears on %" PRIu32 " lines, the format wants it once", s->end_lines);
    if (s->lf_only)
        WARN("%" PRIu32 " line(s) end in LF only; Finale 3D writes CRLF (not known whether the remote cares)",
             s->lf_only);
    if (s->bytes && !s->final_newline) WARN("the last line has no line ending");
    if (s->longest > 600) WARN("longest line is %" PRIu32 " bytes", s->longest);
#undef WARN
    wb_fmt(&w, any ? "]" : "[]");
    return wb_end(&w);
}

uint32_t drive_crc32(uint32_t crc, const uint8_t *p, size_t n)
{
    crc = ~crc;
    for (size_t i = 0; i < n; i++) {
        crc ^= p[i];
        for (int k = 0; k < 8; k++) crc = (crc >> 1) ^ (0xEDB88320u & (0u - (crc & 1u)));
    }
    return ~crc;
}

/* ------------------------------------------------------ session record */

static void wb_ms(wb_t *w, const char *key, uint32_t v)
{
    if (v) wb_fmt(w, ",\"%s\":%" PRIu32, key, v);
    else wb_fmt(w, ",\"%s\":null", key);
}

size_t drive_stats_json(char *out, size_t cap, const char *type, const drive_stats_t *s, bool live, uint32_t now_ms)
{
    wb_t w = { out, cap, 0, false };
    if (cap) out[0] = 0;
    wb_fmt(&w, "{\"t\":");
    wb_str(&w, type);
    wb_fmt(&w, ",\"live\":%s,\"session\":%" PRIu32 ",\"reset\":", live ? "true" : "false", s->session);
    wb_str(&w, s->reset);
    wb_fmt(&w, ",\"exit\":");
    wb_str(&w, s->exit);
    wb_ms(&w, "exit_ms", s->exit_ms);
    wb_fmt(&w, ",\"written_ms\":%" PRIu32, s->written_ms);
    wb_fmt(&w, ",\"csv_bytes\":%" PRIu32 ",\"csv_crc\":\"%08" PRIx32 "\",\"cfg\":", s->csv_bytes, s->csv_crc);
    char cfg[320];
    if (drive_cfg_json(cfg, sizeof(cfg), &s->cfg, s->cluster)) wb_fmt(&w, "%s", cfg);
    else wb_fmt(&w, "null");
    wb_ms(&w, "usb_up_ms", s->usb_up_ms);
    wb_fmt(&w, ",\"bus_resets\":%" PRIu32 ",\"setups\":%" PRIu32, s->bus_resets, s->setups);
    wb_ms(&w, "first_bus_reset_ms", s->first_bus_reset_ms);
    wb_ms(&w, "last_setup_ms", s->last_setup_ms);
    wb_fmt(&w, ",\"get_descriptor\":{\"device\":%" PRIu32 ",\"config\":%" PRIu32 ",\"string\":%" PRIu32 "}",
           s->desc_device, s->desc_config, s->desc_string);
    wb_fmt(&w, ",\"enumerated\":%s,\"mounts\":%" PRIu32, s->mounts ? "true" : "false", s->mounts);
    wb_ms(&w, "first_mount_ms", s->first_mount_ms);
    wb_fmt(&w, ",\"mounted\":%s,\"suspended\":%s", s->mounted ? "true" : "false", s->suspended ? "true" : "false");
    wb_fmt(&w, ",\"umounts\":%" PRIu32 ",\"suspends\":%" PRIu32 ",\"resumes\":%" PRIu32, s->umounts, s->suspends,
           s->resumes);
    wb_fmt(&w, ",\"inquiries\":%" PRIu32 ",\"capacity\":%" PRIu32 ",\"tur\":%" PRIu32, s->inquiries, s->capacity, s->tur);
    wb_fmt(&w, ",\"reads\":%" PRIu32 ",\"read_sectors\":%" PRIu32, s->reads, s->read_sectors);
    wb_fmt(&w, ",\"sectors_by_area\":{\"mbr\":%" PRIu32 ",\"boot\":%" PRIu32 ",\"fat\":%" PRIu32 ",\"dir\":%" PRIu32
               ",\"file\":%" PRIu32 ",\"unused\":%" PRIu32 "}",
           s->mbr_reads, s->boot_reads, s->fat_reads, s->dir_reads, s->file_reads, s->unused_reads);
    bool done = s->file_sectors && s->file_sectors_read >= s->file_sectors;
    wb_fmt(&w, ",\"file_read\":%s,\"file_sectors_read\":%" PRIu32 ",\"file_sectors\":%" PRIu32,
           done ? "true" : "false", s->file_sectors_read, s->file_sectors);
    wb_ms(&w, "first_read_ms", s->first_read_ms);
    wb_ms(&w, "first_file_read_ms", s->first_file_read_ms);
    wb_ms(&w, "file_done_ms", s->file_done_ms);
    wb_ms(&w, "last_activity_ms", s->last_activity_ms);
    if (live && s->last_activity_ms) wb_fmt(&w, ",\"last_activity_ago_ms\":%" PRIu32, now_ms - s->last_activity_ms);
    else wb_fmt(&w, ",\"last_activity_ago_ms\":null");
    wb_fmt(&w, ",\"writes\":%" PRIu32 ",\"write_sectors\":%" PRIu32 ",\"writes_dropped\":%" PRIu32, s->writes,
           s->write_sectors, s->writes_dropped);
    wb_fmt(&w, ",\"ejects\":%" PRIu32 ",\"unsupported\":%" PRIu32, s->ejects, s->unsupported);
    if (s->unsupported) wb_fmt(&w, ",\"last_unsupported_op\":\"%02" PRIX32 "\"", s->last_unsupported_op & 0xFFu);
    if (live) wb_fmt(&w, ",\"up_ms\":%" PRIu32, now_ms);
    wb_fmt(&w, "}\n");
    return wb_end(&w);
}
