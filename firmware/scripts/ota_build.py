# PlatformIO post-script (see platformio.ini and README, "Over-the-air updates").
#
# When PlatformIO reads it (before anything is compiled):
#   - main/generated/build_version.h: a version string that changes on every
#     build, "<git describe>+<UTC time>", and the build time. main/version.c
#     is the only file that includes it.
#   - main/generated/ota_pubkey.h: the OTA public key, from
#     keys/ota_signing_key.pem (only rewritten when the key changes).
# After firmware.bin is linked:
#   - firmware.bin.sig: ECDSA P-256 signature (hex) over SHA-256 of firmware.bin.
#   - bridge_version.txt: the version string of that firmware.bin, for
#     tools/deploy.py.
#
# The signing key never goes into git. Without it the build stops here.
import datetime
import os
import subprocess
import sys

Import("env")  # noqa: F821  (provided by PlatformIO)

project_dir = env.subst("$PROJECT_DIR")  # noqa: F821
build_dir = env.subst("$BUILD_DIR")  # noqa: F821
key_path = os.path.join(project_dir, "keys", "ota_signing_key.pem")
gen_dir = os.path.join(project_dir, "main", "generated")
sign_script = os.path.join(project_dir, "scripts", "ota_sign.py")
python = env.subst("$ESPIDF_PYTHONEXE") or sys.executable  # noqa: F821  (has `cryptography`)

VERSION_MAX = 31   # esp_app_desc_t.version is 32 bytes; keep ours the same size

if not os.path.isfile(key_path):
    sys.stderr.write(
        "\nError: OTA signing key not found: {}\n"
        "Every image must be signed. If you have the key, copy it there.\n"
        "To start over with a NEW key (boards running images signed with the old key will\n"
        "then only accept a new image over the cable, see README):\n"
        "    mkdir -p keys && chmod 700 keys\n"
        "    openssl ecparam -name prime256v1 -genkey -noout -out keys/ota_signing_key.pem\n\n".format(key_path))
    env.Exit(1)  # noqa: F821


def git_describe():
    try:
        out = subprocess.run(["git", "describe", "--always", "--dirty", "--abbrev=7"], cwd=project_dir,
                             capture_output=True, text=True, timeout=10)
        if out.returncode == 0 and out.stdout.strip():
            return out.stdout.strip()
    except (OSError, subprocess.SubprocessError):
        pass
    return "nogit"


def make_version(describe, now):
    stamp = now.strftime("%Y%m%d.%H%M%S")
    head = describe[:VERSION_MAX - len(stamp) - 1]
    return head + "+" + stamp


now = datetime.datetime.now(datetime.timezone.utc)
version = make_version(git_describe(), now)
build_time = now.strftime("%Y-%m-%dT%H:%M:%SZ")

os.makedirs(gen_dir, exist_ok=True)
with open(os.path.join(gen_dir, "build_version.h"), "w") as f:
    f.write("/* Written by scripts/ota_build.py on every build. Do not edit; not in git. */\n"
            "#pragma once\n"
            "#define BRIDGE_BUILD_VERSION \"{}\"\n"
            "#define BRIDGE_BUILD_TIME \"{}\"\n".format(version, build_time))
print("ota_build: firmware version {}".format(version))

rc = subprocess.call([python, sign_script, "pubkey-header", key_path, os.path.join(gen_dir, "ota_pubkey.h")])
if rc != 0:
    sys.stderr.write("Error: could not write the OTA public key header (exit {})\n".format(rc))
    env.Exit(1)  # noqa: F821


def sign_firmware(target, source, env):  # noqa: ARG001 (SCons signature)
    bin_path = str(target[0])
    rc = subprocess.call([python, sign_script, "sign", key_path, bin_path, bin_path + ".sig"])
    if rc != 0:
        return rc
    with open(os.path.join(build_dir, "bridge_version.txt"), "w") as f:
        f.write(version + "\n")
    return 0


env.AddPostAction("$BUILD_DIR/${PROGNAME}.bin", sign_firmware)  # noqa: F821
