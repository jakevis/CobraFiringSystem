idf_component_register(SRCS "main.c" "bridge_state.c" "control.c" "control_slot.c" "usb_bridge.c" "web.c" "page.c"
                            "status_led.c" "status_led_logic.c" "ble_json.c" "ble_link.c"
                            "net_api.c" "wifi_sta.c" "ota.c" "ota_verify.c" "version.c"
                       INCLUDE_DIRS "."
                       REQUIRES cobra_proto usb esp_wifi esp_netif esp_event esp_http_server
                                nvs_flash mbedtls esp_timer spi_flash bt esp_app_format app_update
                                esp_partition lwip)
