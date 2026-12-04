/* The only file that includes the per-build header, so only it recompiles. */
#include "version.h"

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
