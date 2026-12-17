/*
 * WiFi station on the home LAN, alongside the soft-AP (APSTA mode), and mDNS.
 * See firmware/README.md, "WiFi setup".
 *
 * The credentials are entered on the WiFi page's form (soft-AP only),
 * kept in NVS (namespace "sta"), and never logged or sent back: the page and
 * the API show the SSID and whether a password is set, nothing more.
 */
#pragma once

#include <stddef.h>

#include "esp_err.h"
#include "esp_netif.h"

/* After esp_wifi_init() and before esp_wifi_start(): hostname, saved network, event handlers. */
void wifi_sta_init(esp_netif_t *sta_netif);

/* After esp_wifi_start(): mDNS (<hostname>.local, _http._tcp on port 80). */
void wifi_sta_start_mdns(void);

/* Save a network (pass "" = open network) and connect to it now. */
esp_err_t wifi_sta_save(const char *ssid, const char *pass);

/* Forget the saved network and disconnect. */
esp_err_t wifi_sta_forget(void);

/* Read the current RSSI into bridge_state (call before showing it). */
void wifi_sta_refresh(void);

/*
 * Start a network scan for the WiFi page (soft-AP only; web.c checks). Returns ESP_OK if a scan is
 * running (started now or already), ESP_ERR_INVALID_STATE while the station is connecting (try again
 * in a few seconds), or another error. The result is read with wifi_sta_scan_json.
 */
esp_err_t wifi_sta_scan_start(void);

/* The last scan as JSON (net_api.h, api_wifi_scan_json). out needs WIFI_SCAN_JSON_MAX bytes.
   Returns the length, 0 on no memory. */
size_t wifi_sta_scan_json(char *out, size_t cap);
