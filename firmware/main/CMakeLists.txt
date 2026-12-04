idf_component_register(SRCS "main.c" "bridge_state.c" "usb_bridge.c" "web.c" "page.c"
                            "status_led.c" "status_led_logic.c"
                       INCLUDE_DIRS "."
                       REQUIRES cobra_proto usb esp_wifi esp_netif esp_event esp_http_server
                                nvs_flash mbedtls esp_timer spi_flash)
