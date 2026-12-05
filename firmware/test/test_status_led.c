/*
 * Host unit tests for main/status_led_logic.c: every LED state, its colour,
 * the blink timing, and reading the inputs from the shared state.
 *     make -C firmware/test
 */
#include "status_led_logic.h"

#include <stdio.h>
#include <string.h>

static int fails, passes;

#define CHECK(cond) do { \
    if (cond) passes++; \
    else { fails++; printf("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond); } \
} while (0)

#define L LED_LEVEL

static bool is(led_rgb_t c, unsigned r, unsigned g, unsigned b)
{
    return c.r == r && c.g == g && c.b == b;
}

static led_inputs_t answering(void)
{
    led_inputs_t in = { .started = true, .usb_open = true, .ms_since_frame = 100, .modules = 2, .stale = 0 };
    return in;
}

static void test_starting(void)
{
    led_inputs_t in = answering();
    in.started = false;                       /* wins over everything else */
    CHECK(led_classify(&in) == LED_STARTING);
    for (uint32_t t = 0; t < 4000; t += 50) CHECK(is(led_colour(&in, t), 0, 0, L));
    in.usb_open = false;
    CHECK(led_classify(&in) == LED_STARTING);
}

static void test_no_remote(void)
{
    led_inputs_t in = answering();
    in.usb_open = false;                      /* also while the watchdog re-opens */
    CHECK(led_classify(&in) == LED_NO_REMOTE);
    in.ms_since_frame = LED_NO_FRAME;
    in.modules = 0;
    CHECK(led_classify(&in) == LED_NO_REMOTE);

    /* 0.5 s on, 0.5 s off */
    CHECK(is(led_colour(&in, 0), L, 0, 0));
    CHECK(is(led_colour(&in, 499), L, 0, 0));
    CHECK(is(led_colour(&in, 500), 0, 0, 0));
    CHECK(is(led_colour(&in, 999), 0, 0, 0));
    CHECK(is(led_colour(&in, 1000), L, 0, 0));
    CHECK(is(led_colour(&in, 123456), L, 0, 0));   /* 456 into the period */
    CHECK(is(led_colour(&in, 123756), 0, 0, 0));
    /* at 10 Hz: 5 samples on, 5 off */
    int on = 0;
    for (uint32_t t = 0; t < 1000; t += 100) on += led_colour(&in, t).r != 0;
    CHECK(on == 5);
}

static void test_not_answering(void)
{
    led_inputs_t in = answering();
    in.ms_since_frame = LED_NO_FRAME;         /* open, nothing yet */
    CHECK(led_classify(&in) == LED_NOT_ANSWERING);
    CHECK(is(led_colour(&in, 0), L, L, 0));
    CHECK(is(led_colour(&in, 700), L, L, 0));
    in.ms_since_frame = LED_ANSWER_MS + 1;    /* last frame older than 3 s */
    CHECK(led_classify(&in) == LED_NOT_ANSWERING);
    in.ms_since_frame = 60000;
    in.modules = 0;
    CHECK(led_classify(&in) == LED_NOT_ANSWERING);
    in.ms_since_frame = LED_ANSWER_MS;        /* exactly 3 s still counts as answering */
    in.modules = 2;
    CHECK(led_classify(&in) == LED_ANSWERING);
    in.ms_since_frame = 0;
    CHECK(led_classify(&in) == LED_ANSWERING);
}

static void test_answering(void)
{
    led_inputs_t in = answering();
    CHECK(led_classify(&in) == LED_ANSWERING);
    for (uint32_t t = 0; t < 7000; t += 50) CHECK(is(led_colour(&in, t), 0, L, 0));
}

static void test_modules_stale(void)
{
    led_inputs_t in = answering();
    in.stale = 1;
    CHECK(led_classify(&in) == LED_MODULES_STALE);
    in.stale = 2;
    CHECK(led_classify(&in) == LED_MODULES_STALE);
    in.stale = 0;
    in.modules = 0;                           /* empty table */
    CHECK(led_classify(&in) == LED_MODULES_STALE);

    /* green, off for the first 200 ms of every 3 s */
    CHECK(is(led_colour(&in, 0), 0, 0, 0));
    CHECK(is(led_colour(&in, 199), 0, 0, 0));
    CHECK(is(led_colour(&in, 200), 0, L, 0));
    CHECK(is(led_colour(&in, 2999), 0, L, 0));
    CHECK(is(led_colour(&in, 3000), 0, 0, 0));
    CHECK(is(led_colour(&in, 3200), 0, L, 0));
    /* at 10 Hz over 9 s: 2 dark samples per 3 s */
    int off = 0;
    for (uint32_t t = 0; t < 9000; t += 100) off += led_colour(&in, t).g == 0;
    CHECK(off == 6);
}

static void test_words(void)
{
    CHECK(strcmp(led_state_words(LED_ANSWERING), "green (remote answering)") == 0);
    CHECK(strncmp(led_state_words(LED_STARTING), "blue", 4) == 0);
    CHECK(strncmp(led_state_words(LED_NO_REMOTE), "red", 3) == 0);
    CHECK(strncmp(led_state_words(LED_NOT_ANSWERING), "yellow", 6) == 0);
    CHECK(strncmp(led_state_words(LED_MODULES_STALE), "green, off-blink", 16) == 0);
    CHECK(strcmp(led_state_words(LED_STATE_COUNT), "?") == 0);
}

static void add_module(bridge_state_t *s, uint16_t id, uint32_t heard)
{
    cobra_module_t m;
    memset(&m, 0, sizeof m);
    m.id = id;
    CHECK(cobra_table_merge(&s->modules, &m, heard));
}

static void test_from_state(void)
{
    static bridge_state_t s;
    memset(&s, 0, sizeof s);
    led_inputs_t in;

    led_inputs_from_state(&s, 1000, &in);     /* boot */
    CHECK(led_classify(&in) == LED_STARTING);

    s.started = true;
    s.usb = USB_WAITING;
    led_inputs_from_state(&s, 2000, &in);
    CHECK(led_classify(&in) == LED_NO_REMOTE);
    s.usb = USB_REENUMERATING;
    led_inputs_from_state(&s, 2000, &in);
    CHECK(led_classify(&in) == LED_NO_REMOTE);

    /* Opened at 10 s; a frame from the previous connection (at 9 s) does not count. */
    s.usb = USB_OPEN;
    s.open_t_ms = 10000;
    s.last_rx_ms = 9000;
    led_inputs_from_state(&s, 10500, &in);
    CHECK(in.ms_since_frame == LED_NO_FRAME);
    CHECK(led_classify(&in) == LED_NOT_ANSWERING);

    s.last_rx_ms = 10200;                     /* first frame, no modules yet */
    led_inputs_from_state(&s, 10500, &in);
    CHECK(in.ms_since_frame == 300);
    CHECK(led_classify(&in) == LED_MODULES_STALE);

    add_module(&s, 0, 15000);
    add_module(&s, 1, 15000);
    led_inputs_from_state(&s, 15100, &in);    /* last frame 4.9 s ago */
    CHECK(led_classify(&in) == LED_NOT_ANSWERING);
    s.last_rx_ms = 15000;
    led_inputs_from_state(&s, 15100, &in);
    CHECK(in.modules == 2 && in.stale == 0);
    CHECK(led_classify(&in) == LED_ANSWERING);

    /* Module 1 not heard for 30 s while frames keep coming. */
    add_module(&s, 0, 45000);
    s.last_rx_ms = 45000;
    led_inputs_from_state(&s, 45000, &in);
    CHECK(in.stale == 1);
    CHECK(led_classify(&in) == LED_MODULES_STALE);
}

static void test_drive(void)
{
    led_inputs_t in;
    memset(&in, 0, sizeof in);
    in.usb_open = true;
    in.started = true;
    in.drive = 1;
    CHECK(led_classify(&in) == LED_DRIVE_WAITING);
    /* blue for the first second of every 2 s, white for the second */
    CHECK(is(led_colour(&in, 0), 0, 0, L));
    CHECK(is(led_colour(&in, 999), 0, 0, L));
    CHECK(is(led_colour(&in, 1000), L, L, L));
    CHECK(is(led_colour(&in, 1999), L, L, L));
    CHECK(is(led_colour(&in, 2000), 0, 0, L));
    in.drive = 2;
    CHECK(led_classify(&in) == LED_DRIVE_READ);
    CHECK(is(led_colour(&in, 0), L, L, L));
    CHECK(is(led_colour(&in, 1500), L, L, L));
    /* drive mode wins over "starting" */
    in.started = false;
    CHECK(led_classify(&in) == LED_DRIVE_READ);
    CHECK(strncmp(led_state_words(LED_DRIVE_WAITING), "blue/white", 10) == 0);
    CHECK(strncmp(led_state_words(LED_DRIVE_READ), "white", 5) == 0);

    static bridge_state_t s;
    memset(&s, 0, sizeof s);
    s.started = true;
    s.drive.active = true;
    led_inputs_from_state(&s, 1000, &in);
    CHECK(in.drive == 1 && led_classify(&in) == LED_DRIVE_WAITING);
    s.drive.file_read = true;
    led_inputs_from_state(&s, 1000, &in);
    CHECK(in.drive == 2 && led_classify(&in) == LED_DRIVE_READ);
}

int main(void)
{
    test_starting();
    test_no_remote();
    test_not_answering();
    test_answering();
    test_modules_stale();
    test_words();
    test_from_state();
    test_drive();

    printf("status LED: %d checks, %d failed\n", passes + fails, fails);
    printf("%s\n", fails ? "FAILED" : "ALL PASSED");
    return fails ? 1 : 0;
}
