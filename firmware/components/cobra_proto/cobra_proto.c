/* COBRA 18R2 protocol core. See cobra_proto.h. */
#include "cobra_proto.h"

#include <stdio.h>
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
#ifndef COBRA_MAINT_ENABLED
#define COBRA_MAINT_ENABLED 0      /* fail closed: the firmware build turns it on from Kconfig */
#endif

/*
 * Compile-time policy table: the complete list of messages this firmware can
 * ever send. The read class are read-only queries or acknowledgements; the
 * session sends them by itself (0x31, 0x60, 0x61, 0x63, 0x66, 0x6C, the
 * script reads 0x48/0x49/0x50 and the fired-cue reads 0x6B/0x6D). The other
 * three classes are sent only by the bench control path, each with its own
 * COBRA_TX_AUTH_* flag and Kconfig option, and pass a value check:
 *   settings    - remote/module configuration and script attributes;
 *   firing      - TEST/ARM mode, fire cues, fire disable and every script
 *                 control message (play, pause, resume, stop, step, jump,
 *                 alternate events);
 *   maintenance - reboot the remote, clear all scripts.
 * The owner enabled everything COBRA's app can send except arming, which the
 * remote ignores over USB (verified on 6.1.9: a person arms at the remote).
 * Still refused: script upload 0x26, audio-box file 0x2B, ping timeout 0x2C
 * (fw 7.2), 0x46 (an inbound frame, see cobra_decode_progress()), 0x62, 0x6A, 0x6E, 0x6F, 0x65, the DMX / alternate-event
 * reads 0x51 / 0x79 and everything else. Adding a row is a deliberate,
 * reviewed decision (see README "Approach to scope").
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
    { COBRA_TX_SCRIPT_NEXT, 1, COBRA_CLASS_READ, "request next script" },     /* -> 0x44 */
    { COBRA_TX_EVENT_NEXT,  3, COBRA_CLASS_READ, "request next event" },      /* -> 0x65 */
    { COBRA_TX_GROUP_NAME,  2, COBRA_CLASS_READ, "request group name" },      /* -> 0x50 */
    { COBRA_TX_FIRED,       1, COBRA_CLASS_READ, "request fired cues" },      /* -> 0x42; also 2 bytes, len_ok() */
    { COBRA_TX_FIRED_NEXT,  1, COBRA_CLASS_READ, "request queued fired cues" },/* -> 0x42 */
    { COBRA_TX_SET_FLASH_CUES,     3, COBRA_CLASS_SETTINGS, "SET module flash cues" },
    { COBRA_TX_SET_REMOTE_CHANNEL, 2, COBRA_CLASS_SETTINGS, "SET remote channel" },
    { COBRA_TX_SET_MODULE_CHANNEL, 5, COBRA_CLASS_SETTINGS, "SET module channel" },
    { COBRA_TX_SET_MODULE_MODE,    3, COBRA_CLASS_SETTINGS, "SET module mode" },
    { COBRA_TX_SET_DISABLE_GROUP,  3, COBRA_CLASS_SETTINGS, "SET disable group" },
    { COBRA_TX_SET_DEADMAN,        2, COBRA_CLASS_SETTINGS, "SET script deadman" },
    { COBRA_TX_SET_TIMECODE,       2, COBRA_CLASS_SETTINGS, "SET script timecode" },
    { COBRA_TX_SET_MODULE_DISABLE, 3, COBRA_CLASS_SETTINGS, "SET module disable" },
    { COBRA_TX_SET_TEST_MODE, 0, COBRA_CLASS_FIRING, "FIRING set TEST mode" },
    { COBRA_TX_SET_FIRE_MODE, 0, COBRA_CLASS_FIRING, "FIRING set ARM/FIRE mode" },
    { COBRA_TX_FIRE_DISABLE,  1, COBRA_CLASS_FIRING, "FIRING fire disable" },
    { COBRA_TX_FIRE_CUES,     5, COBRA_CLASS_FIRING, "FIRING fire cues" },
    { COBRA_TX_STOP,          0, COBRA_CLASS_FIRING, "FIRING stop" },
    { COBRA_TX_STEP,          0, COBRA_CLASS_FIRING, "FIRING step" },
    { COBRA_TX_PLAY_LEGACY,   2, COBRA_CLASS_FIRING, "FIRING play script (legacy)" },
    { COBRA_TX_PAUSE,         0, COBRA_CLASS_FIRING, "FIRING pause" },
    { COBRA_TX_RESUME,        0, COBRA_CLASS_FIRING, "FIRING resume" },
    { COBRA_TX_JUMP_TIME,     4, COBRA_CLASS_FIRING, "FIRING jump to time" },
    { COBRA_TX_JUMP_EVENT,    4, COBRA_CLASS_FIRING, "FIRING jump to event" },
    { COBRA_TX_ALT1,          0, COBRA_CLASS_FIRING, "FIRING alternate event 1" },
    { COBRA_TX_ALT2,          0, COBRA_CLASS_FIRING, "FIRING alternate event 2" },
    { COBRA_TX_PLAY,          5, COBRA_CLASS_FIRING, "FIRING play script from row" },
    { COBRA_TX_REBOOT,        0, COBRA_CLASS_MAINT, "MAINT reboot remote" },
    { COBRA_TX_CLEAR_SCRIPTS, 0, COBRA_CLASS_MAINT, "MAINT clear all scripts" },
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

bool cobra_maint_enabled(void)
{
    return COBRA_MAINT_ENABLED != 0;
}

bool cobra_tx_min_fw(uint8_t op, uint8_t *major, uint8_t *minor, uint8_t *rev)
{
    switch (op) {
    case COBRA_TX_SET_MODULE_CHANNEL:
    case COBRA_TX_SET_FLASH_CUES:
        *major = 7, *minor = 2, *rev = 0;
        return true;
    }
    return false;
}

bool cobra_fw_at_least(const cobra_devinfo_t *d, uint8_t major, uint8_t minor, uint8_t rev)
{
    if (!d) return false;
    if (d->fw_major != major) return d->fw_major > major;
    if (d->fw_minor != minor) return d->fw_minor > minor;
    return d->fw_rev >= rev;
}

bool cobra_tx_fw_check(uint8_t op, const cobra_devinfo_t *d, char *why, size_t cap)
{
    uint8_t ma, mi, re;
    if (!cobra_tx_min_fw(op, &ma, &mi, &re)) return true;
    if (cobra_fw_at_least(d, ma, mi, re)) return true;
    if (why && cap) {
        if (d)
            snprintf(why, cap, "needs remote firmware %u.%u or later (remote reports %u.%u.%u)", ma, mi, d->fw_major,
                     d->fw_minor, d->fw_rev);
        else
            snprintf(why, cap, "needs remote firmware %u.%u or later (remote firmware not known yet)", ma, mi);
    }
    return false;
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
    case COBRA_TX_SET_DISABLE_GROUP:   /* group, script, flag */
        return p[1] <= COBRA_SCRIPT_ID_MAX && p[2] <= 1;
    case COBRA_TX_SET_DEADMAN:         /* script, source: 0 none, 1-18 button, 23 auto fire, 29 external */
        return p[0] <= COBRA_SCRIPT_ID_MAX && (p[1] <= 18 || p[1] == 23 || p[1] == 29);
    case COBRA_TX_SET_TIMECODE:        /* script, 0 off, 1-2 timecode 1/2 */
        return p[0] <= COBRA_SCRIPT_ID_MAX && p[1] <= 2;
    case COBRA_TX_SET_MODULE_DISABLE:  /* module address BE16, flag */
        return be16(p) <= COBRA_SET_ADDR_MAX && p[2] <= 1;
    }
    return false;
}

/* Read-class payloads with a range (the rest take any value). */
static bool read_values_ok(uint8_t op, const uint8_t *p, size_t len)
{
    if (op == COBRA_TX_ACK) {
        for (size_t k = 0; k < len; k++)
            if (p[k] > 1) return false;
        return true;
    }
    if (op == COBRA_TX_FIRED) return (len == 1 ? p[0] : be16(p)) <= COBRA_SET_CHANNEL_MAX;
    return true;
}

/* The table's length, or for 0x6B also the BE16 form (cobra_fired_request(): remote firmware 7.0+). */
static bool len_ok(size_t i, size_t len)
{
    return len == POLICY[i].payload_len || (POLICY[i].op == COBRA_TX_FIRED && len == 2);
}

size_t cobra_fired_request(uint16_t channel, const cobra_devinfo_t *d, uint8_t out[2])
{
    if (d && cobra_fw_at_least(d, COBRA_FIRED_WIDE_FW_MAJOR, 0, 0)) {
        out[0] = (uint8_t)(channel >> 8);
        out[1] = (uint8_t)channel;
        return 2;
    }
    out[0] = channel > 0xFF ? 0xFF : (uint8_t)channel;   /* over 199 either way: the policy check refuses it */
    out[1] = 0;
    return 1;
}

/* Firing payloads. len has been checked already. */
static bool firing_values_ok(uint8_t op, const uint8_t *p)
{
    switch (op) {
    case COBRA_TX_SET_TEST_MODE:
    case COBRA_TX_SET_FIRE_MODE:
    case COBRA_TX_STOP:
    case COBRA_TX_STEP:
    case COBRA_TX_PAUSE:
    case COBRA_TX_RESUME:
    case COBRA_TX_ALT1:
    case COBRA_TX_ALT2:
    case COBRA_TX_JUMP_TIME:   /* any 32-bit time */
        return true;
    case COBRA_TX_PLAY_LEGACY:  /* script, paused */
        return p[0] <= COBRA_SCRIPT_ID_MAX && p[1] <= 1;
    case COBRA_TX_PLAY:         /* script, paused, row BE16, event type 0 */
        return p[0] <= COBRA_SCRIPT_ID_MAX && p[1] <= 1 && p[4] == 0;
    case COBRA_TX_JUMP_EVENT:   /* row BE16, event type 0, script */
        return p[2] == 0 && p[3] <= COBRA_SCRIPT_ID_MAX;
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
    if (POLICY[i].cls == COBRA_CLASS_MAINT) {
        if (!COBRA_MAINT_ENABLED) return COBRA_TX_REFUSED_DISABLED;
        if (!(flags & COBRA_TX_AUTH_MAINT)) return COBRA_TX_REFUSED_UNAUTHORISED;
    }
    if (!len_ok(i, len)) return COBRA_TX_REFUSED_LENGTH;
    if (len && !payload) return COBRA_TX_REFUSED_LENGTH;
    if (POLICY[i].cls == COBRA_CLASS_READ && !read_values_ok(op, payload, len)) return COBRA_TX_REFUSED_VALUE;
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
    case 0x46: return "script progress";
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

/* -------------------------------------------- 0x41 script state, 0x42, scripts */

bool cobra_status_script(const cobra_status_t *st, cobra_script_state_t *o)
{
    memset(o, 0, sizeof(*o));
    o->started = st->mode & 0x10;
    o->running = st->mode & 0x20;
    o->awaiting_timecode = st->mode & 0x40;
    o->awaiting_deadman = st->mode & 0x80;
    if (st->raw8_n >= 2) {                     /* raw[8], raw[9] */
        o->have_alt = true;
        o->alt1 = st->raw8[0];
        o->alt2 = st->raw8[1];
    }
    if (st->raw8_n >= 4) {                     /* raw[10-11], little-endian as the app reads it */
        o->have_event_index = true;
        o->event_index = (uint16_t)(st->raw8[3] << 8 | st->raw8[2]);
    }
    return o->started || o->running;
}

static uint32_t six_bits(const uint8_t *p)
{
    return (uint32_t)(p[0] & 0x3F) | (uint32_t)(p[1] & 0x3F) << 6 | (uint32_t)(p[2] & 0x3F) << 12;
}

bool cobra_decode_fired(const cobra_msg_t *m, cobra_fired_t *o)
{
    memset(o, 0, sizeof(*o));
    if (!m || m->type != COBRA_RX_FIRED) return false;
    const uint8_t *d = m->data;
    /* frame >= 13: 2-byte channel. The 14-byte form is what fw 6.1.9 sends (verified 2026-12-05 after real
       fires: `42 0e 01 01 00 02 00 18 04 00 00 04 00 74` = channel 2, fired 10, 11, 15, last 15); raw[12] unknown. */
    if (m->len >= 8) {
        o->width = 2;
        o->channel = be16(d);
        o->end = d[0] == 0xFF || o->channel == 0x00FF;
        o->fired = six_bits(d + 2);
        o->last = six_bits(d + 5);
        return true;
    }
    if (m->len == 7) {            /* frame == 12: 1-byte channel */
        o->width = 1;
        o->channel = d[0];
        o->end = d[0] == 0xFF;
        o->fired = six_bits(d + 1);
        o->last = six_bits(d + 4);
        return true;
    }
    return false;
}

bool cobra_decode_progress(const uint8_t *f, size_t n, cobra_progress_t *o)
{
    if (!is(f, n, COBRA_RX_PROGRESS, 12)) return false;   /* through raw[10] + checksum */
    o->elapsed_cs = (uint32_t)f[4] << 24 | (uint32_t)f[5] << 16 | (uint32_t)f[6] << 8 | f[7];
    o->next_event = be16(f + 9);   /* raw[8] unknown: left out */
    return true;
}

void cobra_fired_clear(cobra_fired_table_t *t)
{
    memset(t, 0, sizeof(*t));
}

bool cobra_fired_merge(cobra_fired_table_t *t, const cobra_fired_t *f, uint32_t now_ms)
{
    if (f->end) return false;
    size_t i = 0;
    while (i < t->n && t->e[i].channel < f->channel) i++;
    if (i == t->n || t->e[i].channel != f->channel) {
        if (t->n == COBRA_FIRED_MAX) {
            t->refused++;
            return false;
        }
        memmove(&t->e[i + 1], &t->e[i], sizeof(t->e[0]) * (t->n - i));
        t->n++;
        t->e[i].channel = f->channel;
    }
    t->e[i].fired = f->fired;
    t->e[i].last = f->last;
    t->e[i].heard_ms = now_ms;
    return true;
}

/* ---------------------------------------------------- fired this session */

#define SHOT_CUE_MASK ((1u << COBRA_SHOT_CUES) - 1u)

void cobra_shots_clear(cobra_shots_t *t)
{
    memset(t, 0, sizeof(*t));
}

/* The channel's entry, created (sorted) if `create`; NULL if absent or no room. */
static cobra_shot_ch_t *shot_ch(cobra_shots_t *t, uint16_t channel, bool create)
{
    size_t i = 0;
    while (i < t->n && t->ch[i].channel < channel) i++;
    if (i < t->n && t->ch[i].channel == channel) return &t->ch[i];
    if (!create || t->n >= COBRA_SHOT_CHANNELS) return NULL;
    memmove(&t->ch[i + 1], &t->ch[i], sizeof(t->ch[0]) * (t->n - i));
    t->n++;
    memset(&t->ch[i], 0, sizeof(t->ch[i]));
    t->ch[i].channel = channel;
    return &t->ch[i];
}

static void shot_drop_empty(cobra_shots_t *t)
{
    size_t k = 0;
    for (size_t i = 0; i < t->n; i++)
        if (t->ch[i].mask) t->ch[k++] = t->ch[i];
    t->n = (uint8_t)k;
}

static unsigned popcount32(uint32_t v)
{
    unsigned n = 0;
    for (; v; v &= v - 1) n++;
    return n;
}

unsigned cobra_shots_mark(cobra_shots_t *t, uint16_t channel, uint32_t mask, cobra_shot_src_t src, uint32_t now_ms)
{
    mask &= SHOT_CUE_MASK;
    if (!mask) return 0;
    cobra_shot_ch_t *c = shot_ch(t, channel, true);
    if (!c) {
        t->refused += popcount32(mask);
        return 0;
    }
    uint32_t add = mask & ~c->mask;
    for (unsigned k = 0; k < COBRA_SHOT_CUES; k++) {
        if (!(add & (1u << k))) continue;
        c->t_ms[k] = now_ms;
        c->src[k] = (uint8_t)src;
    }
    c->mask |= add;
    return popcount32(add);
}

bool cobra_shots_read(cobra_shots_t *t, uint16_t channel, uint32_t mask, cobra_shot_src_t new_src, uint32_t now_ms)
{
    mask &= SHOT_CUE_MASK;
    cobra_shot_ch_t *c = shot_ch(t, channel, mask != 0);
    if (!c) {
        if (mask) t->refused += popcount32(mask);
        return false;
    }
    bool changed = false;
    c->read_ms = now_ms ? now_ms : 1;
    for (unsigned k = 0; k < COBRA_SHOT_CUES; k++) {
        uint32_t bit = 1u << k;
        if (mask & bit) {
            if (!(c->mask & bit)) {
                c->t_ms[k] = now_ms;
                c->src[k] = (uint8_t)new_src;
                c->mask |= bit;
                changed = true;
            }
            if (!(c->confirmed & bit)) changed = true;
            c->confirmed |= bit;
        } else if (c->mask & bit) {
            bool pending = !(c->confirmed & bit) && now_ms - c->t_ms[k] < COBRA_SHOT_PENDING_MS;
            if (pending) continue;
            c->mask &= ~bit;
            c->confirmed &= ~bit;
            c->src[k] = 0;
            c->t_ms[k] = 0;
            changed = true;
        }
    }
    if (!c->mask) shot_drop_empty(t);
    return changed;
}

unsigned cobra_shots_count(const cobra_shots_t *t)
{
    unsigned n = 0;
    for (size_t i = 0; i < t->n && i < COBRA_SHOT_CHANNELS; i++) n += popcount32(t->ch[i].mask);
    return n;
}

const char *cobra_shot_src_name(uint8_t src)
{
    switch (src) {
    case COBRA_SHOT_APP:    return "app";
    case COBRA_SHOT_REMOTE: return "remote";
    case COBRA_SHOT_SCRIPT: return "script";
    default:                return "?";
    }
}

/* NUL-terminated string from data[at] (bounded by len), printable ASCII kept, others '?'.
   Returns the index after the NUL, or len if none. */
static size_t msg_text(const cobra_msg_t *m, size_t at, char *out, size_t cap)
{
    size_t k = 0, i = at;
    for (; i < m->len && m->data[i]; i++) {
        uint8_t c = m->data[i];
        if (k + 1 < cap) out[k++] = c >= 0x20 && c < 0x7f ? (char)c : '?';
    }
    if (cap) out[k] = 0;
    return i < m->len ? i + 1 : m->len;
}

#define D(raw) (m->data[(raw) - 4])   /* raw index into a joined message */

bool cobra_decode_script(const cobra_msg_t *m, cobra_script_hdr_t *o)
{
    memset(o, 0, sizeof(*o));
    if (!m || m->type != COBRA_RX_SCRIPT || m->len < 1) return false;
    o->id = D(4);
    o->end = o->id == 0xFF;
    if (o->end) return true;
    if (m->len < 22 - 4) return false;   /* through the length field, raw[21] */
    o->button1 = (int8_t)D(5);
    o->button2 = (int8_t)D(6);
    o->trig_channel = (uint16_t)(D(7) << 8 | D(8));
    o->groups = D(12);
    o->timecode = D(15);
    o->events = (uint16_t)(D(16) << 8 | D(17));
    uint32_t len = (uint32_t)D(18) << 24 | (uint32_t)D(19) << 16 | (uint32_t)D(20) << 8 | D(21);
    o->step = len >= (1u << 24);
    o->length_cs = o->step ? len - (1u << 24) : len;
    /* fw < 720 (6.1): audio file name from raw[33], NUL-terminated, then the script name. */
    if (m->len > 33 - 4) {
        char audio[2];
        size_t next = msg_text(m, 33 - 4, audio, sizeof audio);
        msg_text(m, next, o->name, sizeof o->name);
    }
    return true;
}

bool cobra_decode_event(const cobra_msg_t *m, cobra_script_event_t *o)
{
    memset(o, 0, sizeof(*o));
    if (!m || m->type != COBRA_RX_EVENT || m->len < 7 - 4) return false;
    o->script = D(4);
    o->index = (uint16_t)(D(5) << 8 | D(6));
    if (o->index > COBRA_EVENT_END_ABOVE) return true;   /* end of the list: no more fields needed */
    if (m->len < 20 - 4) return false;                   /* through the row, raw[19] */
    uint32_t t = (uint32_t)D(7) << 24 | (uint32_t)D(8) << 16 | (uint32_t)D(9) << 8 | D(10);
    o->step = t >= (1u << 24) && o->index < 6000;
    o->time_cs = o->step ? t - (1u << 24) : t;
    o->channel = (uint16_t)(D(11) << 8 | D(12));
    o->cues = (uint32_t)D(13) << 24 | (uint32_t)D(14) << 16 | (uint32_t)D(15) << 8 | D(16);
    o->group = D(17);
    o->row = (uint16_t)(D(18) << 8 | D(19));
    msg_text(m, 20 - 4, o->desc, sizeof o->desc);
    return true;
}

bool cobra_decode_group_name(const cobra_msg_t *m, char *out, size_t cap)
{
    if (cap) out[0] = 0;
    if (!m || m->type != COBRA_RX_GROUP) return false;
    msg_text(m, 0, out, cap);
    return true;
}

#undef D

void cobra_scripts_clear(cobra_script_index_t *ix)
{
    memset(ix, 0, sizeof(*ix));
}

int cobra_scripts_find(const cobra_script_index_t *ix, uint8_t id)
{
    for (int i = 0; i < ix->n && i < COBRA_SCRIPTS_MAX; i++)
        if (ix->s[i].hdr.id == id) return i;
    return -1;
}

int cobra_scripts_add(cobra_script_index_t *ix, const cobra_script_hdr_t *h)
{
    if (h->end) return -1;
    int i = cobra_scripts_find(ix, h->id);
    if (i < 0) {
        if (ix->n >= COBRA_SCRIPTS_MAX) {
            ix->truncated = true;
            return -1;
        }
        i = ix->n++;
    }
    memset(&ix->s[i], 0, sizeof(ix->s[i]));
    ix->s[i].hdr = *h;
    return i;
}

bool cobra_scripts_add_event(cobra_script_index_t *ix, cobra_script_events_t *ev, int slot,
                             const cobra_script_event_t *e)
{
    if (slot < 0 || slot >= ix->n) return false;
    cobra_script_info_t *si = &ix->s[slot];
    if (si->stored >= COBRA_SCRIPT_EVENTS_MAX) {
        si->events_truncated = true;
        return false;
    }
    if (ev) {
        if (ev->e[slot] && ev->n[slot] < ev->cap[slot]) ev->e[slot][ev->n[slot]++] = *e;
        else si->events_lost = true;
    }
    si->stored++;
    return true;
}

uint16_t cobra_script_events_cap(uint16_t events)
{
    if (events < 1) return 1;
    return events > COBRA_SCRIPT_EVENTS_MAX ? COBRA_SCRIPT_EVENTS_MAX : events;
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
