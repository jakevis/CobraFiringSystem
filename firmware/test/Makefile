# Host unit tests for the protocol core and the status LED logic. Needs only a C compiler:
#     make -C firmware/test
CC ?= cc
CFLAGS ?= -std=c99 -Wall -Wextra -Werror -Wconversion -O1 -g -fsanitize=address,undefined
PROTO := ../components/cobra_proto

build/test_cobra_proto: test_cobra_proto.c $(PROTO)/cobra_proto.c $(PROTO)/include/cobra_proto.h
	@mkdir -p build
	$(CC) $(CFLAGS) -I$(PROTO)/include -o $@ test_cobra_proto.c $(PROTO)/cobra_proto.c

build/test_status_led: test_status_led.c ../main/status_led_logic.c ../main/status_led_logic.h ../main/bridge_state.h $(PROTO)/cobra_proto.c
	@mkdir -p build
	$(CC) $(CFLAGS) -I$(PROTO)/include -I../main -o $@ test_status_led.c ../main/status_led_logic.c $(PROTO)/cobra_proto.c

.PHONY: test clean
test: build/test_cobra_proto build/test_status_led
	./build/test_cobra_proto
	./build/test_status_led

clean:
	rm -rf build

.DEFAULT_GOAL := test

# Render the diagnostics page from the verified session, to look at the layout.
build/render_page: render_page.c ../main/page.c ../main/page.h ../main/bridge_state.h ../main/status_led_logic.c ../main/status_led_logic.h $(PROTO)/cobra_proto.c
	@mkdir -p build
	$(CC) $(CFLAGS) -Wno-conversion -I$(PROTO)/include -I../main -o $@ render_page.c ../main/page.c ../main/status_led_logic.c $(PROTO)/cobra_proto.c

.PHONY: page
page: build/render_page
	./build/render_page build/page.html
	@echo "wrote test/build/page.html"
