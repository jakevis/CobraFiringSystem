# Plain C, no ESP-IDF dependencies: also built by firmware/test/Makefile on the host.
idf_component_register(SRCS "cobra_proto.c"
                       INCLUDE_DIRS "include")
# Settings messages (0x23, 0x27, 0x80, 0x81) exist in the policy only with
# Kconfig BRIDGE_CONTROL_SETTINGS (main/Kconfig.projbuild). Without it the
# source defaults to 0 (refused).
if(CONFIG_BRIDGE_CONTROL_SETTINGS)
    target_compile_definitions(${COMPONENT_LIB} PRIVATE COBRA_SETTINGS_ENABLED=1)
endif()
# Settings also covers the script attributes 0x28, 0x29, 0x2A and module
# disable 0x32. Firing messages (0x21, 0x22, 0x25, 0x67, 0x71 and the script
# controls 0x64, 0x68-0x70, 0x72-0x75, 0x78) likewise with Kconfig
# BRIDGE_CONTROL_FIRING.
if(CONFIG_BRIDGE_CONTROL_FIRING)
    target_compile_definitions(${COMPONENT_LIB} PRIVATE COBRA_FIRING_ENABLED=1)
endif()
# Maintenance messages (0x24 reboot, 0x77 clear scripts) with Kconfig
# BRIDGE_CONTROL_MAINT.
if(CONFIG_BRIDGE_CONTROL_MAINT)
    target_compile_definitions(${COMPONENT_LIB} PRIVATE COBRA_MAINT_ENABLED=1)
endif()
