/*
 * Status LED driver: one WS2812 on CONFIG_BRIDGE_LED_GPIO, through the RMT
 * (espressif/led_strip). A task reads the shared state about 10 times a
 * second, asks status_led_logic.c for the colour and writes the LED only when
 * the colour changes. It reads state only: no USB, no transmissions.
 */
#include "status_led.h"

#include "bridge_state.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "led_strip.h"
#include "sdkconfig.h"
#include "status_led_logic.h"

static const char *TAG = "led";

#define LED_TICK_MS 100

#ifdef CONFIG_BRIDGE_LED_RG_SWAPPED
#define LED_RG_SWAPPED 1
#else
#define LED_RG_SWAPPED 0
#endif

static led_strip_handle_t s_strip;

static void led_write(led_rgb_t c)
{
#if LED_RG_SWAPPED
    /* This board's LED takes red first; the driver sends green first (GRB), so swap. */
    uint8_t first = c.r, second = c.g;
#else
    uint8_t first = c.g, second = c.r;
#endif
    /* led_strip_set_pixel(red, green, blue) sends green, red, blue on the wire. */
    led_strip_set_pixel(s_strip, 0, second, first, c.b);
    led_strip_refresh(s_strip);
}

static void led_task(void *arg)
{
    led_rgb_t shown = { 0, 0, 0 };
    bool first = true;
    for (;;) {
        led_inputs_t in;
        bridge_state_t *s = bridge_state_lock();
        uint32_t now = bridge_now_ms();
        led_inputs_from_state(s, now, &in);
        bridge_state_unlock();

        led_rgb_t c = led_colour(&in, now);
        if (first || c.r != shown.r || c.g != shown.g || c.b != shown.b) {
            led_write(c);
            shown = c;
            first = false;
        }
        vTaskDelay(pdMS_TO_TICKS(LED_TICK_MS));
    }
}

void status_led_start(void)
{
    const led_strip_config_t strip_cfg = {
        .strip_gpio_num = CONFIG_BRIDGE_LED_GPIO,
        .max_leds = 1,
        .led_model = LED_MODEL_WS2812,
        .color_component_format = LED_STRIP_COLOR_COMPONENT_FMT_GRB,
    };
    const led_strip_rmt_config_t rmt_cfg = {
        .clk_src = RMT_CLK_SRC_DEFAULT,
        .resolution_hz = 10 * 1000 * 1000,
    };
    esp_err_t err = led_strip_new_rmt_device(&strip_cfg, &rmt_cfg, &s_strip);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "status LED not available on GPIO %d: %s", CONFIG_BRIDGE_LED_GPIO, esp_err_to_name(err));
        return;
    }
    ESP_LOGI(TAG, "status LED on GPIO %d (%s order)", CONFIG_BRIDGE_LED_GPIO,
             LED_RG_SWAPPED ? "RGB" : "GRB");
    xTaskCreatePinnedToCore(led_task, "led", 3072, NULL, 2, NULL, 1);
}
