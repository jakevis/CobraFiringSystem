/*
 * ECDSA P-256 check of an OTA image hash (mbedtls). Kept apart from ota.c so
 * it also builds on the host against ESP-IDF's mbedtls sources
 * (firmware/test/test_ota_verify.c).
 */
#pragma once

#include <stdbool.h>
#include <stdint.h>

/* true if sig (r || s, 32 bytes each, big-endian) is a valid ECDSA P-256
   signature of hash (SHA-256, 32 bytes) under pubkey (0x04 || X || Y). */
bool ota_sig_verify(const uint8_t hash[32], const uint8_t sig[64], const uint8_t pubkey[65]);
