/*
 * The scene library: one JSON document (inventory, scenes, shows) that the
 * phone app and tools/scenes.py read and write over WiFi. The bridge checks
 * only that it is valid JSON with "v":1 at the top; it does not interpret it.
 * See docs/scene-library.md and firmware/README.md, "Scene library".
 *
 *   GET /api/library        the stored document, ETag: "<rev>"
 *   PUT /api/library        replace it; If-Match: "<rev>" required
 *   GET /api/library/info   {"rev":N,"bytes":N,"max_bytes":N}
 *
 * Stored in flash in the tail of the OTA app slots, below the drive-mode CSV
 * store (library.c). Nothing here sends anything to the 18R2.
 */
#pragma once

#include "esp_http_server.h"

/* Register the /api/library handlers (web.c calls it in both modes; PUT is refused in drive mode). */
void library_register(httpd_handle_t server);
