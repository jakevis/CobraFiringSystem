#!/usr/bin/env python3
"""Scripted conversation with an 18R2 remote over USB serial: read-only unless --set. Standard library only.

By default the only messages this tool can transmit are the read-only queries/acks in
ALLOWED below (see docs/protocol/overview.md and host-to-remote.md section 3): the six
session messages plus the five script read-back requests 0x48, 0x49, 0x50, 0x51, 0x79
(payload lengths for firmware 6.1.x). transmit() is the one function that writes to the
port and it refuses any other opcode or payload length before writing.

The one exception is the SETTINGS table: four configuration messages (host-to-remote.md
section 4) that the owner has chosen to bench-test. They can only be sent in a run
started with --set, only the one message named there, only with every field in range
(checked before anything is written), only after the operator types `yes` (or --yes),
and only once (never retried; "flash off" is sent three times 500 ms apart, as the app
does). Nothing that arms, fires, clears, uploads or reboots can be sent, ever.

Usage:
    tools/probe.py [--port /dev/cu.usbmodem1101] [--step] [--listen-only] [--scripts]
    tools/probe.py [--port ...] [--step] [--yes] --set NAME ARGS...
    tools/probe.py --selftest        (pty-simulated remote, no device touched)

--set NAME ARGS (one per run; payload layouts for firmware 6.1.9):
    flash MODULE on|off                    0x81 blink a module's cue LEDs (identify)
    remote-channel N                       0x23 set the remote's radio channel, N 0-199
    module-channel MODULE CHANNEL BANK     0x80 move a module, CHANNEL 0-199, BANK A-E or 0-4
    module-mode MODULE ematch|clip VOLTS   0x27 output type and voltage, VOLTS 9/12/14.8/18/24
MODULE is the module id as the probe shows it ("id 1"; decimal, or 0x-prefixed hex).
For a bank of a multi-bank module (36M etc.) the docs say the parent's address is used,
so the parent id from the module record is sent instead; the probe prints which address.
A --set run: read-only session with a refresh (the "before" state) -> print the exact
frame and its expected effect -> ask for `yes` -> send once -> listen 5 s, logging
everything -> status, refresh, wait 6 s, module walk -> before/after diff of the remote
channel and every module record (raw bytes that changed, plus decoded fields).

Session: listen 2 s; 0x61 device info; 0x31 ack of the 0x30 notice; 0x66 device
status with a 0x60 pingback after each 0x41; module walk with 0x6C from 0xFFFF;
listen 5 s. With --scripts, then read back the stored scripts (only if the remote
reported firmware 6.1.x): index walk 0x48 from 0xFF, then per script the event walk
0x49, group names 0x50, DMX walk 0x51 and alternate-event walk 0x79 (the order of
host-to-remote.md section 10); listen 2 s; exit.
--step waits for Return before each transmission.
--listen-only opens the port read-only and listens until Ctrl-C.

Inbound frames are always logged raw. A light decode is printed next to them and
stored as "decoded" in the log; '?' marks fields the spec tags unknown/inferred.
Multi-fragment messages: every fragment is logged raw exactly as received, then
the data bytes of fragments 1..m are joined and the joined message is decoded and
logged ("msg" lines). Fragment k > 1 carries a chained checksum (see FrameReader).
A partial message is abandoned, with a note, on a type/sequence mismatch or after
FRAG_TIMEOUT without its next fragment.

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
    # script read-back (read category in host-to-remote.md; lengths for fw >= 610)
    0x48: 1,   # request next script data: script id, 0xFF = first -> 0x44
    0x49: 3,   # request next event data: script, event index BE16, 0xFFFF = first -> 0x65
    0x50: 2,   # request group string: script, group number -> 0x50
    0x51: 3,   # request DMX next event: script, event index BE16 (fw >= 610 form) -> 0x76
    0x79: 3,   # request alternate event: script, event index BE16, 0xFFFF = first -> 0x79
})

# Settings messages: sendable only in a --set run (see transmit()). opcode -> payload
# fields (name, width in bytes, allowed values, text for errors), big-endian, in order.
# Lengths for firmware 6.1.9 (host-to-remote.md section 4). Nothing else is ever enabled.
MODULE_ADDR = ("module address", 2, range(0, 0xFFFE), "0-0xFFFD")
SETTINGS = types.MappingProxyType({
    0x81: (MODULE_ADDR, ("enabled", 1, range(0, 2), "0 or 1")),                    # flash cues
    0x23: (("channel", 2, range(0, 200), "0-199"),),                               # remote channel
    0x80: (MODULE_ADDR, ("channel", 2, range(0, 200), "0-199"),                    # module channel
           ("bank", 1, range(0, 5), "0-4 (A-E)")),
    0x27: (MODULE_ADDR, ("mode", 1, (0, 1, 2, 3, 4, 8, 9, 10, 11, 12),             # module mode
                         "voltage code 0-4, +8 for e-match")),
})
TX_NAMES = {0x31: "ack status change", 0x60: "status pingback", 0x61: "request device info",
            0x63: "request module refresh", 0x66: "request device status", 0x6C: "request module data",
            0x48: "request next script", 0x49: "request next event", 0x50: "request group name",
            0x51: "request next DMX event", 0x79: "request alternate event",
            0x81: "SET module flash cues", 0x23: "SET remote channel", 0x80: "SET module channel",
            0x27: "SET module mode"}
RX_NAMES = {0x30: "status-change notice", 0x41: "device status", 0x42: "fired cues",
            0x43: "script cues", 0x44: "script data", 0x45: "module data", 0x46: "script ping",
            0x47: "clear modules", 0x50: "group name", 0x61: "device info", 0x65: "event data",
            0x76: "DMX event", 0x79: "alternate event"}
GAP = 0.3          # minimum seconds between transmissions
IDLE = 0.25        # line quiet this long -> unfinished bytes in the reader are junk
MAX_RECORDS = 40   # module-walk limit
MAX_AUTO = 6       # limit on automatic acks and pingbacks per session
MAX_SCRIPTS = 120  # script-index walk limit
MAX_EVENTS = 1200  # limit on event records (pyro + DMX + alternate) across all scripts
MAX_GROUPS = 10    # group names per script (the script format allows up to 10)
TRIES = 2          # tries per script read request
REPLY_WAIT = 2.0   # seconds to wait for each script read reply (the app uses 2 s)
FRAG_TIMEOUT = 1.0 # abandon a partial multi-fragment message after this long without its next fragment

# Printed at the start of --scripts and logged, so the log says what was assumed.
SCRIPT_ASSUMPTIONS = [
    "0x48 index walk: no start marker is documented; any returned id other than 0xFF is "
    "asked for next, as the app does",
    "0x49/0x51/0x79: each next request carries the event index from the previous reply "
    "(stated for 0x48, 0x6C and 0x79; assumed for 0x49 and 0x51)",
    "0x65 has no documented end marker: an event index above 60000 is treated as the end "
    "(borrowed from 0x76), and the pyro walk also stops once the header's event count "
    "(0x44 bytes 16-17) has been read, without a further request to see the end reply",
    "0x50 group numbers are asked as 1..N, N = 0x44 byte 12, capped at 10; the spec's only "
    "example starts at 1, the base is unconfirmed; no 0x50 is sent when N is 0 or unknown",
    "0x51 and 0x79: one first request (index 0xFFFF) is always sent even if the header "
    "counts are 0, to see the remote's empty-list reply",
    "0x79 walk stops at the first index above 65000, as the app does; whether a second "
    "alternate list follows is unknown and it is not asked for",
    "order is events, groups, DMX, alternates (host-to-remote.md section 10)",
    "multi-fragment replies are joined (data of fragments 1..m concatenated) and decoded "
    "from the joined data; fragment k > 1 is checked with the chained checksum, seen only "
    "for 2-fragment messages so far (fragment 3+ assumed to chain the same way)",
]


class NotAllowed(Exception): pass    # noqa: E701
class PortGone(Exception): pass      # noqa: E701


def checksum(data):
    return sum(data) & 0xFF


def check_settings(op, payload):
    """Raise NotAllowed unless payload is a well-formed, in-range SETTINGS message."""
    spec = SETTINGS[op]
    want = sum(w for _, w, _, _ in spec)
    if len(payload) != want:
        raise NotAllowed(f"opcode 0x{op:02X} takes {want} payload bytes, got {len(payload)}")
    i = 0
    for name, w, ok, text in spec:
        v = int.from_bytes(payload[i:i + w], "big")
        i += w
        if v not in ok:
            raise NotAllowed(f"0x{op:02X} {name} {v} is out of range (allowed {text})")


def transmit(fd, op, payload=b"", settings=frozenset()):
    """The only function in this file that writes to the port. Checks first, then writes.
    `settings` is the set of SETTINGS opcodes this run was started for (--set); empty
    in a normal run, so a normal run can only send ALLOWED messages."""
    payload = bytes(payload)
    if op in SETTINGS:
        if op not in settings:
            raise NotAllowed(f"opcode 0x{op:02X} is a settings message; it needs --set for that message")
        check_settings(op, payload)
    elif op not in ALLOWED:
        raise NotAllowed(f"opcode 0x{op:02X} is not on the read-only allowlist")
    elif len(payload) != ALLOWED[op]:
        raise NotAllowed(f"opcode 0x{op:02X} takes {ALLOWED[op]} payload bytes, got {len(payload)}")
    elif op == 0x31 and any(b > 1 for b in payload):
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
    """Reassembles inbound frames [type][len][n][m][data..][ck] from a byte stream.

    A frame is accepted if its checksum is valid standalone (kind "frame"), or if the
    previous accepted frame was fragment n of m (n < m) of the same type, this header
    says fragment n+1 of the same m, and the checksum matches the chained rule (kind
    "chained"). Chained rule, seen on a real 18R2 for a 2-fragment 0x44: the checksum
    of fragment k > 1 is (checksum byte of fragment k-1 + sum of fragment k's bytes
    before its checksum) & 0xFF. ASSUMPTION: fragment 3+ chains the same way (only
    2-fragment messages have been seen). Nothing else relaxes resynchronisation."""

    def __init__(self):
        self.buf, self.junk = bytearray(), bytearray()
        self.chain = None                               # (type, n, m, checksum) of an open fragment run

    def break_chain(self):
        """Forget the open fragment run (its message was abandoned)."""
        self.chain = None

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
            alone = checksum(cand[:-1]) == cand[-1]
            c = self.chain
            chained = (c is not None and cand[0] == c[0] and cand[2] == c[1] + 1 and cand[3] == c[2]
                       and (c[3] + checksum(cand[:-1])) & 0xFF == cand[-1])
            if not alone and not chained:
                self._drop()                            # bad frame or garbage: resync by one byte
                continue
            if self.junk:
                out.append(("junk", bytes(self.junk)))
                self.junk.clear()
            self.chain = (cand[0], cand[2], cand[3], cand[-1]) if 1 <= cand[2] < cand[3] else None
            out.append(("chained" if chained else "frame", cand))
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


class Assembler:
    """Joins multi-fragment messages by header. push() takes each accepted frame and
    returns a list of events: ("msg", Message) when a message is complete (a single
    frame, or the last fragment of a run), ("partial", None) while a run is incomplete,
    ("rejected", reason) for a fragment that continues nothing, ("abandoned", reason)
    when an open run is given up (type/sequence mismatch, or `timeout` seconds without
    its next fragment: see expire())."""

    def __init__(self, timeout=FRAG_TIMEOUT):
        self.timeout, self.run, self.last = timeout, None, 0.0   # run: [type, m, next n, [data..]]

    def expire(self, now):
        if self.run and now - self.last >= self.timeout:
            return self._abandon(f"no fragment {self.run[2]} within {self.timeout:g} s")
        return []

    def _abandon(self, why):
        t, m, nxt, parts = self.run
        self.run = None
        return [("abandoned", f"0x{t:02X} abandoned after {nxt - 1}/{m} fragment(s) "
                              f"({sum(map(len, parts))} data bytes): {why}")]

    def push(self, frame, now):
        out = self.expire(now)
        t, n, m, data = frame[0], frame[2], frame[3], bytes(frame[4:-1])
        if m <= 1 or n == 1:
            if self.run:
                out += self._abandon(f"a new message (0x{t:02X} {n}/{m}) started")
            if m <= 1:
                return out + [("msg", Message(t, 1, data, frame=frame))]
            self.run, self.last = [t, m, 2, [data]], now
            return out + [("partial", None)]
        r = self.run
        if not (r and r[0] == t and r[1] == m and r[2] == n):
            if r:
                out += self._abandon(f"0x{t:02X} fragment {n}/{m} does not follow")
            return out + [("rejected", f"0x{t:02X} fragment {n}/{m} continues no open message")]
        r[3].append(data)
        r[2], self.last = n + 1, now
        if n < m:
            return out + [("partial", None)]
        self.run = None
        return out + [("msg", Message(t, m, b"".join(r[3]), [len(p) for p in r[3]]))]


class Message:
    """A complete message: type, fragment count, joined data (data[0] is raw[4])."""

    def __init__(self, t, frags, data, lens=None, frame=None):
        self.type, self.frags, self.data = t, frags, bytes(data)
        self.lens = lens or [len(self.data)]
        self.frame = None if frame is None else bytes(frame)   # the frame itself, single-frame only

    def fields(self):
        return Fields(self.frame) if self.frame is not None else Fields.joined(self.type, self.data)


def describe(frame, rx, chained=False):
    op = frame[0]
    ck = "ok" if checksum(frame[:-1]) == frame[-1] else "BAD"
    if chained:
        ck = "ok (chained)"
    if not rx:
        return f"{TX_NAMES.get(op, '?')}, ck {ck}"
    return f"{RX_NAMES.get(op, f'type 0x{op:02X}')}, len {frame[1]}, frag {frame[2]}/{frame[3]}, ck {ck}"


# ---------------------------------------------------------------- light decoding
# Raw indices as in remote-to-host.md (raw[0] = type). Firmware 6.1 layouts. Each
# decoder only reads fields that lie wholly before the checksum byte, and decode()
# turns any surprise into a plain "raw only" result, so odd frames never raise.

class Fields:
    def __init__(self, frame):
        self.b = bytes(frame)
        self.n = max(len(self.b) - 1, 0)                 # bytes before the checksum
        self.is_joined = False

    @classmethod
    def joined(cls, t, data):
        """A joined multi-fragment message: raw indices kept (raw[4] = data[0]), no checksum."""
        f = cls(b"")
        f.b = bytes([t, 0, 1, 1]) + bytes(data)
        f.n, f.is_joined = len(f.b), True
        return f

    def has(self, i, w=1):
        return i + w <= self.n

    def u8(self, i):
        return self.b[i] if self.has(i) else None

    def s8(self, i):
        v = self.u8(i)
        return None if v is None else (v - 256 if v > 127 else v)

    def be(self, i, w):
        return int.from_bytes(self.b[i:i + w], "big") if self.has(i, w) else None

    def text(self, i):
        """NUL-terminated string from raw[i]; (text, index after the NUL or None)."""
        if not self.has(i):
            return None, None
        end = self.b.find(b"\0", i, self.n)
        stop = self.n if end < 0 else end
        return printable(self.b[i:stop]), (None if end < 0 else end + 1)


def printable(data):
    return "".join(chr(c) if 32 <= c < 127 else "." for c in data)


def cue_string(b6, b7, b8):
    """18 cues, 6 per byte in bits 0-5: '1' = continuity, cue 1 first."""
    return "|".join("".join("1" if (b >> k) & 1 else "." for k in range(6)) for b in (b6, b7, b8))


def module_type(b6, b7, b8):
    if b6 & 0x80:
        return {0xC0: "90M", 0x80: "72M", 0x40: "54M", 0x00: "36M"}[b7 & 0xC0]
    if b8 & 0xC0 == 0x80:
        return "WSQP/LeMaitre"
    if b8 & 0xC0 == 0xC0:
        return "6M"
    return "AudioBox" if b6 & 0x40 else "18M"


def igniter(b13):
    mode = "eMatch" if b13 & 0x08 else "Clip-on"
    if b13 & 0x04:
        volts = "24"
    elif b13 & 0x03 == 3:
        volts = "18"
    elif b13 & 0x02:
        volts = "14.8"
    elif b13 & 0x01:
        volts = "12"
    else:
        volts = "9"
    return f"{mode} {volts} V"


def button(v, sure=False):
    """Button byte read signed: -1 none, 0-17 = button n+1, 22 autofire, 28 external deadman."""
    q = "" if sure else "?"
    if v is None:
        return None
    return {-1: "none", 22: "autofire" + q, 28: "ext-deadman" + q}.get(
        v, f"{v + 1}{q}" if 0 <= v <= 17 else f"raw {v}?")


def dec_30(f):
    if not f.has(4, 4):
        return ""
    return f"flags device {f.u8(4)} module {f.u8(5)} fired {f.u8(6)}, byte7 0x{f.u8(7):02X}?"


def dec_41(f):
    out = []
    if f.has(4, 2):
        out.append(f"channel {f.be(4, 2)}")
    if f.has(6):
        out.append(f"battery {f.u8(6)}/9")
    if f.has(7):
        m = f.u8(7)
        key = {0: "mode 0?", 1: "TEST", 2: "ARMED", 3: "mode 3?"}[m & 3]
        extra = [name for bit, name in [(0x08, "firing-mode?"), (0x10, "script-started"),
                                        (0x20, "script-running"), (0x40, "awaiting-timecode"),
                                        (0x80, "awaiting-deadman")] if m & bit]
        out.append(" ".join([key] + extra))
    return ", ".join(out)


def dec_45(f):
    mid = f.be(4, 2)
    if mid is None:
        return ""
    if mid == 0xFFFE:
        return "id 0xFFFE start marker"
    if mid == 0xFFFF:
        return "id 0xFFFF end marker"
    out = [f"id {mid}"]
    if not f.has(6, 3):
        return out[0]
    b6, b7, b8 = f.u8(6), f.u8(7), f.u8(8)
    mtype = module_type(b6, b7, b8)
    parent = f.be(15, 2)                                # absent in 17-byte frames: see spec T4
    if mtype in ("36M", "54M", "72M", "90M") and parent is not None and 0 <= mid - parent < 5:
        out.append(f"{mtype} bank {'ABCDE'[mid - parent]}")
    else:
        out.append(mtype)
    if f.has(10, 2):
        raw = f.be(10, 2)
        out.append(f"channel {raw & ~0x0800}")
        out.append("ARMED" if raw & 0x0800 else "not armed")
    if f.has(9):
        b9 = f.u8(9)
        out.append("key ARM?" if b9 & 0x80 else "key TEST")
        out.append(f"signal {b9 & 0x7F} (-dBm, lower is better)")
    if f.has(12):
        out.append(f"batteries {f.u8(12) & 0x0F}/{f.u8(12) >> 4}")
    if f.has(13):
        out.append(igniter(f.u8(13)))
    out.append(f"parent {parent}" if parent is not None else "parent ?")
    cues = cue_string(b6, b7, b8)
    out.append(f"cues {cues}" + ("?(6M slot packing)" if mtype == "6M" else ""))
    return ", ".join(out)


def dec_61(f):
    out = []
    if f.has(4):
        out.append("18R2" if f.u8(4) == 1 else f"18R3 (type {f.u8(4)})")
    if f.has(5, 3):
        sub = f.u8(8)
        out.append(f"firmware {f.u8(5)}.{f.u8(6)}.{f.u8(7)}"
                   + (f" '{chr(sub)}'" if sub is not None and 32 <= sub < 127 else ""))
    if f.has(9, 4):
        out.append(f"script id? {f.be(9, 4)}")
    if f.has(13):
        out.append(f"script count? {f.u8(13)}")
    return ", ".join(out)


def dec_44(f):
    sid = f.s8(4)
    if sid is None:
        return ""
    if sid == -1:
        return "script id 0xFF: no more scripts"
    out = [f"script {sid}"]
    fields = [
        (5, 1, lambda: f"trigger button {button(f.s8(5))}"),
        (6, 1, lambda: f"button2/deadman {button(f.s8(6), sure=True)}"),
        (7, 2, lambda: f"trigger channel {f.be(7, 2)}?"),
        (9, 2, lambda: f"end channel {f.be(9, 2)}?"),
        (11, 1, lambda: f"disable button {button(f.s8(11))}"),
        (12, 1, lambda: f"groups {f.u8(12)}"),
        (13, 2, lambda: f"alt buttons {button(f.s8(13))}/{button(f.s8(14))}"),
        (15, 1, lambda: f"timecode {f.u8(15)}"),
        (16, 2, lambda: f"pyro events {f.be(16, 2)}"),
        (18, 4, lambda: script_length(f.be(18, 4))),
        (22, 2, lambda: f"alt lengths {f.u8(22)}/{f.u8(23)}"),
        (24, 1, lambda: f"DMX flag {f.u8(24)}"),
        (25, 2, lambda: f"DMX events {f.be(25, 2)}"),
        (27, 2, lambda: f"total events {f.be(27, 2)}"),
        (29, 4, lambda: f"GPS time {f.be(29, 4)}?"),
    ]
    for i, w, fmt in fields:
        if not f.has(i, w):
            out.append("(rest not in this frame)")
            return ", ".join(out)
        out.append(fmt())
    audio, nxt = f.text(33)                               # fw < 720 string start
    if audio is not None:
        out.append(f"audio {audio!r}?")
        name = f.text(nxt)[0] if nxt is not None else None
        out.append(f"name {name!r}?" if name is not None else "(name not in this frame)")
    if f.is_joined and f.n >= 6:
        # Last two data bytes of the joined message, meaning unknown. On a real 18R2 they
        # read 00 14 and, 2 s later, 00 28 (perhaps a counter; not asserted). The 00 may
        # also be the script name's NUL terminator.
        out.append(f"trailing bytes {f.b[f.n - 2:f.n].hex(' ')}?")
    return ", ".join(out)


def script_length(v):
    # Hundredths of a second: a real script whose last event is at 5.00 s read 500.
    step = " step-script?" if v >= 1 << 24 else ""
    v = v - (1 << 24) if v >= 1 << 24 else v
    return f"length {v} (hundredths = {v / 100:.2f} s){step}"


def event_time(t, idx):
    if t >= 1 << 24 and idx < 6000:
        return f"STEP? (time raw {t})"
    return f"time {t} (hundredths = {t / 100:.2f} s)"


def dec_65(f):
    out = []
    if f.has(4):
        out.append(f"script {f.u8(4)}")
    idx = f.be(5, 2)
    if idx is None:
        return ", ".join(out)
    out.append(f"event {idx}" + (" (end?)" if idx > 60000 else ""))
    if f.has(7, 4):
        out.append(event_time(f.be(7, 4), idx))
    if f.has(11, 2):
        out.append(f"channel {f.be(11, 2)}")
    if f.has(13, 4):
        mask = f.be(13, 4)
        out.append("cues " + (",".join(str(k + 1) for k in range(32) if mask >> k & 1) or "none"))
    if f.has(17):
        out.append(f"group {f.u8(17)}?")
    if f.has(18, 2):
        out.append(f"count/row {f.be(18, 2)}?")
    if f.has(20):
        out.append(f"description {f.text(20)[0]!r}?")
    return ", ".join(out)


def dec_76(f):
    out = [f"script {f.u8(4)}"] if f.has(4) else []
    n = f.be(5, 2)
    if n is not None:
        out.append(f"DMX event {n}" + (" (end)" if n > 60000 else ""))
    if n is not None and n <= 60000:
        if f.has(7, 4):
            out.append(f"time {f.be(7, 4)}?")
        if f.has(13):
            out.append(f"DMX channel {f.u8(12)}? value {f.u8(13)}")
    return ", ".join(out)


def dec_79(f):
    out = [f"script {f.u8(4)}"] if f.has(4) else []
    if f.has(5):
        out.append(f"alternate {f.u8(5)}")
    idx = f.be(6, 2)
    if idx is not None:
        out.append(f"event {idx}" + (" (end)" if idx > 65000 else ""))
    if idx is not None and idx <= 65000:
        if f.has(8):
            out.append(f"time index {f.u8(8)}?")
        if f.has(9, 3):
            out.append(f"channel {f.be(9, 2)} cue {f.u8(11)}")
        if f.has(14):
            out.append(f"description {f.text(14)[0]!r}?")
    return ", ".join(out)


def dec_50(f):
    name = f.text(4)[0]
    return "" if name is None else f"group name {name!r}"


DECODERS = {0x30: dec_30, 0x41: dec_41, 0x44: dec_44, 0x45: dec_45, 0x50: dec_50, 0x61: dec_61,
            0x65: dec_65, 0x76: dec_76, 0x79: dec_79}


def decode_msg(msg):
    """Short text decode of a joined multi-fragment Message. Never raises."""
    try:
        if msg.type not in DECODERS:
            return ""
        return DECODERS[msg.type](msg.fields())
    except Exception as e:                              # noqa: BLE001 - must never raise
        return f"(decode failed: {type(e).__name__}; raw only)"


def decode(frame):
    """Short text decode of one inbound frame, or "" if nothing to say. Never raises."""
    try:
        frame = bytes(frame)
        if len(frame) < 5 or frame[0] not in DECODERS:
            return ""
        n, m = frame[2], frame[3]
        if m > 1 and n != 1:
            return ""                                   # later fragment: not joined, not decoded
        text = DECODERS[frame[0]](Fields(frame))
        if text and m > 1:
            text += f" [fragment 1/{m} only]"
        return text
    except Exception as e:                              # noqa: BLE001 - must never raise
        return f"(decode failed: {type(e).__name__}; raw only)"


# ---------------------------------------------------------------- --set settings

VOLTS = {"9": 0, "12": 1, "14.8": 2, "18": 3, "24": 4}
SET_USAGE = {"flash": "MODULE on|off", "remote-channel": "N",
             "module-channel": "MODULE CHANNEL BANK", "module-mode": "MODULE ematch|clip VOLTS"}
FLASH_OFF_SENDS, FLASH_OFF_GAP = 3, 0.5     # the app sends "stop" three times, 500 ms apart
SET_TIMING = {"first": 2.0, "last": 2.0, "refresh": 6.0, "listen": 5.0}


def mode_text(mode):
    return igniter(mode) + ("" if mode in (0, 1, 2, 3, 4, 8, 9, 10, 11, 12) else " (?)")


def parse_setting(words):
    """--set NAME ARGS -> a description of the one message to send. Raises ValueError for
    anything malformed or out of range (before any port is opened)."""
    names = ", ".join(f"{k} {v}" for k, v in SET_USAGE.items())
    if not words or words[0] not in SET_USAGE:
        raise ValueError(f"--set needs one of: {names}")
    name, args = words[0], list(words[1:])
    if len(args) != len(SET_USAGE[name].split()):
        raise ValueError(f"usage: --set {name} {SET_USAGE[name]}")

    def number(text, what, base=10):
        try:
            v = int(text, 16 if base == 16 and text.lower().startswith("0x") else 10)
        except ValueError:
            raise ValueError(f"{what} {text!r} is not a number")
        if not 0 <= v <= 0xFFFF:
            raise ValueError(f"{what} {text} is out of range")
        return v

    s = types.SimpleNamespace(name=name, words=[name] + args, module=None, sends=1, rest=b"")
    if name != "remote-channel":
        s.module = number(args[0], "MODULE", 16)
        if not 0 <= s.module <= 0xFFFD:
            raise ValueError(f"MODULE {args[0]} is out of range (0-0xFFFD)")
    if name == "flash":
        if args[1] not in ("on", "off"):
            raise ValueError("flash takes on or off")
        on = args[1] == "on"
        s.op, s.rest, s.sends = 0x81, bytes([on]), 1 if on else FLASH_OFF_SENDS
        s.label = f"flash cues {'ON' if on else 'OFF'} on module {s.module}"
        s.expect = lambda a: (f"module address {a}'s cue LEDs start blinking (identify); no record "
                              "change is documented" if on else
                              f"module address {a}'s cue LEDs stop blinking; sent {FLASH_OFF_SENDS} times "
                              f"{int(FLASH_OFF_GAP * 1000)} ms apart, as the app sends stop")
    elif name == "remote-channel":
        ch = number(args[0], "N")
        s.op, s.rest = 0x23, ch.to_bytes(2, "big")
        s.label = f"set the remote's channel to {ch}"
        s.expect = lambda a: (f"the remote changes its radio channel to {ch} and raises 0x30 with the "
                              f"device flag; 0x41 bytes 4-5 then read {ch}")
    elif name == "module-channel":
        ch = number(args[1], "CHANNEL")
        b = args[2].upper()
        bank = "ABCDE".index(b) if len(b) == 1 and b in "ABCDE" else number(args[2], "BANK")
        s.op = 0x80
        s.rest = ch.to_bytes(2, "big") + bytes([min(bank, 255)])
        s.bank = bank
        s.label = f"move module {s.module} bank {'ABCDE'[bank] if 0 <= bank < 5 else bank} to channel {ch}"
        s.expect = lambda a: (f"module address {a} bank {'ABCDE'[bank] if 0 <= bank < 5 else bank} moves "
                              f"to channel {ch}: record bytes 10-11 of that bank should read {ch}. "
                              "This changes what later firing commands reach")
    else:
        kind = args[1].lower()
        if kind not in ("ematch", "clip"):
            raise ValueError("module-mode takes ematch or clip")
        if args[2] not in VOLTS:
            raise ValueError(f"VOLTS {args[2]!r} must be one of {', '.join(VOLTS)}")
        mode = VOLTS[args[2]] + (8 if kind == "ematch" else 0)
        s.op, s.rest = 0x27, bytes([mode])
        s.label = f"set module {s.module} to {mode_text(mode)} (mode byte {mode})"
        s.expect = lambda a: (f"module address {a} (all its banks) switches to {mode_text(mode)}: record "
                              f"byte 13 should read 0x{mode:02X}")
    s.payload = lambda addr: (b"" if s.module is None else addr.to_bytes(2, "big")) + s.rest
    try:
        check_settings(s.op, s.payload(s.module or 0))
    except NotAllowed as e:
        raise ValueError(str(e))
    return s


def module_fields(frame):
    """Decoded fields of a 0x45 module record, as an ordered dict of text (for diffs)."""
    f = Fields(frame)
    out = {}
    mid = f.be(4, 2)
    if mid is None or not f.has(6, 3):
        return out
    mtype = module_type(f.u8(6), f.u8(7), f.u8(8))
    parent = f.be(15, 2)
    bank = ""
    if mtype in ("36M", "54M", "72M", "90M") and parent is not None and 0 <= mid - parent < 5:
        bank = f" bank {'ABCDE'[mid - parent]}"
    out["type"] = mtype + bank
    if f.has(9):
        out["key"] = "ARM?" if f.u8(9) & 0x80 else "TEST"
        out["signal"] = str(f.u8(9) & 0x7F)
    if f.has(10, 2):
        out["channel"] = str(f.be(10, 2) & ~0x0800)
        out["armed"] = "yes" if f.be(10, 2) & 0x0800 else "no"
    if f.has(12):
        out["batteries"] = f"{f.u8(12) & 0x0F}/{f.u8(12) >> 4}"
    if f.has(13):
        out["output"] = f"{igniter(f.u8(13))} (0x{f.u8(13):02X})"
    out["parent"] = "?" if parent is None else str(parent)
    out["cues"] = cue_string(f.u8(6), f.u8(7), f.u8(8))
    return out


def raw_changes(a, b):
    """Byte-level differences between two frames, checksum byte excluded."""
    if len(a) != len(b):
        return [f"length {len(a)} -> {len(b)}"]
    return [f"byte {i}: {a[i]:02x} -> {b[i]:02x}" for i in range(len(a) - 1) if a[i] != b[i]]


def diff_snapshots(before, after):
    """Lines describing what changed between two snapshots {"status": 0x41 frame or None,
    "modules": {id: 0x45 frame}}."""
    out = []
    sb, sa = before["status"], after["status"]
    cb = Fields(sb).be(4, 2) if sb else None
    ca = Fields(sa).be(4, 2) if sa else None
    if cb is None or ca is None:
        out.append(f"remote channel: before {'not read' if cb is None else cb}, "
                   f"after {'not read' if ca is None else ca}")
    elif cb != ca:
        out.append(f"remote channel: {cb} -> {ca}  CHANGED")
    else:
        out.append(f"remote channel: {cb} (unchanged)")
    if sb and sa and raw_changes(sb, sa):
        out.append("remote status 0x41 raw: " + "; ".join(raw_changes(sb, sa)))
    mb, ma = before["modules"], after["modules"]
    for mid in sorted(set(mb) | set(ma)):
        if mid not in ma:
            out.append(f"module {mid}: heard before, NOT heard after (not reported since the refresh?)")
            continue
        if mid not in mb:
            out.append(f"module {mid}: not heard before, heard after: {decode(ma[mid])}")
            continue
        raw = raw_changes(mb[mid], ma[mid])
        if not raw:
            out.append(f"module {mid}: no change")
            continue
        fb, fa = module_fields(mb[mid]), module_fields(ma[mid])
        dec = [f"{k}: {fb.get(k)} -> {fa.get(k)}" for k in dict.fromkeys(list(fb) + list(fa))
               if fb.get(k) != fa.get(k)]
        out.append(f"module {mid}: CHANGED; raw " + "; ".join(raw)
                   + ("; decoded " + "; ".join(dec) if dec else ""))
    if not mb and not ma:
        out.append("modules: none heard before or after")
    return out


def configure(fd):
    attrs = termios.tcgetattr(fd)
    attrs[0] = 0                                        # iflag: no translation, no XON/XOFF
    attrs[1] = 0                                        # oflag
    attrs[2] = termios.CS8 | termios.CREAD | termios.CLOCAL   # 8N1, no RTS/CTS
    attrs[3] = 0                                        # lflag: raw, no echo
    attrs[4] = attrs[5] = termios.B115200
    termios.tcsetattr(fd, termios.TCSANOW, attrs)


class Probe:
    def __init__(self, fd, log, raw=None, step=False, listen_only=False, quiet=False, settings=frozenset()):
        self.fd, self.log, self.raw = fd, log, raw
        self.settings = frozenset(settings)             # SETTINGS opcodes this run was started for (--set)
        self.set_budget = 0                             # settings sends left; set only after confirmation
        self.walked = {}                                # module id -> 0x45 record from the last walk
        self.step, self.listen_only, self.quiet = step, listen_only, quiet
        self.t0 = time.monotonic()
        self.reader = FrameReader()
        self.inbox, self.todo = [], []
        self.auto = False                               # answer 0x30 / 0x41 automatically
        self.last_notice = None
        self.sent_auto = 0
        self.last_tx = self.last_rx = -1e9
        self.fw = None                                  # (major, minor, revision) from 0x61
        self.asm = Assembler()
        self.msgs = []                                  # complete messages (single frames and joined runs)
        self.events_read = 0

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
            self.assembled(self.asm.expire(time.monotonic()))

    def handle(self, kind, b):
        if kind == "junk":
            self.note(f"discarded {len(b)} unframed byte(s)", hex=b.hex())
            return
        chained = kind == "chained"
        dec = decode(b)
        self.event("rx", hex=b.hex(), **({"chained": True} if chained else {}),
                   **({"decoded": dec} if dec else {}))
        self.say(f"RX  {b.hex(' ')}  ({describe(b, True, chained)})" + (f"  = {dec}" if dec else ""))
        self.inbox.append(b)
        if b[3] > 1:
            data = b[4:-1]
            self.note(f"fragment {b[2]}/{b[3]} of 0x{b[0]:02X}: frame {len(b)} bytes, data {len(data)} "
                      f"bytes, checksum {'chained' if chained else 'standalone'}; data as text: "
                      f"{printable(data)!r}", frag=[b[2], b[3]], frame_len=len(b), data_len=len(data))
        self.assembled(self.asm.push(b, time.monotonic()))
        if b[0] == 0x61 and len(b) >= 9:
            self.fw = (b[5], b[6], b[7])
        if b[0] == 0x30 and len(b) >= 8:
            self.last_notice = b
            if self.auto:
                self.queue_ack(b)
        elif b[0] == 0x41 and self.auto:
            self.todo.append((0x60, b""))

    def assembled(self, events):
        """Act on Assembler events: log joined messages, abandoned and rejected fragments."""
        for kind, x in events:
            if kind == "abandoned":
                self.reader.break_chain()
                self.note(x)
            elif kind == "rejected":
                self.note(x + "; dropped")
            elif kind == "msg":
                self.msgs.append(x)
                if x.frags > 1:
                    dec = decode_msg(x)
                    self.event("msg", type=x.type, frags=x.frags, data_lens=x.lens, data=x.data.hex(),
                               **({"decoded": dec} if dec else {}))
                    self.say(f"MSG 0x{x.type:02X} joined from {x.frags} fragments, data "
                             f"{'+'.join(map(str, x.lens))} = {len(x.data)} bytes"
                             + (f"  = {dec}" if dec else ""))

    def queue_ack(self, notice):
        item = (0x31, bytes(notice[4:7]))               # echo the three change flags
        if any(f > 1 for f in item[1]):
            return self.note(f"0x30 flags {item[1].hex(' ')} are not 0/1; not acknowledging")
        if item not in self.todo:
            self.todo.append(item)

    def send(self, op, payload=b""):
        if self.listen_only:
            raise NotAllowed("listen-only mode")
        if op in SETTINGS:
            if op not in self.settings or self.set_budget <= 0:
                raise NotAllowed(f"0x{op:02X}: no confirmed settings send left (settings are never retried)")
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
        if op in SETTINGS:
            self.set_budget -= 1
        frame = transmit(self.fd, op, payload, settings=self.settings)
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

    def session(self, first_listen=2.0, last_listen=5.0, refresh=False, refresh_wait=3.0):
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
        if refresh:
            self.send(0x63)
            self.note(f"refresh requested; waiting {refresh_wait:g} s")
            self.pump(refresh_wait)
        self.walk_modules()
        self.auto = False
        self.note(f"listening {last_listen:g} s")
        self.pump(last_listen)
        self.note("session done")

    def walk_modules(self):
        mid, seen = 0xFFFF, set()
        self.walked = {}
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
            if nid < 0xFFFE:
                self.walked[nid] = rec
            mid = nid
        self.note(f"module walk: stopped at the {MAX_RECORDS}-record limit")

    # ------------------------------------------------------------ --set
    def snapshot(self, since=0):
        status = [f for f in self.inbox[since:] if f[0] == 0x41]
        return {"status": status[-1] if status else None, "modules": dict(self.walked)}

    def resolve(self, s):
        """The address to send for s.module: the parent's for a bank of a multi-bank module."""
        m = s.module
        rec = self.walked.get(m)
        if rec is None:
            self.note(f"module {m} was not in the module walk (not heard since the refresh?); "
                      f"sending address {m} (0x{m:04X}) as given")
            return m
        f = Fields(rec)
        parent, mtype = f.be(15, 2), module_type(f.u8(6), f.u8(7), f.u8(8))
        if parent is not None and parent != m and 0 <= m - parent < 5:
            self.note(f"module {m} is {mtype} bank {'ABCDE'[m - parent]} of parent {parent}; the docs say a "
                      f"sub-unit is addressed by its parent, so sending PARENT address {parent} "
                      f"(0x{parent:04X}), not {m}")
            if s.op == 0x80 and s.bank != m - parent:
                self.note(f"note: BANK given is {'ABCDE'[s.bank]}, but module {m} is bank "
                          f"{'ABCDE'[m - parent]}; sending bank {'ABCDE'[s.bank]} as given")
            return parent
        self.note(f"module {m} is {mtype}" + (f" (its own parent)" if parent == m else ", no parent field")
                  + f"; sending address {m} (0x{m:04X})")
        return m

    def summarize(self, frames, what):
        kinds, flags = {}, {}
        for b in frames:
            kinds[b[0]] = kinds.get(b[0], 0) + 1
            if b[0] == 0x30 and len(b) >= 9:
                k = b[4:8].hex(" ")
                flags[k] = flags.get(k, 0) + 1
        self.note(f"{what}: " + (", ".join(f"{n}x 0x{t:02X} {RX_NAMES.get(t, '?')}" for t, n in kinds.items())
                                  or "nothing received"))
        if flags:
            self.note(f"{what}: heartbeat 0x30 bytes 4-7 (device, module, fired flags, byte 7): "
                      + ", ".join(f"{k} x{n}" for k, n in flags.items()))

    def run_setting(self, s, yes=False, ask=input, timing=SET_TIMING):
        """The --set flow. Returns True if the message was sent."""
        t = timing
        self.note(f"--set {' '.join(s.words)}: read-only session with a refresh first (the 'before' state)")
        self.session(first_listen=t["first"], last_listen=t["last"], refresh=True, refresh_wait=t["refresh"])
        before = self.snapshot()
        self.note("before: " + ("remote status not read" if before["status"] is None else
                                f"remote {decode(before['status'])}") + f"; {len(before['modules'])} module(s)")
        addr = None if s.module is None else self.resolve(s)
        payload = s.payload(addr)
        check_settings(s.op, payload)                    # out of range: refused before anything is written
        msg = bytes([s.op]) + payload
        frame = msg + bytes([checksum(msg)])
        times = f"{s.sends} times, {int(FLASH_OFF_GAP * 1000)} ms apart" if s.sends > 1 else "once"
        self.note(f"ABOUT TO SEND {frame.hex(' ')} ({TX_NAMES[s.op]}) {times}: {s.label}", frame=frame.hex())
        self.note(f"expected: {s.expect(addr)}")
        if yes:
            self.note("--yes given: sending without asking")
        else:
            try:
                answer = ask(f"Send {frame.hex(' ')} {times}? Type yes to send, anything else cancels: ")
            except EOFError:
                answer = ""
            if answer.strip() != "yes":
                self.note(f"not confirmed (answer {answer.strip()!r}); nothing sent")
                return False
            self.note("confirmed by the operator")
        start = len(self.inbox)
        self.set_budget = s.sends
        try:
            for k in range(s.sends):
                if k:
                    self.pump(FLASH_OFF_GAP)
                self.send(s.op, payload)
        finally:
            self.set_budget = 0
        self.note(f"sent; not retried. Listening {t['listen']:g} s")
        self.pump(t["listen"])
        self.summarize(self.inbox[start:], "heard after the send")
        self.note("after: device info, status, refresh, module walk")
        self.sent_auto = 0
        since = len(self.inbox)
        self.session(first_listen=0.0, last_listen=t["last"], refresh=True, refresh_wait=t["refresh"])
        after = self.snapshot(since)
        self.note("before/after diff:")
        for line in diff_snapshots(before, after):
            self.note("diff " + line, diff=True)
        if s.op == 0x81 and s.rest == b"\x01":
            self.note(f"REMINDER: the module is still blinking. Stop it with: tools/probe.py --set flash "
                      f"{s.module} off   (the app sends stop {FLASH_OFF_SENDS} times, "
                      f"{int(FLASH_OFF_GAP * 1000)} ms apart; flash off does the same)")
        return True

    # ------------------------------------------------------------ script read-back

    def wait_msg(self, rtype, timeout):
        """Wait for a complete reply of type rtype: a single frame, or a multi-fragment message
        once its last fragment has arrived. Returns the Message, or None on timeout."""
        start, end = len(self.msgs), time.monotonic() + timeout
        while time.monotonic() < end:
            self.pump(0.05)
            self.service()
            for m in self.msgs[start:]:
                if m.type == rtype:
                    return m
        return None

    def fetch(self, what, op, payload, rtype):
        """Send one script read request (TRIES tries); return the reply's Fields (raw indices,
        joined data for a multi-fragment reply), or None."""
        for attempt in range(TRIES):
            self.send(op, payload)
            msg = self.wait_msg(rtype, REPLY_WAIT)
            if msg:
                return msg.fields()
            self.note(f"{what}: no 0x{rtype:02X} reply to 0x{op:02X} (try {attempt + 1}/{TRIES})")
        return None

    def walk_scripts(self):
        if self.fw is None or self.fw[:2] != (6, 1):
            fw = "unknown" if self.fw is None else ".".join(map(str, self.fw))
            return self.note(f"scripts: firmware {fw} is not 6.1.x; the allowlisted payload lengths "
                             "and the decoders are for 6.1, so no script requests are sent")
        for a in SCRIPT_ASSUMPTIONS:
            self.note(f"scripts assumption: {a}")
        scripts = self.walk_index()
        for sid, head in scripts:
            self.note(f"script {sid}: reading events, groups, DMX events, alternate events")
            self.walk_list(f"script {sid} events", 0x49, 0x65, sid, 5, 60000, head.be(16, 2))
            self.walk_groups(sid, head.u8(12))
            self.walk_list(f"script {sid} DMX", 0x51, 0x76, sid, 5, 60000, head.be(25, 2))
            self.walk_list(f"script {sid} alternates", 0x79, 0x79, sid, 6, 65000, None)
        self.note(f"scripts done: {len(scripts)} script(s), {self.events_read} event record(s) read")

    def walk_index(self):
        sid, seen, out = 0xFF, set(), []
        while True:
            head = self.fetch("script index", 0x48, bytes([sid]), 0x44)
            if head is None:
                self.note("script index: no reply, stopping")
                break
            nid = head.u8(4)
            if nid is None:
                self.note("script index: reply too short for a script id, stopping")
                break
            if nid == 0xFF:
                self.note("script index: end of list (id 0xFF)")
                break
            if nid in seen:
                self.note(f"script index: id {nid} repeated, stopping")
                break
            seen.add(nid)
            out.append((nid, head))
            if len(out) >= MAX_SCRIPTS:
                self.note(f"script index: stopped at the {MAX_SCRIPTS}-script limit")
                break
            sid = nid
        return out

    def walk_list(self, what, op, rtype, sid, at, end_above, count):
        """Walk event records from index 0xFFFF, sending back each returned index.
        `at` is the raw offset of the BE16 index in the reply; `count` the header's count or None."""
        idx, seen, got = 0xFFFF, set(), 0
        while True:
            if self.events_read >= MAX_EVENTS:
                return self.note(f"{what}: {MAX_EVENTS}-event limit reached, stopping")
            rec = self.fetch(what, op, bytes([sid]) + idx.to_bytes(2, "big"), rtype)
            if rec is None:
                return self.note(f"{what}: no reply, stopping")
            nidx = rec.be(at, 2)
            if nidx is None:
                return self.note(f"{what}: reply too short for an index, stopping")
            if nidx > end_above:
                return self.note(f"{what}: end of list (index {nidx} > {end_above}) after {got} record(s)")
            if rec.u8(4) != sid:
                return self.note(f"{what}: reply is for script {rec.u8(4)}, not {sid}; stopping")
            if nidx in seen:
                return self.note(f"{what}: index {nidx} repeated, stopping")
            seen.add(nidx)
            got += 1
            self.events_read += 1
            if count is not None and got >= count:
                return self.note(f"{what}: read {got} record(s), the count in the script header; stopping")
            idx = nidx

    def walk_groups(self, sid, count):
        if count is None:
            return self.note(f"script {sid} groups: count not in the header; none asked")
        if count == 0:
            return self.note(f"script {sid} groups: header says 0; none asked")
        if count > MAX_GROUPS:
            self.note(f"script {sid} groups: header says {count}; asking only {MAX_GROUPS}")
        for g in range(1, min(count, MAX_GROUPS) + 1):
            if self.fetch(f"script {sid} group {g}", 0x50, bytes([sid, g]), 0x50) is None:
                return self.note(f"script {sid} groups: no reply for group {g}, stopping")


def main():
    epilog = __doc__[__doc__.index("--set NAME ARGS (one per run"):__doc__.index("\nSession:")]
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0], epilog=epilog,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", help="serial device (default: the only /dev/cu.usbmodem*)")
    ap.add_argument("--step", action="store_true", help="wait for Return before each transmission")
    ap.add_argument("--listen-only", action="store_true", help="open read-only, transmit nothing")
    ap.add_argument("--scripts", action="store_true",
                    help="after the session, read back the stored scripts (read requests only)")
    ap.add_argument("--refresh", action="store_true",
                    help="send the module refresh request (0x63) before walking the module list")
    ap.add_argument("--set", nargs="+", action="append", metavar="NAME_OR_ARG",
                    help="send ONE settings message after a read-only 'before' session, then diff: "
                         + "; ".join(f"{k} {v}" for k, v in SET_USAGE.items())
                         + ". MODULE is the id the probe shows; VOLTS 9, 12, 14.8, 18 or 24; BANK A-E or 0-4")
    ap.add_argument("--yes", action="store_true", help="with --set: do not ask for confirmation")
    ap.add_argument("--selftest", action="store_true", help="test against a simulated remote (no device)")
    ap.add_argument("--out", default=os.path.join(os.path.dirname(__file__), "..", "captures", "private"))
    args = ap.parse_args()
    if args.selftest:
        sys.exit(selftest())
    if args.scripts and args.listen_only:
        ap.error("--scripts transmits read requests; it cannot be combined with --listen-only")
    setting = None
    if args.yes and not args.set:
        ap.error("--yes only applies to --set")
    if args.set:
        if len(args.set) > 1:
            ap.error("only one --set per run")
        if args.listen_only or args.scripts:
            ap.error("--set cannot be combined with --listen-only or --scripts")
        try:
            setting = parse_setting(args.set[0])
        except ValueError as e:
            ap.error(f"--set: {e}")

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
        probe = Probe(fd, log, raw, step=args.step, listen_only=args.listen_only,
                      settings=frozenset([setting.op]) if setting else frozenset())
        try:
            configure(fd)
            probe.note("start", port=port, listen_only=args.listen_only, step=args.step,
                       set=setting.words if setting else None, wall=time.strftime("%Y-%m-%dT%H:%M:%S%z"))
            if args.listen_only:
                probe.note("listen-only: nothing will be sent. Ctrl-C to stop.")
                while True:
                    probe.pump(3600)
            elif setting:
                probe.run_setting(setting, yes=args.yes)
            else:
                probe.session(refresh=args.refresh)
                if args.scripts:
                    probe.walk_scripts()
                    probe.note("listening 2 s")
                    probe.pump(2.0)
        except KeyboardInterrupt:
            print()
            probe.note("stopped by Ctrl-C")
        except PortGone as e:
            probe.note(f"port went away: {e}")
        except NotAllowed as e:
            probe.note(f"refused, nothing written for it: {e}")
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

# The real session in docs/protocol/verified.md (device id bytes replaced with aa bb cc).
REAL_INFO = mkframe(0x61, bytes.fromhex("01060109720000000300aabbcc00"))     # 19 bytes
REAL_STATUS = bytes.fromhex("4110010100000901000000000100 65c3".replace(" ", ""))
REAL_START = bytes.fromhex("45130101fffe000000000000000000ffffa4f9")
REAL_36A = bytes.fromhex("451301010000800000070000990a000000a428")
REAL_36B = bytes.fromhex("451301010001800040070001990a000000a46a")
REAL_18M = bytes.fromhex("451301010002000040160002880a000002a4ec")
REAL_END = bytes.fromhex("45130101ffff000000000000000000ffffa4fa")


def fragframes(rtype, chunks):
    """A multi-fragment message as the 18R2 sends it: fragment 1 with the usual checksum,
    each later one with the chained checksum (previous checksum + own bytes)."""
    out, ck = [], 0
    for n, data in enumerate(chunks, 1):
        body = bytes([rtype, len(data) + 5, n, len(chunks)]) + bytes(data)
        ck = (ck + checksum(body)) & 0xFF
        out.append(body + bytes([ck]))
    return out


# The real 2-fragment 0x44 reply to 48 ff 47 from an 18R2 (script "BridgeTest"); a second
# request 2 s later gave the same fragment 1 and REAL_44_2B. Fragment 2's checksum is chained.
REAL_44_1 = bytes.fromhex("442d01020000ff00000000ff00ffff000005000001f40000ff0000000500000000"
                          "00427269646765546573745b")
REAL_44_2A = bytes.fromhex("440702020014be")
REAL_44_2B = bytes.fromhex("440702020028d2")

# A simulated BridgeTest-like script 0: header (raw 4..32) then audio "", name and the
# unexplained trailing byte, sent as two chained fragments. One disable group, five pyro
# events, length 500 (5.00 s), no DMX, no alternates.
SIM_HEADER = (bytes([0, 0, 0xFF, 0, 0, 0, 0, 0xFF, 1, 0xFF, 0xFF, 0, 0, 5, 0, 0, 1, 0xF4, 0, 0, 0,
                     0, 0, 0, 5, 0, 0, 0, 0]) + b"\0BridgeTest\0\x14")
SIM_44 = fragframes(0x44, [SIM_HEADER[:30], SIM_HEADER[30:]])
SIM_EVENTS = [(10, 0, 1, b"test A1"), (20, 0, 2, b"test A2"), (35, 1, 1, b"test B1"),
              (50, 2, 1, b"test 18M 1"), (50, 2, 18, b"test 18M 18")]


def sim_event(k):
    t, ch, cue, desc = SIM_EVENTS[k]
    return mkframe(0x65, bytes([0]) + k.to_bytes(2, "big") + t.to_bytes(4, "big") + ch.to_bytes(2, "big")
                   + (1 << (cue - 1)).to_bytes(4, "big") + bytes([1]) + k.to_bytes(2, "big") + desc)


def sim_state(multibank=False):
    """Simulated remote state: channel and modules (id -> type bytes, signal, channel,
    batteries, output byte, parent or None for the short 16-byte demo-style record)."""
    if not multibank:
        mods = {0x0025: dict(type=[0x3F, 0x3F, 0x3F], sig=0x5A, ch=1, batt=0x33, mode=0x08, parent=None),
                0x0031: dict(type=[0x3F, 0x3F, 0x3F], sig=0x5A, ch=1, batt=0x33, mode=0x08, parent=None)}
    else:                                           # like the real bench: a 36M (ids 16, 17) and an 18M (18)
        mods = {0x10: dict(type=[0x80, 0x00, 0x00], sig=7, ch=0, batt=0x99, mode=0x0A, parent=0x10),
                0x11: dict(type=[0x80, 0x00, 0x40], sig=7, ch=1, batt=0x99, mode=0x0A, parent=0x10),
                0x12: dict(type=[0x00, 0x00, 0x40], sig=22, ch=2, batt=0x88, mode=0x0A, parent=0x12)}
    return {"channel": 5, "modules": mods, "refreshed": False, "flash": {}, "applied": []}


def sim_record(mid, m):
    if mid >= 0xFFFE:
        return REAL_START if mid == 0xFFFE else REAL_END
    data = [mid >> 8, mid & 0xFF] + m["type"] + [m["sig"], m["ch"] >> 8, m["ch"] & 0xFF, m["batt"], m["mode"], 0]
    if m["parent"] is not None:
        data += [m["parent"] >> 8, m["parent"] & 0xFF, 0xA4]
    return mkframe(0x45, data)


def sim_apply(state, cmd):
    """Apply a settings message to the simulated state. Returns a 0x30 notice to raise, or None."""
    op, p = cmd[0], cmd[1:-1]
    mods = state["modules"]
    state["applied"].append(bytes(cmd))
    owner = lambda mid: mods[mid]["parent"] if mods[mid]["parent"] is not None else mid
    if op == 0x23:
        state["channel"] = int.from_bytes(p, "big")
        return mkframe(0x30, [1, 0, 0, 0x20])           # device flag
    addr = int.from_bytes(p[:2], "big")
    if op == 0x81:
        state["flash"][addr] = p[2]
    elif op == 0x80:
        target = addr + p[4]
        if target in mods and owner(target) == addr:
            mods[target]["ch"] = int.from_bytes(p[2:4], "big")
            return mkframe(0x30, [0, 1, 0, 0x20])       # module flag (assumed)
    elif op == 0x27:
        for mid in mods:
            if owner(mid) == addr:
                mods[mid]["mode"] = p[2]
        return mkframe(0x30, [0, 1, 0, 0x20])
    return None


def sim_remote(master, stop, got, state=None):
    """Stands in for the 18R2 on the pty master: notices until acked, replies to queries,
    applies the four settings messages to `state`."""
    port = os.fdopen(master, "r+b", buffering=0, closefd=False)
    state = sim_state() if state is None else state
    lengths = {op: n + 2 for op, n in ALLOWED.items()}
    lengths.update({op: sum(w for _, w, _, _ in spec) + 2 for op, spec in SETTINGS.items()})
    buf, acked, next_notice, notice = b"", False, 0.0, CAPTURED
    while not stop.is_set():
        order = sorted(state["modules"])
        walk = dict(zip(order, order[1:] + [0xFFFF]))
        walk[0xFFFE] = order[0]
        walk[0xFFFF] = 0xFFFE if state["refreshed"] else order[0]
        if not acked and time.monotonic() >= next_notice:
            port.write(notice)
            next_notice = time.monotonic() + 1.0
        if select.select([master], [], [], 0.05)[0]:
            buf += os.read(master, 256)
        while buf and len(buf) >= lengths.get(buf[0], 1):
            n = lengths.get(buf[0], 1)
            cmd, buf = buf[:n], buf[n:]
            got.append(cmd)
            if cmd[0] in SETTINGS:
                raised = sim_apply(state, cmd)
                if raised:
                    notice, acked, next_notice = raised, False, 0.0
            elif cmd[0] == 0x31:
                acked = True
            elif cmd[0] == 0x63:
                state["refreshed"] = True
            elif cmd[0] == 0x61:
                port.write(DEVINFO[:4])                  # reply split across two reads
                time.sleep(0.05)
                port.write(DEVINFO[4:])
            elif cmd[0] == 0x66:
                ch = state["channel"]
                port.write(mkframe(0x41, [ch >> 8, ch & 0xFF, 0x64, 1, 0, 0, 0, 0, 0]))   # = STATUS at ch 5
            elif cmd[0] == 0x6C:
                nid = walk.get(int.from_bytes(cmd[1:3], "big"), 0xFFFF)
                rec = sim_record(nid, state["modules"].get(nid))
                port.write((b"\x13\x37" if nid == 0x0031 else b"") + rec)   # garbage before one
            elif cmd[0] == 0x48:
                if cmd[1] == 0xFF:
                    port.write(CAPTURED)                 # a heartbeat just before the reply
                    port.write(SIM_44[0])
                    time.sleep(0.05)                     # fragments in separate reads
                    port.write(SIM_44[1])
                else:
                    port.write(mkframe(0x44, [0xFF]))
            elif cmd[0] == 0x49:
                idx = int.from_bytes(cmd[2:4], "big")
                k = 0 if idx == 0xFFFF else idx + 1
                port.write(sim_event(k) if k < len(SIM_EVENTS) else mkframe(0x65, [0, 0xFF, 0xFF]))
            elif cmd[0] == 0x50:
                port.write(mkframe(0x50, b"Finale\0"))
            elif cmd[0] == 0x51:
                port.write(mkframe(0x76, [0, 0xFF, 0xFF]))
            elif cmd[0] == 0x79:
                port.write(mkframe(0x79, [0, 0, 0xFF, 0xFF]))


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

    # Multi-fragment framing: the real 2-fragment 0x44 exchange, both variants.
    kinds = lambda evs: [k for k, _ in evs]
    for name, f2, tail in [("A", REAL_44_2A, "0014"), ("B", REAL_44_2B, "0028")]:
        r = FrameReader()
        ev = r.feed(REAL_44_1 + f2) + r.flush()
        check(f"real 0x44 {name}: fragment 1 standalone, fragment 2 chained, no junk",
              ev == [("frame", REAL_44_1), ("chained", f2)] and checksum(f2[:-1]) != f2[-1])
        r, ev = FrameReader(), []
        for i, c in enumerate(REAL_44_1 + f2):
            ev += r.feed(bytes([c]))
        check(f"real 0x44 {name}: byte by byte, same result", kinds(ev) == ["frame", "chained"])
        a = Assembler()
        out = [x for f in (REAL_44_1, f2) for x in a.push(f, 0.0)]
        msg = [x for k, x in out if k == "msg"]
        check(f"real 0x44 {name}: joined 40+2 = 42 data bytes ending {tail}",
              kinds(out) == ["partial", "msg"] and len(msg[0].data) == 42 and msg[0].frags == 2
              and msg[0].lens == [40, 2] and msg[0].data[-2:].hex() == tail
              and msg[0].data[:40] == REAL_44_1[4:-1])
        dec = decode_msg(msg[0])
        check(f"real 0x44 {name}: decoded from joined data, length in hundredths, trailing bytes '?'",
              dec.startswith("script 0, trigger button 1?") and "pyro events 5" in dec
              and "length 500 (hundredths = 5.00 s)" in dec and "name 'BridgeTest'?" in dec
              and dec.endswith(f"trailing bytes {tail[:2]} {tail[2:]}?"))
    r = FrameReader()
    ev = r.feed(REAL_44_2A) + r.flush()
    check("fragment 2 with no fragment 1 before it is rejected as junk", ev == [("junk", REAL_44_2A)])
    check("assembler rejects fragment 2 with no fragment 1",
          kinds(Assembler().push(REAL_44_2A, 0.0)) == ["rejected"])
    alone = REAL_44_2A[:-1] + bytes([checksum(REAL_44_2A[:-1])])
    r = FrameReader()
    check("continuation valid standalone but not chained: accepted by the standalone rule only",
          r.feed(REAL_44_1 + alone) == [("frame", REAL_44_1), ("frame", alone)])
    r = FrameReader()
    ev = r.feed(REAL_44_1 + CAPTURED + REAL_44_2A) + r.flush()
    check("a frame between fragments breaks the chain: fragment 2 rejected",
          ev == [("frame", REAL_44_1), ("frame", CAPTURED), ("junk", REAL_44_2A)])
    wrong_m = REAL_44_2A[:3] + b"\x03" + REAL_44_2A[4:6]
    wrong_m += bytes([(0x5B + checksum(wrong_m)) & 0xFF])
    r = FrameReader()
    ev = r.feed(REAL_44_1 + wrong_m) + r.flush()
    check("chained checksum with the wrong fragment count is rejected", kinds(ev) == ["frame", "junk"])
    three = fragframes(0x44, [b"\xaa", b"\xbb", b"\xcc"])
    r, a = FrameReader(), Assembler()
    ev = r.feed(b"".join(three))
    out = [x for _, f in ev for x in a.push(f, 0.0)]
    check("3 fragments chain the same way (assumed) and join",
          kinds(ev) == ["frame", "chained", "chained"]
          and [x.data for k, x in out if k == "msg"] == [b"\xaa\xbb\xcc"])
    a = Assembler()
    a.push(REAL_44_1, 10.0)
    t_out = a.expire(10.99) + a.expire(11.0)
    check("assembler abandons a partial message after 1 s without the next fragment",
          kinds(t_out) == ["abandoned"] and "no fragment 2 within 1 s" in t_out[0][1]
          and kinds(a.push(REAL_44_2A, 11.1)) == ["rejected"])
    a = Assembler()
    a.push(REAL_44_1, 0.0)
    check("assembler abandons a partial message when another frame arrives",
          kinds(a.push(CAPTURED, 0.1)) == ["abandoned", "msg"])
    a = Assembler()
    a.push(REAL_44_1, 0.0)
    check("assembler abandons a partial message when a new fragment 1 arrives",
          kinds(a.push(REAL_44_1, 0.1) + a.push(REAL_44_2B, 0.2)) == ["abandoned", "partial", "msg"])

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

    check("allowlist is exactly the 6 session messages + 5 script reads, with fw-6.1 lengths",
          dict(ALLOWED) == {0x31: 3, 0x60: 0, 0x61: 0, 0x63: 0, 0x66: 0, 0x6C: 2,
                            0x48: 1, 0x49: 3, 0x50: 2, 0x51: 3, 0x79: 3})
    forbidden = [0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x29, 0x2A, 0x2B, 0x2C, 0x32,
                 0x46, 0x62, 0x64, 0x65, 0x67, 0x68, 0x69, 0x6A, 0x6B, 0x6D, 0x6E, 0x6F, 0x70,
                 0x71, 0x72, 0x73, 0x74, 0x75, 0x77, 0x78, 0x80, 0x81]
    check("no set/arm/fire/clear/upload/config opcode is on the allowlist",
          not set(forbidden) & set(ALLOWED))
    refused = [raises(NotAllowed, transmit, slave, op, pl) for op, pl in [
        (0x21, b""), (0x26, b"\x00"), (0x77, b""), (0x48, b""), (0x48, b"\xff\xff"),
        (0x49, b"\x00\xff"), (0x49, b"\x00\xff\xff\xff"), (0x50, b"\x00"), (0x51, b"\xff\xff"),
        (0x79, b"\x00\xff"), (0x79, b"\x00\x00\xff\xff")]]
    check("0x21, 0x26, 0x77 and wrong-length script reads (incl. 2-byte pre-610 0x51) raise, nothing written",
          all(refused) and not select.select([master], [], [], 0.3)[0])
    for op, payload, want in [(0x48, b"\xff", "48ff47"), (0x48, b"\x00", "480048"),
                              (0x49, b"\x00\xff\xff", "4900ffff47"), (0x49, b"\x00\x00\x03", "490000034c"),
                              (0x50, b"\x00\x01", "50000151"), (0x51, b"\x00\xff\xff", "5100ffff4f"),
                              (0x79, b"\x00\xff\xff", "7900ffff77")]:
        transmit(slave, op, payload)
        check(f"transmit 0x{op:02X} {payload.hex()} -> {want}", os.read(master, 64).hex() == want)

    # ---- settings (--set) at the transmit() level
    quiet_port = lambda: not select.select([master], [], [], 0.3)[0]
    examples = [(0x81, "001201", "8100120194"), (0x23, "0005", "23000528"),
                (0x80, "0012000500", "80001200050097"), (0x27, "001209", "2700120942")]
    check("settings table is exactly 0x81, 0x23, 0x80, 0x27, disjoint from the read-only allowlist",
          set(SETTINGS) == {0x81, 0x23, 0x80, 0x27} and not set(SETTINGS) & set(ALLOWED))
    check("settings refused without --set (no settings opcodes given), nothing written",
          all(raises(NotAllowed, transmit, slave, op, bytes.fromhex(pl)) for op, pl, _ in examples)
          and quiet_port())
    check("a settings opcode is refused when --set named a different one, nothing written",
          all(raises(NotAllowed, transmit, slave, op, bytes.fromhex(pl), frozenset(SETTINGS) - {op})
              for op, pl, _ in examples) and quiet_port())
    for op, pl, want in examples:
        transmit(slave, op, bytes.fromhex(pl), settings=frozenset([op]))
        check(f"settings doc example 0x{op:02X} -> {want}", os.read(master, 64).hex() == want)
    every = frozenset(SETTINGS)
    bad = [(0x23, "00c8"), (0x23, "ffff"), (0x80, "0012 00c8 00"), (0x80, "0012 0005 05"),
           (0x81, "0012 02"), (0x27, "0012 05"), (0x27, "0012 07"), (0x27, "0012 0d"), (0x27, "0012 ff"),
           (0x81, "fffe 01"), (0x27, "ffff 09"), (0x80, "fffe 0005 00"),
           (0x23, "05"), (0x81, "0012"), (0x80, "0012 0005"), (0x27, "0012 09 00")]
    check("out-of-range or wrong-length settings refused even with --set, nothing written",
          all(raises(NotAllowed, transmit, slave, op, bytes.fromhex(pl.replace(" ", "")), every)
              for op, pl in bad) and quiet_port())
    others = [(0x21, b""), (0x22, b""), (0x67, b"\x00\x01\x01\x00\x00"), (0x64, b""), (0x77, b""),
              (0x24, b""), (0x25, b"\x01"), (0x26, b"\x00"), (0x2C, b"\x00\x05"), (0x32, b"\x00\x00\x01")]
    check("other non-read opcodes (0x21, 0x22, 0x67, 0x64, 0x77, 0x24, ...) refused even with --set",
          all(raises(NotAllowed, transmit, slave, op, pl, every | {op}) for op, pl in others) and quiet_port())
    sp = Probe(slave, io.StringIO(), quiet=True)
    check("a normal-run probe refuses every settings message", all(
        raises(NotAllowed, sp.send, op, bytes.fromhex(pl)) for op, pl, _ in examples) and quiet_port())
    sp = Probe(slave, io.StringIO(), quiet=True, settings=every)
    check("a --set probe refuses a settings send that was not confirmed (budget 0)", all(
        raises(NotAllowed, sp.send, op, bytes.fromhex(pl)) for op, pl, _ in examples) and quiet_port())
    sp.set_budget = 1
    sp.send(0x23, b"\x00\x05")
    check("after confirmation exactly one send; the next (a retry) is refused",
          os.read(master, 64).hex() == "23000528" and raises(NotAllowed, sp.send, 0x23, b"\x00\x05")
          and quiet_port())
    sp.set_budget = 5
    check("a --set probe still refuses 0x21/0x67/0x77", all(
        raises(NotAllowed, sp.send, op, pl) for op, pl in others[:5:2]) and quiet_port())

    # ---- --set command line parsing
    frame_of = lambda st, addr: (lambda m: (m + bytes([checksum(m)])).hex())(bytes([st.op]) + st.payload(addr))
    check("--set doc examples build the documented frames", [
        frame_of(parse_setting(["flash", "0x12", "on"]), 0x12),
        frame_of(parse_setting(["remote-channel", "5"]), None),
        frame_of(parse_setting(["module-channel", "18", "5", "A"]), 0x12),
        frame_of(parse_setting(["module-mode", "0x12", "ematch", "12"]), 0x12)] == [w for _, _, w in examples])
    check("--set module-mode clip 24 -> mode 4, ematch 14.8 -> mode 10, bank E -> 4, bank 3 -> 3",
          parse_setting(["module-mode", "1", "clip", "24"]).rest == b"\x04"
          and parse_setting(["module-mode", "1", "ematch", "14.8"]).rest == b"\x0a"
          and parse_setting(["module-channel", "1", "7", "e"]).rest == b"\x00\x07\x04"
          and parse_setting(["module-channel", "1", "7", "3"]).rest == b"\x00\x07\x03")
    check("--set flash off is sent 3 times, everything else once",
          parse_setting(["flash", "1", "off"]).sends == 3 and parse_setting(["flash", "1", "on"]).sends == 1
          and parse_setting(["remote-channel", "0"]).sends == 1)
    badargs = [["remote-channel", "200"], ["remote-channel", "-1"], ["remote-channel", "x"],
               ["module-channel", "1", "200", "A"], ["module-channel", "1", "5", "F"],
               ["module-channel", "1", "5", "5"], ["module-mode", "1", "ematch", "13"],
               ["module-mode", "1", "fuse", "12"], ["flash", "1", "maybe"], ["flash", "0xfffe", "on"],
               ["flash", "65536", "on"], ["flash", "1"], ["fire", "1"], [], ["remote-channel", "1", "2"]]
    check("--set with out-of-range or malformed values is refused at parse time",
          all(raises(ValueError, parse_setting, a) for a in badargs))

    check("decode 0x61 real: 18R2, firmware 6.1.9 'r'",
          decode(REAL_INFO).startswith("18R2, firmware 6.1.9 'r'"))
    check("decode 0x41 real: channel 0, battery 9/9, TEST",
          decode(REAL_STATUS) == "channel 0, battery 9/9, TEST")
    check("decode 0x45 markers", decode(REAL_START) == "id 0xFFFE start marker"
          and decode(REAL_END) == "id 0xFFFF end marker")
    want_a = ("id 0, 36M bank A, channel 0, not armed, key TEST, signal 7 (-dBm, lower is better), "
              "batteries 9/9, eMatch 14.8 V, parent 0, cues ......|......|......")
    check("decode 0x45 real 36M bank A", decode(REAL_36A) == want_a)
    check("decode 0x45 real 36M bank B on channel 1, parent 0",
          decode(REAL_36B).startswith("id 1, 36M bank B, channel 1, not armed, key TEST, signal 7 ")
          and "parent 0," in decode(REAL_36B))
    check("decode 0x45 real 18M on channel 2, batteries 8/8, signal 22, 14.8 V eMatch",
          decode(REAL_18M).startswith("id 2, 18M, channel 2, not armed, key TEST, signal 22 ")
          and "batteries 8/8, eMatch 14.8 V, parent 2," in decode(REAL_18M))
    cont = bytearray(REAL_18M)
    cont[6] |= 0x01
    cont[8] |= 0x30
    cont[-1] = checksum(cont[:-1])
    check("continuity string: cue 1 and cues 17, 18 -> 1.....|......|....11",
          "cues 1.....|......|....11" in decode(cont))
    check("decode 0x45 17-byte demo frame: parent ?", "parent ?" in decode(MODULE))
    check("decode 0x44 fragment 1 alone: script 0, groups 1, 5 pyro events, fragment note",
          decode(SIM_44[0]).startswith("script 0, trigger button 1?, button2/deadman none")
          and "pyro events 5" in decode(SIM_44[0]) and decode(SIM_44[0]).endswith("[fragment 1/2 only]")
          and decode(SIM_44[1]) == "")
    check("decode 0x65: time 35, channel 1, cue 1, description",
          decode(sim_event(2)) == "script 0, event 2, time 35 (hundredths = 0.35 s), channel 1, cues 1, "
                                  "group 1?, count/row 2?, description 'test B1'?")
    samples = [CAPTURED, REAL_INFO, REAL_STATUS, REAL_36A, REAL_18M, MODULE, SIM_44[0], SIM_44[1],
               REAL_44_1, REAL_44_2A,
               sim_event(4), mkframe(0x76, [0, 0, 1, 0, 0, 0, 9]), mkframe(0x79, [0, 1, 0, 3, 7]),
               mkframe(0x50, b"x"), mkframe(0x44, [0xFF])]
    odd = [s[:k] for s in samples for k in range(len(s) + 1)]
    odd += [bytes([t]) + bytes(range(200, 256)) for t in DECODERS] + [bytes([t, 5, 0, 0, 0]) for t in DECODERS]
    odd += [bytes([t, 255, 1, 1]) + b"\xff" * 30 for t in DECODERS]
    check("decoders never raise and return text on short/odd frames",
          all(isinstance(decode(o), str) and "decode failed" not in decode(o) for o in odd))
    odd_msgs = [Message(t, 2, REAL_44_1[4:-1][:k]) for t in DECODERS for k in range(41)]
    check("joined-message decode never raises on short data",
          all("decode failed" not in decode_msg(m) for m in odd_msgs))

    stop, sent, log = threading.Event(), [], io.StringIO()
    sim = threading.Thread(target=sim_remote, args=(master, stop, sent), daemon=True)
    sim.start()
    probe = Probe(slave, log, quiet=True)
    probe.session(first_listen=1.3, last_listen=0.5)
    tx_before_scripts = len(sent)
    t_walk = time.monotonic()
    probe.walk_scripts()
    walk_secs = time.monotonic() - t_walk
    probe.pump(0.3)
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

    walk = hexes[tx_before_scripts:]
    check("script walk sends exactly the expected read requests in order", walk == [
        "48ff47", "480048",                                          # index: script 0, then 0xFF end
        "4900ffff47", "4900000049", "490000014a", "490000024b", "490000034c",   # 5 events, header count
        "50000151",                                                  # group 1 of 1
        "5100ffff4f",                                                # DMX: empty-list reply
        "7900ffff77"])                                               # alternates: empty-list reply
    check("script walk keeps >= 300 ms between transmissions",
          walk_secs >= GAP * (len(walk) - 1))
    lines = [json.loads(line) for line in log.getvalue().splitlines()]
    texts = [x.get("text", "") for x in lines if x["kind"] == "note"]
    check("multi-fragment 0x44: each fragment logged raw and noted, then joined and decoded",
          any(t.startswith("fragment 1/2 of 0x44: frame 35 bytes, data 30 bytes, checksum standalone")
              for t in texts)
          and any(t.startswith("fragment 2/2 of 0x44: frame 17 bytes, data 12 bytes, checksum chained")
                  for t in texts)
          and any(x["kind"] == "rx" and x["hex"] == SIM_44[1].hex() and x.get("chained") for x in lines)
          and any(x["kind"] == "msg" and x["type"] == 0x44 and x["data_lens"] == [30, 12]
                  and x["data"] == SIM_HEADER.hex() and "pyro events 5" in x.get("decoded", "")
                  and x["decoded"].endswith("trailing bytes 00 14?") for x in lines)
          and not any("abandoned" in t for t in texts)
          and not any(x["kind"] == "note" and x.get("hex") == SIM_44[1].hex() for x in lines))
    check("rx log lines carry the raw hex and the decode",
          any(x["kind"] == "rx" and x["hex"] == sim_event(2).hex() and "channel 1" in x.get("decoded", "")
              for x in lines))
    check("script assumptions are written to the log", sum("scripts assumption" in t for t in texts)
          == len(SCRIPT_ASSUMPTIONS))
    check("walk stop reasons logged (index end, header count, DMX and alternate end markers)",
          any("end of list (id 0xFF)" in t for t in texts)
          and any("the count in the script header" in t for t in texts)
          and any("DMX: end of list" in t for t in texts)
          and any("alternates: end of list" in t for t in texts))

    tp, tlog = Probe(slave, io.StringIO(), quiet=True), None
    tp.handle("frame", REAL_44_1)
    tp.asm.last -= FRAG_TIMEOUT + 0.01
    tp.pump(0.01)
    late = tp.reader.feed(REAL_44_2A) + tp.reader.flush()
    tlog = tp.log.getvalue()
    check("probe: fragment 1 with no fragment 2 for 1 s is abandoned, logged, and a late fragment 2 is junk",
          "0x44 abandoned after 1/2 fragment(s) (40 data bytes): no fragment 2 within 1 s" in tlog
          and late == [("junk", REAL_44_2A)] and not tp.msgs)

    old = Probe(slave, io.StringIO(), quiet=True)
    old.fw = (6, 0, 5)
    old.walk_scripts()
    check("scripts walk refuses to send on non-6.1 firmware", old.last_tx < 0)

    # ---- full --set runs against the simulated remote (36M ids 16/17 with parent 16, 18M id 18)
    fast = {"first": 1.2, "last": 0.2, "refresh": 0.3, "listen": 0.8}

    def set_run(words, answer="yes"):
        m, sl = os.openpty()
        configure(sl)
        os.set_blocking(sl, False)
        st, sent_, lg = sim_state(multibank=True), [], io.StringIO()
        stop_ = threading.Event()
        th = threading.Thread(target=sim_remote, args=(m, stop_, sent_, st), daemon=True)
        th.start()
        setting = parse_setting(words)
        pr = Probe(sl, lg, quiet=True, settings=frozenset([setting.op]))
        asked = []

        def ask(prompt):
            asked.append(prompt)
            if answer is EOFError:
                raise EOFError
            return answer
        ok = pr.run_setting(setting, ask=ask, timing=fast)
        stop_.set()
        th.join()
        os.close(m)
        os.close(sl)
        notes = [json.loads(x).get("text", "") for x in lg.getvalue().splitlines()]
        return ok, [c.hex() for c in sent_], notes, st, asked

    for ans in ("no", "y", "YES", "", EOFError):
        ok, hx, notes, st, asked = set_run(["remote-channel", "7"], ans)
        check(f"confirmation answer {ans if ans is not EOFError else 'EOF'!r}: nothing sent, only reads",
              not ok and asked and "2300072a" in asked[0].replace(" ", "")
              and not any(int(h[:2], 16) in SETTINGS for h in hx) and all(int(h[:2], 16) in ALLOWED for h in hx)
              and st["channel"] == 5 and any("nothing sent" in t for t in notes))

    ok, hx, notes, st, asked = set_run(["remote-channel", "7"])
    sets = [h for h in hx if int(h[:2], 16) in SETTINGS]
    check("--set remote-channel 7: before session with refresh, frame printed, sent once after yes",
          ok and sets == ["2300072a"] and hx.index("6363") < hx.index("2300072a")
          and any(t.startswith("ABOUT TO SEND 23 00 07 2a") for t in notes))
    check("--set remote-channel 7: after-phase status, refresh and walk follow the send",
          "6666" in hx[hx.index("2300072a"):] and "6363" in hx[hx.index("2300072a"):]
          and "6cffff6a" in hx[hx.index("2300072a"):])
    check("--set remote-channel 7: device-flag heartbeat logged in the listen window",
          any("heard after the send" in t and "0x30" in t for t in notes)
          and any("01 00 00 20" in t for t in notes if "heartbeat" in t))
    check("--set remote-channel 7: diff reports remote channel 5 -> 7 and modules unchanged",
          "diff remote channel: 5 -> 7  CHANGED" in notes
          and any(t.startswith("diff remote status 0x41 raw: byte 5: 05 -> 07") for t in notes)
          and "diff module 16: no change" in notes and "diff module 18: no change" in notes)

    ok, hx, notes, st, asked = set_run(["module-channel", "17", "9", "B"])
    check("--set module-channel 17 (36M bank B): parent address 16 sent, printed, frame 80 00 10 00 09 01 9a",
          ok and [h for h in hx if h.startswith("80")] == ["800010000901" + "%02x" % checksum(bytes.fromhex("800010000901"))]
          and any("sending PARENT address 16" in t for t in notes))
    check("--set module-channel: diff shows module 17 channel 1 -> 9 (raw byte 11 too), others unchanged",
          any(t.startswith("diff module 17: CHANGED; raw byte 11: 01 -> 09") and "channel: 1 -> 9" in t
              for t in notes) and "diff module 16: no change" in notes and "diff module 18: no change" in notes
          and "diff remote channel: 5 (unchanged)" in notes)

    ok, hx, notes, st, asked = set_run(["module-mode", "18", "clip", "24"])
    check("--set module-mode 18 clip 24: 18M sends its own address, frame 27 00 12 04 3d",
          ok and [h for h in hx if h.startswith("27")] == ["270012043d"]
          and any("sending address 18 (0x0012)" in t for t in notes))
    check("--set module-mode: diff shows output eMatch 14.8 V -> Clip-on 24 V on module 18 only",
          any(t.startswith("diff module 18: CHANGED; raw byte 13: 0a -> 04")
              and "output: eMatch 14.8 V (0x0A) -> Clip-on 24 V (0x04)" in t for t in notes)
          and "diff module 16: no change" in notes)

    ok, hx, notes, st, asked = set_run(["flash", "16", "on"])
    check("--set flash 16 on: sent exactly once, reminder to switch it off printed",
          ok and [h for h in hx if h.startswith("81")] == ["8100100192"] and st["flash"] == {0x10: 1}
          and any(t.startswith("REMINDER") and "--set flash 16 off" in t and "3 times" in t for t in notes))
    ok, hx, notes, st, asked = set_run(["flash", "17", "off"])
    check("--set flash 17 off: parent 16 addressed, stop sent exactly 3 times, no reminder",
          ok and [h for h in hx if h.startswith("81")] == ["8100100091"] * 3 and st["flash"] == {0x10: 0}
          and not any(t.startswith("REMINDER") for t in notes) and "3 times, 500 ms apart" in asked[0])
    check("diff of two equal snapshots: no change lines",
          diff_snapshots({"status": REAL_STATUS, "modules": {0: REAL_36A}},
                         {"status": REAL_STATUS, "modules": {0: REAL_36A, 2: REAL_18M}})
          [:2] == ["remote channel: 0 (unchanged)", "module 0: no change"])

    lp = Probe(slave, io.StringIO(), quiet=True, listen_only=True)
    check("listen-only mode refuses to send", raises(NotAllowed, lp.send, 0x61))
    os.close(master)
    check("port disappearing raises PortGone", raises(PortGone, lp.pump, 1.0))
    os.close(slave)
    print(f"\n{'ALL PASSED' if not fails else f'{len(fails)} FAILED'}")
    return 1 if fails else 0


if __name__ == "__main__":
    main()
