/*
 * The scene library store, the hardware-free parts: a streaming JSON check
 * (is the body valid JSON, is the top level an object with "v":1), the
 * If-Match header, and which stored copy is the newest / which one a write
 * may overwrite. Plain C, no ESP-IDF headers, so it is host-tested
 * (firmware/test/test_library.c). The ESP side is library.c; the format is
 * in docs/scene-library.md.
 */
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/* ------------------------------------------------------- JSON check */

#define LIBJ_DEPTH_MAX 64u

typedef struct {
    uint8_t stack[LIBJ_DEPTH_MAX];   /* 'O' object, 'A' array */
    uint32_t depth;
    int st;                          /* parser state (library_logic.c) */
    int num;                         /* number sub-state */
    bool in_key;                     /* the string being read is an object key */
    char key[2];                     /* top-level key, enough to tell "v" */
    uint32_t keylen;
    bool key_plain;                  /* no escapes in the key */
    bool cur_is_v;                   /* the key just read is the top-level "v" */
    bool val_is_v;                   /* the value being read belongs to it */
    char vtok[4];
    uint32_t vtoklen;
    bool v_seen, v_bad;
    const char *lit;                 /* literal being matched ("true", ...) */
    uint32_t lit_i;
    uint32_t hex_left, utf8_left;
    bool started;                    /* first non-space byte seen */
    size_t pos;                      /* bytes fed so far */
    const char *err;
    size_t err_pos;
} libj_t;

void libj_init(libj_t *j);
/* Feed the next bytes. Returns false once an error was found (later calls do nothing). */
bool libj_feed(libj_t *j, const uint8_t *p, size_t n);
/* After the last byte: NULL if the whole body was valid JSON, an object at the top, with "v":1
   (the number token exactly "1"; every top-level "v" key must have it). Otherwise the reason,
   written into buf (cap bytes) with the byte offset. */
const char *libj_end(libj_t *j, char *buf, size_t cap);

/* --------------------------------------------------- If-Match header */

/* Parse an If-Match value: "N", W/"N" or a bare N (spaces around allowed). false if anything else
   (including "*" and a list of several tags). */
bool lib_parse_etag(const char *s, uint32_t *rev);

/* ------------------------------------- data kept in the app slots */

/* The tail of each OTA app slot holds the drive-mode CSV store (the last 256 KB, drive.c) and, below it,
   the scene library (two 128 KB copies, library.c). A firmware image must end before both. */
#define STORE_CSV_AREA (256u * 1024u)
#define STORE_LIB_AREA (256u * 1024u)

/* Largest image (bytes) that leaves both alone in a slot of slot_size bytes; 0 if the slot is too small. */
uint32_t store_image_max(uint32_t slot_size);
/* Where the CSV store starts in such a slot. */
uint32_t store_csv_from(uint32_t slot_size);

/* NULL if an image of image_len bytes leaves the stored data alone; otherwise what it would overwrite,
   in plain words with the sizes, written into buf. */
const char *store_image_check(uint32_t image_len, uint32_t slot_size, char *buf, size_t cap);

/* -------------------------------------------------------- copies */

/* The store has LIB_COPIES places: (OTA slot 0, copy A), (slot 0, B), (slot 1, A), (slot 1, B). */
#define LIB_COPIES 4

typedef struct {
    bool valid;      /* header and data CRC check out */
    uint32_t seq;    /* the rev */
    uint32_t len;
} lib_copy_t;

/* Index of the valid copy with the highest seq, -1 if none. */
int lib_newest(const lib_copy_t c[LIB_COPIES]);

/* The copy a write goes to: one of the two in slot `slot` (0 or 1), never the newest; an invalid
   one first, else the one with the lower seq. */
int lib_target(const lib_copy_t c[LIB_COPIES], int slot);
