/*
 * ESP32-S3 bridge to a COBRA 18R2 remote, milestone 1:
 * USB host to the remote, read-only status session (plus, if built with
 * BRIDGE_CONTROL_SETTINGS / BRIDGE_CONTROL_FIRING, settings and firing messages on
 * request, unauthenticated bench control), diagnostics page on a
 * WiFi soft-AP (and optionally the home LAN), read-only status over
 * Bluetooth LE and HTTP, signed OTA updates with rollback, logs on UART0.
 * See firmware/README.md.
 */
#include <inttypes.h>

#include "ble_link.h"
#include "bridge_state.h"
#include "drive.h"
#include "control_slot.h"
#include "sdkconfig.h"
#include "esp_chip_info.h"
#include "esp_flash.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "nvs_flash.h"
#include "ota.h"
#include "status_led.h"
#include "usb_bridge.h"
#include "web.h"

static const char *TAG = "main";

#if CONFIG_BRIDGE_CONTROL_SETTINGS || CONFIG_BRIDGE_CONTROL_FIRING || CONFIG_BRIDGE_CONTROL_MAINT
#define CTL_WORD "status and bench control on"
#else
#define CTL_WORD "read-only"
#endif

void app_main(void)
{
    esp_chip_info_t chip;
    esp_chip_info(&chip);
    uint32_t flash = 0;
    esp_flash_get_size(NULL, &flash);
    ESP_LOGI(TAG, "cobra bridge milestone 1 (%s); chip rev %d.%d, %d core(s), flash %" PRIu32 " MB",
             CTL_WORD, chip.revision / 100, chip.revision % 100, chip.cores, flash / (1024 * 1024));

    esp_err_t err = nvs_flash_init();          /* PHY calibration, saved home network */
    if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_ERROR_CHECK(nvs_flash_erase());
        err = nvs_flash_init();
    }
    ESP_ERROR_CHECK(err);

    bridge_state_init();
    ctl_slot_init();
    /* Drive mode (README "Drive mode"): only if POST /api/drive/start armed it. The arm record is erased
       before drive mode starts, so any reset in drive mode comes back here as the normal bridge. */
    if (drive_boot_take()) drive_mode_run();   /* never returns */
#if CONFIG_BRIDGE_CONTROL_SETTINGS || CONFIG_BRIDGE_CONTROL_FIRING || CONFIG_BRIDGE_CONTROL_MAINT
    {   /* unauthenticated bench control over HTTP (README "Control") */
        bridge_state_t *st = bridge_state_lock();
        st->ctl.enabled = true;
        st->ctl.settings = cobra_settings_enabled();   /* the policy's own build flags, from the same Kconfig */
        st->ctl.firing = cobra_firing_enabled();
        st->ctl.maint = cobra_maint_enabled();
        bridge_state_unlock();
    }
    ESP_LOGW(TAG, "control enabled (%s%s%s): POST /api/control/send, UNAUTHENTICATED (trusted network only)",
             cobra_settings_enabled() ? "settings " : "", cobra_firing_enabled() ? "FIRING " : "",
             cobra_maint_enabled() ? "maint" : "");
#endif
    ota_start();                               /* new OTA image: marked valid 20 s after `started` */
    status_led_start();                        /* blue until the two below are up */
    web_start();
    ble_link_start();                          /* read-only status over BLE; never transmits to USB */
    usb_bridge_start();
    bridge_state_lock()->started = true;
    bridge_state_unlock();

    /* One summary line every 30 s for anyone watching the UART. */
    for (;;) {
        vTaskDelay(pdMS_TO_TICKS(30000));
        bridge_state_t *s = bridge_state_lock();
        ESP_LOGI(TAG, "usb %s | rx %" PRIu32 " tx %" PRIu32 " junk %" PRIu32 " refused %" PRIu32
                      " | modules %u (%u not heard recently) | watchdog trips %" PRIu32,
                 usb_state_name(s->usb), s->rx_frames, s->tx_frames, s->rx_junk_bytes, s->tx_refused,
                 s->modules.n, cobra_table_stale_count(&s->modules, bridge_now_ms()), s->watchdog_trips);
        bridge_state_unlock();
    }
}
