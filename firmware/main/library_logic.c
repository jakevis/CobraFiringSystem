/*
 * Scene library store: hardware-free parts. See library_logic.h.
 */
#include "library_logic.h"

#include <stdio.h>
#include <string.h>

/* ------------------------------------------------------- JSON check */

enum {
    S_VALUE,          /* a value must come */
    S_VALUE_OR_CLOSE, /* first element of an array: a value or ']' */
    S_KEY_OR_CLOSE,   /* first member of an object: a key or '}' */
    S_KEY,            /* after ',' in an object: a key */
    S_COLON,
    S_AFTER,          /* after a value inside a container: ',' or the closing bracket */
    S_DONE,           /* the top-level value is complete: only white space may follow */
    S_STR,
    S_ESC,
    S_HEX,
    S_UTF8,
    S_LIT,
    S_NUM,
};

enum { N_MINUS, N_ZERO, N_INT, N_DOT, N_FRAC, N_E, N_ESIGN, N_EXP };

static bool is_ws(uint8_t c)
{
    return c == ' ' || c == '\t' || c == '\n' || c == '\r';
}

static bool is_digit(uint8_t c)
{
    return c >= '0' && c <= '9';
}

static bool fail(libj_t *j, const char *why)
{
    if (!j->err) {
        j->err = why;
        j->err_pos = j->pos;
    }
    return false;
}

void libj_init(libj_t *j)
{
    memset(j, 0, sizeof(*j));
    j->st = S_VALUE;
}

static void value_done(libj_t *j)
{
    j->st = j->depth == 0 ? S_DONE : S_AFTER;
}

/* A value starts at the current byte: note whether it is the top-level "v". */
static void value_start(libj_t *j, bool is_number)
{
    j->val_is_v = j->cur_is_v;
    j->cur_is_v = false;
    if (j->val_is_v) {
        j->v_seen = true;
        if (!is_number) j->v_bad = true;
        j->vtoklen = 0;
    }
}

static bool push(libj_t *j, uint8_t kind)
{
    if (j->depth >= LIBJ_DEPTH_MAX) return fail(j, "nested too deeply");
    j->stack[j->depth++] = kind;
    return true;
}

static void pop(libj_t *j)
{
    j->depth--;
    value_done(j);
}

static void num_char(libj_t *j, uint8_t c)
{
    if (j->val_is_v && j->vtoklen < sizeof(j->vtok)) j->vtok[j->vtoklen++] = (char)c;
}

static void num_end(libj_t *j)
{
    if (j->val_is_v && !(j->vtoklen == 1 && j->vtok[0] == '1')) j->v_bad = true;
    j->val_is_v = false;
    value_done(j);
}

/* One byte. Returns false on an error. */
static bool step(libj_t *j, uint8_t c)
{
again:
    switch (j->st) {
    case S_VALUE:
    case S_VALUE_OR_CLOSE:
        if (is_ws(c)) return true;
        if (!j->started) {
            j->started = true;
            if (c != '{') return fail(j, "the top level is not an object");
        }
        if (j->st == S_VALUE_OR_CLOSE && c == ']') {
            pop(j);
            return true;
        }
        if (c == '{') {
            value_start(j, false);
            if (!push(j, 'O')) return false;
            j->st = S_KEY_OR_CLOSE;
            return true;
        }
        if (c == '[') {
            value_start(j, false);
            if (!push(j, 'A')) return false;
            j->st = S_VALUE_OR_CLOSE;
            return true;
        }
        if (c == '"') {
            value_start(j, false);
            j->in_key = false;
            j->st = S_STR;
            return true;
        }
        if (c == '-' || is_digit(c)) {
            value_start(j, true);
            num_char(j, c);
            j->num = c == '-' ? N_MINUS : c == '0' ? N_ZERO : N_INT;
            j->st = S_NUM;
            return true;
        }
        if (c == 't' || c == 'f' || c == 'n') {
            value_start(j, false);
            j->lit = c == 't' ? "true" : c == 'f' ? "false" : "null";
            j->lit_i = 1;
            j->st = S_LIT;
            return true;
        }
        return fail(j, "a value was expected");
    case S_KEY_OR_CLOSE:
    case S_KEY:
        if (is_ws(c)) return true;
        if (j->st == S_KEY_OR_CLOSE && c == '}') {
            pop(j);
            return true;
        }
        if (c != '"') return fail(j, "a key (a string) was expected");
        j->in_key = true;
        j->keylen = 0;
        j->key_plain = true;
        j->st = S_STR;
        return true;
    case S_COLON:
        if (is_ws(c)) return true;
        if (c != ':') return fail(j, "':' was expected");
        j->st = S_VALUE;
        return true;
    case S_AFTER:
        if (is_ws(c)) return true;
        if (c == ',') {
            j->st = j->stack[j->depth - 1] == 'O' ? S_KEY : S_VALUE;
            return true;
        }
        if ((c == '}' && j->stack[j->depth - 1] == 'O') || (c == ']' && j->stack[j->depth - 1] == 'A')) {
            pop(j);
            return true;
        }
        return fail(j, "',' or a closing bracket was expected");
    case S_DONE:
        if (is_ws(c)) return true;
        return fail(j, "data after the end of the document");
    case S_STR:
        if (c == '"') {
            if (j->in_key) {
                j->cur_is_v = j->depth == 1 && j->key_plain && j->keylen == 1 && j->key[0] == 'v';
                j->st = S_COLON;
            } else {
                value_done(j);
            }
            return true;
        }
        if (c == '\\') {
            j->key_plain = false;
            j->st = S_ESC;
            return true;
        }
        if (c < 0x20) return fail(j, "control character in a string");
        if (c >= 0x80) {
            if (c >= 0xC2 && c <= 0xDF) j->utf8_left = 1;
            else if (c >= 0xE0 && c <= 0xEF) j->utf8_left = 2;
            else if (c >= 0xF0 && c <= 0xF4) j->utf8_left = 3;
            else return fail(j, "not UTF-8");
            j->key_plain = false;
            j->st = S_UTF8;
            return true;
        }
        if (j->in_key) {
            if (j->keylen < sizeof(j->key)) j->key[j->keylen] = (char)c;
            j->keylen++;
        }
        return true;
    case S_ESC:
        if (c == 'u') {
            j->hex_left = 4;
            j->st = S_HEX;
            return true;
        }
        if (c && strchr("\"\\/bfnrt", c)) {
            j->st = S_STR;
            return true;
        }
        return fail(j, "bad escape in a string");
    case S_HEX:
        if (!(is_digit(c) || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F'))) return fail(j, "bad \\u escape");
        if (--j->hex_left == 0) j->st = S_STR;
        return true;
    case S_UTF8:
        if (c < 0x80 || c > 0xBF) return fail(j, "not UTF-8");
        if (--j->utf8_left == 0) j->st = S_STR;
        return true;
    case S_LIT:
        if (c != (uint8_t)j->lit[j->lit_i]) return fail(j, "unknown word (true, false or null expected)");
        if (j->lit[++j->lit_i] == 0) value_done(j);
        return true;
    case S_NUM:
        switch (j->num) {
        case N_MINUS:
            if (!is_digit(c)) return fail(j, "bad number");
            j->num = c == '0' ? N_ZERO : N_INT;
            num_char(j, c);
            return true;
        case N_ZERO:
        case N_INT:
            if (j->num == N_INT && is_digit(c)) {
                num_char(j, c);
                return true;
            }
            if (is_digit(c)) return fail(j, "bad number (leading zero)");
            if (c == '.') {
                j->num = N_DOT;
                num_char(j, c);
                return true;
            }
            if (c == 'e' || c == 'E') {
                j->num = N_E;
                num_char(j, c);
                return true;
            }
            num_end(j);
            goto again;
        case N_DOT:
            if (!is_digit(c)) return fail(j, "bad number");
            j->num = N_FRAC;
            num_char(j, c);
            return true;
        case N_FRAC:
            if (is_digit(c)) {
                num_char(j, c);
                return true;
            }
            if (c == 'e' || c == 'E') {
                j->num = N_E;
                num_char(j, c);
                return true;
            }
            num_end(j);
            goto again;
        case N_E:
            if (c == '+' || c == '-') {
                j->num = N_ESIGN;
                num_char(j, c);
                return true;
            }
            /* fall through */
        case N_ESIGN:
            if (!is_digit(c)) return fail(j, "bad number");
            j->num = N_EXP;
            num_char(j, c);
            return true;
        default: /* N_EXP */
            if (is_digit(c)) {
                num_char(j, c);
                return true;
            }
            num_end(j);
            goto again;
        }
    default:
        return fail(j, "internal state");
    }
}

bool libj_feed(libj_t *j, const uint8_t *p, size_t n)
{
    if (j->err) return false;
    for (size_t i = 0; i < n; i++) {
        if (!step(j, p[i])) return false;
        j->pos++;
    }
    return true;
}

const char *libj_end(libj_t *j, char *buf, size_t cap)
{
    if (j->err) {
        snprintf(buf, cap, "not valid JSON at byte %lu: %s", (unsigned long)j->err_pos, j->err);
        return buf;
    }
    if (!j->started) {
        snprintf(buf, cap, "empty document");
        return buf;
    }
    if (j->st != S_DONE) {
        snprintf(buf, cap, "not valid JSON: the document ends early (byte %lu)", (unsigned long)j->pos);
        return buf;
    }
    if (!j->v_seen) {
        snprintf(buf, cap, "no \"v\" at the top level (\"v\":1 expected)");
        return buf;
    }
    if (j->v_bad) {
        snprintf(buf, cap, "\"v\" is not 1 (this bridge stores version 1 documents)");
        return buf;
    }
    return NULL;
}

/* --------------------------------------------------- If-Match header */

bool lib_parse_etag(const char *s, uint32_t *rev)
{
    if (!s) return false;
    while (*s == ' ' || *s == '\t') s++;
    if (s[0] == 'W' && s[1] == '/') s += 2;
    bool quoted = *s == '"';
    if (quoted) s++;
    if (!is_digit((uint8_t)*s)) return false;
    uint64_t v = 0;
    while (is_digit((uint8_t)*s)) {
        v = v * 10u + (uint64_t)(*s - '0');
        if (v > 0xFFFFFFFFu) return false;
        s++;
    }
    if (quoted) {
        if (*s != '"') return false;
        s++;
    }
    while (*s == ' ' || *s == '\t') s++;
    if (*s) return false;
    *rev = (uint32_t)v;
    return true;
}

/* ------------------------------------- data kept in the app slots */

uint32_t store_image_max(uint32_t slot_size)
{
    return slot_size > STORE_CSV_AREA + STORE_LIB_AREA ? slot_size - STORE_CSV_AREA - STORE_LIB_AREA : 0;
}

uint32_t store_csv_from(uint32_t slot_size)
{
    return slot_size > STORE_CSV_AREA ? slot_size - STORE_CSV_AREA : 0;
}

const char *store_image_check(uint32_t image_len, uint32_t slot_size, char *buf, size_t cap)
{
    uint32_t max = store_image_max(slot_size), csv = store_csv_from(slot_size);
    if (image_len <= max) return NULL;
    if (image_len <= csv)
        snprintf(buf, cap, "a %lu-byte image is %lu bytes over the limit of %lu and would overwrite the scene "
                 "library kept in the slot it goes to", (unsigned long)image_len, (unsigned long)(image_len - max),
                 (unsigned long)max);
    else
        snprintf(buf, cap, "a %lu-byte image is %lu bytes over the limit of %lu and would overwrite the scene "
                 "library and the stored cobra.csv kept in the slot it goes to", (unsigned long)image_len,
                 (unsigned long)(image_len - max), (unsigned long)max);
    return buf;
}

/* -------------------------------------------------------- copies */

int lib_newest(const lib_copy_t c[LIB_COPIES])
{
    int best = -1;
    for (int i = 0; i < LIB_COPIES; i++)
        if (c[i].valid && (best < 0 || c[i].seq > c[best].seq)) best = i;
    return best;
}

int lib_target(const lib_copy_t c[LIB_COPIES], int slot)
{
    int a = slot * 2, b = slot * 2 + 1, newest = lib_newest(c);
    if (newest == a) return b;
    if (newest == b) return a;
    if (!c[a].valid) return a;
    if (!c[b].valid) return b;
    return c[a].seq <= c[b].seq ? a : b;
}
