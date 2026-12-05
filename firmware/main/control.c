/* Bench control path: parser, address rule, payloads. See control.h. Plain C, host-tested. */
#include "control.h"

#include <stdio.h>
#include <string.h>

/* ------------------------------------------------------------------ parser */

#define MAX_FIELDS 6

typedef enum { V_STR, V_NUM, V_BOOL, V_CUES } vtype_t;

#define MAX_CUE_ITEMS 32   /* longest "cues" array read */

typedef struct {
    char key[16];
    vtype_t type;
    char str[16];             /* V_STR */
    uint32_t num;             /* V_NUM, capped at 0xFFFFFFFF -> treated as out of range */
    bool num_big;             /* more digits than fit: out of range */
    bool b;                   /* V_BOOL */
    uint32_t mask;            /* V_CUES: cue n = bit n-1 */
    unsigned items;           /* V_CUES: elements in the array */
    bool cue_bad;             /* V_CUES: an element outside 1-18 */
} field_t;

typedef struct {
    const char *p, *end;
} cur_t;

static void skip_ws(cur_t *c)
{
    while (c->p < c->end && (*c->p == ' ' || *c->p == '\t' || *c->p == '\r' || *c->p == '\n')) c->p++;
}

static bool take(cur_t *c, char ch)
{
    skip_ws(c);
    if (c->p < c->end && *c->p == ch) {
        c->p++;
        return true;
    }
    return false;
}

/* A string with printable ASCII and no escapes, into dst (cap incl. NUL). */
static bool read_str(cur_t *c, char *dst, size_t cap)
{
    skip_ws(c);
    if (c->p >= c->end || *c->p != '"') return false;
    c->p++;
    size_t k = 0;
    while (c->p < c->end && *c->p != '"') {
        unsigned char ch = (unsigned char)*c->p;
        if (ch < 0x20 || ch > 0x7e || ch == '\\') return false;
        if (k + 1 >= cap) return false;   /* longer than any valid key or value */
        dst[k++] = (char)ch;
        c->p++;
    }
    if (c->p >= c->end) return false;
    c->p++;
    dst[k] = 0;
    return true;
}

static bool lit(cur_t *c, const char *w)
{
    size_t n = strlen(w);
    if ((size_t)(c->end - c->p) < n || memcmp(c->p, w, n)) return false;
    c->p += n;
    return true;
}

/* A plain non-negative decimal integer (no leading zero, fraction or exponent). */
static bool read_uint(cur_t *c, uint32_t *num, bool *big)
{
    *num = 0;
    *big = false;
    const char *start = c->p;
    while (c->p < c->end && *c->p >= '0' && *c->p <= '9') {
        if (*num > 100000) *big = true;
        else *num = *num * 10 + (uint32_t)(*c->p - '0');
        c->p++;
    }
    if (c->p == start) return false;
    if (*start == '0' && c->p - start > 1) return false;   /* leading zero */
    /* A fraction or exponent is not an integer: syntax error, not a type error. */
    if (c->p < c->end && (*c->p == '.' || *c->p == 'e' || *c->p == 'E')) return false;
    return true;
}

/* "cues": [int, ...] of at most MAX_CUE_ITEMS integers. Range is judged later. */
static bool read_cues(cur_t *c, field_t *f)
{
    f->type = V_CUES;
    f->mask = 0;
    f->items = 0;
    f->cue_bad = false;
    if (!take(c, '[')) return false;
    if (take(c, ']')) return true;
    for (;;) {
        skip_ws(c);
        uint32_t v;
        bool big;
        if (!read_uint(c, &v, &big)) return false;
        if (++f->items > MAX_CUE_ITEMS) return false;
        if (big || v < 1 || v > COBRA_FIRE_CUES) f->cue_bad = true;
        else f->mask |= 1u << (v - 1);
        if (take(c, ',')) continue;
        return take(c, ']');
    }
}

static bool read_value(cur_t *c, field_t *f)
{
    skip_ws(c);
    if (c->p >= c->end) return false;
    char ch = *c->p;
    if (ch == '[') return !strcmp(f->key, "cues") && read_cues(c, f);   /* the only array */
    if (ch == '"') {
        f->type = V_STR;
        return read_str(c, f->str, sizeof(f->str));
    }
    if (ch == 't' || ch == 'f') {
        f->type = V_BOOL;
        f->b = ch == 't';
        return lit(c, f->b ? "true" : "false");
    }
    if (ch >= '0' && ch <= '9') {
        f->type = V_NUM;
        return read_uint(c, &f->num, &f->num_big);
    }
    return false;   /* null, arrays, objects, negative numbers */
}

static const field_t *find(const field_t *f, int n, const char *key)
{
    for (int i = 0; i < n; i++)
        if (!strcmp(f[i].key, key)) return &f[i];
    return NULL;
}

/* Field of the given type; *err set on missing / wrong type. */
static const field_t *need(const field_t *f, int n, const char *key, vtype_t t, ctl_parse_t *err)
{
    const field_t *x = find(f, n, key);
    if (!x) {
        if (*err == CTL_PARSE_OK) *err = CTL_PARSE_MISSING;
        return NULL;
    }
    if (x->type != t) {
        if (*err == CTL_PARSE_OK) *err = CTL_PARSE_TYPE;
        return NULL;
    }
    return x;
}

static bool num_le(const field_t *x, uint32_t max)
{
    return !x->num_big && x->num <= max;
}

ctl_parse_t ctl_parse(const char *body, size_t len, ctl_cmd_t *out)
{
    memset(out, 0, sizeof(*out));
    if (len > CTL_BODY_MAX) return CTL_PARSE_TOO_LONG;
    if (!body) return CTL_PARSE_SYNTAX;

    field_t f[MAX_FIELDS];
    int n = 0;
    cur_t c = { body, body + len };
    if (!take(&c, '{')) return CTL_PARSE_SYNTAX;
    if (!take(&c, '}')) {
        for (;;) {
            if (n == MAX_FIELDS) return CTL_PARSE_UNKNOWN_KEY;   /* more fields than any command has */
            field_t *x = &f[n];
            memset(x, 0, sizeof(*x));
            if (!read_str(&c, x->key, sizeof(x->key))) return CTL_PARSE_SYNTAX;
            if (!take(&c, ':')) return CTL_PARSE_SYNTAX;
            if (!read_value(&c, x)) return CTL_PARSE_SYNTAX;
            if (find(f, n, x->key)) return CTL_PARSE_DUPLICATE;
            n++;
            if (take(&c, ',')) continue;
            if (take(&c, '}')) break;
            return CTL_PARSE_SYNTAX;
        }
    }
    skip_ws(&c);
    if (c.p != c.end) return CTL_PARSE_SYNTAX;   /* extra data after the object (a NUL byte too) */

    const field_t *cmd = find(f, n, "cmd");
    if (!cmd) return CTL_PARSE_MISSING;
    if (cmd->type != V_STR) return CTL_PARSE_TYPE;

    static const struct {
        const char *name;
        ctl_kind_t kind;
        const char *keys[5];
    } CMDS[] = {
        { "flash", CTL_CMD_FLASH, { "cmd", "module", "on", NULL } },
        { "remote_channel", CTL_CMD_REMOTE_CHANNEL, { "cmd", "channel", NULL } },
        { "module_channel", CTL_CMD_MODULE_CHANNEL, { "cmd", "module", "channel", "bank", NULL } },
        { "module_mode", CTL_CMD_MODULE_MODE, { "cmd", "module", "ematch", "volts", NULL } },
        { "mode", CTL_CMD_MODE_TEST, { "cmd", "mode", NULL } },
        { "fire", CTL_CMD_FIRE, { "cmd", "channel", "cues", NULL } },
        { "stop", CTL_CMD_STOP, { "cmd", NULL } },
        { "fire_disable", CTL_CMD_FIRE_DISABLE, { "cmd", "on", NULL } },
        { "refresh", CTL_CMD_REFRESH, { "cmd", NULL } },
    };
    size_t k = 0;
    while (k < sizeof(CMDS) / sizeof(CMDS[0]) && strcmp(CMDS[k].name, cmd->str)) k++;
    if (k == sizeof(CMDS) / sizeof(CMDS[0])) return CTL_PARSE_UNKNOWN_CMD;

    for (int i = 0; i < n; i++) {   /* every key must belong to this command */
        bool known = false;
        for (const char *const *kk = CMDS[k].keys; *kk; kk++)
            if (!strcmp(*kk, f[i].key)) known = true;
        if (!known) return CTL_PARSE_UNKNOWN_KEY;
    }

    ctl_parse_t err = CTL_PARSE_OK;
    out->kind = CMDS[k].kind;
    const field_t *m = NULL, *x, *y, *z;
    if (ctl_cmd_has_module(out->kind)) m = need(f, n, "module", V_NUM, &err);
    switch (out->kind) {
    case CTL_CMD_FLASH:
        x = need(f, n, "on", V_BOOL, &err);
        if (err) break;
        out->on = x->b;
        break;
    case CTL_CMD_REMOTE_CHANNEL:
        x = need(f, n, "channel", V_NUM, &err);
        if (err) break;
        if (!num_le(x, COBRA_SET_CHANNEL_MAX)) err = CTL_PARSE_RANGE;
        else out->channel = (uint16_t)x->num;
        break;
    case CTL_CMD_MODULE_CHANNEL:
        x = need(f, n, "channel", V_NUM, &err);
        y = need(f, n, "bank", V_NUM, &err);
        if (err) break;
        if (!num_le(x, COBRA_SET_CHANNEL_MAX) || !num_le(y, COBRA_SET_BANK_MAX)) err = CTL_PARSE_RANGE;
        out->channel = (uint16_t)x->num;
        out->bank = (uint8_t)y->num;
        break;
    case CTL_CMD_MODULE_MODE: {
        x = need(f, n, "ematch", V_BOOL, &err);
        z = need(f, n, "volts", V_STR, &err);
        if (err) break;
        static const char *const VOLTS[] = { "9", "12", "14.8", "18", "24" };
        size_t v = 0;
        while (v < 5 && strcmp(VOLTS[v], z->str)) v++;
        if (v == 5) err = CTL_PARSE_RANGE;
        out->ematch = x->b;
        out->volts = (uint8_t)v;
        break;
    }
    case CTL_CMD_MODE_TEST:
    case CTL_CMD_MODE_ARM:
        z = need(f, n, "mode", V_STR, &err);
        if (err) break;
        if (!strcmp(z->str, "test")) out->kind = CTL_CMD_MODE_TEST;
        else if (!strcmp(z->str, "arm")) out->kind = CTL_CMD_MODE_ARM;
        else err = CTL_PARSE_RANGE;
        break;
    case CTL_CMD_FIRE:
        x = need(f, n, "channel", V_NUM, &err);
        y = need(f, n, "cues", V_CUES, &err);
        if (err) break;
        if (!num_le(x, COBRA_SET_CHANNEL_MAX) || y->cue_bad || !y->items) err = CTL_PARSE_RANGE;
        out->channel = (uint16_t)x->num;
        out->cues = y->mask;
        break;
    case CTL_CMD_FIRE_DISABLE:
        x = need(f, n, "on", V_BOOL, &err);
        if (err) break;
        out->on = x->b;
        break;
    case CTL_CMD_STOP:
    case CTL_CMD_REFRESH:
        break;
    }
    if (!err && m) {
        if (!num_le(m, COBRA_SET_ADDR_MAX)) err = CTL_PARSE_RANGE;
        else out->module = (uint16_t)m->num;
    }
    if (err) memset(out, 0, sizeof(*out));
    return err;
}

const char *ctl_parse_code(ctl_parse_t e)
{
    switch (e) {
    case CTL_PARSE_OK:          return "ok";
    case CTL_PARSE_TOO_LONG:    return "too_long";
    case CTL_PARSE_SYNTAX:      return "bad_json";
    case CTL_PARSE_DUPLICATE:   return "duplicate_key";
    case CTL_PARSE_UNKNOWN_KEY: return "unknown_key";
    case CTL_PARSE_UNKNOWN_CMD: return "unknown_cmd";
    case CTL_PARSE_MISSING:     return "missing_field";
    case CTL_PARSE_TYPE:        return "wrong_type";
    case CTL_PARSE_RANGE:       return "out_of_range";
    }
    return "?";
}

const char *ctl_parse_text(ctl_parse_t e)
{
    switch (e) {
    case CTL_PARSE_OK:          return "ok";
    case CTL_PARSE_TOO_LONG:    return "request body too long";
    case CTL_PARSE_SYNTAX:      return "not one flat JSON object of strings, integers and booleans";
    case CTL_PARSE_DUPLICATE:   return "a key appears twice";
    case CTL_PARSE_UNKNOWN_KEY: return "a key this command does not take";
    case CTL_PARSE_UNKNOWN_CMD: return "cmd must be flash, remote_channel, module_channel, module_mode, mode, fire, "
                                       "stop, fire_disable or refresh";
    case CTL_PARSE_MISSING:     return "a field this command needs is missing";
    case CTL_PARSE_TYPE:        return "a field has the wrong type";
    case CTL_PARSE_RANGE:       return "out of range: module 0-65533, channel 0-199, bank 0-4, volts 9/12/14.8/18/24, "
                                       "mode test/arm, cues 1-18 (at least one)";
    }
    return "?";
}

/* ---------------------------------------------------------------- commands */

const char *ctl_cmd_name(ctl_kind_t k)
{
    switch (k) {
    case CTL_CMD_FLASH:          return "flash";
    case CTL_CMD_REMOTE_CHANNEL: return "remote_channel";
    case CTL_CMD_MODULE_CHANNEL: return "module_channel";
    case CTL_CMD_MODULE_MODE:    return "module_mode";
    case CTL_CMD_MODE_TEST:
    case CTL_CMD_MODE_ARM:       return "mode";
    case CTL_CMD_FIRE:           return "fire";
    case CTL_CMD_STOP:           return "stop";
    case CTL_CMD_FIRE_DISABLE:   return "fire_disable";
    case CTL_CMD_REFRESH:        return "refresh";
    }
    return "?";
}

uint8_t ctl_cmd_opcode(ctl_kind_t k)
{
    switch (k) {
    case CTL_CMD_FLASH:          return COBRA_TX_SET_FLASH_CUES;
    case CTL_CMD_REMOTE_CHANNEL: return COBRA_TX_SET_REMOTE_CHANNEL;
    case CTL_CMD_MODULE_CHANNEL: return COBRA_TX_SET_MODULE_CHANNEL;
    case CTL_CMD_MODULE_MODE:    return COBRA_TX_SET_MODULE_MODE;
    case CTL_CMD_MODE_TEST:      return COBRA_TX_SET_TEST_MODE;
    case CTL_CMD_MODE_ARM:       return COBRA_TX_SET_FIRE_MODE;
    case CTL_CMD_FIRE:           return COBRA_TX_FIRE_CUES;
    case CTL_CMD_STOP:           return COBRA_TX_STOP;
    case CTL_CMD_FIRE_DISABLE:   return COBRA_TX_FIRE_DISABLE;
    case CTL_CMD_REFRESH:        return COBRA_TX_REFRESH;
    }
    return 0;
}

bool ctl_cmd_is_firing(ctl_kind_t k)
{
    return k == CTL_CMD_MODE_TEST || k == CTL_CMD_MODE_ARM || k == CTL_CMD_FIRE || k == CTL_CMD_STOP ||
           k == CTL_CMD_FIRE_DISABLE;
}

unsigned ctl_cmd_auth(ctl_kind_t k)
{
    if (ctl_cmd_is_firing(k)) return COBRA_TX_AUTH_FIRING;
    if (k == CTL_CMD_REFRESH) return COBRA_TX_AUTH_NONE;
    return COBRA_TX_AUTH_SETTINGS;
}

bool ctl_cmd_has_module(ctl_kind_t k)
{
    return k == CTL_CMD_FLASH || k == CTL_CMD_MODULE_CHANNEL || k == CTL_CMD_MODULE_MODE;
}

unsigned ctl_cmd_sends(const ctl_cmd_t *c)
{
    return c->kind == CTL_CMD_FLASH && !c->on ? CTL_FLASH_OFF_SENDS : 1;
}

static const char *const VOLT_TEXT[] = { "9", "12", "14.8", "18", "24" };

void ctl_cmd_describe(const ctl_cmd_t *c, char *out, size_t cap)
{
    switch (c->kind) {
    case CTL_CMD_FLASH:
        snprintf(out, cap, "flash module %u %s", c->module, c->on ? "on" : "off");
        break;
    case CTL_CMD_REMOTE_CHANNEL:
        snprintf(out, cap, "remote channel %u", c->channel);
        break;
    case CTL_CMD_MODULE_CHANNEL:
        snprintf(out, cap, "module %u bank %c channel %u", c->module, 'A' + (c->bank <= 4 ? c->bank : 0), c->channel);
        break;
    case CTL_CMD_MODULE_MODE:
        snprintf(out, cap, "module %u mode %s %s V", c->module, c->ematch ? "ematch" : "clip",
                 VOLT_TEXT[c->volts <= 4 ? c->volts : 0]);
        break;
    case CTL_CMD_MODE_TEST:
        snprintf(out, cap, "mode TEST");
        break;
    case CTL_CMD_MODE_ARM:
        snprintf(out, cap, "mode ARM");
        break;
    case CTL_CMD_FIRE: {
        int k = snprintf(out, cap, "fire channel %u cues ", c->channel);
        bool first = true;
        for (unsigned cue = 1; cue <= COBRA_FIRE_CUES && k >= 0 && (size_t)k < cap; cue++) {
            if (!(c->cues & (1u << (cue - 1)))) continue;
            k += snprintf(out + k, cap - (size_t)k, first ? "%u" : ",%u", cue);
            first = false;
        }
        break;
    }
    case CTL_CMD_STOP:
        snprintf(out, cap, "stop");
        break;
    case CTL_CMD_FIRE_DISABLE:
        snprintf(out, cap, "fire disable %s", c->on ? "on" : "off");
        break;
    case CTL_CMD_REFRESH:
        snprintf(out, cap, "module refresh");
        break;
    }
}

uint16_t ctl_module_address(uint16_t id, const cobra_module_t *rec, ctl_addr_rule_t *rule, uint8_t *bank_of_id)
{
    if (bank_of_id) *bank_of_id = 0xFF;
    if (!rec) {
        *rule = CTL_ADDR_NOT_IN_TABLE;
        return id;
    }
    /* Same rule as the page and the status lines for banks of a 36M-90M. */
    bool multi = rec->has_parent && rec->type >= COBRA_MOD_36M && rec->type <= COBRA_MOD_90M &&
                 id >= rec->parent_id && id - rec->parent_id < 5;
    if (multi && bank_of_id) *bank_of_id = (uint8_t)(id - rec->parent_id);
    if (multi && rec->parent_id != id) {
        *rule = CTL_ADDR_PARENT;
        return rec->parent_id;
    }
    *rule = CTL_ADDR_OWN;
    return id;
}

size_t ctl_payload(const ctl_cmd_t *c, uint16_t a, uint8_t *out, size_t cap)
{
    uint8_t p[5];
    size_t n = 0;
    switch (c->kind) {
    case CTL_CMD_FLASH:
        p[0] = (uint8_t)(a >> 8), p[1] = (uint8_t)a, p[2] = c->on ? 1 : 0;
        n = 3;
        break;
    case CTL_CMD_REMOTE_CHANNEL:
        p[0] = (uint8_t)(c->channel >> 8), p[1] = (uint8_t)c->channel;
        n = 2;
        break;
    case CTL_CMD_MODULE_CHANNEL:
        p[0] = (uint8_t)(a >> 8), p[1] = (uint8_t)a;
        p[2] = (uint8_t)(c->channel >> 8), p[3] = (uint8_t)c->channel, p[4] = c->bank;
        n = 5;
        break;
    case CTL_CMD_MODULE_MODE:
        p[0] = (uint8_t)(a >> 8), p[1] = (uint8_t)a, p[2] = (uint8_t)(c->volts + (c->ematch ? 8 : 0));
        n = 3;
        break;
    case CTL_CMD_FIRE:
        p[0] = (uint8_t)(c->channel >> 8), p[1] = (uint8_t)c->channel;
        p[2] = (uint8_t)c->cues, p[3] = (uint8_t)(c->cues >> 8), p[4] = (uint8_t)(c->cues >> 16);
        n = 5;
        break;
    case CTL_CMD_FIRE_DISABLE:
        p[0] = c->on ? 1 : 0;
        n = 1;
        break;
    case CTL_CMD_MODE_TEST:
    case CTL_CMD_MODE_ARM:
    case CTL_CMD_STOP:
    case CTL_CMD_REFRESH:
        break;
    }
    if (n > cap) return 0;
    memcpy(out, p, n);
    return n;
}
