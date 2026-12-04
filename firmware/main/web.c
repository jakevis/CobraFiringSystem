/*
 * Diagnostics over WiFi: a WPA2 soft-AP and one read-only HTML page.
 *
 * The page only reads a snapshot of bridge_state. There are no forms, no
 * other URIs and nothing here can cause a transmission to the remote.
 */
#include "web.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "bridge_state.h"
#include "page.h"
#include "esp_event.h"
#include "esp_http_server.h"
#include "esp_log.h"
#include "esp_mac.h"
#include "esp_netif.h"
#include "esp_wifi.h"
#include "mbedtls/sha256.h"
#include "sdkconfig.h"

static const char *TAG = "web";

/* ------------------------------------------------------------------ soft-AP */

/*
 * Per-device password: SHA-256 over a fixed label and the factory MAC, mapped
 * to 12 characters from an unambiguous alphabet. Anyone who knows this
 * algorithm and the MAC can recompute it (see README); override it with
 * CONFIG_BRIDGE_AP_PASSWORD for anything beyond bench use.
 */
static void derive_password(char *out, size_t cap)
{
    static const char ALPHABET[] = "abcdefghjkmnpqrstuvwxyz23456789";
    uint8_t mac[6], digest[32], input[16 + 6];
    esp_efuse_mac_get_default(mac);
    memcpy(input, "cobra-bridge-ap1", 16);
    memcpy(input + 16, mac, 6);
    mbedtls_sha256(input, sizeof(input), digest, 0);
    size_t n = cap - 1 < 12 ? cap - 1 : 12;
    for (size_t i = 0; i < n; i++) out[i] = ALPHABET[digest[i] % (sizeof(ALPHABET) - 1)];
    out[n] = 0;
}

static void start_ap(void)
{
    ESP_ERROR_CHECK(esp_netif_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());
    esp_netif_create_default_wifi_ap();
    wifi_init_config_t init = WIFI_INIT_CONFIG_DEFAULT();
    ESP_ERROR_CHECK(esp_wifi_init(&init));

    uint8_t mac[6];
    esp_read_mac(mac, ESP_MAC_WIFI_SOFTAP);
    wifi_config_t cfg = { 0 };
    int ssid_len = snprintf((char *)cfg.ap.ssid, sizeof(cfg.ap.ssid), "cobra-bridge-%02X%02X", mac[4], mac[5]);

    const char *override = CONFIG_BRIDGE_AP_PASSWORD;
    size_t olen = strlen(override);
    if (olen >= 8 && olen <= 63) {
        memcpy(cfg.ap.password, override, olen + 1);
    } else {
        if (olen) ESP_LOGE(TAG, "CONFIG_BRIDGE_AP_PASSWORD must be 8-63 characters; using the derived one");
        derive_password((char *)cfg.ap.password, sizeof(cfg.ap.password));
    }
    cfg.ap.ssid_len = (uint8_t)ssid_len;
    cfg.ap.channel = 1;
    cfg.ap.max_connection = 4;
    cfg.ap.authmode = WIFI_AUTH_WPA2_PSK;
    cfg.ap.pmf_cfg.required = false;

    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_AP));
    ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_AP, &cfg));
    ESP_ERROR_CHECK(esp_wifi_start());

    ESP_LOGI(TAG, "WiFi soft-AP up: SSID \"%s\", password \"%s\"%s", (char *)cfg.ap.ssid,
             (char *)cfg.ap.password, olen >= 8 && olen <= 63 ? " (build-time override)" : "");
    ESP_LOGI(TAG, "status page: http://192.168.4.1/");
}

/* --------------------------------------------------------------------- page */

typedef struct {
    httpd_req_t *req;
    bool failed;
} chunk_ctx_t;

static void send_chunk(void *ctx, const char *data, size_t len)
{
    chunk_ctx_t *c = ctx;
    if (!c->failed && httpd_resp_send_chunk(c->req, data, (ssize_t)len) != ESP_OK) c->failed = true;
}

static esp_err_t root_get(httpd_req_t *req)
{
    bridge_state_t *snap = malloc(sizeof(*snap));   /* ~6 KB: too big for the httpd stack */
    if (!snap) return httpd_resp_send_err(req, HTTPD_500_INTERNAL_SERVER_ERROR, "out of memory");
    bridge_state_snapshot(snap);
    httpd_resp_set_type(req, "text/html; charset=utf-8");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    chunk_ctx_t c = { .req = req, .failed = false };
    page_render(snap, bridge_now_ms(), send_chunk, &c);
    free(snap);
    if (c.failed) return ESP_FAIL;
    return httpd_resp_send_chunk(req, NULL, 0);
}

void web_start(void)
{
    start_ap();

    httpd_config_t cfg = HTTPD_DEFAULT_CONFIG();
    cfg.stack_size = 6144;
    cfg.max_uri_handlers = 1;
    httpd_handle_t server = NULL;
    ESP_ERROR_CHECK(httpd_start(&server, &cfg));
    /* The one and only URI: GET /. Everything else gets the server's 404. */
    const httpd_uri_t root = { .uri = "/", .method = HTTP_GET, .handler = root_get };
    ESP_ERROR_CHECK(httpd_register_uri_handler(server, &root));
}
