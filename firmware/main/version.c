/* The only file that includes the per-build header, so only it recompiles. */
#include "version.h"

#include <stdint.h>
#include <stdio.h>

#include "esp_mac.h"

#if __has_include("generated/build_version.h")
#include "generated/build_version.h"
#else
#define BRIDGE_BUILD_VERSION "unknown"   /* built without scripts/ota_build.py */
#define BRIDGE_BUILD_TIME    "unknown"
#endif

const char *bridge_version(void)
{
    return BRIDGE_BUILD_VERSION;
}

const char *bridge_build_time(void)
{
    return BRIDGE_BUILD_TIME;
}

const char *bridge_device_id(void)
{
    static char id[13];
    if (!id[0]) {
        uint8_t mac[6] = { 0 };
        char tmp[13];
        esp_efuse_mac_get_default(mac);
        snprintf(tmp, sizeof(tmp), "%02x%02x%02x%02x%02x%02x", mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
        for (int i = 12; i >= 0; i--) id[i] = tmp[i];   /* id[0] last: a concurrent caller sees "" or all of it */
    }
    return id;
}
