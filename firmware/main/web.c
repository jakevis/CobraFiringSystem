/*
 * WiFi and the HTTP server.
 *
 * WiFi runs in APSTA mode: the WPA2 soft-AP is always up (192.168.4.1), and
 * if a home network has been saved the station joins it too (wifi_sta.c),
 * with mDNS as <hostname>.local.
 *
 * URIs (both interfaces unless noted):
 *   GET  /              read-only status page (refreshes every 2 s)
 *   GET  /wifi          WiFi settings page; the forms are only shown over the soft-AP
 *   POST /wifi          save a home network        (soft-AP only; JSON reply if Accept: application/json)
 *   POST /wifi/forget   forget it                  (soft-AP only)
 *   GET  /wifi/state    the station in words, JSON (the WiFi page polls it)
 *   GET  /wifi/scan     last network scan, JSON    (soft-AP only)
 *   POST /wifi/scan     start a network scan       (soft-AP only)
 *   GET  /api/status    snapshot as newline-delimited JSON (net_api.c)
 *   GET  /api/frames    raw frame log as newline-delimited JSON
 *   GET  /api/version   running firmware (ota.c)
 *   POST /api/ota       signed firmware update (ota.c)
 *   POST /api/restart   restart the bridge; ?hard=1 full chip reset (ota.c)
 *   POST /api/control/send   one control message (only with BRIDGE_CONTROL_SETTINGS or _FIRING)
 *   GET  /api/drive, GET/POST /api/drive/csv, POST /api/drive/start, /api/drive/stop   drive mode (drive.c)
 *   GET/PUT /api/library, GET /api/library/info   the scene library (library.c)
 *   OPTIONS /api/...    CORS preflight (204), every /api path except /api/ota
 *
 * CORS: every /api/... response except /api/ota (errors included) carries
 * Access-Control-Allow-Origin: *, so a browser build of the phone app can
 * use the API from any origin. The WiFi page and its requests (/wifi...) do not.
 *
 * Nothing here includes usb_bridge.h and nothing here transmits.
 * POST /api/control/send parses the request (control.c) and hands it to the
 * USB task through the single slot in control_slot.c; the USB task sends it.
 * It is UNAUTHENTICATED: a bench control path for settings and firing on a
 * trusted network only (README, "Control"). Firing messages go straight to
 * the remote. The status data is readable by anyone on the LAN as well.
 */
#include "web.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "bridge_state.h"
#include "ble_json.h"
#include "control.h"
#include "control_slot.h"
#include "drive.h"
#include "esp_app_desc.h"
#include "esp_event.h"
#include "esp_http_server.h"
#include "esp_log.h"
#include "esp_mac.h"
#include "esp_netif.h"
#include "esp_wifi.h"
#include "library.h"
#include "lwip/sockets.h"
#include "mbedtls/sha256.h"
#include "net_api.h"
#include "ota.h"
#include "page.h"
#include "sdkconfig.h"
#include "version.h"
#include "wifi_sta.h"

static const char *TAG = "web";

static esp_netif_t *s_ap_netif;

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

static void start_wifi(void)
{
    ESP_ERROR_CHECK(esp_netif_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());
    s_ap_netif = esp_netif_create_default_wifi_ap();
    esp_netif_t *sta_netif = esp_netif_create_default_wifi_sta();
    wifi_init_config_t init = WIFI_INIT_CONFIG_DEFAULT();
    ESP_ERROR_CHECK(esp_wifi_init(&init));
    /* The driver keeps its config in RAM only; the station network is in our own NVS keys (wifi_sta.c). */
    ESP_ERROR_CHECK(esp_wifi_set_storage(WIFI_STORAGE_RAM));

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
    cfg.ap.channel = 1;            /* follows the home network's channel once the station is connected */
    cfg.ap.max_connection = 4;
    cfg.ap.authmode = WIFI_AUTH_WPA2_PSK;
    cfg.ap.pmf_cfg.required = false;

    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_APSTA));
    ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_AP, &cfg));
    bridge_state_t *s = bridge_state_lock();
    snprintf(s->net.ap_ssid, sizeof(s->net.ap_ssid), "%s", (char *)cfg.ap.ssid);
    bridge_state_unlock();

    wifi_sta_init(sta_netif);      /* before start: STA_START connects if a network is saved */
    ESP_ERROR_CHECK(esp_wifi_start());
    wifi_sta_start_mdns();

    ESP_LOGI(TAG, "WiFi soft-AP up: SSID \"%s\", password \"%s\"%s", (char *)cfg.ap.ssid,
             (char *)cfg.ap.password, olen >= 8 && olen <= 63 ? " (build-time override)" : "");
    ESP_LOGI(TAG, "status page: http://192.168.4.1/  (and http://%s.local/ once on the home network)",
             CONFIG_BRIDGE_HOSTNAME);
    memset(&cfg, 0, sizeof(cfg));
}

/* ------------------------------------------------------------ request origin */

static bool sock_ipv4(int fd, bool peer, uint8_t out[4])
{
    struct sockaddr_storage ss;
    socklen_t len = sizeof(ss);
    int rc = peer ? getpeername(fd, (struct sockaddr *)&ss, &len) : getsockname(fd, (struct sockaddr *)&ss, &len);
    if (rc != 0) return false;
    if (ss.ss_family == AF_INET) {
        const struct sockaddr_in *a = (const struct sockaddr_in *)&ss;
        return net_ipv4_from_addr((const uint8_t *)&a->sin_addr.s_addr, 4, out);
    }
#if CONFIG_LWIP_IPV6
    if (ss.ss_family == AF_INET6) {
        const struct sockaddr_in6 *a = (const struct sockaddr_in6 *)&ss;
        return net_ipv4_from_addr((const uint8_t *)&a->sin6_addr, 16, out);
    }
#endif
    return false;
}

/* Only requests that arrived on the soft-AP may change WiFi settings (net_api.h). */
static bool from_softap(httpd_req_t *req)
{
    esp_netif_ip_info_t ap;
    uint8_t local[4], peer[4];
    int fd = httpd_req_to_sockfd(req);
    if (fd < 0 || esp_netif_get_ip_info(s_ap_netif, &ap) != ESP_OK || !sock_ipv4(fd, false, local) ||
        !sock_ipv4(fd, true, peer))
        return false;
    return net_request_from_softap(local, peer, (const uint8_t *)&ap.ip.addr, (const uint8_t *)&ap.netmask.addr);
}

/* A browser sends Origin (or at least Referer) on form POSTs: refuse ones from
   other sites, e.g. a page elsewhere posting to 192.168.4.1 from a phone that
   is on the soft-AP. The bridge's own pages are http://192.168.4.1/ or, if
   the phone resolved the mDNS name over the soft-AP, http://<hostname>.local/. */
static bool own_origin(const char *v, bool referer)
{
    static const char *const OWN[] = { "http://192.168.4.1", "http://" CONFIG_BRIDGE_HOSTNAME ".local" };
    for (size_t i = 0; i < sizeof(OWN) / sizeof(OWN[0]); i++) {
        size_t n = strlen(OWN[i]);
        if (!strncmp(v, OWN[i], n) && (referer ? v[n] == '/' || v[n] == ':' : v[n] == 0 || v[n] == ':'))
            return true;
    }
    return false;
}

static bool origin_ok(httpd_req_t *req)
{
    char v[96];
    if (httpd_req_get_hdr_value_len(req, "Origin")) {
        httpd_req_get_hdr_value_str(req, "Origin", v, sizeof(v));   /* a too-long value is cut: still compared */
        return own_origin(v, false);
    }
    if (httpd_req_get_hdr_value_len(req, "Referer")) {
        httpd_req_get_hdr_value_str(req, "Referer", v, sizeof(v));
        return own_origin(v, true);
    }
    return true;   /* not a browser form post (curl and the like) */
}

/* Refusal text for the WiFi POSTs (and the scan), or NULL if the request may change settings. */
static const char *wifi_change_refused(httpd_req_t *req)
{
    if (!from_softap(req)) return "WiFi settings can only be changed from the bridge's own network.";
    if (!origin_ok(req)) return "Refused: the form was not sent from the bridge's own page.";
    return NULL;
}

/* ---------------------------------------------------------------------- CORS */

void web_cors(httpd_req_t *req)
{
    httpd_resp_set_hdr(req, "Access-Control-Allow-Origin", "*");
}

/* /api/ota (and below): no CORS, no preflight answer. */
static bool is_ota_uri(const char *uri)
{
    return !strncmp(uri, "/api/ota", 8) && (uri[8] == 0 || uri[8] == '/' || uri[8] == '?');
}

static bool is_api_uri(const char *uri)
{
    return !strncmp(uri, "/api/", 5) && !is_ota_uri(uri);
}

/* OPTIONS /api/...: the preflight a browser sends before a POST with a JSON body, or a PUT with If-Match. */
static esp_err_t api_options(httpd_req_t *req)
{
    if (!is_api_uri(req->uri)) return httpd_resp_send_err(req, HTTPD_404_NOT_FOUND, NULL);
    web_cors(req);
    httpd_resp_set_hdr(req, "Access-Control-Allow-Methods", "GET, POST, PUT, OPTIONS");
    httpd_resp_set_hdr(req, "Access-Control-Allow-Headers", "Content-Type, If-Match");
    httpd_resp_set_hdr(req, "Access-Control-Max-Age", "600");
    httpd_resp_set_status(req, "204 No Content");
    return httpd_resp_send(req, NULL, 0);
}

/* 404 / 405 under /api/ (GET on a POST-only path; an unknown /api/ path is a 405 too, as OPTIONS /api/...
   matches every path): with CORS, so the app sees the status. */
static esp_err_t api_err(httpd_req_t *req, httpd_err_code_t err)
{
    if (is_api_uri(req->uri)) web_cors(req);
    return httpd_resp_send_err(req, err, NULL);
}

/* --------------------------------------------------------------------- pages */

typedef struct {
    httpd_req_t *req;
    bool failed;
} chunk_ctx_t;

static void send_chunk(void *ctx, const char *data, size_t len)
{
    chunk_ctx_t *c = ctx;
    if (!c->failed && httpd_resp_send_chunk(c->req, data, (ssize_t)len) != ESP_OK) c->failed = true;
}

static esp_err_t end_chunks(httpd_req_t *req, chunk_ctx_t *c)
{
    if (c->failed) return ESP_FAIL;
    return httpd_resp_send_chunk(req, NULL, 0);
}

static esp_err_t root_get(httpd_req_t *req)
{
    wifi_sta_refresh();
    bridge_state_t *snap = malloc(sizeof(*snap));   /* ~8 KB: too big for the httpd stack */
    if (!snap) return httpd_resp_send_err(req, HTTPD_500_INTERNAL_SERVER_ERROR, "out of memory");
    bridge_state_snapshot(snap);
    httpd_resp_set_type(req, "text/html; charset=utf-8");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    chunk_ctx_t c = { .req = req, .failed = false };
    page_render(snap, bridge_now_ms(), send_chunk, &c);
    free(snap);
    return end_chunks(req, &c);
}

static esp_err_t wifi_page(httpd_req_t *req, const char *status, const char *msg, bool ok)
{
    net_status_t net;
    bridge_state_t *s = bridge_state_lock();
    net = s->net;
    bridge_state_unlock();
    if (status) httpd_resp_set_status(req, status);
    httpd_resp_set_type(req, "text/html; charset=utf-8");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    chunk_ctx_t c = { .req = req, .failed = false };
    page_render_wifi(&net, bridge_now_ms(), from_softap(req), msg, ok, send_chunk, &c);
    return end_chunks(req, &c);
}

static esp_err_t wifi_get(httpd_req_t *req)
{
    return wifi_page(req, NULL, NULL, false);
}

/* The WiFi page's script asks for JSON (Accept: application/json); a plain form post gets the page. */
static bool wants_json(httpd_req_t *req)
{
    char v[64];
    return httpd_req_get_hdr_value_len(req, "Accept") &&
           httpd_req_get_hdr_value_str(req, "Accept", v, sizeof(v)) != ESP_ERR_NOT_FOUND &&
           strstr(v, "application/json") != NULL;
}

static esp_err_t send_json(httpd_req_t *req, const char *status, const char *body, size_t len)
{
    if (status) httpd_resp_set_status(req, status);
    httpd_resp_set_type(req, "application/json");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    return httpd_resp_send(req, body, (ssize_t)len);
}

/* Reply to POST /wifi: the page, or {"ok":...,"result"/"error":...} for the script. */
static esp_err_t wifi_reply(httpd_req_t *req, bool json, const char *status, const char *msg, bool ok)
{
    if (!json) return wifi_page(req, status, msg, ok);
    char body[256];
    size_t n = api_result_json(body, sizeof(body), ok, msg, NULL);
    return send_json(req, status, body, n);
}

static esp_err_t wifi_post(httpd_req_t *req)
{
    bool json = wants_json(req);
    const char *refused = wifi_change_refused(req);
    if (refused) {
        ESP_LOGW(TAG, "WiFi settings change refused: %s", refused);
        return wifi_reply(req, json, "403 Forbidden", refused, false);
    }
    size_t len = req->content_len;
    if (len == 0 || len > WIFI_FORM_BODY_MAX)
        return wifi_reply(req, json, "400 Bad Request", "form too long or empty", false);
    char body[WIFI_FORM_BODY_MAX + 1];
    size_t got = 0;
    int timeouts = 0;
    while (got < len) {
        int n = httpd_req_recv(req, body + got, len - got);
        if (n == HTTPD_SOCK_ERR_TIMEOUT && ++timeouts < 3) continue;
        if (n <= 0) {
            memset(body, 0, sizeof(body));
            return ESP_FAIL;
        }
        got += (size_t)n;
    }
    body[got] = 0;

    char ssid[WIFI_SSID_MAX + 1], pass[WIFI_PSK_HEX_LEN + 1];
    wifi_form_err_t e = wifi_form_parse(body, got, ssid, pass);
    memset(body, 0, sizeof(body));
    if (e != WIFI_FORM_OK) return wifi_reply(req, json, "400 Bad Request", wifi_form_err_text(e), false);

    esp_err_t err = wifi_sta_save(ssid, pass);
    memset(pass, 0, sizeof(pass));
    if (err != ESP_OK) return wifi_reply(req, json, "500 Internal Server Error", "could not save the network", false);
    return wifi_reply(req, json, NULL, "Saved. Connecting now.", true);
}

/* GET /wifi/state: what the WiFi page shows, polled while a phone waits for a connect. */
static esp_err_t wifi_state_get(httpd_req_t *req)
{
    wifi_sta_refresh();
    net_status_t net;
    bridge_state_t *s = bridge_state_lock();
    net = s->net;
    bridge_state_unlock();
    char body[BLEJ_LINE_MAX + 1];
    size_t n = api_wifi_state_json(body, sizeof(body), &net, bridge_now_ms());
    if (!n) return httpd_resp_send_err(req, HTTPD_500_INTERNAL_SERVER_ERROR, "state too long");
    return send_json(req, NULL, body, n);
}

/* GET /wifi/scan: the last scan (soft-AP only: the list is only of use to the form there). */
static esp_err_t wifi_scan_get(httpd_req_t *req)
{
    if (!from_softap(req)) {
        static const char REFUSED[] = "{\"scan\":\"refused\",\"detail\":\"only on the bridge's own network\"}\n";
        return send_json(req, "403 Forbidden", REFUSED, sizeof(REFUSED) - 1);
    }
    char *body = malloc(WIFI_SCAN_JSON_MAX);
    if (!body) return httpd_resp_send_err(req, HTTPD_500_INTERNAL_SERVER_ERROR, "out of memory");
    size_t n = wifi_sta_scan_json(body, WIFI_SCAN_JSON_MAX);
    esp_err_t err = n ? send_json(req, NULL, body, n)
                      : httpd_resp_send_err(req, HTTPD_500_INTERNAL_SERVER_ERROR, "out of memory");
    free(body);
    return err;
}

/* POST /wifi/scan: start a scan (soft-AP and the bridge's own page only, like the forms). */
static esp_err_t wifi_scan_post(httpd_req_t *req)
{
    char body[160];
    const char *refused = wifi_change_refused(req);
    if (refused) {
        size_t n = (size_t)snprintf(body, sizeof(body), "{\"scan\":\"refused\",\"detail\":\"%s\"}\n", refused);
        return send_json(req, "403 Forbidden", body, n);
    }
    esp_err_t err = wifi_sta_scan_start();
    if (err == ESP_OK) {
        static const char OK[] = "{\"scan\":\"running\"}\n";
        return send_json(req, "202 Accepted", OK, sizeof(OK) - 1);
    }
    if (err == ESP_ERR_INVALID_STATE) {
        static const char BUSY[] = "{\"scan\":\"busy\",\"detail\":\"the bridge is connecting to a network\"}\n";
        return send_json(req, "409 Conflict", BUSY, sizeof(BUSY) - 1);
    }
    size_t n = (size_t)snprintf(body, sizeof(body), "{\"scan\":\"failed\",\"detail\":\"%s\"}\n", esp_err_to_name(err));
    return send_json(req, "500 Internal Server Error", body, n);
}

static esp_err_t wifi_forget_post(httpd_req_t *req)
{
    const char *refused = wifi_change_refused(req);
    if (refused) {
        ESP_LOGW(TAG, "WiFi forget refused: %s", refused);
        return wifi_page(req, "403 Forbidden", refused, false);
    }
    esp_err_t err = wifi_sta_forget();
    return wifi_page(req, NULL, err == ESP_OK ? "Network forgotten." : "Forgotten, but erasing it from flash failed.",
                     err == ESP_OK);
}

/* ----------------------------------------------------------------------- API */

typedef struct {
    bridge_state_t *snap;
    char *line;
} api_buf_t;

static bool api_alloc(api_buf_t *b)
{
    b->snap = malloc(sizeof(*b->snap));
    b->line = malloc(BLEJ_LINE_MAX + 1);
    if (b->snap && b->line) return true;
    free(b->snap);
    free(b->line);
    return false;
}

static void api_free(api_buf_t *b)
{
    free(b->snap);
    free(b->line);
}

static esp_err_t api_status_get(httpd_req_t *req)
{
    web_cors(req);
    wifi_sta_refresh();
    api_buf_t b;
    if (!api_alloc(&b)) return httpd_resp_send_err(req, HTTPD_500_INTERNAL_SERVER_ERROR, "out of memory");
    bridge_state_snapshot(b.snap);
    httpd_resp_set_type(req, "application/x-ndjson");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    chunk_ctx_t c = { .req = req, .failed = false };
    const esp_app_desc_t *app = esp_app_get_description();
    api_status_lines(b.snap, bridge_now_ms(), app->project_name, bridge_version(), bridge_device_id(), b.line,
                     BLEJ_LINE_MAX + 1, send_chunk, &c);
    api_free(&b);
    return end_chunks(req, &c);
}

static esp_err_t api_frames_get(httpd_req_t *req)
{
    web_cors(req);
    api_buf_t b;
    if (!api_alloc(&b)) return httpd_resp_send_err(req, HTTPD_500_INTERNAL_SERVER_ERROR, "out of memory");
    bridge_state_snapshot(b.snap);
    httpd_resp_set_type(req, "application/x-ndjson");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    chunk_ctx_t c = { .req = req, .failed = false };
    api_frames_lines(b.snap, b.line, BLEJ_LINE_MAX + 1, send_chunk, &c);
    api_free(&b);
    return end_chunks(req, &c);
}

/* GET /api/scripts: the script store (read from the remote at connect and on {"cmd":"scripts"}). */
static size_t fetch_events(void *ctx, int slot, cobra_script_event_t *out, size_t max)
{
    (void)ctx;
    size_t n = 0;
    cobra_script_events_t *ev = script_store_lock();   /* copy one script under the lock, send without it */
    if (slot >= 0 && slot < COBRA_SCRIPTS_MAX && ev->e[slot]) {
        n = ev->n[slot] < max ? ev->n[slot] : max;
        memcpy(out, ev->e[slot], n * sizeof(*out));
    }
    script_store_unlock();
    return n;
}

static esp_err_t api_scripts_get(httpd_req_t *req)
{
    web_cors(req);
    api_buf_t b;
    if (!api_alloc(&b)) return httpd_resp_send_err(req, HTTPD_500_INTERNAL_SERVER_ERROR, "out of memory");
    bridge_state_snapshot(b.snap);
    size_t most = 1;   /* the buffer holds the longest script only (up to 200 x 68 bytes) */
    for (unsigned i = 0; i < b.snap->scripts.n && i < COBRA_SCRIPTS_MAX; i++)
        if (b.snap->scripts.s[i].stored > most) most = b.snap->scripts.s[i].stored;
    if (most > COBRA_SCRIPT_EVENTS_MAX) most = COBRA_SCRIPT_EVENTS_MAX;
    cobra_script_event_t *buf = malloc(sizeof(cobra_script_event_t) * most);
    if (!buf) {
        api_free(&b);
        return httpd_resp_send_err(req, HTTPD_500_INTERNAL_SERVER_ERROR, "out of memory");
    }
    httpd_resp_set_type(req, "application/x-ndjson");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    chunk_ctx_t c = { .req = req, .failed = false };
    api_scripts_lines(b.snap, fetch_events, NULL, buf, most, b.line, BLEJ_LINE_MAX + 1,
                      send_chunk, &c);
    free(buf);
    api_free(&b);
    return end_chunks(req, &c);
}

/* ------------------------------------------------------------ bench control */

#if CONFIG_BRIDGE_CONTROL_SETTINGS || CONFIG_BRIDGE_CONTROL_FIRING || CONFIG_BRIDGE_CONTROL_MAINT
static esp_err_t control_reply(httpd_req_t *req, const char *status, const api_ctl_reply_t *r)
{
    char body[512];
    size_t n = api_control_json(body, sizeof(body), r);
    httpd_resp_set_status(req, status);
    httpd_resp_set_type(req, "application/json");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    web_cors(req);
    return httpd_resp_send(req, body, (ssize_t)n);
}

/* A request refused before it reached the USB task: log it and reply. */
static esp_err_t control_refuse(httpd_req_t *req, const uint8_t src[4], const char *status, const char *cmd_text,
                                const char *cmd, const char *code, const char *detail)
{
    char result[128];
    snprintf(result, sizeof(result), "%s: %s", code, detail);
    ctl_record(src, cmd_text, false, result, "");
    api_ctl_reply_t r = { .ok = false, .code = code, .detail = detail, .cmd = cmd };
    return control_reply(req, status, &r);
}

static esp_err_t control_send_post(httpd_req_t *req)
{
    uint8_t src[4] = { 0 };
    int fd = httpd_req_to_sockfd(req);
    if (fd >= 0) sock_ipv4(fd, true, src);

    size_t len = req->content_len;
    if (len == 0 || len > CTL_BODY_MAX)
        return control_refuse(req, src, "400 Bad Request", "(unparsed)", NULL, ctl_parse_code(CTL_PARSE_TOO_LONG),
                              len ? "request body too long" : "empty request body");
    char body[CTL_BODY_MAX + 1];
    size_t got = 0;
    int timeouts = 0;
    while (got < len) {
        int n = httpd_req_recv(req, body + got, len - got);
        if (n == HTTPD_SOCK_ERR_TIMEOUT && ++timeouts < 3) continue;
        if (n <= 0) return ESP_FAIL;
        got += (size_t)n;
    }
    body[got] = 0;

    ctl_request_t cr = { 0 };
    memcpy(cr.src, src, 4);
    ctl_parse_t pe = ctl_parse(body, got, &cr.cmd);
    if (pe != CTL_PARSE_OK)
        return control_refuse(req, src, "400 Bad Request", "(unparsed)", NULL, ctl_parse_code(pe), ctl_parse_text(pe));

    char cmd_text[CTL_DESC_MAX];
    ctl_cmd_describe(&cr.cmd, cmd_text, sizeof(cmd_text));
    const char *cmd = ctl_cmd_name(cr.cmd.kind);
    unsigned auth = ctl_cmd_auth(cr.cmd.kind);
    if ((auth == COBRA_TX_AUTH_SETTINGS && !cobra_settings_enabled()) ||
        (auth == COBRA_TX_AUTH_FIRING && !cobra_firing_enabled()) ||
        (auth == COBRA_TX_AUTH_MAINT && !cobra_maint_enabled()))
        return control_refuse(req, src, "403 Forbidden", cmd_text, cmd, "disabled",
                              auth == COBRA_TX_AUTH_FIRING  ? "firing control is not built into this firmware"
                              : auth == COBRA_TX_AUTH_MAINT ? "maintenance control is not built into this firmware"
                                                            : "settings control is not built into this firmware");
    ctl_result_t res;
    ctl_slot_rc_t rc = ctl_slot_submit(&cr, &res);
    if (rc == CTL_SLOT_BUSY)
        return control_refuse(req, src, "409 Conflict", cmd_text, cmd, "busy", "another request is being sent");
    if (rc == CTL_SLOT_NOT_TAKEN)
        return control_refuse(req, src, "504 Gateway Timeout", cmd_text, cmd, "not_taken",
                              "the USB task did not take the request in time; nothing was sent");
    if (rc == CTL_SLOT_TIMEOUT) {
        api_ctl_reply_t r = { .ok = false, .code = "timeout", .cmd = cmd,
                              .detail = "no result in time; it may have been sent: see the event log" };
        return control_reply(req, "504 Gateway Timeout", &r);   /* the USB task records the outcome itself */
    }

    /* The USB task has recorded it (ctl_record) already. */
    char frame[3 * COBRA_MAX_TX + 1] = "";
    for (size_t i = 0, k = 0; i < res.frame_len && k + 4 <= sizeof(frame); i++)
        k += (size_t)snprintf(frame + k, sizeof(frame) - k, i ? " %02x" : "%02x", res.frame[i]);
    bool has_mod = ctl_cmd_has_module(cr.cmd.kind);
    api_ctl_reply_t r = {
        .ok = res.code == CTL_RES_SENT,
        .code = ctl_res_code(res.code),
        .detail = res.detail[0] ? res.detail : NULL,
        .cmd = cmd,
        .has_module = has_mod,
        .module = cr.cmd.module,
        .has_address = has_mod,
        .address = res.address,
        .address_rule = !has_mod ? NULL : res.rule == CTL_ADDR_PARENT ? "parent"
                        : res.rule == CTL_ADDR_OWN ? "own" : "not_in_table",
        .frame = frame[0] && res.sends ? frame : NULL,
        .sends = res.sends,
    };
    const char *status = res.code == CTL_RES_SENT ? "200 OK"
                         : res.code == CTL_RES_USB_DOWN ? "503 Service Unavailable"
                         : res.code == CTL_RES_TX_FAILED ? "502 Bad Gateway"
                         : res.code == CTL_RES_FIRMWARE ? "412 Precondition Failed" : "500 Internal Server Error";
    return control_reply(req, status, &r);
}
#endif

void web_start(void)
{
    start_wifi();

    httpd_config_t cfg = HTTPD_DEFAULT_CONFIG();
    cfg.stack_size = 8192;          /* ECDSA verify in POST /api/ota */
    cfg.max_uri_handlers = 28;      /* 24 used: 12 here (OPTIONS /api/... and control/send included), 3 in ota.c, 6 in
                                       drive.c, 3 in library.c */
    cfg.uri_match_fn = httpd_uri_match_wildcard;   /* for OPTIONS /api/...; the other URIs have no wildcard */
    cfg.lru_purge_enable = true;    /* a stale browser socket must not lock deploy.py out */
    cfg.recv_wait_timeout = 10;
    httpd_handle_t server = NULL;
    ESP_ERROR_CHECK(httpd_start(&server, &cfg));
    const httpd_uri_t uris[] = {
        { .uri = "/", .method = HTTP_GET, .handler = root_get },
        { .uri = "/wifi", .method = HTTP_GET, .handler = wifi_get },
        { .uri = "/wifi", .method = HTTP_POST, .handler = wifi_post },
        { .uri = "/wifi/forget", .method = HTTP_POST, .handler = wifi_forget_post },
        { .uri = "/wifi/state", .method = HTTP_GET, .handler = wifi_state_get },
        { .uri = "/wifi/scan", .method = HTTP_GET, .handler = wifi_scan_get },
        { .uri = "/wifi/scan", .method = HTTP_POST, .handler = wifi_scan_post },
        { .uri = "/api/status", .method = HTTP_GET, .handler = api_status_get },
        { .uri = "/api/frames", .method = HTTP_GET, .handler = api_frames_get },
        { .uri = "/api/scripts", .method = HTTP_GET, .handler = api_scripts_get },
        { .uri = "/api/*", .method = HTTP_OPTIONS, .handler = api_options },
#if CONFIG_BRIDGE_CONTROL_SETTINGS || CONFIG_BRIDGE_CONTROL_FIRING || CONFIG_BRIDGE_CONTROL_MAINT
        /* Not registered when all three options are off: the server answers 404. */
        { .uri = "/api/control/send", .method = HTTP_POST, .handler = control_send_post },
#endif
    };
    for (size_t i = 0; i < sizeof(uris) / sizeof(uris[0]); i++)
        ESP_ERROR_CHECK(httpd_register_uri_handler(server, &uris[i]));
    ota_register(server);           /* POST /api/ota, GET /api/version, POST /api/restart */
    drive_register(server);         /* /api/drive, /api/drive/csv, /api/drive/start, /api/drive/stop */
    library_register(server);       /* /api/library, /api/library/info */
    ESP_ERROR_CHECK(httpd_register_err_handler(server, HTTPD_404_NOT_FOUND, api_err));
    ESP_ERROR_CHECK(httpd_register_err_handler(server, HTTPD_405_METHOD_NOT_ALLOWED, api_err));
}
