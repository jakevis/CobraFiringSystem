/*
 * The hardware-free parts of the WiFi setup form and the HTTP API, so they
 * can be host-tested (firmware/test/test_net_api.c). Plain C, no ESP-IDF
 * headers. The ESP side is web.c, wifi_sta.c and ota.c.
 *
 * Nothing here (or in those files) includes usb_bridge.h. The one path that
 * can make the remote send is POST /api/control/send (web.c), which hands a
 * parsed control request to the USB task through control_slot.h.
 */
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "bridge_state.h"

/* ------------------------------------------------------ WiFi setup form */

#define WIFI_SSID_MAX     32   /* bytes (802.11 limit) */
#define WIFI_PASS_MIN     8    /* WPA2 passphrase: 8-63 printable ASCII ... */
#define WIFI_PASS_MAX     63
#define WIFI_PSK_HEX_LEN  64   /* ... or the raw PSK as exactly 64 hex digits */
#define WIFI_FORM_BODY_MAX 512 /* longest form body accepted */

typedef enum {
    WIFI_FORM_OK,
    WIFI_FORM_BAD_ENCODING,   /* bad %XX escape */
    WIFI_FORM_NO_SSID,
    WIFI_FORM_SSID_TOO_LONG,
    WIFI_FORM_SSID_NUL,       /* %00 in the SSID */
    WIFI_FORM_PASS_MISSING,   /* empty password and "open network" not ticked */
    WIFI_FORM_PASS_WITH_OPEN, /* a password and "open network" ticked */
    WIFI_FORM_PASS_TOO_SHORT,
    WIFI_FORM_PASS_TOO_LONG,
    WIFI_FORM_PASS_BAD_CHAR,  /* outside printable ASCII */
} wifi_form_err_t;

/*
 * Parses an application/x-www-form-urlencoded body with fields `ssid`,
 * `password` and `open` (checkbox: any non-empty value = ticked). Unknown
 * fields are ignored; for a repeated field the last one counts. On
 * WIFI_FORM_OK, ssid and pass hold the NUL-terminated values (pass is "" for
 * an open network). On any error both are cleared, so the password never
 * outlives a rejected request.
 */
wifi_form_err_t wifi_form_parse(const char *body, size_t len, char ssid[WIFI_SSID_MAX + 1],
                                char pass[WIFI_PSK_HEX_LEN + 1]);
const char *wifi_form_err_text(wifi_form_err_t e);

/*
 * May this request change WiFi settings? Only if it arrived on the soft-AP:
 * the local (destination) address is the soft-AP's own address and the peer
 * is inside the soft-AP subnet. Addresses are IPv4, network byte order.
 * (Checking the peer as well stops a LAN host that routes packets for
 * 192.168.4.1 via the bridge's LAN address: lwIP accepts those on the
 * station interface, but the TCP replies then go out of the soft-AP.)
 */
bool net_request_from_softap(const uint8_t local[4], const uint8_t peer[4], const uint8_t ap_ip[4],
                             const uint8_t ap_mask[4]);

/* IPv4 address from a socket address: 4 bytes as is, or 16 bytes holding an
   IPv4-mapped IPv6 address (::ffff:a.b.c.d). Anything else: false. */
bool net_ipv4_from_addr(const uint8_t *addr, size_t len, uint8_t out[4]);

/* ------------------------------------------------- WiFi page: scan, state */

/*
 * Disconnect reasons the WiFi page explains in words. Same numbers as
 * ESP-IDF's wifi_err_reason_t (checked at build time in wifi_sta.c).
 */
#define NET_REASON_AUTH_EXPIRE        2
#define NET_REASON_AUTH_LEAVE         3
#define NET_REASON_ASSOC_TOOMANY      5
#define NET_REASON_ASSOC_LEAVE        8
#define NET_REASON_MIC_FAILURE        14
#define NET_REASON_4WAY_TIMEOUT       15
#define NET_REASON_802_1X_FAILED      23
#define NET_REASON_BEACON_TIMEOUT     200
#define NET_REASON_NO_AP_FOUND        201
#define NET_REASON_AUTH_FAIL          202
#define NET_REASON_ASSOC_FAIL         203
#define NET_REASON_HANDSHAKE_TIMEOUT  204
#define NET_REASON_CONNECTION_FAIL    205
#define NET_REASON_NO_AP_SECURITY     210   /* no AP with compatible security */
#define NET_REASON_NO_AP_AUTHMODE     211   /* only APs below the auth-mode threshold (open/WEP/WPA1) */
#define NET_REASON_NO_AP_RSSI         212

/* A disconnect reason in plain words ("wrong password", ...); never NULL. 0 = "". */
const char *wifi_reason_text(uint8_t reason);
/* True for reasons that usually mean the password is wrong. */
bool wifi_reason_is_password(uint8_t reason);

/* Security of a scanned network, reduced to what the page needs. */
typedef enum {
    WIFI_SEC_OPEN,
    WIFI_SEC_WPA2,         /* WPA2-Personal, or WPA/WPA2 mixed */
    WIFI_SEC_WPA3,         /* WPA3-Personal, or WPA2/WPA3 mixed */
    WIFI_SEC_WEP,          /* not supported */
    WIFI_SEC_WPA1,         /* WPA (v1) only: below the bridge's WPA2 threshold, not supported */
    WIFI_SEC_ENTERPRISE,   /* 802.1X: not supported */
    WIFI_SEC_OTHER,        /* WAPI, OWE, DPP, unknown: not supported */
} wifi_sec_t;

const char *wifi_sec_code(wifi_sec_t s);   /* "open", "wpa2", "wpa3", "wep", "wpa", "enterprise", "other" */
bool wifi_sec_supported(wifi_sec_t s);

#define WIFI_SCAN_MAX 20   /* networks kept from one scan (by SSID, strongest first) */
/* Room for api_wifi_scan_json at its longest: 20 names of 32 bytes, each escaped to at most 3 characters
   per byte (\uXXXX for a 2-byte character, a surrogate pair for a 4-byte one), plus the fields. */
#define WIFI_SCAN_JSON_MAX (64 + WIFI_SCAN_MAX * (3 * WIFI_SSID_MAX + 72))

typedef struct {
    char ssid[WIFI_SSID_MAX + 1];
    int8_t rssi;
    uint8_t sec;          /* wifi_sec_t */
    uint8_t channel;
} wifi_scan_ap_t;

typedef struct {
    wifi_scan_ap_t ap[WIFI_SCAN_MAX];
    unsigned n;
    unsigned skipped;     /* hidden (no name) or a name that is not valid UTF-8 */
} wifi_scan_list_t;

void wifi_scan_clear(wifi_scan_list_t *l);

/*
 * Adds one scan record. ssid is up to max bytes, NUL-terminated if shorter.
 * Hidden networks (empty name) and names that are not valid UTF-8 or hold
 * control characters are skipped (they could not be picked from the list:
 * the page sends the name back as UTF-8 text). A name already listed keeps
 * its strongest record. The list stays sorted by signal, strongest first;
 * when full, the weakest is dropped. Returns true if the record is listed.
 */
bool wifi_scan_add(wifi_scan_list_t *l, const uint8_t *ssid, size_t max, int8_t rssi, wifi_sec_t sec,
                   uint8_t channel);

typedef enum {
    WIFI_SCAN_NONE,       /* no scan since boot */
    WIFI_SCAN_RUNNING,
    WIFI_SCAN_DONE,
    WIFI_SCAN_FAILED,     /* the driver reported a failure, or it was interrupted (a connect) */
} wifi_scan_state_t;

/*
 * GET /wifi/scan: {"scan":"done","age_s":3,"networks":[{"ssid":"..","rssi":-52,"sec":"wpa2","ok":true,
 * "ch":6},...],"skipped":1}\n  Names are JSON with non-ASCII and < > & as \uXXXX (the output is plain ASCII).
 * age_s is null when there is no result. Returns the length, 0 if it did not fit (out is then "").
 */
size_t api_wifi_scan_json(char *out, size_t cap, wifi_scan_state_t st, const wifi_scan_list_t *l, uint32_t age_ms);

/*
 * GET /wifi/state: the station in words for the WiFi page, polled while the phone is on the soft-AP:
 * {"sta":"retry_wait","step":null,"ssid":"..","pass_set":true,"ip":null,"rssi":null,"reason":15,
 *  "why":"wrong password","password_problem":true,"retries":2,"retry_in_s":4,"hostname":"cobra-bridge",
 *  "mdns":true,"ap_ssid":".."}\n
 * step: "joining" or "address" while connecting, else null. Never the password.
 */
size_t api_wifi_state_json(char *out, size_t cap, const net_status_t *n, uint32_t now_ms);

/* ------------------------------------------------------------ HTTP API */

typedef void (*api_write_fn)(void *ctx, const char *data, size_t len);

/*
 * GET /api/status: newline-delimited JSON, the same lines as the Bluetooth
 * link (ble_json.c) in this order: hello, net, control, bridge, remote, show, module...,
 * modules_end, fired..., fired_session, fired_cues..., usbdev... (net and control are HTTP-only) `line` is scratch space of at least BLEJ_LINE_MAX + 1
 * bytes. Lines that do not fit are skipped (cannot happen with the limits).
 */
void api_status_lines(const bridge_state_t *s, uint32_t now_ms, const char *fw_name, const char *fw_version,
                      const char *device, char *line, size_t cap, api_write_fn write, void *ctx);

/*
 * GET /api/scripts: per script one "script" line and its "event" lines, then
 * scripts_end. Events come from fetch (copies up to max events of store slot
 * `slot` into out and returns the count; web.c copies under the store lock),
 * using buf (buf_n entries) as scratch.
 */
typedef size_t (*api_events_fetch_fn)(void *ctx, int slot, cobra_script_event_t *out, size_t max);
void api_scripts_lines(const bridge_state_t *s, api_events_fetch_fn fetch, void *fetch_ctx, cobra_script_event_t *buf,
                       size_t buf_n, char *line, size_t cap, api_write_fn write, void *ctx);

/* The "control" line: {"t":"control","enabled":...,"settings":...,"firing":...,"maint":...,"auth":"none","accepted":...,
   "refused":...,"last":{...}|null} */
size_t api_control_line(char *out, size_t cap, const control_status_t *c, uint32_t now_ms);

/* Reply to POST /api/control/send. Strings may be NULL (written as null). */
typedef struct {
    bool ok;
    const char *code;         /* "sent" or an error code ("usb_down", "bad_json", "busy", ...) */
    const char *detail;       /* human text, or a note on success; NULL = none */
    const char *cmd;          /* "flash", ... ; NULL if the request did not parse */
    bool has_module;
    uint16_t module;          /* id as requested */
    bool has_address;
    uint16_t address;         /* address actually used */
    const char *address_rule; /* "own", "parent", "not_in_table" */
    const char *frame;        /* hex of the frame sent ("81 00 02 00 83"), NULL if none */
    unsigned sends;
} api_ctl_reply_t;
size_t api_control_json(char *out, size_t cap, const api_ctl_reply_t *r);

/* GET /api/frames: frame lines oldest first, then frames_end. */
void api_frames_lines(const bridge_state_t *s, char *line, size_t cap, api_write_fn write, void *ctx);

/* The "net" line: {"t":"net","sta":"connected","ssid":...,"ip":...,"rssi":...,"bssid":...,"channel":...,"hostname":...,"ap_ssid":...} */
size_t api_net_line(char *out, size_t cap, const net_status_t *n);

typedef struct {
    const char *project;          /* esp_app_desc project_name */
    const char *version;          /* build version (changes every build) */
    const char *build_time;       /* ISO 8601 UTC */
    const char *idf;              /* ESP-IDF version */
    const char *partition;        /* running partition label */
    const char *state;            /* image state word: "valid", "pending_verify", "undefined", ... */
    bool pending_verify;
    const char *rolled_back_from; /* NULL / "" = none */
    const char *key_fingerprint;  /* OTA public key fingerprint */
    const char *device;           /* the board's fixed id (bridge_device_id()); NULL / "" -> null */
    uint32_t uptime_ms;
    uint32_t image_max;          /* largest image that keeps the stored data (library, CSV); 0 = not reported */
    uint32_t csv_from;           /* where the CSV store starts in the slot */
} api_version_t;

/* GET /api/version: one JSON object and '\n'. Returns the length, 0 if it did not fit. */
size_t api_version_json(char *out, size_t cap, const api_version_t *v);

/* POST /api/ota results: {"ok":...,"error"/"detail"...}\n. detail may be NULL. */
size_t api_result_json(char *out, size_t cap, bool ok, const char *msg, const char *detail);

/* ----------------------------------------------------------- OTA signature */

#define OTA_SIG_HEADER  "X-Signature"
#define OTA_SIG_HEX_LEN 128   /* r || s, 32 bytes each, as hex */

/* Exactly 128 hex digits (either case) -> 64 bytes. */
bool ota_sig_from_hex(const char *hex, size_t len, uint8_t out[64]);
