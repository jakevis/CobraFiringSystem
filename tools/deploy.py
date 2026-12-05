#!/usr/bin/env python3
"""Build the bridge firmware and push it to the board over WiFi (signed OTA),
or print the board's status. Standard library only.

    python3 tools/deploy.py                     # build, upload, wait until the new image is verified
    python3 tools/deploy.py --no-build          # upload the last build
    python3 tools/deploy.py --host 192.168.1.50 # if mDNS (cobra-bridge.local) does not resolve
    python3 tools/deploy.py --status            # print GET /api/status readably
    python3 tools/deploy.py --status --frames   # ... and the raw frame log
    python3 tools/deploy.py --selftest          # offline checks against a fake board on 127.0.0.1
    python3 tools/deploy.py --overwrite-data    # upload even if the image would overwrite the stored
                                                # scene library / cobra.csv (see below)

What a deploy does (see firmware/README.md, "Over-the-air updates"):
 1. `pio run` in firmware/ (unless --no-build). The build signs firmware.bin
    with firmware/keys/ota_signing_key.pem and writes firmware.bin.sig and
    bridge_version.txt next to it.
 2. GET /api/version: the board must be reachable and its running image
    verified (a new image is marked valid 20 s after it boots).
 3. Size check: the board reports in /api/version the largest image that
    keeps the scene library and the drive-mode cobra.csv, which live in the
    tail of the slot the image goes to ("image_max"). The headroom is printed
    on every deploy; a bigger image is refused before anything is sent,
    unless --overwrite-data (the board refuses it too without that).
    POST /api/ota with the image and its signature (X-Signature header).
    The board checks image and signature, switches the boot slot, reboots.
 4. Polls /api/version until the board reports the new version AND
    "verified" (it has run 20 s with web server and USB host up). If it comes
    back on the old version instead, the new image was rolled back.

Exit codes: 0 done, 1 build or local error, 2 board not reachable,
3 upload rejected, 4 rolled back, 5 timed out / unexpected version.
"""
import argparse
import http.client
import json
import os
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request

EXIT_OK, EXIT_LOCAL, EXIT_UNREACHABLE, EXIT_REJECTED, EXIT_ROLLED_BACK, EXIT_TIMEOUT = 0, 1, 2, 3, 4, 5

TOOLS_DIR = os.path.dirname(os.path.abspath(__file__))
FIRMWARE_DIR = os.path.join(os.path.dirname(TOOLS_DIR), "firmware")
BUILD_DIR = os.path.join(FIRMWARE_DIR, ".pio", "build", "esp32s3")
PIO = os.path.expanduser("~/.platformio/penv/bin/pio")
DEFAULT_HOST = "cobra-bridge.local"
VALIDATE_S = 20            # the firmware marks a new image valid after this long


class Fatal(Exception):
    def __init__(self, code, text):
        super().__init__(text)
        self.code = code


def log(text="", end="\n"):
    print(text, end=end, file=sys.stderr, flush=True)


# ------------------------------------------------------------------ HTTP

def split_host(host):
    """'name', 'name:port', '1.2.3.4:8080' -> (name, port)."""
    if host.count(":") == 1:
        name, port = host.rsplit(":", 1)
        return name, int(port)
    return host, 80


def http_get(host, path, timeout=5.0):
    name, port = split_host(host)
    with urllib.request.urlopen("http://{}:{}{}".format(name, port, path), timeout=timeout) as r:
        return r.read()


def get_version(host, timeout=5.0):
    v = json.loads(http_get(host, "/api/version", timeout).decode("ascii", "replace"))
    if not isinstance(v, dict) or "version" not in v:
        raise ValueError("unexpected /api/version reply")
    return v


def upload(host, data, sig_hex, progress=True, timeout=60.0, overwrite=False):
    """POST /api/ota. Returns (http status, reply dict)."""
    name, port = split_host(host)
    conn = http.client.HTTPConnection(name, port, timeout=timeout)
    total = len(data)
    sent = 0
    try:
        conn.putrequest("POST", "/api/ota")
        conn.putheader("Content-Type", "application/octet-stream")
        conn.putheader("Content-Length", str(total))
        conn.putheader("X-Signature", sig_hex)
        if overwrite:
            conn.putheader("X-Overwrite-Data", "yes")
        conn.endheaders()
        t0 = time.monotonic()
        step = 16 * 1024
        try:
            while sent < total:
                conn.send(data[sent:sent + step])
                sent = min(total, sent + step)
                if progress:
                    rate = sent / max(time.monotonic() - t0, 1e-3) / 1024
                    log("\r  uploading {:3d}%  {:5d} / {} KB  {:4.0f} KB/s".format(
                        sent * 100 // total, sent // 1024, total // 1024, rate), end="")
        except (BrokenPipeError, ConnectionResetError):
            pass   # the board answered early (rejected); read its reply below
        if progress:
            log()
        resp = conn.getresponse()
        body = resp.read().decode("ascii", "replace")
        try:
            reply = json.loads(body)
        except ValueError:
            reply = {"ok": False, "error": body.strip()[:200] or resp.reason}
        return resp.status, reply
    except (OSError, http.client.HTTPException) as e:
        raise Fatal(EXIT_UNREACHABLE, "upload failed after {} of {} bytes: {}".format(sent, total, e))
    finally:
        conn.close()


# --------------------------------------------------------------- build

def run_build():
    if not os.path.isfile(PIO):
        raise Fatal(EXIT_LOCAL, "PlatformIO not found at {}".format(PIO))
    log("building: pio run (in {})".format(FIRMWARE_DIR))
    rc = subprocess.call([PIO, "run"], cwd=FIRMWARE_DIR)
    if rc != 0:
        raise Fatal(EXIT_LOCAL, "build failed (pio run exit {})".format(rc))


def read_build(build_dir=BUILD_DIR):
    """(image bytes, signature hex, version) of the last build, checked for consistency."""
    bin_path = os.path.join(build_dir, "firmware.bin")
    sig_path = bin_path + ".sig"
    ver_path = os.path.join(build_dir, "bridge_version.txt")
    for p in (bin_path, sig_path, ver_path):
        if not os.path.isfile(p):
            raise Fatal(EXIT_LOCAL, "{} missing: build first (without --no-build)".format(p))
    for p in (sig_path, ver_path):
        if os.path.getmtime(p) + 1 < os.path.getmtime(bin_path):
            raise Fatal(EXIT_LOCAL, "{} is older than firmware.bin; rebuild".format(os.path.basename(p)))
    with open(bin_path, "rb") as f:
        data = f.read()
    with open(sig_path) as f:
        sig = f.read().strip()
    with open(ver_path) as f:
        version = f.read().strip()
    if len(sig) != 128 or any(c not in "0123456789abcdefABCDEF" for c in sig):
        raise Fatal(EXIT_LOCAL, "{} does not hold a 128-hex-digit signature".format(sig_path))
    if not data or data[0] != 0xE9:
        raise Fatal(EXIT_LOCAL, "{} is not an ESP app image".format(bin_path))
    if not version:
        raise Fatal(EXIT_LOCAL, "{} is empty".format(ver_path))
    return data, sig, version


# --------------------------------------------------------------- deploy

def classify(v, expected, old_version, old_up_ms, elapsed_ms, saw_down):
    """What one /api/version reply after the upload means:
    'done', 'pending' (new image, not yet verified), 'not_rebooted',
    'rolled_back' or 'unexpected'."""
    ver = v.get("version")
    if ver == expected:
        return "done" if v.get("verified") else "pending"
    # Rebooted since the upload: it was unreachable for a while, or its uptime is shorter than the time since.
    # (Without a reboot the uptime would be old_up_ms + elapsed_ms.)
    rebooted = saw_down or (isinstance(v.get("up_ms"), int) and v["up_ms"] < elapsed_ms <= old_up_ms + elapsed_ms)
    if ver == old_version:
        return "rolled_back" if rebooted else "not_rebooted"
    return "unexpected"


def wait_until_verified(host, timeout_s, poll_s=1.0):
    """Before uploading: the running image must be verified (the board refuses OTA otherwise)."""
    deadline = time.monotonic() + timeout_s
    while True:
        v = get_version(host)
        if not v.get("pending_verify"):
            return v
        if time.monotonic() > deadline:
            raise Fatal(EXIT_TIMEOUT, "the board's running image {} is still pending verification".format(v["version"]))
        log("board is running a new image still pending verification; waiting ...")
        time.sleep(poll_s)


def stored_data(host):
    """What the board keeps in the slot tails, in words (best effort)."""
    parts = []
    try:
        i = json.loads(http_get(host, "/api/library/info"))
        parts.append("the scene library (rev {}, {} bytes)".format(i["rev"], i["bytes"]) if i.get("rev")
                     else "the scene library area (empty now)")
    except (OSError, ValueError, KeyError, urllib.error.URLError, http.client.HTTPException):
        parts.append("the scene library")
    try:
        d = json.loads(http_get(host, "/api/drive").decode().splitlines()[0])
        csv = d.get("csv")
        parts.append("the stored cobra.csv ({} bytes)".format(csv["bytes"]) if csv else "the cobra.csv store (empty now)")
    except (OSError, ValueError, KeyError, IndexError, urllib.error.URLError, http.client.HTTPException):
        parts.append("the stored cobra.csv")
    return parts


def check_room(host, before, size, overwrite=False, image_max=None):
    """Print the headroom; refuse (Fatal) an image that would overwrite the stored data unless overwrite."""
    limit = image_max if image_max is not None else before.get("image_max")
    if not limit:
        log("size check skipped: the board's firmware does not report its limit (image_max)")
        return
    csv_from = before.get("csv_from") or 0
    test = " (test limit)" if image_max is not None else ""
    if size <= limit:
        log("image {} KB, limit {} KB{}: {} KB to spare before the stored data".format(
            size // 1024, limit // 1024, test, (limit - size) // 1024))
        return
    stored = stored_data(host)
    lost = stored if (csv_from and size > csv_from) else stored[:1]
    text = ("the image is {} bytes, {} over the limit of {}{}: uploading it would overwrite {} in the slot it "
            "goes to".format(size, size - limit, limit, test, " and ".join(lost)))
    if not overwrite:
        raise Fatal(EXIT_REJECTED, "refused: " + text + ". Nothing was sent. --overwrite-data uploads it anyway.")
    log("WARNING (--overwrite-data): " + text)


def deploy(host, data, sig, expected, timeout_s=120.0, poll_s=1.0, progress=True, overwrite=False, image_max=None):
    try:
        before = wait_until_verified(host, timeout_s=VALIDATE_S + 15, poll_s=poll_s)
    except (OSError, ValueError, urllib.error.URLError) as e:
        raise Fatal(EXIT_UNREACHABLE, "cannot reach the board at {}: {}".format(host, e))
    old = before["version"]
    log("board {}: running {} on {} (up {:.0f} s)".format(host, old, before.get("partition"), before.get("up_ms", 0) / 1000))
    if old == expected:
        log("the board already runs {}; nothing to do".format(expected))
        return EXIT_OK
    check_room(host, before, len(data), overwrite, image_max)
    log("uploading {} ({} bytes)".format(expected, len(data)))

    t_upload = time.monotonic()
    status, reply = upload(host, data, sig, progress=progress, overwrite=overwrite)
    if status != 200 or not reply.get("ok"):
        raise Fatal(EXIT_REJECTED, "board rejected the image (HTTP {}): {}{}".format(
            status, reply.get("error", "?"), " - " + reply["detail"] if reply.get("detail") else ""))
    log("board: {}".format(reply.get("detail") or reply.get("result")))

    log("waiting for the board to reboot and verify the new image ...")
    deadline = t_upload + timeout_s
    saw_down = False
    said_pending = False
    last = None
    while time.monotonic() < deadline:
        time.sleep(poll_s)
        try:
            v = get_version(host, timeout=3.0)
        except (OSError, ValueError, urllib.error.URLError, http.client.HTTPException):
            saw_down = True
            continue
        last = v
        state = classify(v, expected, old, before.get("up_ms", 0), int((time.monotonic() - t_upload) * 1000), saw_down)
        if state == "done":
            log("OK: {} is running on {} and verified".format(expected, v.get("partition")))
            return EXIT_OK
        if state == "pending" and not said_pending:
            log("new image booted on {}; marked valid after {} s of running ...".format(v.get("partition"), VALIDATE_S))
            said_pending = True
        if state == "rolled_back":
            raise Fatal(EXIT_ROLLED_BACK, "board rolled back to previous version {} (the new image{} did not stay up "
                        "for {} s; check the UART log)".format(
                            old, " in " + v["rolled_back_from"] if v.get("rolled_back_from") else "", VALIDATE_S))
        if state == "unexpected":
            raise Fatal(EXIT_TIMEOUT, "board runs {}, expected {}".format(v.get("version"), expected))
    if last is None:
        raise Fatal(EXIT_TIMEOUT, "board did not come back within {:.0f} s".format(timeout_s))
    if last.get("version") == old:
        raise Fatal(EXIT_TIMEOUT, "board still runs the old version {} after {:.0f} s (did it reboot?)".format(old, timeout_s))
    raise Fatal(EXIT_TIMEOUT, "new image {} not verified within {:.0f} s".format(expected, timeout_s))


# --------------------------------------------------------------- status

def parse_lines(raw):
    out = []
    for text in raw.decode("ascii", "replace").splitlines():
        text = text.strip()
        if not text:
            continue
        try:
            msg = json.loads(text)
        except ValueError:
            continue
        if isinstance(msg, dict) and isinstance(msg.get("t"), str):
            out.append(msg)
    return out


def format_net(n):
    if not n:
        return "Network: no net line"
    sta = n.get("sta", "?")
    if sta == "not_configured":
        line = "Network: no home network saved"
    else:
        line = "Network: {} {}".format(sta.replace("_", " "), json.dumps(n.get("ssid")))
        if n.get("ip"):
            line += "  |  {}  |  RSSI {}".format(n["ip"], "{} dBm".format(n["rssi"]) if n.get("rssi") else "-")
        if sta == "retry_wait":
            line += "  |  {} failed attempt(s), reason {}".format(n.get("retries"), n.get("reason"))
    line += "  |  {}.local{}  |  soft-AP {}".format(n.get("hostname"), "" if n.get("mdns") else " (mDNS off)",
                                                    n.get("ap_ssid"))
    return line


def format_version(v):
    if not v:
        return "Firmware: /api/version not available"
    s = "Firmware: {} on {} ({})".format(v.get("version"), v.get("partition"),
                                         "verified" if v.get("verified") else "PENDING VERIFICATION")
    if v.get("rolled_back_from"):
        s += "  |  image in {} was rolled back".format(v["rolled_back_from"])
    return s


def format_status(msgs, host, version=None):
    """Readable summary, reusing tools/ble_status.py's formatting (it only imports bleak when connecting)."""
    try:
        sys.path.insert(0, TOOLS_DIR)
        import ble_status
        st = ble_status.Status()
        for m in msgs:
            st.apply(m)
        body = ble_status.format_summary(st, host)
    except Exception as e:   # noqa: BLE001  (fall back to the raw lines)
        body = "(summary not available: {})\n".format(e) + "\n".join(json.dumps(m) for m in msgs)
    net = next((m for m in msgs if m.get("t") == "net"), None)
    lines = body.split("\n")
    return "\n".join(lines[:1] + [format_version(version), format_net(net)] + lines[1:])


def format_frames(msgs):
    try:
        sys.path.insert(0, TOOLS_DIR)
        import ble_status
        st = ble_status.Status()
        for m in msgs:
            st.apply(m)
        return ble_status.format_frames(st)
    except Exception:   # noqa: BLE001
        return "\n".join(json.dumps(m) for m in msgs)


def show_status(host, frames=False, raw=False):
    try:
        status = http_get(host, "/api/status")
        version = None
        try:
            version = get_version(host)
        except (OSError, ValueError, urllib.error.URLError):
            pass
        frame_raw = http_get(host, "/api/frames") if frames else b""
    except (OSError, urllib.error.URLError) as e:
        raise Fatal(EXIT_UNREACHABLE, "cannot reach the board at {}: {}".format(host, e))
    if raw:
        sys.stdout.write(status.decode("ascii", "replace"))
        if version:
            print(json.dumps(version))
        sys.stdout.write(frame_raw.decode("ascii", "replace"))
        return EXIT_OK
    print(format_status(parse_lines(status), host, version))
    if frames:
        print()
        print(format_frames(parse_lines(frame_raw)))
    return EXIT_OK


# ------------------------------------------------------------- selftest

def selftest():
    import hashlib
    import tempfile
    import threading
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    checks = [0]

    def check(cond, what):
        checks[0] += 1
        if not cond:
            raise AssertionError(what)

    # classify()
    check(classify({"version": "N", "verified": True}, "N", "O", 50000, 3000, False) == "done", "done")
    check(classify({"version": "N", "verified": False}, "N", "O", 50000, 3000, False) == "pending", "pending")
    check(classify({"version": "O", "up_ms": 52000}, "N", "O", 50000, 3000, False) == "not_rebooted", "not rebooted")
    check(classify({"version": "O", "up_ms": 1500}, "N", "O", 50000, 3000, False) == "rolled_back", "rolled back")
    check(classify({"version": "O", "up_ms": 99999}, "N", "O", 50000, 3000, True) == "rolled_back", "down then old")
    check(classify({"version": "X"}, "N", "O", 0, 0, False) == "unexpected", "unexpected")
    check(split_host("cobra-bridge.local") == ("cobra-bridge.local", 80), "host")
    check(split_host("127.0.0.1:8080") == ("127.0.0.1", 8080), "host:port")

    # read_build()
    with tempfile.TemporaryDirectory() as d:
        img = bytes([0xE9]) + os.urandom(3000)
        with open(os.path.join(d, "firmware.bin"), "wb") as f:
            f.write(img)
        with open(os.path.join(d, "firmware.bin.sig"), "w") as f:
            f.write("ab" * 64 + "\n")
        with open(os.path.join(d, "bridge_version.txt"), "w") as f:
            f.write("abc1234+20261204.120000\n")
        check(read_build(d) == (img, "ab" * 64, "abc1234+20261204.120000"), "read_build")
        with open(os.path.join(d, "firmware.bin.sig"), "w") as f:
            f.write("zz" * 64)
        try:
            read_build(d)
            check(False, "bad signature file accepted")
        except Fatal:
            checks[0] += 1

    # Status formatting from API lines (as the firmware's host test produces them).
    sample = (b'{"t":"hello","v":1,"fw":"cobra_bridge","fw_ver":"d8d8ed6+20261204.1","up_ms":5000,"read_only":true}\n'
              b'{"t":"net","sta":"connected","ssid":"Home","ip":"192.168.1.50","rssi":-61,"retries":0,"reason":0,'
              b'"hostname":"cobra-bridge","mdns":true,"ap_ssid":"cobra-bridge-1A2B"}\n'
              b'{"t":"bridge","up_ms":5000,"usb":"open","vid":"2504","pid":"0300","led":"answering",'
              b'"led_words":"green (remote answering)","opens":1,"rx":10,"tx":2,"junk":0,"last_rx_ago_ms":100,'
              b'"refused":0,"tx_err":0,"watchdog":0,"modules":1,"stale":0,"open_err":null}\n'
              b'{"t":"remote","type":1,"type_name":"18R2","fw":"1.2.3a","channel":7,"mode":"TEST","mode_raw":1,'
              b'"battery":9,"status_age_ms":200,"hb":null}\n'
              b'{"t":"module","id":7,"type":"18M","bank":null,"channel":7,"batt":[9,9],"signal_dbm":-40,'
              b'"igniter":"clip-on","volts":3.3,"key":"TEST","armed":false,"cont":[1,2],"heard_ms":800,"stale":false}\n'
              b'{"t":"modules_end","n":1,"ids":[7]}\n'
              b'not json\n')
    msgs = parse_lines(sample)
    check([m["t"] for m in msgs] == ["hello", "net", "bridge", "remote", "module", "modules_end"], "parse_lines")
    text = format_status(msgs, "cobra-bridge.local", {"version": "d8d8ed6+20261204.1", "partition": "ota_0",
                                                       "verified": True})
    check("Network: connected \"Home\"  |  192.168.1.50  |  RSSI -61 dBm" in text, "net line: " + text)
    check("Firmware: d8d8ed6+20261204.1 on ota_0 (verified)" in text, "version line")
    check("18R2" in text and "1.2.3a" in text, "remote via ble_status formatting: " + text)
    check(format_net({"sta": "not_configured", "hostname": "h", "mdns": True, "ap_ssid": "a"}).startswith(
        "Network: no home network saved"), "net not configured")

    # A fake board on 127.0.0.1: upload path, progress, reboot, verify, rollback, rejection.
    class Board:
        def __init__(self, scenario):
            self.scenario = scenario
            self.version = "OLD"
            self.verified = True
            self.up_t0 = time.monotonic() - 100
            self.received = None
            self.sig = None
            self.down_until = 0
            self.polls_after = 0
            self.image_max = 150 * 1024 if scenario in ("too_big", "overwrite") else 1507328
            self.overwrite_hdr = None
            self.csv_from = self.image_max + (32 * 1024 if scenario == "too_big" else 256 * 1024)

    def handler_for(board):
        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def _json(self, code, obj):
                body = (json.dumps(obj) + "\n").encode()
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self):
                if time.monotonic() < board.down_until:
                    self.close_connection = True
                    return self.wfile.write(b"")   # behaves like a dead socket for the client
                if self.path == "/api/library/info":
                    return self._json(200, {"rev": 6, "bytes": 1681, "max_bytes": 126976})
                if self.path == "/api/drive":
                    return self._json(200, {"t": "drive", "mode": "bridge", "csv": {"bytes": 158}})
                if self.path != "/api/version":
                    return self._json(404, {})
                if board.received is not None:
                    board.polls_after += 1
                    if board.scenario in ("ok", "overwrite") and board.polls_after >= 3:
                        board.verified = True
                    if board.scenario == "rollback" and board.polls_after >= 3:
                        board.version, board.verified, board.up_t0 = "OLD", True, time.monotonic()
                self._json(200, {"version": board.version, "verified": board.verified,
                                 "pending_verify": not board.verified, "partition": "ota_1",
                                 "rolled_back_from": "ota_1" if board.scenario == "rollback" and board.version == "OLD"
                                 and board.received is not None else None,
                                 "up_ms": int((time.monotonic() - board.up_t0) * 1000),
                                 "image_max": board.image_max, "csv_from": board.csv_from})

            def do_POST(self):
                n = int(self.headers.get("Content-Length", "0"))
                board.sig = self.headers.get("X-Signature")
                board.overwrite_hdr = self.headers.get("X-Overwrite-Data")
                if board.scenario == "reject":
                    self._json(403, {"ok": False, "error": "signature does not match", "detail": "fingerprint x"})
                    self.close_connection = True
                    return
                data = b""
                while len(data) < n:
                    chunk = self.rfile.read(min(65536, n - len(data)))
                    if not chunk:
                        break
                    data += chunk
                board.received = data
                self._json(200, {"ok": True, "result": "accepted", "detail": "rebooting in 1 s"})
                board.version, board.verified, board.up_t0 = "NEW", False, time.monotonic()
                board.down_until = time.monotonic() + 0.15

        return H

    image = bytes([0xE9]) + os.urandom(200 * 1024)
    said = []
    real_log = globals()["log"]
    globals()["log"] = lambda text="", end="\n": said.append(text)
    for scenario, expect_code in (("ok", None), ("rollback", EXIT_ROLLED_BACK), ("reject", EXIT_REJECTED),
                                  ("too_big", EXIT_REJECTED), ("overwrite", None)):
        board = Board(scenario)
        srv = ThreadingHTTPServer(("127.0.0.1", 0), handler_for(board))
        th = threading.Thread(target=srv.serve_forever, daemon=True)
        th.start()
        host = "127.0.0.1:{}".format(srv.server_address[1])
        said.clear()
        try:
            code = deploy(host, image, "cd" * 64, "NEW", timeout_s=10, poll_s=0.05, progress=False,
                          overwrite=scenario == "overwrite")
        except Fatal as f:
            code = f.code
            if scenario == "rollback":
                check("board rolled back to previous version OLD" in str(f), "rollback message: " + str(f))
            if scenario == "too_big":
                check("refused: the image is 204801 bytes, 51201 over the limit of 153600" in str(f) and
                      "scene library (rev 6, 1681 bytes) and the stored cobra.csv (158 bytes)" in str(f) and
                      "Nothing was sent" in str(f), "too_big message: " + str(f))
        finally:
            srv.shutdown()
            srv.server_close()
        check(code == (expect_code or EXIT_OK), "{}: exit {}".format(scenario, code))
        if scenario == "ok":
            check(any("image 200 KB, limit 1472 KB: 1271 KB to spare" in s for s in said), "headroom line: {}".format(said))
            check(board.overwrite_hdr is None, "no override header normally")
        if scenario == "too_big":
            check(board.received is None and board.sig is None, "too_big: nothing sent")
            continue
        if scenario == "overwrite":
            check(board.overwrite_hdr == "yes", "override header sent")
            check(any(s.startswith("WARNING (--overwrite-data)") for s in said), "override warning")
        if scenario != "reject":
            check(board.received is not None and hashlib.sha256(board.received).digest() ==
                  hashlib.sha256(image).digest(), scenario + ": image arrived intact")
        check(board.sig == "cd" * 64, scenario + ": signature header sent")

    # A test limit on the tool side refuses without the board's say.
    board = Board("ok")
    srv = ThreadingHTTPServer(("127.0.0.1", 0), handler_for(board))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        deploy("127.0.0.1:{}".format(srv.server_address[1]), image, "cd" * 64, "NEW", timeout_s=5, poll_s=0.05,
               progress=False, image_max=1000)
        check(False, "test limit ignored")
    except Fatal as f:
        check(f.code == EXIT_REJECTED and "(test limit)" in str(f) and board.received is None, "test limit: " + str(f))
    finally:
        srv.shutdown()
        srv.server_close()
    # An older board without image_max: no check, a note.
    said.clear()
    check_room("127.0.0.1:9", {"version": "O"}, 10 ** 7)
    check(any("size check skipped" in s for s in said), "no image_max")
    globals()["log"] = real_log

    # Unreachable host fails cleanly.
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    try:
        deploy("127.0.0.1:{}".format(port), image, "cd" * 64, "NEW", timeout_s=2, poll_s=0.05, progress=False)
        check(False, "unreachable accepted")
    except Fatal as f:
        check(f.code == EXIT_UNREACHABLE, "unreachable exit code")

    print("selftest: {} checks passed".format(checks[0]))
    return EXIT_OK


# ----------------------------------------------------------------- main

def build_parser():
    p = argparse.ArgumentParser(description="Build and push signed firmware to the COBRA bridge over WiFi, "
                                            "or show its status.")
    p.add_argument("--host", default=DEFAULT_HOST, help="board address (default %(default)s; name:port also works)")
    p.add_argument("--no-build", action="store_true", help="upload the last build instead of running pio run")
    p.add_argument("--timeout", type=float, default=120.0, help="seconds to wait for reboot + verification "
                                                                "(default %(default)s)")
    p.add_argument("--status", action="store_true", help="print the board's status (GET /api/status) and exit")
    p.add_argument("--restart", action="store_true", help="restart the board (POST /api/restart) and exit")
    p.add_argument("--hard-restart", action="store_true", help="full chip reset, like pressing RESET, and exit")
    p.add_argument("--frames", action="store_true", help="with --status: also print the raw frame log")
    p.add_argument("--json", action="store_true", help="with --status: print the raw JSON lines")
    p.add_argument("--selftest", action="store_true", help="run offline self-checks (fake board on 127.0.0.1)")
    p.add_argument("--overwrite-data", action="store_true",
                   help="upload even if the image is too big to keep the stored scene library and cobra.csv "
                        "(they are lost from the slot it goes to)")
    p.add_argument("--test-image-max", type=int, metavar="BYTES",
                   help="for testing the size check: use this limit instead of the board's (changes nothing on "
                        "the board)")
    return p


def main(argv=None):
    args = build_parser().parse_args(argv)
    try:
        if args.selftest:
            return selftest()
        if args.restart or args.hard_restart:
            import urllib.request
            req = urllib.request.Request("http://%s/api/restart%s" % (args.host, "?hard=1" if args.hard_restart else ""),
                                         data=b"", method="POST")
            print(urllib.request.urlopen(req, timeout=8).read().decode().strip())
            return 0
        if args.status:
            return show_status(args.host, frames=args.frames, raw=args.json)
        if not args.no_build:
            run_build()
        data, sig, version = read_build()
        return deploy(args.host, data, sig, version, timeout_s=args.timeout, overwrite=args.overwrite_data,
                      image_max=args.test_image_max)
    except Fatal as f:
        log("deploy: " + str(f))
        return f.code
    except KeyboardInterrupt:
        log("deploy: interrupted")
        return EXIT_LOCAL


if __name__ == "__main__":
    sys.exit(main())
