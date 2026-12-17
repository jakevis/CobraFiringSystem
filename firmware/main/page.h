#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "bridge_state.h"

/* Receives the page in pieces. */
typedef void (*page_write_fn)(void *ctx, const char *data, size_t len);

/* Render the read-only status page for state s at time now (ms since boot). */
void page_render(const bridge_state_t *s, uint32_t now, page_write_fn write, void *ctx);

/* The WiFi page at time now: the station's state (kept up to date by its script from /wifi/state);
   the network scan and the forms only when from_softap. msg (may be NULL) is a result line, green if
   msg_ok (after a form post without the script). */
void page_render_wifi(const net_status_t *n, uint32_t now, bool from_softap, const char *msg, bool msg_ok,
                      page_write_fn write, void *ctx);
