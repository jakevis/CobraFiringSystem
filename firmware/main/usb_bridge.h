#pragma once

#include <stdbool.h>

/* Install the USB host stack and the CDC-ACM driver, and start the session task. */
void usb_bridge_start(void);

/*
 * Before a planned restart (OTA): drop DTR/RTS, close the 18R2, power the
 * root port off and wait CONFIG_BRIDGE_USB_PORT_OFF_MS, so the remote sees
 * the host go away. Sends no data to the remote. Bounded: if the USB task
 * does not answer within about 2 s the port is powered off from here.
 * Returns false if the USB task did not answer. USB stays down afterwards.
 */
bool usb_bridge_shutdown(void);
