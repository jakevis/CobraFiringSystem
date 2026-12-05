#pragma once

/* The build version: "<git describe>+<UTC build time>", different for every
   build (scripts/ota_build.py), at most 31 characters. */
const char *bridge_version(void);
/* Build time, ISO 8601 UTC. */
const char *bridge_build_time(void);
/* This board's fixed id: the factory MAC from eFuse as 12 lowercase hex digits, no
   separators. Unchanged by restarts, updates and network moves, so a client can key
   its own data (e.g. its copy of the scene library) on it rather than on an address. */
const char *bridge_device_id(void);
