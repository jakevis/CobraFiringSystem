/*
 * Bluetooth LE status link: the JSON lines, the notification chunking and the
 * command parser. Plain C, no ESP-IDF headers, so it is host-tested
 * (firmware/test/test_ble_json.c). The NimBLE side is ble_link.c.
 *
 * Every message is one line of compact JSON ending in '\n', at most
 * BLEJ_LINE_MAX bytes including the newline. The message type is the "t"
 * field. Field lists are in firmware/README.md, "Bluetooth LE interface".
 *
 * The link is read-only: the commands below only choose which status lines
 * the bridge sends. Nothing here (or in ble_link.c) can reach the USB
 * transmit path.
 */
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "bridge_state.h"

#define BLEJ_PROTO_VERSION 1
#define BLEJ_LINE_MAX      512   /* hard limit for one line, newline included */
#define BLEJ_CMD_MAX       32    /* longest command line kept (without the newline) */

/*
 * Serialisers. Each writes one complete line (with '\n' and a terminating
 * NUL) into out and returns its length without the NUL, or 0 if it did not
 * fit in cap (out is then ""). `cmp` = true leaves out the fields that change
 * all the time (uptime, ages, frame counters), for change detection: compare
 * the cmp form, send the full form.
 */
/* control: the enabled classes ("settings", "firing", "maint", comma-joined; the HTTP control path is built
   in: read_only false), or "none" (read_only true). See control_word().
   device: the board's fixed id (bridge_device_id(), 12 lowercase hex digits); NULL or "" -> null. */
size_t blej_hello(char *out, size_t cap, const char *fw_name, const char *fw_version, const char *device,
                  uint32_t now_ms, const char *control);
size_t blej_bridge(char *out, size_t cap, const bridge_state_t *s, uint32_t now_ms, bool cmp);
size_t blej_remote(char *out, size_t cap, const bridge_state_t *s, uint32_t now_ms, bool cmp);
size_t blej_module(char *out, size_t cap, const cobra_module_entry_t *e, uint32_t now_ms, bool cmp);
size_t blej_modules_end(char *out, size_t cap, const cobra_module_table_t *t);
/* {"t":"fired","channel":2,"fired":[1,18],"last":[1],"heard_ms":...} (cues 1-based) */
size_t blej_fired(char *out, size_t cap, const cobra_fired_entry_t *e, uint32_t now_ms, bool cmp);
/* Fired this session (s->shots), always sent: {"t":"fired_session","channels":1,"cues":3,"refused":0,
   "cleared":"remote reconnected","cleared_ago_ms":...}. cmp leaves out cleared_ago_ms. */
size_t blej_fired_session(char *out, size_t cap, const bridge_state_t *s, uint32_t now_ms, bool cmp);
/* One per channel in s->shots: {"t":"fired_cues","channel":2,"cues":[10,15],"ago_ms":[...],"app":[10],
   "remote":[15],"script":[],"pending":[],"read_ms":...|null}. ago_ms per cue, in the order of cues; pending =
   marked by the bridge, not yet listed by a read of the remote. cmp leaves out ago_ms and read_ms. */
size_t blej_fired_cues(char *out, size_t cap, const cobra_shot_ch_t *c, uint32_t now_ms, bool cmp);
/* {"t":"show","running":true,"script":0,"elapsed_cs":483,"next_event":3,"age_ms":40,"count":48,"raw":"46 13 .."}
   Script progress from the 0x46 frames; running = one within SHOW_RUNNING_MS. cmp leaves out age_ms and count. */
size_t blej_show(char *out, size_t cap, const show_status_t *sh, uint32_t now_ms, bool cmp);
/* GET /api/scripts only: script, event, scripts_end. */
size_t blej_script(char *out, size_t cap, const cobra_script_info_t *si);
size_t blej_event(char *out, size_t cap, const cobra_script_event_t *e);
size_t blej_scripts_end(char *out, size_t cap, const cobra_script_index_t *ix, bool running, const char *end);
size_t blej_frame(char *out, size_t cap, const frame_log_t *f);
size_t blej_frames_end(char *out, size_t cap, uint32_t n);
size_t blej_usbdev(char *out, size_t cap, const usb_dev_entry_t *e);
size_t blej_pong(char *out, size_t cap, uint32_t now_ms);
/* detail may be NULL; it is escaped and cut to keep the line short. */
size_t blej_error(char *out, size_t cap, const char *msg, const char *detail);

/* 32-bit FNV-1a, for remembering what was last sent without keeping the text. */
uint32_t blej_hash(const char *s, size_t n);

/* ------------------------------------------------------------------ chunks */

/* Bytes of one notification for an ATT MTU: MTU - 3 (the minimum MTU is 23). */
size_t blej_chunk_size(uint16_t mtu);

/* Calls send once per notification payload; a notification never holds bytes of two lines.
   Stops early (returns false) if send returns false. */
typedef bool (*blej_send_fn)(void *ctx, const char *data, size_t len);
bool blej_chunk_line(const char *line, size_t len, uint16_t mtu, blej_send_fn send, void *ctx);

/* ---------------------------------------------------------------- commands */

typedef enum {
    BLEJ_CMD_SNAPSHOT,   /* "snapshot": hello is not repeated; bridge, remote, usbdev, modules */
    BLEJ_CMD_FRAMES,     /* "frames": the raw frame log, oldest first */
    BLEJ_CMD_PING,       /* "ping": one pong line */
    BLEJ_CMD_UNKNOWN,    /* anything else: one error line */
    BLEJ_CMD_TOO_LONG,   /* line longer than BLEJ_CMD_MAX: one error line */
} blej_cmd_t;

/* The command in one line (no newline). Leading/trailing spaces, tabs and CR are ignored. */
blej_cmd_t blej_cmd_parse(const char *line, size_t len);

/*
 * Splits written bytes into newline-terminated lines. Empty lines are
 * ignored. A line longer than BLEJ_CMD_MAX is dropped up to its newline and
 * reported once as BLEJ_CMD_TOO_LONG. `text` is the line as received (for
 * the error message; not sanitised, may hold any byte except NUL-terminated
 * at text_len).
 */
typedef struct {
    char buf[BLEJ_CMD_MAX + 1];
    size_t len;
    bool overflow;
} blej_cmd_reader_t;

typedef void (*blej_cmd_fn)(void *ctx, blej_cmd_t cmd, const char *text, size_t text_len);
void blej_cmd_reader_init(blej_cmd_reader_t *r);
void blej_cmd_feed(blej_cmd_reader_t *r, const uint8_t *data, size_t n, blej_cmd_fn cb, void *ctx);
