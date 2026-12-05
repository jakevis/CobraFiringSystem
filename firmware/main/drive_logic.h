/*
 * Drive mode, the hardware-free parts: the options of POST /api/drive/start,
 * the light check of an uploaded CSV, and the session record with its JSON
 * line. Plain C, no ESP-IDF headers, so it is host-tested
 * (firmware/test/test_vdisk.c). The ESP side is drive.c.
 */
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "vdisk.h"

/* ------------------------------------------------------------- options */

#define DRIVE_CFG_VERSION      1u
#define DRIVE_TIMEOUT_S_MIN    10u
#define DRIVE_TIMEOUT_S_MAX    3600u
#define DRIVE_TIMEOUT_S_DEF    300u
#define DRIVE_GRACE_S_DEF      5u
#define DRIVE_GRACE_S_MAX      120u
#define DRIVE_WIFI_DELAY_S_MAX 600u
#define DRIVE_BODY_MAX         512u   /* longest POST /api/drive/start body */

/* Stored as is in NVS (the one-shot arm record): fixed-size fields only. */
typedef struct {
    uint32_t version;          /* DRIVE_CFG_VERSION */
    uint32_t fat;              /* 16 or 32 */
    uint32_t mbr;              /* 1 = MBR partition table, 0 = volume from sector 0 */
    uint32_t size_mb;          /* whole disk */
    uint32_t cluster;          /* bytes, 0 = the usual for the size */
    uint32_t names;            /* vdisk_names_t */
    uint32_t readonly;         /* 1 = report write-protected */
    uint32_t timeout_s;        /* leave drive mode this long after it started, whatever happens */
    uint32_t leave_when_done;  /* 1 = leave once the whole file was read and the host then went away */
    uint32_t done_grace_s;     /* ... and stayed away this long */
    uint32_t wifi_delay_s;     /* start WiFi this long after the drive (or once the file was read), 0 = at once */
    uint32_t soft_exit;        /* 1 = leave with a software restart, 0 = full chip reset (default) */
} drive_cfg_t;

void drive_cfg_default(drive_cfg_t *c);

/*
 * Apply a POST /api/drive/start body (a flat JSON object; empty body = defaults) on top of *c.
 * Keys: "layout" ("fat32_mbr", "fat32", "fat16_mbr", "fat16"), "fat" (16/32), "mbr" (bool),
 * "size_mb", "cluster" (bytes, 0 = auto), "names" ("lfn", "short", "lower"), "readonly",
 * "timeout_s", "leave_when_done", "done_grace_s", "wifi_delay_s", "exit" ("hard", "soft"),
 * "restart" (bool, default true: restart into drive mode now; false: arm it for the next boot,
 * e.g. a power-on from the remote). Unknown keys are refused. Returns NULL or the reason.
 */
const char *drive_cfg_parse(const char *body, size_t len, drive_cfg_t *c, bool *restart);

/* Layout word: "fat32_mbr", "fat16", ... */
const char *drive_layout_word(const drive_cfg_t *c);

/* vdisk options for this config and file. */
void drive_cfg_vdisk(const drive_cfg_t *c, uint32_t file_size, uint32_t volume_id, vdisk_opts_t *o);

/* {"layout":...,"size_mb":...,...} (no newline). cluster_used: the geometry's cluster size, 0 = unknown. */
size_t drive_cfg_json(char *out, size_t cap, const drive_cfg_t *c, uint32_t cluster_used);

/* ---------------------------------------------------------- CSV check */

typedef struct {
    uint32_t bytes, lines, nul, non_ascii, crlf, lf_only, longest;
    uint32_t end_lines;              /* lines whose column A is "end" */
    uint32_t last_end_line;          /* 1-based, 0 = none */
    uint32_t last_text_line;         /* last line that is not blank, 1-based */
    bool final_newline;              /* the file ends in a line ending */
    /* current line */
    uint32_t cur_len;
    char first[8];                   /* column A, lower case, spaces dropped; first_n 8 = too long */
    uint8_t first_n;
    bool in_first, cur_text, prev_cr;
} csv_scan_t;

void csv_scan_init(csv_scan_t *s);
void csv_scan_feed(csv_scan_t *s, const uint8_t *p, size_t n);
void csv_scan_end(csv_scan_t *s);
/* Reason to refuse the file (empty, NUL bytes, only blank lines), or NULL. */
const char *csv_scan_error(const csv_scan_t *s);
/* The warnings as a JSON array of strings ("[]" if none). Returns the length. */
size_t csv_scan_warnings_json(const csv_scan_t *s, char *out, size_t cap);

/* CRC-32 (IEEE, as zlib), continued from crc (start with 0). */
uint32_t drive_crc32(uint32_t crc, const uint8_t *p, size_t n);

/* ------------------------------------------------------ session record */

#define DRIVE_STATS_VERSION 2u
#define DRIVE_WORD_LEN      40

/* What the host did in one drive-mode session. Times are ms since that boot. Stored in NVS as is. */
typedef struct {
    uint32_t version;              /* DRIVE_STATS_VERSION */
    uint32_t session;              /* drive sessions so far */
    char reset[16];                /* reset reason of the drive-mode boot */
    char exit[DRIVE_WORD_LEN];     /* "running" (never left cleanly: power lost?), "api", "timeout", "host_gone",
                                      "restart", or "skipped: ..." (the arm record was not used) */
    uint32_t exit_ms;
    uint32_t written_ms;           /* when this record was last written */
    uint32_t csv_bytes, csv_crc;
    drive_cfg_t cfg;
    uint32_t cluster;              /* bytes, as built */
    uint32_t usb_up_ms;            /* the USB device was ready (pull-up on), 0 = never */
    uint32_t mounts;               /* the host configured the device (enumeration finished) */
    uint32_t first_mount_ms;
    uint32_t umounts, suspends, resumes;
    uint32_t inquiries, capacity, tur;   /* INQUIRY, READ CAPACITY / FORMAT CAPACITIES, TEST UNIT READY */
    uint32_t reads, read_sectors;  /* READ(10) commands and sectors */
    uint32_t mbr_reads, boot_reads, fat_reads, dir_reads, file_reads, unused_reads;   /* sectors, by area */
    uint32_t file_sectors, file_sectors_read;   /* sectors holding the file; how many were read at least once */
    uint32_t first_read_ms, first_file_read_ms, file_done_ms, last_activity_ms;
    uint32_t writes, write_sectors, writes_dropped;
    uint32_t ejects, unsupported;
    uint32_t last_unsupported_op;
    uint32_t mounted, suspended;   /* at the time of writing */
    /* Bus level, before enumeration finishes: tells "the host saw the device but never configured it"
       apart from "nothing was plugged in". */
    uint32_t bus_resets, setups;   /* USB bus resets; SETUP packets on endpoint 0 */
    uint32_t first_bus_reset_ms, last_setup_ms;
    uint32_t desc_device, desc_config, desc_string;   /* GET_DESCRIPTOR requests answered, by type */
} drive_stats_t;

/*
 * {"t":<type>,...}\n for a session record. live: the session is running now (now_ms is this boot's
 * uptime, so ages are given). Returns the length, 0 if it did not fit.
 */
size_t drive_stats_json(char *out, size_t cap, const char *type, const drive_stats_t *s, bool live, uint32_t now_ms);
