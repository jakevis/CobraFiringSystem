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
