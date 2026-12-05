/* COBRA 18R2 protocol core. See cobra_proto.h. */
#include "cobra_proto.h"

#include <string.h>

uint8_t cobra_checksum(const uint8_t *data, size_t len)
{
    uint32_t sum = 0;
    for (size_t i = 0; i < len; i++) sum += data[i];
    return (uint8_t)sum;
}

/* ------------------------------------------------------------------ framing */

void cobra_reader_init(cobra_reader_t *r)
{
    memset(r, 0, sizeof(*r));
}

static void drop_one(cobra_reader_t *r)
{
    memmove(r->buf, r->buf + 1, --r->len);
    r->junk++;
}

/* Pull every complete frame out of the buffer. */
static void extract(cobra_reader_t *r, cobra_frame_cb cb, void *ctx)
{
    while (r->len >= 2) {
        size_t n = r->buf[1];
        if (n < COBRA_MIN_FRAME) {
            drop_one(r);
            continue;
        }
        if (r->len < n) return;                       /* wait for the rest */
        const uint8_t *f = r->buf;
        uint8_t sum = cobra_checksum(f, n - 1);
        bool alone = sum == f[n - 1];
        /* Chained rule, only for the next fragment of the open chain. Assumed to
           hold for fragment 3+ as well; only 2-fragment messages have been seen. */
        bool chain = r->chain_open && f[0] == r->chain_type && f[3] == r->chain_m &&
                     f[2] == r->chain_n + 1 && (uint8_t)(r->chain_ck + sum) == f[n - 1];
        if (!alone && !chain) {
            drop_one(r);                              /* bad frame or garbage: resync by one byte */
            continue;
        }
        r->chained = chain;
        r->chain_open = f[3] > 1 && f[2] >= 1 && f[2] < f[3];
        if (r->chain_open) {
            r->chain_type = f[0];
            r->chain_n = f[2];
            r->chain_m = f[3];
            r->chain_ck = f[n - 1];
        }
        if (cb) cb(r->buf, n, ctx);
        r->chained = false;
        r->len -= n;
        memmove(r->buf, r->buf + n, r->len);
    }
}

void cobra_reader_feed(cobra_reader_t *r, const uint8_t *data, size_t n,
                       cobra_frame_cb cb, void *ctx)
{
    while (n) {
        size_t room = sizeof(r->buf) - r->len;
        size_t take = n < room ? n : room;
        memcpy(r->buf + r->len, data, take);
        r->len += take;
        data += take;
        n -= take;
        extract(r, cb, ctx);
        /* The buffer holds at most one incomplete frame (<= 255 bytes) after
           extract(), so there is always room for more; this cannot spin. */
    }
}

void cobra_reader_flush(cobra_reader_t *r, cobra_frame_cb cb, void *ctx)
{
    while (r->len) {
        drop_one(r);
        extract(r, cb, ctx);
    }
}

void cobra_reader_break_chain(cobra_reader_t *r)
{
    r->chain_open = false;
}

/* ------------------------------------------------------------- reassembly */

void cobra_asm_init(cobra_assembler_t *a, uint32_t timeout_ms)
{
    memset(a, 0, sizeof(*a));
    a->timeout_ms = timeout_ms;
}

static void abandon(cobra_assembler_t *a, cobra_abandon_t why)
{
    if (!a->open) return;
    a->open = false;
    a->abandoned++;
    a->last_abandon = why;
}

bool cobra_asm_expire(cobra_assembler_t *a, uint32_t now_ms)
{
    if (!a->open || now_ms - a->last_ms < a->timeout_ms) return false;
    abandon(a, COBRA_ABANDON_TIMEOUT);
    return true;
}

cobra_asm_result_t cobra_asm_push(cobra_assembler_t *a, const uint8_t *f, size_t n, uint32_t now_ms)
{
    cobra_asm_expire(a, now_ms);
    if (!f || n < COBRA_MIN_FRAME) return COBRA_ASM_REJECTED;
    uint8_t fn = f[2], fm = f[3];
    size_t dl = n - COBRA_MIN_FRAME;

    if (fm <= 1 || fn == 1) {                     /* a new message starts here */
        abandon(a, COBRA_ABANDON_MISMATCH);
        a->msg.type = f[0];
        a->msg.frags = fm <= 1 ? 1 : fm;
        a->msg.len = 0;
    } else if (!(a->open && f[0] == a->msg.type && fm == a->msg.frags && fn == a->next)) {
        abandon(a, COBRA_ABANDON_MISMATCH);
        return COBRA_ASM_REJECTED;
    }
    if (a->msg.len + dl > COBRA_MAX_MSG) {
        a->open = true;                           /* so abandon() counts it */
        abandon(a, COBRA_ABANDON_OVERFLOW);
        return COBRA_ASM_REJECTED;
    }
    memcpy(a->msg.data + a->msg.len, f + 4, dl);
    a->msg.len += dl;
    if (fm <= 1 || fn == fm) {
        a->open = false;
        return COBRA_ASM_COMPLETE;
    }
    a->open = true;
    a->next = (uint8_t)(fn + 1);
    a->last_ms = now_ms;
    return COBRA_ASM_PARTIAL;
}

const char *cobra_abandon_str(cobra_abandon_t why)
{
    switch (why) {
    case COBRA_ABANDON_NONE:     return "none";
    case COBRA_ABANDON_MISMATCH: return "type or fragment sequence mismatch";
    case COBRA_ABANDON_TIMEOUT:  return "next fragment did not arrive in time";
    case COBRA_ABANDON_OVERFLOW: return "message too long";
    }
    return "?";
}

/* ------------------------------------------------------- transmit policy */

#ifndef COBRA_SETTINGS_ENABLED
#define COBRA_SETTINGS_ENABLED 0   /* fail closed: the firmware build turns it on from Kconfig */
#endif
#ifndef COBRA_FIRING_ENABLED
#define COBRA_FIRING_ENABLED 0     /* fail closed: the firmware build turns it on from Kconfig */
#endif

/*
 * Compile-time policy table: the complete list of messages this firmware can
 * ever send. The read class are read-only queries or acknowledgements,
 * confirmed on hardware (docs/protocol/verified.md). The settings class are
 * the four configuration messages the owner chose to bench-test; they need
 * COBRA_TX_AUTH_SETTINGS and pass a per-field range check. The firing class
 * (TEST/ARM mode, fire cues, stop, fire disable) was enabled by the owner for
 * bench testing on a trusted network; it needs COBRA_TX_AUTH_FIRING and
 * passes a value check. Nothing that clears, uploads, plays scripts or
 * reboots is here. Adding a row is a deliberate, reviewed decision (see
 * README "Approach to scope").
 */
static const struct {
    uint8_t op;
    uint8_t payload_len;
    cobra_tx_class_t cls;
    const char *name;
} POLICY[] = {
    { COBRA_TX_ACK,      3, COBRA_CLASS_READ, "ack status change" },     /* device, module, fired flags (0/1) */
    { COBRA_TX_PINGBACK, 0, COBRA_CLASS_READ, "status pingback" },       /* after each 0x41 */
    { COBRA_TX_DEVINFO,  0, COBRA_CLASS_READ, "request device info" },   /* -> 0x61 */
    { COBRA_TX_REFRESH,  0, COBRA_CLASS_READ, "request module refresh" },
    { COBRA_TX_STATUS,   0, COBRA_CLASS_READ, "request device status" }, /* -> 0x41 */
    { COBRA_TX_MODULE,   2, COBRA_CLASS_READ, "request module data" },   /* module id BE16 -> 0x45 */
    { COBRA_TX_SET_FLASH_CUES,     3, COBRA_CLASS_SETTINGS, "SET module flash cues" },
    { COBRA_TX_SET_REMOTE_CHANNEL, 2, COBRA_CLASS_SETTINGS, "SET remote channel" },
    { COBRA_TX_SET_MODULE_CHANNEL, 5, COBRA_CLASS_SETTINGS, "SET module channel" },
    { COBRA_TX_SET_MODULE_MODE,    3, COBRA_CLASS_SETTINGS, "SET module mode" },
    { COBRA_TX_SET_TEST_MODE, 0, COBRA_CLASS_FIRING, "FIRING set TEST mode" },
    { COBRA_TX_SET_FIRE_MODE, 0, COBRA_CLASS_FIRING, "FIRING set ARM/FIRE mode" },
    { COBRA_TX_FIRE_DISABLE,  1, COBRA_CLASS_FIRING, "FIRING fire disable" },
    { COBRA_TX_FIRE_CUES,     5, COBRA_CLASS_FIRING, "FIRING fire cues" },
    { COBRA_TX_STOP,          0, COBRA_CLASS_FIRING, "FIRING stop" },
};
#define POLICY_N (sizeof(POLICY) / sizeof(POLICY[0]))

static size_t policy_index(uint8_t op)
{
    size_t i = 0;
    while (i < POLICY_N && POLICY[i].op != op) i++;
    return i;
}

const char *cobra_tx_name(uint8_t op)
{
    size_t i = policy_index(op);
    return i < POLICY_N ? POLICY[i].name : "?";
}

cobra_tx_class_t cobra_tx_class(uint8_t op)
{
    size_t i = policy_index(op);
    return i < POLICY_N ? POLICY[i].cls : COBRA_CLASS_NONE;
}

bool cobra_settings_enabled(void)
{
    return COBRA_SETTINGS_ENABLED != 0;
}

bool cobra_firing_enabled(void)
{
    return COBRA_FIRING_ENABLED != 0;
}

static uint16_t be16(const uint8_t *p)
{
    return (uint16_t)(p[0] << 8 | p[1]);
}

/* Field ranges, as tools/probe.py SETTINGS. len has been checked already. */
static bool settings_values_ok(uint8_t op, const uint8_t *p)
{
    switch (op) {
    case COBRA_TX_SET_FLASH_CUES:
        return be16(p) <= COBRA_SET_ADDR_MAX && p[2] <= 1;
    case COBRA_TX_SET_REMOTE_CHANNEL:
        return be16(p) <= COBRA_SET_CHANNEL_MAX;
    case COBRA_TX_SET_MODULE_CHANNEL:
        return be16(p) <= COBRA_SET_ADDR_MAX && be16(p + 2) <= COBRA_SET_CHANNEL_MAX && p[4] <= COBRA_SET_BANK_MAX;
    case COBRA_TX_SET_MODULE_MODE:
        return be16(p) <= COBRA_SET_ADDR_MAX && (p[2] & ~8u) <= 4u;   /* voltage code 0-4, +8 for e-match */
    }
    return false;
}

/* Firing payloads. len has been checked already. */
static bool firing_values_ok(uint8_t op, const uint8_t *p)
{
    switch (op) {
    case COBRA_TX_SET_TEST_MODE:
    case COBRA_TX_SET_FIRE_MODE:
    case COBRA_TX_STOP:
        return true;
    case COBRA_TX_FIRE_DISABLE:
        return p[0] <= 1;
    case COBRA_TX_FIRE_CUES: {
        uint32_t mask = (uint32_t)p[2] | (uint32_t)p[3] << 8 | (uint32_t)p[4] << 16;
        return be16(p) <= COBRA_SET_CHANNEL_MAX && mask && !(mask & ~COBRA_FIRE_CUE_MASK);
    }
    }
    return false;
}

cobra_tx_result_t cobra_build_tx_auth(uint8_t op, const uint8_t *payload, size_t len, unsigned flags,
                                      uint8_t *out, size_t cap, size_t *out_len)
{
    *out_len = 0;
    size_t i = policy_index(op);
    if (i == POLICY_N) return COBRA_TX_REFUSED_OPCODE;
    if (POLICY[i].cls == COBRA_CLASS_SETTINGS) {
        if (!COBRA_SETTINGS_ENABLED) return COBRA_TX_REFUSED_DISABLED;
        if (!(flags & COBRA_TX_AUTH_SETTINGS)) return COBRA_TX_REFUSED_UNAUTHORISED;
    }
    if (POLICY[i].cls == COBRA_CLASS_FIRING) {
        if (!COBRA_FIRING_ENABLED) return COBRA_TX_REFUSED_DISABLED;
        if (!(flags & COBRA_TX_AUTH_FIRING)) return COBRA_TX_REFUSED_UNAUTHORISED;
    }
    if (len != POLICY[i].payload_len) return COBRA_TX_REFUSED_LENGTH;
    if (len && !payload) return COBRA_TX_REFUSED_LENGTH;
    if (op == COBRA_TX_ACK)
        for (size_t k = 0; k < len; k++)
            if (payload[k] > 1) return COBRA_TX_REFUSED_VALUE;
    if (POLICY[i].cls == COBRA_CLASS_SETTINGS && !settings_values_ok(op, payload)) return COBRA_TX_REFUSED_VALUE;
    if (POLICY[i].cls == COBRA_CLASS_FIRING && !firing_values_ok(op, payload)) return COBRA_TX_REFUSED_VALUE;
    if (cap < len + 2) return COBRA_TX_NO_ROOM;
    out[0] = op;
    if (len) memcpy(out + 1, payload, len);
    out[len + 1] = cobra_checksum(out, len + 1);
    *out_len = len + 2;
    return COBRA_TX_OK;
}

cobra_tx_result_t cobra_build_tx(uint8_t op, const uint8_t *payload, size_t len,
                                 uint8_t *out, size_t cap, size_t *out_len)
{
    return cobra_build_tx_auth(op, payload, len, COBRA_TX_AUTH_NONE, out, cap, out_len);
}

const char *cobra_tx_result_str(cobra_tx_result_t r)
{
    switch (r) {
    case COBRA_TX_OK:                   return "ok";
    case COBRA_TX_REFUSED_OPCODE:       return "opcode not in the policy table";
    case COBRA_TX_REFUSED_LENGTH:       return "wrong payload length for this opcode";
    case COBRA_TX_REFUSED_VALUE:        return "a field is out of range";
    case COBRA_TX_NO_ROOM:              return "output buffer too small";
    case COBRA_TX_REFUSED_UNAUTHORISED: return "control message without its class's authorisation";
    case COBRA_TX_REFUSED_DISABLED:     return "this message class is disabled in this build";
    }
    return "?";
}

const char *cobra_rx_name(uint8_t type)
{
    switch (type) {
    case 0x30: return "change notice";
    case 0x41: return "device status";
    case 0x42: return "fired cues";
    case 0x43: return "script cues";
    case 0x44: return "script data";
    case 0x45: return "module data";
    case 0x46: return "script ping";
    case 0x47: return "clear modules";
    case 0x61: return "device info";
    default:   return "?";
    }
}

/* ---------------------------------------------------------------- decoders */

static bool is(const uint8_t *f, size_t n, uint8_t type, size_t min)
{
    return f && n >= min && f[0] == type && f[1] == n;
}

bool cobra_decode_notice(const uint8_t *f, size_t n, cobra_notice_t *o)
{
    if (!is(f, n, COBRA_RX_NOTICE, 9)) return false;
    o->device = f[4];
    o->module = f[5];
    o->fired = f[6];
    o->extra = f[7];
    return true;
}

bool cobra_decode_status(const uint8_t *f, size_t n, cobra_status_t *o)
{
    if (!is(f, n, COBRA_RX_STATUS, 9)) return false;
    o->channel = (uint16_t)(f[4] << 8 | f[5]);
    o->battery = f[6];
    o->mode = f[7];
    o->test = (f[7] & 3) == 1;
    o->armed = (f[7] & 3) == 2;
    o->raw8_n = 0;
    memset(o->raw8, 0, sizeof(o->raw8));
    for (size_t i = 8; i <= 15 && i < n; i++) o->raw8[o->raw8_n++] = f[i];
    return true;
}

bool cobra_decode_devinfo(const uint8_t *f, size_t n, cobra_devinfo_t *o)
{
    if (!is(f, n, COBRA_RX_DEVINFO, 10)) return false;
    o->device_type = f[4];
    o->fw_major = f[5];
    o->fw_minor = f[6];
    o->fw_rev = f[7];
    o->fw_sub = (char)f[8];
    return true;
}

static cobra_module_type_t module_type(const uint8_t *f)
{
    if (f[6] & 0x80) {
        switch (f[7] & 0xC0) {
        case 0xC0: return COBRA_MOD_90M;
        case 0x80: return COBRA_MOD_72M;
        case 0x40: return COBRA_MOD_54M;
        default:   return COBRA_MOD_36M;
        }
    }
    if ((f[8] & 0xC0) == 0x80) return COBRA_MOD_WSQP;
    if ((f[8] & 0xC0) == 0xC0) return COBRA_MOD_6M;
    if (f[6] & 0x40) return COBRA_MOD_AUDIOBOX;
    return COBRA_MOD_18M;
}

static uint16_t volts_x10(uint8_t b)
{
    if (b & 0x04) return 240;
    if ((b & 0x03) == 0x03) return 180;
    if (b & 0x02) return 148;
    if (b & 0x01) return 120;
    return 90;
}

bool cobra_decode_module(const uint8_t *f, size_t n, cobra_module_t *o)
{
    if (!is(f, n, COBRA_RX_MODULE, 16)) return false;   /* raw[4..14] + checksum */
    memset(o, 0, sizeof(*o));
    o->id = (uint16_t)(f[4] << 8 | f[5]);
    o->is_marker = o->id == COBRA_MODULE_START || o->id == COBRA_MODULE_END;
    o->type = module_type(f);
    o->continuity = (uint32_t)(f[6] & 0x3F) | (uint32_t)(f[7] & 0x3F) << 6 |
                    (uint32_t)(f[8] & 0x3F) << 12;
    o->key_arm = f[9] & 0x80;
    o->signal_dbm = f[9] & 0x7F;
    o->armed = f[10] & 0x08;
    uint16_t ch = (uint16_t)(f[10] << 8 | f[11]);
    o->channel = ch >= 2048 ? ch - 2048 : ch;
    o->batt1 = f[12] & 0x0F;
    o->batt2 = f[12] >> 4;
    o->ematch = f[13] & 0x08;
    o->volts_x10 = volts_x10(f[13]);
    o->dmx = f[14];
    o->has_parent = n >= 18;                              /* raw[16] must not be the checksum */
    if (o->has_parent) o->parent_id = (uint16_t)(f[15] << 8 | f[16]);
    return true;
}

const char *cobra_module_type_name(cobra_module_type_t t)
{
    static const char *names[] = { "18M", "36M", "54M", "72M", "90M", "6M", "WSQP", "AudioBox" };
    return (unsigned)t < sizeof(names) / sizeof(names[0]) ? names[t] : "?";
}

/* ---------------------------------------------------------- acknowledgement */

bool cobra_ack_payload(const cobra_notice_t *n, uint8_t out[3])
{
    out[0] = n->device == 1;
    out[1] = n->module == 1;
    out[2] = n->fired == 1;
    return out[0] || out[1] || out[2];
}

/* ------------------------------------------------------------- module table */

void cobra_table_clear(cobra_module_table_t *t)
{
    memset(t, 0, sizeof(*t));
}

bool cobra_table_merge(cobra_module_table_t *t, const cobra_module_t *m, uint32_t now_ms)
{
    if (m->is_marker || m->id == COBRA_MODULE_START || m->id == COBRA_MODULE_END) return false;
    size_t i = 0;
    while (i < t->n && t->e[i].rec.id < m->id) i++;
    if (i == t->n || t->e[i].rec.id != m->id) {      /* new id: insert at i, keeping id order */
        if (t->n == COBRA_TABLE_MAX) {
            t->refused++;
            return false;
        }
        memmove(&t->e[i + 1], &t->e[i], sizeof(t->e[0]) * (t->n - i));
        t->n++;
    }
    t->e[i].rec = *m;
    t->e[i].heard_ms = now_ms;
    return true;
}

unsigned cobra_table_age(cobra_module_table_t *t, uint32_t now_ms)
{
    unsigned dropped = 0;
    size_t k = 0;
    for (size_t i = 0; i < t->n; i++) {
        if (now_ms - t->e[i].heard_ms >= COBRA_MODULE_DROP_MS) {
            dropped++;
            continue;
        }
        if (k != i) t->e[k] = t->e[i];
        k++;
    }
    t->n = (uint8_t)k;
    return dropped;
}

bool cobra_entry_stale(const cobra_module_entry_t *e, uint32_t now_ms)
{
    return now_ms - e->heard_ms >= COBRA_MODULE_STALE_MS;
}

unsigned cobra_table_stale_count(const cobra_module_table_t *t, uint32_t now_ms)
{
    unsigned c = 0;
    for (size_t i = 0; i < t->n; i++) c += cobra_entry_stale(&t->e[i], now_ms);
    return c;
}

/* -------------------------------------------------------------- module walk */

void cobra_walk_start(cobra_walk_t *w)
{
    memset(w, 0, sizeof(*w));
    w->state = COBRA_WALK_RUNNING;
    w->next_id = COBRA_MODULE_END;   /* 0xFFFF asks for the first record */
}

bool cobra_walk_running(const cobra_walk_t *w)
{
    return w->state == COBRA_WALK_RUNNING;
}

cobra_walk_state_t cobra_walk_reply(cobra_walk_t *w, cobra_module_table_t *t,
                                    const cobra_module_t *m, uint32_t now_ms)
{
    if (w->state != COBRA_WALK_RUNNING) return w->state;
    if (m->id == COBRA_MODULE_END) return w->state = COBRA_WALK_END_MARKER;

    bool repeat = false;
    for (size_t i = 0; i < w->n_seen; i++)
        if (w->seen[i] == m->id) repeat = true;

    if (m->id == COBRA_MODULE_START) w->saw_start = true;
    else if (cobra_table_merge(t, m, now_ms) && !repeat) w->n_records++;

    if (repeat) return w->state = COBRA_WALK_REPEAT;
    w->seen[w->n_seen++] = m->id;
    if (w->n_seen >= COBRA_WALK_MAX_REPLIES) return w->state = COBRA_WALK_CAP;
    w->next_id = m->id;              /* ask for the record after this one */
    return w->state;
}

void cobra_walk_no_reply(cobra_walk_t *w)
{
    if (w->state == COBRA_WALK_RUNNING) w->state = COBRA_WALK_NO_REPLY;
}

const char *cobra_walk_state_str(cobra_walk_state_t s)
{
    switch (s) {
    case COBRA_WALK_IDLE:       return "idle";
    case COBRA_WALK_RUNNING:    return "running";
    case COBRA_WALK_END_MARKER: return "end marker";
    case COBRA_WALK_REPEAT:     return "id repeated";
    case COBRA_WALK_NO_REPLY:   return "no reply";
    case COBRA_WALK_CAP:        return "record limit";
    }
    return "?";
}
