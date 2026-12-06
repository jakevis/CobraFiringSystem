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
/* Script and fired-cue reads (host-to-remote.md section 3; firmware 6.1 forms). */
#define COBRA_TX_SCRIPT_NEXT 0x48   /* script id (0xFF = first) -> 0x44 */
#define COBRA_TX_EVENT_NEXT  0x49   /* script id, event index BE16 (0xFFFF = first) -> 0x65 */
#define COBRA_TX_GROUP_NAME  0x50   /* script, group number -> 0x50 */
#define COBRA_TX_FIRED       0x6B   /* channel 0-199 -> 0x42: 1 byte below remote fw 7.0 (verified on 6.1.9),
                                       BE16 from 7.0 (an ASSUMPTION); build it with cobra_fired_request() */
#define COBRA_TX_FIRED_NEXT  0x6D   /* channel, 0xFF = first -> 0x42 */

/* Inbound replies to those. */
#define COBRA_RX_FIRED   0x42
#define COBRA_RX_SCRIPT  0x44
#define COBRA_RX_GROUP   0x50
#define COBRA_RX_EVENT   0x65
/* Sent by the remote by itself while a script plays (see cobra_decode_progress()). */
#define COBRA_RX_PROGRESS 0x46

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
/* Script attributes and module disable (host-to-remote.md section 5), also the settings class. */
#define COBRA_TX_SET_DISABLE_GROUP  0x28   /* group, script, flag 0/1 (1 = disable, inferred) */
#define COBRA_TX_SET_DEADMAN        0x29   /* script, source 0, 1-18, 23 or 29 */
#define COBRA_TX_SET_TIMECODE       0x2A   /* script, source 0-2 */
#define COBRA_TX_SET_MODULE_DISABLE 0x32   /* module address BE16, flag 0/1 (1 = disable, inferred) */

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
/* Script control (host-to-remote.md section 7, fw >= 610 forms where they differ). */
#define COBRA_TX_STEP           0x64   /* no payload: step to the next event (fires it) */
#define COBRA_TX_PLAY_LEGACY    0x68   /* script, paused 0/1 */
#define COBRA_TX_PAUSE          0x69   /* no payload */
#define COBRA_TX_RESUME         0x70   /* no payload */
#define COBRA_TX_JUMP_TIME      0x72   /* time BE32 (unit unverified: see README) */
#define COBRA_TX_JUMP_EVENT     0x73   /* row BE16, 0, script */
#define COBRA_TX_ALT1           0x74   /* no payload: alternate event 1 */
#define COBRA_TX_ALT2           0x75   /* no payload: alternate event 2 */
#define COBRA_TX_PLAY           0x78   /* script, paused 0/1, row BE16, event type 0 */

/*
 * Maintenance messages (host-to-remote.md section 8). Fourth class: only built
 * with COBRA_TX_AUTH_MAINT, and only when the firmware was built with
 * COBRA_MAINT_ENABLED=1 (Kconfig BRIDGE_CONTROL_MAINT).
 */
#define COBRA_TX_REBOOT         0x24   /* no payload: reboot the remote (`24 24`) */
#define COBRA_TX_CLEAR_SCRIPTS  0x77   /* no payload: erase every script on the remote (`77 77`) */

#define COBRA_SCRIPT_ID_MAX 0xFE       /* 0xFF is the walk's "first" / "end" marker */

#define COBRA_FIRE_CUES     18
#define COBRA_FIRE_CUE_MASK 0x3FFFFu   /* cue n = bit n-1 */

#define COBRA_MODULE_START 0xFFFE
#define COBRA_MODULE_END   0xFFFF

struct cobra_devinfo_s;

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
    COBRA_TX_REFUSED_DISABLED, /* settings / firing / maintenance opcode, but that class is compiled out */
} cobra_tx_result_t;

typedef enum {
    COBRA_CLASS_NONE = 0,      /* not in the table: never sent */
    COBRA_CLASS_READ,          /* read-only queries and acknowledgements */
    COBRA_CLASS_SETTINGS,      /* the four settings messages above */
    COBRA_CLASS_FIRING,        /* the firing and script-control messages above */
    COBRA_CLASS_MAINT,         /* reboot, clear scripts */
} cobra_tx_class_t;

/* Flags for cobra_build_tx_auth(). */
#define COBRA_TX_AUTH_NONE     0u
#define COBRA_TX_AUTH_SETTINGS 1u   /* the caller is the control path, for a settings message */
#define COBRA_TX_AUTH_FIRING   2u   /* the caller is the control path, for a firing message */
#define COBRA_TX_AUTH_MAINT    4u   /* the caller is the control path, for a maintenance message */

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
bool cobra_maint_enabled(void);          /* built with COBRA_MAINT_ENABLED=1 */

/*
 * Remote firmware gates. Some messages only do something on newer remote
 * firmware (0x80 and 0x81: 7.2.0 and later; COBRA's app hides them below).
 * cobra_tx_fw_check() returns true if `op` may be sent to a remote reporting
 * `d` (NULL = device info not received yet). On false, `why` (may be NULL)
 * gets a sentence such as "needs remote firmware 7.2 or later (remote
 * reports 6.1.9)". Opcodes without a gate always pass.
 */
bool cobra_tx_min_fw(uint8_t op, uint8_t *major, uint8_t *minor, uint8_t *rev);
bool cobra_fw_at_least(const struct cobra_devinfo_s *d, uint8_t major, uint8_t minor, uint8_t rev);
bool cobra_tx_fw_check(uint8_t op, const struct cobra_devinfo_s *d, char *why, size_t cap);

/*
 * 0x6B payload for `channel` on a remote reporting `d` (NULL = not known yet).
 * Verified on 6.1.9: the remote reads ONE channel byte (`6b 00 02` was
 * answered for channel 0). Below COBRA_FIRED_WIDE_FW_MAJOR.0.0 (and when the
 * firmware is not known) the 1-byte form is built; from 7.0.0 the BE16 form,
 * an ASSUMPTION (which newer version switched, if any, is not known).
 * Returns the payload length (1 or 2).
 */
#define COBRA_FIRED_WIDE_FW_MAJOR 7
size_t cobra_fired_request(uint16_t channel, const struct cobra_devinfo_s *d, uint8_t out[2]);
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

/*
 * Script state from a decoded 0x41 (remote-to-host.md 3.2): mode byte bits
 * 0x10 started, 0x20 running, 0x40 awaiting timecode, 0x80 awaiting deadman;
 * raw[8]/raw[9] alternate event 1/2 fired numbers (inferred from the app's
 * names); raw[10-11] the app's "EventIndex", read little-endian as the app
 * does (layout unknown). Returns true if a script is started or running.
 */
typedef struct {
    bool started, running, awaiting_timecode, awaiting_deadman;
    bool have_alt;          /* raw[8], raw[9] present */
    uint8_t alt1, alt2;
    bool have_event_index;  /* raw[10], raw[11] present */
    uint16_t event_index;
} cobra_script_state_t;
bool cobra_status_script(const cobra_status_t *st, cobra_script_state_t *out);

typedef struct cobra_devinfo_s {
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

/* ------------------------------------------------------------ fired cues */

/*
 * 0x42 fired cues (remote-to-host.md 3.3). Layouts, told apart by length:
 *   frame >= 13 bytes: channel BE16 raw[4-5], fired raw[6-8], last raw[9-11].
 *                      The 14-byte form is what fw 6.1.9 sends (raw[12]
 *                      unknown, 0 so far). VERIFIED 2026-12-05 after real
 *                      fires (cue 10 from the bridge in TEST, cue 15 from the
 *                      remote's own buttons): `42 0e 01 01 00 02 00 18 04 00
 *                      00 04 00 74` = channel 2, fired 10, 11, 15, last 15.
 *   frame == 12 bytes: channel raw[4],        fired raw[5-7], last raw[8-10]
 * Masks are 6 bits per byte (cues 1-6, 7-12, 13-18), as module continuity.
 * End marker of a 0x6D walk: raw[4] == 0xFF in any layout (channels are
 * 0-199, so 0xFF never starts a real one; seen on 6.1.9 as
 * `42 0e 01 01 ff 00 .. 00 51`), or 0x00FF in the 2-byte layout. Works on a
 * joined message (data[0] = raw[4]); frame length = data length + 5.
 */
typedef struct {
    uint16_t channel;
    bool end;              /* end marker: no channel data */
    uint8_t width;         /* channel bytes: 1 or 2 */
    uint32_t fired;        /* cue n = bit n-1 */
    uint32_t last;
} cobra_fired_t;
bool cobra_decode_fired(const cobra_msg_t *m, cobra_fired_t *out);

#define COBRA_FIRED_MAX 32   /* channels kept */

typedef struct {
    uint16_t channel;
    uint32_t fired, last;
    uint32_t heard_ms;
} cobra_fired_entry_t;

typedef struct {
    uint8_t n;                               /* sorted by channel */
    cobra_fired_entry_t e[COBRA_FIRED_MAX];
    uint32_t refused;                        /* new channels not stored: table full */
} cobra_fired_table_t;

void cobra_fired_clear(cobra_fired_table_t *t);
/* Insert or update by channel; an end marker is ignored (false). */
bool cobra_fired_merge(cobra_fired_table_t *t, const cobra_fired_t *f, uint32_t now_ms);

/*
 * Fired this session: the bridge's own record of fired cues, per channel and
 * cue, with where each came from and when it was first seen. The remote's
 * fired record (0x42, read with 0x6B per channel) is the truth: a read makes
 * the record for that channel equal to the remote's (cues the remote lists
 * are confirmed; cues it does not list are dropped). A fire command sent by
 * the bridge, or a script event the run has passed, is marked at once as
 * pending and stays until a read lists it, or until a read COBRA_SHOT_PENDING_MS
 * or more after the mark does not. Sources: "app" (sent through the
 * bridge's control path), "remote" (first seen in a read, not sent by the
 * bridge: fired at the remote itself), "script" (passed by a running script,
 * or first seen in a read while a script ran).
 */
#define COBRA_SHOT_CHANNELS   16
#define COBRA_SHOT_CUES       18
#define COBRA_SHOT_PENDING_MS 3000

typedef enum { COBRA_SHOT_NONE = 0, COBRA_SHOT_APP, COBRA_SHOT_REMOTE, COBRA_SHOT_SCRIPT } cobra_shot_src_t;

typedef struct {
    uint16_t channel;
    uint32_t mask;                         /* cues recorded, cue n = bit n-1 */
    uint32_t confirmed;                    /* of those, listed by the remote's last read */
    uint32_t read_ms;                      /* when the remote's record for this channel was last read, 0 = not yet */
    uint32_t t_ms[COBRA_SHOT_CUES];        /* when each cue was first recorded */
    uint8_t src[COBRA_SHOT_CUES];          /* cobra_shot_src_t */
} cobra_shot_ch_t;

typedef struct {
    uint8_t n;                             /* sorted by channel; a channel with no cue left is removed */
    uint32_t refused;                      /* cues not recorded: no room for their channel */
    cobra_shot_ch_t ch[COBRA_SHOT_CHANNELS];
} cobra_shots_t;

void cobra_shots_clear(cobra_shots_t *t);
/* Mark cues as fired (pending until a read lists them). Cues already recorded keep their source and time.
   Bits above cue 18 are ignored. Returns the number of cues newly recorded. */
unsigned cobra_shots_mark(cobra_shots_t *t, uint16_t channel, uint32_t mask, cobra_shot_src_t src, uint32_t now_ms);
/* The remote's fired record for one channel was read (0x42): cues it lists are recorded (new ones with
   new_src) and confirmed; recorded cues it does not list are dropped unless still pending (marked less than
   COBRA_SHOT_PENDING_MS before now_ms and never confirmed). Returns true if the record changed. */
bool cobra_shots_read(cobra_shots_t *t, uint16_t channel, uint32_t mask, cobra_shot_src_t new_src, uint32_t now_ms);
unsigned cobra_shots_count(const cobra_shots_t *t);
/* "app", "remote", "script" ("?" otherwise). */
const char *cobra_shot_src_name(uint8_t src);

/* -------------------------------------------------------- script progress */

/*
 * 0x46 script progress. Verified on the real remote (fw 6.1.9): while a
 * script plays it sends this by itself about every 100 ms, 19 bytes, e.g.
 *   46 13 01 01 00 00 01 e3 00 00 03 00 00 00 00 00 05 57 9e
 *   46 13 01 01 00 00 02 5b 00 ff ff 00 00 00 00 ff ff 5f 13   (finished)
 * (script "BridgeTest": 5 events at 1.00, 2.00, 3.50, 5.00, 5.00 s, length 5.00 s).
 *   raw[4-7]   elapsed time BE32, hundredths of a second (decoded)
 *   raw[9-10]  next event index BE16; the event count once past the last
 *              event; 0xFFFF = finished (decoded)
 *   raw[8]     unknown (0 so far; maybe the high byte of a 24-bit index)
 *   raw[11-14] unknown (0 so far)
 *   raw[15-16] unknown BE16: 5 while running (the event count?), 0xFFFF at the end
 *   raw[17]    unknown (0x57, 0x9d, 0x5f seen)
 * Older docs list 0x46 as a host-side "script ping" opcode; it is (also)
 * this inbound frame. The bridge never sends 0x46.
 */
#define COBRA_PROGRESS_NONE 0xFFFF   /* next_event: no next event (finished) */

typedef struct {
    uint32_t elapsed_cs;
    uint16_t next_event;   /* COBRA_PROGRESS_NONE = none */
} cobra_progress_t;
bool cobra_decode_progress(const uint8_t *f, size_t n, cobra_progress_t *out);

/* ---------------------------------------------------------------- scripts */

/*
 * 0x44 script header (remote-to-host.md 3.5, fw 6.1 path; verified fields:
 * id, event count, length in hundredths, name). Decoded from the joined
 * message (multi-fragment replies are normal).
 */
#define COBRA_SCRIPT_NAME_MAX  24   /* bytes kept incl. NUL */
#define COBRA_GROUP_NAME_MAX   16
#define COBRA_SCRIPT_GROUPS    10   /* group names asked per script (the format allows 10) */

typedef struct {
    uint8_t id;            /* 0xFF = end of list */
    bool end;
    int8_t button1;        /* raw[5] signed: -1 none, 0-17 = button n+1 */
    int8_t button2;        /* raw[6]: deadman / second trigger, same coding (22 autofire, 28 external) */
    uint16_t trig_channel; /* raw[7-8] BE16 (the app ORs the bytes; BE16 inferred) */
    uint8_t groups;        /* raw[12] */
    uint8_t timecode;      /* raw[15] */
    uint16_t events;       /* raw[16-17] pyro event count */
    uint32_t length_cs;    /* raw[18-21], step bit removed; hundredths of a second */
    bool step;             /* raw[18-21] >= 2^24 */
    char name[COBRA_SCRIPT_NAME_MAX];
} cobra_script_hdr_t;
bool cobra_decode_script(const cobra_msg_t *m, cobra_script_hdr_t *out);

#define COBRA_EVENT_DESC_MAX 48   /* 47 characters kept; the remote sends more than 23 (seen on 6.1.9) */
#define COBRA_EVENT_END_ABOVE 60000u   /* event index above this ends the walk (probe.py rule) */

/* 0x65 one pyro event (remote-to-host.md 3.12, verified on 6.1.9). */
typedef struct {
    uint8_t script;
    uint16_t index;
    uint32_t time_cs;      /* hundredths of a second; step bit removed */
    bool step;             /* time >= 2^24 and index < 6000 */
    uint16_t channel;
    uint32_t cues;         /* cue n = bit n-1 */
    uint8_t group;
    uint16_t row;          /* CSV line number */
    char desc[COBRA_EVENT_DESC_MAX];
} cobra_script_event_t;
bool cobra_decode_event(const cobra_msg_t *m, cobra_script_event_t *out);

/* 0x50 group name: the string from raw[4]. */
bool cobra_decode_group_name(const cobra_msg_t *m, char *out, size_t cap);

/*
 * Script store: up to COBRA_SCRIPTS_MAX scripts, COBRA_SCRIPT_EVENTS_MAX
 * events each. More scripts or events are dropped and flagged (truncated).
 */
#define COBRA_SCRIPTS_MAX        8
#define COBRA_SCRIPT_EVENTS_MAX  200

typedef struct {
    cobra_script_hdr_t hdr;
    uint16_t stored;               /* events in the store */
    bool events_truncated;         /* more events than COBRA_SCRIPT_EVENTS_MAX */
    bool events_done;              /* the event walk ended (any reason) */
    bool events_lost;              /* events read but not kept (no memory for this script's events) */
    uint8_t n_groups;              /* group names read */
    char group[COBRA_SCRIPT_GROUPS][COBRA_GROUP_NAME_MAX];
} cobra_script_info_t;

typedef struct {
    uint8_t n;
    bool truncated;                /* more scripts than COBRA_SCRIPTS_MAX */
    cobra_script_info_t s[COBRA_SCRIPTS_MAX];
} cobra_script_index_t;

/*
 * Event storage, one block per script sized from its header's event count
 * (cobra_script_events_cap). One 8 x 200 block (about 70 KB) could not be
 * allocated on the bridge (no PSRAM), so no event was ever kept.
 * e[slot] may be NULL (not reserved, or no memory): events are then counted
 * in `stored` but not kept, and events_lost is set.
 */
typedef struct {
    cobra_script_event_t *e[COBRA_SCRIPTS_MAX];
    uint16_t cap[COBRA_SCRIPTS_MAX];   /* entries e[slot] has room for */
    uint16_t n[COBRA_SCRIPTS_MAX];     /* entries kept in e[slot] */
} cobra_script_events_t;

/* Entries to reserve for a script whose header says `events`: at least 1, at most COBRA_SCRIPT_EVENTS_MAX. */
uint16_t cobra_script_events_cap(uint16_t events);

void cobra_scripts_clear(cobra_script_index_t *ix);
/* Add a header (not an end marker). Returns the slot, or -1 (full: truncated set, or end marker). */
int cobra_scripts_add(cobra_script_index_t *ix, const cobra_script_hdr_t *h);
/* Slot of script id, or -1. */
int cobra_scripts_find(const cobra_script_index_t *ix, uint8_t id);
/* Store one event for slot (ev may be NULL: count only). False if full (flag set) or bad slot. If ev has
   no room for it in e[slot], it is counted but not kept and events_lost is set (still true). */
bool cobra_scripts_add_event(cobra_script_index_t *ix, cobra_script_events_t *ev, int slot,
                             const cobra_script_event_t *e);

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
