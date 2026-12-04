/*
 * ESP32-S3 bridge to a COBRA 18R2 remote, milestone 1:
 * USB host to the remote, read-only status session, diagnostics page on a
 * WiFi soft-AP, logs on UART0. See firmware/README.md.
 */
#include <inttypes.h>

#include "bridge_state.h"
#include "esp_chip_info.h"
#include "esp_flash.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "nvs_flash.h"
#include "status_led.h"
#include "usb_bridge.h"
#include "web.h"

static const char *TAG = "main";

void app_main(void)
{
    esp_chip_info_t chip;
    esp_chip_info(&chip);
    uint32_t flash = 0;
    esp_flash_get_size(NULL, &flash);
    ESP_LOGI(TAG, "cobra bridge milestone 1 (read-only); chip rev %d.%d, %d core(s), flash %" PRIu32 " MB",
             chip.revision / 100, chip.revision % 100, chip.cores, flash / (1024 * 1024));

    esp_err_t err = nvs_flash_init();          /* WiFi keeps calibration data in NVS */
    if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_ERROR_CHECK(nvs_flash_erase());
        err = nvs_flash_init();
    }
    ESP_ERROR_CHECK(err);

    bridge_state_init();
    status_led_start();                        /* blue until the two below are up */
    web_start();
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
