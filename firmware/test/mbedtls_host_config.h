/* Minimal mbedtls configuration for building main/ota_verify.c on the host
   against ESP-IDF's own mbedtls sources (test_ota_verify.c). Only what the
   ECDSA P-256 check needs. */
#define MBEDTLS_BIGNUM_C
#define MBEDTLS_ECP_C
#define MBEDTLS_ECDSA_C
#define MBEDTLS_ASN1_PARSE_C
#define MBEDTLS_ASN1_WRITE_C
#define MBEDTLS_ECP_DP_SECP256R1_ENABLED
#define MBEDTLS_ECP_NIST_OPTIM
