/*
 * A tiny JSON validator for the host tests (test_ble_json.c, test_net_api.c).
 * Include once per test program; needs BLEJ_LINE_MAX from ble_json.h.
 */
#pragma once

#include <stdbool.h>
#include <string.h>

#include "ble_json.h"

/* ------------------------------------------------- a tiny JSON validator */

typedef struct {
    const char *p, *end;
    int depth;
} jv_t;

static void ws(jv_t *v)
{
    while (v->p < v->end && (*v->p == ' ' || *v->p == '\t' || *v->p == '\r' || *v->p == '\n')) v->p++;
}

static bool lit(jv_t *v, const char *w)
{
    size_t n = strlen(w);
    if ((size_t)(v->end - v->p) < n || memcmp(v->p, w, n)) return false;
    v->p += n;
    return true;
}

static bool hexd(char c)
{
    return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
}

static bool str(jv_t *v)
{
    if (v->p >= v->end || *v->p != '"') return false;
    v->p++;
    while (v->p < v->end) {
        unsigned char c = (unsigned char)*v->p++;
        if (c == '"') return true;
        if (c < 0x20) return false;
        if (c == '\\') {
            if (v->p >= v->end) return false;
            char e = *v->p++;
            if (e == 'u') {
                for (int i = 0; i < 4; i++)
                    if (v->p >= v->end || !hexd(*v->p++)) return false;
            } else if (!strchr("\"\\/bfnrt", e)) {
                return false;
            }
        }
    }
    return false;
}

static bool num(jv_t *v)
{
    const char *s = v->p;
    if (v->p < v->end && *v->p == '-') v->p++;
    if (v->p >= v->end) return false;
    if (*v->p == '0') v->p++;
    else if (*v->p >= '1' && *v->p <= '9') while (v->p < v->end && *v->p >= '0' && *v->p <= '9') v->p++;
    else return false;
    if (v->p < v->end && *v->p == '.') {
        v->p++;
        if (v->p >= v->end || *v->p < '0' || *v->p > '9') return false;
        while (v->p < v->end && *v->p >= '0' && *v->p <= '9') v->p++;
    }
    if (v->p < v->end && (*v->p == 'e' || *v->p == 'E')) {
        v->p++;
        if (v->p < v->end && (*v->p == '+' || *v->p == '-')) v->p++;
        if (v->p >= v->end || *v->p < '0' || *v->p > '9') return false;
        while (v->p < v->end && *v->p >= '0' && *v->p <= '9') v->p++;
    }
    return v->p > s;
}

static bool value(jv_t *v);

static bool object(jv_t *v)
{
    v->p++;   /* { */
    ws(v);
    if (v->p < v->end && *v->p == '}') return v->p++, true;
    for (;;) {
        ws(v);
        if (!str(v)) return false;
        ws(v);
        if (v->p >= v->end || *v->p++ != ':') return false;
        if (!value(v)) return false;
        ws(v);
        if (v->p >= v->end) return false;
        char c = *v->p++;
        if (c == '}') return true;
        if (c != ',') return false;
    }
}

static bool array(jv_t *v)
{
    v->p++;   /* [ */
    ws(v);
    if (v->p < v->end && *v->p == ']') return v->p++, true;
    for (;;) {
        if (!value(v)) return false;
        ws(v);
        if (v->p >= v->end) return false;
        char c = *v->p++;
        if (c == ']') return true;
        if (c != ',') return false;
    }
}

static bool value(jv_t *v)
{
    ws(v);
    if (v->p >= v->end || ++v->depth > 16) return false;
    bool ok;
    switch (*v->p) {
    case '{': ok = object(v); break;
    case '[': ok = array(v); break;
    case '"': ok = str(v); break;
    case 't': ok = lit(v, "true"); break;
    case 'f': ok = lit(v, "false"); break;
    case 'n': ok = lit(v, "null"); break;
    default:  ok = num(v); break;
    }
    v->depth--;
    return ok;
}

/* One line: a JSON object, then exactly one '\n' at the very end, nothing else, under 512 bytes,
   plain ASCII. */
static bool valid_line(const char *line, size_t len)
{
    if (len < 3 || len > BLEJ_LINE_MAX || strlen(line) != len || line[len - 1] != '\n') return false;
    if (memchr(line, '\n', len - 1)) return false;
    for (size_t i = 0; i < len; i++)
        if ((unsigned char)line[i] >= 0x7f) return false;
    if (line[0] != '{') return false;
    jv_t v = { .p = line, .end = line + len - 1, .depth = 0 };
    if (!value(&v)) return false;
    return v.p == v.end;
}

