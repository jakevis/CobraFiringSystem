#pragma once

/* The build version: "<git describe>+<UTC build time>", different for every
   build (scripts/ota_build.py), at most 31 characters. */
const char *bridge_version(void);
/* Build time, ISO 8601 UTC. */
const char *bridge_build_time(void);
