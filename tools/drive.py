#!/usr/bin/env python3
"""Drive mode on the ESP32-S3 bridge: the bridge shows up as a USB drive holding cobra.csv, so the
18R2 can load a script from it at power-on (firmware/README.md, "Drive mode"). Standard library only.

Nothing here talks to the remote. The bridge's HTTP API is unauthenticated (trusted network only).

Usage:
    tools/drive.py [--host H] status                 drive line and the live / last session record
    tools/drive.py [--host H] upload FILE            store FILE as cobra.csv (checked, read back)
    tools/drive.py [--host H] get [-o FILE]          the stored cobra.csv (to stdout or FILE)
    tools/drive.py [--host H] start [options]        restart into drive mode (see below)
    tools/drive.py [--host H] stop                   leave drive mode (or disarm a pending start)
    tools/drive.py [--host H] image OUT [--check] [layout options]
                                                     fetch the virtual disk over WiFi into a sparse
                                                     image file; --check runs the independent FAT
                                                     reader (firmware/test/vdisk_check.py) on it
    tools/drive.py --selftest                        fake bridge on 127.0.0.1; never touches the board

start options (all optional; defaults in brackets):
    --layout fat32_mbr|fat32|fat16_mbr|fat16   [fat32_mbr]
    --size-mb N        disk size, 8..32768      [64]
    --cluster BYTES    cluster size, 0 = Windows default for the size  [0]
    --names lfn|short|lower                     [lfn: COBRA.CSV plus long name cobra.csv]
    --readonly         refuse host writes       [writes go to a small RAM overlay, then are lost]
    --timeout S        leave after S seconds, 10..3600  [300]
    --stay             do not leave when the host has read the file and gone away
    --done-grace S     how long "gone away" must last  [5]
    --wifi-delay S     start WiFi S seconds after USB (0 = at once)  [0]
    --exit hard|soft   chip reset (as the RESET button) or software restart  [hard]
    --no-restart       only arm: drive mode starts at the next power-on or restart
    --reboot-remote    send the remote reboot (0x24), then restart into drive mode at once: the
                       remote restarts, loads cobra.csv and comes back on USB with no hands
                       (verified on 6.1.9 with the bridge cabled straight to the remote)
    --wait             after start/stop, wait until the bridge answers in the new mode

image takes --layout, --size-mb, --cluster and --names (used only when the bridge is not in drive
mode; in drive mode it serves the disk the USB host sees).
"""
import argparse
import http.client
import http.server
import json
import os
import struct
import subprocess
import sys
import tempfile
import threading
import time

DEFAULT_HOST = "cobra-bridge.local"
SECTOR = 512
HERE = os.path.dirname(os.path.abspath(__file__))
CHECKER = os.path.join(HERE, "..", "firmware", "test", "vdisk_check.py")


class BridgeError(Exception):
    pass


def split_host(host):
    if ":" in host:
        h, p = host.rsplit(":", 1)
        return h, int(p)
    return host, 80


def request(host, method, path, body=None, timeout=15):
    """(status, headers dict, body bytes)."""
    h, p = split_host(host)
    conn = http.client.HTTPConnection(h, p, timeout=timeout)
    try:
        hdrs = {"Content-Type": "application/octet-stream"} if body is not None else {}
        conn.request(method, path, body=body, headers=hdrs)
        r = conn.getresponse()
        data = r.read()
        return r.status, {k.lower(): v for k, v in r.getheaders()}, data
    except OSError as e:
        raise BridgeError(f"{host}: {e}") from None
    finally:
        conn.close()


def json_lines(data):
    out = []
    for line in data.decode("utf-8", "replace").splitlines():
        line = line.strip()
        if line:
            out.append(json.loads(line))
    return out


def api_json(host, method, path, body=None, timeout=15):
    st, _, data = request(host, method, path, body, timeout)
    try:
        lines = json_lines(data)
    except ValueError:
        raise BridgeError(f"{method} {path}: HTTP {st}, not JSON: {data[:200]!r}") from None
    if st != 200:
        msg = lines[0] if lines else {}
        raise BridgeError(f"{method} {path}: HTTP {st} {msg.get('error', '')}: {msg.get('detail', '')}".strip())
    return lines


def start_body(a):
    d = {}
    if a.layout:
        d["layout"] = a.layout
    if a.size_mb is not None:
        d["size_mb"] = a.size_mb
    if a.cluster is not None:
        d["cluster"] = a.cluster
    if a.names:
        d["names"] = a.names
    if getattr(a, "readonly", False):
        d["readonly"] = True
    if getattr(a, "timeout", None) is not None:
        d["timeout_s"] = a.timeout
    if getattr(a, "stay", False):
        d["leave_when_done"] = False
    if getattr(a, "done_grace", None) is not None:
        d["done_grace_s"] = a.done_grace
    if getattr(a, "wifi_delay", None) is not None:
        d["wifi_delay_s"] = a.wifi_delay
    if getattr(a, "exit", None):
        d["exit"] = a.exit
    if getattr(a, "no_restart", False):
        d["restart"] = False
    return d


def wait_mode(host, mode, limit=60.0, out=print):
    """Wait until GET /api/drive answers with "mode": mode. Returns the lines."""
    t0 = time.monotonic()
    time.sleep(1.0)
    while time.monotonic() - t0 < limit:
        try:
            lines = api_json(host, "GET", "/api/drive", timeout=3)
            if lines and lines[0].get("mode") == mode:
                out(f"bridge answering in {mode} mode after {time.monotonic() - t0:.0f} s")
                return lines
        except (BridgeError, ValueError):
            pass
        time.sleep(1.0)
    raise BridgeError(f"no answer in {mode} mode within {limit:.0f} s")


def fmt_status(lines):
    out = []
    for d in lines:
        t = d.get("t")
        if t == "drive":
            csv = d.get("csv")
            out.append(f"mode {d.get('mode')}  armed {d.get('armed')}  reset {d.get('reset')}  "
                       f"up {d.get('up_ms', 0) / 1000:.0f} s")
            out.append("csv: " + (f"{csv['bytes']} bytes, crc {csv['crc']}, seq {csv['seq']} in {csv['slot']}"
                                  if csv else "none stored"))
            if d.get("cfg"):
                c = d["cfg"]
                out.append(f"drive: {c['layout']} {c['size_mb']} MB, cluster {c['cluster']}, names {c['names']}, "
                           f"{d.get('remaining_s')} s left (timeout {c['timeout_s']} s)")
            if d.get("arm"):
                out.append(f"armed for next boot: {d['arm'].get('layout')}")
        elif t in ("drive_session", "drive_last"):
            which = "this session (live)" if t == "drive_session" else "last session"
            out.append(f"{which} #{d.get('session')}: exit {d.get('exit')}")
            gd = d.get("get_descriptor") or {}
            out.append(f"  bus resets {d.get('bus_resets', '-')}  setups {d.get('setups', '-')}  descriptors "
                       f"dev {gd.get('device', '-')} cfg {gd.get('config', '-')} str {gd.get('string', '-')}  "
                       f"enumerated {d.get('enumerated')} (mounts {d.get('mounts')})")
            out.append(f"  inquiry {d.get('inquiries')}  capacity {d.get('capacity')}  tur {d.get('tur')}  "
                       f"reads {d.get('reads')} ({d.get('read_sectors')} sectors)  by area {d.get('sectors_by_area')}")
            out.append(f"  file read {d.get('file_read')} ({d.get('file_sectors_read')}/{d.get('file_sectors')} "
                       f"sectors)  last activity {d.get('last_activity_ms')} ms  writes {d.get('writes')}  "
                       f"ejects {d.get('ejects')}  unsupported {d.get('unsupported')}")
    return "\n".join(out)


# ------------------------------------------------------------------ image fetch

def parse_layout(s0, get):
    """From sector 0 and get(lba, n) -> bytes, work out the ranges worth fetching.
    Returns (part_start, data_start_abs, sectors_per_cluster, fat_bits, root_cluster)."""
    part = 0
    looks_boot = s0[0] in (0xEB, 0xE9) and struct.unpack_from("<H", s0, 11)[0] == SECTOR
    if not looks_boot and s0[510:512] == b"\x55\xaa" and s0[0x1C2] in (0x01, 0x04, 0x06, 0x0B, 0x0C, 0x0E):
        part = struct.unpack_from("<I", s0, 0x1C6)[0]
    bs = s0 if part == 0 else get(part, 1)
    if bs[510:512] != b"\x55\xaa":
        raise BridgeError("no FAT boot sector found")
    spc = bs[13]
    reserved = struct.unpack_from("<H", bs, 14)[0]
    nfats = bs[16]
    root_ents = struct.unpack_from("<H", bs, 17)[0]
    fatsz = struct.unpack_from("<H", bs, 22)[0] or struct.unpack_from("<I", bs, 36)[0]
    root_secs = (root_ents * 32 + SECTOR - 1) // SECTOR
    data = part + reserved + nfats * fatsz + root_secs
    fat_bits = 16 if root_ents else 32
    root_cl = struct.unpack_from("<I", bs, 44)[0] if fat_bits == 32 else 0
    return part, data, spc, fat_bits, root_cl


def fetch_image(host, out_path, query="", csv_bytes=None, say=print, chunk=64):
    """Fetch the parts of the virtual disk that hold data into a sparse file the disk's size.
    Returns (disk_sectors, fetched_sectors, fat_bits, mbr, cluster_bytes)."""
    def get(lba, n):
        st, hd, data = request(host, "GET", f"/api/drive/image?lba={lba}&count={n}{query}", timeout=20)
        if st != 200 or len(data) != n * SECTOR:
            raise BridgeError(f"image lba {lba} count {n}: HTTP {st} {data[:120]!r}")
        get.total = int(hd.get("x-disk-sectors", "0"))
        return data

    s0 = get(0, 1)
    total = get.total
    part, data_start, spc, fat_bits, root_cl = parse_layout(s0, get)
    if csv_bytes is None:
        csv_bytes = api_json(host, "GET", "/api/drive")[0]["csv"]["bytes"]
    clusters = 2 + (csv_bytes + spc * SECTOR - 1) // (spc * SECTOR)   # root dir (FAT32) + file + one spare
    end = min(total, data_start + clusters * spc + spc)
    ranges = [(0, 1)] if part else []
    ranges.append((part, end - part))
    fetched = 0
    t0 = time.monotonic()
    with open(out_path, "wb") as f:
        f.truncate(total * SECTOR)
        for start, n in ranges:
            lba = start
            while lba < start + n:
                k = min(chunk, start + n - lba)
                buf = s0 if (lba == 0 and k == 1) else get(lba, k)
                f.seek(lba * SECTOR)
                f.write(buf)
                lba += k
                fetched += k
    say(f"fetched {fetched} of {total} sectors ({fetched * SECTOR // 1024} KB) in {time.monotonic() - t0:.0f} s; "
        f"the rest of the disk is zero by construction")
    return total, fetched, fat_bits, 1 if part else 0, spc * SECTOR


def check_image(img, csv_path, fat_bits, mbr, cluster, names, size, say=print):
    with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False) as m:
        m.write(f"{img} {csv_path} {fat_bits} {mbr} {cluster} {names} {size}\n")
        manifest = m.name
    try:
        r = subprocess.run([sys.executable, "-I", CHECKER, manifest], capture_output=True, text=True)
        say((r.stdout + r.stderr).strip())
        return r.returncode == 0
    finally:
        os.unlink(manifest)


# ------------------------------------------------------------------ commands

def run(a, say=print):
    host = a.host
    if a.cmd == "status":
        lines = api_json(host, "GET", "/api/drive")
        say(json.dumps(lines, indent=1) if a.json else fmt_status(lines))
    elif a.cmd == "upload":
        with open(a.file, "rb") as f:
            body = f.read()
        r = api_json(host, "POST", "/api/drive/csv", body, timeout=60)[0]
        say(f"stored {r['bytes']} bytes, crc {r['crc']}, seq {r['seq']} in {r['slot']}; {r['lines']} lines, "
            f"end line {'yes' if r['end_line'] else 'no'}")
        for w in r.get("warnings", []):
            say(f"  warning: {w}")
        st, _, back = request(host, "GET", "/api/drive/csv", timeout=30)
        if st != 200 or back != body:
            raise BridgeError("read-back differs from the file")
        say("read back: identical")
    elif a.cmd == "get":
        st, _, data = request(host, "GET", "/api/drive/csv", timeout=30)
        if st != 200:
            raise BridgeError(f"GET /api/drive/csv: HTTP {st} {data[:200]!r}")
        if a.o:
            with open(a.o, "wb") as f:
                f.write(data)
            say(f"{len(data)} bytes -> {a.o}")
        else:
            sys.stdout.buffer.write(data)
    elif a.cmd == "start":
        body = json.dumps(start_body(a)).encode()
        path = "/api/drive/start" + ("?reboot_remote=1" if getattr(a, "reboot_remote", False) else "")
        r = api_json(host, "POST", path, body)[0]
        c = r["cfg"]
        say(f"armed: {c['layout']} {c['size_mb']} MB, cluster {c['cluster']}, names {c['names']}, timeout "
            f"{c['timeout_s']} s, leave when done {c['leave_when_done']}, exit {c['exit']}; "
            + ("restarting into drive mode" if r["restarting"] else "drive mode starts at the next boot")
            + ("; remote reboot (0x24) sent first" if r.get("reboot_remote") else ""))
        if a.wait and r["restarting"]:
            wait_mode(host, "drive", out=say)
    elif a.cmd == "stop":
        r = api_json(host, "POST", "/api/drive/stop")[0]
        if r.get("leaving"):
            say("leaving drive mode (restart)")
            if a.wait:
                lines = wait_mode(host, "bridge", out=say)
                say(fmt_status(lines))
        else:
            say("not in drive mode; " + ("disarmed the pending start" if r.get("disarmed") else "nothing armed"))
    elif a.cmd == "image":
        q = ""
        for k, v in (("layout", a.layout), ("size_mb", a.size_mb), ("cluster", a.cluster), ("names", a.names)):
            if v is not None:
                q += f"&{k}={v}"
        st, _, csv = request(host, "GET", "/api/drive/csv", timeout=30)
        if st != 200:
            raise BridgeError("no CSV stored")
        total, _, fat_bits, mbr, cluster = fetch_image(host, a.out, q, len(csv), say)
        say(f"{a.out}: {total} sectors, FAT{fat_bits}, {'MBR' if mbr else 'no MBR'}, cluster {cluster}")
        if a.check:
            csv_path = a.out + ".csv"
            with open(csv_path, "wb") as f:
                f.write(csv)
            names = a.names or "lfn"
            if not check_image(a.out, csv_path, fat_bits, mbr, cluster, names, len(csv), say):
                raise BridgeError("image check failed")


# ------------------------------------------------------------------ selftest

def selftest():
    fails = []

    def check(cond, what):
        if not cond:
            fails.append(what)

    # A small FAT16 image with an MBR: only the bytes the fetch logic reads have to be right; the rest is
    # a pattern so a misplaced fetch shows up.
    part, spc, reserved, nfats, root_ents, fatsz, total = 2048, 4, 1, 2, 512, 32, 16384
    img = bytearray(total * SECTOR)
    for i in range(0, len(img), 4096):
        img[i:i + 4] = struct.pack("<I", i // SECTOR)
    s0 = bytearray(SECTOR)
    s0[0x1C2] = 0x06
    struct.pack_into("<I", s0, 0x1C6, part)
    s0[510:512] = b"\x55\xaa"
    img[0:SECTOR] = s0
    bs = bytearray(SECTOR)
    bs[0] = 0xEB
    struct.pack_into("<H", bs, 11, SECTOR)
    bs[13] = spc
    struct.pack_into("<H", bs, 14, reserved)
    bs[16] = nfats
    struct.pack_into("<H", bs, 17, root_ents)
    struct.pack_into("<H", bs, 22, fatsz)
    bs[510:512] = b"\x55\xaa"
    img[part * SECTOR:(part + 1) * SECTOR] = bs
    csv = b"Event,1,1,1,0.00,Test\r\nend\r\n"
    state = {"mode": "bridge", "csv": None, "armed": None, "requests": []}

    class H(http.server.BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def send(self, code, body, ctype="application/x-ndjson", extra=None):
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            for k, v in (extra or {}).items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            state["requests"].append(("GET", self.path))
            if self.path == "/api/drive":
                c = state["csv"]
                line = {"t": "drive", "mode": state["mode"], "armed": bool(state["armed"]), "arm": None,
                        "csv": {"bytes": len(c), "crc": "00000000", "seq": 1, "slot": "ota_1"} if c else None,
                        "reset": "software", "up_ms": 1000}
                last = {"t": "drive_last", "session": 1, "exit": "api", "bus_resets": 1, "setups": 9,
                        "get_descriptor": {"device": 2, "config": 2, "string": 3}, "enumerated": True}
                self.send(200, (json.dumps(line) + "\n" + json.dumps(last) + "\n").encode())
            elif self.path == "/api/drive/csv":
                if state["csv"] is None:
                    self.send(404, b'{"ok":false,"error":"no_csv","detail":"no CSV stored"}\n')
                else:
                    self.send(200, state["csv"], "text/csv")
            elif self.path.startswith("/api/drive/image?"):
                q = dict(kv.split("=") for kv in self.path.split("?", 1)[1].split("&"))
                lba, n = int(q["lba"]), int(q["count"])
                if n < 1 or n > 64 or lba + n > total:
                    self.send(400, b'{"ok":false,"error":"bad_count"}\n')
                else:
                    self.send(200, bytes(img[lba * SECTOR:(lba + n) * SECTOR]), "application/octet-stream",
                              {"X-Disk-Sectors": str(total)})
            else:
                self.send(404, b'{"ok":false,"error":"not_found"}\n')

        def do_POST(self):
            n = int(self.headers.get("Content-Length", "0"))
            body = self.rfile.read(n)
            state["requests"].append(("POST", self.path, body))
            if self.path == "/api/drive/csv":
                if not body.strip():
                    self.send(400, b'{"ok":false,"error":"bad_csv","detail":"the file is empty"}\n')
                    return
                state["csv"] = body
                r = {"ok": True, "bytes": len(body), "crc": "00000000", "seq": 1, "slot": "ota_1", "lines": 2,
                     "end_line": True, "warnings": ["lines end in LF only"]}
                self.send(200, (json.dumps(r) + "\n").encode())
            elif self.path == "/api/drive/start":
                opts = json.loads(body or b"{}")
                state["armed"] = opts
                cfg = {"layout": opts.get("layout", "fat32_mbr"), "size_mb": 64, "cluster": 512, "names": "lfn",
                       "timeout_s": opts.get("timeout_s", 300), "leave_when_done": opts.get("leave_when_done", True),
                       "exit": "hard"}
                restart = opts.get("restart", True)
                if restart:
                    state["mode"] = "drive"
                self.send(200, (json.dumps({"ok": True, "armed": True, "restarting": restart, "cfg": cfg,
                                            "csv_bytes": len(state["csv"] or b"")}) + "\n").encode())
            elif self.path == "/api/drive/stop":
                was = state["mode"] == "drive"
                state["mode"] = "bridge"
                self.send(200, b'{"ok":true,"leaving":true}\n' if was else b'{"ok":true,"disarmed":false}\n')
            else:
                self.send(404, b'{"ok":false,"error":"not_found"}\n')

    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    host = f"127.0.0.1:{srv.server_address[1]}"
    said = []
    say = said.append
    ns = argparse.Namespace
    with tempfile.TemporaryDirectory() as tmp:
        try:
            # empty upload is refused
            empty = os.path.join(tmp, "empty.csv")
            open(empty, "wb").close()
            try:
                run(ns(host=host, cmd="upload", file=empty), say)
                check(False, "empty upload accepted")
            except BridgeError as e:
                check("empty" in str(e), f"empty upload message: {e}")
            # upload + read-back
            p = os.path.join(tmp, "cobra.csv")
            with open(p, "wb") as f:
                f.write(csv)
            run(ns(host=host, cmd="upload", file=p), say)
            check(state["csv"] == csv, "upload body")
            check(any("identical" in s for s in said), "upload read-back reported")
            check(any("warning: lines end in LF only" in s for s in said), "warnings printed")
            # get to a file
            out = os.path.join(tmp, "back.csv")
            run(ns(host=host, cmd="get", o=out), say)
            check(open(out, "rb").read() == csv, "get -o")
            # start options become the JSON body
            a = ns(host=host, cmd="start", layout="fat16", size_mb=None, cluster=None, names="short", readonly=True,
                   timeout=30, stay=True, done_grace=None, wifi_delay=2, exit="soft", no_restart=False, wait=True)
            run(a, say)
            check(state["armed"] == {"layout": "fat16", "names": "short", "readonly": True, "timeout_s": 30,
                                     "leave_when_done": False, "wifi_delay_s": 2, "exit": "soft"},
                  f"start body {state['armed']}")
            check(any("in drive mode" in s for s in said), "start --wait")
            run(ns(host=host, cmd="start", layout=None, size_mb=None, cluster=None, names=None, no_restart=True,
                   wait=False), say)
            check(state["armed"] == {"restart": False}, f"no-restart body {state['armed']}")
            check(any("next boot" in s for s in said), "no-restart message")
            # status
            run(ns(host=host, cmd="status", json=False), say)
            check(any("bus resets 1" in s and "setups 9" in s for s in said), "status bus counters")
            # stop, then stop again (nothing armed)
            state["mode"] = "drive"
            run(ns(host=host, cmd="stop", wait=True), say)
            check(any("in bridge mode" in s for s in said), "stop --wait")
            run(ns(host=host, cmd="stop", wait=False), say)
            check(any("nothing armed" in s for s in said), "stop when not in drive mode")
            # image: the fetched ranges match, the rest stays zero
            state["requests"].clear()
            imgp = os.path.join(tmp, "disk.img")
            total_got, fetched, fat_bits, mbr, cluster = fetch_image(host, imgp, "", len(csv), say)
            got = open(imgp, "rb").read()
            check(total_got == total and len(got) == total * SECTOR, "image size")
            check(fat_bits == 16 and mbr == 1 and cluster == spc * SECTOR, "image layout")
            data_start = part + reserved + nfats * fatsz + root_ents * 32 // SECTOR
            end = data_start + 3 * spc + spc
            check(got[:SECTOR] == img[:SECTOR], "image sector 0")
            check(got[part * SECTOR:end * SECTOR] == img[part * SECTOR:end * SECTOR], "image fetched range")
            check(got[SECTOR:part * SECTOR] == bytes(part * SECTOR - SECTOR), "image gap left zero")
            check(got[end * SECTOR:] == bytes(len(got) - end * SECTOR), "image tail left zero")
            check(fetched == 1 + end - part, f"image fetched {fetched}")
            check(all(int(dict(kv.split("=") for kv in r[1].split("?")[1].split("&"))["count"]) <= 64
                      for r in state["requests"] if r[1].startswith("/api/drive/image")), "image chunk size")
            # parse_layout on a boot sector at LBA 0 (no MBR)
            p0, d0, spc0, fb0, _ = parse_layout(bytes(bs), lambda lba, n: b"")
            check(p0 == 0 and spc0 == spc and fb0 == 16, "no-MBR layout")
        except Exception as e:  # noqa: BLE001
            fails.append(f"exception: {e!r}")
        finally:
            srv.shutdown()

    for f in fails:
        print("FAIL", f)
    print(f"drive.py selftest: {'ALL PASSED' if not fails else f'{len(fails)} FAILED'}")
    return 0 if not fails else 1


def main():
    if "--selftest" in sys.argv[1:]:
        return selftest()
    ap = argparse.ArgumentParser(description="Drive mode on the bridge (cobra.csv on a USB drive).",
                                 epilog=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--host", default=DEFAULT_HOST, help=f"bridge host[:port] (default {DEFAULT_HOST})")
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("status")
    s.add_argument("--json", action="store_true", help="raw JSON lines")
    s = sub.add_parser("upload")
    s.add_argument("file")
    s = sub.add_parser("get")
    s.add_argument("-o", help="write to this file instead of stdout")

    def layout_opts(p):
        p.add_argument("--layout", choices=["fat32_mbr", "fat32", "fat16_mbr", "fat16"])
        p.add_argument("--size-mb", type=int)
        p.add_argument("--cluster", type=int)
        p.add_argument("--names", choices=["lfn", "short", "lower"])

    s = sub.add_parser("start")
    layout_opts(s)
    s.add_argument("--readonly", action="store_true")
    s.add_argument("--timeout", type=int)
    s.add_argument("--stay", action="store_true")
    s.add_argument("--done-grace", type=int)
    s.add_argument("--wifi-delay", type=int)
    s.add_argument("--exit", choices=["hard", "soft"])
    s.add_argument("--no-restart", action="store_true")
    s.add_argument("--reboot-remote", action="store_true")
    s.add_argument("--wait", action="store_true")
    s = sub.add_parser("stop")
    s.add_argument("--wait", action="store_true")
    s = sub.add_parser("image")
    s.add_argument("out")
    s.add_argument("--check", action="store_true")
    layout_opts(s)
    a = ap.parse_args()
    try:
        run(a)
    except BridgeError as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
