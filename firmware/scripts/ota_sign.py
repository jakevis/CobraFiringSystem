#!/usr/bin/env python3
"""OTA image signing for the bridge firmware (see firmware/README.md,
"Over-the-air updates").

The signature is ECDSA P-256 over SHA-256 of the whole firmware.bin, stored as
128 hex characters (r || s, 32 bytes each, big-endian) in firmware.bin.sig.
The firmware checks it with the public key compiled in from
main/generated/ota_pubkey.h (written by `pubkey-header`).

Needs the `cryptography` package; PlatformIO's ESP-IDF Python environment has
it, and scripts/ota_build.py runs this file with that interpreter.

    ota_sign.py pubkey-header KEY.pem OUT.h
    ota_sign.py sign KEY.pem firmware.bin firmware.bin.sig
    ota_sign.py verify KEY.pem firmware.bin firmware.bin.sig
"""
import hashlib
import os
import sys

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import (Prehashed, decode_dss_signature,
                                                             encode_dss_signature)


def load_key(path):
    with open(path, "rb") as f:
        key = serialization.load_pem_private_key(f.read(), password=None)
    if not isinstance(key, ec.EllipticCurvePrivateKey) or key.curve.name != "secp256r1":
        sys.exit("ota_sign: {} is not an ECDSA P-256 (prime256v1) private key".format(path))
    return key


def public_point(key):
    """65 bytes: 0x04 || X || Y."""
    return key.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)


def write_if_changed(path, text):
    try:
        with open(path) as f:
            if f.read() == text:
                return False
    except OSError:
        pass
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with open(path, "w") as f:
        f.write(text)
    return True


def pubkey_header(key_path, out_path):
    pub = public_point(load_key(key_path))
    fp = hashlib.sha256(pub).hexdigest()[:16]
    rows = []
    for i in range(0, len(pub), 13):
        rows.append("    " + " ".join("0x{:02x},".format(b) for b in pub[i:i + 13]))
    text = (
        "/* Written by scripts/ota_sign.py from keys/ota_signing_key.pem. Do not edit; not in git. */\n"
        "#pragma once\n#include <stdint.h>\n\n"
        "/* ECDSA P-256 public key for OTA images, uncompressed point (0x04 || X || Y). */\n"
        "static const uint8_t OTA_PUBKEY[65] = {\n" + "\n".join(rows) + "\n};\n"
        "/* First 16 hex digits of SHA-256 over the 65 bytes above. */\n"
        "#define OTA_PUBKEY_FINGERPRINT \"" + fp + "\"\n"
    )
    changed = write_if_changed(out_path, text)
    print("ota_sign: public key fingerprint {}{}".format(fp, "" if changed else " (header unchanged)"))


def sign(key_path, bin_path, sig_path):
    key = load_key(key_path)
    with open(bin_path, "rb") as f:
        data = f.read()
    digest = hashlib.sha256(data).digest()
    r, s = decode_dss_signature(key.sign(digest, ec.ECDSA(Prehashed(hashes.SHA256()))))
    raw = r.to_bytes(32, "big") + s.to_bytes(32, "big")
    with open(sig_path, "w") as f:
        f.write(raw.hex() + "\n")
    verify(key_path, bin_path, sig_path, quiet=True)
    print("ota_sign: signed {} ({} bytes, sha256 {}) -> {}".format(
        os.path.basename(bin_path), len(data), digest.hex()[:16], os.path.basename(sig_path)))


def verify(key_path, bin_path, sig_path, quiet=False):
    key = load_key(key_path)
    with open(bin_path, "rb") as f:
        digest = hashlib.sha256(f.read()).digest()
    with open(sig_path) as f:
        raw = bytes.fromhex(f.read().strip())
    if len(raw) != 64:
        sys.exit("ota_sign: {} does not hold a 64-byte signature".format(sig_path))
    der = encode_dss_signature(int.from_bytes(raw[:32], "big"), int.from_bytes(raw[32:], "big"))
    try:
        key.public_key().verify(der, digest, ec.ECDSA(Prehashed(hashes.SHA256())))
    except InvalidSignature:
        sys.exit("ota_sign: signature in {} does NOT match {}".format(sig_path, bin_path))
    if not quiet:
        print("ota_sign: signature OK")


def main(argv):
    if len(argv) == 4 and argv[1] == "pubkey-header":
        pubkey_header(argv[2], argv[3])
    elif len(argv) == 5 and argv[1] == "sign":
        sign(argv[2], argv[3], argv[4])
    elif len(argv) == 5 and argv[1] == "verify":
        verify(argv[2], argv[3], argv[4])
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main(sys.argv)
