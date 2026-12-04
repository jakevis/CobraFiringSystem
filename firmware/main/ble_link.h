#pragma once

/* Start the read-only Bluetooth LE status link (NimBLE peripheral). Logs and
   returns on failure; the rest of the bridge keeps running without it. */
void ble_link_start(void);
