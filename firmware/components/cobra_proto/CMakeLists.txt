# Plain C, no ESP-IDF dependencies: also built by firmware/test/Makefile on the host.
idf_component_register(SRCS "cobra_proto.c"
                       INCLUDE_DIRS "include")
# Settings messages (0x23, 0x27, 0x80, 0x81) exist in the policy only with
# Kconfig BRIDGE_CONTROL_SETTINGS (main/Kconfig.projbuild). Without it the
# source defaults to 0 (refused).
if(CONFIG_BRIDGE_CONTROL_SETTINGS)
    target_compile_definitions(${COMPONENT_LIB} PRIVATE COBRA_SETTINGS_ENABLED=1)
endif()
# Firing messages (0x21, 0x22, 0x25, 0x67, 0x71) likewise with Kconfig
# BRIDGE_CONTROL_FIRING.
if(CONFIG_BRIDGE_CONTROL_FIRING)
    target_compile_definitions(${COMPONENT_LIB} PRIVATE COBRA_FIRING_ENABLED=1)
endif()
