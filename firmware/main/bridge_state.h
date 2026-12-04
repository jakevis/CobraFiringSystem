/*
 * Shared state between the USB session task (the only writer) and the web
 * page (reader). All access goes through bridge_state_lock()/unlock(); the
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
    char text[72];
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
    uint32_t root_power_cycles;     /* re-enumerations by root port power cycle */
    uint32_t recover_failures;      /* failed recoveries in a row (watchdog trips / failed re-opens) */
} bridge_state_t;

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
