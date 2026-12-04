#pragma once

#include <stddef.h>
#include <stdint.h>

#include "bridge_state.h"

/* Receives the page in pieces. */
typedef void (*page_write_fn)(void *ctx, const char *data, size_t len);

/* Render the read-only status page for state s at time now (ms since boot). */
void page_render(const bridge_state_t *s, uint32_t now, page_write_fn write, void *ctx);
