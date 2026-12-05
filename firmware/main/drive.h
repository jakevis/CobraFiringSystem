/*
 * Drive mode: the bridge presents itself as a USB drive holding one file,
 * cobra.csv, so the 18R2 can load scripts from it at power-on. See
 * firmware/README.md, "Drive mode".
 *
 * The bridge enters drive mode only at boot, from a one-shot arm record in
 * NVS that POST /api/drive/start writes. The record is erased (and the erase
 * committed) before anything else happens, so whatever goes wrong in drive
 * mode (crash, power loss, brown-out) the next boot is the normal bridge. It
 * leaves drive mode by restarting: on POST /api/drive/stop, after its
 * timeout, or once the host has read the whole file and gone away.
 *
 * In drive mode the USB host stack, the 18R2 session and Bluetooth are not
 * started. WiFi, the HTTP API and OTA are.
 *
 * The CSV is stored in flash, in the last 256 KB of an OTA app slot beyond
 * the end of the image in it (the partition table cannot change over OTA, so
 * there is no partition of its own). Nothing here sends anything to the 18R2.
 */
#pragma once

#include <stdbool.h>

#include "esp_http_server.h"

/* Call once, right after nvs_flash_init() and bridge_state_init(). Takes and erases the arm record.
   True: this is a drive-mode boot; call drive_mode_run(). */
bool drive_boot_take(void);

/* Runs drive mode (LED, USB drive, WiFi and HTTP, timeouts). Never returns. */
void drive_mode_run(void) __attribute__((noreturn));

/* Register the /api/drive... handlers (web.c calls it in both modes). */
void drive_register(httpd_handle_t server);
