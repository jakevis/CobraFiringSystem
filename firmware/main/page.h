#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "bridge_state.h"

/* Receives the page in pieces. */
typedef void (*page_write_fn)(void *ctx, const char *data, size_t len);

/* Render the read-only status page for state s at time now (ms since boot). */
void page_render(const bridge_state_t *s, uint32_t now, page_write_fn write, void *ctx);

/* The WiFi settings page (no auto-refresh). The forms are only shown when
   from_softap; msg (may be NULL) is a result line, green if msg_ok. */
void page_render_wifi(const net_status_t *n, bool from_softap, const char *msg, bool msg_ok, page_write_fn write,
                      void *ctx);
