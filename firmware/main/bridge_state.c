#include "bridge_state.h"

#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"

static const char *TAG = "state";
static bridge_state_t s_state;
static SemaphoreHandle_t s_lock;
static SemaphoreHandle_t s_store_lock;
static cobra_script_events_t s_store;   /* small: per-script blocks are allocated by script_store_reserve */

void bridge_state_init(void)
{
    memset(&s_state, 0, sizeof(s_state));
    snprintf(s_state.shots_cleared, sizeof(s_state.shots_cleared), "boot");
    s_lock = xSemaphoreCreateMutex();
    configASSERT(s_lock);
    s_store_lock = xSemaphoreCreateMutex();
    configASSERT(s_store_lock);
}

cobra_script_events_t *script_store_lock(void)
{
    xSemaphoreTake(s_store_lock, portMAX_DELAY);
    return &s_store;
}

bool script_store_reserve(cobra_script_events_t *ev, int slot, uint16_t events)
{
    if (slot < 0 || slot >= COBRA_SCRIPTS_MAX) return false;
    free(ev->e[slot]);
    ev->n[slot] = 0;
    ev->cap[slot] = cobra_script_events_cap(events);
    ev->e[slot] = malloc(sizeof(cobra_script_event_t) * ev->cap[slot]);
    if (!ev->e[slot]) {
        ESP_LOGE(TAG, "no memory for %u event(s) of script slot %d: events not kept", ev->cap[slot], slot);
        ev->cap[slot] = 0;
        return false;
    }
    return true;
}

void script_store_clear(cobra_script_events_t *ev)
{
    for (int i = 0; i < COBRA_SCRIPTS_MAX; i++) {
        free(ev->e[i]);
        ev->e[i] = NULL;
        ev->cap[i] = ev->n[i] = 0;
    }
}

void script_store_unlock(void)
{
    xSemaphoreGive(s_store_lock);
}

bridge_state_t *bridge_state_lock(void)
{
    xSemaphoreTake(s_lock, portMAX_DELAY);
    return &s_state;
}

void bridge_state_unlock(void)
{
    xSemaphoreGive(s_lock);
}

void bridge_state_snapshot(bridge_state_t *dst)
{
    bridge_state_lock();
    memcpy(dst, &s_state, sizeof(*dst));
    bridge_state_unlock();
}

uint32_t bridge_now_ms(void)
{
    return (uint32_t)(esp_timer_get_time() / 1000);
}

void bridge_log_frame(bool tx, const uint8_t *f, size_t n)
{
    bridge_state_t *s = bridge_state_lock();
    frame_log_t *e = &s->frames[s->frame_head];
    e->t_ms = bridge_now_ms();
    e->tx = tx;
    e->len = (uint8_t)n;
    memcpy(e->bytes, f, n < LOG_FRAME_BYTES ? n : LOG_FRAME_BYTES);
    s->frame_head = (s->frame_head + 1) % LOG_FRAMES;
    if (s->frame_count < LOG_FRAMES) s->frame_count++;
    bridge_state_unlock();
}

void bridge_log_event(const char *fmt, ...)
{
    char text[sizeof(((event_log_t *)0)->text)];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(text, sizeof(text), fmt, ap);
    va_end(ap);
    ESP_LOGW(TAG, "event: %s", text);

    bridge_state_t *s = bridge_state_lock();
    event_log_t *e = &s->events[s->event_head];
    e->t_ms = bridge_now_ms();
    memcpy(e->text, text, sizeof(text));
    s->event_head = (s->event_head + 1) % LOG_EVENTS;
    if (s->event_count < LOG_EVENTS) s->event_count++;
    bridge_state_unlock();
}

void bridge_set_usb(usb_state_t st, uint16_t vid, uint16_t pid)
{
    bridge_state_t *s = bridge_state_lock();
    s->usb = st;
    s->vid = vid;
    s->pid = pid;
    bridge_state_unlock();
}
