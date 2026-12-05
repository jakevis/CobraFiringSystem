/*
 * Settings control path, the hardware-free part: the JSON request parser, the
 * module address rule and the payload builder. Plain C, host-tested
 * (firmware/test/test_control.c). The ESP side is web.c (POST
 * /api/control/send), control_slot.c (the single-slot hand-off) and
 * usb_bridge.c (the only place a request is sent, through bridge_transmit()).
 *
 * This is an UNAUTHENTICATED bench control path for a trusted network (see
 * README, "Control (settings)"). It can only produce the four settings
 * messages; cobra_build_tx_auth() checks them again before anything is sent.
 */
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "cobra_proto.h"

#define CTL_BODY_MAX        256   /* longest request body accepted */
#define CTL_FLASH_OFF_SENDS 3     /* "flash off" is sent this many times, as the app does */
#define CTL_FLASH_OFF_GAP_MS 500

typedef enum {
    CTL_CMD_FLASH,            /* 0x81 */
    CTL_CMD_REMOTE_CHANNEL,   /* 0x23 */
    CTL_CMD_MODULE_CHANNEL,   /* 0x80 */
    CTL_CMD_MODULE_MODE,      /* 0x27 */
} ctl_kind_t;

typedef struct {
    ctl_kind_t kind;
    uint16_t module;          /* module id as the status shows it (not for remote_channel) */
    bool on;                  /* flash */
    uint16_t channel;         /* remote_channel, module_channel: 0-199 */
    uint8_t bank;             /* module_channel: 0-4 (A-E) */
    bool ematch;              /* module_mode */
    uint8_t volts;            /* module_mode: voltage code 0-4 (9, 12, 14.8, 18, 24 V) */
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
} ctl_parse_t;

/*
 * Strict parser for one flat JSON object:
 *   {"cmd":"flash","module":2,"on":true}
 *   {"cmd":"remote_channel","channel":5}
 *   {"cmd":"module_channel","module":2,"channel":5,"bank":0}
 *   {"cmd":"module_mode","module":2,"ematch":true,"volts":"14.8"}
 * Numbers: plain non-negative decimal integers (no sign, fraction, exponent or
 * leading zeros). Strings: printable ASCII, no escapes. Whitespace allowed
 * between tokens and at the end; nothing else after the object. Unknown keys,
 * duplicates, wrong types and missing fields are all rejected. Ranges:
 * module 0-65533, channel 0-199, bank 0-4, volts "9" "12" "14.8" "18" "24".
 */
ctl_parse_t ctl_parse(const char *body, size_t len, ctl_cmd_t *out);
const char *ctl_parse_code(ctl_parse_t e);   /* short code for the reply / log, e.g. "unknown_key" */
const char *ctl_parse_text(ctl_parse_t e);   /* one sentence for people */

const char *ctl_cmd_name(ctl_kind_t k);      /* "flash", "remote_channel", ... */
uint8_t ctl_cmd_opcode(ctl_kind_t k);
bool ctl_cmd_has_module(ctl_kind_t k);
/* How many times the message is sent: 3 for flash off, otherwise 1. */
unsigned ctl_cmd_sends(const ctl_cmd_t *c);
/* "flash module 2 off", "remote channel 5", ... (for the log and the page). */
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
