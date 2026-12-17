# Host unit tests for the protocol core (with and without the settings and firing messages), the
# control parser, the status LED logic, the BLE JSON lines, the WiFi form /
# HTTP API helpers, the scene library store (plus tools/scenes.py --selftest, needs python3) and
# the OTA signature check. Needs only a C compiler:
#     make -C firmware/test
# test_ota_verify builds ESP-IDF's own mbedtls sources from PlatformIO's framework-espidf package
# (IDF_PATH below); if that is not installed it is skipped with a note.
CC ?= cc
CFLAGS ?= -std=c99 -Wall -Wextra -Werror -Wconversion -O1 -g -fsanitize=address,undefined
PROTO := ../components/cobra_proto

# The protocol core five times: settings, firing and maintenance compiled in (as the firmware with
# BRIDGE_CONTROL_SETTINGS/FIRING/MAINT=y), each one alone, and all compiled out (=n; the source's own
# default).
build/test_cobra_proto: test_cobra_proto.c $(PROTO)/cobra_proto.c $(PROTO)/include/cobra_proto.h
	@mkdir -p build
	$(CC) $(CFLAGS) -DCOBRA_SETTINGS_ENABLED=1 -DCOBRA_FIRING_ENABLED=1 -DCOBRA_MAINT_ENABLED=1 -I$(PROTO)/include -o $@ test_cobra_proto.c $(PROTO)/cobra_proto.c

build/test_cobra_proto_maint_only: test_cobra_proto.c $(PROTO)/cobra_proto.c $(PROTO)/include/cobra_proto.h
	@mkdir -p build
	$(CC) $(CFLAGS) -DCOBRA_MAINT_ENABLED=1 -I$(PROTO)/include -o $@ test_cobra_proto.c $(PROTO)/cobra_proto.c

build/test_cobra_proto_settings_only: test_cobra_proto.c $(PROTO)/cobra_proto.c $(PROTO)/include/cobra_proto.h
	@mkdir -p build
	$(CC) $(CFLAGS) -DCOBRA_SETTINGS_ENABLED=1 -I$(PROTO)/include -o $@ test_cobra_proto.c $(PROTO)/cobra_proto.c

build/test_cobra_proto_firing_only: test_cobra_proto.c $(PROTO)/cobra_proto.c $(PROTO)/include/cobra_proto.h
	@mkdir -p build
	$(CC) $(CFLAGS) -DCOBRA_FIRING_ENABLED=1 -I$(PROTO)/include -o $@ test_cobra_proto.c $(PROTO)/cobra_proto.c

build/test_cobra_proto_nosettings: test_cobra_proto.c $(PROTO)/cobra_proto.c $(PROTO)/include/cobra_proto.h
	@mkdir -p build
	$(CC) $(CFLAGS) -I$(PROTO)/include -o $@ test_cobra_proto.c $(PROTO)/cobra_proto.c

build/test_control: test_control.c ../main/control.c ../main/control.h $(PROTO)/cobra_proto.c $(PROTO)/include/cobra_proto.h
	@mkdir -p build
	$(CC) $(CFLAGS) -DCOBRA_SETTINGS_ENABLED=1 -DCOBRA_FIRING_ENABLED=1 -DCOBRA_MAINT_ENABLED=1 -I$(PROTO)/include -I../main -o $@ test_control.c ../main/control.c $(PROTO)/cobra_proto.c

build/test_status_led: test_status_led.c ../main/status_led_logic.c ../main/status_led_logic.h ../main/bridge_state.h $(PROTO)/cobra_proto.c
	@mkdir -p build
	$(CC) $(CFLAGS) -I$(PROTO)/include -I../main -o $@ test_status_led.c ../main/status_led_logic.c $(PROTO)/cobra_proto.c

build/test_ble_json: test_ble_json.c json_check.h ../main/ble_json.c ../main/ble_json.h ../main/status_led_logic.c ../main/status_led_logic.h ../main/bridge_state.h $(PROTO)/cobra_proto.c
	@mkdir -p build
	$(CC) $(CFLAGS) -I$(PROTO)/include -I../main -o $@ test_ble_json.c ../main/ble_json.c ../main/status_led_logic.c $(PROTO)/cobra_proto.c

NET_API_SRCS := ../main/net_api.c ../main/ble_json.c ../main/status_led_logic.c $(PROTO)/cobra_proto.c
VDISK_SRCS := ../main/vdisk.c ../main/drive_logic.c
build/test_vdisk: test_vdisk.c json_check.h $(VDISK_SRCS) ../main/vdisk.h ../main/drive_logic.h
	@mkdir -p build/vdisk
	$(CC) $(CFLAGS) -I$(PROTO)/include -I../main -o $@ test_vdisk.c $(VDISK_SRCS)

build/test_library: test_library.c ../main/library_logic.c ../main/library_logic.h ../../examples/library.json
	@mkdir -p build
	$(CC) $(CFLAGS) -I../main -o $@ test_library.c ../main/library_logic.c

build/test_net_api: test_net_api.c json_check.h $(NET_API_SRCS) ../main/net_api.h ../main/ble_json.h ../main/bridge_state.h
	@mkdir -p build
	$(CC) $(CFLAGS) -I$(PROTO)/include -I../main -o $@ test_net_api.c $(NET_API_SRCS)

# The firmware's ECDSA check against ESP-IDF's mbedtls (only the files it needs, minimal config).
IDF_PATH ?= $(HOME)/.platformio/packages/framework-espidf
MBEDTLS := $(IDF_PATH)/components/mbedtls/mbedtls
MBEDTLS_SRCS := $(addprefix $(MBEDTLS)/library/,bignum.c bignum_core.c ecp.c ecp_curves.c ecdsa.c \
                constant_time.c platform_util.c asn1parse.c asn1write.c)
MBEDTLS_FLAGS := -I. -I$(MBEDTLS)/include -DMBEDTLS_CONFIG_FILE='"mbedtls_host_config.h"'
build/test_ota_verify: test_ota_verify.c mbedtls_host_config.h ../main/ota_verify.c ../main/ota_verify.h $(NET_API_SRCS)
	@mkdir -p build/mbedtls
	cd build/mbedtls && $(CC) -std=c99 -O1 -g -fsanitize=address,undefined -w -I../.. -I$(MBEDTLS)/include \
	    -I$(MBEDTLS)/library -DMBEDTLS_CONFIG_FILE='"mbedtls_host_config.h"' -c $(MBEDTLS_SRCS)
	$(CC) $(CFLAGS) $(MBEDTLS_FLAGS) -I$(PROTO)/include -I../main -o $@ test_ota_verify.c ../main/ota_verify.c \
	    $(NET_API_SRCS) build/mbedtls/*.o

ifneq ($(wildcard $(MBEDTLS)/library/ecdsa.c),)
OTA_TEST := build/test_ota_verify
else
OTA_TEST :=
endif

.PHONY: test clean vdisk-mount
test: build/test_cobra_proto build/test_cobra_proto_settings_only build/test_cobra_proto_firing_only \
      build/test_cobra_proto_maint_only \
      build/test_cobra_proto_nosettings build/test_control build/test_status_led \
      build/test_ble_json build/test_net_api build/test_vdisk build/test_library $(OTA_TEST)
	./build/test_cobra_proto
	./build/test_cobra_proto_settings_only
	./build/test_cobra_proto_firing_only
	./build/test_cobra_proto_maint_only
	./build/test_cobra_proto_nosettings
	./build/test_control
	./build/test_status_led
	./build/test_ble_json
	./build/test_net_api
	./build/test_vdisk
	python3 vdisk_check.py build/vdisk/manifest.txt
	./build/test_library
	python3 ../../tools/scenes.py --selftest
ifneq ($(OTA_TEST),)
	./build/test_ota_verify
else
	@echo "SKIPPED test_ota_verify: no mbedtls sources at $(MBEDTLS) (set IDF_PATH)"
endif

clean:
	rm -rf build

.DEFAULT_GOAL := test

# Render the diagnostics page from the verified session, to look at the layout.
build/render_page: render_page.c ../main/page.c ../main/page.h $(NET_API_SRCS) ../main/net_api.h ../main/bridge_state.h ../main/status_led_logic.h
	@mkdir -p build
	$(CC) $(CFLAGS) -Wno-conversion -I$(PROTO)/include -I../main -o $@ render_page.c ../main/page.c $(NET_API_SRCS)

.PHONY: page
page: build/render_page
	./build/render_page build/page.html build/wifi.html build/wifi_lan.html
	@echo "wrote test/build/page.html, wifi.html (over the soft-AP) and wifi_lan.html (over the LAN), and"
	@echo "wifi_new.html, wifi_joining.html, wifi_fail.html (the soft-AP page in other states)"

# macOS only: attach every image test_vdisk wrote, run fsck_msdos -n on it, mount it read-only and
# compare cobra.csv byte for byte (hdiutil / diskutil; no root needed).
vdisk-mount: build/test_vdisk
	./build/test_vdisk > /dev/null
	./vdisk_mount.sh build/vdisk/manifest.txt
