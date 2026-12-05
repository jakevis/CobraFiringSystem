/*
 * Signed over-the-air updates and app rollback. See firmware/README.md,
 * "Over-the-air updates".
 *
 *   POST /api/ota      raw firmware.bin body (Content-Length required), with
 *                      header X-Signature: 128 hex digits, the ECDSA P-256
 *                      signature (r || s) of SHA-256(body). Streamed into the
 *                      other OTA slot; the boot partition is switched only
 *                      after the image validates AND the signature checks out
 *                      against the public key compiled into this firmware.
 *   GET  /api/version  running version, partition, verification state.
 *
 * Nothing here can transmit to the remote. ota.c includes usb_bridge.h only
 * for usb_bridge_shutdown() before the reboot (DTR/RTS off, close, port off).
 */
#pragma once

#include "esp_http_server.h"

/* Fill bridge_state.fw and, if this is a new image pending verification,
   start the task that marks it valid after 20 s of running with the web
   server and USB host up (or rolls back if they never come up). Call early,
   right after bridge_state_init(). */
void ota_start(void);

/* Register POST /api/ota and GET /api/version. */
void ota_register(httpd_handle_t server);
