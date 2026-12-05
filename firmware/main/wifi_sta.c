/*
 * WiFi station + mDNS. See wifi_sta.h. Never logs the password; the SSID is
 * logged (it is shown on the page anyway).
 */
#include "wifi_sta.h"

#include <stdatomic.h>
#include <stdio.h>
#include <string.h>

#include "bridge_state.h"
#include "esp_event.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "mdns.h"
#include "net_api.h"
#include "nvs.h"
#include "sdkconfig.h"

static const char *TAG = "sta";

#define NVS_NS        "sta"
#define RETRY_MIN_MS  1000
#define RETRY_MAX_MS  60000

static esp_netif_t *s_netif;
static esp_timer_handle_t s_retry_timer;
static atomic_bool s_configured;

/* ------------------------------------------------------------------ state */

static void set_state(sta_state_t st)
{
    bridge_state_t *s = bridge_state_lock();
    s->net.sta = st;
    if (st != STA_CONNECTED) {
        memset(s->net.sta_ip, 0, sizeof(s->net.sta_ip));
        s->net.rssi = 0;
        memset(s->net.bssid, 0, sizeof(s->net.bssid));
        s->net.channel = 0;
    }
    bridge_state_unlock();
}

static void publish_network(const char *ssid, bool pass_set)
{
    bridge_state_t *s = bridge_state_lock();
    snprintf(s->net.sta_ssid, sizeof(s->net.sta_ssid), "%s", ssid);
    s->net.sta_pass_set = pass_set;
    s->net.retries = 0;
    s->net.last_reason = 0;
    bridge_state_unlock();
}

/* ------------------------------------------------------------------- NVS */

static bool load(char ssid[WIFI_SSID_MAX + 1], char pass[WIFI_PSK_HEX_LEN + 1])
{
    nvs_handle_t h;
    if (nvs_open(NVS_NS, NVS_READONLY, &h) != ESP_OK) return false;
    size_t sl = WIFI_SSID_MAX + 1, pl = WIFI_PSK_HEX_LEN + 1;
    bool ok = nvs_get_str(h, "ssid", ssid, &sl) == ESP_OK && nvs_get_str(h, "pass", pass, &pl) == ESP_OK &&
              ssid[0] != 0;
    nvs_close(h);
    if (!ok) {
        ssid[0] = 0;
        pass[0] = 0;
    }
    return ok;
}

static esp_err_t store(const char *ssid, const char *pass)
{
    nvs_handle_t h;
    esp_err_t err = nvs_open(NVS_NS, NVS_READWRITE, &h);
    if (err != ESP_OK) return err;
    err = nvs_set_str(h, "ssid", ssid);
    if (err == ESP_OK) err = nvs_set_str(h, "pass", pass);
    if (err == ESP_OK) err = nvs_commit(h);
    nvs_close(h);
    return err;
}

static esp_err_t erase(void)
{
    nvs_handle_t h;
    esp_err_t err = nvs_open(NVS_NS, NVS_READWRITE, &h);
    if (err != ESP_OK) return err;
    err = nvs_erase_all(h);
    if (err == ESP_OK) err = nvs_commit(h);
    nvs_close(h);
    return err;
}

static esp_err_t apply_config(const char *ssid, const char *pass)
{
    wifi_config_t cfg = { 0 };
    memcpy(cfg.sta.ssid, ssid, strnlen(ssid, sizeof(cfg.sta.ssid)));
    memcpy(cfg.sta.password, pass, strnlen(pass, sizeof(cfg.sta.password)));
    /* With a password, refuse open/WEP networks of the same name. WPA3 is still accepted. */
    cfg.sta.threshold.authmode = pass[0] ? WIFI_AUTH_WPA2_PSK : WIFI_AUTH_OPEN;
    cfg.sta.sae_pwe_h2e = WPA3_SAE_PWE_BOTH;
    cfg.sta.pmf_cfg.capable = true;
    cfg.sta.scan_method = WIFI_ALL_CHANNEL_SCAN;
    cfg.sta.sort_method = WIFI_CONNECT_AP_BY_SIGNAL;
    esp_err_t err = esp_wifi_set_config(WIFI_IF_STA, &cfg);
    memset(&cfg, 0, sizeof(cfg));
    return err;
}

/* ---------------------------------------------------------------- events */

static void connect_now(void)
{
    if (!atomic_load(&s_configured)) return;
    set_state(STA_CONNECTING);
    esp_err_t err = esp_wifi_connect();
    if (err != ESP_OK) ESP_LOGW(TAG, "connect: %s", esp_err_to_name(err));
}

static void retry_cb(void *arg)
{
    (void)arg;
    connect_now();
}

static void schedule_retry(uint8_t reason)
{
    bridge_state_t *s = bridge_state_lock();
    uint32_t n = ++s->net.retries;
    s->net.last_reason = reason;
    uint32_t delay = RETRY_MIN_MS << (n - 1 < 6 ? n - 1 : 6);
    if (delay > RETRY_MAX_MS) delay = RETRY_MAX_MS;
    s->net.retry_at_ms = bridge_now_ms() + delay;
    s->net.sta = STA_RETRY_WAIT;
    memset(s->net.sta_ip, 0, sizeof(s->net.sta_ip));
    s->net.rssi = 0;
    memset(s->net.bssid, 0, sizeof(s->net.bssid));
    s->net.channel = 0;
    bridge_state_unlock();
    ESP_LOGI(TAG, "disconnected (reason %u); attempt %lu failed, retrying in %lu s", reason, (unsigned long)n,
             (unsigned long)(delay / 1000));
    esp_timer_stop(s_retry_timer);
    esp_timer_start_once(s_retry_timer, (uint64_t)delay * 1000);
}

static void on_wifi(void *arg, esp_event_base_t base, int32_t id, void *data)
{
    (void)arg;
    (void)base;
    if (id == WIFI_EVENT_STA_START) {
        connect_now();
    } else if (id == WIFI_EVENT_STA_DISCONNECTED) {
        const wifi_event_sta_disconnected_t *d = data;
        /* ASSOC_LEAVE: we disconnected on purpose (save/forget), which connects again itself. */
        if (!atomic_load(&s_configured)) set_state(STA_NOT_CONFIGURED);
        else if (d->reason != WIFI_REASON_ASSOC_LEAVE) schedule_retry(d->reason);
    }
}

static void on_ip(void *arg, esp_event_base_t base, int32_t id, void *data)
{
    (void)arg;
    (void)base;
    if (id != IP_EVENT_STA_GOT_IP) return;
    const ip_event_got_ip_t *e = data;
    bridge_state_t *s = bridge_state_lock();
    s->net.sta = STA_CONNECTED;
    memcpy(s->net.sta_ip, &e->ip_info.ip.addr, 4);   /* lwIP keeps it in network byte order */
    s->net.retries = 0;
    bridge_state_unlock();
    wifi_sta_refresh();
    ESP_LOGI(TAG, "connected, IP " IPSTR "; http://%s.local/", IP2STR(&e->ip_info.ip), CONFIG_BRIDGE_HOSTNAME);
}

/* ------------------------------------------------------------------- API */

void wifi_sta_init(esp_netif_t *sta_netif)
{
    s_netif = sta_netif;
    const esp_timer_create_args_t targs = { .callback = retry_cb, .name = "sta_retry" };
    ESP_ERROR_CHECK(esp_timer_create(&targs, &s_retry_timer));
    ESP_ERROR_CHECK(esp_event_handler_register(WIFI_EVENT, ESP_EVENT_ANY_ID, on_wifi, NULL));
    ESP_ERROR_CHECK(esp_event_handler_register(IP_EVENT, IP_EVENT_STA_GOT_IP, on_ip, NULL));

    esp_err_t err = esp_netif_set_hostname(sta_netif, CONFIG_BRIDGE_HOSTNAME);
    if (err != ESP_OK) ESP_LOGW(TAG, "hostname: %s", esp_err_to_name(err));
    bridge_state_t *s = bridge_state_lock();
    snprintf(s->net.hostname, sizeof(s->net.hostname), "%s", CONFIG_BRIDGE_HOSTNAME);
    bridge_state_unlock();

    char ssid[WIFI_SSID_MAX + 1], pass[WIFI_PSK_HEX_LEN + 1];
    if (load(ssid, pass) && apply_config(ssid, pass) == ESP_OK) {
        atomic_store(&s_configured, true);
        publish_network(ssid, pass[0] != 0);
        set_state(STA_CONNECTING);
        ESP_LOGI(TAG, "saved network \"%s\" (%s); connecting after start", ssid, pass[0] ? "password set" : "open");
    } else {
        set_state(STA_NOT_CONFIGURED);
        ESP_LOGI(TAG, "no network saved; set one on the status page over the soft-AP");
    }
    memset(pass, 0, sizeof(pass));
}

void wifi_sta_start_mdns(void)
{
    esp_err_t err = mdns_init();
    if (err == ESP_OK) err = mdns_hostname_set(CONFIG_BRIDGE_HOSTNAME);
    if (err == ESP_OK) err = mdns_instance_name_set("COBRA bridge");
    mdns_txt_item_t txt[] = { { "path", "/" }, { "api", "/api/status" } };
    if (err == ESP_OK) err = mdns_service_add("COBRA bridge", "_http", "_tcp", 80, txt, 2);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "mDNS: %s", esp_err_to_name(err));
        return;
    }
    bridge_state_lock()->net.mdns_up = true;
    bridge_state_unlock();
    ESP_LOGI(TAG, "mDNS: %s.local, _http._tcp port 80", CONFIG_BRIDGE_HOSTNAME);
}

esp_err_t wifi_sta_save(const char *ssid, const char *pass)
{
    esp_err_t err = store(ssid, pass);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "saving the network: %s", esp_err_to_name(err));
        return err;
    }
    esp_timer_stop(s_retry_timer);
    atomic_store(&s_configured, true);
    esp_wifi_disconnect();                 /* reason ASSOC_LEAVE: no retry scheduled for it */
    err = apply_config(ssid, pass);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "applying the network: %s", esp_err_to_name(err));
        return err;
    }
    publish_network(ssid, pass[0] != 0);
    ESP_LOGI(TAG, "network \"%s\" saved (%s); connecting", ssid, pass[0] ? "password set" : "open");
    connect_now();
    return ESP_OK;
}

esp_err_t wifi_sta_forget(void)
{
    atomic_store(&s_configured, false);
    esp_timer_stop(s_retry_timer);
    esp_wifi_disconnect();
    esp_err_t err = erase();
    apply_config("", "");
    publish_network("", false);
    set_state(STA_NOT_CONFIGURED);
    ESP_LOGI(TAG, "saved network forgotten%s", err == ESP_OK ? "" : " (NVS erase failed)");
    return err;
}

void wifi_sta_refresh(void)
{
    wifi_ap_record_t ap;
    bool ok = esp_wifi_sta_get_ap_info(&ap) == ESP_OK;
    bridge_state_t *s = bridge_state_lock();
    if (s->net.sta == STA_CONNECTED && ok) {
        s->net.rssi = ap.rssi ? ap.rssi : -1;
        memcpy(s->net.bssid, ap.bssid, sizeof(s->net.bssid));
        s->net.channel = ap.primary;
    }
    bridge_state_unlock();
}
