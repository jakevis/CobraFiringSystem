/*
 * Signed OTA updates and rollback. See ota.h.
 */
#include "ota.h"

#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "bridge_state.h"
#include "esp_app_desc.h"
#include "esp_idf_version.h"
#include "esp_log.h"
#include "esp_ota_ops.h"
#include "esp_partition.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "generated/ota_pubkey.h"
#include "mbedtls/sha256.h"
#include "net_api.h"
#include "ota_verify.h"
#include "hal/wdt_hal.h"
#include "library_logic.h"   /* store_image_check(): the stored library and CSV in the slot tail */
#include "usb_bridge.h"   /* usb_bridge_shutdown() only: sends no data to the remote */
#include "version.h"
#include "web.h"   /* web_cors() only */

static const char *TAG = "ota";

#define VALIDATE_AFTER_MS   20000   /* run this long with web + USB up before marking the image valid */
#define GIVE_UP_AFTER_MS    60000   /* web + USB not up by then: roll back */
#define REBOOT_DELAY_US     1000000
#define CHUNK               4096
#define RECV_TIMEOUTS_MAX   6       /* consecutive socket timeouts (5 s each by default) before giving up */

static atomic_bool s_busy;          /* an upload is running, or one finished and the reboot is pending */
static esp_timer_handle_t s_reboot_timer;

static const char *state_word(esp_ota_img_states_t st)
{
    switch (st) {
    case ESP_OTA_IMG_NEW:            return "new";
    case ESP_OTA_IMG_PENDING_VERIFY: return "pending_verify";
    case ESP_OTA_IMG_VALID:          return "valid";
    case ESP_OTA_IMG_INVALID:        return "invalid";
    case ESP_OTA_IMG_ABORTED:        return "aborted";
    case ESP_OTA_IMG_UNDEFINED:      return "undefined";
    }
    return "?";
}

/* ------------------------------------------------------------- rollback */

static void set_result(const char *fmt, const char *a)
{
    bridge_state_t *s = bridge_state_lock();
    snprintf(s->fw.last_result, sizeof(s->fw.last_result), fmt, a ? a : "");
    bridge_state_unlock();
}

static void validate_task(void *arg)
{
    (void)arg;
    for (;;) {
        vTaskDelay(pdMS_TO_TICKS(1000));
        bool started = bridge_state_lock()->started;
        bridge_state_unlock();
        uint32_t now = bridge_now_ms();
        if (started && now >= VALIDATE_AFTER_MS) {
            esp_err_t err = esp_ota_mark_app_valid_cancel_rollback();
            if (err == ESP_OK) {
                bridge_state_lock()->fw.pending_verify = false;
                bridge_state_unlock();
                ESP_LOGI(TAG, "image marked valid after %lu s; rollback cancelled", (unsigned long)(now / 1000));
            } else {
                ESP_LOGE(TAG, "marking the image valid failed: %s", esp_err_to_name(err));
            }
            vTaskDelete(NULL);
            return;
        }
        if (!started && now >= GIVE_UP_AFTER_MS) {
            ESP_LOGE(TAG, "web server / USB host not up after %d s: rolling back to the previous image",
                     GIVE_UP_AFTER_MS / 1000);
            esp_ota_mark_app_invalid_rollback_and_reboot();   /* does not return if there is one */
            ESP_LOGE(TAG, "no previous image to roll back to; staying on this one");
            vTaskDelete(NULL);
            return;
        }
    }
}

void ota_start(void)
{
    const esp_partition_t *run = esp_ota_get_running_partition();
    const esp_partition_t *bad = esp_ota_get_last_invalid_partition();
    esp_ota_img_states_t st = ESP_OTA_IMG_UNDEFINED;
    bool have_state = esp_ota_get_state_partition(run, &st) == ESP_OK;
    bool pending = have_state && st == ESP_OTA_IMG_PENDING_VERIFY;

    bridge_state_t *s = bridge_state_lock();
    snprintf(s->fw.version, sizeof(s->fw.version), "%s", bridge_version());
    snprintf(s->fw.partition, sizeof(s->fw.partition), "%s", run ? run->label : "?");
    s->fw.pending_verify = pending;
    snprintf(s->fw.rolled_back, sizeof(s->fw.rolled_back), "%s", bad ? bad->label : "");
    bridge_state_unlock();

    ESP_LOGI(TAG, "firmware %s (built %s) on %s, state %s; OTA key %s", bridge_version(), bridge_build_time(),
             run ? run->label : "?", have_state ? state_word(st) : "undefined", OTA_PUBKEY_FINGERPRINT);
    if (bad) ESP_LOGW(TAG, "the image in %s was rolled back or rejected", bad->label);

    if (pending) {
        ESP_LOGW(TAG, "new image pending verification: marked valid after %d s with web server and USB host up, "
                      "otherwise the bootloader returns to the previous image", VALIDATE_AFTER_MS / 1000);
        if (xTaskCreate(validate_task, "ota_validate", 3072, NULL, 4, NULL) != pdPASS) {
            ESP_LOGE(TAG, "no validate task: the image will roll back at the next reset");
        }
    }
}

/* --------------------------------------------------------------- upload */

static esp_err_t reply(httpd_req_t *req, const char *status, bool ok, const char *msg, const char *detail)
{
    char body[512];
    size_t n = api_result_json(body, sizeof(body), ok, msg, detail);
    httpd_resp_set_status(req, status);
    httpd_resp_set_type(req, "application/json");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    if (!ok) {
        ESP_LOGW(TAG, "upload rejected: %s%s%s", msg, detail ? ": " : "", detail ? detail : "");
        set_result("rejected: %s", msg);
    }
    return httpd_resp_send(req, body, (ssize_t)n);
}

/* After a failed or rejected upload: erase the start of the slot, so the
   bootloader can never fall back to what was written there (it does not check
   signatures). The slot held nothing bootable anyway once writing began. */
static void invalidate_slot(const esp_partition_t *p)
{
    esp_err_t err = esp_partition_erase_range(p, 0, 4096);
    if (err != ESP_OK) ESP_LOGE(TAG, "erasing the start of %s: %s", p->label, esp_err_to_name(err));
}

/* Take USB down cleanly (bounded, about 2 s + the port off time), then restart. */
static void reboot_task(void *arg)
{
    (void)arg;
    usb_bridge_shutdown();
    ESP_LOGW(TAG, "rebooting into the new image");
    esp_restart();
}

static void reboot_cb(void *arg)
{
    (void)arg;
    /* Not in the esp_timer task: the USB shutdown blocks for a couple of seconds. */
    if (xTaskCreate(reboot_task, "ota_reboot", 3072, NULL, 10, NULL) != pdPASS) reboot_task(NULL);
}

static void progress(uint32_t done, uint32_t total, bool running)
{
    bridge_state_t *s = bridge_state_lock();
    s->fw.upload_running = running;
    s->fw.upload_done = done;
    s->fw.upload_total = total;
    bridge_state_unlock();
}

/* Does the work; the caller owns s_busy. Returns true if the reboot is scheduled. */
static bool do_upload(httpd_req_t *req)
{
    /* Content-Length: esp_http_server does not take chunked bodies, so 0 means it was missing. */
    size_t total = req->content_len;
    if (total == 0) {
        reply(req, "411 Length Required", false, "Content-Length required", NULL);
        return false;
    }

    char hex[OTA_SIG_HEX_LEN + 2];
    uint8_t sig[64];
    size_t hlen = httpd_req_get_hdr_value_len(req, OTA_SIG_HEADER);
    if (hlen != OTA_SIG_HEX_LEN || httpd_req_get_hdr_value_str(req, OTA_SIG_HEADER, hex, sizeof(hex)) != ESP_OK ||
        !ota_sig_from_hex(hex, hlen, sig)) {
        reply(req, "400 Bad Request", false, "missing or malformed " OTA_SIG_HEADER " header",
              "expected 128 hex digits: ECDSA P-256 r||s over SHA-256 of the body (firmware.bin.sig)");
        return false;
    }

    const esp_partition_t *next = esp_ota_get_next_update_partition(NULL);
    if (!next) {
        reply(req, "500 Internal Server Error", false, "no OTA partition to write to", NULL);
        return false;
    }
    if (total > next->size) {
        char d[64];
        snprintf(d, sizeof(d), "%u bytes, slot %s holds %lu", (unsigned)total, next->label, (unsigned long)next->size);
        reply(req, "413 Payload Too Large", false, "image larger than the OTA slot", d);
        return false;
    }
    /* The scene library and the drive-mode CSV live in the slot's tail; sequential writes erase only as far as
       the image reaches. A bigger image needs "X-Overwrite-Data: yes" (a broken board must stay recoverable). */
    char over[220];
    if (store_image_check((uint32_t)total, (uint32_t)next->size, over, sizeof(over))) {
        char v[8] = "";
        bool forced = httpd_req_get_hdr_value_str(req, "X-Overwrite-Data", v, sizeof(v)) == ESP_OK && !strcmp(v, "yes");
        if (!forced) {
            char d[340];
            snprintf(d, sizeof(d), "%s; nothing was written. Send X-Overwrite-Data: yes to accept that "
                     "(deploy.py --overwrite-data)", over);
            reply(req, "507 Insufficient Storage", false, "image would overwrite stored data", d);
            return false;
        }
        ESP_LOGW(TAG, "X-Overwrite-Data: yes: %s", over);
    }

    esp_ota_handle_t h = 0;
    /* Sequential writes erase only as far as the image reaches: drive mode keeps cobra.csv in the last
       256 KB of an app slot (drive.c) and the scene library in the 256 KB below that (library.c); both
       survive an update as long as the image ends before them (1472 KB). */
    esp_err_t err = esp_ota_begin(next, OTA_WITH_SEQUENTIAL_WRITES, &h);
    if (err == ESP_ERR_OTA_ROLLBACK_INVALID_STATE) {
        reply(req, "503 Service Unavailable", false, "running image not verified yet",
              "a new image is marked valid 20 s after boot; try again then");
        return false;
    }
    if (err != ESP_OK) {
        reply(req, "500 Internal Server Error", false, "esp_ota_begin failed", esp_err_to_name(err));
        return false;
    }

    char *buf = malloc(CHUNK);
    mbedtls_sha256_context sha;
    mbedtls_sha256_init(&sha);
    mbedtls_sha256_starts(&sha, 0);
    if (!buf) {
        esp_ota_abort(h);
        reply(req, "500 Internal Server Error", false, "out of memory", NULL);
        return false;
    }

    ESP_LOGI(TAG, "receiving %u bytes into %s", (unsigned)total, next->label);
    progress(0, (uint32_t)total, true);
    size_t done = 0;
    int timeouts = 0;
    const char *fail = NULL, *fail_detail = NULL;
    while (done < total) {
        size_t want = total - done < CHUNK ? total - done : CHUNK;
        int n = httpd_req_recv(req, buf, want);
        if (n == HTTPD_SOCK_ERR_TIMEOUT && ++timeouts < RECV_TIMEOUTS_MAX) continue;
        if (n <= 0) {
            fail = "upload interrupted";
            fail_detail = n == HTTPD_SOCK_ERR_TIMEOUT ? "timed out" : "connection closed";
            break;
        }
        timeouts = 0;
        mbedtls_sha256_update(&sha, (const unsigned char *)buf, (size_t)n);
        err = esp_ota_write(h, buf, (size_t)n);
        if (err != ESP_OK) {
            fail = "esp_ota_write failed";
            fail_detail = esp_err_to_name(err);
            break;
        }
        done += (size_t)n;
        if ((done & 0x3FFFF) < (size_t)n || done == total) progress((uint32_t)done, (uint32_t)total, true);
    }
    free(buf);
    uint8_t digest[32];
    mbedtls_sha256_finish(&sha, digest);
    mbedtls_sha256_free(&sha);
    progress((uint32_t)done, (uint32_t)total, false);

    if (fail) {
        esp_ota_abort(h);
        invalidate_slot(next);
        reply(req, "400 Bad Request", false, fail, fail_detail);
        return false;
    }

    /* 1. Is it a complete, well-formed app image for this chip? (headers, checksum, appended SHA-256) */
    err = esp_ota_end(h);
    if (err != ESP_OK) {
        invalidate_slot(next);
        reply(req, "400 Bad Request", false, "not a valid app image", esp_err_to_name(err));
        return false;
    }
    /* 2. Is it signed with our key? Before this passes, nothing points the bootloader at it. */
    if (!ota_sig_verify(digest, sig, OTA_PUBKEY)) {
        invalidate_slot(next);
        reply(req, "403 Forbidden", false, "signature does not match",
              "image not signed with the key this firmware trusts (fingerprint " OTA_PUBKEY_FINGERPRINT ")");
        return false;
    }
    esp_app_desc_t desc;
    const esp_app_desc_t *self = esp_app_get_description();
    if (esp_ota_get_partition_description(next, &desc) == ESP_OK &&
        strncmp(desc.project_name, self->project_name, sizeof(desc.project_name)) != 0) {
        invalidate_slot(next);
        reply(req, "400 Bad Request", false, "image is for another project", desc.project_name);
        return false;
    }
    /* 3. Only now: boot it next time. */
    err = esp_ota_set_boot_partition(next);
    if (err != ESP_OK) {
        invalidate_slot(next);
        reply(req, "500 Internal Server Error", false, "esp_ota_set_boot_partition failed", esp_err_to_name(err));
        return false;
    }

    char d[96];
    snprintf(d, sizeof(d), "%u bytes into %s, signature OK; rebooting in 1 s", (unsigned)total, next->label);
    ESP_LOGW(TAG, "%s", d);
    set_result("accepted into %s, rebooting", next->label);
    reply(req, "200 OK", true, "accepted", d);
    esp_timer_start_once(s_reboot_timer, REBOOT_DELAY_US);
    return true;
}

static esp_err_t ota_post(httpd_req_t *req)
{
    bool expected = false;
    if (!atomic_compare_exchange_strong(&s_busy, &expected, true))
        return reply(req, "409 Conflict", false, "another upload is in progress (or the bridge is about to reboot)",
                     NULL);
    if (!do_upload(req)) atomic_store(&s_busy, false);   /* on success stay busy until the reboot */
    return ESP_OK;
}

/* -------------------------------------------------------------- version */

static esp_err_t version_get(httpd_req_t *req)
{
    const esp_partition_t *run = esp_ota_get_running_partition();
    const esp_partition_t *bad = esp_ota_get_last_invalid_partition();
    esp_ota_img_states_t st = ESP_OTA_IMG_UNDEFINED;
    bool have_state = esp_ota_get_state_partition(run, &st) == ESP_OK;
    const esp_app_desc_t *app = esp_app_get_description();
    api_version_t v = {
        .project = app->project_name,
        .version = bridge_version(),
        .build_time = bridge_build_time(),
        .idf = esp_get_idf_version(),
        .partition = run ? run->label : "?",
        .state = have_state ? state_word(st) : "undefined",
        .pending_verify = have_state && st == ESP_OTA_IMG_PENDING_VERIFY,
        .rolled_back_from = bad ? bad->label : NULL,
        .key_fingerprint = OTA_PUBKEY_FINGERPRINT,
        .device = bridge_device_id(),
        .uptime_ms = bridge_now_ms(),
    };
    const esp_partition_t *next = esp_ota_get_next_update_partition(NULL);
    if (next) {
        v.image_max = store_image_max((uint32_t)next->size);
        v.csv_from = store_csv_from((uint32_t)next->size);
    }
    char body[512];
    size_t n = api_version_json(body, sizeof(body), &v);
    web_cors(req);
    httpd_resp_set_type(req, "application/json");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    return httpd_resp_send(req, body, (ssize_t)n);
}

/* Full chip reset through the RTC watchdog: resets the USB PHY and pads too, like the RESET button. */
static void hard_reset_task(void *arg)
{
    (void)arg;
    usb_bridge_shutdown();
    vTaskDelay(pdMS_TO_TICKS(200));   /* let the HTTP reply out: in drive mode the shutdown above is instant */
    wdt_hal_context_t rtc = RWDT_HAL_CONTEXT_DEFAULT();
    wdt_hal_init(&rtc, WDT_RWDT, 0, false);
    wdt_hal_write_protect_disable(&rtc);
    wdt_hal_config_stage(&rtc, WDT_STAGE0, 2000, WDT_STAGE_ACTION_RESET_RTC);
    wdt_hal_enable(&rtc);
    wdt_hal_write_protect_enable(&rtc);
    for (;;) vTaskDelay(1);
}

/* POST /api/restart: restart the bridge through the same clean USB shutdown as an update.
 * POST /api/restart?hard=1: full chip reset instead (as if RESET had been pressed). */
static esp_err_t restart_post(httpd_req_t *req)
{
    char q[16] = "";
    web_cors(req);
    if (httpd_req_get_url_query_str(req, q, sizeof(q)) == ESP_OK && strstr(q, "hard=1")) {
        httpd_resp_set_type(req, "application/json");
        httpd_resp_sendstr(req, "{\"ok\":true,\"hard\":true}\n");
        xTaskCreate(hard_reset_task, "hard_reset", 3072, NULL, 10, NULL);
        return ESP_OK;
    }
    httpd_resp_set_type(req, "application/json");
    httpd_resp_sendstr(req, "{\"ok\":true,\"restarting_in_ms\":1000}\n");
    esp_timer_stop(s_reboot_timer);
    esp_timer_start_once(s_reboot_timer, 1000 * 1000);
    return ESP_OK;
}

void ota_register(httpd_handle_t server)
{
    const esp_timer_create_args_t targs = { .callback = reboot_cb, .name = "ota_reboot" };
    ESP_ERROR_CHECK(esp_timer_create(&targs, &s_reboot_timer));
    const httpd_uri_t post = { .uri = "/api/ota", .method = HTTP_POST, .handler = ota_post };
    const httpd_uri_t ver = { .uri = "/api/version", .method = HTTP_GET, .handler = version_get };
    ESP_ERROR_CHECK(httpd_register_uri_handler(server, &post));
    ESP_ERROR_CHECK(httpd_register_uri_handler(server, &ver));
    const httpd_uri_t rst = { .uri = "/api/restart", .method = HTTP_POST, .handler = restart_post };
    ESP_ERROR_CHECK(httpd_register_uri_handler(server, &rst));
}
