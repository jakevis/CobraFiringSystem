/*
 * WiFi setup form parsing, the soft-AP request check and the HTTP API lines.
 * See net_api.h. Plain C, host-tested.
 */
#include "net_api.h"

#include <inttypes.h>
#include <stdarg.h>
#include <stdio.h>
#include <string.h>

#include "ble_json.h"

/* ------------------------------------------------------ WiFi setup form */

static int hexval(char c)
{
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

/* URL-decodes src[0..n) into dst (cap bytes incl. NUL). Returns the decoded
   length, or -1 on a bad escape, or -2 if it does not fit. *has_nul is set
   if a %00 was decoded. */
static long url_decode(const char *src, size_t n, char *dst, size_t cap, bool *has_nul)
{
    size_t k = 0;
    *has_nul = false;
    for (size_t i = 0; i < n; i++) {
        char c = src[i];
        if (c == '+') {
            c = ' ';
        } else if (c == '%') {
            if (i + 2 >= n) return -1;   /* needs two hex digits after it */
            int hi = hexval(src[i + 1]), lo = hexval(src[i + 2]);
            if (hi < 0 || lo < 0) return -1;
            c = (char)(hi * 16 + lo);
            if (!c) *has_nul = true;
            i += 2;
        }
        if (k + 1 >= cap) return -2;
        dst[k++] = c;
    }
    dst[k] = 0;
    return (long)k;
}

static bool is_hex64(const char *p, size_t n)
{
    if (n != WIFI_PSK_HEX_LEN) return false;
    for (size_t i = 0; i < n; i++)
        if (hexval(p[i]) < 0) return false;
    return true;
}

wifi_form_err_t wifi_form_parse(const char *body, size_t len, char ssid[WIFI_SSID_MAX + 1],
                                char pass[WIFI_PSK_HEX_LEN + 1])
{
    /* Decode into buffers one byte larger than allowed, to tell "too long" from "fits". */
    char s[WIFI_SSID_MAX + 2] = "", p[WIFI_PSK_HEX_LEN + 2] = "", o[8] = "";
    long slen = 0, plen = 0;
    bool s_nul = false, s_long = false, p_long = false, p_nul = false;
    wifi_form_err_t err = WIFI_FORM_OK;

    size_t i = 0;
    while (i < len) {
        size_t end = i;
        while (end < len && body[end] != '&') end++;
        const char *eq = memchr(body + i, '=', end - i);
        size_t klen = eq ? (size_t)(eq - (body + i)) : end - i;
        const char *val = eq ? eq + 1 : body + end;
        size_t vlen = eq ? (size_t)(body + end - val) : 0;
        bool nul = false;
        long r = 0;
        if (klen == 4 && !memcmp(body + i, "ssid", 4)) {
            r = url_decode(val, vlen, s, sizeof(s), &nul);
            s_long = r == -2;
            s_nul = nul;
            slen = r;
        } else if (klen == 8 && !memcmp(body + i, "password", 8)) {
            r = url_decode(val, vlen, p, sizeof(p), &nul);
            p_long = r == -2;
            plen = r;
            p_nul = nul;           /* NUL is not printable: reported as a bad character below */
        } else if (klen == 4 && !memcmp(body + i, "open", 4)) {
            r = url_decode(val, vlen, o, sizeof(o), &nul);
            if (r == -2) r = 1;    /* a long value still means "ticked" */
        }
        if (r == -1) {
            err = WIFI_FORM_BAD_ENCODING;
            goto out;
        }
        i = end + 1;
    }
    bool open = o[0] != 0;

    if (s_long || slen > WIFI_SSID_MAX) err = WIFI_FORM_SSID_TOO_LONG;
    else if (slen <= 0) err = WIFI_FORM_NO_SSID;
    else if (s_nul) err = WIFI_FORM_SSID_NUL;
    else if (open && (plen > 0 || p_long)) err = WIFI_FORM_PASS_WITH_OPEN;
    else if (open) err = WIFI_FORM_OK;
    else if (p_long) err = WIFI_FORM_PASS_TOO_LONG;
    else if (plen <= 0) err = WIFI_FORM_PASS_MISSING;
    else if (is_hex64(p, (size_t)plen)) err = WIFI_FORM_OK;
    else if (plen > WIFI_PASS_MAX) err = WIFI_FORM_PASS_TOO_LONG;
    else if (plen < WIFI_PASS_MIN) err = WIFI_FORM_PASS_TOO_SHORT;
    else {
        bool bad = p_nul;
        for (long k = 0; k < plen; k++)
            if ((unsigned char)p[k] < 0x20 || (unsigned char)p[k] > 0x7e) bad = true;
        if (bad) err = WIFI_FORM_PASS_BAD_CHAR;
    }

out:
    if (err == WIFI_FORM_OK) {
        memcpy(ssid, s, (size_t)slen);
        ssid[slen] = 0;
        if (open) {
            pass[0] = 0;
        } else {
            memcpy(pass, p, (size_t)plen);
            pass[plen] = 0;
        }
    } else {
        memset(ssid, 0, WIFI_SSID_MAX + 1);
        memset(pass, 0, WIFI_PSK_HEX_LEN + 1);
    }
    /* Do not leave the password on the stack. volatile: the compiler may not drop it. */
    volatile char *vp = p;
    for (size_t k = 0; k < sizeof(p); k++) vp[k] = 0;
    return err;
}

const char *wifi_form_err_text(wifi_form_err_t e)
{
    switch (e) {
    case WIFI_FORM_OK:             return "saved";
    case WIFI_FORM_BAD_ENCODING:   return "the form data was not encoded correctly";
    case WIFI_FORM_NO_SSID:        return "enter the network name (SSID)";
    case WIFI_FORM_SSID_TOO_LONG:  return "the network name is longer than 32 bytes";
    case WIFI_FORM_SSID_NUL:       return "the network name must not contain a NUL byte";
    case WIFI_FORM_PASS_MISSING:   return "enter the password, or tick \"open network\"";
    case WIFI_FORM_PASS_WITH_OPEN: return "\"open network\" is ticked but a password was entered";
    case WIFI_FORM_PASS_TOO_SHORT: return "the password must be at least 8 characters";
    case WIFI_FORM_PASS_TOO_LONG:  return "the password must be at most 63 characters (or 64 hex digits)";
    case WIFI_FORM_PASS_BAD_CHAR:  return "the password may only contain printable ASCII characters";
    }
    return "invalid form";
}

/* ----------------------------------------------------- soft-AP request check */

bool net_request_from_softap(const uint8_t local[4], const uint8_t peer[4], const uint8_t ap_ip[4],
                             const uint8_t ap_mask[4])
{
    bool any_mask = false;
    for (int i = 0; i < 4; i++) {
        if (local[i] != ap_ip[i]) return false;
        if ((peer[i] & ap_mask[i]) != (ap_ip[i] & ap_mask[i])) return false;
        any_mask |= ap_mask[i] != 0;
    }
    if (!any_mask) return false;   /* no subnet known: refuse */
    /* The peer must be a host on the subnet, not the AP itself, network or broadcast. */
    bool is_self = !memcmp(peer, ap_ip, 4), net = true, bcast = true;
    for (int i = 0; i < 4; i++) {
        if (peer[i] & (uint8_t)~ap_mask[i]) net = false;
        if ((peer[i] | ap_mask[i]) != 0xFF) bcast = false;
    }
    return !is_self && !net && !bcast;
}

bool net_ipv4_from_addr(const uint8_t *addr, size_t len, uint8_t out[4])
{
    static const uint8_t MAPPED[12] = { 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xFF, 0xFF };
    if (len == 4) {
        memcpy(out, addr, 4);
        return true;
    }
    if (len == 16 && !memcmp(addr, MAPPED, 12)) {
        memcpy(out, addr + 12, 4);
        return true;
    }
    return false;
}

/* ------------------------------------------------------- small JSON builder */

typedef struct {
    char *p;
    size_t cap, len;
    bool over;
} jw_t;

static void jw_init(jw_t *b, char *out, size_t cap)
{
    b->p = out;
    b->cap = cap;
    b->len = 0;
    b->over = cap == 0;
    if (cap) out[0] = 0;
}

static void jw_fmt(jw_t *b, const char *fmt, ...) __attribute__((format(printf, 2, 3)));
static void jw_fmt(jw_t *b, const char *fmt, ...)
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

/* JSON string, or null for NULL. Same rule as ble_json.c: quotes and
   backslashes escaped, anything outside printable ASCII becomes '?'. */
static void jw_str(jw_t *b, const char *s, size_t max)
{
    if (!s) {
        jw_fmt(b, "null");
        return;
    }
    jw_fmt(b, "\"");
    for (size_t i = 0; i < max && s[i]; i++) {
        unsigned char c = (unsigned char)s[i];
        if (c == '"' || c == '\\') jw_fmt(b, "\\%c", c);
        else if (c < 0x20 || c >= 0x7f) jw_fmt(b, "?");
        else jw_fmt(b, "%c", c);
    }
    jw_fmt(b, "\"");
}

static size_t jw_end(jw_t *b)
{
    jw_fmt(b, "\n");
    if (b->over) {
        if (b->cap) b->p[0] = 0;
        return 0;
    }
    return b->len;
}

/* ------------------------------------------------------------ HTTP API */

static const char *sta_code(sta_state_t s)
{
    switch (s) {
    case STA_NOT_CONFIGURED: return "not_configured";
    case STA_CONNECTING:     return "connecting";
    case STA_CONNECTED:      return "connected";
    case STA_RETRY_WAIT:     return "retry_wait";
    }
    return "?";
}

size_t api_net_line(char *out, size_t cap, const net_status_t *n)
{
    jw_t b;
    jw_init(&b, out, cap);
    jw_fmt(&b, "{\"t\":\"net\",\"sta\":\"%s\",\"ssid\":", sta_code(n->sta));
    jw_str(&b, n->sta == STA_NOT_CONFIGURED ? NULL : n->sta_ssid, sizeof(n->sta_ssid));
    if (n->sta == STA_CONNECTED) {
        jw_fmt(&b, ",\"ip\":\"%u.%u.%u.%u\"", n->sta_ip[0], n->sta_ip[1], n->sta_ip[2], n->sta_ip[3]);
        if (n->rssi) jw_fmt(&b, ",\"rssi\":%d", n->rssi);
        else jw_fmt(&b, ",\"rssi\":null");
    } else {
        jw_fmt(&b, ",\"ip\":null,\"rssi\":null");
    }
    if (n->sta == STA_CONNECTED && n->channel)
        jw_fmt(&b, ",\"bssid\":\"%02x:%02x:%02x:%02x:%02x:%02x\",\"channel\":%u", n->bssid[0], n->bssid[1],
               n->bssid[2], n->bssid[3], n->bssid[4], n->bssid[5], n->channel);
    else
        jw_fmt(&b, ",\"bssid\":null,\"channel\":null");
    jw_fmt(&b, ",\"retries\":%" PRIu32 ",\"reason\":%u,\"hostname\":", n->retries, n->last_reason);
    jw_str(&b, n->hostname, sizeof(n->hostname));
    jw_fmt(&b, ",\"mdns\":%s,\"ap_ssid\":", n->mdns_up ? "true" : "false");
    jw_str(&b, n->ap_ssid, sizeof(n->ap_ssid));
    jw_fmt(&b, "}");
    return jw_end(&b);
}

/* ------------------------------------------------- WiFi page: scan, state */

const char *wifi_reason_text(uint8_t reason)
{
    switch (reason) {
    case 0:                              return "";
    case NET_REASON_4WAY_TIMEOUT:
    case NET_REASON_HANDSHAKE_TIMEOUT:
    case NET_REASON_MIC_FAILURE:         return "wrong password";
    case NET_REASON_AUTH_FAIL:           return "the network refused the login (often a wrong password)";
    case NET_REASON_AUTH_EXPIRE:         return "the login timed out (weak signal, or a wrong password)";
    case NET_REASON_NO_AP_FOUND:         return "network not found (out of range, name not exact, or 5 GHz only)";
    case NET_REASON_NO_AP_SECURITY:      return "the network's security type is not supported";
    case NET_REASON_NO_AP_AUTHMODE:      return "the network uses no or weak security (open, WEP or WPA1) "
                                                "but a password was saved";
    case NET_REASON_NO_AP_RSSI:          return "the signal is too weak";
    case NET_REASON_BEACON_TIMEOUT:      return "lost the signal";
    case NET_REASON_ASSOC_TOOMANY:       return "the access point is full";
    case NET_REASON_ASSOC_FAIL:          return "the access point refused the connection";
    case NET_REASON_CONNECTION_FAIL:     return "the connection failed";
    case NET_REASON_802_1X_FAILED:       return "enterprise (802.1X) login failed: not supported";
    case NET_REASON_AUTH_LEAVE:
    case NET_REASON_ASSOC_LEAVE:         return "disconnected by the access point";
    }
    return "disconnected";
}

bool wifi_reason_is_password(uint8_t reason)
{
    return reason == NET_REASON_4WAY_TIMEOUT || reason == NET_REASON_HANDSHAKE_TIMEOUT ||
           reason == NET_REASON_MIC_FAILURE || reason == NET_REASON_AUTH_FAIL;
}

const char *wifi_sec_code(wifi_sec_t s)
{
    switch (s) {
    case WIFI_SEC_OPEN:       return "open";
    case WIFI_SEC_WPA2:       return "wpa2";
    case WIFI_SEC_WPA3:       return "wpa3";
    case WIFI_SEC_WEP:        return "wep";
    case WIFI_SEC_WPA1:       return "wpa";
    case WIFI_SEC_ENTERPRISE: return "enterprise";
    case WIFI_SEC_OTHER:      return "other";
    }
    return "other";
}

bool wifi_sec_supported(wifi_sec_t s)
{
    return s == WIFI_SEC_OPEN || s == WIFI_SEC_WPA2 || s == WIFI_SEC_WPA3;
}

/* Next UTF-8 code point from s[*i..n). Returns it, or -1 if the bytes are not
   valid UTF-8 (overlong forms, surrogates and values above U+10FFFF included). */
static long utf8_next(const uint8_t *s, size_t n, size_t *i)
{
    uint8_t c = s[*i];
    if (c < 0x80) {
        (*i)++;
        return c;
    }
    int more;
    long cp, min;
    if ((c & 0xE0) == 0xC0) more = 1, cp = c & 0x1F, min = 0x80;
    else if ((c & 0xF0) == 0xE0) more = 2, cp = c & 0x0F, min = 0x800;
    else if ((c & 0xF8) == 0xF0) more = 3, cp = c & 0x07, min = 0x10000;
    else return -1;
    if (*i + (size_t)more >= n) return -1;   /* continuation bytes cut off */
    for (int k = 1; k <= more; k++) {
        uint8_t d = s[*i + (size_t)k];
        if ((d & 0xC0) != 0x80) return -1;
        cp = (cp << 6) | (d & 0x3F);
    }
    if (cp < min || cp > 0x10FFFF || (cp >= 0xD800 && cp <= 0xDFFF)) return -1;
    *i += (size_t)more + 1;
    return cp;
}

/* Up to max bytes of s (stops at NUL). True if all of it is valid UTF-8 without control characters. */
static bool utf8_name_ok(const uint8_t *s, size_t max)
{
    size_t n = strnlen((const char *)s, max), i = 0;
    while (i < n) {
        long cp = utf8_next(s, n, &i);
        if (cp < 0x20 || cp == 0x7F || (cp >= 0x80 && cp < 0xA0)) return false;   /* -1 included */
    }
    return true;
}

/* JSON string from UTF-8 text, plain ASCII out: non-ASCII as \uXXXX (surrogate pairs above U+FFFF),
   control characters and < > & as \u00XX (so it can sit inside a <script> element). An invalid byte
   becomes U+FFFD. */
static void jw_str_utf8(jw_t *b, const char *s, size_t max)
{
    const uint8_t *u = (const uint8_t *)s;
    size_t n = strnlen(s, max), i = 0;
    jw_fmt(b, "\"");
    while (i < n) {
        long cp = utf8_next(u, n, &i);
        if (cp < 0) {
            cp = 0xFFFD;
            i++;
        }
        if (cp == '"' || cp == '\\') jw_fmt(b, "\\%c", (char)cp);
        else if (cp == '<' || cp == '>' || cp == '&') jw_fmt(b, "\\u%04lx", (unsigned long)cp);   /* safe in <script> */
        else if (cp >= 0x20 && cp < 0x7F) jw_fmt(b, "%c", (char)cp);
        else if (cp < 0x10000) jw_fmt(b, "\\u%04lx", (unsigned long)cp);
        else {
            unsigned long v = (unsigned long)cp - 0x10000;
            jw_fmt(b, "\\u%04lx\\u%04lx", 0xD800 + (v >> 10), 0xDC00 + (v & 0x3FF));
        }
    }
    jw_fmt(b, "\"");
}

void wifi_scan_clear(wifi_scan_list_t *l)
{
    memset(l, 0, sizeof(*l));
}

bool wifi_scan_add(wifi_scan_list_t *l, const uint8_t *ssid, size_t max, int8_t rssi, wifi_sec_t sec,
                   uint8_t channel)
{
    if (max > WIFI_SSID_MAX) max = WIFI_SSID_MAX;
    size_t len = strnlen((const char *)ssid, max);
    if (!len || !utf8_name_ok(ssid, max)) {
        l->skipped++;
        return false;
    }
    /* Same name already listed: keep the stronger record, at its sorted place. */
    for (unsigned i = 0; i < l->n; i++) {
        if (strlen(l->ap[i].ssid) != len || memcmp(l->ap[i].ssid, ssid, len)) continue;
        if (rssi <= l->ap[i].rssi) return true;
        memmove(&l->ap[i], &l->ap[i + 1], (l->n - i - 1) * sizeof(l->ap[0]));
        l->n--;
        break;
    }
    unsigned at = 0;
    while (at < l->n && l->ap[at].rssi >= rssi) at++;
    if (at >= WIFI_SCAN_MAX) return false;   /* full, and weaker than all of them */
    unsigned keep = l->n < WIFI_SCAN_MAX ? l->n : WIFI_SCAN_MAX - 1;
    memmove(&l->ap[at + 1], &l->ap[at], (keep - at) * sizeof(l->ap[0]));
    wifi_scan_ap_t *a = &l->ap[at];
    memset(a, 0, sizeof(*a));
    memcpy(a->ssid, ssid, len);
    a->rssi = rssi;
    a->sec = (uint8_t)sec;
    a->channel = channel;
    l->n = keep + 1;
    return true;
}

static const char *scan_code(wifi_scan_state_t st)
{
    switch (st) {
    case WIFI_SCAN_NONE:    return "none";
    case WIFI_SCAN_RUNNING: return "running";
    case WIFI_SCAN_DONE:    return "done";
    case WIFI_SCAN_FAILED:  return "failed";
    }
    return "none";
}

size_t api_wifi_scan_json(char *out, size_t cap, wifi_scan_state_t st, const wifi_scan_list_t *l, uint32_t age_ms)
{
    jw_t b;
    jw_init(&b, out, cap);
    jw_fmt(&b, "{\"scan\":\"%s\",\"age_s\":", scan_code(st));
    bool have = l && l->n;
    if (have || st == WIFI_SCAN_DONE) jw_fmt(&b, "%" PRIu32, age_ms / 1000);
    else jw_fmt(&b, "null");
    jw_fmt(&b, ",\"networks\":[");
    for (unsigned i = 0; l && i < l->n && i < WIFI_SCAN_MAX; i++) {
        const wifi_scan_ap_t *a = &l->ap[i];
        jw_fmt(&b, "%s{\"ssid\":", i ? "," : "");
        jw_str_utf8(&b, a->ssid, sizeof(a->ssid));
        jw_fmt(&b, ",\"rssi\":%d,\"sec\":\"%s\",\"ok\":%s,\"ch\":%u}", a->rssi, wifi_sec_code((wifi_sec_t)a->sec),
               wifi_sec_supported((wifi_sec_t)a->sec) ? "true" : "false", a->channel);
    }
    jw_fmt(&b, "],\"skipped\":%u}", l ? l->skipped : 0);
    return jw_end(&b);
}

size_t api_wifi_state_json(char *out, size_t cap, const net_status_t *n, uint32_t now_ms)
{
    jw_t b;
    jw_init(&b, out, cap);
    jw_fmt(&b, "{\"sta\":\"%s\",\"step\":", sta_code(n->sta));
    if (n->sta == STA_CONNECTING) jw_fmt(&b, "\"%s\"", n->sta_associated ? "address" : "joining");
    else jw_fmt(&b, "null");
    jw_fmt(&b, ",\"ssid\":");
    if (n->sta == STA_NOT_CONFIGURED) jw_fmt(&b, "null");
    else jw_str_utf8(&b, n->sta_ssid, sizeof(n->sta_ssid));
    jw_fmt(&b, ",\"pass_set\":%s", n->sta != STA_NOT_CONFIGURED && n->sta_pass_set ? "true" : "false");
    if (n->sta == STA_CONNECTED) {
        jw_fmt(&b, ",\"ip\":\"%u.%u.%u.%u\"", n->sta_ip[0], n->sta_ip[1], n->sta_ip[2], n->sta_ip[3]);
        if (n->rssi) jw_fmt(&b, ",\"rssi\":%d", n->rssi);
        else jw_fmt(&b, ",\"rssi\":null");
    } else {
        jw_fmt(&b, ",\"ip\":null,\"rssi\":null");
    }
    /* The last failure, while it still matters: retrying (or connecting again after it). */
    bool failing = (n->sta == STA_RETRY_WAIT || n->sta == STA_CONNECTING) && n->retries && n->last_reason;
    if (failing) {
        jw_fmt(&b, ",\"reason\":%u,\"why\":", n->last_reason);
        jw_str(&b, wifi_reason_text(n->last_reason), 96);
        jw_fmt(&b, ",\"password_problem\":%s", wifi_reason_is_password(n->last_reason) ? "true" : "false");
    } else {
        jw_fmt(&b, ",\"reason\":null,\"why\":null,\"password_problem\":false");
    }
    jw_fmt(&b, ",\"retries\":%" PRIu32 ",\"retry_in_s\":", n->retries);
    if (n->sta == STA_RETRY_WAIT) {
        int32_t left = (int32_t)(n->retry_at_ms - now_ms);
        jw_fmt(&b, "%" PRId32, left > 0 ? (left + 999) / 1000 : 0);
    } else {
        jw_fmt(&b, "null");
    }
    jw_fmt(&b, ",\"hostname\":");
    jw_str(&b, n->hostname, sizeof(n->hostname));
    jw_fmt(&b, ",\"mdns\":%s,\"ap_ssid\":", n->mdns_up ? "true" : "false");
    jw_str(&b, n->ap_ssid, sizeof(n->ap_ssid));
    jw_fmt(&b, "}");
    return jw_end(&b);
}

static void emit(api_write_fn write, void *ctx, const char *line, size_t n)
{
    if (n) write(ctx, line, n);
}

void api_status_lines(const bridge_state_t *s, uint32_t now_ms, const char *fw_name, const char *fw_version,
                      const char *device, char *line, size_t cap, api_write_fn write, void *ctx)
{
    emit(write, ctx, line, blej_hello(line, cap, fw_name, fw_version, device, now_ms, control_word(&s->ctl)));
    emit(write, ctx, line, api_net_line(line, cap, &s->net));
    emit(write, ctx, line, api_control_line(line, cap, &s->ctl, now_ms));
    emit(write, ctx, line, blej_bridge(line, cap, s, now_ms, false));
    emit(write, ctx, line, blej_remote(line, cap, s, now_ms, false));
    emit(write, ctx, line, blej_show(line, cap, &s->show, now_ms, false));
    for (unsigned i = 0; i < s->modules.n && i < COBRA_TABLE_MAX; i++)
        emit(write, ctx, line, blej_module(line, cap, &s->modules.e[i], now_ms, false));
    emit(write, ctx, line, blej_modules_end(line, cap, &s->modules));
    for (unsigned i = 0; i < s->fired.n && i < COBRA_FIRED_MAX; i++)
        emit(write, ctx, line, blej_fired(line, cap, &s->fired.e[i], now_ms, false));
    emit(write, ctx, line, blej_fired_session(line, cap, s, now_ms, false));
    for (unsigned i = 0; i < s->shots.n && i < COBRA_SHOT_CHANNELS; i++)
        emit(write, ctx, line, blej_fired_cues(line, cap, &s->shots.ch[i], now_ms, false));
    for (unsigned i = 0; i < s->usb_dev_n && i < USB_DEVS_MAX; i++)
        emit(write, ctx, line, blej_usbdev(line, cap, &s->usb_devs[i]));
}

void api_scripts_lines(const bridge_state_t *s, api_events_fetch_fn fetch, void *fetch_ctx, cobra_script_event_t *buf,
                       size_t buf_n, char *line, size_t cap, api_write_fn write, void *ctx)
{
    for (unsigned i = 0; i < s->scripts.n && i < COBRA_SCRIPTS_MAX; i++) {
        const cobra_script_info_t *si = &s->scripts.s[i];
        emit(write, ctx, line, blej_script(line, cap, si));
        size_t n = fetch ? fetch(fetch_ctx, (int)i, buf, buf_n) : 0;
        if (n > si->stored) n = si->stored;
        for (size_t k = 0; k < n; k++) emit(write, ctx, line, blej_event(line, cap, &buf[k]));
    }
    emit(write, ctx, line, blej_scripts_end(line, cap, &s->scripts, s->scripts_running, s->scripts_end));
}

size_t api_control_line(char *out, size_t cap, const control_status_t *c, uint32_t now_ms)
{
    jw_t b;
    jw_init(&b, out, cap);
    jw_fmt(&b, "{\"t\":\"control\",\"enabled\":%s,\"settings\":%s,\"firing\":%s,\"maint\":%s,\"auth\":\"none\","
               "\"accepted\":%" PRIu32 ",\"refused\":%" PRIu32 ",\"last\":", c->enabled ? "true" : "false",
           c->settings ? "true" : "false", c->firing ? "true" : "false", c->maint ? "true" : "false", c->accepted,
           c->refused);
    if (!c->have_last) {
        jw_fmt(&b, "null}");
        return jw_end(&b);
    }
    jw_fmt(&b, "{\"cmd\":");
    jw_str(&b, c->last_cmd, sizeof(c->last_cmd));
    jw_fmt(&b, ",\"result\":");
    jw_str(&b, c->last_result, sizeof(c->last_result));
    jw_fmt(&b, ",\"frame\":");
    jw_str(&b, c->last_frame[0] ? c->last_frame : NULL, sizeof(c->last_frame));
    jw_fmt(&b, ",\"src\":\"%u.%u.%u.%u\",\"ago_ms\":%" PRIu32 "}}", c->last_src[0], c->last_src[1], c->last_src[2],
           c->last_src[3], now_ms - c->last_t_ms);
    return jw_end(&b);
}

size_t api_control_json(char *out, size_t cap, const api_ctl_reply_t *r)
{
    jw_t b;
    jw_init(&b, out, cap);
    jw_fmt(&b, "{\"ok\":%s,\"%s\":", r->ok ? "true" : "false", r->ok ? "result" : "error");
    jw_str(&b, r->code, 32);
    jw_fmt(&b, ",\"detail\":");
    jw_str(&b, r->detail, 120);
    jw_fmt(&b, ",\"cmd\":");
    jw_str(&b, r->cmd, 24);
    if (r->has_module) jw_fmt(&b, ",\"module\":%u", r->module);
    else jw_fmt(&b, ",\"module\":null");
    if (r->has_address) jw_fmt(&b, ",\"address\":%u", r->address);
    else jw_fmt(&b, ",\"address\":null");
    jw_fmt(&b, ",\"address_rule\":");
    jw_str(&b, r->address_rule, 16);
    jw_fmt(&b, ",\"frame\":");
    jw_str(&b, r->frame, 3 * COBRA_MAX_TX);
    jw_fmt(&b, ",\"sends\":%u}", r->sends);
    return jw_end(&b);
}

void api_frames_lines(const bridge_state_t *s, char *line, size_t cap, api_write_fn write, void *ctx)
{
    uint32_t n = s->frame_count < LOG_FRAMES ? s->frame_count : LOG_FRAMES;
    for (uint32_t i = 0; i < n; i++) {   /* oldest first */
        const frame_log_t *f = &s->frames[(s->frame_head + LOG_FRAMES - n + i) % LOG_FRAMES];
        emit(write, ctx, line, blej_frame(line, cap, f));
    }
    emit(write, ctx, line, blej_frames_end(line, cap, n));
}

size_t api_version_json(char *out, size_t cap, const api_version_t *v)
{
    jw_t b;
    jw_init(&b, out, cap);
    jw_fmt(&b, "{\"project\":");
    jw_str(&b, v->project, 32);
    jw_fmt(&b, ",\"device\":");
    jw_str(&b, v->device && v->device[0] ? v->device : NULL, 16);
    jw_fmt(&b, ",\"version\":");
    jw_str(&b, v->version, 32);
    jw_fmt(&b, ",\"build_time\":");
    jw_str(&b, v->build_time, 32);
    jw_fmt(&b, ",\"idf\":");
    jw_str(&b, v->idf, 32);
    jw_fmt(&b, ",\"partition\":");
    jw_str(&b, v->partition, 16);
    jw_fmt(&b, ",\"state\":");
    jw_str(&b, v->state, 24);
    jw_fmt(&b, ",\"pending_verify\":%s,\"verified\":%s,\"rolled_back_from\":", v->pending_verify ? "true" : "false",
           v->pending_verify ? "false" : "true");
    jw_str(&b, v->rolled_back_from && v->rolled_back_from[0] ? v->rolled_back_from : NULL, 16);
    jw_fmt(&b, ",\"key\":");
    jw_str(&b, v->key_fingerprint, 32);
    if (v->image_max)
        jw_fmt(&b, ",\"image_max\":%" PRIu32 ",\"csv_from\":%" PRIu32, v->image_max, v->csv_from);
    jw_fmt(&b, ",\"up_ms\":%" PRIu32 "}", v->uptime_ms);
    return jw_end(&b);
}

size_t api_result_json(char *out, size_t cap, bool ok, const char *msg, const char *detail)
{
    jw_t b;
    jw_init(&b, out, cap);
    jw_fmt(&b, "{\"ok\":%s,\"%s\":", ok ? "true" : "false", ok ? "result" : "error");
    jw_str(&b, msg, 96);
    if (detail) {
        jw_fmt(&b, ",\"detail\":");
        jw_str(&b, detail, 320);
    }
    jw_fmt(&b, "}");
    return jw_end(&b);
}

/* ----------------------------------------------------------- OTA signature */

bool ota_sig_from_hex(const char *hex, size_t len, uint8_t out[64])
{
    if (!hex || len != OTA_SIG_HEX_LEN) return false;
    for (size_t i = 0; i < 64; i++) {
        int hi = hexval(hex[2 * i]), lo = hexval(hex[2 * i + 1]);
        if (hi < 0 || lo < 0) return false;
        out[i] = (uint8_t)(hi * 16 + lo);
    }
    return true;
}
