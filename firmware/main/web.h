#pragma once

/* Start WiFi (soft-AP always, home network if saved), mDNS, and the HTTP
   server: status page, WiFi settings, read-only API and signed OTA (web.c). */
void web_start(void);
