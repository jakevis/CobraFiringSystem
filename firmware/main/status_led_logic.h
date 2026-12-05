/*
 * Status LED: what colour the on-board WS2812 shows, as a pure function of the
 * bridge state. No ESP-IDF dependency, so it is host-tested
 * (firmware/test/test_status_led.c). The driver side is status_led.c.
 *
 * The LED says only whether the remote is on USB and answering. It says
 * NOTHING about armed/safe state; never read it that way.
 */
#pragma once

#include <stdbool.h>
#include <stdint.h>

#include "bridge_state.h"

#define LED_LEVEL            24u     /* brightness of a lit channel, of 255 */
#define LED_ANSWER_MS        3000u   /* a valid frame within this long: remote answering */
#define LED_SLOW_BLINK_MS    1000u   /* red: period, on for the first half */
#define LED_OFF_BLINK_EVERY  3000u   /* green with stale modules: period ... */
#define LED_OFF_BLINK_MS     200u    /* ... of which this long at the start is off */
#define LED_ALT_MS           2000u   /* drive mode: period of the blue / white alternation */
#define LED_NO_FRAME         UINT32_MAX   /* ms_since_frame: no valid frame since the device was opened */

typedef enum {
    LED_STARTING,        /* blue, solid */
    LED_NO_REMOTE,       /* red, slow blink */
    LED_NOT_ANSWERING,   /* yellow, solid */
    LED_ANSWERING,       /* green, solid */
    LED_MODULES_STALE,   /* green, short off-blink every 3 s */
    LED_DRIVE_WAITING,   /* drive mode: blue and white, 1 s each, alternating */
    LED_DRIVE_READ,      /* drive mode, the host has read all of cobra.csv: white, solid */
    LED_STATE_COUNT,
} led_state_t;

typedef struct {
    uint8_t r, g, b;
} led_rgb_t;

typedef struct {
    uint8_t drive;             /* 0 normal bridge, 1 drive mode, 2 drive mode and the file was read */
    bool started;              /* WiFi soft-AP and USB host are up */
    bool usb_open;             /* a CDC-ACM device is open */
    uint32_t ms_since_frame;   /* since the last valid frame on this connection, LED_NO_FRAME if none */
    unsigned modules;          /* entries in the module table */
    unsigned stale;            /* of those, not heard for COBRA_MODULE_STALE_MS */
} led_inputs_t;

/* Which state the inputs are in. */
led_state_t led_classify(const led_inputs_t *in);

/* The colour to show at time now_ms (ms since boot; drives the blinking). */
led_rgb_t led_colour(const led_inputs_t *in, uint32_t now_ms);

/* The state as words for the status page, e.g. "green (remote answering)". */
const char *led_state_words(led_state_t st);

/* Fill inputs from the shared state. Call with the state locked (or on a snapshot). */
void led_inputs_from_state(const bridge_state_t *s, uint32_t now_ms, led_inputs_t *in);
