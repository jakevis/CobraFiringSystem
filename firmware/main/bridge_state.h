/*
 * Shared state between the USB tasks (writers), the web page and the
 * Bluetooth LE link (readers; ble_link.c writes only its own `ble` field,
 * wifi_sta.c only `net`, ota.c only `fw`, web.c and usb_bridge.c `ctl`). All access goes through bridge_state_lock()/unlock(); the
 * web handler takes a private copy with bridge_state_snapshot().
 */
#pragma once

#include <stdbool.h>
#include <stdint.h>

#include "cobra_proto.h"

#define LOG_FRAMES      50   /* raw frames kept for the page */
#define LOG_FRAME_BYTES 40   /* bytes kept per frame (longer ones are cut and marked) */
#define LOG_EVENTS      16   /* watchdog / connection events kept */

typedef enum {
    USB_STARTING,       /* host stack not installed yet */
    USB_WAITING,        /* waiting for a CDC-ACM device */
    USB_OPEN,           /* device open, session running */
    USB_REENUMERATING,  /* watchdog: root port power-cycled, waiting for the device */
    USB_ERROR,
} usb_state_t;

typedef struct {
    uint32_t t_ms;
    bool tx;
    uint8_t len;        /* real frame length */
    uint8_t bytes[LOG_FRAME_BYTES];
} frame_log_t;

typedef struct {
    uint32_t t_ms;
    char text[112];
} event_log_t;

/* USB devices seen by the host library (the "USB devices seen" table). */
#define USB_DEVS_MAX      12   /* entries kept per scan */
#define USB_DEV_IFACES    6    /* interface classes kept per device */
#define USB_HOST_CHANNELS 8    /* ESP32-S3 USB-OTG host channels (hardware, not configurable) */
#define USB_ERR_NAME_LEN  28

typedef struct {
    uint8_t addr;
    char err[USB_ERR_NAME_LEN]; /* usb_host_device_open() failed: error name; nothing below is set */
    uint16_t vid, pid;
    uint8_t dev_class;          /* bDeviceClass (0x09 = hub, 0x00 = per interface) */
    uint8_t speed;              /* 0 low, 1 full, 2 high */
    uint8_t parent_addr;        /* 0 = root port, 0xFF = parent not in this scan */
    uint8_t parent_port;
    uint8_t n_if;               /* interfaces in the active configuration (alt 0) */
    uint8_t if_class[USB_DEV_IFACES];
    char manufacturer[24];      /* from the strings cached at enumeration; "" if none */
    char product[32];
} usb_dev_entry_t;

/* Bluetooth LE status link (ble_link.c writes, the page reads). Read-only link. */
typedef struct {
    bool up;                    /* NimBLE host synced, advertising or connected */
    char name[24];              /* advertised name, "cobra-bridge-XXXX" */
    char err[USB_ERR_NAME_LEN]; /* start-up error, "" = none */
    bool connected;
    bool subscribed;            /* client has notifications on (TX characteristic) */
    uint16_t mtu;               /* negotiated ATT MTU of the current connection */
    uint32_t connections;       /* since boot */
    uint32_t lines_sent;        /* since boot */
    uint32_t cmds_received;     /* command lines since boot, unknown ones included */
} ble_status_t;

/* WiFi: soft-AP (always up) and the optional station on the home LAN (wifi_sta.c writes). */
typedef enum {
    STA_NOT_CONFIGURED,         /* no network saved */
    STA_CONNECTING,             /* association / DHCP in progress */
    STA_CONNECTED,              /* has an IP address */
    STA_RETRY_WAIT,             /* disconnected, next attempt at retry_at_ms */
} sta_state_t;

typedef struct {
    char ap_ssid[33];
    char hostname[33];          /* DHCP and mDNS name (without ".local") */
    bool mdns_up;
    sta_state_t sta;
    bool sta_associated;        /* STA_CONNECTING: joined the access point, waiting for an address (DHCP) */
    char sta_ssid[33];          /* the saved network; the password is never copied here */
    bool sta_pass_set;          /* false = open network */
    uint8_t sta_ip[4];          /* valid when STA_CONNECTED */
    int8_t rssi;                /* dBm, valid when STA_CONNECTED; 0 = not read yet */
    uint8_t bssid[6];           /* access point joined, valid when STA_CONNECTED and channel != 0 */
    uint8_t channel;            /* its primary channel, 0 = not read yet */
    uint8_t last_reason;        /* last disconnect reason (wifi_err_reason_t), 0 = none */
    uint32_t retries;           /* failed attempts since the last connection */
    uint32_t retry_at_ms;
} net_status_t;

/* Bench control path (web.c and usb_bridge.c write; see control.h and README "Control"). */
typedef struct {
    bool enabled;               /* POST /api/control/send exists (settings, firing or maint built in) */
    bool settings;              /* built with BRIDGE_CONTROL_SETTINGS */
    bool firing;                /* built with BRIDGE_CONTROL_FIRING */
    bool maint;                 /* built with BRIDGE_CONTROL_MAINT */
    uint32_t accepted;          /* requests sent to the remote, since boot */
    uint32_t refused;           /* requests not sent (bad request, busy, USB down, policy, tx error) */
    bool have_last;
    uint32_t last_t_ms;
    uint8_t last_src[4];        /* IPv4 address of the requester */
    char last_cmd[72];          /* "flash module 2 off", "fire channel 5 cues 1,18" (CTL_DESC_MAX) */
    char last_result[128];      /* "sent 3x to address 2 (own)" / "refused: usb_down" */
    char last_frame[24];        /* "81 00 02 00 83", "" if nothing was sent */
} control_status_t;

/* The running firmware image and over-the-air updates (ota.c writes). */
typedef struct {
    char version[32];           /* build version, changes on every build */
    char partition[17];         /* running app partition label */
    bool pending_verify;        /* new OTA image, not yet marked valid (rollback armed) */
    char rolled_back[17];       /* label of an image the bootloader rejected/rolled back, "" = none */
    bool upload_running;
    uint32_t upload_done, upload_total;   /* bytes */
    char last_result[64];       /* last upload result, "" = none since boot */
} fw_status_t;

/*
 * Script progress from the remote's unsolicited 0x46 (usb_bridge.c writes; cleared on every USB
 * open/close). See cobra_decode_progress(): only elapsed time and next event are decoded.
 */
#define SHOW_RUNNING_MS 1000     /* a 0x46 within this long: the script counts as running */
#define SHOW_RAW_MAX    24       /* bytes of the last 0x46 kept */

typedef struct {
    uint32_t count;             /* 0x46 frames since the USB open, 0 = none */
    uint32_t t_ms;              /* when the last one arrived (valid if count) */
    bool decoded;               /* the last one decoded (p valid) */
    cobra_progress_t p;
    uint8_t raw_n;              /* real frame length (raw holds at most SHOW_RAW_MAX bytes) */
    uint8_t raw[SHOW_RAW_MAX];
    bool have_script;           /* the bridge sent play (0x78 / 0x68) for `script`; cleared on stop (0x71) */
    uint8_t script;             /* and when a run ends with next event 0xFFFF */
} show_status_t;

static inline bool show_running(const show_status_t *sh, uint32_t now_ms)
{
    return sh->count && now_ms - sh->t_ms < SHOW_RUNNING_MS;
}

typedef struct {
    bool started;               /* WiFi soft-AP and USB host are up (status LED) */
    usb_state_t usb;
    uint16_t vid, pid;          /* of the open device, 0 if none */
    uint32_t opens;             /* successful opens since boot */
    uint32_t open_t_ms;         /* when the device was last opened */

    bool have_devinfo;
    cobra_devinfo_t devinfo;
    bool have_status;
    cobra_status_t status;
    uint32_t status_t_ms;
    bool have_notice;
    cobra_notice_t notice;      /* last 0x30 */

    cobra_module_table_t modules;   /* merged by id; cleared on every USB open/close */
    bool walk_running;
    uint32_t walk_t_ms;             /* when the last walk ended, 0 = none yet */
    cobra_walk_state_t walk_end;    /* why it ended */
    uint8_t walk_records;           /* module records it returned */
    uint32_t walks;                 /* walks since the device was opened */
    uint32_t refresh_t_ms;          /* last 0x63 sent, 0 = none this session */

    /* Fired cues (0x42 replies to 0x6B / 0x6D); cleared on every USB open/close. */
    cobra_fired_table_t fired;
    bool fired_walk_running;
    uint32_t fired_walk_t_ms;       /* when the last 0x6D walk ended, 0 = none yet */
    uint8_t fired_walk_replies;     /* 0x42 replies it got */
    char fired_walk_end[16];        /* "end marker", "no reply", "20 replies", "repeat" */

    /* Fired this session (cobra_shots_t): NOT cleared on every open/close, only when the remote comes back
       after dropping off USB (it restarted or was power-cycled), when reboot_remote is sent, and at boot. */
    cobra_shots_t shots;
    uint32_t shots_cleared_ms;      /* when it was last cleared */
    char shots_cleared[24];         /* why: "boot", "remote reconnected", "reboot_remote" */
    uint32_t fired_reads;           /* 0x6B fired-cue reads sent by the poll, since boot */

    /* Scripts (0x44 / 0x50; events live in script_store, see bridge_state.c). Cleared on open/close. */
    cobra_script_index_t scripts;
    bool scripts_running;           /* a script read is in progress */
    uint32_t scripts_t_ms;          /* when the last script read ended, 0 = none yet */
    char scripts_end[24];           /* "done", "no reply", ... */

    show_status_t show;             /* script progress (0x46) */

    /* counters since boot */
    uint32_t rx_frames, tx_frames, rx_junk_bytes, tx_refused, tx_errors;
    uint32_t rx_by_type_notice, rx_by_type_status, rx_by_type_module, rx_by_type_devinfo, rx_other;
    uint32_t last_rx_ms;        /* time of the last valid frame, 0 = never */

    uint32_t frame_head, frame_count;   /* ring of raw frames */
    frame_log_t frames[LOG_FRAMES];
    uint32_t event_head, event_count;   /* ring of events */
    event_log_t events[LOG_EVENTS];
    uint32_t watchdog_trips;

    /* USB host diagnostics. The device table is rewritten by the scanner task every couple
       of seconds; the counters are since boot. */
    uint32_t usb_scan_t_ms;         /* last scan, 0 = none yet */
    uint32_t usb_scans;
    char usb_scan_err[USB_ERR_NAME_LEN];   /* scanner client / address list error, "" = none */
    uint8_t usb_dev_listed;         /* addresses the host library listed (can exceed USB_DEVS_MAX) */
    uint8_t usb_dev_n;              /* entries in usb_devs */
    usb_dev_entry_t usb_devs[USB_DEVS_MAX];
    int8_t lib_num_devices;         /* usb_host_lib_info(): devices incl. ones still enumerating, -1 = unknown */
    int8_t lib_num_clients;

    uint32_t cdc_new_dev_cbs;       /* new-device callbacks from the CDC-ACM driver */
    uint16_t cdc_new_dev_vid, cdc_new_dev_pid;   /* of the last one */
    uint32_t cdc_new_dev_t_ms;
    uint32_t host_new_dev_events, host_dev_gone_events;   /* seen by the scanner's own client */

    uint32_t open_attempts;         /* cdc_acm_host_open() calls for the 18R2 */
    uint32_t open_fails_in_row;
    char open_err[USB_ERR_NAME_LEN];   /* last failure, "" = none yet */
    uint32_t open_err_t_ms;

    uint32_t lib_flag_events;       /* usb_host_lib_handle_events() returns with any flag set */
    uint32_t lib_no_clients, lib_all_free;
    uint32_t lib_flags_seen;        /* OR of all flags seen */
    uint32_t root_power_cycles;     /* re-enumerations by root port power cycle, since boot */
    uint32_t recover_cycles;        /* power cycles in the current recovery, 0 = not recovering */
    uint32_t recover_cycle_t_ms;    /* when the last recovery power cycle ended (port back on) */
    uint32_t recover_next_ms;       /* earliest time for the next recovery power cycle (backoff) */
    uint32_t tx_fail_ends;          /* sessions ended because a USB write failed */
    uint32_t first_rx_ms;           /* boot to the first valid frame, 0 = none yet */

    /* Drive mode (drive.c): this boot presents the USB drive instead of the host session. */
    struct {
        bool active;
        bool file_read;             /* the host has read every sector of cobra.csv */
    } drive;

    ble_status_t ble;
    net_status_t net;
    fw_status_t fw;
    control_status_t ctl;
} bridge_state_t;

/* The hello line's "control" word: "none" or the enabled classes, e.g. "settings,firing,maint". */
static inline const char *control_word(const control_status_t *c)
{
    static const char *const W[8] = { "none", "settings", "firing", "settings,firing",
                                      "maint", "settings,maint", "firing,maint", "settings,firing,maint" };
    if (!c->enabled) return "none";
    return W[(c->settings ? 1 : 0) | (c->firing ? 2 : 0) | (c->maint ? 4 : 0)];
}

static inline const char *sta_state_name(sta_state_t s)
{
    switch (s) {
    case STA_NOT_CONFIGURED: return "not configured";
    case STA_CONNECTING:     return "connecting";
    case STA_CONNECTED:      return "connected";
    case STA_RETRY_WAIT:     return "waiting to retry";
    }
    return "?";
}

void bridge_state_init(void);
bridge_state_t *bridge_state_lock(void);
void bridge_state_unlock(void);
/* Copy the whole state into dst under the lock. */
void bridge_state_snapshot(bridge_state_t *dst);

/* Helpers that take the lock themselves. */
void bridge_log_frame(bool tx, const uint8_t *f, size_t n);
void bridge_log_event(const char *fmt, ...) __attribute__((format(printf, 1, 2)));
void bridge_set_usb(usb_state_t s, uint16_t vid, uint16_t pid);

uint32_t bridge_now_ms(void);

/*
 * Script events: kept outside bridge_state_t so the page snapshot stays
 * small, one heap block per script sized from its header's event count
 * (one 8 x 200 block, about 70 KB, never fitted on the bridge's heap).
 * script_store_lock() never returns NULL. Only usb_bridge.c writes; call
 * reserve/clear with the store lock held.
 */
cobra_script_events_t *script_store_lock(void);
bool script_store_reserve(cobra_script_events_t *ev, int slot, uint16_t events);
void script_store_clear(cobra_script_events_t *ev);
void script_store_unlock(void);

static inline const char *usb_state_name(usb_state_t s)
{
    switch (s) {
    case USB_STARTING:      return "starting";
    case USB_WAITING:       return "waiting for device";
    case USB_OPEN:          return "open";
    case USB_REENUMERATING: return "re-enumerating";
    case USB_ERROR:         return "error";
    }
    return "?";
}
