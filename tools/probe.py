#!/usr/bin/env python3
"""Read-only scripted conversation with an 18R2 remote over USB serial. Standard library only.

The only messages this tool can transmit are the six read-only queries/acks in
ALLOWED below (see docs/protocol/overview.md). transmit() is the one function that writes
to the port and it refuses any other opcode or payload length before writing.

Usage:
    tools/probe.py [--port /dev/cu.usbmodem1101] [--step] [--listen-only]
    tools/probe.py --selftest        (pty-simulated remote, no device touched)

Session: listen 2 s; 0x61 device info; 0x31 ack of the 0x30 notice; 0x66 device
status with a 0x60 pingback after each 0x41; module walk with 0x6C from 0xFFFF;
listen 5 s; exit. --step waits for Return before each transmission.
--listen-only opens the port read-only and listens until Ctrl-C.

Output goes to captures/private/ (git-ignored) as:
    <time>-probe.jsonl   one JSON object per event: t (seconds), kind (tx/rx/note), hex/text
    <time>-probe.bin     the raw inbound bytes, concatenated
"""
import argparse
import glob
import json
import os
import select
import sys
import io
import termios
import threading
import time
import types

# opcode -> exact payload length. Nothing else can ever be transmitted.
ALLOWED = types.MappingProxyType({
    0x31: 3,   # acknowledge status change: device, module, fired-cue flags (each 0 or 1)
    0x60: 0,   # status pingback, after each 0x41 device-status reply
    0x61: 0,   # request device info -> 0x61
    0x63: 0,   # request module data refresh
    0x66: 0,   # request device status -> 0x41
    0x6C: 2,   # request queued module data, module id big-endian -> 0x45
})
TX_NAMES = {0x31: "ack status change", 0x60: "status pingback", 0x61: "request device info",
            0x63: "request module refresh", 0x66: "request device status", 0x6C: "request module data"}
RX_NAMES = {0x30: "status-change notice", 0x41: "device status", 0x42: "fired cues",
            0x43: "script cues", 0x44: "script data", 0x45: "module data", 0x46: "script ping",
            0x47: "clear modules", 0x61: "device info"}
GAP = 0.3          # minimum seconds between transmissions
IDLE = 0.25        # line quiet this long -> unfinished bytes in the reader are junk
MAX_RECORDS = 40   # module-walk limit
MAX_AUTO = 6       # limit on automatic acks and pingbacks per session


class NotAllowed(Exception): pass    # noqa: E701
class PortGone(Exception): pass      # noqa: E701


def checksum(data):
    return sum(data) & 0xFF


def transmit(fd, op, payload=b""):
    """The only function in this file that writes to the port. Checks first, then writes."""
    payload = bytes(payload)
    if op not in ALLOWED:
        raise NotAllowed(f"opcode 0x{op:02X} is not on the read-only allowlist")
    if len(payload) != ALLOWED[op]:
        raise NotAllowed(f"opcode 0x{op:02X} takes {ALLOWED[op]} payload bytes, got {len(payload)}")
    if op == 0x31 and any(b > 1 for b in payload):
        raise NotAllowed("0x31 flags must each be 0 or 1")
    msg = bytes([op]) + payload
    frame = msg + bytes([checksum(msg)])
    rest, deadline = frame, time.monotonic() + 1.0
    while rest:
        try:
            rest = rest[os.write(fd, rest):]
        except BlockingIOError:
            pass
        except OSError as e:
            raise PortGone(e)
        if rest:
            if time.monotonic() > deadline:
                raise PortGone("write timed out")
            select.select([], [fd], [], 0.1)
    return frame


class FrameReader:
    """Reassembles inbound frames [type][len][n][m][data..][ck] from a byte stream."""

    def __init__(self):
        self.buf, self.junk = bytearray(), bytearray()

    def feed(self, data):
        self.buf += data
        out = []
        while len(self.buf) >= 2:
            n = self.buf[1]
            if n < 5:
                self._drop()
                continue
            if len(self.buf) < n:
                break                                   # wait for the rest
            cand = bytes(self.buf[:n])
            if checksum(cand[:-1]) != cand[-1]:
                self._drop()                            # bad frame or garbage: resync by one byte
                continue
            if self.junk:
                out.append(("junk", bytes(self.junk)))
                self.junk.clear()
            out.append(("frame", cand))
            del self.buf[:n]
        return out

    def flush(self):
        """Line went quiet: whatever cannot complete is junk, but rescan it for frames."""
        out = []
        while self.buf:
            self._drop()
            out += self.feed(b"")
        if self.junk:
            out.append(("junk", bytes(self.junk)))
            self.junk.clear()
        return out

    def _drop(self):
        self.junk.append(self.buf.pop(0))


def describe(frame, rx):
    op = frame[0]
    ck = "ok" if checksum(frame[:-1]) == frame[-1] else "BAD"
    if not rx:
        return f"{TX_NAMES.get(op, '?')}, ck {ck}"
    return f"{RX_NAMES.get(op, f'type 0x{op:02X}')}, len {frame[1]}, frag {frame[2]}/{frame[3]}, ck {ck}"


def configure(fd):
    attrs = termios.tcgetattr(fd)
    attrs[0] = 0                                        # iflag: no translation, no XON/XOFF
    attrs[1] = 0                                        # oflag
    attrs[2] = termios.CS8 | termios.CREAD | termios.CLOCAL   # 8N1, no RTS/CTS
    attrs[3] = 0                                        # lflag: raw, no echo
    attrs[4] = attrs[5] = termios.B115200
    termios.tcsetattr(fd, termios.TCSANOW, attrs)


class Probe:
    def __init__(self, fd, log, raw=None, step=False, listen_only=False, quiet=False):
        self.fd, self.log, self.raw = fd, log, raw
        self.step, self.listen_only, self.quiet = step, listen_only, quiet
        self.t0 = time.monotonic()
        self.reader = FrameReader()
        self.inbox, self.todo = [], []
        self.auto = False                               # answer 0x30 / 0x41 automatically
        self.last_notice = None
        self.sent_auto = 0
        self.last_tx = self.last_rx = -1e9

    def now(self):
        return time.monotonic() - self.t0

    def event(self, kind, **fields):
        self.log.write(json.dumps({"t": round(self.now(), 6), "kind": kind, **fields}) + "\n")
        self.log.flush()

    def say(self, text):
        if not self.quiet:
            print(f"{self.now():9.3f}  {text}")

    def note(self, text, **fields):
        self.event("note", text=text, **fields)
        self.say(f"-- {text}")

    def pump(self, seconds):
        """Read and log inbound frames for `seconds`. Never transmits."""
        end = time.monotonic() + seconds
        while (left := end - time.monotonic()) > 0:
            ready, _, _ = select.select([self.fd], [], [], min(left, 0.05))
            events = []
            if ready:
                try:
                    data = os.read(self.fd, 4096)
                except BlockingIOError:
                    continue
                except OSError as e:
                    raise PortGone(e)
                if not data:
                    raise PortGone("port closed")
                self.last_rx = time.monotonic()
                if self.raw:
                    self.raw.write(data)
                    self.raw.flush()
                events = self.reader.feed(data)
            elif self.reader.buf and time.monotonic() - self.last_rx >= IDLE:
                events = self.reader.flush()
            for kind, b in events:
                self.handle(kind, b)

    def handle(self, kind, b):
        if kind == "junk":
            self.note(f"discarded {len(b)} unframed byte(s)", hex=b.hex())
            return
        self.event("rx", hex=b.hex())
        self.say(f"RX  {b.hex(' ')}  ({describe(b, True)})")
        self.inbox.append(b)
        if b[0] == 0x30 and len(b) >= 8:
            self.last_notice = b
            if self.auto:
                self.queue_ack(b)
        elif b[0] == 0x41 and self.auto:
            self.todo.append((0x60, b""))

    def queue_ack(self, notice):
        item = (0x31, bytes(notice[4:7]))               # echo the three change flags
        if any(f > 1 for f in item[1]):
            return self.note(f"0x30 flags {item[1].hex(' ')} are not 0/1; not acknowledging")
        if item not in self.todo:
            self.todo.append(item)

    def send(self, op, payload=b""):
        if self.listen_only:
            raise NotAllowed("listen-only mode")
        wait = GAP - (time.monotonic() - self.last_tx)
        if wait > 0:
            self.pump(wait)
        if self.step:
            msg = bytes([op]) + bytes(payload)
            preview = (msg + bytes([checksum(msg)])).hex(" ")
            try:
                input(f"           next: {preview} ({TX_NAMES.get(op, '?')}). Return to send, Ctrl-C to stop: ")
            except EOFError:
                raise KeyboardInterrupt
        frame = transmit(self.fd, op, payload)
        self.last_tx = time.monotonic()
        self.event("tx", hex=frame.hex())
        self.say(f"TX  {frame.hex(' ')}  ({describe(frame, False)})")

    def service(self):
        while self.todo:
            op, payload = self.todo.pop(0)
            if self.sent_auto >= MAX_AUTO:
                self.note(f"automatic reply limit reached; not sending 0x{op:02X}")
                continue
            self.sent_auto += 1
            self.send(op, payload)

    def wait_for(self, rtype, timeout):
        start, end = len(self.inbox), time.monotonic() + timeout
        while time.monotonic() < end:
            self.pump(0.05)
            self.service()
            for f in self.inbox[start:]:
                if f[0] == rtype:
                    return f
        return None

    def request(self, op, payload, rtype, tries, timeout):
        for attempt in range(tries):
            self.send(op, payload)
            reply = self.wait_for(rtype, timeout)
            if reply:
                return reply
            self.note(f"no 0x{rtype:02X} reply to 0x{op:02X} (try {attempt + 1}/{tries})")
        return None

    def session(self, first_listen=2.0, last_listen=5.0):
        self.note(f"listening {first_listen:g} s")
        self.pump(first_listen)
        self.request(0x61, b"", 0x61, 3, 2.0)
        self.auto = True
        if self.last_notice:
            self.queue_ack(self.last_notice)
            self.service()
        else:
            self.note("no 0x30 notice seen yet; nothing to acknowledge")
        self.request(0x66, b"", 0x41, 3, 1.5)
        self.service()
        self.walk_modules()
        self.auto = False
        self.note(f"listening {last_listen:g} s")
        self.pump(last_listen)
        self.note("session done")

    def walk_modules(self):
        mid, seen = 0xFFFF, set()
        for _ in range(MAX_RECORDS):
            rec = self.request(0x6C, mid.to_bytes(2, "big"), 0x45, 2, 2.0)
            if rec is None:
                return self.note("module walk: no reply, stopping")
            if len(rec) < 7:
                return self.note("module walk: record too short for an id, stopping")
            nid = (rec[4] << 8) | rec[5]
            if nid == 0xFFFF:
                return self.note("module walk: end of list (id 0xFFFF)")
            if nid in seen:
                return self.note(f"module walk: id 0x{nid:04X} repeated, stopping")
            seen.add(nid)
            mid = nid
        self.note(f"module walk: stopped at the {MAX_RECORDS}-record limit")


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--port", help="serial device (default: the only /dev/cu.usbmodem*)")
    ap.add_argument("--step", action="store_true", help="wait for Return before each transmission")
    ap.add_argument("--listen-only", action="store_true", help="open read-only, transmit nothing")
    ap.add_argument("--selftest", action="store_true", help="test against a simulated remote (no device)")
    ap.add_argument("--out", default=os.path.join(os.path.dirname(__file__), "..", "captures", "private"))
    args = ap.parse_args()
    if args.selftest:
        sys.exit(selftest())

    port = args.port
    if not port:
        found = glob.glob("/dev/cu.usbmodem*")
        if len(found) != 1:
            sys.exit(f"Expected one /dev/cu.usbmodem*, found {found or 'none'}; pass --port")
        port = found[0]
    os.makedirs(args.out, exist_ok=True)
    base = os.path.join(args.out, time.strftime("%Y%m%d-%H%M%S-") + "probe")

    mode = os.O_RDONLY if args.listen_only else os.O_RDWR
    fd = os.open(port, mode | os.O_NOCTTY | os.O_NONBLOCK)
    with open(base + ".jsonl", "w") as log, open(base + ".bin", "wb") as raw:
        probe = Probe(fd, log, raw, step=args.step, listen_only=args.listen_only)
        try:
            configure(fd)
            probe.note("start", port=port, listen_only=args.listen_only, step=args.step,
                       wall=time.strftime("%Y-%m-%dT%H:%M:%S%z"))
            if args.listen_only:
                probe.note("listen-only: nothing will be sent. Ctrl-C to stop.")
                while True:
                    probe.pump(3600)
            else:
                probe.session()
        except KeyboardInterrupt:
            print()
            probe.note("stopped by Ctrl-C")
        except PortGone as e:
            probe.note(f"port went away: {e}")
        finally:
            probe.note("stop")
            os.close(fd)
    print(f"Log: {base}.jsonl")


# ---------------------------------------------------------------- selftest

def mkframe(rtype, data):
    body = bytes([rtype, len(data) + 5, 1, 1]) + bytes(data)
    return body + bytes([checksum(body)])


CAPTURED = bytes.fromhex("30 09 01 01 01 01 00 20 5d")
DEVINFO = mkframe(0x61, [1, 6, 1, 0, 0])
STATUS = mkframe(0x41, [0, 5, 0x64, 1, 0, 0, 0, 0, 0])
MODULE = bytes.fromhex("45110101002500004086000e99020000ec")   # sample frame from the notes


def sim_remote(master, stop, got):
    """Stands in for the 18R2 on the pty master: notices until acked, replies to queries."""
    port = os.fdopen(master, "r+b", buffering=0, closefd=False)
    lengths = {op: n + 2 for op, n in ALLOWED.items()}
    buf, acked, next_notice = b"", False, 0.0
    walk = {0xFFFF: 0x0025, 0x0025: 0x0031, 0x0031: 0xFFFF}
    while not stop.is_set():
        if not acked and time.monotonic() >= next_notice:
            port.write(CAPTURED)
            next_notice = time.monotonic() + 1.0
        if select.select([master], [], [], 0.05)[0]:
            buf += os.read(master, 256)
        while buf and len(buf) >= lengths.get(buf[0], 1):
            n = lengths.get(buf[0], 1)
            cmd, buf = buf[:n], buf[n:]
            got.append(cmd)
            if cmd[0] == 0x31:
                acked = True
            elif cmd[0] == 0x61:
                port.write(DEVINFO[:4])                  # reply split across two reads
                time.sleep(0.05)
                port.write(DEVINFO[4:])
            elif cmd[0] == 0x66:
                port.write(STATUS)
            elif cmd[0] == 0x6C:
                nid = walk.get(int.from_bytes(cmd[1:3], "big"), 0xFFFF)
                rec = mkframe(0x45, [nid >> 8, nid & 0xFF, 0x3F, 0x3F, 0x3F, 0x5A, 0, 1, 0x33, 0x08, 0])
                port.write((b"\x13\x37" if nid == 0x0031 else b"") + rec)   # garbage before one


def selftest():
    fails = []

    def check(name, ok):
        print(f"{'PASS' if ok else 'FAIL'}  {name}")
        fails.extend([] if ok else [name])

    def raises(exc, fn, *a):
        try:
            fn(*a)
        except exc:
            return True
        return False

    frames = lambda evs: [b for k, b in evs if k == "frame"]
    check("captured 0x30 frame parses, checksum ok", FrameReader().feed(CAPTURED) == [("frame", CAPTURED)]
          and describe(CAPTURED, True) == "status-change notice, len 9, frag 1/1, ck ok")
    check("sample 0x45 module frame from the notes parses", frames(FrameReader().feed(MODULE)) == [MODULE])
    r, got = FrameReader(), []
    for i in range(len(CAPTURED)):
        got += frames(r.feed(CAPTURED[i:i + 1]))
    check("frame split byte-by-byte reassembles", got == [CAPTURED])
    check("concatenated frames split, duplicates kept", frames(FrameReader().feed(
          DEVINFO + CAPTURED + CAPTURED + MODULE)) == [DEVINFO, CAPTURED, CAPTURED, MODULE])
    r = FrameReader()
    ev = r.feed(CAPTURED[:-1] + b"\x5e" + CAPTURED) + r.flush()      # bad checksum, then a good frame
    check("corrupted frame rejected, reader resyncs on the next frame",
          frames(ev) == [CAPTURED] and any(k == "junk" for k, _ in ev))
    r = FrameReader()
    ev = r.feed(b"\xaa\x02\x00" + DEVINFO) + r.flush() + r.feed(CAPTURED)
    check("leading garbage discarded, following frames intact", frames(ev) == [DEVINFO, CAPTURED])

    check("exactly one os.write call site in this file", open(__file__).read().count("os." + "write(") == 1)

    master, slave = os.openpty()
    configure(slave)
    os.set_blocking(slave, False)
    for op, payload, want in [(0x61, b"", "6161"), (0x6C, b"\xff\xff", "6cffff6a"),
                              (0x31, b"\x01\x01\x00", "3101010033"), (0x66, b"", "6666")]:
        transmit(slave, op, payload)
        check(f"transmit 0x{op:02X} -> {want}", os.read(master, 64).hex() == want)
    refused = [raises(NotAllowed, transmit, slave, op, pl) for op, pl in [
        (0x21, b""), (0x67, b"\x00\x01\x01\x00\x00"), (0x77, b""), (0x61, b"\x00"),
        (0x6C, b"\xff"), (0x31, b"\x02\x00\x00"), (0x31, b"\x01")]]
    check("disallowed opcodes/payloads (0x21, 0x67, 0x77, bad lengths, flag 2) raise, nothing written",
          all(refused) and not select.select([master], [], [], 0.3)[0])

    stop, sent, log = threading.Event(), [], io.StringIO()
    sim = threading.Thread(target=sim_remote, args=(master, stop, sent), daemon=True)
    sim.start()
    probe = Probe(slave, log, quiet=True)
    probe.session(first_listen=1.3, last_listen=0.5)
    stop.set()
    sim.join()
    hexes = [c.hex() for c in sent]
    check("session sends only allowlisted opcodes", all(c[0] in ALLOWED for c in sent))
    check("session asks device info first", hexes[:1] == ["6161"])
    check("session acks the 0x30 notice with 31 01 01 00 33", "3101010033" in hexes)
    check("device status request answered with a pingback",
          "6666" in hexes and "6060" in hexes[hexes.index("6666"):])
    check("module walk 0xFFFF -> 0x0025 -> 0x0031, stops at 0xFFFF",
          [h for h in hexes if h.startswith("6c")] == ["6cffff6a", "6c002591", "6c00319d"])
    check("garbage before a reply was discarded and the record still read",
          sum(f[0] == 0x45 for f in probe.inbox) == 3)
    check("repeated 0x30 notices all logged (no de-duplication)", probe.inbox.count(CAPTURED) >= 2)
    kinds = [json.loads(line)["kind"] for line in log.getvalue().splitlines()]
    check("log has tx, rx and note lines", {"tx", "rx", "note"} <= set(kinds) and kinds.count("tx") == len(sent))

    lp = Probe(slave, io.StringIO(), quiet=True, listen_only=True)
    check("listen-only mode refuses to send", raises(NotAllowed, lp.send, 0x61))
    os.close(master)
    check("port disappearing raises PortGone", raises(PortGone, lp.pump, 1.0))
    os.close(slave)
    print(f"\n{'ALL PASSED' if not fails else f'{len(fails)} FAILED'}")
    return 1 if fails else 0


if __name__ == "__main__":
    main()
