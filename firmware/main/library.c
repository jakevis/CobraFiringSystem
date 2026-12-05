/*
 * The scene library store. See library.h and docs/scene-library.md.
 *
 * Where it is kept. The partition table cannot change over OTA, so, like the
 * drive-mode CSV (drive.c), the library lives in the tail of the OTA app
 * slots. Each slot (1984 KB) ends with:
 *
 *   size - 512 KB   library copy A   128 KB: 4 KB header, up to 124 KB document
 *   size - 384 KB   library copy B   128 KB
 *   size - 256 KB   drive-mode CSV   256 KB (drive.c)
 *
 * so there are four places in all. The header holds magic, length, CRC-32 of
 * the document, the sequence number (the rev) and its own CRC. A read takes
 * the valid copy with the highest rev from any of the four.
 *
 * A write goes to the slot that is not running (the running slot cannot be
 * written: ESP-IDF refuses writes to the running app), and only if the image
 * in that slot (the rollback image) ends before the library area; within it,
 * to the copy that is not the newest. The header is erased first and written
 * last, after the document has been read back and checked, so a power cut
 * during a write leaves the previous rev readable.
 *
 * An OTA update writes the slot that is not running with sequential writes,
 * which erase only as far as the new image reaches: the library survives as
 * long as the image stays under 1472 KB (it is about 1220 KB now).
 */
#include "library.h"

#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "bridge_state.h"
#include "drive_logic.h"   /* drive_crc32 */
#include "esp_image_format.h"
#include "esp_log.h"
#include "esp_ota_ops.h"
#include "esp_partition.h"
#include "library_logic.h"
#include "version.h"   /* bridge_device_id() */
#include "web.h"

static const char *TAG = "library";

#define CSV_AREA     STORE_CSV_AREA          /* drive.c's store, the last 256 KB of the slot */
#define COPY_SIZE    (STORE_LIB_AREA / 2u)
#define COPY_HDR     4096u
#define LIB_MAX      (COPY_SIZE - COPY_HDR)  /* 126976 bytes */
#define LIB_MAGIC    0x3142494Cu             /* "LIB1" */
#define CHUNK        4096u
#define EMPTY_DOC    "{\"v\":1,\"inventory\":[],\"scenes\":[],\"shows\":[]}"

typedef struct {
    uint32_t magic, len, crc, seq, hdr_crc;
} lib_hdr_t;

typedef struct {
    const esp_partition_t *part;
    uint32_t off;
} lib_place_t;

static uint32_t hdr_crc(const lib_hdr_t *h)
{
    return drive_crc32(0, (const uint8_t *)h, offsetof(lib_hdr_t, hdr_crc));
}

static const esp_partition_t *slot_part(int slot)
{
    return esp_partition_find_first(ESP_PARTITION_TYPE_APP,
                                    slot ? ESP_PARTITION_SUBTYPE_APP_OTA_1 : ESP_PARTITION_SUBTYPE_APP_OTA_0, NULL);
}

/* Place i: slot i/2, copy i%2. false if the slot is missing or too small. */
static bool place(int i, lib_place_t *out)
{
    const esp_partition_t *p = slot_part(i / 2);
    if (!p || p->size < CSV_AREA + 2 * COPY_SIZE + 512u * 1024u) return false;
    out->part = p;
    out->off = (uint32_t)p->size - CSV_AREA - 2 * COPY_SIZE + (uint32_t)(i % 2) * COPY_SIZE;
    return true;
}

/* Header and data CRC of place i. */
static void check_copy(int i, lib_copy_t *c, uint8_t *buf)
{
    memset(c, 0, sizeof(*c));
    lib_place_t pl;
    lib_hdr_t h;
    if (!place(i, &pl) || esp_partition_read(pl.part, pl.off, &h, sizeof(h)) != ESP_OK) return;
    if (h.magic != LIB_MAGIC || h.hdr_crc != hdr_crc(&h) || h.len == 0 || h.len > LIB_MAX) return;
    uint32_t crc = 0;
    for (uint32_t done = 0; done < h.len;) {
        uint32_t n = h.len - done < CHUNK ? h.len - done : CHUNK;
        if (esp_partition_read(pl.part, pl.off + COPY_HDR + done, buf, n) != ESP_OK) return;
        crc = drive_crc32(crc, buf, n);
        done += n;
    }
    if (crc != h.crc) return;
    c->valid = true;
    c->seq = h.seq;
    c->len = h.len;
}

/* All four copies (buf: CHUNK bytes of scratch). Returns the newest index, -1 if none. */
static int scan(lib_copy_t c[LIB_COPIES], uint8_t *buf)
{
    for (int i = 0; i < LIB_COPIES; i++) check_copy(i, &c[i], buf);
    return lib_newest(c);
}

/* Length of the valid app image in p, 0 if there is none. */
static uint32_t image_len(const esp_partition_t *p)
{
    esp_partition_pos_t pos = { .offset = p->address, .size = p->size };
    esp_image_metadata_t md;
    if (esp_image_verify(ESP_IMAGE_VERIFY_SILENT, &pos, &md) != ESP_OK) return 0;
    return md.image_len;
}

/* ------------------------------------------------------------------ HTTP */

static void lib_headers(httpd_req_t *req, uint32_t rev, char *etag, size_t cap)
{
    web_cors(req);
    httpd_resp_set_hdr(req, "Access-Control-Expose-Headers", "ETag");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    snprintf(etag, cap, "\"%" PRIu32 "\"", rev);
    httpd_resp_set_hdr(req, "ETag", etag);
}

static esp_err_t send_json(httpd_req_t *req, const char *status, const char *body)
{
    web_cors(req);
    httpd_resp_set_hdr(req, "Access-Control-Expose-Headers", "ETag");
    httpd_resp_set_status(req, status);
    httpd_resp_set_type(req, "application/json");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    return httpd_resp_sendstr(req, body);
}

static esp_err_t send_err(httpd_req_t *req, const char *status, const char *code, const char *detail)
{
    char esc[240], body[320];
    size_t k = 0;
    for (const char *s = detail; *s && k + 3 < sizeof(esc); s++) {   /* JSON string: escape quotes and backslashes */
        if (*s == '"' || *s == '\\') esc[k++] = '\\';
        esc[k++] = (unsigned char)*s < 0x20 ? ' ' : *s;
    }
    esc[k] = 0;
    snprintf(body, sizeof(body), "{\"ok\":false,\"error\":\"%s\",\"detail\":\"%s\"}\n", code, esc);
    return send_json(req, status, body);
}

/* GET /api/library: the newest copy as stored, or the empty document with rev 0. */
static esp_err_t library_get(httpd_req_t *req)
{
    uint8_t *buf = malloc(CHUNK);
    if (!buf) return send_err(req, "500 Internal Server Error", "no_memory", "out of memory");
    lib_copy_t c[LIB_COPIES];
    int n = scan(c, buf);
    char etag[16];
    lib_headers(req, n < 0 ? 0 : c[n].seq, etag, sizeof(etag));
    httpd_resp_set_type(req, "application/json");
    if (n < 0) {
        free(buf);
        return httpd_resp_sendstr(req, EMPTY_DOC);
    }
    lib_place_t pl;
    place(n, &pl);
    esp_err_t err = ESP_OK;
    for (uint32_t done = 0; done < c[n].len && err == ESP_OK;) {
        uint32_t k = c[n].len - done < CHUNK ? c[n].len - done : CHUNK;
        err = esp_partition_read(pl.part, pl.off + COPY_HDR + done, buf, k);
        if (err == ESP_OK) err = httpd_resp_send_chunk(req, (const char *)buf, (ssize_t)k);
        done += k;
    }
    free(buf);
    if (err != ESP_OK) return err;
    return httpd_resp_send_chunk(req, NULL, 0);
}

/* GET /api/library/info */
static esp_err_t library_info(httpd_req_t *req)
{
    uint8_t *buf = malloc(CHUNK);
    if (!buf) return send_err(req, "500 Internal Server Error", "no_memory", "out of memory");
    lib_copy_t c[LIB_COPIES];
    int n = scan(c, buf);
    free(buf);
    char body[128];
    snprintf(body, sizeof(body), "{\"rev\":%" PRIu32 ",\"bytes\":%" PRIu32 ",\"max_bytes\":%u,\"device\":\"%s\"}\n",
             n < 0 ? 0 : c[n].seq, n < 0 ? (uint32_t)strlen(EMPTY_DOC) : c[n].len, (unsigned)LIB_MAX,
             bridge_device_id());
    char etag[16];
    lib_headers(req, n < 0 ? 0 : c[n].seq, etag, sizeof(etag));
    httpd_resp_set_type(req, "application/json");
    return httpd_resp_sendstr(req, body);
}

static esp_err_t conflict(httpd_req_t *req, uint32_t rev)
{
    char body[96], etag[16];
    snprintf(body, sizeof(body), "{\"ok\":false,\"error\":\"conflict\",\"rev\":%" PRIu32 "}\n", rev);
    lib_headers(req, rev, etag, sizeof(etag));
    httpd_resp_set_status(req, "409 Conflict");
    httpd_resp_set_type(req, "application/json");
    return httpd_resp_sendstr(req, body);
}

/* PUT /api/library: the whole document; If-Match must name the current rev. */
static esp_err_t library_put(httpd_req_t *req)
{
    bridge_state_t *b = bridge_state_lock();
    bool drive = b->drive.active, ota = b->fw.upload_running;
    bridge_state_unlock();
    if (drive) return send_err(req, "503 Service Unavailable", "in_drive_mode",
                               "the library cannot be written in drive mode (a flash write stalls the USB drive)");
    if (ota) return send_err(req, "503 Service Unavailable", "busy", "an OTA upload is running");

    size_t total = req->content_len;
    if (total > LIB_MAX) {
        char body[128];
        snprintf(body, sizeof(body), "{\"ok\":false,\"error\":\"too_large\",\"bytes\":%u,\"max_bytes\":%u}\n",
                 (unsigned)total, (unsigned)LIB_MAX);
        return send_json(req, "413 Payload Too Large", body);
    }

    uint8_t *buf = malloc(CHUNK);
    if (!buf) return send_err(req, "500 Internal Server Error", "no_memory", "out of memory");
    lib_copy_t c[LIB_COPIES];
    int newest = scan(c, buf);
    uint32_t rev = newest < 0 ? 0 : c[newest].seq;

    char im[40];
    uint32_t want;
    if (httpd_req_get_hdr_value_str(req, "If-Match", im, sizeof(im)) != ESP_OK || !lib_parse_etag(im, &want) ||
        want != rev) {
        free(buf);
        return conflict(req, rev);
    }
    if (total == 0) {
        free(buf);
        return send_err(req, "400 Bad Request", "bad_json", "empty body");
    }

    const esp_partition_t *run = esp_ota_get_running_partition(), *p1 = slot_part(1);
    int slot = p1 && run && p1->address == run->address ? 0 : 1;   /* write to the slot that is not running */
    int t = lib_target(c, slot);
    lib_place_t pl;
    if (!place(t, &pl)) {
        free(buf);
        return send_err(req, "500 Internal Server Error", "no_slot", "no OTA slot for the library");
    }
    uint32_t area = store_image_max((uint32_t)pl.part->size);
    uint32_t img = image_len(pl.part);
    if (img > area) {
        free(buf);
        char d[160];
        snprintf(d, sizeof(d), "the image in %s is %u bytes and reaches into the library area at %u", pl.part->label,
                 (unsigned)img, (unsigned)area);
        return send_err(req, "507 Insufficient Storage", "slot_full", d);
    }

    uint32_t span = (uint32_t)((total + 4095) / 4096 * 4096);
    esp_err_t err = esp_partition_erase_range(pl.part, pl.off, COPY_HDR);   /* header first */
    if (err == ESP_OK) err = esp_partition_erase_range(pl.part, pl.off + COPY_HDR, span);
    if (err != ESP_OK) {
        free(buf);
        return send_err(req, "500 Internal Server Error", "flash", esp_err_to_name(err));
    }

    libj_t *j = malloc(sizeof(libj_t));
    if (!j) {
        free(buf);
        return send_err(req, "500 Internal Server Error", "no_memory", "out of memory");
    }
    libj_init(j);
    uint32_t crc = 0;
    size_t done = 0;
    int timeouts = 0;
    const char *fail = NULL;
    while (done < total) {
        size_t w = total - done < CHUNK ? total - done : CHUNK;
        int n = httpd_req_recv(req, (char *)buf, w);
        if (n == HTTPD_SOCK_ERR_TIMEOUT && ++timeouts < 6) continue;
        if (n <= 0) { fail = "upload interrupted"; break; }
        timeouts = 0;
        libj_feed(j, buf, (size_t)n);   /* keep reading after an error: the reply comes after the body */
        crc = drive_crc32(crc, buf, (size_t)n);
        if (!j->err && esp_partition_write(pl.part, pl.off + COPY_HDR + done, buf, (size_t)n) != ESP_OK) {
            fail = "flash write failed";
            break;
        }
        done += (size_t)n;
    }
    char why[160];
    const char *bad = fail ? NULL : libj_end(j, why, sizeof(why));
    free(j);
    if (fail) {
        free(buf);
        return send_err(req, "400 Bad Request", "upload", fail);
    }
    if (bad) {
        free(buf);
        return send_err(req, "400 Bad Request", "bad_json", bad);
    }
    /* Read it back before it counts. */
    uint32_t back = 0;
    for (uint32_t r = 0; r < total && !fail;) {
        uint32_t n = (uint32_t)total - r < CHUNK ? (uint32_t)total - r : CHUNK;
        if (esp_partition_read(pl.part, pl.off + COPY_HDR + r, buf, n) != ESP_OK) fail = "flash read failed";
        back = drive_crc32(back, buf, n);
        r += n;
    }
    free(buf);
    if (fail || back != crc) return send_err(req, "500 Internal Server Error", "flash", fail ? fail : "read-back CRC differs");
    lib_hdr_t h = { .magic = LIB_MAGIC, .len = (uint32_t)total, .crc = crc, .seq = rev + 1 };
    h.hdr_crc = hdr_crc(&h);
    err = esp_partition_write(pl.part, pl.off, &h, sizeof(h));
    if (err != ESP_OK) return send_err(req, "500 Internal Server Error", "flash", esp_err_to_name(err));

    ESP_LOGI(TAG, "library stored: rev %" PRIu32 ", %u bytes, %s copy %c", h.seq, (unsigned)total, pl.part->label,
             t % 2 ? 'B' : 'A');
    bridge_log_event("library: rev %" PRIu32 " stored, %u bytes", h.seq, (unsigned)total);
    char body[64], etag[16];
    snprintf(body, sizeof(body), "{\"ok\":true,\"rev\":%" PRIu32 "}\n", h.seq);
    lib_headers(req, h.seq, etag, sizeof(etag));
    httpd_resp_set_type(req, "application/json");
    return httpd_resp_sendstr(req, body);
}

void library_register(httpd_handle_t server)
{
    const httpd_uri_t uris[] = {
        { .uri = "/api/library", .method = HTTP_GET, .handler = library_get },
        { .uri = "/api/library", .method = HTTP_PUT, .handler = library_put },
        { .uri = "/api/library/info", .method = HTTP_GET, .handler = library_info },
    };
    for (size_t i = 0; i < sizeof(uris) / sizeof(uris[0]); i++)
        ESP_ERROR_CHECK(httpd_register_uri_handler(server, &uris[i]));
}
