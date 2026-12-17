/*
 * Host unit tests for main/net_api.c:
 *   - the WiFi form: URL decoding, SSID and password length/charset rules,
 *     "open network", outputs cleared on every error;
 *   - the "only from the soft-AP" check, incl. IPv4-mapped IPv6 addresses;
 *   - GET /api/status and /api/frames line order and validity, GET
 *     /api/version and the OTA result object;
 *   - the X-Signature hex parser.
 *     make -C firmware/test
 */
#include "net_api.h"

#include <stdio.h>
#include <string.h>

static int fails, passes;

#define CHECK(cond) do { \
    if (cond) passes++; \
    else { fails++; printf("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond); } \
} while (0)

#include "json_check.h"

/* ------------------------------------------------------------------ form */

static char ssid[WIFI_SSID_MAX + 1], pass[WIFI_PSK_HEX_LEN + 1];

static wifi_form_err_t form(const char *body)
{
    memset(ssid, 'X', sizeof(ssid));   /* garbage, to see that outputs are always written */
    memset(pass, 'X', sizeof(pass));
    return wifi_form_parse(body, strlen(body), ssid, pass);
}

static bool cleared(void)
{
    for (size_t i = 0; i < sizeof(ssid); i++)
        if (ssid[i]) return false;
    for (size_t i = 0; i < sizeof(pass); i++)
        if (pass[i]) return false;
    return true;
}

static void repeat(char *out, char c, size_t n)
{
    memset(out, c, n);
    out[n] = 0;
}

static void test_form(void)
{
    char body[600], a[200], b[200];

    CHECK(form("ssid=Home&password=secret12") == WIFI_FORM_OK);
    CHECK(!strcmp(ssid, "Home") && !strcmp(pass, "secret12"));

    /* Decoding: '+' is a space, %XX either case, field order free, unknown fields ignored. */
    CHECK(form("x=1&password=p%40ss+w%6frd&ssid=My+Net%2fwork%21&submit=") == WIFI_FORM_OK);
    CHECK(!strcmp(ssid, "My Net/work!") && !strcmp(pass, "p@ss word"));
    /* Last of a repeated field wins. */
    CHECK(form("ssid=a&ssid=Second&password=12345678") == WIFI_FORM_OK && !strcmp(ssid, "Second"));
    /* UTF-8 SSIDs are fine (any bytes but NUL). */
    CHECK(form("ssid=Caf%C3%A9&password=12345678") == WIFI_FORM_OK && !strcmp(ssid, "Caf\xc3\xa9"));

    /* SSID length: 1..32 bytes after decoding. */
    repeat(a, 's', 32);
    snprintf(body, sizeof(body), "ssid=%s&password=12345678", a);
    CHECK(form(body) == WIFI_FORM_OK && strlen(ssid) == 32);
    repeat(a, 's', 33);
    snprintf(body, sizeof(body), "ssid=%s&password=12345678", a);
    CHECK(form(body) == WIFI_FORM_SSID_TOO_LONG && cleared());
    /* 32 bytes encoded as 96 characters is still 32. */
    body[0] = 0;
    strcat(body, "ssid=");
    for (int i = 0; i < 32; i++) strcat(body, "%41");
    strcat(body, "&password=12345678");
    CHECK(form(body) == WIFI_FORM_OK && strlen(ssid) == 32 && ssid[0] == 'A');
    CHECK(form("ssid=&password=12345678") == WIFI_FORM_NO_SSID && cleared());
    CHECK(form("password=12345678") == WIFI_FORM_NO_SSID && cleared());
    CHECK(form("") == WIFI_FORM_NO_SSID && cleared());
    CHECK(form("ssid=a%00b&password=12345678") == WIFI_FORM_SSID_NUL && cleared());

    /* Password: 8..63 printable ASCII. */
    CHECK(form("ssid=n&password=1234567") == WIFI_FORM_PASS_TOO_SHORT && cleared());
    CHECK(form("ssid=n&password=12345678") == WIFI_FORM_OK);
    repeat(b, 'p', 63);
    snprintf(body, sizeof(body), "ssid=n&password=%s", b);
    CHECK(form(body) == WIFI_FORM_OK && strlen(pass) == 63);
    repeat(b, 'p', 64);   /* 64 characters that are not all hex */
    snprintf(body, sizeof(body), "ssid=n&password=%s", b);
    CHECK(form(body) == WIFI_FORM_PASS_TOO_LONG && cleared());
    repeat(b, 'a', 64);   /* ... or the raw PSK as 64 hex digits */
    b[10] = 'F';
    snprintf(body, sizeof(body), "ssid=n&password=%s", b);
    CHECK(form(body) == WIFI_FORM_OK && strlen(pass) == 64);
    repeat(b, 'a', 65);
    snprintf(body, sizeof(body), "ssid=n&password=%s", b);
    CHECK(form(body) == WIFI_FORM_PASS_TOO_LONG && cleared());
    repeat(b, 'a', 150);
    snprintf(body, sizeof(body), "ssid=n&password=%s", b);
    CHECK(form(body) == WIFI_FORM_PASS_TOO_LONG && cleared());
    CHECK(form("ssid=n&password=1234%0A5678") == WIFI_FORM_PASS_BAD_CHAR && cleared());
    CHECK(form("ssid=n&password=1234%005678") == WIFI_FORM_PASS_BAD_CHAR && cleared());
    CHECK(form("ssid=n&password=1234%7F5678") == WIFI_FORM_PASS_BAD_CHAR && cleared());
    CHECK(form("ssid=n&password=caf%C3%A9caf%C3%A9") == WIFI_FORM_PASS_BAD_CHAR && cleared());
    CHECK(form("ssid=n&password=with+spaces") == WIFI_FORM_OK && !strcmp(pass, "with spaces"));

    /* Open networks need the checkbox; a password with it ticked is a mistake. */
    CHECK(form("ssid=n&password=") == WIFI_FORM_PASS_MISSING && cleared());
    CHECK(form("ssid=n") == WIFI_FORM_PASS_MISSING && cleared());
    CHECK(form("ssid=n&password=&open=1") == WIFI_FORM_OK && !strcmp(ssid, "n") && pass[0] == 0);
    CHECK(form("ssid=n&open=on") == WIFI_FORM_OK && pass[0] == 0);
    CHECK(form("ssid=n&password=12345678&open=1") == WIFI_FORM_PASS_WITH_OPEN && cleared());
    CHECK(form("ssid=n&password=12345678&open=") == WIFI_FORM_OK);   /* empty value = not ticked */

    /* Bad escapes anywhere reject the whole form. */
    CHECK(form("ssid=a%G1&password=12345678") == WIFI_FORM_BAD_ENCODING && cleared());
    CHECK(form("ssid=a&password=12345678%4") == WIFI_FORM_BAD_ENCODING && cleared());
    CHECK(form("ssid=a&password=12345678%") == WIFI_FORM_BAD_ENCODING && cleared());
    CHECK(form("ssid=a&open=%zz") == WIFI_FORM_BAD_ENCODING && cleared());

    /* Not NUL-terminated input: only len bytes are read. */
    const char raw[] = "ssid=abc&password=12345678JUNK";
    CHECK(wifi_form_parse(raw, strlen(raw) - 4, ssid, pass) == WIFI_FORM_OK && !strcmp(pass, "12345678"));

    /* Every error has a message. */
    for (int e = WIFI_FORM_OK; e <= WIFI_FORM_PASS_BAD_CHAR; e++) CHECK(strlen(wifi_form_err_text((wifi_form_err_t)e)) > 3);
}

/* ------------------------------------------------------ soft-AP predicate */

static void test_softap(void)
{
    const uint8_t ap[4] = { 192, 168, 4, 1 }, mask[4] = { 255, 255, 255, 0 }, nomask[4] = { 0 };
    const uint8_t phone[4] = { 192, 168, 4, 2 }, lan_ip[4] = { 192, 168, 1, 50 }, lan_peer[4] = { 192, 168, 1, 20 };

    CHECK(net_request_from_softap(ap, phone, ap, mask));
    /* A LAN client talks to the station address: refused. */
    CHECK(!net_request_from_softap(lan_ip, lan_peer, ap, mask));
    /* A LAN host that routes 192.168.4.1 via the bridge: right destination, wrong peer subnet. */
    CHECK(!net_request_from_softap(ap, lan_peer, ap, mask));
    /* Soft-AP client sending to the station address (allowed by lwIP's weak host model): refused. */
    CHECK(!net_request_from_softap(lan_ip, phone, ap, mask));
    /* Odd peers: the AP itself, network, broadcast. */
    CHECK(!net_request_from_softap(ap, ap, ap, mask));
    CHECK(!net_request_from_softap(ap, (const uint8_t[4]){ 192, 168, 4, 0 }, ap, mask));
    CHECK(!net_request_from_softap(ap, (const uint8_t[4]){ 192, 168, 4, 255 }, ap, mask));
    /* Unknown netmask: refuse rather than accept everything. */
    CHECK(!net_request_from_softap(ap, phone, ap, nomask));

    /* Addresses as the socket API returns them. */
    uint8_t out[4];
    const uint8_t v4[4] = { 192, 168, 4, 1 };
    const uint8_t mapped[16] = { 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xFF, 0xFF, 192, 168, 4, 1 };
    const uint8_t linklocal[16] = { 0xfe, 0x80, 0, 0, 0, 0, 0, 0, 0, 0, 0xFF, 0xFF, 192, 168, 4, 1 };
    const uint8_t compat[16] = { 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 192, 168, 4, 1 };
    CHECK(net_ipv4_from_addr(v4, 4, out) && !memcmp(out, v4, 4));
    CHECK(net_ipv4_from_addr(mapped, 16, out) && !memcmp(out, v4, 4));
    CHECK(!net_ipv4_from_addr(linklocal, 16, out));   /* real IPv6 never counts as the soft-AP */
    CHECK(!net_ipv4_from_addr(compat, 16, out));
    CHECK(!net_ipv4_from_addr(mapped, 8, out));
}

/* -------------------------------------------------------------- API lines */

static bridge_state_t st;
static char line[BLEJ_LINE_MAX + 1];

typedef struct {
    char text[64 * 1024];
    size_t len;
    int writes;
} sink_t;

static void sink(void *ctx, const char *data, size_t len)
{
    sink_t *s = ctx;
    if (s->len + len < sizeof(s->text)) {
        memcpy(s->text + s->len, data, len);
        s->len += len;
        s->text[s->len] = 0;
    }
    s->writes++;
}

/* Splits the output into lines, checks each is valid, and writes their "t" values (comma-separated) to types. */
static bool lines_ok(const sink_t *s, char *types, size_t cap)
{
    types[0] = 0;
    size_t off = 0;
    int n = 0;
    while (off < s->len) {
        const char *nl = memchr(s->text + off, '\n', s->len - off);
        if (!nl) return false;
        size_t len = (size_t)(nl - (s->text + off)) + 1;
        char one[BLEJ_LINE_MAX + 1];
        if (len > BLEJ_LINE_MAX) return false;
        memcpy(one, s->text + off, len);
        one[len] = 0;
        if (!valid_line(one, len)) {
            printf("bad line: %s", one);
            return false;
        }
        const char *t = strstr(one, "\"t\":\"");
        if (t != one + 1) return false;   /* "t" comes first */
        t += 5;
        size_t tl = strcspn(t, "\"");
        if (strlen(types) + tl + 2 >= cap) return false;
        if (n++) strcat(types, ",");
        strncat(types, t, tl);
        off += len;
    }
    return n == s->writes;
}

static void add_module(uint16_t id)
{
    cobra_module_entry_t *e = &st.modules.e[st.modules.n++];
    memset(e, 0, sizeof(*e));
    e->rec.id = id;
    e->rec.type = COBRA_MOD_18M;
    e->heard_ms = 1000;
}

static void test_status_lines(void)
{
    static sink_t out;
    char types[512];

    memset(&st, 0, sizeof(st));
    memset(&out, 0, sizeof(out));
    api_status_lines(&st, 5000, "cobra_bridge", "d8d8ed6-dirty+20261204.153012", "0123456789ab", line, sizeof(line), sink, &out);
    CHECK(lines_ok(&out, types, sizeof(types)));
    CHECK(!strcmp(types, "hello,net,control,bridge,remote,show,modules_end,fired_session"));
    CHECK(strstr(out.text, "\"read_only\":true,\"control\":\"none\"") != NULL);
    CHECK(strstr(out.text, "{\"t\":\"control\",\"enabled\":false,\"settings\":false,\"firing\":false,\"maint\":false,\"auth\":\"none\",\"accepted\":0,\"refused\":0,"
                           "\"last\":null}\n") != NULL);
    CHECK(strstr(out.text, "\"fw_ver\":\"d8d8ed6-dirty+20261204.153012\",\"device\":\"0123456789ab\",") != NULL);
    CHECK(strstr(out.text, "\"sta\":\"not_configured\",\"ssid\":null,\"ip\":null") != NULL);
    CHECK(strstr(out.text, "{\"t\":\"show\",\"running\":false,\"script\":null,") != NULL);

    add_module(7);
    add_module(9);
    st.usb_dev_n = 2;
    st.usb_devs[0].addr = 1;
    st.usb_devs[0].dev_class = 9;
    st.usb_devs[1].addr = 2;
    st.usb_devs[1].vid = 0x2504;
    st.usb_devs[1].pid = 0x0300;
    st.net.sta = STA_CONNECTED;
    snprintf(st.net.sta_ssid, sizeof(st.net.sta_ssid), "Home \"5G\"\\");
    st.net.sta_ip[0] = 192, st.net.sta_ip[1] = 168, st.net.sta_ip[2] = 1, st.net.sta_ip[3] = 50;
    st.net.rssi = -61;
    snprintf(st.net.hostname, sizeof(st.net.hostname), "cobra-bridge");
    snprintf(st.net.ap_ssid, sizeof(st.net.ap_ssid), "cobra-bridge-1A2B");
    memset(&out, 0, sizeof(out));
    api_status_lines(&st, 5000, "cobra_bridge", "v1", NULL, line, sizeof(line), sink, &out);
    CHECK(lines_ok(&out, types, sizeof(types)));
    CHECK(!strcmp(types, "hello,net,control,bridge,remote,show,module,module,modules_end,fired_session,usbdev,usbdev"));
    CHECK(strstr(out.text, "\"device\":null,") != NULL);   /* no id given */
    /* Fired-cue lines after modules_end; script lines never in /api/status. */
    cobra_fired_t f = { .channel = 2, .width = 2, .fired = 1u | 1u << 17, .last = 1u };
    CHECK(cobra_fired_merge(&st.fired, &f, 4000));
    st.scripts.n = 1;
    st.scripts.s[0].hdr.id = 0;
    memset(&out, 0, sizeof(out));
    api_status_lines(&st, 5000, "cobra_bridge", "v1", NULL, line, sizeof(line), sink, &out);
    CHECK(lines_ok(&out, types, sizeof(types)));
    CHECK(!strcmp(types, "hello,net,control,bridge,remote,show,module,module,modules_end,fired,fired_session,usbdev,usbdev"));
    CHECK(strstr(out.text, "{\"t\":\"fired\",\"channel\":2,\"fired\":[1,18],\"last\":[1],\"heard_ms\":1000}\n") != NULL);
    cobra_fired_clear(&st.fired);
    /* Fired this session: the header always, then one fired_cues line per channel. */
    snprintf(st.shots_cleared, sizeof(st.shots_cleared), "reboot_remote");
    st.shots_cleared_ms = 1000;
    CHECK(cobra_shots_mark(&st.shots, 2, 1u << 9, COBRA_SHOT_APP, 2000) == 1);
    CHECK(cobra_shots_read(&st.shots, 2, 1u << 9 | 1u << 14, COBRA_SHOT_REMOTE, 4000));
    CHECK(cobra_shots_mark(&st.shots, 3, 1u, COBRA_SHOT_SCRIPT, 4500) == 1);
    memset(&out, 0, sizeof(out));
    api_status_lines(&st, 5000, "cobra_bridge", "v1", NULL, line, sizeof(line), sink, &out);
    CHECK(lines_ok(&out, types, sizeof(types)));
    CHECK(!strcmp(types, "hello,net,control,bridge,remote,show,module,module,modules_end,fired_session,fired_cues,fired_cues,usbdev,usbdev"));
    CHECK(strstr(out.text, "{\"t\":\"fired_session\",\"channels\":2,\"cues\":3,\"refused\":0,\"cleared\":\"reboot_remote\","
                           "\"cleared_ago_ms\":4000}\n") != NULL);
    CHECK(strstr(out.text, "{\"t\":\"fired_cues\",\"channel\":2,\"cues\":[10,15],\"ago_ms\":[3000,1000],\"app\":[10],"
                           "\"remote\":[15],\"script\":[],\"pending\":[],\"read_ms\":1000}\n") != NULL);
    CHECK(strstr(out.text, "{\"t\":\"fired_cues\",\"channel\":3,\"cues\":[1],\"ago_ms\":[500],\"app\":[],"
                           "\"remote\":[],\"script\":[1],\"pending\":[1],\"read_ms\":null}\n") != NULL);
    cobra_shots_clear(&st.shots);
    st.scripts.n = 0;
    CHECK(strstr(out.text, "\"bssid\":null,\"channel\":null") != NULL);   /* connected, AP not read yet */
    CHECK(strstr(out.text, "\"ssid\":\"Home \\\"5G\\\"\\\\\"") != NULL);
    CHECK(strstr(out.text, "\"ip\":\"192.168.1.50\",\"rssi\":-61") != NULL);
    CHECK(strstr(out.text, "\"hostname\":\"cobra-bridge\",\"mdns\":false,\"ap_ssid\":\"cobra-bridge-1A2B\"") != NULL);
    CHECK(strstr(out.text, "\"ids\":[7,9]") != NULL);
    /* No password field anywhere. */
    CHECK(strstr(out.text, "pass") == NULL);

    /* Retry state, connected but RSSI not read yet. */
    st.net.sta = STA_RETRY_WAIT;
    st.net.retries = 3;
    st.net.last_reason = 201;
    CHECK(valid_line(line, api_net_line(line, sizeof(line), &st.net)));
    CHECK(strstr(line, "\"sta\":\"retry_wait\",\"ssid\":\"Home") &&
          strstr(line, "\"ip\":null,\"rssi\":null,\"bssid\":null,\"channel\":null,\"retries\":3,\"reason\":201"));
    st.net.sta = STA_CONNECTED;
    st.net.rssi = 0;
    CHECK(valid_line(line, api_net_line(line, sizeof(line), &st.net)) && strstr(line, "\"rssi\":null"));
    CHECK(api_net_line(line, 20, &st.net) == 0 && line[0] == 0);   /* does not fit: nothing */

    /* Access point joined: BSSID and channel. */
    static const uint8_t BSSID[6] = { 0xa4, 0x2b, 0xb0, 0x01, 0xfe, 0x0c };
    memcpy(st.net.bssid, BSSID, 6);
    st.net.channel = 11;
    st.net.rssi = -50;
    CHECK(valid_line(line, api_net_line(line, sizeof(line), &st.net)));
    CHECK(strstr(line, "\"rssi\":-50,\"bssid\":\"a4:2b:b0:01:fe:0c\",\"channel\":11,") != NULL);
    st.net.sta = STA_CONNECTING;   /* not connected: not shown even if left over */
    CHECK(valid_line(line, api_net_line(line, sizeof(line), &st.net)) && strstr(line, "\"bssid\":null"));
}

/* Like valid_line, without the 512-byte limit (the scan list is longer). */
static bool valid_doc(const char *s, size_t len)
{
    if (len < 3 || strlen(s) != len || s[len - 1] != '\n' || memchr(s, '\n', len - 1) || s[0] != '{') return false;
    for (size_t i = 0; i < len; i++)
        if ((unsigned char)s[i] >= 0x7f) return false;
    jv_t v = { .p = s, .end = s + len - 1, .depth = 0 };
    return value(&v) && v.p == v.end;
}

static bool add(wifi_scan_list_t *l, const char *name, int rssi, wifi_sec_t sec)
{
    return wifi_scan_add(l, (const uint8_t *)name, strlen(name) + 1, (int8_t)rssi, sec, 6);
}

static void test_wifi_scan(void)
{
    static wifi_scan_list_t l;
    static char out[4096];
    wifi_scan_clear(&l);

    /* No scan yet. */
    size_t n = api_wifi_scan_json(out, sizeof(out), WIFI_SCAN_NONE, &l, 0);
    CHECK(valid_doc(out, n));
    CHECK(!strcmp(out, "{\"scan\":\"none\",\"age_s\":null,\"networks\":[],\"skipped\":0}\n"));

    /* Sorted strongest first, duplicates by name keep the strongest. */
    CHECK(add(&l, "Garden", -70, WIFI_SEC_WPA2));
    CHECK(add(&l, "Shed", -50, WIFI_SEC_WPA3));
    CHECK(add(&l, "Garden", -55, WIFI_SEC_WPA2));   /* stronger record of the same name: moves up */
    CHECK(add(&l, "Garden", -80, WIFI_SEC_WPA2));   /* weaker: listed already, unchanged */
    CHECK(add(&l, "Cafe open", -60, WIFI_SEC_OPEN));
    CHECK(l.n == 3 && !strcmp(l.ap[0].ssid, "Shed") && !strcmp(l.ap[1].ssid, "Garden") && l.ap[1].rssi == -55 &&
          !strcmp(l.ap[2].ssid, "Cafe open"));

    /* Hidden (empty), control characters and invalid UTF-8 are skipped. */
    CHECK(!add(&l, "", -40, WIFI_SEC_WPA2));
    CHECK(!add(&l, "Tab\there", -40, WIFI_SEC_WPA2));
    CHECK(!add(&l, "Bad\xff", -40, WIFI_SEC_WPA2));
    CHECK(!add(&l, "Cut \xc3", -40, WIFI_SEC_WPA2));            /* sequence cut off */
    CHECK(!add(&l, "Overlong \xc0\xaf", -40, WIFI_SEC_WPA2));
    CHECK(!add(&l, "Surrogate \xed\xa0\x80", -40, WIFI_SEC_WPA2));
    CHECK(l.n == 3 && l.skipped == 6);

    /* UTF-8 names (2, 3 and 4 bytes) come out as \u escapes; quotes and backslashes escaped. */
    CHECK(add(&l, "Caf\xc3\xa9 \xe2\x98\x95", -65, WIFI_SEC_WPA2));
    CHECK(add(&l, "Rocket \xf0\x9f\x9a\x80", -66, WIFI_SEC_WPA2));
    CHECK(add(&l, "Q\"uote\\", -67, WIFI_SEC_ENTERPRISE));
    CHECK(add(&l, "</script>&", -67, WIFI_SEC_WPA2));
    CHECK(add(&l, "Old", -68, WIFI_SEC_WEP));

    /* A 32-byte name without NUL (as in the driver's record when it fills the field). */
    uint8_t full[32];
    memset(full, 'z', sizeof(full));
    CHECK(wifi_scan_add(&l, full, sizeof(full), -90, WIFI_SEC_WPA1, 1));
    CHECK(strlen(l.ap[l.n - 1].ssid) == 32);

    n = api_wifi_scan_json(out, sizeof(out), WIFI_SCAN_DONE, &l, 4200);
    CHECK(valid_doc(out, n));
    CHECK(!strncmp(out, "{\"scan\":\"done\",\"age_s\":4,\"networks\":[{\"ssid\":\"Shed\",\"rssi\":-50,\"sec\":\"wpa3\","
                        "\"ok\":true,\"ch\":6},", 92));
    CHECK(strstr(out, "{\"ssid\":\"Cafe open\",\"rssi\":-60,\"sec\":\"open\",\"ok\":true,\"ch\":6}") != NULL);
    CHECK(strstr(out, "\"ssid\":\"Caf\\u00e9 \\u2615\"") != NULL);
    CHECK(strstr(out, "\"ssid\":\"Rocket \\ud83d\\ude80\"") != NULL);
    CHECK(strstr(out, "\"ssid\":\"Q\\\"uote\\\\\",\"rssi\":-67,\"sec\":\"enterprise\",\"ok\":false") != NULL);
    CHECK(strstr(out, "\"sec\":\"wep\",\"ok\":false") != NULL);
    CHECK(strstr(out, "\"ssid\":\"\\u003c/script\\u003e\\u0026\"") != NULL && !strstr(out, "<"));
    CHECK(strstr(out, "\"sec\":\"wpa\",\"ok\":false,\"ch\":1}],\"skipped\":6}\n") != NULL);

    /* Full list: a weaker record is dropped, a stronger one pushes the weakest out. */
    wifi_scan_clear(&l);
    char name[16];
    for (int i = 0; i < WIFI_SCAN_MAX; i++) {
        snprintf(name, sizeof(name), "net%02d", i);
        CHECK(add(&l, name, -40 - i, WIFI_SEC_WPA2));
    }
    CHECK(l.n == WIFI_SCAN_MAX);
    CHECK(!add(&l, "weakest", -95, WIFI_SEC_WPA2) && l.n == WIFI_SCAN_MAX);
    CHECK(add(&l, "strongest", -20, WIFI_SEC_WPA2) && l.n == WIFI_SCAN_MAX);
    CHECK(!strcmp(l.ap[0].ssid, "strongest") && !strcmp(l.ap[WIFI_SCAN_MAX - 1].ssid, "net18"));
    for (unsigned i = 1; i < l.n; i++) CHECK(l.ap[i - 1].rssi >= l.ap[i].rssi);
    /* A stronger duplicate of a listed name in a full list. */
    CHECK(add(&l, "net18", -30, WIFI_SEC_WPA2) && l.n == WIFI_SCAN_MAX && !strcmp(l.ap[1].ssid, "net18"));

    /* Long escaped names still fit the buffer web.c uses (WIFI_SCAN_JSON_MAX), and so do 20 names of
       16 two-byte characters (the longest escape per byte) with the longest other fields. */
    wifi_scan_clear(&l);
    uint8_t big[33];
    for (int i = 0; i < 8; i++) memcpy(big + 4 * i, "\xf0\x9f\x9a\x80", 4);
    big[32] = 0;
    for (int i = 0; i < WIFI_SCAN_MAX; i++) {   /* each distinct: 7 rockets and 4 digits */
        snprintf((char *)big + 28, 5, "%04d", i);
        CHECK(wifi_scan_add(&l, big, sizeof(big), (int8_t)(-40 - i), WIFI_SEC_WPA3, 13));
    }
    n = api_wifi_scan_json(out, WIFI_SCAN_JSON_MAX, WIFI_SCAN_DONE, &l, 1000);
    CHECK(n > 0 && valid_doc(out, n));
    wifi_scan_clear(&l);
    for (int i = 0; i < WIFI_SCAN_MAX; i++) {
        for (int k = 0; k < 16; k++) memcpy(big + 2 * k, "\xc3\xa9", 2);
        big[0] = (uint8_t)('A' + i);   /* distinct; one byte shorter */
        big[1] = 'x';
        CHECK(wifi_scan_add(&l, big, sizeof(big), -100, WIFI_SEC_ENTERPRISE, 13));
    }
    n = api_wifi_scan_json(out, WIFI_SCAN_JSON_MAX, WIFI_SCAN_DONE, &l, 4000000000u);
    CHECK(n > 0 && valid_doc(out, n));

    /* Does not fit: nothing. */
    CHECK(api_wifi_scan_json(out, 40, WIFI_SCAN_DONE, &l, 0) == 0 && out[0] == 0);
    n = api_wifi_scan_json(out, sizeof(out), WIFI_SCAN_RUNNING, NULL, 0);
    CHECK(valid_doc(out, n) && strstr(out, "\"scan\":\"running\",\"age_s\":null"));

    /* Reasons and security codes. */
    CHECK(!strcmp(wifi_reason_text(NET_REASON_4WAY_TIMEOUT), "wrong password"));
    CHECK(wifi_reason_is_password(NET_REASON_HANDSHAKE_TIMEOUT) && !wifi_reason_is_password(NET_REASON_NO_AP_FOUND));
    CHECK(strstr(wifi_reason_text(NET_REASON_NO_AP_FOUND), "not found") != NULL);
    CHECK(!strcmp(wifi_reason_text(0), "") && !strcmp(wifi_reason_text(99), "disconnected"));
    CHECK(wifi_sec_supported(WIFI_SEC_WPA3) && !wifi_sec_supported(WIFI_SEC_WPA1));
}

static void test_wifi_state(void)
{
    net_status_t n;
    char out[BLEJ_LINE_MAX + 1];
    memset(&n, 0, sizeof(n));
    snprintf(n.hostname, sizeof(n.hostname), "cobra-bridge");
    snprintf(n.ap_ssid, sizeof(n.ap_ssid), "cobra-bridge-1A2B");

    size_t len = api_wifi_state_json(out, sizeof(out), &n, 1000);
    CHECK(valid_line(out, len));
    CHECK(!strcmp(out, "{\"sta\":\"not_configured\",\"step\":null,\"ssid\":null,\"pass_set\":false,\"ip\":null,"
                       "\"rssi\":null,\"reason\":null,\"why\":null,\"password_problem\":false,\"retries\":0,"
                       "\"retry_in_s\":null,\"hostname\":\"cobra-bridge\",\"mdns\":false,"
                       "\"ap_ssid\":\"cobra-bridge-1A2B\"}\n"));

    /* Just saved: joining, no old reason shown. */
    n.sta = STA_CONNECTING;
    snprintf(n.sta_ssid, sizeof(n.sta_ssid), "Caf\xc3\xa9 \"Net\"");
    n.sta_pass_set = true;
    len = api_wifi_state_json(out, sizeof(out), &n, 1000);
    CHECK(valid_line(out, len));
    CHECK(strstr(out, "\"sta\":\"connecting\",\"step\":\"joining\",\"ssid\":\"Caf\\u00e9 \\\"Net\\\"\","
                      "\"pass_set\":true,\"ip\":null") != NULL);
    CHECK(strstr(out, "\"reason\":null,\"why\":null,\"password_problem\":false,\"retries\":0") != NULL);
    n.sta_associated = true;
    len = api_wifi_state_json(out, sizeof(out), &n, 1000);
    CHECK(valid_line(out, len) && strstr(out, "\"step\":\"address\""));

    /* Wrong password: retry wait, rounded up to whole seconds. */
    n.sta_associated = false;
    n.sta = STA_RETRY_WAIT;
    n.retries = 2;
    n.last_reason = NET_REASON_4WAY_TIMEOUT;
    n.retry_at_ms = 5001;
    len = api_wifi_state_json(out, sizeof(out), &n, 1000);
    CHECK(valid_line(out, len));
    CHECK(strstr(out, "\"step\":null") && strstr(out, "\"reason\":15,\"why\":\"wrong password\","
                                                     "\"password_problem\":true,\"retries\":2,\"retry_in_s\":5,"));
    /* Connecting again after a failure: the last reason is still given. */
    n.sta = STA_CONNECTING;
    len = api_wifi_state_json(out, sizeof(out), &n, 6000);
    CHECK(valid_line(out, len) && strstr(out, "\"reason\":15,") && strstr(out, "\"retry_in_s\":null"));
    /* Retry time already past: 0. */
    n.sta = STA_RETRY_WAIT;
    n.last_reason = NET_REASON_NO_AP_FOUND;
    len = api_wifi_state_json(out, sizeof(out), &n, 9000);
    CHECK(valid_line(out, len) && strstr(out, "\"retry_in_s\":0,") && strstr(out, "\"password_problem\":false"));

    /* Connected: address and signal; no reason. */
    n.sta = STA_CONNECTED;
    n.retries = 0;
    n.sta_ip[0] = 10, n.sta_ip[1] = 0, n.sta_ip[2] = 0, n.sta_ip[3] = 7;
    n.rssi = -58;
    n.mdns_up = true;
    len = api_wifi_state_json(out, sizeof(out), &n, 9000);
    CHECK(valid_line(out, len));
    CHECK(strstr(out, "\"ip\":\"10.0.0.7\",\"rssi\":-58,\"reason\":null") && strstr(out, "\"mdns\":true"));
    /* Never the password, under any name. */
    CHECK(!strstr(out, "secret") && !strstr(out, "\"password\""));
    /* Open network saved. */
    n.sta_pass_set = false;
    len = api_wifi_state_json(out, sizeof(out), &n, 9000);
    CHECK(valid_line(out, len) && strstr(out, "\"pass_set\":false"));
    CHECK(api_wifi_state_json(out, 30, &n, 0) == 0 && out[0] == 0);
}

static size_t fake_fetch(void *ctx, int slot, cobra_script_event_t *out, size_t max)
{
    (void)ctx;
    size_t n = slot == 0 ? 3 : 0;
    if (n > max) n = max;
    for (size_t i = 0; i < n; i++) {
        memset(&out[i], 0, sizeof(out[i]));
        out[i].script = 4;
        out[i].index = (uint16_t)i;
        out[i].time_cs = 100u * (uint32_t)(i + 1);
        out[i].cues = 1;
        out[i].row = (uint16_t)(i + 2);
        snprintf(out[i].desc, sizeof(out[i].desc), "test A%zu", i + 1);
    }
    return n;
}

static void test_scripts_lines(void)
{
    static sink_t out;
    static cobra_script_event_t buf[COBRA_SCRIPT_EVENTS_MAX];
    char types[512];
    memset(&st, 0, sizeof(st));
    memset(&out, 0, sizeof(out));
    api_scripts_lines(&st, fake_fetch, NULL, buf, COBRA_SCRIPT_EVENTS_MAX, line, sizeof(line), sink, &out);
    CHECK(lines_ok(&out, types, sizeof(types)) && !strcmp(types, "scripts_end"));
    CHECK(strstr(out.text, "\"n\":0,\"truncated\":false,\"reading\":false,\"end\":null") != NULL);

    st.scripts.n = 2;
    st.scripts.s[0].hdr.id = 4;
    st.scripts.s[0].hdr.events = 3;
    st.scripts.s[0].hdr.length_cs = 500;
    snprintf(st.scripts.s[0].hdr.name, sizeof(st.scripts.s[0].hdr.name), "BridgeTest");
    st.scripts.s[0].stored = 2;   /* fetch returns 3: only the stored count is sent */
    st.scripts.s[1].hdr.id = 5;
    st.scripts.truncated = true;
    snprintf(st.scripts_end, sizeof(st.scripts_end), "done");
    memset(&out, 0, sizeof(out));
    api_scripts_lines(&st, fake_fetch, NULL, buf, COBRA_SCRIPT_EVENTS_MAX, line, sizeof(line), sink, &out);
    CHECK(lines_ok(&out, types, sizeof(types)) && !strcmp(types, "script,event,event,script,scripts_end"));
    CHECK(strstr(out.text, "{\"t\":\"script\",\"id\":4,\"name\":\"BridgeTest\"") != NULL);
    CHECK(strstr(out.text, "\"events\":3,\"length_cs\":500,") != NULL);
    CHECK(strstr(out.text, "{\"t\":\"event\",\"script\":4,\"index\":1,\"time_cs\":200,\"step\":false,\"channel\":0,"
                           "\"cues\":[1],\"group\":0,\"row\":3,\"desc\":\"test A2\"}\n") != NULL);
    CHECK(strstr(out.text, "\"n\":2,\"truncated\":true,\"reading\":false,\"end\":\"done\"") != NULL);
    memset(&st, 0, sizeof(st));
}

/* The store as the USB task fills it (cobra_scripts_add_event into per-script blocks) and web.c reads it. */
static cobra_script_events_t store;

static size_t store_fetch(void *ctx, int slot, cobra_script_event_t *out, size_t max)
{
    (void)ctx;
    if (slot < 0 || slot >= COBRA_SCRIPTS_MAX || !store.e[slot]) return 0;
    size_t n = store.n[slot] < max ? store.n[slot] : max;
    memcpy(out, store.e[slot], n * sizeof(*out));
    return n;
}

/* Regression: the bench remote's "Opener" (6 events) read into the store must come out as 6 event lines.
   Before, the store was one 70 KB block that the bridge could not allocate: `stored` said 6, no lines. */
static void test_scripts_store_end_to_end(void)
{
    static sink_t out;
    static cobra_script_event_t buf[COBRA_SCRIPT_EVENTS_MAX];
    static const uint32_t T[6] = { 0, 250, 500, 700, 900, 2900 };
    static const uint16_t CH[6] = { 0, 0, 0, 0, 1, 0 };
    static const uint32_t CUE[6] = { 1u << 0, 1u << 1, 1u << 2, 1u << 3, 1u << 0, 1u << 5 };
    char types[512];
    memset(&st, 0, sizeof(st));
    memset(&store, 0, sizeof(store));
    cobra_script_hdr_t h = { 0 };
    h.id = 0;
    h.events = 6;
    h.length_cs = 2900;
    snprintf(h.name, sizeof(h.name), "Opener");
    int slot = cobra_scripts_add(&st.scripts, &h);
    CHECK(slot == 0);
    static cobra_script_event_t block[6];
    store.e[0] = block;
    store.cap[0] = cobra_script_events_cap(h.events);
    for (unsigned i = 0; i < 6; i++) {
        cobra_script_event_t e;
        memset(&e, 0, sizeof(e));
        e.script = 0;
        e.index = (uint16_t)i;
        e.time_cs = T[i];
        e.channel = CH[i];
        e.cues = CUE[i];
        e.row = (uint16_t)(i + 2);
        snprintf(e.desc, sizeof(e.desc), "Opener %u", i + 1);
        CHECK(cobra_scripts_add_event(&st.scripts, &store, slot, &e));
    }
    memset(&out, 0, sizeof(out));
    api_scripts_lines(&st, store_fetch, NULL, buf, COBRA_SCRIPT_EVENTS_MAX, line, sizeof(line), sink, &out);
    CHECK(lines_ok(&out, types, sizeof(types)) && !strcmp(types, "script,event,event,event,event,event,event,scripts_end"));
    CHECK(strstr(out.text, "\"stored\":6,\"events_truncated\":false,\"events_lost\":false") != NULL);
    CHECK(strstr(out.text, "{\"t\":\"event\",\"script\":0,\"index\":4,\"time_cs\":900,\"step\":false,\"channel\":1,"
                           "\"cues\":[1],\"group\":0,\"row\":6,\"desc\":\"Opener 5\"}\n") != NULL);
    CHECK(strstr(out.text, "\"index\":5,\"time_cs\":2900,\"step\":false,\"channel\":0,\"cues\":[6]") != NULL);

    /* No block (allocation failed): the script line says the events were lost instead of claiming them. */
    memset(&st, 0, sizeof(st));
    memset(&store, 0, sizeof(store));
    CHECK(cobra_scripts_add(&st.scripts, &h) == 0);
    cobra_script_event_t e;
    memset(&e, 0, sizeof(e));
    CHECK(cobra_scripts_add_event(&st.scripts, &store, 0, &e));
    memset(&out, 0, sizeof(out));
    api_scripts_lines(&st, store_fetch, NULL, buf, COBRA_SCRIPT_EVENTS_MAX, line, sizeof(line), sink, &out);
    CHECK(lines_ok(&out, types, sizeof(types)) && !strcmp(types, "script,scripts_end"));
    CHECK(strstr(out.text, "\"stored\":1,\"events_truncated\":false,\"events_lost\":true") != NULL);
    memset(&st, 0, sizeof(st));
}

static void test_control_json(void)
{
    control_status_t c;
    memset(&c, 0, sizeof(c));
    c.enabled = true;
    c.settings = true;
    c.firing = true;
    c.accepted = 3;
    c.refused = 2;
    CHECK(valid_line(line, api_control_line(line, sizeof(line), &c, 5000)));
    CHECK(!strcmp(line, "{\"t\":\"control\",\"enabled\":true,\"settings\":true,\"firing\":true,\"maint\":false,\"auth\":\"none\",\"accepted\":3,\"refused\":2,"
                        "\"last\":null}\n"));
    c.have_last = true;
    c.last_t_ms = 4000;
    c.last_src[0] = 192, c.last_src[1] = 168, c.last_src[2] = 1, c.last_src[3] = 20;
    snprintf(c.last_cmd, sizeof(c.last_cmd), "flash module 2 off");
    snprintf(c.last_result, sizeof(c.last_result), "sent 3x to address 2 (own) \"q\"");
    snprintf(c.last_frame, sizeof(c.last_frame), "81 00 02 00 83");
    CHECK(valid_line(line, api_control_line(line, sizeof(line), &c, 5000)));
    CHECK(strstr(line, "\"last\":{\"cmd\":\"flash module 2 off\",\"result\":\"sent 3x to address 2 (own) \\\"q\\\"\","
                       "\"frame\":\"81 00 02 00 83\",\"src\":\"192.168.1.20\",\"ago_ms\":1000}}") != NULL);
    c.last_frame[0] = 0;
    CHECK(valid_line(line, api_control_line(line, sizeof(line), &c, 5000)) && strstr(line, "\"frame\":null"));

    char out[512];
    api_ctl_reply_t ok = { .ok = true, .code = "sent", .cmd = "flash", .has_module = true, .module = 1,
                           .has_address = true, .address = 0, .address_rule = "parent", .frame = "81 00 00 00 81",
                           .sends = 3 };
    size_t n = api_control_json(out, sizeof(out), &ok);
    CHECK(valid_line(out, n));
    CHECK(!strcmp(out, "{\"ok\":true,\"result\":\"sent\",\"detail\":null,\"cmd\":\"flash\",\"module\":1,\"address\":0,"
                       "\"address_rule\":\"parent\",\"frame\":\"81 00 00 00 81\",\"sends\":3}\n"));
    api_ctl_reply_t bad = { .ok = false, .code = "unknown_key", .detail = "a key this command does not take" };
    n = api_control_json(out, sizeof(out), &bad);
    CHECK(valid_line(out, n));
    CHECK(!strcmp(out, "{\"ok\":false,\"error\":\"unknown_key\",\"detail\":\"a key this command does not take\","
                       "\"cmd\":null,\"module\":null,\"address\":null,\"address_rule\":null,\"frame\":null,"
                       "\"sends\":0}\n"));
    CHECK(api_control_json(out, 30, &ok) == 0 && out[0] == 0);
}

static void test_frames_lines(void)
{
    static sink_t out;
    char types[4096];

    memset(&st, 0, sizeof(st));
    memset(&out, 0, sizeof(out));
    api_frames_lines(&st, line, sizeof(line), sink, &out);
    CHECK(lines_ok(&out, types, sizeof(types)) && !strcmp(types, "frames_end"));
    CHECK(strstr(out.text, "\"n\":0") != NULL);

    /* 60 frames into the 50-entry ring: the last 50, oldest first. */
    for (uint32_t i = 0; i < 60; i++) {
        frame_log_t *f = &st.frames[st.frame_head];
        f->t_ms = 1000 + i;
        f->len = 3;
        f->bytes[0] = (uint8_t)i;
        st.frame_head = (st.frame_head + 1) % LOG_FRAMES;
        if (st.frame_count < LOG_FRAMES) st.frame_count++;
    }
    memset(&out, 0, sizeof(out));
    api_frames_lines(&st, line, sizeof(line), sink, &out);
    CHECK(lines_ok(&out, types, sizeof(types)));
    CHECK(out.writes == 51);
    const char *first = strstr(out.text, "\"t_ms\":");
    CHECK(first && !strncmp(first, "\"t_ms\":1010,", 12));
    CHECK(strstr(out.text, "\"t_ms\":1059,") != NULL && strstr(out.text, "\"t_ms\":1009,") == NULL);
    CHECK(strstr(out.text, "{\"t\":\"frames_end\",\"n\":50}\n") != NULL);
}

static void test_version_json(void)
{
    char out[512];
    api_version_t v = {
        .project = "cobra_bridge",
        .version = "d8d8ed6-dirty+20261204.153012",
        .build_time = "2026-12-04T15:30:12Z",
        .idf = "v5.5",
        .partition = "ota_1",
        .state = "pending_verify",
        .pending_verify = true,
        .rolled_back_from = NULL,
        .key_fingerprint = "450b110195a28cc8",
        .device = "0123456789ab",
        .uptime_ms = 12345,
    };
    size_t n = api_version_json(out, sizeof(out), &v);
    CHECK(n > 0 && valid_line(out, n));
    CHECK(strstr(out, "\"version\":\"d8d8ed6-dirty+20261204.153012\"") != NULL);
    CHECK(strstr(out, "{\"project\":\"cobra_bridge\",\"device\":\"0123456789ab\",") != NULL);
    CHECK(strstr(out, "\"partition\":\"ota_1\",\"state\":\"pending_verify\",\"pending_verify\":true,\"verified\":false") != NULL);
    CHECK(strstr(out, "\"rolled_back_from\":null") != NULL);
    CHECK(strstr(out, "\"up_ms\":12345}") != NULL);
    CHECK(strstr(out, "image_max") == NULL);   /* 0 = not reported */
    v.image_max = 1507328;
    v.csv_from = 1769472;
    n = api_version_json(out, sizeof(out), &v);
    CHECK(n > 0 && valid_line(out, n) && strstr(out, ",\"image_max\":1507328,\"csv_from\":1769472,\"up_ms\":12345}"));

    v.pending_verify = false;
    v.state = "valid";
    v.rolled_back_from = "ota_0";
    v.project = "we\"ird\\";
    n = api_version_json(out, sizeof(out), &v);
    CHECK(n > 0 && valid_line(out, n));
    CHECK(strstr(out, "\"verified\":true,\"rolled_back_from\":\"ota_0\"") != NULL);
    CHECK(strstr(out, "\"project\":\"we\\\"ird\\\\\"") != NULL);
    v.rolled_back_from = "";
    v.device = NULL;
    n = api_version_json(out, sizeof(out), &v);
    CHECK(strstr(out, "\"rolled_back_from\":null") != NULL);
    CHECK(strstr(out, "\"device\":null,") != NULL);
    CHECK(api_version_json(out, 40, &v) == 0 && out[0] == 0);

    n = api_result_json(out, sizeof(out), false, "signature does not match", "fingerprint \"x\"");
    CHECK(n > 0 && valid_line(out, n) && !strncmp(out, "{\"ok\":false,\"error\":\"signature does not match\"", 46));
    n = api_result_json(out, sizeof(out), true, "accepted", NULL);
    CHECK(n > 0 && valid_line(out, n) && !strcmp(out, "{\"ok\":true,\"result\":\"accepted\"}\n"));
}

static void test_sig_hex(void)
{
    char hex[OTA_SIG_HEX_LEN + 2];
    uint8_t sig[64];
    for (int i = 0; i < 64; i++) snprintf(hex + 2 * i, 3, "%02x", i * 3);
    CHECK(ota_sig_from_hex(hex, OTA_SIG_HEX_LEN, sig) && sig[0] == 0 && sig[1] == 3 && sig[63] == 189);
    hex[0] = 'A';
    hex[1] = 'b';
    CHECK(ota_sig_from_hex(hex, OTA_SIG_HEX_LEN, sig) && sig[0] == 0xAB);
    CHECK(!ota_sig_from_hex(hex, OTA_SIG_HEX_LEN - 1, sig));
    CHECK(!ota_sig_from_hex(hex, OTA_SIG_HEX_LEN + 1, sig));
    CHECK(!ota_sig_from_hex(NULL, OTA_SIG_HEX_LEN, sig));
    hex[100] = 'g';
    CHECK(!ota_sig_from_hex(hex, OTA_SIG_HEX_LEN, sig));
    hex[100] = ' ';
    CHECK(!ota_sig_from_hex(hex, OTA_SIG_HEX_LEN, sig));
}

int main(void)
{
    test_form();
    test_softap();
    test_status_lines();
    test_wifi_scan();
    test_wifi_state();
    test_control_json();
    test_scripts_lines();
    test_scripts_store_end_to_end();
    test_frames_lines();
    test_version_json();
    test_sig_hex();
    printf("test_net_api: %d passed, %d failed\n", passes, fails);
    return fails ? 1 : 0;
}
