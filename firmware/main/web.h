#pragma once

#include "esp_http_server.h"

/* Start WiFi (soft-AP always, home network if saved), mDNS, and the HTTP
   server: status page, WiFi settings, read-only API and signed OTA (web.c). */
void web_start(void);

/* Access-Control-Allow-Origin: * on an /api/... response (not /api/ota), so a
   browser build of the phone app can read it. Call before sending. */
void web_cors(httpd_req_t *req);
