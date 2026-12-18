#!/usr/bin/env python3
"""Send ONE control message to the COBRA 18R2 through the ESP32-S3 bridge. Standard library only.

The bridge's POST /api/control/send (firmware/README.md, "Control") accepts settings messages,
firing and script-control messages, two maintenance messages (reboot remote, clear all
scripts) and reads (module refresh, fired cues, scripts). It is UNAUTHENTICATED bench control
for a trusted network only. Messages go straight to the remote: neither the bridge nor this
tool checks that it is armed. The remote ignores the USB arm command, so a person at the
remote always arms it.

Usage:
    tools/bridge_ctl.py [--host H] [--confirm] [--wait S] flash MODULE on|off
    tools/bridge_ctl.py [--host H] [--confirm] [--wait S] remote-channel N
    tools/bridge_ctl.py [--host H] [--confirm] [--wait S] module-channel MODULE CHANNEL BANK
    tools/bridge_ctl.py [--host H] [--confirm] [--wait S] module-mode MODULE ematch|clip VOLTS
    tools/bridge_ctl.py [--host H] [--confirm] [--wait S] mode test|arm
    tools/bridge_ctl.py [--host H] [--confirm] [--wait S] fire CHANNEL CUE [CUE...]
    tools/bridge_ctl.py [--host H] [--confirm] [--wait S] stop
    tools/bridge_ctl.py [--host H] [--confirm] [--wait S] fire-disable on|off
    tools/bridge_ctl.py [--host H] [--confirm] [--wait S] refresh
    tools/bridge_ctl.py [--host H] [--confirm] [--wait S] fired CH
    tools/bridge_ctl.py [--host H] [--confirm] [--wait S] fired-walk
    tools/bridge_ctl.py [--host H] watch [SECONDS]
    tools/bridge_ctl.py [--host H] [--confirm] [--wait S] play SCRIPT [--row N] [--paused]
    tools/bridge_ctl.py [--host H] [--confirm] [--wait S] pause | resume | step
    tools/bridge_ctl.py [--host H] [--confirm] [--wait S] jump-time T
    tools/bridge_ctl.py [--host H] [--confirm] [--wait S] jump-event SCRIPT ROW
    tools/bridge_ctl.py [--host H] [--confirm] [--wait S] alt 1|2
    tools/bridge_ctl.py [--host H] [--confirm] [--wait S] group SCRIPT GROUP on|off
    tools/bridge_ctl.py [--host H] [--confirm] [--wait S] deadman SCRIPT VALUE
    tools/bridge_ctl.py [--host H] [--confirm] [--wait S] timecode SCRIPT VALUE
    tools/bridge_ctl.py [--host H] [--confirm] [--wait S] module-disable MODULE on|off
    tools/bridge_ctl.py [--host H] [--confirm] [--wait S] reboot-remote
    tools/bridge_ctl.py [--host H] [--confirm] [--wait S] clear-scripts --erase
    tools/bridge_ctl.py [--host H] [--confirm] [--wait S] scripts
    tools/bridge_ctl.py --selftest      (fake bridge on 127.0.0.1; never touches the board)

    flash MODULE on|off                    0x81 blink a module's cue LEDs; off is sent 3x, 500 ms apart
    remote-channel N                       0x23 the remote's radio channel, N 0-199
    module-channel MODULE CHANNEL BANK     0x80 move a module, CHANNEL 0-199, BANK A-E or 0-4
    module-mode MODULE ematch|clip VOLTS   0x27 output type and voltage, VOLTS 9/12/14.8/18/24
    mode test|arm                          0x21 / 0x22 put the remote in TEST or ARM/FIRE mode
    fire CHANNEL CUE [CUE...]              0x67 fire cues 1-18 on CHANNEL 0-199 (sent once, no armed check)
    stop                                   0x71 stop the running script
    fire-disable on|off                    0x25 disable (on) or allow (off) all firing
    refresh                                0x63 module refresh; the bridge walks the modules after its wait
    fired CH                               0x6B read the fired cues of channel CH 0-199 (0x42 reply); the
                                           channel is 1 byte below remote firmware 7.0, BE16 from 7.0
    fired-walk                             0x6D walk the fired cues of every channel (from 0xFF); on remote
                                           firmware 6.1.9 it only ever returns its end marker: use fired CH
    watch [SECONDS]                        read-only capture (sends nothing): every new frame of the bridge's
                                           frame log (repeated 0x30/0x41/0x45 skipped) and every change of the
                                           remote mode, fired and fired_cues lines, polled every 0.5 s (default 60 s)
    play SCRIPT [--row N] [--paused]       0x78 play script 0-254 from row N (default 0). Only for a start
                                           from a chosen row: on 6.1.9 row 0 skipped the first event. A
                                           start from the beginning is 0x68, the control command
                                           {"cmd":"play_legacy","script":S,"paused":false} (what the app sends)
    pause / resume / step                  0x69 / 0x70 / 0x64
    jump-time T                            0x72 jump to time T 0-1000000 (raw BE32; unit unverified)
    jump-event SCRIPT ROW                  0x73 jump script to CSV row ROW (fw 6.1 form)
    alt 1|2                                0x74 / 0x75 alternate event 1 or 2
    group SCRIPT GROUP on|off              0x28 disable (on) or enable (off) a group of a script
    deadman SCRIPT VALUE                   0x29 deadman source: 0, 1-18, 23 or 29
    timecode SCRIPT VALUE                  0x2A timecode source 0-2
    module-disable MODULE on|off           0x32 disable (on) or enable (off) a module
    reboot-remote                          0x24 restart the remote (it drops off USB; the bridge reconnects)
    clear-scripts --erase                  0x77 ERASE EVERY SCRIPT on the remote (needs --erase)
    scripts                                0x48 read the scripts again; prints GET /api/scripts after the wait

MODULE is the module id as the status shows it. For a bank of a multi-bank module (36M etc.)
the bridge sends the parent's address (record bytes 15-16), as COBRA's app does; a module id
the bridge has not heard is sent as given. The reply says which address was used.

Flow: GET /api/status (before) -> print the frame and its expected effect -> (with --confirm,
ask for a typed `yes`) -> POST /api/control/send once -> print the bridge's reply -> wait
--wait seconds (default 8 for settings, 4 for everything else) -> GET /api/status (after) -> print
the changed fields of the remote line (mode, status_hex, heartbeat bytes and script state
included), of each module line and of each fired-cue line. For everything but settings it also
reads /api/frames and prints every frame received since the send that is not 0x30/0x41/0x45,
and the 0x30 heartbeat bytes seen.

Exit status: 0 sent, 1 bad arguments or not confirmed, 2 bridge unreachable or not built
with that control class, 3 the bridge refused or could not send.
"""
import argparse
import http.client
import http.server
import json
import socket
import sys
import threading
import time

DEFAULT_HOST = "cobra-bridge.local"
TIMEOUT = 20.0          # the bridge answers after the USB task has sent (up to ~15 s worst case)
VOLTS = {"9": 0, "12": 1, "14.8": 2, "18": 3, "24": 4}
OPCODES = {"flash": 0x81, "remote_channel": 0x23, "module_channel": 0x80, "module_mode": 0x27,
           "fire": 0x67, "stop": 0x71, "fire_disable": 0x25, "refresh": 0x63,
           "fired": 0x6B, "fired_walk": 0x6D, "scripts": 0x48, "play": 0x78, "play_legacy": 0x68,
           "pause": 0x69, "resume": 0x70, "step": 0x64, "jump_time": 0x72, "jump_event": 0x73,
           "group_disable": 0x28, "deadman": 0x29, "timecode": 0x2A, "module_disable": 0x32,
           "reboot_remote": 0x24, "clear_scripts": 0x77}
FIRING = {"mode", "fire", "stop", "fire_disable", "play", "play_legacy", "pause", "resume", "step", "jump_time",
          "jump_event", "alternate"}
SETTINGS = {"flash", "remote_channel", "module_channel", "module_mode", "group_disable", "deadman", "timecode",
            "module_disable"}
MAINT = {"reboot_remote", "clear_scripts"}
READS = {"refresh", "fired", "fired_walk", "scripts"}
BENCH = FIRING | MAINT | READS          # default --wait 4 s, frame log printed
VOLATILE = {"status_age_ms", "heard_ms", "up_ms", "t"}   # change all the time: not diffed
KNOWN_RX = {0x30, 0x41, 0x45}           # what the session asks for (or gets every second)


class UsageError(Exception): pass    # noqa: E701
class BridgeError(Exception): pass   # noqa: E701


# ---------------------------------------------------------------- arguments

def parse_command(words):
    """Command words -> the JSON request body (dict). Raises UsageError before any network use."""
    usage = {"flash": "MODULE on|off", "remote-channel": "N", "module-channel": "MODULE CHANNEL BANK",
             "module-mode": "MODULE ematch|clip VOLTS", "mode": "test|arm", "fire": "CHANNEL CUE [CUE...]",
             "stop": "", "fire-disable": "on|off", "refresh": "", "fired": "CH", "fired-walk": "",
             "play": "SCRIPT [--row N] [--paused]", "pause": "", "resume": "", "step": "", "jump-time": "T",
             "jump-event": "SCRIPT ROW", "alt": "1|2", "group": "SCRIPT GROUP on|off", "deadman": "SCRIPT VALUE",
             "timecode": "SCRIPT VALUE", "module-disable": "MODULE on|off", "reboot-remote": "",
             "clear-scripts": "--erase", "scripts": ""}
    if not words or words[0] not in usage:
        raise UsageError("command must be one of: " + ", ".join(f"{k} {v}".strip() for k, v in usage.items()))
    name, args = words[0], words[1:]
    if name == "fire":
        if len(args) < 2:
            raise UsageError(f"usage: {name} {usage[name]}")
    elif name == "play":
        if not args:
            raise UsageError(f"usage: {name} {usage[name]}")
    elif len(args) != len(usage[name].split()):
        raise UsageError(f"usage: {name} {usage[name]}".strip())

    def number(text, what, lo, hi):
        if not text.isdigit():
            raise UsageError(f"{what} {text!r} is not a non-negative whole number")
        v = int(text)
        if not lo <= v <= hi:
            raise UsageError(f"{what} {v} is out of range ({lo}-{hi})")
        return v

    if name == "remote-channel":
        return {"cmd": "remote_channel", "channel": number(args[0], "N", 0, 199)}
    if name == "mode":
        if args[0] not in ("test", "arm"):
            raise UsageError("mode takes test or arm")
        return {"cmd": "mode", "mode": args[0]}
    if name == "fire":
        channel = number(args[0], "CHANNEL", 0, 199)
        cues = sorted({number(c, "CUE", 1, 18) for c in args[1:]})
        return {"cmd": "fire", "channel": channel, "cues": cues}
    if name == "stop":
        return {"cmd": "stop"}
    if name == "refresh":
        return {"cmd": "refresh"}
    if name == "fire-disable":
        if args[0] not in ("on", "off"):
            raise UsageError("fire-disable takes on or off")
        return {"cmd": "fire_disable", "on": args[0] == "on"}

    def on_off(text):
        if text not in ("on", "off"):
            raise UsageError(f"{name} takes on or off, not {text!r}")
        return text == "on"

    simple = {"fired-walk": "fired_walk", "pause": "pause", "resume": "resume", "step": "step",
              "reboot-remote": "reboot_remote", "scripts": "scripts"}
    if name in simple:
        return {"cmd": simple[name]}
    if name == "fired":
        return {"cmd": "fired", "channel": number(args[0], "CH", 0, 199)}
    if name == "play":
        script, row, paused, rest = number(args[0], "SCRIPT", 0, 254), 0, False, args[1:]
        while rest:
            if rest[0] == "--paused":
                paused, rest = True, rest[1:]
            elif rest[0] == "--row" and len(rest) >= 2:
                row, rest = number(rest[1], "ROW", 0, 65535), rest[2:]
            else:
                raise UsageError(f"usage: play {usage['play']}")
        return {"cmd": "play", "script": script, "row": row, "paused": paused}
    if name == "jump-time":
        return {"cmd": "jump_time", "t": number(args[0], "T", 0, 1000000)}
    if name == "jump-event":
        return {"cmd": "jump_event", "script": number(args[0], "SCRIPT", 0, 254),
                "row": number(args[1], "ROW", 0, 65535)}
    if name == "alt":
        return {"cmd": "alternate", "n": number(args[0], "alternate", 1, 2)}
    if name == "group":
        return {"cmd": "group_disable", "script": number(args[0], "SCRIPT", 0, 254),
                "group": number(args[1], "GROUP", 0, 255), "on": on_off(args[2])}
    if name == "deadman":
        v = number(args[1], "VALUE", 0, 29)
        if not (v <= 18 or v in (23, 29)):
            raise UsageError(f"VALUE {v} must be 0, 1-18, 23 or 29")
        return {"cmd": "deadman", "script": number(args[0], "SCRIPT", 0, 254), "value": v}
    if name == "timecode":
        return {"cmd": "timecode", "script": number(args[0], "SCRIPT", 0, 254), "value": number(args[1], "VALUE", 0, 2)}
    if name == "clear-scripts":
        if args[0] != "--erase":
            raise UsageError("clear-scripts erases every script on the remote: run it as clear-scripts --erase")
        return {"cmd": "clear_scripts", "confirm": "erase"}
    module = number(args[0], "MODULE", 0, 0xFFFD)
    if name == "module-disable":
        return {"cmd": "module_disable", "module": module, "on": on_off(args[1])}
    if name == "flash":
        if args[1] not in ("on", "off"):
            raise UsageError("flash takes on or off")
        return {"cmd": "flash", "module": module, "on": args[1] == "on"}
    if name == "module-channel":
        b = args[2].upper()
        bank = "ABCDE".index(b) if len(b) == 1 and b in "ABCDE" else number(args[2], "BANK", 0, 4)
        return {"cmd": "module_channel", "module": module, "channel": number(args[1], "CHANNEL", 0, 199),
                "bank": bank}
    kind = args[1].lower()
    if kind not in ("ematch", "clip"):
        raise UsageError("module-mode takes ematch or clip")
    if args[2] not in VOLTS:
        raise UsageError(f"VOLTS {args[2]!r} must be one of {', '.join(VOLTS)}")
    return {"cmd": "module_mode", "module": module, "ematch": kind == "ematch", "volts": args[2]}


# ---------------------------------------------------------------- the bridge

def request(host, method, path, body=None, timeout=TIMEOUT):
    """(status, body bytes). Raises BridgeError if the bridge cannot be reached."""
    hostname, _, port = host.partition(":")
    try:
        conn = http.client.HTTPConnection(hostname, int(port) if port else 80, timeout=timeout)
        headers = {"Content-Type": "application/json"} if body is not None else {}
        conn.request(method, path, body=body, headers=headers)
        resp = conn.getresponse()
        data = resp.read()
        conn.close()
        return resp.status, data
    except (OSError, http.client.HTTPException) as e:
        raise BridgeError(f"cannot reach {host}: {e}")


def parse_lines(raw):
    out = []
    for line in raw.decode("utf-8", "replace").splitlines():
        try:
            msg = json.loads(line)
        except ValueError:
            continue
        if isinstance(msg, dict) and isinstance(msg.get("t"), str):
            out.append(msg)
    return out


def get_frames(host):
    """The bridge's frame log, oldest first: [{"t_ms", "dir", "len", "hex", "cut"}, ...]."""
    status, data = request(host, "GET", "/api/frames")
    if status != 200:
        raise BridgeError(f"GET /api/frames: HTTP {status}")
    return [m for m in parse_lines(data) if m["t"] == "frame" and isinstance(m.get("hex"), str)]


def get_status(host):
    status, data = request(host, "GET", "/api/status")
    if status != 200:
        raise BridgeError(f"GET /api/status: HTTP {status}")
    msgs = parse_lines(data)
    return {
        "control": next((m for m in msgs if m["t"] == "control"), None),
        "remote": next((m for m in msgs if m["t"] == "remote"), None),
        "bridge": next((m for m in msgs if m["t"] == "bridge"), None),
        "modules": {m["id"]: m for m in msgs if m["t"] == "module" and isinstance(m.get("id"), int)},
        "fired": {m["channel"]: m for m in msgs if m["t"] == "fired" and isinstance(m.get("channel"), int)},
    }


def get_scripts(host):
    """GET /api/scripts: (script lines, event lines, scripts_end line or None)."""
    status, data = request(host, "GET", "/api/scripts")
    if status != 200:
        raise BridgeError(f"GET /api/scripts: HTTP {status}")
    msgs = parse_lines(data)
    return ([m for m in msgs if m["t"] == "script"], [m for m in msgs if m["t"] == "event"],
            next((m for m in msgs if m["t"] == "scripts_end"), None))


def send(host, req):
    body = json.dumps(req, separators=(",", ":")).encode()
    status, data = request(host, "POST", "/api/control/send", body)
    try:
        reply = json.loads(data.decode("utf-8", "replace"))
    except ValueError:
        reply = None
    if not isinstance(reply, dict):
        if status == 404:
            raise BridgeError("POST /api/control/send: 404, this firmware has no settings control")
        raise BridgeError(f"POST /api/control/send: HTTP {status}, not a JSON reply: {data[:120]!r}")
    return status, reply


# ---------------------------------------------------------------- what to expect

def predict_address(req, before):
    """(address, note) the bridge should use, from the status module lines (bank letter -> parent)."""
    mid = req["module"]
    m = before["modules"].get(mid)
    if m is None:
        return mid, f"module {mid} is not in the bridge's module table: the id is sent as given"
    bank = m.get("bank")
    if isinstance(bank, str) and len(bank) == 1 and bank in "ABCDE" and bank != "A":
        parent = mid - "ABCDE".index(bank)
        return parent, f"module {mid} is {m.get('type')} bank {bank}: the parent address {parent} is sent"
    return mid, f"module {mid} ({m.get('type')}{' bank A' if bank == 'A' else ''}) is sent as its own address"


def cue_mask(cues):
    mask = 0
    for c in cues:
        mask |= 1 << (c - 1)
    return mask


def wide_fired(remote_fw):
    """True if 0x6B takes a BE16 channel: remote firmware 7.0 or later (an assumption; 6.1.9 reads one byte).
    Unknown firmware: the 1-byte form, as the bridge sends then."""
    try:
        return int(str(remote_fw).split(".")[0]) >= 7
    except ValueError:
        return False


def frame_hex(req, address, remote_fw=None):
    c = req["cmd"]
    if c == "mode":
        op = {"test": 0x21, "arm": 0x22}[req["mode"]]
    elif c == "alternate":
        op = 0x74 if req["n"] == 1 else 0x75
    else:
        op = OPCODES[c]
    if c in ("mode", "stop", "refresh", "pause", "resume", "step", "alternate", "reboot_remote", "clear_scripts"):
        p = b""
    elif c in ("fired_walk", "scripts"):
        p = b"\xff"
    elif c == "fired":
        p = req["channel"].to_bytes(2 if wide_fired(remote_fw) else 1, "big")
    elif c == "play":
        p = bytes([req["script"], 1 if req["paused"] else 0]) + req["row"].to_bytes(2, "big") + b"\x00"
    elif c == "play_legacy":
        p = bytes([req["script"], 1 if req["paused"] else 0])
    elif c == "jump_time":
        p = req["t"].to_bytes(4, "big")
    elif c == "jump_event":
        p = req["row"].to_bytes(2, "big") + bytes([0, req["script"]])
    elif c == "group_disable":
        p = bytes([req["group"], req["script"], 1 if req["on"] else 0])
    elif c in ("deadman", "timecode"):
        p = bytes([req["script"], req["value"]])
    elif c == "module_disable":
        p = address.to_bytes(2, "big") + bytes([1 if req["on"] else 0])
    elif req["cmd"] == "fire":
        p = req["channel"].to_bytes(2, "big") + cue_mask(req["cues"]).to_bytes(3, "little")
    elif req["cmd"] == "fire_disable":
        p = bytes([1 if req["on"] else 0])
    elif req["cmd"] == "flash":
        p = address.to_bytes(2, "big") + bytes([1 if req["on"] else 0])
    elif req["cmd"] == "remote_channel":
        p = req["channel"].to_bytes(2, "big")
    elif req["cmd"] == "module_channel":
        p = address.to_bytes(2, "big") + req["channel"].to_bytes(2, "big") + bytes([req["bank"]])
    else:
        p = address.to_bytes(2, "big") + bytes([VOLTS[req["volts"]] + (8 if req["ematch"] else 0)])
    msg = bytes([op]) + p
    return (msg + bytes([sum(msg) & 0xFF])).hex(" ")


def describe(req, address):
    c = req["cmd"]
    if c == "mode":
        return (f"the remote is asked to switch to {'TEST' if req['mode'] == 'test' else 'ARM/FIRE'}; whether it "
                "accepts this over USB is unknown. The remote line's mode / mode_raw should show it")
    if c == "fire":
        return (f"fire cue(s) {','.join(map(str, req['cues']))} on channel {req['channel']}, sent once with no armed "
                "check; watch for a 0x30 with the fired byte set and any unrequested reply frames")
    if c == "stop":
        return "stop the running script (safe direction); no reply is documented"
    if c == "fire_disable":
        return f"{'disable' if req['on'] else 'allow'} all firing on the remote; no reply is documented"
    if c == "refresh":
        return ("the remote re-polls its modules; the bridge walks the module list after its refresh wait "
                "(5 s by default), so use --wait 7 or more to see the walk's result")
    if c == "fired":
        return f"read the fired cues of channel {req['channel']}: a 0x42 reply, shown as a fired line"
    if c == "fired_walk":
        return "walk the fired cues of every channel (0x6D, feeding back each channel): fired lines"
    if c == "scripts":
        return "the bridge reads the script index, events and group names again; printed from /api/scripts"
    if c == "play":
        return (f"play script {req['script']} from row {req['row']}{' paused' if req['paused'] else ''}; only runs "
                "if a person armed the remote. Watch the remote line's script object and the fired lines")
    if c == "pause":
        return "pause the running script"
    if c == "resume":
        return "resume a paused script"
    if c == "step":
        return "fire the next step of a step script (only if armed at the remote)"
    if c == "jump_time":
        return f"jump the running script to time {req['t']} (raw value; the unit is not verified)"
    if c == "jump_event":
        return f"jump script {req['script']} to CSV row {req['row']}"
    if c == "alternate":
        return f"fire alternate event {req['n']} (only if armed at the remote)"
    if c == "group_disable":
        return f"{'disable' if req['on'] else 'enable'} group {req['group']} of script {req['script']}"
    if c == "deadman":
        return f"script {req['script']} deadman source {req['value']}"
    if c == "timecode":
        return f"script {req['script']} timecode source {req['value']}"
    if c == "module_disable":
        return f"{'disable' if req['on'] else 'enable'} module address {address}"
    if c == "reboot_remote":
        return ("the remote restarts and drops off USB; the bridge treats it as a disconnect and reconnects. "
                "Use --wait 15 or more to see it back")
    if c == "clear_scripts":
        return "ERASE EVERY SCRIPT on the remote; the bridge reads the (empty) script list again after 10 s"
    if c == "flash":
        if req["on"]:
            return (f"flash ON for module address {address}: its cue LEDs start blinking (identify). "
                    "No record change is documented. Stop it with: flash MODULE off")
        return f"flash OFF for module address {address}: its cue LEDs stop blinking (sent 3 times, 500 ms apart)"
    if c == "remote_channel":
        return (f"the remote changes its radio channel to {req['channel']} and raises 0x30 with the device "
                f"flag; the remote line's channel should then read {req['channel']}")
    if c == "module_channel":
        return (f"module address {address} bank {'ABCDE'[req['bank']]} moves to channel {req['channel']}: that "
                "bank's module line channel should read it. This changes what later firing commands reach")
    mode = VOLTS[req["volts"]] + (8 if req["ematch"] else 0)
    return (f"module address {address} (all its banks) switches to {'eMatch' if req['ematch'] else 'clip-on'} "
            f"{req['volts']} V (mode byte {mode}): the module lines' igniter/volts should change")


# ---------------------------------------------------------------- diff

def diff_status(before, after):
    """Lines describing what changed in the remote line and each module line (changed fields only)."""
    out = []

    def fields(a, b, label):
        a, b = a or {}, b or {}
        for k in sorted(set(a) | set(b)):
            if k in VOLATILE or a.get(k) == b.get(k):
                continue
            out.append(f"{label} {k}: {json.dumps(a.get(k))} -> {json.dumps(b.get(k))}")

    def remote(r):
        r = dict(r or {})
        for sub in ("hb", "script"):   # heartbeat bytes and script state, one field each
            v = r.pop(sub, None)
            if isinstance(v, dict):
                for k, x in v.items():
                    r[f"{sub}.{k}"] = x
            else:
                r[sub] = v
        return r

    fields(remote(before["remote"]), remote(after["remote"]), "remote")
    for mid in sorted(set(before["modules"]) | set(after["modules"])):
        a, b = before["modules"].get(mid), after["modules"].get(mid)
        if a is None:
            out.append(f"module {mid}: new in the table")
        elif b is None:
            out.append(f"module {mid}: no longer in the table")
        else:
            fields(a, b, f"module {mid}")
    bf, af = before.get("fired", {}), after.get("fired", {})
    for ch in sorted(set(bf) | set(af)):
        a, b = bf.get(ch), af.get(ch)
        if a is None:
            out.append(f"fired channel {ch}: fired {b.get('fired')}, last {b.get('last')} (new)")
        elif b is None:
            out.append(f"fired channel {ch}: no longer in the table")
        else:
            fields(a, b, f"fired channel {ch}")
    return out


def frames_since(frames, before_t_ms, sent_hex):
    """Frames after our own transmission (the last tx frame with the sent bytes), or, if it is not in
    the log any more, after before_t_ms."""
    start = None
    want = (sent_hex or "").replace(" ", "")
    for i, f in enumerate(frames):
        if want and f.get("dir") == "tx" and f["hex"] == want:
            start = i + 1
    if start is None:
        return [f for f in frames if isinstance(f.get("t_ms"), int) and f["t_ms"] > before_t_ms]
    return frames[start:]


def frame_report(frames):
    """Lines: unrequested reply frames (not 0x30/0x41/0x45) and the 0x30 heartbeat bytes seen."""
    out = []
    rx = [f for f in frames if f.get("dir") == "rx" and len(f["hex"]) >= 2]
    other = [f for f in rx if int(f["hex"][:2], 16) not in KNOWN_RX]
    out.append(f"frames received since the send: {len(rx)}; not 0x30/0x41/0x45: {len(other)}")
    for f in other:
        out.append(f"  rx {f.get('t_ms')} ms: {bytes.fromhex(f['hex']).hex(' ')}{' (cut)' if f.get('cut') else ''}")
    seen = {}
    for f in rx:
        b = bytes.fromhex(f["hex"])
        if b[0] == 0x30 and len(b) >= 8:
            key = (b[4], b[5], b[6], b[7])
            seen[key] = seen.get(key, 0) + 1
    if seen:
        out.append("0x30 heartbeat bytes seen (device, module, fired, extra):")
        for (d, m, fi, x), n in sorted(seen.items()):
            out.append(f"  device {d} module {m} fired {fi} extra 0x{x:02x}: {n}x" + ("   <- FIRED BYTE SET" if fi else ""))
    else:
        out.append("no 0x30 heartbeat in the frame log since the send")
    return out


# ---------------------------------------------------------------- the flow

def run(host, req, confirm=False, wait=None, ask=input, say=print):
    """Returns the exit status. wait None = the command's default (4 s bench commands, 8 s settings)."""
    bench = req["cmd"] in BENCH
    if wait is None:
        wait = 4.0 if bench else 8.0
    try:
        before = get_status(host)
    except BridgeError as e:
        say(f"error: {e}")
        return 2
    ctl = before["control"]
    if not ctl or not ctl.get("enabled"):
        say("error: the bridge firmware has no control path (no enabled 'control' line in /api/status)")
        return 2
    cls = ("firing" if req["cmd"] in FIRING else "settings" if req["cmd"] in SETTINGS
           else "maint" if req["cmd"] in MAINT else None)
    if cls and ctl.get(cls) is False:   # older firmware has no per-class fields: let the bridge decide
        say(f"error: the bridge firmware has no {cls} control (control line: \"{cls}\": false)")
        return 2
    remote = before["remote"] or {}
    say(f"before: remote channel {remote.get('channel')}, mode {remote.get('mode')} "
        f"(raw {remote.get('mode_raw')}), {len(before['modules'])} module(s); "
        f"bridge USB {(before['bridge'] or {}).get('usb')}")

    address, note = (predict_address(req, before) if "module" in req else (None, None))
    if note:
        say(note)
    times = "3 times, 500 ms apart" if req["cmd"] == "flash" and not req["on"] else "once"
    say(f"about to send {frame_hex(req, address or 0, remote.get('fw'))} ({req['cmd']}) {times}")
    say(f"expected: {describe(req, address)}")
    if confirm:
        try:
            answer = ask("Type yes to send, anything else cancels: ")
        except EOFError:
            answer = ""
        if answer.strip() != "yes":
            say("not confirmed; nothing sent")
            return 1

    before_t_ms = -1
    if bench:
        try:
            before_t_ms = max((f["t_ms"] for f in get_frames(host) if isinstance(f.get("t_ms"), int)), default=-1)
        except BridgeError as e:
            say(f"note: could not read the frame log before sending ({e})")

    try:
        status, reply = send(host, req)
    except BridgeError as e:
        say(f"error: {e}")
        return 2
    if not reply.get("ok"):
        say(f"REFUSED (HTTP {status}): {reply.get('error')}: {reply.get('detail')}")
        return 3
    used = reply.get("address")
    say(f"sent: frame {reply.get('frame')} x{reply.get('sends')}" +
        (f", address {used} ({reply.get('address_rule')})" if used is not None else ""))
    if reply.get("detail"):
        say(f"note: {reply['detail']}")
    if used is not None and address is not None and used != address:
        say(f"note: the bridge used address {used}, this tool expected {address}")
    if req["cmd"] == "flash" and req["on"]:
        say(f"REMINDER: the module keeps blinking. Stop it with: tools/bridge_ctl.py flash {req['module']} off")

    say(f"waiting {wait:g} s, then reading the status again")
    time.sleep(wait)
    try:
        after = get_status(host)
    except BridgeError as e:
        say(f"error reading the 'after' status: {e}")
        return 0
    changes = diff_status(before, after)
    say("before/after diff:" if changes else "before/after diff: no change in the remote or module lines")
    for line in changes:
        say("  " + line)
    if bench:
        try:
            frames = get_frames(host)
        except BridgeError as e:
            say(f"error reading the frame log: {e}")
            return 0
        for line in frame_report(frames_since(frames, before_t_ms, reply.get("frame"))):
            say(line)
    if req["cmd"] == "scripts":
        try:
            scripts, events, end = get_scripts(host)
        except BridgeError as e:
            say(f"error reading /api/scripts: {e}")
            return 0
        say(f"scripts: {len(scripts)}" + (f" ({'still reading' if end.get('reading') else end.get('end')}"
                                          f"{', more on the remote not kept' if end.get('truncated') else ''})"
                                          if end else ""))
        for sc in scripts:
            say(f"  script {sc.get('id')} {json.dumps(sc.get('name'))}: {sc.get('events')} event(s), "
                f"{(sc.get('length_cs') or 0) / 100:.2f} s, trigger channel {sc.get('trigger_channel')}, "
                f"{sc.get('stored')} event(s) read")
            for ev in (e for e in events if e.get("script") == sc.get("id")):
                say(f"    {(ev.get('time_cs') or 0) / 100:7.2f} s  channel {ev.get('channel')} cues {ev.get('cues')}"
                    f"  row {ev.get('row')}  {json.dumps(ev.get('desc'))}")
    return 0


# ---------------------------------------------------------------- self test

class FakeBridge:
    """A fake bridge on 127.0.0.1 with the same endpoints and reply shapes as the firmware."""

    def __init__(self):
        self.enabled = True
        self.firing = True
        self.maint = True
        self.fired = {}             # channel -> fired line
        self.scripts = []           # /api/scripts lines
        self.refuse = None          # e.g. ("usb_down", 503)
        self.frames = []            # frame log lines
        self.clock = 1000
        self.after = None           # function(state, req) applied after a send
        self.requests = []
        self.remote = {"t": "remote", "type": 1, "type_name": "18R2", "fw": "6.1.9",
                       "channel": 5, "mode": "TEST", "mode_raw": 1, "battery": 9,
                       "status_hex": "00 00 00 00 01 00 65 c3", "status_age_ms": 400,
                       "hb": {"device": 0, "module": 0, "fired": 0, "extra": 32}}
        self.modules = {
            0: {"t": "module", "id": 0, "type": "36M", "bank": "A", "channel": 5, "igniter": "clip-on",
                "volts": 9.0, "heard_ms": 1000, "stale": False},
            1: {"t": "module", "id": 1, "type": "36M", "bank": "B", "channel": 5, "igniter": "clip-on",
                "volts": 9.0, "heard_ms": 1000, "stale": False},
            2: {"t": "module", "id": 2, "type": "18M", "bank": None, "channel": 5, "igniter": "clip-on",
                "volts": 9.0, "heard_ms": 1000, "stale": False},
        }
        fake = self

        class H(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def reply(self, code, body, ctype="application/json"):
                self.send_response(code)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self):
                if self.path == "/api/frames":
                    lines = [dict(f, t="frame") for f in fake.frames]
                    lines.append({"t": "frames_end", "n": len(fake.frames)})
                    return self.reply(200, "".join(json.dumps(x) + "\n" for x in lines).encode(),
                                      "application/x-ndjson")
                if self.path == "/api/scripts":
                    lines = list(fake.scripts) + [{"t": "scripts_end", "n": len([x for x in fake.scripts
                                                                                if x["t"] == "script"]),
                                                   "truncated": False, "reading": False, "end": "done"}]
                    return self.reply(200, "".join(json.dumps(x) + "\n" for x in lines).encode(),
                                      "application/x-ndjson")
                if self.path != "/api/status":
                    return self.reply(404, b"not found", "text/plain")
                lines = [{"t": "hello", "v": 1, "read_only": not fake.enabled,
                          "control": ("settings,firing" if fake.firing else "settings") if fake.enabled else "none"}]
                if fake.enabled:
                    lines.append({"t": "control", "enabled": True, "settings": True, "firing": fake.firing,
                                  "maint": fake.maint, "auth": "none", "accepted": 0, "refused": 0, "last": None})
                lines.append({"t": "bridge", "usb": "open"})
                lines.append(dict(fake.remote, status_age_ms=int(time.time() * 1000) % 997))
                lines += [dict(m, heard_ms=int(time.time() * 1000) % 991) for _, m in sorted(fake.modules.items())]
                lines.append({"t": "modules_end", "n": len(fake.modules), "ids": sorted(fake.modules)})
                lines += [dict(f, heard_ms=int(time.time() * 1000) % 983) for _, f in sorted(fake.fired.items())]
                self.reply(200, "".join(json.dumps(x) + "\n" for x in lines).encode(), "application/x-ndjson")

            def do_POST(self):
                if self.path != "/api/control/send" or not fake.enabled:
                    return self.reply(404, b"not found", "text/plain")
                n = int(self.headers.get("Content-Length", "0"))
                req = json.loads(self.rfile.read(n))
                fake.requests.append(req)
                base = {"cmd": req.get("cmd"), "module": req.get("module"), "address": None,
                        "address_rule": None, "frame": None, "sends": 0}
                if fake.refuse:
                    code, status = fake.refuse
                    return self.reply(status, json.dumps(dict(base, ok=False, error=code,
                                                              detail="fake refusal")).encode())
                addr = None
                if "module" in req:
                    m = fake.modules.get(req["module"])
                    if m is None:
                        addr, rule = req["module"], "not_in_table"
                    elif m["bank"] in ("B", "C", "D", "E"):
                        addr, rule = req["module"] - "ABCDE".index(m["bank"]), "parent"
                    else:
                        addr, rule = req["module"], "own"
                    base.update(address=addr, address_rule=rule)
                sends = 3 if req["cmd"] == "flash" and not req["on"] else 1
                frame = frame_hex(req, addr or 0, fake.remote.get("fw"))
                fake.log("tx", frame)
                if fake.after:
                    fake.after(fake, req)
                self.reply(200, json.dumps(dict(base, ok=True, result="sent", detail=None,
                                                frame=frame, sends=sends)).encode())

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.host = f"127.0.0.1:{self.server.server_address[1]}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def log(self, direction, spaced_hex):
        self.clock += 100
        b = bytes.fromhex(spaced_hex)
        self.frames.append({"t_ms": self.clock, "dir": direction, "len": len(b), "hex": b.hex(), "cut": False})

    def close(self):
        self.server.shutdown()
        self.server.server_close()


def selftest():
    fails = []

    def check(cond, what):
        print(("  ok   " if cond else "  FAIL ") + what)
        if not cond:
            fails.append(what)

    def go(fake, words, **kw):
        out = []
        kw.setdefault("wait", 0.0)
        rc = run(fake.host, parse_command(words), say=out.append, **kw)
        return rc, "\n".join(out)

    # Arguments, checked before any network use.
    check(parse_command(["flash", "2", "off"]) == {"cmd": "flash", "module": 2, "on": False}, "parse flash")
    check(parse_command(["module-channel", "1", "7", "b"])["bank"] == 1, "parse bank letter")
    check(parse_command(["module-mode", "2", "ematch", "14.8"]) ==
          {"cmd": "module_mode", "module": 2, "ematch": True, "volts": "14.8"}, "parse module-mode")
    check(parse_command(["mode", "arm"]) == {"cmd": "mode", "mode": "arm"}, "parse mode arm")
    check(parse_command(["fire", "2", "18", "1", "1"]) == {"cmd": "fire", "channel": 2, "cues": [1, 18]},
          "parse fire (sorted, duplicates once)")
    check(parse_command(["stop"]) == {"cmd": "stop"} and parse_command(["refresh"]) == {"cmd": "refresh"},
          "parse stop, refresh")
    check(parse_command(["fire-disable", "off"]) == {"cmd": "fire_disable", "on": False}, "parse fire-disable")
    for bad in (["remote-channel", "200"], ["remote-channel", "-1"], ["flash", "2", "maybe"],
                ["module-channel", "1", "5", "F"], ["module-mode", "2", "ematch", "13"], ["fire", "1"],
                ["flash", "65534", "on"], ["remote-channel"], ["fire", "2", "0"], ["fire", "2", "19"],
                ["fire", "200", "1"], ["fire", "2"], ["fire", "2", "x"], ["mode", "ARM"], ["mode"],
                ["stop", "now"], ["refresh", "1"], ["fire-disable", "yes"], ["arm"]):
        try:
            parse_command(bad)
            check(False, f"refuse {' '.join(bad)}")
        except UsageError:
            check(True, f"refuse {' '.join(bad)}")

    # The doc example frames.
    check(frame_hex({"cmd": "flash", "module": 18, "on": True}, 18) == "81 00 12 01 94", "frame 0x81")
    check(frame_hex({"cmd": "remote_channel", "channel": 5}, 0) == "23 00 05 28", "frame 0x23")
    check(frame_hex({"cmd": "module_channel", "module": 18, "channel": 5, "bank": 0}, 18) ==
          "80 00 12 00 05 00 97", "frame 0x80")
    check(frame_hex({"cmd": "module_mode", "module": 18, "ematch": True, "volts": "12"}, 18) ==
          "27 00 12 09 42", "frame 0x27")
    check(frame_hex({"cmd": "mode", "mode": "test"}, 0) == "21 21", "frame 0x21")
    check(frame_hex({"cmd": "mode", "mode": "arm"}, 0) == "22 22", "frame 0x22")
    check(frame_hex(parse_command(["fire", "5", "1"]), 0) == "67 00 05 01 00 00 6d", "frame 0x67 cue 1")
    check(frame_hex(parse_command(["fire", "5", "1", "18"]), 0) == "67 00 05 01 00 02 6f", "frame 0x67 cues 1, 18")
    check(frame_hex(parse_command(["fire", "2", "9", "17"]), 0) == "67 00 02 00 01 01 6b", "frame 0x67 cues 9, 17")
    check(frame_hex({"cmd": "stop"}, 0) == "71 71", "frame 0x71")
    check(frame_hex({"cmd": "fire_disable", "on": True}, 0) == "25 01 26", "frame 0x25 on")
    check(frame_hex({"cmd": "fire_disable", "on": False}, 0) == "25 00 25", "frame 0x25 off")
    check(frame_hex({"cmd": "refresh"}, 0) == "63 63", "frame 0x63")

    # The added messages: host-to-remote.md examples through the argument parser.
    for words, want in ((["play", "1"], "78 01 00 00 00 00 79"), (["play", "0", "--row", "258", "--paused"],
                                                                   "78 00 01 01 02 00 7c"),
                        (["pause"], "69 69"), (["resume"], "70 70"), (["step"], "64 64"),
                        (["jump-time", "600"], "72 00 00 02 58 cc"), (["jump-event", "0", "3"], "73 00 03 00 00 76"),
                        (["alt", "1"], "74 74"), (["alt", "2"], "75 75"), (["group", "0", "1", "on"], "28 01 00 01 2a"),
                        (["deadman", "0", "3"], "29 00 03 2c"), (["timecode", "0", "1"], "2a 00 01 2b"),
                        (["reboot-remote"], "24 24"), (["clear-scripts", "--erase"], "77 77"),
                        (["fired", "5"], "6b 05 70"), (["fired-walk"], "6d ff 6c"), (["scripts"], "48 ff 47")):
        check(frame_hex(parse_command(words), 0) == want, f"frame {' '.join(words)}: {want}")
    check(frame_hex(parse_command(["module-disable", "18", "on"]), 18) == "32 00 12 01 45", "frame 0x32")
    check(frame_hex(parse_command(["fired", "199"]), 0, "6.1.9r") == "6b c7 32", "frame 0x6B, fw 6.1.9: 1 byte")
    check(frame_hex(parse_command(["fired", "5"]), 0, "7.2.0") == "6b 00 05 70", "frame 0x6B, fw 7.2.0: BE16")
    check(frame_hex(parse_command(["fired", "5"]), 0, None) == "6b 05 70", "frame 0x6B, fw unknown: 1 byte")
    check(frame_hex({"cmd": "play_legacy", "script": 0, "paused": False}, 0) == "68 00 00 68", "frame 0x68")
    check(parse_command(["clear-scripts", "--erase"]) == {"cmd": "clear_scripts", "confirm": "erase"},
          "clear-scripts carries the literal confirm")
    check(parse_command(["alt", "2"]) == {"cmd": "alternate", "n": 2}, "parse alt")
    for bad in (["clear-scripts"], ["clear-scripts", "yes"], ["play"], ["play", "255"], ["play", "0", "--row"],
                ["play", "0", "--row", "65536"], ["play", "0", "--fast"], ["alt", "3"], ["alt", "0"],
                ["deadman", "0", "19"], ["timecode", "0", "3"], ["jump-time", "1000001"], ["fired", "200"],
                ["group", "0", "1", "maybe"], ["module-disable", "65534", "on"], ["pause", "now"]):
        try:
            parse_command(bad)
            check(False, f"refuse {' '.join(bad)}")
        except UsageError:
            check(True, f"refuse {' '.join(bad)}")

    fake = FakeBridge()
    try:
        # Success, with the remote channel changing: the diff shows exactly that field.
        fake.after = lambda f, r: f.remote.update(channel=r["channel"])
        rc, out = go(fake, ["remote-channel", "7"])
        check(rc == 0 and "sent: frame 23 00 07 2a x1" in out, "remote-channel sent")
        check("remote channel: 5 -> 7" in out and "status_age_ms" not in out, "diff: remote channel only")
        check(fake.requests[-1] == {"cmd": "remote_channel", "channel": 7}, "request body")

        # Bank of a 36M: parent address predicted and reported; module mode diff on all banks.
        def mode_after(f, r):
            for m in (f.modules[0], f.modules[1]):
                m.update(igniter="eMatch", volts=12.0)
        fake.after = mode_after
        rc, out = go(fake, ["module-mode", "1", "ematch", "12"])
        check(rc == 0 and "parent address 0" in out and "address 0 (parent)" in out, "bank B -> parent address")
        check("about to send 27 00 00 09 30" in out, "frame with the parent address")
        check('module 0 igniter: "clip-on" -> "eMatch"' in out and 'module 1 volts: 9.0 -> 12.0' in out
              and "module 2" not in out, "diff: changed module fields only")

        # Unknown module: sent as given; flash off is 3 sends.
        fake.after = None
        rc, out = go(fake, ["flash", "9", "off"])
        check(rc == 0 and "not in the bridge's module table" in out and "(not_in_table)" in out
              and "x3" in out, "unknown module sent as given, flash off x3")
        check("no change" in out, "diff: no change")

        # Module disappears / appears.
        fake.after = lambda f, r: f.modules.pop(2)
        rc, out = go(fake, ["flash", "2", "on"])
        check(rc == 0 and "module 2: no longer in the table" in out and "REMINDER" in out, "diff: module gone")

        # Typed confirmation (optional).
        fake.after = None
        n = len(fake.requests)
        rc, out = go(fake, ["remote-channel", "3"], confirm=True, ask=lambda _: "no")
        check(rc == 1 and len(fake.requests) == n and "nothing sent" in out, "--confirm: not confirmed")
        rc, out = go(fake, ["remote-channel", "3"], confirm=True, ask=lambda _: "yes")
        check(rc == 0 and len(fake.requests) == n + 1, "--confirm: yes sends")

        # Refusals from the bridge.
        for code, status in (("usb_down", 503), ("busy", 409), ("unknown_key", 400), ("policy_refused", 500)):
            fake.refuse = (code, status)
            rc, out = go(fake, ["flash", "2", "on"])
            check(rc == 3 and f"REFUSED (HTTP {status}): {code}" in out, f"refusal {code}")
        fake.refuse = None

        # Firing: mode change, heartbeat fired byte and an unrequested reply in the frame log.
        def fire_after(f, r):
            f.log("rx", "30 09 01 01 00 00 00 20 5b")
            f.log("rx", "41 10 01 01 00 05 09 02 00 00 00 00 01 00 65 c9")
            f.log("rx", "42 07 01 01 01 00 4c")
            f.log("rx", "30 09 01 01 01 00 01 20 5d")
            f.remote.update(mode="ARMED", mode_raw=2, status_hex="00 00 00 00 01 00 65 c9")
            f.remote["hb"] = {"device": 1, "module": 0, "fired": 1, "extra": 32}
        fake.log("rx", "42 07 01 01 09 09 5d")   # before the send: must not be reported
        fake.after = fire_after
        rc, out = go(fake, ["fire", "5", "1", "18"])
        check(rc == 0 and "about to send 67 00 05 01 00 02 6f" in out and "sent: frame 67 00 05 01 00 02 6f x1" in out,
              "fire sent")
        check(fake.requests[-1] == {"cmd": "fire", "channel": 5, "cues": [1, 18]}, "fire request body")
        check('remote mode: "TEST" -> "ARMED"' in out and "remote mode_raw: 1 -> 2" in out, "diff: mode")
        check('remote status_hex: "00 00 00 00 01 00 65 c3" -> "00 00 00 00 01 00 65 c9"' in out, "diff: status_hex")
        check("remote hb.fired: 0 -> 1" in out and "remote hb.device: 0 -> 1" in out, "diff: heartbeat bytes")
        check("frames received since the send: 4; not 0x30/0x41/0x45: 1" in out and "42 07 01 01 01 00 4c" in out
              and "42 07 01 01 09 09" not in out, "unrequested frames since the send only")
        check("device 1 module 0 fired 1 extra 0x20: 1x   <- FIRED BYTE SET" in out
              and "device 0 module 0 fired 0 extra 0x20: 1x" in out, "0x30 bytes seen")

        # Default wait: 4 s for bench commands (checked without sleeping: wait is reported).
        fake.after = None
        slept = []
        real_sleep = time.sleep
        time.sleep = slept.append
        try:
            go(fake, ["stop"], wait=None)
            go(fake, ["remote-channel", "4"], wait=None)
        finally:
            time.sleep = real_sleep
        check(slept == [4.0, 8.0], "default --wait 4 s for bench commands, 8 s for settings")
        rc, out = go(fake, ["refresh"])
        check(rc == 0 and "about to send 63 63" in out and "no 0x30 heartbeat" in out, "refresh sent")
        rc, out = go(fake, ["mode", "test"])
        check(rc == 0 and "sent: frame 21 21 x1" in out, "mode test sent")
        rc, out = go(fake, ["fire-disable", "on"])
        check(rc == 0 and "sent: frame 25 01 26 x1" in out, "fire-disable sent")

        # Fired cues: fired lines in the diff, the 0x42 frame in the frame report.
        def fired_after(f, r):
            f.log("rx", "42 0e 01 01 02 01 00 20 01 00 00 00 00 76")
            f.fired[2] = {"t": "fired", "channel": 2, "fired": [1, 18], "last": [1]}
        fake.after = fired_after
        rc, out = go(fake, ["fired", "2"])
        check(rc == 0 and "about to send 6b 02 6d" in out and "fired channel 2: fired [1, 18], last [1] (new)" in out,
              "fired: frame and new fired line")
        check("42 0e 01 01 02 01 00 20 01 00 00 00 00 76" in out, "fired: 0x42 in the frame report")
        fake.after = lambda f, r: f.fired[2].update(fired=[1, 2, 18], last=[2])
        rc, out = go(fake, ["fired-walk"])
        check(rc == 0 and "fired channel 2 fired: [1, 18] -> [1, 2, 18]" in out and "fired channel 2 last: [1] -> [2]"
              in out, "fired-walk: changed fired fields")

        # Script control: script state in the remote diff; unknown frame types reported.
        def play_after(f, r):
            f.log("rx", "77 05 01 01 7e")
            f.remote["script"] = {"started": True, "running": True, "awaiting_timecode": False,
                                  "awaiting_deadman": False, "alt1": 0, "alt2": 0, "event_index": 0}
        fake.remote["script"] = None
        fake.after = play_after
        rc, out = go(fake, ["play", "0", "--paused"])
        check(rc == 0 and "sent: frame 78 00 01 00 00 00 79 x1" in out, "play sent")
        check(fake.requests[-1] == {"cmd": "play", "script": 0, "row": 0, "paused": True}, "play request body")
        check("remote script.running: null -> true" in out and "77 05 01 01 7e" in out,
              "play: script state diff, unknown frame type reported")

        # Scripts: printed from /api/scripts after the wait.
        fake.after = None
        fake.scripts = [{"t": "script", "id": 0, "name": "BridgeTest", "trigger_channel": 0, "events": 2,
                         "length_cs": 500, "stored": 2},
                        {"t": "event", "script": 0, "index": 0, "time_cs": 100, "channel": 0, "cues": [1], "row": 2,
                         "desc": "test A1"},
                        {"t": "event", "script": 0, "index": 1, "time_cs": 200, "channel": 0, "cues": [2], "row": 3,
                         "desc": "test A2"}]
        rc, out = go(fake, ["scripts"])
        check(rc == 0 and 'script 0 "BridgeTest": 2 event(s), 5.00 s' in out and '"test A2"' in out
              and "scripts: 1 (done)" in out, "scripts printed")

        # Maintenance: not built in -> not sent; clear-scripts body carries the confirm.
        fake.maint = False
        n = len(fake.requests)
        rc, out = go(fake, ["reboot-remote"])
        check(rc == 2 and "no maint control" in out and len(fake.requests) == n, "maint disabled: not sent")
        fake.maint = True
        rc, out = go(fake, ["clear-scripts", "--erase"])
        check(rc == 0 and fake.requests[-1] == {"cmd": "clear_scripts", "confirm": "erase"}
              and "ERASE EVERY SCRIPT" in out, "clear-scripts sent with confirm")
        rc, out = go(fake, ["reboot-remote"])
        check(rc == 0 and "sent: frame 24 24 x1" in out, "reboot-remote sent")

        # Firing not built in: not sent; settings still are.
        fake.firing = False
        n = len(fake.requests)
        rc, out = go(fake, ["fire", "1", "1"])
        check(rc == 2 and "no firing control" in out and len(fake.requests) == n, "firing disabled: not sent")
        rc, out = go(fake, ["remote-channel", "6"])
        check(rc == 0 and len(fake.requests) == n + 1, "firing disabled: settings still sent")
        fake.firing = True

        # No control in the firmware.
        fake.enabled = False
        n = len(fake.requests)
        rc, out = go(fake, ["flash", "2", "on"])
        check(rc == 2 and "no control path" in out and len(fake.requests) == n, "control disabled: not sent")
    finally:
        fake.close()

    # Unreachable bridge.
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    out = []
    rc = run(f"127.0.0.1:{port}", parse_command(["remote-channel", "1"]), wait=0.0, say=out.append)
    check(rc == 2 and "cannot reach" in "\n".join(out), "unreachable")

    print(f"selftest: {'FAILED: ' + str(len(fails)) if fails else 'all passed'}")
    return 1 if fails else 0


def watch(host, seconds, every=0.5, say=print, sleep=time.sleep, clock=time.monotonic):
    """Read-only capture: print every new frame of the bridge's frame log (0x30/0x41/0x45 only when their
    bytes change), and every change of the fired / fired_cues / remote-mode status, for `seconds`.
    Sends nothing to the remote. Returns 0, or 2 if the bridge cannot be reached."""
    seen, last_by_type, last_status = set(), {}, {}
    end = clock() + seconds
    say(f"watching {host} for {seconds:g} s (read-only; Ctrl-C stops)")
    while True:
        try:
            frames = get_frames(host)
            _, data = request(host, "GET", "/api/status")
        except BridgeError as e:
            say(f"error: {e}")
            return 2
        for f in frames:
            key = (f.get("t_ms"), f.get("dir"), f["hex"])
            if key in seen:
                continue
            seen.add(key)
            typ = f["hex"][:2]
            if f.get("dir") == "rx" and typ in ("30", "41", "45"):
                # Skip repeats of the chatty types; 0x45 keyed by module id, the rest by type.
                k = typ + (f["hex"][12:17] if typ == "45" else "")
                body = f["hex"][6:]
                if last_by_type.get(k) == body:
                    continue
                last_by_type[k] = body
            say(f"{f.get('t_ms', 0) / 1000:10.2f} {f.get('dir', '?'):2} {f['hex']}")
        for m in parse_lines(data):
            if m["t"] == "remote":
                k, v = "remote", f"mode {m.get('mode')} (raw {m.get('mode_raw')}), hb {m.get('hb')}"
            elif m["t"] == "fired":
                k, v = f"fired {m.get('channel')}", f"fired {m.get('fired')} last {m.get('last')}"
            elif m["t"] == "fired_cues":
                k, v = (f"fired_cues {m.get('channel')}",
                        f"cues {m.get('cues')} app {m.get('app')} remote {m.get('remote')} "
                        f"script {m.get('script')} pending {m.get('pending')}")
            elif m["t"] == "fired_session":
                k, v = "fired_session", f"{m.get('cues')} cue(s), cleared: {m.get('cleared')}"
            else:
                continue
            if last_status.get(k) != v:
                last_status[k] = v
                say(f"{'':10} == {k}: {v}")
        if clock() >= end:
            return 0
        sleep(every)


def main(argv=None):
    ap = argparse.ArgumentParser(description="Send one control message through the bridge "
                                             "(unauthenticated bench control; see firmware/README.md).",
                                 epilog=__doc__.split("Usage:")[1].split("Flow:")[0],
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--host", default=DEFAULT_HOST, help=f"bridge host[:port] (default {DEFAULT_HOST})")
    ap.add_argument("--confirm", action="store_true", help="ask for a typed yes before sending")
    ap.add_argument("--wait", type=float, default=None,
                    help="seconds before the 'after' status (default 8 for settings, 4 for everything else)")
    ap.add_argument("--selftest", action="store_true", help="offline checks against a fake bridge")
    ap.add_argument("command", nargs="*", help="the command and its arguments (see below)")
    argv = list(sys.argv[1:] if argv is None else argv)
    # Everything from the command word on is the command's own (play --row/--paused, clear-scripts --erase).
    i, words = 0, []
    while i < len(argv):
        if argv[i] in ("--host", "--wait"):
            i += 2
        elif argv[i].startswith("-"):
            i += 1
        else:
            words = argv[i:]
            argv = argv[:i]
            break
    a = ap.parse_args(argv)
    a.command = words
    if a.selftest:
        return selftest()
    if a.command[:1] == ["watch"]:
        try:
            secs = float(a.command[1]) if len(a.command) > 1 else 60.0
        except ValueError:
            print("error: watch SECONDS", file=sys.stderr)
            return 1
        try:
            return watch(a.host, secs)
        except KeyboardInterrupt:
            return 0
    try:
        req = parse_command(a.command)
    except UsageError as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    return run(a.host, req, confirm=a.confirm, wait=a.wait)


if __name__ == "__main__":
    sys.exit(main())
