/*
 * Single-slot hand-off of one control request (settings, firing, refresh) from the web handler to the
 * USB task (cobra task in usb_bridge.c), which owns the transmit path. The
 * web handler never transmits: it places ONE request here and waits for the
 * USB task's result. A second request while one is waiting or running gets
 * CTL_SLOT_BUSY. Only web.c (submit) and usb_bridge.c (take/finish) include
 * this; the Bluetooth code does not.
 */
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "control.h"

typedef struct {
    ctl_cmd_t cmd;
    uint8_t src[4];             /* requester's IPv4 address, for the event log */
} ctl_request_t;

typedef enum {
    CTL_RES_SENT,               /* sent (all repetitions) */
    CTL_RES_USB_DOWN,           /* the 18R2 is not open: nothing sent */
    CTL_RES_POLICY,             /* cobra_build_tx_auth() refused it: nothing sent */
    CTL_RES_TX_FAILED,          /* the USB write failed (on the first send: nothing sent) */
    CTL_RES_FIRMWARE,           /* the remote's firmware is too old for this message: nothing sent */
} ctl_res_code_t;

typedef struct {
    ctl_res_code_t code;
    char detail[96];            /* human text: the refusal / error reason */
    uint16_t address;           /* module address used (module commands) */
    ctl_addr_rule_t rule;
    uint8_t bank_of_id;         /* bank of the module id from its record, 0xFF = not a bank */
    uint8_t frame[COBRA_MAX_TX];
    size_t frame_len;           /* 0 = nothing built */
    uint8_t sends;              /* frames actually written */
} ctl_result_t;

typedef enum {
    CTL_SLOT_DONE,              /* *res holds the USB task's result */
    CTL_SLOT_BUSY,              /* another request is waiting or running: nothing queued */
    CTL_SLOT_NOT_TAKEN,         /* the USB task did not pick it up in time: withdrawn, nothing sent */
    CTL_SLOT_TIMEOUT,           /* picked up but no result in time: outcome unknown, see the event log */
} ctl_slot_rc_t;

void ctl_slot_init(void);

/* Web side: queue req and wait for the result. */
ctl_slot_rc_t ctl_slot_submit(const ctl_request_t *req, ctl_result_t *res);

/* USB side: take the waiting request, if any (the slot is then "running"). */
bool ctl_slot_take(ctl_request_t *out);
/* USB side: report the result of the request taken last. */
void ctl_slot_finish(const ctl_result_t *res);

const char *ctl_res_code(ctl_res_code_t c);   /* "sent", "usb_down", ... */

/*
 * Record one request's outcome (accepted = sent to the remote): counters and
 * last command in bridge_state `ctl`, and one event-log line with the
 * requester's address. frame_hex may be "".
 */
void ctl_record(const uint8_t src[4], const char *cmd, bool accepted, const char *result, const char *frame_hex);
