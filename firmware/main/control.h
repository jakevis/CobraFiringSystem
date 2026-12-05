/*
 * Bench control path (settings, firing, refresh), the hardware-free part: the
 * JSON request parser, the module address rule and the payload builder. Plain C, host-tested
 * (firmware/test/test_control.c). The ESP side is web.c (POST
 * /api/control/send), control_slot.c (the single-slot hand-off) and
 * usb_bridge.c (the only place a request is sent, through bridge_transmit()).
 *
 * This is an UNAUTHENTICATED bench control path for a trusted network (see
 * README, "Control"). It can produce the settings, firing and maintenance
 * classes of the policy table plus a few reads (module refresh 0x63, fired
 * cues 0x6B / 0x6D, script read-back 0x48); cobra_build_tx_auth() checks them
 * again before anything is sent. Firing messages go straight to the remote:
 * there is no armed check and no confirmation. Arming is not possible over
 * USB (the remote ignores 0x22), so a person at the remote always arms.
 */
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "cobra_proto.h"

#define CTL_BODY_MAX        256   /* longest request body accepted */
#define CTL_JUMP_TIME_MAX   1000000u   /* jump_time "t" upper limit */
#define CTL_FLASH_OFF_SENDS 3     /* "flash off" is sent this many times, as the app does */
#define CTL_FLASH_OFF_GAP_MS 500
#define CTL_DESC_MAX        72    /* ctl_cmd_describe() output, NUL included */

typedef enum {
    CTL_CMD_FLASH,            /* 0x81 */
    CTL_CMD_REMOTE_CHANNEL,   /* 0x23 */
    CTL_CMD_MODULE_CHANNEL,   /* 0x80 */
    CTL_CMD_MODULE_MODE,      /* 0x27 */
    CTL_CMD_MODE_TEST,        /* 0x21 ("mode", "test") */
    CTL_CMD_MODE_ARM,         /* 0x22 ("mode", "arm") */
    CTL_CMD_FIRE,             /* 0x67 */
    CTL_CMD_STOP,             /* 0x71 */
    CTL_CMD_FIRE_DISABLE,     /* 0x25 */
    CTL_CMD_REFRESH,          /* 0x63 (read class), then the wait and the module walk */
    CTL_CMD_FIRED,            /* 0x6B (read class): fired cues for one channel */
    CTL_CMD_FIRED_WALK,       /* 0x6D 0xFF (read class), then the fired-cue walk */
    CTL_CMD_SCRIPTS,          /* 0x48 0xFF (read class), then the script read-back */
    CTL_CMD_PLAY,             /* 0x78 */
    CTL_CMD_PLAY_LEGACY,      /* 0x68 */
    CTL_CMD_PAUSE,            /* 0x69 */
    CTL_CMD_RESUME,           /* 0x70 */
    CTL_CMD_STEP,             /* 0x64 */
    CTL_CMD_JUMP_TIME,        /* 0x72 */
    CTL_CMD_JUMP_EVENT,       /* 0x73 */
    CTL_CMD_ALT,              /* 0x74 / 0x75 */
    CTL_CMD_GROUP_DISABLE,    /* 0x28 */
    CTL_CMD_DEADMAN,          /* 0x29 */
    CTL_CMD_TIMECODE,         /* 0x2A */
    CTL_CMD_MODULE_DISABLE,   /* 0x32 */
    CTL_CMD_REBOOT,           /* 0x24 (maintenance) */
    CTL_CMD_CLEAR_SCRIPTS,    /* 0x77 (maintenance) */
} ctl_kind_t;

typedef struct {
    ctl_kind_t kind;
    uint16_t module;          /* module id as the status shows it (flash, module_channel, module_mode) */
    bool on;                  /* flash, fire_disable */
    uint16_t channel;         /* remote_channel, module_channel, fire: 0-199 */
    uint32_t cues;            /* fire: cue mask, cue n = bit n-1, cues 1-18, never 0 */
    uint8_t bank;             /* module_channel: 0-4 (A-E) */
    bool ematch;              /* module_mode */
    uint8_t volts;            /* module_mode: voltage code 0-4 (9, 12, 14.8, 18, 24 V) */
    uint8_t script;           /* play, play_legacy, jump_event, group_disable, deadman, timecode: 0-254 */
    uint16_t row;             /* play, jump_event */
    bool paused;              /* play, play_legacy */
    uint32_t t;               /* jump_time: raw time index (unit unverified) */
    uint8_t alt;              /* alternate: 1 or 2 */
    uint8_t group;            /* group_disable */
    uint8_t value;            /* deadman: 0, 1-18, 23, 29; timecode: 0-2 */
} ctl_cmd_t;

typedef enum {
    CTL_PARSE_OK,
    CTL_PARSE_TOO_LONG,
    CTL_PARSE_SYNTAX,         /* not one flat JSON object, or bytes after it */
    CTL_PARSE_DUPLICATE,      /* a key given twice */
    CTL_PARSE_UNKNOWN_KEY,    /* a key not used by this command */
    CTL_PARSE_UNKNOWN_CMD,
    CTL_PARSE_MISSING,        /* a field this command needs is missing */
    CTL_PARSE_TYPE,           /* a field has the wrong JSON type */
    CTL_PARSE_RANGE,          /* a number or the volts string out of range */
    CTL_PARSE_CONFIRM,        /* clear_scripts without "confirm":"erase" */
} ctl_parse_t;

/*
 * Strict parser for one flat JSON object:
 *   {"cmd":"flash","module":2,"on":true}
 *   {"cmd":"remote_channel","channel":5}
 *   {"cmd":"module_channel","module":2,"channel":5,"bank":0}
 *   {"cmd":"module_mode","module":2,"ematch":true,"volts":"14.8"}
 *   {"cmd":"mode","mode":"test"}            ("test" or "arm")
 *   {"cmd":"fire","channel":2,"cues":[1,18]}
 *   {"cmd":"stop"}
 *   {"cmd":"fire_disable","on":true}
 *   {"cmd":"refresh"}
 *   {"cmd":"fired","channel":2}             {"cmd":"fired_walk"}     {"cmd":"scripts"}
 *   {"cmd":"play","script":0,"row":0,"paused":false}
 *   {"cmd":"play_legacy","script":0,"paused":false}
 *   {"cmd":"pause"} {"cmd":"resume"} {"cmd":"step"}
 *   {"cmd":"jump_time","t":600}             (raw 0x72 time index, 0-1000000)
 *   {"cmd":"jump_event","script":0,"row":3}
 *   {"cmd":"alternate","n":1}               (1 -> 0x74, 2 -> 0x75)
 *   {"cmd":"group_disable","script":0,"group":1,"on":true}
 *   {"cmd":"deadman","script":0,"value":3}  (0, 1-18, 23, 29)
 *   {"cmd":"timecode","script":0,"value":1} (0-2)
 *   {"cmd":"module_disable","module":2,"on":true}
 *   {"cmd":"reboot_remote"}
 *   {"cmd":"clear_scripts","confirm":"erase"}   (the only command with a confirm field)
 * Numbers: plain non-negative decimal integers (no sign, fraction, exponent or
 * leading zeros). Strings: printable ASCII, no escapes. The only array is
 * "cues": integers only (an array anywhere else is a syntax error); a cue
 * given twice counts once. Whitespace allowed between tokens and at the end;
 * nothing else after the object. Unknown keys, duplicates, wrong types and
 * missing fields are all rejected. Ranges: module 0-65533, channel 0-199,
 * bank 0-4, volts "9" "12" "14.8" "18" "24", cues 1-18 with at least one.
 */
ctl_parse_t ctl_parse(const char *body, size_t len, ctl_cmd_t *out);
const char *ctl_parse_code(ctl_parse_t e);   /* short code for the reply / log, e.g. "unknown_key" */
const char *ctl_parse_text(ctl_parse_t e);   /* one sentence for people */

const char *ctl_cmd_name(ctl_kind_t k);      /* "flash", "remote_channel", ..., "mode" for both modes */
uint8_t ctl_cmd_opcode(ctl_kind_t k);
/* The cobra_build_tx_auth() flag the command needs: COBRA_TX_AUTH_SETTINGS,
   COBRA_TX_AUTH_FIRING, COBRA_TX_AUTH_MAINT, or COBRA_TX_AUTH_NONE (refresh,
   fired, fired_walk, scripts: read messages). */
unsigned ctl_cmd_auth(ctl_kind_t k);
bool ctl_cmd_is_firing(ctl_kind_t k);
/* fire, step, play, play_legacy, alternate: a fired-cue walk follows ~1 s later. */
bool ctl_cmd_fires(ctl_kind_t k);
bool ctl_cmd_has_module(ctl_kind_t k);
/* How many times the message is sent: 3 for flash off, otherwise 1. */
unsigned ctl_cmd_sends(const ctl_cmd_t *c);
/* "flash module 2 off", "remote channel 5", "fire channel 5 cues 1,18", ... (for the log and
   the page). cap CTL_DESC_MAX fits every command. */
/* (the opcode of CTL_CMD_ALT depends on c->alt: use ctl_cmd_op() for a parsed command) */
uint8_t ctl_cmd_op(const ctl_cmd_t *c);
void ctl_cmd_describe(const ctl_cmd_t *c, char *out, size_t cap);

/*
 * Module address rule. A bank of a multi-bank module (36M-90M) is addressed
 * by its parent, from record bytes 15-16, as COBRA's app does. `rec` is the
 * module's record from the table, or NULL if the id is not in the table: then
 * the id is sent as given.
 */
typedef enum {
    CTL_ADDR_OWN,             /* record found; the module is its own address */
    CTL_ADDR_PARENT,          /* record found; bank of a multi-bank module: parent's address */
    CTL_ADDR_NOT_IN_TABLE,    /* no record: the id as given */
} ctl_addr_rule_t;

uint16_t ctl_module_address(uint16_t id, const cobra_module_t *rec, ctl_addr_rule_t *rule, uint8_t *bank_of_id);

/* Payload for the command, with the address already resolved. Returns its length (0 = none). */
size_t ctl_payload(const ctl_cmd_t *c, uint16_t address, uint8_t *out, size_t cap);
