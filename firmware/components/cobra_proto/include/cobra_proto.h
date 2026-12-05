/*
 * COBRA 18R2 serial protocol core. Plain C99, no ESP-IDF dependencies, so it
 * builds and is unit-tested on the host (see firmware/test/).
 *
 * Mirrors tools/probe.py. Byte positions are raw indices into the whole frame,
 * as in docs/protocol/remote-to-host.md.
 *
 *   remote -> host: [type][total len][frag no][frag count][data..][checksum]
 *   host -> remote: [opcode][payload..][checksum]          (no length byte)
 *   checksum      : low 8 bits of the sum of all preceding bytes
 *
 * Multi-fragment messages (frag count > 1) use a chained checksum, seen on a
 * real 18R2 for a two-fragment 0x44: fragment 1 is checked as above;
 * fragment k > 1 carries (checksum of fragment k-1 + sum of its own bytes
 * before the checksum) & 0xFF, i.e. a running sum over the message that
 * leaves the checksum bytes themselves out. Only two-fragment messages have
 * been seen: that fragment 3+ continues the same way is an ASSUMPTION.
 */
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define COBRA_MIN_FRAME 5    /* type, len, frag, count, checksum */
#define COBRA_MAX_FRAME 255  /* the length byte is 8 bits */
#define COBRA_MAX_TX    8    /* longest allowed outbound frame (0x80, 0x67: 1 + 5 + 1) */

/* Inbound message types handled here. */
#define COBRA_RX_NOTICE  0x30
#define COBRA_RX_STATUS  0x41
#define COBRA_RX_MODULE  0x45
#define COBRA_RX_DEVINFO 0x61

/* Outbound opcodes on the read-only allowlist. */
#define COBRA_TX_ACK      0x31
#define COBRA_TX_PINGBACK 0x60
#define COBRA_TX_DEVINFO  0x61
#define COBRA_TX_REFRESH  0x63
#define COBRA_TX_STATUS   0x66
#define COBRA_TX_MODULE   0x6C

/*
 * Settings messages (host-to-remote.md section 4, payloads for firmware
 * 6.1.9). Second class of policy entry: only built when the caller passes
 * COBRA_TX_AUTH_SETTINGS, and only when the firmware was built with
 * COBRA_SETTINGS_ENABLED=1 (Kconfig BRIDGE_CONTROL_SETTINGS). Every field is
 * range-checked (same ranges as tools/probe.py SETTINGS).
 */
#define COBRA_TX_SET_REMOTE_CHANNEL 0x23   /* channel BE16 0-199 */
#define COBRA_TX_SET_MODULE_MODE    0x27   /* module address BE16, mode 0-4 or 8-12 */
#define COBRA_TX_SET_MODULE_CHANNEL 0x80   /* module address BE16, channel BE16 0-199, bank 0-4 */
#define COBRA_TX_SET_FLASH_CUES     0x81   /* module address BE16, enabled 0/1 */

#define COBRA_SET_CHANNEL_MAX  199
#define COBRA_SET_BANK_MAX     4
#define COBRA_SET_ADDR_MAX     0xFFFD     /* 0xFFFE/0xFFFF are the walk markers */

/*
 * Firing messages (host-to-remote.md sections 6 and 7, firmware 6.x forms).
 * Third class of policy entry, for bench testing on a trusted network: only
 * built when the caller passes COBRA_TX_AUTH_FIRING, and only when the
 * firmware was built with COBRA_FIRING_ENABLED=1 (Kconfig
 * BRIDGE_CONTROL_FIRING). Values are checked; nothing here checks whether the
 * remote is armed (what the remote does with these is under test).
 */
#define COBRA_TX_SET_TEST_MODE  0x21   /* no payload: TEST */
#define COBRA_TX_SET_FIRE_MODE  0x22   /* no payload: ARM/FIRE */
#define COBRA_TX_FIRE_DISABLE   0x25   /* 1 byte: 1 = disable all firing, 0 = allow */
#define COBRA_TX_FIRE_CUES      0x67   /* channel BE16 0-199, cue mask c0 c1 c2 (24-bit LE, cues 1-18, >= 1 cue) */
#define COBRA_TX_STOP           0x71   /* no payload: stop the running script */

#define COBRA_FIRE_CUES     18
#define COBRA_FIRE_CUE_MASK 0x3FFFFu   /* cue n = bit n-1 */

#define COBRA_MODULE_START 0xFFFE
#define COBRA_MODULE_END   0xFFFF

uint8_t cobra_checksum(const uint8_t *data, size_t len);

/* ------------------------------------------------------------------ framing */

/*
 * Reassembles inbound frames from a byte stream. Lengths below 5 and frames
 * whose checksum fails cost one byte each (counted as junk) and the reader
 * tries again from the next byte, so it resynchronises after garbage.
 * Duplicates are not suppressed.
 *
 * A frame is accepted if its checksum is valid on its own, OR if the
 * previous accepted frame was fragment n of m (n < m) of the same type, this
 * header says fragment n+1 of the same m, and the checksum matches the
 * chained rule (see the top of this file). Nothing else relaxes resync.
 * During the callback, `chained` says which rule accepted the frame.
 */
typedef struct {
    uint8_t buf[2 * COBRA_MAX_FRAME];
    size_t len;
    uint32_t junk;   /* bytes discarded since init */
    bool chained;    /* valid inside the callback: accepted by the chained rule */
    /* Chain state: the previous accepted frame was fragment chain_n of chain_m. */
    bool chain_open;
    uint8_t chain_type, chain_n, chain_m, chain_ck;
} cobra_reader_t;

typedef void (*cobra_frame_cb)(const uint8_t *frame, size_t len, void *ctx);

void cobra_reader_init(cobra_reader_t *r);
/* Feed received bytes; cb is called once per complete, checksum-valid frame. */
void cobra_reader_feed(cobra_reader_t *r, const uint8_t *data, size_t n,
                       cobra_frame_cb cb, void *ctx);
/* The line went quiet: whatever cannot complete is junk, but rescan it for frames. */
void cobra_reader_flush(cobra_reader_t *r, cobra_frame_cb cb, void *ctx);
/* Forget the open fragment chain (e.g. after the assembler timed it out). */
void cobra_reader_break_chain(cobra_reader_t *r);

/* ------------------------------------------------------------- reassembly */

#define COBRA_MAX_MSG        1024  /* joined data bytes kept; longer messages are abandoned */
#define COBRA_ASM_TIMEOUT_MS 1000  /* abandon a partial message after this long without its next fragment */

/* A complete message: type plus the data bytes of all its fragments, joined. */
typedef struct {
    uint8_t type;
    uint8_t frags;      /* fragment count (1 for a single-frame message) */
    size_t len;         /* data bytes in data[] */
    uint8_t data[COBRA_MAX_MSG];   /* data[0] corresponds to raw[4] */
} cobra_msg_t;

typedef enum {
    COBRA_ABANDON_NONE = 0,
    COBRA_ABANDON_MISMATCH,   /* another type, fragment count or fragment number arrived */
    COBRA_ABANDON_TIMEOUT,    /* next fragment did not arrive in time */
    COBRA_ABANDON_OVERFLOW,   /* joined data would exceed COBRA_MAX_MSG */
} cobra_abandon_t;

typedef enum {
    COBRA_ASM_PARTIAL,    /* fragment stored; message not complete yet */
    COBRA_ASM_COMPLETE,   /* a->msg holds a complete message (single frame or last fragment) */
    COBRA_ASM_REJECTED,   /* fragment with no matching partial message (or overflow): dropped */
} cobra_asm_result_t;

/*
 * Joins fragments by header: fragment 1 of m starts a message, fragment k+1
 * of the same type and m extends it, fragment m completes it. Feed it every
 * frame the reader accepts. A partial message is abandoned (abandoned++,
 * last_abandon set) on a type/sequence mismatch, a timeout or an overflow;
 * compare `abandoned` before and after a call to log it.
 */
typedef struct {
    cobra_msg_t msg;
    bool open;            /* a partial message is waiting for fragment `next` */
    uint8_t next;
    uint32_t last_ms;     /* when the last fragment of the partial message arrived */
    uint32_t timeout_ms;
    uint32_t abandoned;   /* partial messages abandoned since init */
    cobra_abandon_t last_abandon;
} cobra_assembler_t;

void cobra_asm_init(cobra_assembler_t *a, uint32_t timeout_ms);
/* Push one accepted frame (as delivered by the reader). Calls cobra_asm_expire first. */
cobra_asm_result_t cobra_asm_push(cobra_assembler_t *a, const uint8_t *f, size_t n, uint32_t now_ms);
/* Abandon the partial message if it has waited timeout_ms; true if it did. */
bool cobra_asm_expire(cobra_assembler_t *a, uint32_t now_ms);
const char *cobra_abandon_str(cobra_abandon_t why);

/* ------------------------------------------------------- transmit policy */

typedef enum {
    COBRA_TX_OK = 0,
    COBRA_TX_REFUSED_OPCODE,   /* not in the policy table */
    COBRA_TX_REFUSED_LENGTH,   /* wrong payload length for this opcode */
    COBRA_TX_REFUSED_VALUE,    /* a field out of range (0x31 flag > 1, settings and firing fields) */
    COBRA_TX_NO_ROOM,          /* output buffer too small */
    COBRA_TX_REFUSED_UNAUTHORISED, /* settings / firing opcode without its own COBRA_TX_AUTH_* flag */
    COBRA_TX_REFUSED_DISABLED, /* settings / firing opcode, but that class is compiled out */
} cobra_tx_result_t;

typedef enum {
    COBRA_CLASS_NONE = 0,      /* not in the table: never sent */
    COBRA_CLASS_READ,          /* read-only queries and acknowledgements */
    COBRA_CLASS_SETTINGS,      /* the four settings messages above */
    COBRA_CLASS_FIRING,        /* the five firing messages above */
} cobra_tx_class_t;

/* Flags for cobra_build_tx_auth(). */
#define COBRA_TX_AUTH_NONE     0u
#define COBRA_TX_AUTH_SETTINGS 1u   /* the caller is the control path, for a settings message */
#define COBRA_TX_AUTH_FIRING   2u   /* the caller is the control path, for a firing message */

/*
 * The only way to produce an outbound frame. Checks the compile-time policy
 * table (opcode, exact payload length, field values) and builds
 * [op][payload][checksum] into out. On refusal nothing is written to out and
 * *out_len is 0. Each class needs its own flag: COBRA_TX_AUTH_SETTINGS does
 * not unlock a firing message and COBRA_TX_AUTH_FIRING does not unlock a
 * settings message. cobra_build_tx() passes neither, so it can only build
 * read-class messages.
 */
cobra_tx_result_t cobra_build_tx(uint8_t op, const uint8_t *payload, size_t len,
                                 uint8_t *out, size_t cap, size_t *out_len);
cobra_tx_result_t cobra_build_tx_auth(uint8_t op, const uint8_t *payload, size_t len, unsigned flags,
                                      uint8_t *out, size_t cap, size_t *out_len);
cobra_tx_class_t cobra_tx_class(uint8_t op);
bool cobra_settings_enabled(void);       /* built with COBRA_SETTINGS_ENABLED=1 */
bool cobra_firing_enabled(void);         /* built with COBRA_FIRING_ENABLED=1 */
const char *cobra_tx_result_str(cobra_tx_result_t r);
const char *cobra_tx_name(uint8_t op);   /* "?" if not in the policy table */
const char *cobra_rx_name(uint8_t type); /* "?" if unknown */

/* ---------------------------------------------------------------- decoders */
/* Each decoder checks type and minimum length and returns false otherwise. */

typedef struct {
    uint8_t device;  /* raw[4]: 1 = remote status changed (also seen as 1 with module 2) */
    uint8_t module;  /* raw[5]: non-zero = module data changed; reads 0, 1 or 2, not a 0/1 flag */
    uint8_t fired;   /* raw[6]: 1 = fired-cue data changed */
    uint8_t extra;   /* raw[7]: meaning unknown (0x20 so far) */
} cobra_notice_t;
bool cobra_decode_notice(const uint8_t *f, size_t n, cobra_notice_t *out);

typedef struct {
    uint16_t channel;  /* raw[4-5] */
    uint8_t battery;   /* raw[6], 0-9 level ("P0".."P9") */
    uint8_t mode;      /* raw[7], raw mode byte */
    bool test;         /* (mode & 3) == 1 */
    bool armed;        /* (mode & 3) == 2 */
    uint8_t raw8[8];   /* raw[8..15] as received (meaning mostly unknown), for diffing */
    uint8_t raw8_n;    /* how many of them the frame had */
} cobra_status_t;
bool cobra_decode_status(const uint8_t *f, size_t n, cobra_status_t *out);

typedef struct {
    uint8_t device_type;  /* raw[4]: 1 = 18R2 */
    uint8_t fw_major, fw_minor, fw_rev; /* raw[5..7] */
    char fw_sub;          /* raw[8], an ASCII character */
} cobra_devinfo_t;
bool cobra_decode_devinfo(const uint8_t *f, size_t n, cobra_devinfo_t *out);

typedef enum {
    COBRA_MOD_18M, COBRA_MOD_36M, COBRA_MOD_54M, COBRA_MOD_72M, COBRA_MOD_90M,
    COBRA_MOD_6M, COBRA_MOD_WSQP, COBRA_MOD_AUDIOBOX,
} cobra_module_type_t;

typedef struct {
    uint16_t id;           /* raw[4-5]; 0xFFFE start marker, 0xFFFF end marker */
    bool is_marker;
    cobra_module_type_t type;
    uint32_t continuity;   /* bit k = cue k+1 has continuity (18 cues) */
    bool key_arm;          /* raw[9] bit 7 set (clear = TEST) */
    uint8_t signal_dbm;    /* raw[9] bits 0-6, dBm without the minus; lower is better */
    uint16_t channel;      /* raw[10-11], minus 2048 if the armed bit is set */
    bool armed;            /* raw[10] bit 3 */
    uint8_t batt1, batt2;  /* raw[12] low / high nibble, 0-9 */
    bool ematch;           /* raw[13] bit 3: set = eMatch, clear = clip-on */
    uint16_t volts_x10;    /* from raw[13]: 90, 120, 148, 180 or 240 */
    uint8_t dmx;           /* raw[14] */
    bool has_parent;       /* frame long enough (>= 18 bytes) for raw[15-16] */
    uint16_t parent_id;
} cobra_module_t;
bool cobra_decode_module(const uint8_t *f, size_t n, cobra_module_t *out);
const char *cobra_module_type_name(cobra_module_type_t t);

/* ---------------------------------------------------------- acknowledgement */

/*
 * The 0x30 bytes 4-6 are not plain 0/1 flags (the module byte reads 0, 1 or
 * 2 and changes by itself). Acks have only ever been sent with 0/1 values,
 * so: a byte that is exactly 1 is acknowledged with 1, anything else with 0.
 * Returns false (send no ack) when no byte is exactly 1.
 */
bool cobra_ack_payload(const cobra_notice_t *n, uint8_t out[3]);

/* ------------------------------------------------------------- module table */

/*
 * Merge-by-id store of module records. Walks with 0x6C do not reliably return
 * every module (verified.md, "Continuity and module list behaviour"), so a
 * walk only updates the entries it returned; the rest keep their last record
 * and age. Markers (FFFE/FFFF) are never stored.
 */
#define COBRA_TABLE_MAX         40       /* records (banks counted separately) */
#define COBRA_MODULE_STALE_MS   30000u   /* not heard this long: shown as "not heard recently" */
#define COBRA_MODULE_DROP_MS    300000u  /* not heard this long: removed from the table */

typedef struct {
    cobra_module_t rec;   /* latest record for this id */
    uint32_t heard_ms;    /* when that record arrived */
} cobra_module_entry_t;

typedef struct {
    uint8_t n;                               /* entries in use, sorted by id */
    cobra_module_entry_t e[COBRA_TABLE_MAX];
    uint32_t refused;                        /* new ids not stored because the table was full */
} cobra_module_table_t;

void cobra_table_clear(cobra_module_table_t *t);
/* Insert or update by id. Markers are ignored (returns false); a new id with
   the table full is refused (returns false, refused++). */
bool cobra_table_merge(cobra_module_table_t *t, const cobra_module_t *m, uint32_t now_ms);
/* Drop entries not heard for COBRA_MODULE_DROP_MS or more; returns how many. */
unsigned cobra_table_age(cobra_module_table_t *t, uint32_t now_ms);
bool cobra_entry_stale(const cobra_module_entry_t *e, uint32_t now_ms);
unsigned cobra_table_stale_count(const cobra_module_table_t *t, uint32_t now_ms);

/* -------------------------------------------------------------- module walk */

/*
 * One walk: ask for 0xFFFF, then send back each returned id. The walk ends on
 * the FFFF end marker, on an id already returned in this walk, on no reply
 * (the caller decides the timeout and calls cobra_walk_no_reply), or after
 * COBRA_WALK_MAX_REPLIES replies. Every module record it returns is merged
 * into the table as it arrives, including the repeated one that ends it.
 */
#define COBRA_WALK_MAX_REPLIES (COBRA_TABLE_MAX + 2)   /* records plus the two markers */

typedef enum {
    COBRA_WALK_IDLE = 0,
    COBRA_WALK_RUNNING,    /* ask for `next_id` */
    COBRA_WALK_END_MARKER, /* FFFF end marker */
    COBRA_WALK_REPEAT,     /* an id came back twice */
    COBRA_WALK_NO_REPLY,   /* caller's timeout */
    COBRA_WALK_CAP,        /* COBRA_WALK_MAX_REPLIES reached */
} cobra_walk_state_t;

typedef struct {
    cobra_walk_state_t state;
    uint16_t next_id;                         /* id to send in the next 0x6C */
    uint8_t n_seen;                           /* replies in this walk (markers included) */
    uint16_t seen[COBRA_WALK_MAX_REPLIES];
    uint8_t n_records;                        /* module records (not markers) merged */
    bool saw_start;                           /* FFFE marker came back */
} cobra_walk_t;

/* Start a walk: the first request is for 0xFFFF (w->next_id). */
void cobra_walk_start(cobra_walk_t *w);
/* Feed one decoded 0x45 reply. Returns the new state; while RUNNING, send
   0x6C with w->next_id. Replies while not RUNNING are ignored. */
cobra_walk_state_t cobra_walk_reply(cobra_walk_t *w, cobra_module_table_t *t,
                                    const cobra_module_t *m, uint32_t now_ms);
void cobra_walk_no_reply(cobra_walk_t *w);
bool cobra_walk_running(const cobra_walk_t *w);
const char *cobra_walk_state_str(cobra_walk_state_t s);

#ifdef __cplusplus
}
#endif
