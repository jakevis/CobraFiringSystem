#!/usr/bin/env python3
"""Read the COBRA bridge's status over Bluetooth LE (read-only).

Scans for the bridge (service UUID or a name starting with "cobra-bridge-"),
connects, subscribes to its status lines, asks for a snapshot and prints it:
a readable summary of the remote and the module table (default), or the raw
JSON lines (--json). The link is read-only: the only things this tool ever
writes to the bridge are the commands "ping", "snapshot" and "frames", which
choose which status lines the bridge sends back. Nothing sent over Bluetooth
can make the bridge transmit to the remote. See firmware/README.md,
"Bluetooth LE interface".

Needs `bleak` (pip install -r tools/requirements.txt, in a virtualenv).
The first scan triggers the macOS Bluetooth permission prompt for the app
running Python (Terminal, iTerm, VS Code ...).

    python3 tools/ble_status.py              # summary of remote + modules
    python3 tools/ble_status.py --json       # raw JSON lines
    python3 tools/ble_status.py --frames     # also the raw frame log
    python3 tools/ble_status.py --watch      # keep printing changes (Ctrl-C to stop)
    python3 tools/ble_status.py --selftest   # line reassembly and formatting, no Bluetooth

Exit codes: 0 ok, 1 other error, 2 no bridge found, 3 Bluetooth unavailable
or permission denied, 4 timed out waiting for data or the link went quiet.
"""

import argparse
import asyncio
import json
import sys
import time

SERVICE_UUID = "d1221a04-aec7-4c9b-9290-d1d237f1a73b"
TX_UUID = "ca92cb9d-05fa-421e-baf2-9f3e1beb4b53"   # bridge -> client, notify
RX_UUID = "f97195f8-417e-43f9-812b-e622042fce68"   # client -> bridge, write
NAME_PREFIX = "cobra-bridge-"
PROTO_VERSION = 1
LINK_QUIET_S = 15.0        # the bridge sends a "bridge" line at least every 5 s
MAX_PARTIAL = 4096         # a "line" longer than this without a newline is dropped

EXIT_OK, EXIT_ERROR, EXIT_NOT_FOUND, EXIT_BLUETOOTH, EXIT_TIMEOUT = 0, 1, 2, 3, 4


# ----------------------------------------------------------------- lines

class LineAssembler:
    """Joins notification payloads into lines. Each notification holds part
    of exactly one line; a line ends with '\\n'."""

    def __init__(self):
        self.buf = bytearray()
        self.dropped = 0          # bytes thrown away (over-long partial line)

    def feed(self, data):
        self.buf.extend(data)
        lines = []
        while True:
            i = self.buf.find(b"\n")
            if i < 0:
                break
            raw = bytes(self.buf[:i])
            del self.buf[:i + 1]
            text = raw.decode("ascii", errors="replace").strip()
            if text:
                lines.append(text)
        if len(self.buf) > MAX_PARTIAL:
            self.dropped += len(self.buf)
            self.buf.clear()
        return lines


def parse_line(text):
    """The message as a dict, or None if it is not a JSON object with a "t"."""
    try:
        msg = json.loads(text)
    except ValueError:
        return None
    if not isinstance(msg, dict) or not isinstance(msg.get("t"), str):
        return None
    return msg


# ----------------------------------------------------------------- model

class Status:
    """What the bridge has told us so far."""

    def __init__(self):
        self.hello = None
        self.bridge = None
        self.remote = None
        self.modules = {}         # id -> module message
        self.usbdevs = {}         # addr -> usbdev message
        self.frames = []
        self.errors = []
        self.pongs = 0
        self.modules_ends = 0
        self.frames_ends = 0
        self.bad_lines = 0

    def apply(self, msg):
        """Fold one message in. Returns its type."""
        t = msg.get("t")
        if t == "hello":
            self.hello = msg
            self.usbdevs = {}
        elif t == "bridge":
            self.bridge = msg
        elif t == "remote":
            self.remote = msg
        elif t == "module" and isinstance(msg.get("id"), int):
            self.modules[msg["id"]] = msg
        elif t == "modules_end":
            ids = msg.get("ids")
            if isinstance(ids, list):   # the complete list of ids: drop the rest
                keep = set(ids)
                self.modules = {k: v for k, v in self.modules.items() if k in keep}
            self.modules_ends += 1
        elif t == "usbdev":
            self.usbdevs[msg.get("addr")] = msg
        elif t == "frame":
            self.frames.append(msg)
            self.frames = self.frames[-200:]
        elif t == "frames_end":
            self.frames_ends += 1
        elif t == "pong":
            self.pongs += 1
        elif t == "error":
            self.errors.append(msg)
        return t


# ------------------------------------------------------------ formatting

def _v(x, fmt="{}", none="-"):
    return none if x is None else fmt.format(x)


def _ms_s(ms):
    return "-" if ms is None else "{:.1f} s".format(ms / 1000.0)


def format_summary(st, name=None):
    out = []
    h = st.hello or {}
    head = "Bridge {}".format(name or "?")
    if h:
        head += "  (firmware {} {}, protocol v{})".format(h.get("fw", "?"), h.get("fw_ver", "?"), h.get("v", "?"))
    out.append(head)
    if h.get("v") not in (None, PROTO_VERSION):
        out.append("  note: this tool knows protocol v{}; fields may differ".format(PROTO_VERSION))

    b = st.bridge
    if b:
        dev = " {}:{}".format(b["vid"], b["pid"]) if b.get("vid") else ""
        out.append("USB: {}{}  |  up {}  |  last frame {} ago  |  opens {}".format(
            b.get("usb", "?"), dev, _ms_s(b.get("up_ms")), _ms_s(b.get("last_rx_ago_ms")), _v(b.get("opens"))))
        out.append("LED: {}  (connection only; says nothing about armed/safe)".format(b.get("led_words", "?")))
        line = "Frames: rx {} tx {} junk {}  |  tx refused {}  tx errors {}  |  watchdog trips {}".format(
            _v(b.get("rx")), _v(b.get("tx")), _v(b.get("junk")), _v(b.get("refused")), _v(b.get("tx_err")),
            _v(b.get("watchdog")))
        out.append(line)
        if b.get("open_err"):
            out.append("Last open error: {} ({} ago)".format(b["open_err"], _ms_s(b.get("open_err_ago_ms"))))
    else:
        out.append("USB: no bridge line yet")

    r = st.remote
    if r:
        hb = r.get("hb") or {}
        hbs = "device {} module {} fired {}".format(hb.get("device"), hb.get("module"), hb.get("fired")) if hb else "-"
        out.append("Remote: {} firmware {}  |  channel {}  |  mode {}  |  battery {}  |  status {} old".format(
            _v(r.get("type_name"), none="(no device info)"), _v(r.get("fw")), _v(r.get("channel")),
            _v(r.get("mode")), _v(r.get("battery"), "P{}"), _ms_s(r.get("status_age_ms"))))
        out.append("Last 0x30 flags: {}".format(hbs))
    else:
        out.append("Remote: no remote line yet")

    mods = [st.modules[k] for k in sorted(st.modules)]
    stale = sum(1 for m in mods if m.get("stale"))
    out.append("")
    out.append("Modules: {}{}".format(len(mods), ", {} not heard recently".format(stale) if stale else ""))
    if mods:
        cols = ("id", "type", "bank", "ch", "batt", "signal", "igniter", "key", "armed", "continuity", "heard")
        rows = []
        for m in mods:
            batt = m.get("batt") or []
            cont = m.get("cont") or []
            heard = _ms_s(m.get("heard_ms")) + " ago"
            if m.get("stale"):
                heard = "NOT HEARD " + heard
            rows.append((
                str(m.get("id")), _v(m.get("type")), _v(m.get("bank")), _v(m.get("channel")),
                "/".join(str(x) for x in batt) or "-",
                _v(m.get("signal_dbm"), "{} dBm"),
                "{} {}V".format(m.get("igniter", "?"), _v(m.get("volts"))),
                _v(m.get("key")), "YES" if m.get("armed") else "no",
                ",".join(str(c) for c in cont) or "none", heard))
        widths = [max(len(c), *(len(r[i]) for r in rows)) for i, c in enumerate(cols)]
        out.append("  " + "  ".join(c.ljust(widths[i]) for i, c in enumerate(cols)).rstrip())
        for r in rows:
            out.append("  " + "  ".join(x.ljust(widths[i]) for i, x in enumerate(r)).rstrip())
        out.append("  Signal: closer to 0 is stronger. Batteries are 0-9 levels.")
    if st.usbdevs:
        out.append("")
        out.append("USB devices:")
        for addr in sorted(st.usbdevs, key=lambda a: (a is None, a)):
            d = st.usbdevs[addr]
            if d.get("err"):
                out.append("  addr {}: open failed: {}".format(addr, d["err"]))
                continue
            parent = "root" if d.get("parent") == 0 else "hub {} port {}".format(d.get("parent"), d.get("port"))
            out.append("  addr {}: {}:{} {} ({}){}  {} / {}".format(
                addr, d.get("vid"), d.get("pid"), d.get("speed"), parent, "  <- 18R2" if d.get("cobra") else "",
                d.get("mfr") or "-", d.get("product") or "-"))
    for e in st.errors[-3:]:
        out.append("bridge error: {} {}".format(e.get("msg"), e.get("cmd", "")).rstrip())
    return "\n".join(out)


def format_frames(st):
    out = ["Frames ({}, oldest first):".format(len(st.frames))]
    for f in st.frames:
        hx = f.get("hex", "")
        spaced = " ".join(hx[i:i + 2] for i in range(0, len(hx), 2))
        out.append("  {:>12}  {}  {}{}".format(
            "{:.3f}".format(f.get("t_ms", 0) / 1000.0), str(f.get("dir", "?")).upper(), spaced,
            " ... ({} bytes)".format(f.get("len")) if f.get("cut") else ""))
    return "\n".join(out)


# ------------------------------------------------------------- Bluetooth

class Fatal(Exception):
    def __init__(self, code, text):
        super().__init__(text)
        self.code = code


def _bluetooth_error(exc):
    text = str(exc)
    low = text.lower()
    if "unauthori" in low or "not authori" in low or "permission" in low or "denied" in low:
        return Fatal(EXIT_BLUETOOTH,
                     "Bluetooth permission denied. Allow it for the app running Python in System Settings -> "
                     "Privacy & Security -> Bluetooth, then run again. ({})".format(text))
    if "powered off" in low or "turned off" in low or "poweredoff" in low:
        return Fatal(EXIT_BLUETOOTH, "Bluetooth is turned off. ({})".format(text))
    if "unsupported" in low or "not available" in low or "no bluetooth" in low:
        return Fatal(EXIT_BLUETOOTH, "Bluetooth is not available. ({})".format(text))
    return None


def _matches(device, adv):
    uuids = [u.lower() for u in (getattr(adv, "service_uuids", None) or [])]
    name = getattr(adv, "local_name", None) or getattr(device, "name", None) or ""
    return SERVICE_UUID in uuids or name.startswith(NAME_PREFIX)


async def find_bridge(BleakScanner, timeout, address=None):
    if address:
        dev = await BleakScanner.find_device_by_address(address, timeout=timeout)
    else:
        dev = await BleakScanner.find_device_by_filter(_matches, timeout=timeout)
    if dev is None:
        raise Fatal(EXIT_NOT_FOUND,
                    "No COBRA bridge found within {:.0f} s (looked for service {} or a name starting with \"{}\"). "
                    "Is it powered, in range, and not already connected to another phone or computer?".format(
                        timeout, SERVICE_UUID, NAME_PREFIX))
    return dev


async def run(args):
    try:
        from bleak import BleakClient, BleakScanner
        from bleak.exc import BleakError
    except ImportError:
        raise Fatal(EXIT_ERROR, "bleak is not installed: pip install -r tools/requirements.txt (in a virtualenv)")

    asm = LineAssembler()
    st = Status()
    got = asyncio.Event()
    last_rx = [time.monotonic()]
    seen = {"pong_after": False, "snapshot_done": False}
    changed = [False]

    def on_notify(_char, data):
        last_rx[0] = time.monotonic()
        for text in asm.feed(bytes(data)):
            msg = parse_line(text)
            if msg is None:
                st.bad_lines += 1
                if args.json:
                    print(text, flush=True)   # pass it through; the reader decides
                continue
            t = st.apply(msg)
            if args.json and (seen["snapshot_done"] is False or args.watch or t in ("frame", "frames_end")):
                print(text, flush=True)
            if t == "pong":
                seen["pong_after"] = True
            elif t == "modules_end" and seen["pong_after"]:
                seen["snapshot_done"] = True
            elif t in ("bridge", "remote", "module", "modules_end"):
                changed[0] = True
            got.set()

    try:
        dev = await find_bridge(BleakScanner, args.timeout, args.address)
        name = getattr(dev, "name", None) or args.address or "?"
        if not args.json:
            print("Connecting to {} ({}) ...".format(name, dev.address), file=sys.stderr)
        async with BleakClient(dev, timeout=args.timeout) as client:
            await client.start_notify(TX_UUID, on_notify)   # the bridge sends hello + snapshot
            # "ping" first: its pong marks where the requested snapshot starts, so the
            # subscription's own snapshot is not mistaken for it.
            await client.write_gatt_char(RX_UUID, b"ping\nsnapshot\n", response=True)

            deadline = time.monotonic() + args.timeout
            while not seen["snapshot_done"]:
                if time.monotonic() > deadline:
                    raise Fatal(EXIT_TIMEOUT, "Connected, but no complete snapshot within {:.0f} s.".format(args.timeout))
                await asyncio.sleep(0.05)

            if args.frames:
                before = st.frames_ends
                st.frames = []
                await client.write_gatt_char(RX_UUID, b"frames\n", response=True)
                deadline = time.monotonic() + args.timeout
                while st.frames_ends == before:
                    if time.monotonic() > deadline:
                        raise Fatal(EXIT_TIMEOUT, "No frame log within {:.0f} s.".format(args.timeout))
                    await asyncio.sleep(0.05)

            if not args.json:
                print(format_summary(st, name))
                if args.frames:
                    print()
                    print(format_frames(st))
            if not args.watch:
                return EXIT_OK

            changed[0] = False
            while True:   # --watch: until Ctrl-C or the link goes quiet
                await asyncio.sleep(1.0)
                if not client.is_connected:
                    raise Fatal(EXIT_TIMEOUT, "Disconnected.")
                if time.monotonic() - last_rx[0] > LINK_QUIET_S:
                    raise Fatal(EXIT_TIMEOUT, "No line from the bridge for {:.0f} s; link lost.".format(LINK_QUIET_S))
                if changed[0] and not args.json:
                    changed[0] = False
                    print("\n--- {} ---".format(time.strftime("%H:%M:%S")))
                    print(format_summary(st, name))
    except Fatal:
        raise
    except BleakError as exc:
        f = _bluetooth_error(exc)
        if f:
            raise f
        raise Fatal(EXIT_ERROR, "Bluetooth error: {}".format(exc))
    except OSError as exc:
        f = _bluetooth_error(exc)
        if f:
            raise f
        raise
    except asyncio.TimeoutError:
        raise Fatal(EXIT_TIMEOUT, "Timed out connecting to the bridge.")


# -------------------------------------------------------------- selftest

SAMPLE = [
    # Real output of firmware/main/ble_json.c (same state as the README examples).
    '{"t":"hello","v":1,"fw":"cobra_bridge","fw_ver":"d8d8ed6-dirty","up_ms":1530900,"read_only":true}',
    '{"t":"bridge","up_ms":1530900,"usb":"open","vid":"2504","pid":"0300","led":"modules_stale","led_words":'
    '"green, off-blink every 3 s (remote answering; no modules listed or a module not heard for 30 s)","opens":2,'
    '"rx":1534,"tx":41,"junk":0,"last_rx_ago_ms":900,"refused":0,"tx_err":0,"watchdog":1,"modules":2,"stale":1,'
    '"open_err":"ESP_ERR_NOT_FOUND","open_err_ago_ms":130900}',
    '{"t":"remote","type":1,"type_name":"18R2","fw":"6.1.9r","channel":0,"mode":"TEST","mode_raw":1,"battery":9,'
    '"status_age_ms":400,"hb":{"device":0,"module":2,"fired":0,"extra":32}}',
    '{"t":"usbdev","addr":3,"vid":"2504","pid":"0300","class":2,"speed":"full","parent":1,"port":4,"ifaces":[2,10],'
    '"n_if":2,"mfr":"COBRA FIRING SYSTEMS","product":"COBRA 18R2","cobra":true}',
    '{"t":"module","id":0,"type":"36M","bank":"A","channel":0,"batt":[9,9],"signal_dbm":-7,"igniter":"clip-on",'
    '"volts":14.8,"key":"TEST","armed":false,"cont":[2,18],"heard_ms":3099,"stale":false}',
    '{"t":"module","id":2,"type":"18M","bank":null,"channel":0,"batt":[8,8],"signal_dbm":-22,"igniter":"clip-on",'
    '"volts":9.0,"key":"TEST","armed":false,"cont":[1],"heard_ms":42100,"stale":true}',
    '{"t":"modules_end","n":2,"ids":[0,2]}',
    '{"t":"frame","t_ms":1530000,"dir":"rx","len":9,"hex":"30090101000200205d","cut":false}',
    '{"t":"frames_end","n":50}',
    '{"t":"pong","up_ms":1530900}',
    '{"t":"error","msg":"unknown command","cmd":"arm"}',
]


def chunk(line_bytes, mtu):
    """As the firmware does it: one line split into MTU-3 byte notifications."""
    size = max(20, mtu - 3)
    return [line_bytes[i:i + size] for i in range(0, len(line_bytes), size)]


def selftest():
    checks = [0]

    def check(cond, what):
        checks[0] += 1
        if not cond:
            raise AssertionError(what)

    # Reassembly at MTU 23 and 185, and with arbitrary split points.
    for mtu in (23, 185, 247):
        asm = LineAssembler()
        got = []
        for line in SAMPLE:
            for piece in chunk((line + "\n").encode(), mtu):
                check(len(piece) <= max(20, mtu - 3), "chunk size at MTU {}".format(mtu))
                got.extend(asm.feed(piece))
        check(got == SAMPLE, "reassembly at MTU {}".format(mtu))
        check(not asm.buf, "nothing left over at MTU {}".format(mtu))
    stream = "".join(s + "\n" for s in SAMPLE).encode()
    for step in (1, 3, 7, 64):
        asm = LineAssembler()
        got = []
        for i in range(0, len(stream), step):
            got.extend(asm.feed(stream[i:i + step]))
        check(got == SAMPLE, "reassembly in {}-byte pieces".format(step))
    # Partial line waits; blank lines and CRLF are tolerated; junk is reported, not fatal.
    asm = LineAssembler()
    check(asm.feed(b'{"t":"po') == [], "partial line held")
    check(asm.feed(b'ng","up_ms":1}\r\n\n') == ['{"t":"pong","up_ms":1}'], "CRLF and blank line")
    check(asm.feed(b"\xff\xfe garbage\n") != [], "junk line still delivered as text")
    check(parse_line("�� garbage") is None, "junk does not parse")
    check(parse_line("[1,2]") is None and parse_line('{"x":1}') is None, "non-messages rejected")
    asm.feed(b"x" * (MAX_PARTIAL + 1))
    check(not asm.buf and asm.dropped == MAX_PARTIAL + 1, "over-long partial line dropped")
    check(asm.feed(b'{"t":"pong"}\n') == ['{"t":"pong"}'], "recovers after an over-long line")

    # Model: every sample parses; modules_end prunes.
    st = Status()
    for line in SAMPLE:
        msg = parse_line(line)
        check(msg is not None, "sample parses: " + line[:40])
        st.apply(msg)
    check(st.hello["v"] == PROTO_VERSION, "hello version")
    check(sorted(st.modules) == [0, 2], "modules by id")
    check(st.modules_ends == 1 and st.frames_ends == 1 and st.pongs == 1, "end markers counted")
    check(len(st.frames) == 1 and len(st.errors) == 1 and 3 in st.usbdevs, "frames, errors, usb devices")
    st.apply(parse_line('{"t":"modules_end","n":1,"ids":[2]}'))
    check(sorted(st.modules) == [2], "modules_end drops ids not listed")
    st.apply(parse_line(SAMPLE[4]))
    st.apply(parse_line('{"t":"modules_end","n":2,"ids":[0,2]}'))

    # Formatting.
    text = format_summary(st, "cobra-bridge-1A2B")
    for piece in ("Bridge cobra-bridge-1A2B", "firmware cobra_bridge d8d8ed6-dirty, protocol v1", "USB: open 2504:0300",
                  "LED: green, off-blink", "says nothing about armed/safe", "tx refused 0", "watchdog trips 1",
                  "Last open error: ESP_ERR_NOT_FOUND", "Remote: 18R2 firmware 6.1.9r", "mode TEST", "battery P9",
                  "Last 0x30 flags: device 0 module 2 fired 0", "Modules: 2, 1 not heard recently",
                  "-7 dBm", "clip-on 14.8V", "2,18", "NOT HEARD 42.1 s ago", "addr 3: 2504:0300 full (hub 1 port 4)  <- 18R2",
                  "bridge error: unknown command arm"):
        check(piece in text, "summary contains " + repr(piece))
    rows = [ln for ln in text.splitlines() if ln.startswith("  ") and ("36M" in ln or "18M" in ln)]
    check(len(rows) == 2 and rows[0].index("36M") == rows[1].index("18M"), "table columns line up")
    empty = format_summary(Status())
    check("no bridge line yet" in empty and "Modules: 0" in empty, "empty summary")
    fr = format_frames(st)
    check("1530.000  RX  30 09 01 01 00 02 00 20 5d" in fr, "frame formatting")

    # Argument parsing.
    a = build_parser().parse_args(["--json", "--frames", "--watch", "--timeout", "3"])
    check(a.json and a.frames and a.watch and a.timeout == 3.0, "arguments")
    check(_bluetooth_error(Exception("CBManagerStateUnauthorized")).code == EXIT_BLUETOOTH, "permission error")
    check(_bluetooth_error(Exception("Bluetooth device is turned off")).code == EXIT_BLUETOOTH, "powered off")
    check(_bluetooth_error(Exception("something else")) is None, "other errors pass through")

    class Adv:
        def __init__(self, uuids, name):
            self.service_uuids, self.local_name = uuids, name

    class Dev:
        name = None

    check(_matches(Dev(), Adv([SERVICE_UUID.upper()], None)), "match by service UUID")
    check(_matches(Dev(), Adv([], "cobra-bridge-1A2B")), "match by name")
    check(not _matches(Dev(), Adv(["0000180d-0000-1000-8000-00805f9b34fb"], "heart")), "no match")

    print("selftest: {} checks passed".format(checks[0]))
    return EXIT_OK


# ------------------------------------------------------------------ main

def build_parser():
    p = argparse.ArgumentParser(
        description="Read the COBRA bridge's status over Bluetooth LE (read-only).",
        epilog="Exit codes: 0 ok, 1 error, 2 no bridge found, 3 Bluetooth unavailable or permission denied, "
               "4 timed out / link lost.")
    p.add_argument("--json", action="store_true", help="print the raw JSON lines instead of a summary")
    p.add_argument("--frames", action="store_true", help="also fetch and print the bridge's raw frame log")
    p.add_argument("--watch", action="store_true", help="keep printing changes until Ctrl-C")
    p.add_argument("--timeout", type=float, default=10.0, help="seconds for scanning, connecting and each reply (default 10)")
    p.add_argument("--address", help="connect to this device (macOS: the CoreBluetooth UUID) instead of scanning by service")
    p.add_argument("--selftest", action="store_true", help="test line reassembly and formatting without Bluetooth")
    return p


def main(argv=None):
    args = build_parser().parse_args(argv)
    if args.selftest:
        return selftest()
    try:
        return asyncio.run(run(args))
    except Fatal as f:
        print("ble_status: " + str(f), file=sys.stderr)
        return f.code
    except KeyboardInterrupt:
        return EXIT_OK


if __name__ == "__main__":
    sys.exit(main())
