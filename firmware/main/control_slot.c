/* Single-slot hand-off web -> USB task. See control_slot.h. */
#include "control_slot.h"

#include <stdio.h>
#include <string.h>

#include "bridge_state.h"

#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"

#define PICKUP_MS  4000    /* the USB task polls every 20 ms; opening the device can block it ~1.5 s */
#define RESULT_MS  10000   /* once taken: at most 3 sends 500 ms apart plus the 300 ms gaps */

typedef enum { SLOT_EMPTY, SLOT_PENDING, SLOT_RUNNING, SLOT_DONE, SLOT_ABANDONED } slot_state_t;

static SemaphoreHandle_t s_lock;   /* guards the fields below */
static SemaphoreHandle_t s_done;   /* given by finish() for a waiting submitter */
static slot_state_t s_state;
static ctl_request_t s_req;
static ctl_result_t s_res;

void ctl_slot_init(void)
{
    s_lock = xSemaphoreCreateMutex();
    s_done = xSemaphoreCreateBinary();
    configASSERT(s_lock && s_done);
    s_state = SLOT_EMPTY;
}

ctl_slot_rc_t ctl_slot_submit(const ctl_request_t *req, ctl_result_t *res)
{
    xSemaphoreTake(s_lock, portMAX_DELAY);
    if (s_state != SLOT_EMPTY) {
        xSemaphoreGive(s_lock);
        return CTL_SLOT_BUSY;
    }
    xSemaphoreTake(s_done, 0);   /* drop a stale "done" from an abandoned request */
    s_req = *req;
    s_state = SLOT_PENDING;
    xSemaphoreGive(s_lock);

    TickType_t t0 = xTaskGetTickCount();
    for (;;) {
        xSemaphoreTake(s_done, pdMS_TO_TICKS(50));   /* a wake-up only; the state decides */
        uint32_t waited = (uint32_t)((xTaskGetTickCount() - t0) * portTICK_PERIOD_MS);
        xSemaphoreTake(s_lock, portMAX_DELAY);
        if (s_state == SLOT_DONE) {
            *res = s_res;
            s_state = SLOT_EMPTY;
            xSemaphoreGive(s_lock);
            return CTL_SLOT_DONE;
        }
        if (s_state == SLOT_PENDING && waited >= PICKUP_MS) {
            s_state = SLOT_EMPTY;          /* withdrawn: the USB task can no longer take it */
            xSemaphoreGive(s_lock);
            return CTL_SLOT_NOT_TAKEN;
        }
        if (s_state == SLOT_RUNNING && waited >= PICKUP_MS + RESULT_MS) {
            s_state = SLOT_ABANDONED;      /* finish() empties the slot */
            xSemaphoreGive(s_lock);
            return CTL_SLOT_TIMEOUT;
        }
        xSemaphoreGive(s_lock);
    }
}

bool ctl_slot_take(ctl_request_t *out)
{
    if (!s_lock) return false;
    bool got = false;
    xSemaphoreTake(s_lock, portMAX_DELAY);
    if (s_state == SLOT_PENDING) {
        *out = s_req;
        s_state = SLOT_RUNNING;
        got = true;
    }
    xSemaphoreGive(s_lock);
    return got;
}

void ctl_slot_finish(const ctl_result_t *res)
{
    xSemaphoreTake(s_lock, portMAX_DELAY);
    if (s_state == SLOT_RUNNING) {
        s_res = *res;
        s_state = SLOT_DONE;
        xSemaphoreGive(s_done);
    } else if (s_state == SLOT_ABANDONED) {
        s_state = SLOT_EMPTY;
    }
    xSemaphoreGive(s_lock);
}

const char *ctl_res_code(ctl_res_code_t c)
{
    switch (c) {
    case CTL_RES_SENT:      return "sent";
    case CTL_RES_USB_DOWN:  return "usb_down";
    case CTL_RES_POLICY:    return "policy_refused";
    case CTL_RES_TX_FAILED: return "tx_failed";
    case CTL_RES_FIRMWARE:  return "firmware_too_old";
    }
    return "?";
}

void ctl_record(const uint8_t src[4], const char *cmd, bool accepted, const char *result, const char *frame_hex)
{
    bridge_state_t *s = bridge_state_lock();
    control_status_t *c = &s->ctl;
    if (accepted) c->accepted++;
    else c->refused++;
    c->have_last = true;
    c->last_t_ms = bridge_now_ms();
    memcpy(c->last_src, src, 4);
    snprintf(c->last_cmd, sizeof(c->last_cmd), "%s", cmd);
    snprintf(c->last_result, sizeof(c->last_result), "%s", result);
    snprintf(c->last_frame, sizeof(c->last_frame), "%s", frame_hex ? frame_hex : "");
    bridge_state_unlock();
    bridge_log_event("ctl %u.%u.%u.%u %s: %s", src[0], src[1], src[2], src[3], cmd, result);
}
