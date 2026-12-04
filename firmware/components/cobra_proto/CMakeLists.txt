# Plain C, no ESP-IDF dependencies: also built by firmware/test/Makefile on the host.
idf_component_register(SRCS "cobra_proto.c"
                       INCLUDE_DIRS "include")
