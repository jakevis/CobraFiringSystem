#include "status_led_logic.h"

typedef enum { SOLID, SLOW_BLINK, OFF_BLINK, ALT_WHITE } led_pattern_t;

/* The meanings, in one place. Colours are on/off per channel, lit at LED_LEVEL. */
static const struct {
    uint8_t r, g, b;
    led_pattern_t pattern;
    const char *words;
} LED_TABLE[LED_STATE_COUNT] = {
    [LED_STARTING]      = { 0, 0, 1, SOLID,      "blue (starting up)" },
    [LED_NO_REMOTE]     = { 1, 0, 0, SLOW_BLINK, "red, slow blink (no remote on USB)" },
    [LED_NOT_ANSWERING] = { 1, 1, 0, SOLID,      "yellow (USB open, remote not answering)" },
    [LED_ANSWERING]     = { 0, 1, 0, SOLID,      "green (remote answering)" },
    [LED_MODULES_STALE] = { 0, 1, 0, OFF_BLINK,
                            "green, off-blink every 3 s (remote answering; no modules listed or a module not heard for 30 s)" },
    [LED_DRIVE_WAITING] = { 0, 0, 1, ALT_WHITE,
                            "blue/white alternating (drive mode: waiting for the host to read cobra.csv)" },
    [LED_DRIVE_READ]    = { 1, 1, 1, SOLID,      "white (drive mode: the host has read all of cobra.csv)" },
};

led_state_t led_classify(const led_inputs_t *in)
{
    if (in->drive == 1) return LED_DRIVE_WAITING;
    if (in->drive >= 2) return LED_DRIVE_READ;
    if (!in->started) return LED_STARTING;
    if (!in->usb_open) return LED_NO_REMOTE;
    if (in->ms_since_frame == LED_NO_FRAME || in->ms_since_frame > LED_ANSWER_MS) return LED_NOT_ANSWERING;
    if (in->modules == 0 || in->stale > 0) return LED_MODULES_STALE;
    return LED_ANSWERING;
}

led_rgb_t led_colour(const led_inputs_t *in, uint32_t now_ms)
{
    led_state_t st = led_classify(in);
    bool lit = true;
    switch (LED_TABLE[st].pattern) {
    case SOLID:      break;
    case SLOW_BLINK: lit = now_ms % LED_SLOW_BLINK_MS < LED_SLOW_BLINK_MS / 2; break;
    case OFF_BLINK:  lit = now_ms % LED_OFF_BLINK_EVERY >= LED_OFF_BLINK_MS; break;
    case ALT_WHITE:
        if (now_ms % LED_ALT_MS >= LED_ALT_MS / 2) {   /* second half: white */
            led_rgb_t w = { LED_LEVEL, LED_LEVEL, LED_LEVEL };
            return w;
        }
        break;
    }
    led_rgb_t c = { 0, 0, 0 };
    if (lit) {
        c.r = (uint8_t)(LED_TABLE[st].r * LED_LEVEL);
        c.g = (uint8_t)(LED_TABLE[st].g * LED_LEVEL);
        c.b = (uint8_t)(LED_TABLE[st].b * LED_LEVEL);
    }
    return c;
}

const char *led_state_words(led_state_t st)
{
    return st < LED_STATE_COUNT ? LED_TABLE[st].words : "?";
}

void led_inputs_from_state(const bridge_state_t *s, uint32_t now_ms, led_inputs_t *in)
{
    in->drive = s->drive.active ? (s->drive.file_read ? 2 : 1) : 0;
    in->started = s->started;
    in->usb_open = s->usb == USB_OPEN;
    /* last_rx_ms runs across connections; only a frame since this open counts. */
    bool fresh = in->usb_open && s->last_rx_ms != 0 && (int32_t)(s->last_rx_ms - s->open_t_ms) >= 0;
    in->ms_since_frame = fresh ? now_ms - s->last_rx_ms : LED_NO_FRAME;
    in->modules = s->modules.n;
    in->stale = cobra_table_stale_count(&s->modules, now_ms);
}
