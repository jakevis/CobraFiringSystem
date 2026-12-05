idf_component_register(SRCS "main.c" "bridge_state.c" "control.c" "control_slot.c" "usb_bridge.c" "web.c" "page.c"
                            "status_led.c" "status_led_logic.c" "ble_json.c" "ble_link.c"
                            "net_api.c" "wifi_sta.c" "ota.c" "ota_verify.c" "version.c"
                            "drive.c" "drive_logic.c" "vdisk.c"
                            "library.c" "library_logic.c"
                       INCLUDE_DIRS "."
                       PRIV_INCLUDE_DIRS "tusb"
                       REQUIRES cobra_proto usb esp_wifi esp_netif esp_event esp_http_server
                                nvs_flash mbedtls esp_timer spi_flash bt esp_app_format app_update
                                esp_partition lwip bootloader_support)

# Drive mode uses TinyUSB (device role) with our own configuration (tusb/tusb_config.h).
idf_component_get_property(tusb_lib espressif__tinyusb COMPONENT_LIB)
target_include_directories(${tusb_lib} PRIVATE "${CMAKE_CURRENT_LIST_DIR}/tusb")
