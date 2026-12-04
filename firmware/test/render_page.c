/*
 * Renders the diagnostics page on the host from the verified session frames,
 * for reviewing the layout without hardware:
 *     make -C firmware/test page      -> firmware/test/build/page.html
 * The state is filled by the same decoders the firmware uses; timestamps and
 * counters are made up.
 */
#include <stdio.h>
#include <string.h>

#include "page.h"

static bridge_state_t st;

static void frame(uint32_t t, bool tx, const uint8_t *f, size_t n)
{
    frame_log_t *e = &st.frames[st.frame_head];
    e->t_ms = t;
    e->tx = tx;
    e->len = (uint8_t)n;
    memcpy(e->bytes, f, n < LOG_FRAME_BYTES ? n : LOG_FRAME_BYTES);
    st.frame_head = (st.frame_head + 1) % LOG_FRAMES;
    if (st.frame_count < LOG_FRAMES) st.frame_count++;
}

static void event(uint32_t t, const char *text)
{
    event_log_t *e = &st.events[st.event_head];
    e->t_ms = t;
    snprintf(e->text, sizeof(e->text), "%s", text);
    st.event_head = (st.event_head + 1) % LOG_EVENTS;
    if (st.event_count < LOG_EVENTS) st.event_count++;
}

static void write_file(void *ctx, const char *d, size_t n)
{
    fwrite(d, 1, n, ctx);
}

#define F(t, tx, ...) do { static const uint8_t b[] = { __VA_ARGS__ }; frame(t, tx, b, sizeof b); \
                           if (!(tx)) last = b, lastn = sizeof b; } while (0)

int main(int argc, char **argv)
{
    const uint8_t *last = NULL;
    size_t lastn = 0;
    uint8_t devinfo[19] = { 0x61,0x13,0x01,0x01,0x01,0x06,0x01,0x09,0x72,0,0,0,0x03,0,0,0,0,0,0 };
    devinfo[18] = cobra_checksum(devinfo, 18);

    event(2100, "opened 2504:0300");
    F(2400, true, 0x61, 0x61);
    frame(2402, false, devinfo, sizeof devinfo);
    cobra_decode_devinfo(devinfo, sizeof devinfo, &st.devinfo);
    st.have_devinfo = true;
    F(2700, true, 0x31,0x01,0x01,0x00,0x33);
    F(3000, true, 0x66, 0x66);
    F(3001, false, 0x41,0x10,0x01,0x01,0x00,0x00,0x09,0x01,0x00,0x00,0x00,0x00,0x01,0x00,0x65,0xc3);
    st.have_status = cobra_decode_status(last, lastn, &st.status);
    st.status_t_ms = 3001;
    F(3300, true, 0x60, 0x60);
    F(3600, true, 0x6c,0xff,0xff,0x6a);
    F(3601, false, 0x45,0x13,0x01,0x01,0xff,0xfe,0,0,0,0,0,0,0,0,0,0xff,0xff,0xa4,0xf9);
    F(3900, true, 0x6c,0xff,0xfe,0x69);
    F(3901, false, 0x45,0x13,0x01,0x01,0x00,0x00,0x80,0x00,0x00,0x07,0x00,0x00,0x99,0x0a,0x00,0x00,0x00,0xa4,0x28);
    cobra_decode_module(last, lastn, &st.modules[st.n_modules++]);
    F(4200, true, 0x6c,0x00,0x00,0x6c);
    F(4201, false, 0x45,0x13,0x01,0x01,0x00,0x01,0x80,0x00,0x40,0x07,0x00,0x01,0x99,0x0a,0x00,0x00,0x00,0xa4,0x6a);
    cobra_decode_module(last, lastn, &st.modules[st.n_modules++]);
    F(4500, true, 0x6c,0x00,0x01,0x6d);
    F(4501, false, 0x45,0x13,0x01,0x01,0x00,0x02,0x00,0x00,0x40,0x16,0x00,0x02,0x88,0x0a,0x00,0x00,0x02,0xa4,0xec);
    cobra_decode_module(last, lastn, &st.modules[st.n_modules++]);
    F(4800, true, 0x6c,0x00,0x02,0x6e);
    F(4801, false, 0x45,0x13,0x01,0x01,0xff,0xff,0,0,0,0,0,0,0,0,0,0xff,0xff,0xa4,0xfa);
    st.modules_t_ms = 4801;
    F(5100, false, 0x30,0x09,0x01,0x01,0x00,0x00,0x00,0x20,0x5b);
    st.have_notice = cobra_decode_notice(last, lastn, &st.notice);
    event(1500000, "watchdog: no valid frame for 5 s; closing and re-opening");
    event(1500400, "opened 2504:0300");

    st.usb = USB_OPEN;
    st.vid = 0x2504;
    st.pid = 0x0300;
    st.opens = 2;
    st.rx_frames = 1534; st.tx_frames = 41; st.rx_by_type_notice = 1520; st.rx_by_type_status = 3;
    st.rx_by_type_module = 10; st.rx_by_type_devinfo = 1; st.watchdog_trips = 1;
    st.last_rx_ms = 1530100;

    FILE *f = fopen(argc > 1 ? argv[1] : "page.html", "w");
    if (!f) return 1;
    page_render(&st, 1530900, write_file, f);
    fclose(f);
    return 0;
}
