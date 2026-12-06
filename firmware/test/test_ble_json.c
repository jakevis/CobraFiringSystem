/*
 * Host unit tests for main/ble_json.c (Bluetooth LE status link):
 *   - every message type is one line of valid JSON (checked by the small
 *     validator below) with the expected "t" and key fields;
 *   - lines stay under 512 bytes, also with a full 40-module table and
 *     worst-case values and strings;
 *   - chunking to an MTU of 23 and of 185 reassembles to the original lines;
 *   - command parsing, including junk, empty lines and over-long input.
 *     make -C firmware/test
 */
#include "ble_json.h"

#include <stdio.h>
#include <string.h>

static int fails, passes;

#define CHECK(cond) do { \
    if (cond) passes++; \
    else { fails++; printf("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond); } \
} while (0)

#include "json_check.h"

static bool has(const char *line, const char *piece)
{
    return strstr(line, piece) != NULL;
}

static void test_validator(void)
{
    const char *ok = "{\"t\":\"x\",\"a\":[1,-2,3.5e2],\"b\":null,\"c\":{\"d\":true,\"e\":\"\\u00e9\"}}\n";
    CHECK(valid_line(ok, strlen(ok)));
    CHECK(!valid_line("{\"t\":\"x\",}\n", 11));
    CHECK(!valid_line("{\"t\":\"x\"\n", 9));
    CHECK(!valid_line("{\"t\":\"x\"}", 9));                 /* no newline */
    CHECK(!valid_line("{\"t\":\"a\nb\"}\n", 12));           /* newline inside */
    CHECK(!valid_line("{\"t\":01}\n", 9));
    CHECK(!valid_line("{\"t\":\"\\q\"}\n", 11));
}

/* ------------------------------------------------------------ test state */

static bridge_state_t st;
static char line[BLEJ_LINE_MAX + 64];

static void module_rec(cobra_module_entry_t *e, uint16_t id, cobra_module_type_t type, uint32_t cont, uint32_t heard)
{
    memset(e, 0, sizeof(*e));
    e->rec.id = id;
    e->rec.type = type;
    e->rec.continuity = cont;
    e->rec.key_arm = id % 2;
    e->rec.signal_dbm = 127;   /* worst case: 7 bits */
    e->rec.channel = 65535;
    e->rec.armed = id % 3 == 0;
    e->rec.batt1 = 9;
    e->rec.batt2 = 9;
    e->rec.ematch = true;
    e->rec.volts_x10 = 240;
    e->rec.has_parent = true;
    e->rec.parent_id = (uint16_t)(id - id % 4);
    e->heard_ms = heard;
}

static void full_state(void)
{
    memset(&st, 0, sizeof(st));
    st.started = true;
    st.usb = USB_OPEN;
    st.vid = 0x2504;
    st.pid = 0x0300;
    st.opens = UINT32_MAX;
    st.open_t_ms = 3999000000u;
    st.last_rx_ms = 4000000000u;
    st.rx_frames = st.tx_frames = st.rx_junk_bytes = st.tx_refused = st.tx_errors = UINT32_MAX;
    st.watchdog_trips = UINT32_MAX;
    st.first_rx_ms = UINT32_MAX;
    snprintf(st.open_err, sizeof(st.open_err), "ESP_ERR_NOT_SUPPORTED_\"x\\");
    st.open_err_t_ms = 5;
    st.have_devinfo = true;
    st.devinfo = (cobra_devinfo_t){ .device_type = 1, .fw_major = 255, .fw_minor = 255, .fw_rev = 255, .fw_sub = '"' };
    st.have_status = true;
    st.status = (cobra_status_t){ .channel = 65535, .battery = 9, .mode = 0xFF, .test = false, .armed = true,
                                  .raw8 = { 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff }, .raw8_n = 8 };
    st.status_t_ms = 3;
    st.have_notice = true;
    st.notice = (cobra_notice_t){ 255, 255, 255, 255 };
    st.modules.n = COBRA_TABLE_MAX;
    for (unsigned i = 0; i < COBRA_TABLE_MAX; i++)
        module_rec(&st.modules.e[i], (uint16_t)(65000 + i), (cobra_module_type_t)(i % 8), 0x3FFFF, i < 20 ? 3999990000u : 0);
}

/* ---------------------------------------------------------------- messages */

#define NOW 4000000000u

static void test_messages(void)
{
    full_state();
    size_t n;

    n = blej_hello(line, sizeof(line), "cobra_bridge", "d8d8ed6-dirty", "0123456789ab", NOW, "none");
    CHECK(valid_line(line, n));
    CHECK(has(line, "{\"t\":\"hello\",\"v\":1,") && has(line, "\"fw\":\"cobra_bridge\"") &&
          has(line, "\"fw_ver\":\"d8d8ed6-dirty\",\"device\":\"0123456789ab\",\"up_ms\":") &&
          has(line, "\"read_only\":true,\"control\":\"none\"}"));
    n = blej_hello(line, sizeof(line), "cobra_bridge", "x", "0123456789ab", NOW, "settings");   /* settings control built in */
    CHECK(valid_line(line, n) && has(line, "\"read_only\":false,\"control\":\"settings\"}"));
    n = blej_hello(line, sizeof(line), "cobra_bridge", "x", "0123456789ab", NOW, "settings,firing");   /* both classes */
    CHECK(valid_line(line, n) && has(line, "\"read_only\":false,\"control\":\"settings,firing\"}"));
    control_status_t cw = { .enabled = true, .settings = true, .firing = true };
    CHECK(!strcmp(control_word(&cw), "settings,firing"));
    cw.settings = false;
    CHECK(!strcmp(control_word(&cw), "firing"));
    cw.maint = true;
    CHECK(!strcmp(control_word(&cw), "firing,maint"));
    cw.settings = true;
    CHECK(!strcmp(control_word(&cw), "settings,firing,maint"));
    cw.settings = cw.firing = false;
    CHECK(!strcmp(control_word(&cw), "maint"));
    cw.enabled = false;
    CHECK(!strcmp(control_word(&cw), "none"));
    n = blej_hello(line, sizeof(line), "a\"b\\c\x01\xff", NULL, NULL, 0, NULL);   /* escaped, sanitised, NULL ok */
    CHECK(valid_line(line, n));
    CHECK(has(line, "\"fw\":\"a\\\"b\\\\c??\"") && has(line, "\"fw_ver\":\"\",\"device\":null,"));

    n = blej_bridge(line, sizeof(line), &st, NOW, false);
    CHECK(valid_line(line, n));
    CHECK(has(line, "{\"t\":\"bridge\",\"up_ms\":4000000000,\"usb\":\"open\",\"vid\":\"2504\",\"pid\":\"0300\""));
    CHECK(has(line, "\"led\":\"modules_stale\"") && has(line, "\"led_words\":\"green, off-blink"));
    CHECK(has(line, "\"rx\":4294967295") && has(line, "\"modules\":40,\"stale\":20"));
    CHECK(has(line, "\"opens\":4294967295,\"first_rx_ms\":4294967295,"));
    CHECK(has(line, "\"open_err\":\"ESP_ERR_NOT_SUPPORTED_\\\"x\\\\\""));
    size_t full = n;
    n = blej_bridge(line, sizeof(line), &st, NOW, true);
    CHECK(valid_line(line, n) && n < full && !has(line, "up_ms") && !has(line, "\"rx\":") && !has(line, "ago"));
    /* cmp form does not change with time or traffic; the full one does */
    char a[BLEJ_LINE_MAX + 1];
    size_t na = blej_bridge(a, sizeof(a), &st, NOW, true);
    st.rx_frames = 7;
    n = blej_bridge(line, sizeof(line), &st, NOW + 100, true);
    CHECK(n == na && !memcmp(a, line, n));
    st.usb = USB_WAITING;
    n = blej_bridge(line, sizeof(line), &st, NOW, true);
    CHECK(!(n == na && !memcmp(a, line, n)));
    st.usb = USB_OPEN;

    n = blej_remote(line, sizeof(line), &st, NOW, false);
    CHECK(valid_line(line, n));
    CHECK(has(line, "{\"t\":\"remote\",\"type\":1,\"type_name\":\"18R2\",\"fw\":\"255.255.255\\\"\""));
    CHECK(has(line, "\"channel\":65535,\"mode\":\"ARMED\",\"mode_raw\":255,\"battery\":9,"
                    "\"status_hex\":\"ff ff ff ff ff ff ff ff\",\"status_age_ms\":"));
    CHECK(has(line, "\"hb\":{\"device\":255,\"module\":255,\"fired\":255,\"extra\":255}"));
    n = blej_remote(line, sizeof(line), &st, NOW, true);
    CHECK(valid_line(line, n) && !has(line, "status_age_ms"));
    st.have_devinfo = st.have_status = st.have_notice = false;
    n = blej_remote(line, sizeof(line), &st, NOW, false);
    CHECK(valid_line(line, n) && has(line, "\"fw\":null") && has(line, "\"battery\":null") && has(line, "\"hb\":null"));
    CHECK(has(line, "\"status_hex\":null"));
    st.have_status = true;
    st.status.raw8_n = 2;   /* a short 0x41: only the bytes it had */
    st.status.raw8[0] = 0x01, st.status.raw8[1] = 0x65;
    n = blej_remote(line, sizeof(line), &st, NOW, false);
    CHECK(valid_line(line, n) && has(line, "\"status_hex\":\"01 65\""));
    st.have_status = false;
    st.have_devinfo = true;
    st.devinfo.fw_sub = 0;   /* NUL sub-version just ends the string */
    n = blej_remote(line, sizeof(line), &st, NOW, false);
    CHECK(valid_line(line, n) && has(line, "\"fw\":\"255.255.255\""));

    size_t longest = 0;
    for (unsigned i = 0; i < COBRA_TABLE_MAX; i++) {
        n = blej_module(line, sizeof(line), &st.modules.e[i], NOW, false);
        CHECK(valid_line(line, n));
        if (n > longest) longest = n;
    }
    CHECK(longest > 0 && longest < 400);
    n = blej_module(line, sizeof(line), &st.modules.e[1], NOW, false);   /* 36M, bank B */
    CHECK(has(line, "{\"t\":\"module\",\"id\":65001,\"type\":\"36M\",\"bank\":\"B\",\"channel\":65535"));
    CHECK(has(line, "\"batt\":[9,9],\"signal_dbm\":-127,\"igniter\":\"eMatch\",\"volts\":24.0"));
    CHECK(has(line, "\"key\":\"ARM\",\"armed\":true,\"cont\":[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18]"));
    CHECK(has(line, "\"heard_ms\":10000,\"stale\":false}"));
    n = blej_module(line, sizeof(line), &st.modules.e[30], NOW, false);
    CHECK(has(line, "\"stale\":true"));
    {
        cobra_module_entry_t e;
        module_rec(&e, 5, COBRA_MOD_18M, (1u << 0) | (1u << 17), 100);
        e.rec.volts_x10 = 148;
        e.rec.ematch = false;
        n = blej_module(line, sizeof(line), &e, 200, false);
        CHECK(valid_line(line, n) && has(line, "\"bank\":null") && has(line, "\"cont\":[1,18]") &&
              has(line, "\"volts\":14.8") && has(line, "\"igniter\":\"clip-on\""));
        e.rec.continuity = 0;
        n = blej_module(line, sizeof(line), &e, 200, true);
        CHECK(valid_line(line, n) && has(line, "\"cont\":[]") && !has(line, "heard_ms"));
    }

    n = blej_modules_end(line, sizeof(line), &st.modules);
    CHECK(valid_line(line, n) && has(line, "{\"t\":\"modules_end\",\"n\":40,\"ids\":[65000,65001,") &&
          has(line, ",65039]}"));
    {
        cobra_module_table_t empty = { 0 };
        n = blej_modules_end(line, sizeof(line), &empty);
        CHECK(valid_line(line, n) && has(line, "\"n\":0,\"ids\":[]"));
    }

    frame_log_t f = { .t_ms = UINT32_MAX, .tx = true, .len = 255 };
    for (unsigned k = 0; k < LOG_FRAME_BYTES; k++) f.bytes[k] = (uint8_t)(0xA0 + k);
    n = blej_frame(line, sizeof(line), &f);
    CHECK(valid_line(line, n) && has(line, "{\"t\":\"frame\",\"t_ms\":4294967295,\"dir\":\"tx\",\"len\":255,\"hex\":\"a0a1a2")
          && has(line, "\"cut\":true}"));
    frame_log_t g = { .t_ms = 12, .tx = false, .len = 2, .bytes = { 0x61, 0x61 } };
    n = blej_frame(line, sizeof(line), &g);
    CHECK(valid_line(line, n) && has(line, "\"dir\":\"rx\",\"len\":2,\"hex\":\"6161\",\"cut\":false}"));
    n = blej_frames_end(line, sizeof(line), 50);
    CHECK(valid_line(line, n) && has(line, "{\"t\":\"frames_end\",\"n\":50}"));

    usb_dev_entry_t d = { .addr = 3, .vid = 0x2504, .pid = 0x0300, .dev_class = 2, .speed = 1, .parent_addr = 1,
                          .parent_port = 4, .n_if = 2, .if_class = { 2, 10 } };
    snprintf(d.manufacturer, sizeof(d.manufacturer), "COBRA FIRING SYSTEMS");
    snprintf(d.product, sizeof(d.product), "COBRA 18R2");
    n = blej_usbdev(line, sizeof(line), &d);
    CHECK(valid_line(line, n) && has(line, "{\"t\":\"usbdev\",\"addr\":3,\"vid\":\"2504\",\"pid\":\"0300\",\"class\":2,"
                                           "\"speed\":\"full\",\"parent\":1,\"port\":4,\"ifaces\":[2,10],\"n_if\":2,"
                                           "\"mfr\":\"COBRA FIRING SYSTEMS\",\"product\":\"COBRA 18R2\",\"cobra\":true}"));
    /* worst case strings: every character needs escaping */
    memset(d.manufacturer, '"', sizeof(d.manufacturer) - 1);
    d.manufacturer[sizeof(d.manufacturer) - 1] = 0;
    memset(d.product, '\\', sizeof(d.product) - 1);
    d.product[sizeof(d.product) - 1] = 0;
    d.parent_addr = 0xFF;
    d.n_if = 200;
    n = blej_usbdev(line, sizeof(line), &d);
    CHECK(valid_line(line, n) && has(line, "\"parent\":null") && has(line, "\"n_if\":200") && n < 300);
    usb_dev_entry_t bad = { .addr = 9 };
    snprintf(bad.err, sizeof(bad.err), "ESP_ERR_INVALID_STATE");
    n = blej_usbdev(line, sizeof(line), &bad);
    CHECK(valid_line(line, n) && has(line, "{\"t\":\"usbdev\",\"addr\":9,\"err\":\"ESP_ERR_INVALID_STATE\"}"));

    n = blej_pong(line, sizeof(line), 1234);
    CHECK(valid_line(line, n) && has(line, "{\"t\":\"pong\",\"up_ms\":1234}"));
    n = blej_error(line, sizeof(line), "unknown command", "rm -rf \"/\"\x07");
    CHECK(valid_line(line, n) && has(line, "{\"t\":\"error\",\"msg\":\"unknown command\",\"cmd\":\"rm -rf \\\"/\\\"?\"}"));
    n = blej_error(line, sizeof(line), "x", NULL);
    CHECK(valid_line(line, n) && !has(line, "cmd"));

    /* Too small a buffer: 0 and an empty string, never a cut line */
    char small[16];
    CHECK(blej_bridge(small, sizeof(small), &st, NOW, false) == 0 && small[0] == 0);
    CHECK(blej_pong(small, 0, 1) == 0);
}

/* Script progress (0x46): never seen, running, finished, gone quiet; worst case length. */
static void test_show(void)
{
    static const uint8_t P1[] = { 0x46, 0x13, 0x01, 0x01, 0x00, 0x00, 0x01, 0xe3, 0x00, 0x00, 0x03, 0x00, 0x00, 0x00,
                                  0x00, 0x00, 0x05, 0x57, 0x9e };
    static const uint8_t P5[] = { 0x46, 0x13, 0x01, 0x01, 0x00, 0x00, 0x02, 0x5b, 0x00, 0xff, 0xff, 0x00, 0x00, 0x00,
                                  0x00, 0xff, 0xff, 0x5f, 0x13 };
    show_status_t sh;
    memset(&sh, 0, sizeof(sh));
    size_t n = blej_show(line, sizeof(line), &sh, NOW, false);
    CHECK(valid_line(line, n) && !strcmp(line, "{\"t\":\"show\",\"running\":false,\"script\":null,\"elapsed_cs\":null,"
                                               "\"next_event\":null,\"age_ms\":null,\"count\":0,\"raw\":null}\n"));

    sh.count = 48;
    sh.t_ms = NOW - 40;
    sh.raw_n = sizeof P1;
    memcpy(sh.raw, P1, sizeof P1);
    sh.decoded = cobra_decode_progress(P1, sizeof P1, &sh.p);
    sh.have_script = true;
    sh.script = 0;
    n = blej_show(line, sizeof(line), &sh, NOW, false);
    CHECK(valid_line(line, n) && !strcmp(line, "{\"t\":\"show\",\"running\":true,\"script\":0,\"elapsed_cs\":483,"
                                               "\"next_event\":3,\"age_ms\":40,\"count\":48,"
                                               "\"raw\":\"46 13 01 01 00 00 01 e3 00 00 03 00 00 00 00 00 05 57 9e\"}\n"));
    n = blej_show(line, sizeof(line), &sh, NOW, true);   /* change detection: no age, no count */
    CHECK(valid_line(line, n) && !has(line, "age_ms") && !has(line, "count") && has(line, "\"elapsed_cs\":483,"));

    memcpy(sh.raw, P5, sizeof P5);
    sh.decoded = cobra_decode_progress(P5, sizeof P5, &sh.p);
    n = blej_show(line, sizeof(line), &sh, NOW, false);
    CHECK(valid_line(line, n) && has(line, "\"running\":true,") && has(line, "\"elapsed_cs\":603,\"next_event\":null,"));
    n = blej_show(line, sizeof(line), &sh, sh.t_ms + SHOW_RUNNING_MS, false);   /* quiet for 1 s: not running */
    CHECK(valid_line(line, n) && has(line, "\"running\":false,") && has(line, "\"age_ms\":1000,"));
    n = blej_show(line, sizeof(line), &sh, sh.t_ms + SHOW_RUNNING_MS - 1, false);
    CHECK(valid_line(line, n) && has(line, "\"running\":true,"));

    /* Not decoded (short frame), longest raw, largest numbers. */
    sh.decoded = false;
    n = blej_show(line, sizeof(line), &sh, NOW, false);
    CHECK(valid_line(line, n) && has(line, "\"elapsed_cs\":null,\"next_event\":null,"));
    sh.decoded = true;
    sh.p.elapsed_cs = 0xFFFFFFFFu;
    sh.p.next_event = 0xFFFE;
    sh.count = 0xFFFFFFFFu;
    sh.script = 255;
    sh.raw_n = 255;
    memset(sh.raw, 0xff, sizeof(sh.raw));
    n = blej_show(line, sizeof(line), &sh, NOW, false);
    CHECK(valid_line(line, n) && n < 256 && has(line, "\"next_event\":65534,") && has(line, "\"script\":255,"));
}

static void test_fired_and_scripts(void)
{
    size_t n;
    cobra_fired_entry_t e = { .channel = 2, .fired = 1u | 1u << 17, .last = 1u, .heard_ms = NOW - 1500 };
    n = blej_fired(line, sizeof(line), &e, NOW, false);
    CHECK(valid_line(line, n) && !strcmp(line, "{\"t\":\"fired\",\"channel\":2,\"fired\":[1,18],\"last\":[1],"
                                               "\"heard_ms\":1500}\n"));
    n = blej_fired(line, sizeof(line), &e, NOW, true);
    CHECK(valid_line(line, n) && !strcmp(line, "{\"t\":\"fired\",\"channel\":2,\"fired\":[1,18],\"last\":[1]}\n"));
    e.fired = e.last = 0;
    n = blej_fired(line, sizeof(line), &e, NOW, true);
    CHECK(valid_line(line, n) && has(line, "\"fired\":[],\"last\":[]"));

    /* Worst-case script line: every string full of characters that need escaping, 10 groups. */
    cobra_script_info_t si;
    memset(&si, 0, sizeof(si));
    si.hdr.id = 254;
    si.hdr.button1 = 17;
    si.hdr.button2 = -128;
    si.hdr.trig_channel = 65535;
    si.hdr.events = 65535;
    si.hdr.length_cs = 0xFFFFFFFFu;
    si.hdr.step = true;
    memset(si.hdr.name, '"', sizeof(si.hdr.name) - 1);
    si.n_groups = COBRA_SCRIPT_GROUPS;
    for (unsigned g = 0; g < COBRA_SCRIPT_GROUPS; g++) memset(si.group[g], '\\', COBRA_GROUP_NAME_MAX - 1);
    si.stored = 200;
    si.events_truncated = true;
    n = blej_script(line, sizeof(line), &si);
    CHECK(valid_line(line, n) && n < BLEJ_LINE_MAX);
    CHECK(has(line, "{\"t\":\"script\",\"id\":254,") && has(line, "\"button\":18,") &&
          has(line, "\"stored\":200,\"events_truncated\":true,\"events_lost\":false"));
    si.events_lost = true;
    n = blej_script(line, sizeof(line), &si);
    CHECK(valid_line(line, n) && n < BLEJ_LINE_MAX && has(line, "\"events_lost\":true"));
    si.events_lost = false;
    si.hdr.button1 = -1;
    si.n_groups = 0;
    n = blej_script(line, sizeof(line), &si);
    CHECK(valid_line(line, n) && has(line, "\"button\":null,") && has(line, "\"groups\":[]}"));

    cobra_script_event_t ev;
    memset(&ev, 0, sizeof(ev));
    ev.script = 254, ev.index = 59999, ev.time_cs = 0xFFFFFFFFu, ev.channel = 65535, ev.cues = 0xFFFFFFFFu;
    ev.group = 255, ev.row = 65535;
    memset(ev.desc, '"', sizeof(ev.desc) - 1);
    n = blej_event(line, sizeof(line), &ev);
    CHECK(valid_line(line, n) && n < BLEJ_LINE_MAX && has(line, "\"cues\":[1,2,3,"));

    /* Remote line: "script" object only when the 0x41 shows a started / running script. */
    full_state();
    st.have_status = true;
    st.status.mode = 0x01;
    n = blej_remote(line, sizeof(line), &st, NOW, false);
    CHECK(valid_line(line, n) && has(line, "\"script\":null}"));
    st.status.mode = 0x21;
    st.status.raw8_n = 8;
    st.status.raw8[0] = 1, st.status.raw8[1] = 2, st.status.raw8[2] = 0x05, st.status.raw8[3] = 0x00;
    n = blej_remote(line, sizeof(line), &st, NOW, false);
    CHECK(valid_line(line, n) && has(line, "\"mode_raw\":33,") && has(line, "\"status_hex\":\"01 02 05 00") &&
          has(line, "\"script\":{\"started\":false,\"running\":true,\"awaiting_timecode\":false,"
                    "\"awaiting_deadman\":false,\"alt1\":1,\"alt2\":2,\"event_index\":5}}"));
}

/* Every line of a full snapshot with 40 modules, as ble_link.c sends it, stays under 512. */
/* fired_session / fired_cues: content, cmp form, and the worst case stays under the line limit. */
static void test_fired_session(void)
{
    static bridge_state_t s;
    char line[BLEJ_LINE_MAX + 1];
    memset(&s, 0, sizeof(s));
    snprintf(s.shots_cleared, sizeof(s.shots_cleared), "remote reconnected");
    size_t n = blej_fired_session(line, sizeof(line), &s, 500, false);
    CHECK(valid_line(line, n) && has(line, "{\"t\":\"fired_session\",\"channels\":0,\"cues\":0,\"refused\":0,"
                                          "\"cleared\":\"remote reconnected\",\"cleared_ago_ms\":500}"));
    n = blej_fired_session(line, sizeof(line), &s, 500, true);
    CHECK(valid_line(line, n) && !has(line, "cleared_ago_ms"));
    /* Worst case: channel 65535, all 18 cues, the longest ages, mixed sources, all pending, uint32 limits. */
    cobra_shot_ch_t c;
    memset(&c, 0, sizeof(c));
    c.channel = 65535;
    c.mask = (1u << 18) - 1;
    c.read_ms = 1;
    for (unsigned k = 0; k < 18; k++) {
        c.t_ms[k] = 1;
        c.src[k] = (uint8_t)(1 + k % 3);
    }
    n = blej_fired_cues(line, sizeof(line), &c, 0, false);   /* ages wrap to 4294967295 */
    CHECK(valid_line(line, n) && n < BLEJ_LINE_MAX && has(line, "\"pending\":[1,2,3,") && has(line, "4294967295"));
    s.shots.n = 1;
    s.shots.refused = 4294967295u;
    s.shots.ch[0] = c;
    snprintf(s.shots_cleared, sizeof(s.shots_cleared), "%s", "xxxxxxxxxxxxxxxxxxxxxxx");
    n = blej_fired_session(line, sizeof(line), &s, 0, false);
    CHECK(valid_line(line, n) && n < BLEJ_LINE_MAX && has(line, "\"cues\":18"));
    /* cmp: no ages; a confirmed cue is not pending. */
    c.channel = 2;
    c.mask = 1u << 9;
    c.confirmed = 1u << 9;
    c.src[9] = COBRA_SHOT_APP;
    n = blej_fired_cues(line, sizeof(line), &c, 0, true);
    CHECK(valid_line(line, n) && !strcmp(line, "{\"t\":\"fired_cues\",\"channel\":2,\"cues\":[10],\"app\":[10],"
                                              "\"remote\":[],\"script\":[],\"pending\":[]}\n"));
}

static void test_full_snapshot_sizes(void)
{
    full_state();
    st.usb_dev_n = USB_DEVS_MAX;
    for (unsigned i = 0; i < USB_DEVS_MAX; i++) {
        usb_dev_entry_t *d = &st.usb_devs[i];
        d->addr = (uint8_t)(i + 1);
        d->vid = 0xFFFF;
        d->pid = 0xFFFF;
        d->dev_class = 0xFF;
        d->n_if = USB_DEV_IFACES;
        memset(d->if_class, 0xFF, sizeof(d->if_class));
        memset(d->manufacturer, '"', sizeof(d->manufacturer) - 1);
        memset(d->product, '\\', sizeof(d->product) - 1);
    }
    size_t n, worst = 0;
    unsigned lines = 0;
#define ONE(expr) do { n = (expr); CHECK(valid_line(line, n)); if (n > worst) worst = n; lines++; } while (0)
    ONE(blej_hello(line, sizeof(line), "cobra_bridge_with_a_long_name_xx", "v1.2.3-45-gabcdef0-dirty-and-more", "0123456789ab", NOW,
                   "settings"));
    ONE(blej_bridge(line, sizeof(line), &st, NOW, false));
    ONE(blej_remote(line, sizeof(line), &st, NOW, false));
    for (unsigned i = 0; i < st.usb_dev_n; i++) ONE(blej_usbdev(line, sizeof(line), &st.usb_devs[i]));
    for (unsigned i = 0; i < st.modules.n; i++) ONE(blej_module(line, sizeof(line), &st.modules.e[i], NOW, false));
    ONE(blej_modules_end(line, sizeof(line), &st.modules));
#undef ONE
    CHECK(lines == 1 + 1 + 1 + USB_DEVS_MAX + COBRA_TABLE_MAX + 1);
    CHECK(worst < BLEJ_LINE_MAX);
    printf("full snapshot: %u lines, longest %zu bytes\n", lines, worst);
}

/* ------------------------------------------------------------------ chunks */

typedef struct {
    char buf[65536];
    size_t len;
    unsigned chunks;
    size_t max_chunk;
    bool mixed;           /* a chunk held bytes of two lines */
    int stop_after;       /* return false after this many chunks (-1 = never) */
} rx_t;

static bool collect(void *ctx, const char *data, size_t len)
{
    rx_t *r = ctx;
    if (r->stop_after >= 0 && (int)r->chunks >= r->stop_after) return false;
    r->chunks++;
    if (len > r->max_chunk) r->max_chunk = len;
    const char *nl = memchr(data, '\n', len);
    if (nl && nl != data + len - 1) r->mixed = true;
    memcpy(r->buf + r->len, data, len);
    r->len += len;
    return true;
}

static void test_chunks(void)
{
    CHECK(blej_chunk_size(23) == 20);
    CHECK(blej_chunk_size(185) == 182);
    CHECK(blej_chunk_size(0) == 20);
    CHECK(blej_chunk_size(517) == 514);

    full_state();
    static char lines[64][BLEJ_LINE_MAX + 1];
    size_t lens[64];
    unsigned nl = 0;
    lens[nl] = blej_hello(lines[nl], sizeof(lines[0]), "cobra_bridge", "x", "0123456789ab", 5, "none"); nl++;
    lens[nl] = blej_bridge(lines[nl], sizeof(lines[0]), &st, NOW, false); nl++;
    lens[nl] = blej_remote(lines[nl], sizeof(lines[0]), &st, NOW, false); nl++;
    for (unsigned i = 0; i < 40; i++, nl++) lens[nl] = blej_module(lines[nl], sizeof(lines[0]), &st.modules.e[i], NOW, false);
    lens[nl] = blej_modules_end(lines[nl], sizeof(lines[0]), &st.modules); nl++;
    lens[nl] = blej_pong(lines[nl], sizeof(lines[0]), 1); nl++;   /* a short one: fits one chunk */

    const uint16_t mtus[] = { 23, 185 };
    for (unsigned m = 0; m < 2; m++) {
        static rx_t r;
        memset(&r, 0, sizeof(r));
        r.stop_after = -1;
        size_t total = 0;
        unsigned expect_chunks = 0;
        for (unsigned i = 0; i < nl; i++) {
            CHECK(lens[i] > 0);
            CHECK(blej_chunk_line(lines[i], lens[i], mtus[m], collect, &r));
            total += lens[i];
            expect_chunks += (unsigned)((lens[i] + blej_chunk_size(mtus[m]) - 1) / blej_chunk_size(mtus[m]));
        }
        CHECK(r.len == total);
        CHECK(r.chunks == expect_chunks);
        CHECK(r.max_chunk == blej_chunk_size(mtus[m]));
        CHECK(!r.mixed);
        /* Reassemble: split the received stream on '\n' and compare line by line. */
        unsigned got = 0;
        size_t start = 0;
        for (size_t i = 0; i < r.len; i++) {
            if (r.buf[i] != '\n') continue;
            size_t n = i + 1 - start;
            CHECK(got < nl && n == lens[got] && !memcmp(r.buf + start, lines[got], n));
            got++;
            start = i + 1;
        }
        CHECK(got == nl && start == r.len);
    }

    /* The sender gives up mid-line: chunk_line reports it */
    static rx_t r;
    memset(&r, 0, sizeof(r));
    r.stop_after = 2;
    CHECK(!blej_chunk_line(lines[1], lens[1], 23, collect, &r));
    CHECK(r.chunks == 2 && r.len == 40);
    /* Empty line: nothing sent */
    memset(&r, 0, sizeof(r));
    r.stop_after = -1;
    CHECK(blej_chunk_line("", 0, 23, collect, &r) && r.chunks == 0);
}

/* ---------------------------------------------------------------- commands */

typedef struct {
    blej_cmd_t cmd[32];
    char text[32][BLEJ_CMD_MAX + 1];
    unsigned n;
} cmds_t;

static void on_cmd(void *ctx, blej_cmd_t cmd, const char *text, size_t len)
{
    cmds_t *c = ctx;
    if (c->n >= 32) return;
    c->cmd[c->n] = cmd;
    memcpy(c->text[c->n], text, len);
    c->text[c->n][len] = 0;
    c->n++;
}

static void feed(blej_cmd_reader_t *r, cmds_t *c, const char *s)
{
    blej_cmd_feed(r, (const uint8_t *)s, strlen(s), on_cmd, c);
}

static void test_commands(void)
{
    CHECK(blej_cmd_parse("snapshot", 8) == BLEJ_CMD_SNAPSHOT);
    CHECK(blej_cmd_parse("frames", 6) == BLEJ_CMD_FRAMES);
    CHECK(blej_cmd_parse("ping", 4) == BLEJ_CMD_PING);
    CHECK(blej_cmd_parse("  ping\r", 7) == BLEJ_CMD_PING);
    CHECK(blej_cmd_parse("\tsnapshot  ", 11) == BLEJ_CMD_SNAPSHOT);
    CHECK(blej_cmd_parse("PING", 4) == BLEJ_CMD_UNKNOWN);
    CHECK(blej_cmd_parse("pin", 3) == BLEJ_CMD_UNKNOWN);
    CHECK(blej_cmd_parse("pingg", 5) == BLEJ_CMD_UNKNOWN);
    CHECK(blej_cmd_parse("ping x", 6) == BLEJ_CMD_UNKNOWN);
    CHECK(blej_cmd_parse("fire 1", 6) == BLEJ_CMD_UNKNOWN);
    CHECK(blej_cmd_parse("ping\0", 5) == BLEJ_CMD_UNKNOWN);
    CHECK(blej_cmd_parse("", 0) == BLEJ_CMD_UNKNOWN);

    blej_cmd_reader_t r;
    cmds_t c;
    memset(&c, 0, sizeof(c));
    blej_cmd_reader_init(&r);

    /* Several in one write, CRLF, blank lines ignored */
    feed(&r, &c, "ping\nsnapshot\r\n\n  \r\nframes\n");
    CHECK(c.n == 3 && c.cmd[0] == BLEJ_CMD_PING && c.cmd[1] == BLEJ_CMD_SNAPSHOT && c.cmd[2] == BLEJ_CMD_FRAMES);

    /* Split across writes (20-byte writes at MTU 23), byte by byte */
    memset(&c, 0, sizeof(c));
    const char *s = "snapshot\n";
    for (const char *p = s; *p; p++) blej_cmd_feed(&r, (const uint8_t *)p, 1, on_cmd, &c);
    CHECK(c.n == 1 && c.cmd[0] == BLEJ_CMD_SNAPSHOT);

    /* No newline yet: nothing */
    memset(&c, 0, sizeof(c));
    feed(&r, &c, "ping");
    CHECK(c.n == 0);
    feed(&r, &c, "\n");
    CHECK(c.n == 1 && c.cmd[0] == BLEJ_CMD_PING);

    /* Junk: binary bytes, an unknown word */
    memset(&c, 0, sizeof(c));
    const uint8_t junk[] = { 0xff, 0x00, 0x01, 'p', 'i', 'n', 'g', '\n', 'a', 'r', 'm', '\n' };
    blej_cmd_feed(&r, junk, sizeof(junk), on_cmd, &c);
    CHECK(c.n == 2 && c.cmd[0] == BLEJ_CMD_UNKNOWN && c.cmd[1] == BLEJ_CMD_UNKNOWN && !strcmp(c.text[1], "arm"));
    /* The error line built from junk text is still valid JSON */
    size_t n = blej_error(line, sizeof(line), "unknown command", c.text[0]);
    CHECK(valid_line(line, n));

    /* Over-long: reported once as TOO_LONG, the rest dropped up to its newline, then back to normal */
    memset(&c, 0, sizeof(c));
    char longline[300];
    memset(longline, 'x', sizeof(longline) - 1);
    longline[sizeof(longline) - 1] = 0;
    feed(&r, &c, longline);
    CHECK(c.n == 0);
    feed(&r, &c, longline);
    feed(&r, &c, "ping\nping\n");   /* the first "ping" is the tail of the long line */
    CHECK(c.n == 2 && c.cmd[0] == BLEJ_CMD_TOO_LONG && c.cmd[1] == BLEJ_CMD_PING);
    CHECK(strlen(c.text[0]) == BLEJ_CMD_MAX);
    n = blej_error(line, sizeof(line), "command too long", c.text[0]);
    CHECK(valid_line(line, n));

    /* Exactly BLEJ_CMD_MAX is accepted as a line (unknown); one more is too long */
    memset(&c, 0, sizeof(c));
    char edge[BLEJ_CMD_MAX + 3];
    memset(edge, 'a', BLEJ_CMD_MAX);
    edge[BLEJ_CMD_MAX] = '\n';
    edge[BLEJ_CMD_MAX + 1] = 0;
    feed(&r, &c, edge);
    memset(edge, 'a', BLEJ_CMD_MAX + 1);
    edge[BLEJ_CMD_MAX + 1] = '\n';
    edge[BLEJ_CMD_MAX + 2] = 0;
    feed(&r, &c, edge);
    CHECK(c.n == 2 && c.cmd[0] == BLEJ_CMD_UNKNOWN && c.cmd[1] == BLEJ_CMD_TOO_LONG);

    /* Reset drops a partial line */
    memset(&c, 0, sizeof(c));
    feed(&r, &c, "sna");
    blej_cmd_reader_init(&r);
    feed(&r, &c, "ping\n");
    CHECK(c.n == 1 && c.cmd[0] == BLEJ_CMD_PING);
}

static void test_hash(void)
{
    CHECK(blej_hash("", 0) == 2166136261u);
    CHECK(blej_hash("a", 1) == 0xe40c292cu);   /* FNV-1a reference value */
    CHECK(blej_hash("ab", 2) != blej_hash("ba", 2));
}

int main(void)
{
    test_validator();
    test_messages();
    test_full_snapshot_sizes();
    test_fired_and_scripts();
    test_fired_session();
    test_show();
    test_chunks();
    test_commands();
    test_hash();
    printf("test_ble_json: %d passed, %d failed\n", passes, fails);
    return fails ? 1 : 0;
}
