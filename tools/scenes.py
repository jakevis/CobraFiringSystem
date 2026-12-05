#!/usr/bin/env python3
"""The scene library on the bridge: one JSON document with the planned modules, the cue inventory,
scenes and shows, shared with the phone app (docs/scene-library.md). Standard library only.

Nothing here talks to the remote. `send` only stores a show's CSV on the bridge (POST /api/drive/csv);
it never starts drive mode. The bridge's HTTP API is unauthenticated (trusted network only).

Usage:
    tools/scenes.py [--host H] get [-o FILE] [--pretty]  the stored library (stdout or FILE); rev on stderr
    tools/scenes.py [--host H] info                      rev, size and the size limit
    tools/scenes.py [--host H] put FILE [--rev N]        validate FILE, then replace the library with it
    tools/scenes.py validate FILE                        check FILE offline (errors and warnings)
    tools/scenes.py [--host H] csv SHOW [-o FILE] [--file LIB]
                                                         the show's CSV, from the bridge's library or LIB
    tools/scenes.py [--host H] send SHOW [--file LIB]    build the show's CSV and store it on the bridge
                                                         as cobra.csv (drive mode is NOT started)
  Editing helpers (on the bridge's library, or on a local file with --file LIB):
    tools/scenes.py [--host H] add-scene FILE [--file LIB]     add a scene, or replace the one with its id
    tools/scenes.py [--host H] remove-scene ID [--file LIB]    (also removes it from every show)
    tools/scenes.py [--host H] set-inventory FILE [--file LIB] replace the whole inventory
    tools/scenes.py [--host H] set-modules FILE [--file LIB]   replace the planned modules
    tools/scenes.py [--host H] add-show ID NAME SCENE_ID... [--file LIB]
                                                         add a show, or replace the one with this id
    tools/scenes.py [--host H] remove-show ID [--file LIB]
    tools/scenes.py --selftest                           fake bridge on 127.0.0.1; never touches the board

SHOW is a show id, or its name if no id matches. The FILE for add-scene is one scene object; for
set-inventory and set-modules a JSON array, or an object holding "inventory" / "modules" (so a whole
library file works too).

Writes to the bridge are read-modify-write with the rev the bridge sent (If-Match): if the app changed
the library in between, the bridge answers 409 and nothing is written; run the command again. `put`
uses the bridge's current rev unless --rev is given (use the rev `get` printed, so that changes made
since then are not overwritten).
"""
import argparse
import http.client
import http.server
import json
import os
import sys
import tempfile
import threading

DEFAULT_HOST = "cobra-bridge.local"
HERE = os.path.dirname(os.path.abspath(__file__))
EMPTY = {"v": 1, "inventory": [], "scenes": [], "shows": []}
EMPTY_BYTES = b'{"v":1,"inventory":[],"scenes":[],"shows":[]}'
BUTTON_WORDS = ("STEP", "AUTO-FIRE")
T_MAX = 99 * 360000 + 59 * 6000 + 5999   # 99:59:59.99
SCRIPTS_MAX = 100                        # the 18R2 holds at most 100 scripts
EVENTS_MAX = 1000                        # per script, from the remote's error codes (older firmware)


class BridgeError(Exception):
    pass


class LibraryError(Exception):
    pass


# ------------------------------------------------------------------ HTTP

def split_host(host):
    if ":" in host:
        h, p = host.rsplit(":", 1)
        return h, int(p)
    return host, 80


def request(host, method, path, body=None, headers=None, timeout=20):
    """(status, headers dict (lower-case keys), body bytes)."""
    h, p = split_host(host)
    conn = http.client.HTTPConnection(h, p, timeout=timeout)
    try:
        conn.request(method, path, body=body, headers=headers or {})
        r = conn.getresponse()
        data = r.read()
        return r.status, {k.lower(): v for k, v in r.getheaders()}, data
    except OSError as e:
        raise BridgeError(f"{host}: {e}") from None
    finally:
        conn.close()


def parse_etag(v):
    v = (v or "").strip()
    if v.startswith("W/"):
        v = v[2:]
    v = v.strip('"')
    if not v.isdigit():
        raise BridgeError(f"bad ETag from the bridge: {v!r}")
    return int(v)


def err_text(st, data):
    try:
        d = json.loads(data)
        return f"HTTP {st} {d.get('error', '')}: {d.get('detail', '')}".rstrip(": ")
    except ValueError:
        return f"HTTP {st}: {data[:200]!r}"


def fetch(host):
    """(raw bytes, rev)."""
    st, hd, data = request(host, "GET", "/api/library")
    if st != 200:
        raise BridgeError(f"GET /api/library: {err_text(st, data)}")
    return data, parse_etag(hd.get("etag"))


def info(host):
    st, _, data = request(host, "GET", "/api/library/info")
    if st != 200:
        raise BridgeError(f"GET /api/library/info: {err_text(st, data)}")
    return json.loads(data)


def store(host, body, rev):
    """PUT the document with If-Match rev. Returns the new rev."""
    st, _, data = request(host, "PUT", "/api/library", body,
                          {"Content-Type": "application/json", "If-Match": f'"{rev}"'}, timeout=60)
    if st == 409:
        try:
            cur = json.loads(data).get("rev")
        except ValueError:
            cur = "?"
        raise BridgeError(f"conflict: the library on the bridge is at rev {cur}, not {rev} (changed since it "
                          "was read); nothing was written. Read it again and redo the change.")
    if st == 413:
        raise BridgeError(f"too large for the bridge: {data.decode(errors='replace').strip()}")
    if st != 200:
        raise BridgeError(f"PUT /api/library: {err_text(st, data)}")
    return json.loads(data)["rev"]


# ------------------------------------------------------------- validation

def is_int(x):
    return isinstance(x, int) and not isinstance(x, bool)


def is_num(x):
    return isinstance(x, (int, float)) and not isinstance(x, bool)


def module_channels(m):
    """The channels one planned module covers: a 36M is two banks, channels N (A) and N+1 (B); an 18M or any
    other type is channel N."""
    n = m["channel"]
    return [n, n + 1] if m.get("type") == "36M" else [n]


def validate(lib):
    """(errors, warnings): lists of strings. Unknown fields are allowed and kept."""
    errs, warns = [], []

    def text(where, v, required=True, csv=False):
        if v is None:
            if required:
                errs.append(f"{where}: missing")
            return
        if not isinstance(v, str):
            errs.append(f"{where}: not a string")
            return
        bad = [c for c in (",", '"', "\n", "\r") if c in v]
        if bad:
            errs.append(f"{where}: {v!r} contains " + " ".join({',': 'a comma', '"': 'a quote', '\n': 'a newline',
                                                               '\r': 'a newline'}[c] for c in bad))
        if csv and any(ord(c) > 126 or ord(c) < 32 for c in v):
            warns.append(f"{where}: {v!r} has characters outside plain ASCII (the remote may not show them)")

    def rng(where, v, lo, hi, required=True):
        if v is None:
            if required:
                errs.append(f"{where}: missing")
            return False
        if not is_int(v) or not lo <= v <= hi:
            errs.append(f"{where}: {v!r} is not a whole number {lo}-{hi}")
            return False
        return True

    def ident(where, v):
        if not isinstance(v, str) or not v:
            errs.append(f"{where}: missing or not a non-empty string")
            return False
        return True

    if not isinstance(lib, dict):
        return ["the top level is not an object"], []
    if not (is_int(lib.get("v")) and lib.get("v") == 1):
        errs.append(f'"v" is {lib.get("v")!r}, not 1')
    for k in ("inventory", "scenes", "shows"):
        if not isinstance(lib.get(k), list):
            errs.append(f'"{k}": missing or not an array')
    if "modules" in lib and not isinstance(lib["modules"], list):
        errs.append('"modules": not an array')

    mod_ch = {}   # channel -> index of the planned module covering it
    modules = lib.get("modules") if isinstance(lib.get("modules"), list) else []
    for i, m in enumerate(modules):
        w = f"modules[{i}]"
        if not isinstance(m, dict):
            errs.append(f"{w}: not an object")
            continue
        if not isinstance(m.get("type"), str) or not m.get("type"):
            errs.append(f"{w}.type: missing or empty")
        else:
            text(f"{w}.type", m["type"])
        text(f"{w}.name", m.get("name"), required=False)
        if not rng(f"{w}.channel", m.get("channel"), 0, 199):
            continue
        chans = module_channels(m)
        if chans[-1] > 199:
            errs.append(f"{w}: a 36M on channel {m['channel']} would need channel {chans[-1]} for bank B (0-199)")
            continue
        for c in chans:
            if c in mod_ch:
                o = modules[mod_ch[c]]
                errs.append(f"{w}: channel {c} is already covered by modules[{mod_ch[c]}] "
                            f"({o.get('type')} on channel {o.get('channel')})")
            else:
                mod_ch[c] = i
    unplanned = {}   # channel used with no planned module covering it -> where first

    def planned(where, ch):
        if modules and ch not in mod_ch and ch not in unplanned:
            unplanned[ch] = where

    inv = {}
    inv_ids = {}
    for i, e in enumerate(lib.get("inventory") if isinstance(lib.get("inventory"), list) else []):
        w = f"inventory[{i}]"
        if not isinstance(e, dict):
            errs.append(f"{w}: not an object")
            continue
        if ident(f"{w}.id", e.get("id")):
            if e["id"] in inv_ids:
                errs.append(f"{w}: id {e['id']!r} is used twice (inventory[{inv_ids[e['id']]}])")
            inv_ids.setdefault(e["id"], i)
        a = rng(f"{w}.channel", e.get("channel"), 0, 199)
        b = rng(f"{w}.cue", e.get("cue"), 1, 18)
        if a:
            planned(w, e["channel"])
        if a and b:
            key = (e["channel"], e["cue"])
            if key in inv:
                errs.append(f"{w}: channel {key[0]} cue {key[1]} is already in inventory[{inv[key]}]")
            else:
                inv[key] = i
        text(f"{w}.name", e.get("name"), csv=True)
        if "duration_s" in e and not (is_num(e["duration_s"]) and e["duration_s"] >= 0):
            errs.append(f"{w}.duration_s: {e['duration_s']!r} is not a number >= 0")
        text(f"{w}.notes", e.get("notes"), required=False)
        if "wired" in e and not isinstance(e["wired"], bool):
            errs.append(f"{w}.wired: {e['wired']!r} is not true or false")

    scene_ids = {}
    for i, s in enumerate(lib.get("scenes") if isinstance(lib.get("scenes"), list) else []):
        w = f"scenes[{i}]"
        if not isinstance(s, dict):
            errs.append(f"{w}: not an object")
            continue
        if ident(f"{w}.id", s.get("id")):
            if s["id"] in scene_ids:
                errs.append(f"{w}: scene id {s['id']!r} is used twice (scenes[{scene_ids[s['id']]}])")
            scene_ids.setdefault(s["id"], i)
            w = f"scene {s['id']!r}"
        text(f"{w}.name", s.get("name"), csv=True)
        rng(f"{w}.trigger_channel", s.get("trigger_channel"), 0, 199, required=False)
        tb = s.get("trigger_button")
        if not ((is_int(tb) and 1 <= tb <= 18) or tb in BUTTON_WORDS):
            errs.append(f'{w}.trigger_button: {tb!r} is not 1-18, "STEP" or "AUTO-FIRE"')
        rng(f"{w}.return_channel", s.get("return_channel"), 0, 199, required=False)
        ev = s.get("events")
        if not isinstance(ev, list):
            errs.append(f"{w}.events: missing or not an array")
            continue
        if not ev:
            warns.append(f"{w}: no events")
        if len(ev) > EVENTS_MAX:
            warns.append(f"{w}: {len(ev)} events; the remote's limit is about {EVENTS_MAX} per script")
        for k, e in enumerate(ev):
            we = f"{w}.events[{k}]"
            if not isinstance(e, dict):
                errs.append(f"{we}: not an object")
                continue
            rng(f"{we}.t", e.get("t"), 0, T_MAX)
            a = rng(f"{we}.channel", e.get("channel"), 0, 199)
            b = rng(f"{we}.cue", e.get("cue"), 1, 18)
            text(f"{we}.note", e.get("note"), required=False, csv=True)
            if a:
                planned(we, e["channel"])
            if a and b and (e["channel"], e["cue"]) not in inv:
                warns.append(f"{we}: channel {e['channel']} cue {e['cue']} is not in the inventory")

    for ch, where in sorted(unplanned.items()):
        warns.append(f"channel {ch} is used ({where}, maybe more) but no planned module covers it")

    show_ids = {}
    for i, sh in enumerate(lib.get("shows") if isinstance(lib.get("shows"), list) else []):
        w = f"shows[{i}]"
        if not isinstance(sh, dict):
            errs.append(f"{w}: not an object")
            continue
        if ident(f"{w}.id", sh.get("id")):
            if sh["id"] in show_ids:
                errs.append(f"{w}: show id {sh['id']!r} is used twice (shows[{show_ids[sh['id']]}])")
            show_ids.setdefault(sh["id"], i)
            w = f"show {sh['id']!r}"
        text(f"{w}.name", sh.get("name"))
        ids = sh.get("scene_ids")
        if not isinstance(ids, list):
            errs.append(f"{w}.scene_ids: missing or not an array")
            continue
        for sid in ids:
            if sid not in scene_ids:
                errs.append(f"{w}: scene {sid!r} does not exist")
        if len(ids) > SCRIPTS_MAX:
            errs.append(f"{w}: {len(ids)} scenes; the remote holds at most {SCRIPTS_MAX} scripts")
        if not ids:
            warns.append(f"{w}: no scenes")
    return errs, warns


def parse(data, where):
    try:
        return json.loads(data)
    except ValueError as e:
        raise LibraryError(f"{where}: not valid JSON: {e}") from None


def checked(lib, say, where="library"):
    """Validate; print warnings; raise on errors."""
    errs, warns = validate(lib)
    for w in warns:
        say(f"  warning: {w}")
    if errs:
        raise LibraryError(f"{where}: {len(errs)} error(s):\n" + "\n".join(f"  {e}" for e in errs))
    return lib


def encode(lib):
    """The compact form stored on the bridge."""
    return json.dumps(lib, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


# -------------------------------------------------------------------- CSV

def fmt_time(t):
    h, r = divmod(t, 360000)
    m, r = divmod(r, 6000)
    s, cs = divmod(r, 100)
    return f"{h:02d}:{m:02d}:{s:02d}.{cs:02d}"


def find_show(lib, show):
    shows = lib.get("shows", [])
    for sh in shows:
        if sh.get("id") == show:
            return sh
    named = [sh for sh in shows if sh.get("name") == show]
    if len(named) == 1:
        return named[0]
    if len(named) > 1:
        raise LibraryError(f"more than one show is named {show!r}; use its id")
    raise LibraryError(f"no show {show!r} (shows: " + ", ".join(repr(s.get("id")) for s in shows) + ")")


def show_csv(lib, show):
    """The CSV bytes for a show (docs/script-format.md): CRLF lines, `end` last."""
    sh = find_show(lib, show)
    scenes = {s["id"]: s for s in lib.get("scenes", [])}
    names = {(e["channel"], e["cue"]): e.get("name", "") for e in lib.get("inventory", [])}

    def f(v):
        return "" if v is None else str(v)

    lines = []
    for sid in sh["scene_ids"]:
        s = scenes[sid]
        lines.append(",".join([f(s.get("trigger_channel")), f(s.get("trigger_button")), "",
                               f(s.get("return_channel")), "", f(s.get("name"))]))
        for e in sorted(s["events"], key=lambda e: e["t"]):   # stable
            desc = e["note"] if "note" in e else names.get((e["channel"], e["cue"]), "")
            lines.append(f"{fmt_time(e['t'])},{e['channel']},{e['cue']},{desc}")
    lines.append("end")
    return ("\r\n".join(lines) + "\r\n").encode("ascii", errors="replace")


# ------------------------------------------------------------- editing

def read_json_file(path):
    with open(path, "rb") as f:
        return parse(f.read(), path)


def edit_add_scene(lib, scene):
    if not isinstance(scene, dict) or not isinstance(scene.get("id"), str):
        raise LibraryError("the scene file must hold one scene object with an \"id\"")
    for i, s in enumerate(lib["scenes"]):
        if isinstance(s, dict) and s.get("id") == scene["id"]:
            lib["scenes"][i] = scene
            return f"replaced scene {scene['id']!r}"
    lib["scenes"].append(scene)
    return f"added scene {scene['id']!r}"


def edit_remove_scene(lib, sid):
    before = len(lib["scenes"])
    lib["scenes"] = [s for s in lib["scenes"] if not (isinstance(s, dict) and s.get("id") == sid)]
    if len(lib["scenes"]) == before:
        raise LibraryError(f"no scene {sid!r}")
    n = 0
    for sh in lib["shows"]:
        if isinstance(sh, dict) and isinstance(sh.get("scene_ids"), list) and sid in sh["scene_ids"]:
            sh["scene_ids"] = [x for x in sh["scene_ids"] if x != sid]
            n += 1
    return f"removed scene {sid!r}" + (f" (and from {n} show(s))" if n else "")


def pick_list(doc, key):
    if isinstance(doc, list):
        return doc
    if isinstance(doc, dict) and isinstance(doc.get(key), list):
        return doc[key]
    raise LibraryError(f"the file must hold a JSON array, or an object with a \"{key}\" array")


def edit_set(lib, key, doc):
    items = pick_list(doc, key)
    lib[key] = items
    return f"set {key}: {len(items)} entr{'y' if len(items) == 1 else 'ies'}"


def edit_add_show(lib, sid, name, scene_ids):
    show = {"id": sid, "name": name, "scene_ids": list(scene_ids)}
    for i, sh in enumerate(lib["shows"]):
        if isinstance(sh, dict) and sh.get("id") == sid:
            keep = {k: v for k, v in sh.items() if k not in show}   # unknown fields stay
            lib["shows"][i] = {**show, **keep}
            return f"replaced show {sid!r}"
    lib["shows"].append(show)
    return f"added show {sid!r}"


def edit_remove_show(lib, sid):
    before = len(lib["shows"])
    lib["shows"] = [s for s in lib["shows"] if not (isinstance(s, dict) and s.get("id") == sid)]
    if len(lib["shows"]) == before:
        raise LibraryError(f"no show {sid!r}")
    return f"removed show {sid!r}"


def apply_edit(a, lib):
    for k in ("inventory", "scenes", "shows"):
        if not isinstance(lib.get(k), list):
            raise LibraryError(f'the library has no "{k}" array; fix it first')
    if a.cmd == "add-scene":
        return edit_add_scene(lib, read_json_file(a.scene_file))
    if a.cmd == "remove-scene":
        return edit_remove_scene(lib, a.id)
    if a.cmd == "set-inventory":
        return edit_set(lib, "inventory", read_json_file(a.list_file))
    if a.cmd == "set-modules":
        return edit_set(lib, "modules", read_json_file(a.list_file))
    if a.cmd == "add-show":
        return edit_add_show(lib, a.id, a.name, a.scene_ids)
    if a.cmd == "remove-show":
        return edit_remove_show(lib, a.id)
    raise LibraryError(f"unknown edit {a.cmd}")


# ------------------------------------------------------------------ run

EDITS = ("add-scene", "remove-scene", "set-inventory", "set-modules", "add-show", "remove-show")


def load(a):
    """The library for csv/send: from --file, else from the bridge."""
    if getattr(a, "file", None):
        return read_json_file(a.file)
    data, _ = fetch(a.host)
    return parse(data, "the bridge's library")


def run(a, say=print):
    host = a.host
    if a.cmd == "get":
        data, rev = fetch(host)
        if a.pretty:
            data = (json.dumps(parse(data, "the bridge's library"), indent=2, ensure_ascii=False) + "\n").encode()
        if a.o:
            with open(a.o, "wb") as f:
                f.write(data)
            say(f"rev {rev}, {len(data)} bytes -> {a.o}")
        else:
            sys.stdout.buffer.write(data + (b"" if data.endswith(b"\n") else b"\n"))
            sys.stdout.flush()
            print(f"rev {rev}", file=sys.stderr)
    elif a.cmd == "info":
        i = info(host)
        say(f"rev {i['rev']}, {i['bytes']} bytes stored, at most {i['max_bytes']}")
    elif a.cmd == "validate":
        lib = read_json_file(a.lib_file)
        checked(lib, say, a.lib_file)
        n = {k: len(lib[k]) for k in ("inventory", "scenes", "shows")}
        say(f"{a.lib_file}: valid ({len(lib.get('modules', []))} modules, {n['inventory']} inventory entries, "
            f"{n['scenes']} scenes, {n['shows']} shows; {len(encode(lib))} bytes compact)")
    elif a.cmd == "put":
        lib = checked(read_json_file(a.lib_file), say, a.lib_file)
        body = encode(lib)
        i = info(host)
        if len(body) > i["max_bytes"]:
            raise BridgeError(f"{len(body)} bytes; the bridge stores at most {i['max_bytes']}")
        rev = i["rev"] if a.rev is None else a.rev
        new = store(host, body, rev)
        say(f"stored: rev {rev} -> {new}, {len(body)} bytes")
        back, brev = fetch(host)
        if back != body or brev != new:
            raise BridgeError("read-back differs from what was sent")
        say("read back: identical")
    elif a.cmd == "csv":
        lib = checked(load(a), say if a.o else (lambda m: print(m, file=sys.stderr)))   # stdout is the CSV
        data = show_csv(lib, a.show)
        if a.o:
            with open(a.o, "wb") as f:
                f.write(data)
            say(f"{len(data)} bytes -> {a.o}")
        else:
            sys.stdout.buffer.write(data)
            sys.stdout.flush()
    elif a.cmd == "send":
        lib = checked(load(a), say)
        data = show_csv(lib, a.show)
        st, _, r = request(host, "POST", "/api/drive/csv", data, {"Content-Type": "text/csv"}, timeout=60)
        if st != 200:
            raise BridgeError(f"POST /api/drive/csv: {err_text(st, r)}")
        r = json.loads(r)
        say(f"stored as cobra.csv on the bridge: {r['bytes']} bytes, crc {r['crc']}, seq {r['seq']}, {r['lines']} lines")
        for w in r.get("warnings", []):
            say(f"  bridge warning: {w}")
        st, _, back = request(host, "GET", "/api/drive/csv", timeout=30)
        if st != 200 or back != data:
            raise BridgeError("read-back differs from the CSV")
        say("read back: identical. Drive mode was not started (tools/drive.py start does that).")
    elif a.cmd in EDITS:
        if a.file:
            lib = read_json_file(a.file)
            msg = apply_edit(a, lib)
            checked(lib, say, a.file)
            with open(a.file, "w", encoding="utf-8") as f:
                f.write(json.dumps(lib, indent=2, ensure_ascii=False) + "\n")
            say(f"{a.file}: {msg}")
        else:
            data, rev = fetch(host)
            lib = parse(data, "the bridge's library")
            msg = apply_edit(a, lib)
            checked(lib, say)
            body = encode(lib)
            new = store(host, body, rev)
            say(f"{msg}; rev {rev} -> {new}, {len(body)} bytes")
    else:
        raise LibraryError(f"unknown command {a.cmd}")


# ------------------------------------------------------------------ selftest

def selftest():
    fails = []

    def check(cond, what):
        if not cond:
            fails.append(what)

    example_lib = os.path.join(HERE, "..", "examples", "library.json")
    example_csv = os.path.join(HERE, "..", "examples", "cobra.csv")
    lib0 = read_json_file(example_lib)
    errs, warns = validate(lib0)
    check(not errs and not warns, f"example library: {errs} {warns}")
    # The BridgeTest show is byte for byte examples/cobra.csv.
    with open(example_csv, "rb") as f:
        check(show_csv(lib0, "bench") == f.read(), "bench show CSV == examples/cobra.csv")
    check(show_csv(lib0, "Bench test") == show_csv(lib0, "bench"), "show by name")
    ev = show_csv(lib0, "evening").decode()
    check(ev.count("\r\n") == len(ev.splitlines()) and ev.endswith("end\r\n") and ev.count("end\r\n") == 1,
          "evening CSV lines")
    check("\r\n,STEP,,0,,Finale\r\n" in ev, "header with no trigger channel")
    check("00:00:00.00,0,3,Gold willow 50mm\r\n" in ev, "description from the inventory")
    check("00:00:01.50,0,4,Blue comet\r\n00:00:01.50,0,5,strobe with the comet\r\n" in ev, "note wins; stable order")
    check("00:00:24.50,2,18,Salute\r\n" in ev, "seconds past 10")
    check(fmt_time(T_MAX) == "99:59:59.99" and fmt_time(360000 + 6000 + 101) == "01:01:01.01", "fmt_time")
    # Unsorted events are sorted, ties kept in file order; no inventory name -> empty description.
    lib = json.loads(json.dumps(lib0))
    lib["scenes"][0]["events"] = [{"t": 300, "channel": 5, "cue": 1}, {"t": 100, "channel": 0, "cue": 2},
                                  {"t": 100, "channel": 0, "cue": 1, "note": "x"}]
    c = show_csv(lib, "bench").decode().split("\r\n")
    check(c[1:4] == ["00:00:01.00,0,2,Green peony 30mm", "00:00:01.00,0,1,x", "00:00:03.00,5,1,"], f"sort {c}")
    errs, warns = validate(lib)
    check(not errs and any("channel 5 cue 1 is not in the inventory" in w for w in warns), "inventory warning")

    def bad(mutate, needle):
        lib = json.loads(json.dumps(lib0))
        mutate(lib)
        errs, _ = validate(lib)
        check(any(needle in e for e in errs), f"expected error {needle!r}, got {errs}")

    bad(lambda l: l.update(v=2), '"v" is 2')
    bad(lambda l: l.update(v=True), '"v" is True')
    bad(lambda l: l.pop("shows"), '"shows": missing')
    bad(lambda l: l["scenes"].append(dict(l["scenes"][0])), "used twice")
    bad(lambda l: l["shows"][0]["scene_ids"].append("nope"), "'nope' does not exist")
    bad(lambda l: l["scenes"][0]["events"][0].update(cue=19), "cue: 19 is not")
    bad(lambda l: l["scenes"][0]["events"][0].update(cue=0), "cue: 0 is not")
    bad(lambda l: l["scenes"][0]["events"][0].update(channel=200), "channel: 200 is not")
    bad(lambda l: l["scenes"][0]["events"][0].update(t=1.5), "t: 1.5 is not")
    bad(lambda l: l["scenes"][0]["events"][0].update(t=-1), "t: -1 is not")
    bad(lambda l: l["scenes"][0].update(trigger_button="GO"), "trigger_button")
    bad(lambda l: l["scenes"][0].update(trigger_button=19), "trigger_button")
    bad(lambda l: l["scenes"][0].update(name="a,b"), "a comma")
    bad(lambda l: l["scenes"][0]["events"][0].update(note='say "hi"'), "a quote")
    bad(lambda l: l["inventory"][0].update(name="two\nlines"), "a newline")
    bad(lambda l: l["inventory"][0].update(notes="x,y"), "a comma")
    bad(lambda l: l["inventory"].append(dict(l["inventory"][0], id="other")), "already in inventory")
    bad(lambda l: l["inventory"][0].update(wired="yes"), "wired")
    bad(lambda l: l["inventory"][0].update(duration_s=-1), "duration_s")
    bad(lambda l: l["modules"].append({"channel": 0, "type": "18M"}), "channel 0 is already covered by modules[0]")
    bad(lambda l: l["modules"].append({"channel": 1, "type": "18M"}), "channel 1 is already covered by modules[0] (36M")
    bad(lambda l: l["modules"].append({"channel": 199, "type": "36M"}), "would need channel 200")
    bad(lambda l: l["modules"].append({"channel": 2, "type": "36M"}), "channel 2 is already covered")
    bad(lambda l: l["modules"].append({"channel": 3, "type": "36M", "name": "x"}) or
        l["modules"].append({"channel": 4, "type": "18M"}), "channel 4 is already covered by modules[2]")
    lib = json.loads(json.dumps(lib0))
    lib["modules"] += [{"channel": 198, "type": "36M"}, {"channel": 197, "type": "Box"}]   # 198-199; 197
    lib["inventory"].append({"id": "u", "channel": 5, "cue": 1, "name": "Stray"})
    lib["scenes"][1]["events"].append({"t": 9000, "channel": 7, "cue": 2})
    errs, warns = validate(lib)
    check(not errs, f"36M on 198 / other type: {errs}")
    check(any("channel 5 is used (inventory[" in w and "no planned module" in w for w in warns) and
          any("channel 7 is used (scene 'finale'.events[" in w for w in warns) and
          not any("channel 1 is used" in w for w in warns), f"planned-module warnings: {warns}")
    lib["modules"] = []
    check(not any("planned module" in w for w in validate(lib)[1]), "no modules planned: no module warnings")
    bad(lambda l: l["modules"].append({"channel": 5}), "type: missing")
    bad(lambda l: l["modules"].append({"channel": 300, "type": "18M"}), "channel: 300")
    bad(lambda l: l["shows"][0].update(scene_ids=["bridgetest"] * 101), "at most 100")
    # Unknown fields are allowed; "trigger_button" words; optional fields absent.
    lib = json.loads(json.dumps(lib0))
    lib["x_app"] = {"any": 1}
    lib["scenes"][0]["color"] = "red"
    lib["scenes"][0]["trigger_button"] = "AUTO-FIRE"
    del lib["scenes"][0]["trigger_channel"], lib["scenes"][0]["return_channel"], lib["modules"]
    errs, warns = validate(lib)
    check(not errs, f"unknown fields / optional fields: {errs}")
    check(show_csv(lib, "bench").startswith(b",AUTO-FIRE,,,,BridgeTest\r\n"), "header with absent fields")
    check(validate(dict(EMPTY))[0] == [], "empty document valid")

    # ---- a fake bridge
    state = {"lib": None, "rev": 0, "csv": None, "requests": []}
    MAX = 126976

    class H(http.server.BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def send(self, code, body, ctype="application/json", etag=None):
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            if etag is not None:
                self.send_header("ETag", f'"{etag}"')
            self.end_headers()
            self.wfile.write(body)

        def body(self):
            return self.rfile.read(int(self.headers.get("Content-Length", "0")))

        def do_GET(self):
            state["requests"].append(("GET", self.path))
            if self.path == "/api/library":
                self.send(200, state["lib"] if state["lib"] is not None else EMPTY_BYTES, etag=state["rev"])
            elif self.path == "/api/library/info":
                n = len(state["lib"]) if state["lib"] is not None else len(EMPTY_BYTES)
                self.send(200, json.dumps({"rev": state["rev"], "bytes": n, "max_bytes": MAX}).encode())
            elif self.path == "/api/drive/csv":
                self.send(200, state["csv"], "text/csv")
            else:
                self.send(404, b'{"ok":false,"error":"not_found"}')

        def do_PUT(self):
            b = self.body()
            state["requests"].append(("PUT", self.path, self.headers.get("If-Match")))
            if self.headers.get("If-Match") != f'"{state["rev"]}"':
                self.send(409, json.dumps({"ok": False, "error": "conflict", "rev": state["rev"]}).encode())
                return
            if len(b) > MAX:
                self.send(413, json.dumps({"ok": False, "error": "too_large", "max_bytes": MAX}).encode())
                return
            try:
                d = json.loads(b)
                assert isinstance(d, dict) and d.get("v") == 1
            except (ValueError, AssertionError):
                self.send(400, b'{"ok":false,"error":"bad_json"}')
                return
            state["lib"], state["rev"] = b, state["rev"] + 1
            self.send(200, json.dumps({"ok": True, "rev": state["rev"]}).encode())

        def do_POST(self):
            b = self.body()
            state["requests"].append(("POST", self.path))
            if self.path == "/api/drive/csv":
                state["csv"] = b
                self.send(200, json.dumps({"ok": True, "bytes": len(b), "crc": "0", "seq": 1, "slot": "ota_1",
                                           "lines": b.count(b"\n"), "end_line": True, "warnings": []}).encode())
            else:
                self.send(404, b'{"ok":false,"error":"not_found"}')

    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    host = f"127.0.0.1:{srv.server_address[1]}"
    said = []
    say = said.append
    ns = argparse.Namespace
    with tempfile.TemporaryDirectory() as tmp:
        try:
            # info on an empty store
            run(ns(host=host, cmd="info"), say)
            check(said[-1].startswith("rev 0,"), f"info {said[-1]}")
            # put the example, read back
            run(ns(host=host, cmd="put", lib_file=example_lib, rev=None), say)
            check(state["rev"] == 1 and json.loads(state["lib"]) == lib0, "put stored")
            check(any("identical" in s for s in said), "put read-back")
            # put with a stale --rev is refused, nothing written
            try:
                run(ns(host=host, cmd="put", lib_file=example_lib, rev=0), say)
                check(False, "stale put accepted")
            except BridgeError as e:
                check("conflict" in str(e) and state["rev"] == 1, f"stale put: {e}")
            # an invalid file is refused before anything is sent
            badf = os.path.join(tmp, "bad.json")
            with open(badf, "w") as f:
                json.dump({"v": 1, "inventory": [], "scenes": [], "shows": [{"id": "s", "name": "S",
                                                                           "scene_ids": ["x"]}]}, f)
            n_req = len(state["requests"])
            try:
                run(ns(host=host, cmd="put", lib_file=badf, rev=None), say)
                check(False, "invalid put accepted")
            except LibraryError as e:
                check("does not exist" in str(e), f"invalid put: {e}")
            check(len(state["requests"]) == n_req, "invalid put sent nothing")
            # get -o
            out = os.path.join(tmp, "got.json")
            run(ns(host=host, cmd="get", o=out, pretty=False), say)
            check(open(out, "rb").read() == state["lib"], "get -o")
            # add-scene (new, then replace), with the rev it read
            sc = os.path.join(tmp, "scene.json")
            with open(sc, "w") as f:
                json.dump({"id": "opener", "name": "Opener", "trigger_button": 2, "events": [
                    {"t": 0, "channel": 0, "cue": 1}], "x_keep": True}, f)
            run(ns(host=host, cmd="add-scene", scene_file=sc, file=None), say)
            got = json.loads(state["lib"])
            check(state["rev"] == 2 and got["scenes"][-1]["id"] == "opener" and got["scenes"][-1]["x_keep"],
                  "add-scene added")
            check(got["modules"] == lib0["modules"], "modules kept")
            check(state["requests"][-1] == ("PUT", "/api/library", '"1"'), f"If-Match {state['requests'][-1]}")
            with open(sc, "w") as f:
                json.dump({"id": "opener", "name": "Opener 2", "trigger_button": 2, "events": []}, f)
            run(ns(host=host, cmd="add-scene", scene_file=sc, file=None), say)
            got = json.loads(state["lib"])
            check([s["name"] for s in got["scenes"]].count("Opener 2") == 1 and len(got["scenes"]) == 3,
                  "add-scene replaced")
            # add-show, then remove-scene drops it from the show
            run(ns(host=host, cmd="add-show", id="mini", name="Mini", scene_ids=["opener", "finale"], file=None), say)
            got = json.loads(state["lib"])
            check(got["shows"][-1] == {"id": "mini", "name": "Mini", "scene_ids": ["opener", "finale"]}, "add-show")
            try:
                run(ns(host=host, cmd="add-show", id="mini", name="Mini", scene_ids=["nope"], file=None), say)
                check(False, "add-show with a missing scene accepted")
            except LibraryError:
                pass
            run(ns(host=host, cmd="remove-scene", id="opener", file=None), say)
            got = json.loads(state["lib"])
            check(got["shows"][-1]["scene_ids"] == ["finale"], "remove-scene from shows")
            run(ns(host=host, cmd="remove-show", id="mini", file=None), say)
            check(len(json.loads(state["lib"])["shows"]) == 2, "remove-show")
            # set-modules / set-inventory from an array or from a whole library file
            mf = os.path.join(tmp, "mods.json")
            with open(mf, "w") as f:
                json.dump([{"channel": 0, "type": "36M"}, {"channel": 2, "type": "18M"}, {"channel": 7, "type": "18M"}], f)
            run(ns(host=host, cmd="set-modules", list_file=mf, file=None), say)
            check(len(json.loads(state["lib"])["modules"]) == 3, "set-modules")
            run(ns(host=host, cmd="set-inventory", list_file=example_lib, file=None), say)
            check(json.loads(state["lib"])["inventory"] == lib0["inventory"], "set-inventory from a library file")
            # a concurrent change between read and write: refused
            real_store = store

            def racing_store(h, body, rev):
                state["rev"] += 1          # the app wrote meanwhile
                return real_store(h, body, rev)

            globals()["store"] = racing_store
            try:
                rev_before = state["rev"]
                run(ns(host=host, cmd="remove-show", id="bench", file=None), say)
                check(False, "racing edit accepted")
            except BridgeError as e:
                check("conflict" in str(e) and state["rev"] == rev_before + 1, f"racing edit: {e}")
            finally:
                globals()["store"] = real_store
            # csv from the bridge and from --file; send stores the CSV and never starts drive mode
            o = os.path.join(tmp, "show.csv")
            run(ns(host=host, cmd="csv", show="bench", o=o, file=None), say)
            check(open(o, "rb").read() == open(example_csv, "rb").read(), "csv from the bridge")
            run(ns(host=host, cmd="csv", show="bench", o=o, file=example_lib), say)
            check(open(o, "rb").read() == open(example_csv, "rb").read(), "csv --file")
            run(ns(host=host, cmd="send", show="evening", file=None), say)
            check(state["csv"] == show_csv(lib0, "evening"), "send stored the CSV")
            check(not any(r[1].startswith("/api/drive/start") for r in state["requests"]), "send never starts drive")
            # local --file edits, offline
            lf = os.path.join(tmp, "lib.json")
            with open(lf, "w") as f:
                json.dump(lib0, f)
            n_req = len(state["requests"])
            run(ns(host="127.0.0.1:9", cmd="add-show", id="solo", name="Solo", scene_ids=["finale"], file=lf), say)
            run(ns(host="127.0.0.1:9", cmd="validate", lib_file=lf), say)
            check(any(s.startswith(f"{lf}: valid") for s in said), "local edit valid")
            check(read_json_file(lf)["shows"][-1]["id"] == "solo", "local add-show")
            check(len(state["requests"]) == n_req, "local edits touch no bridge")
        except Exception as e:  # noqa: BLE001
            fails.append(f"exception: {e!r}")
        finally:
            srv.shutdown()

    for f in fails:
        print("FAIL", f)
    print(f"scenes.py selftest: {'ALL PASSED' if not fails else f'{len(fails)} FAILED'}")
    return 0 if not fails else 1


def main():
    if "--selftest" in sys.argv[1:]:
        return selftest()
    ap = argparse.ArgumentParser(description="The scene library on the bridge.",
                                 epilog=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--host", default=DEFAULT_HOST, help=f"bridge host[:port] (default {DEFAULT_HOST})")
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("get")
    s.add_argument("-o", help="write to this file instead of stdout")
    s.add_argument("--pretty", action="store_true", help="indented instead of as stored")
    sub.add_parser("info")
    s = sub.add_parser("put")
    s.add_argument("lib_file", metavar="FILE")
    s.add_argument("--rev", type=int, help="the rev FILE was based on (default: the bridge's current rev)")
    s = sub.add_parser("validate")
    s.add_argument("lib_file", metavar="FILE")
    for name in ("csv", "send"):
        s = sub.add_parser(name)
        s.add_argument("show", metavar="SHOW")
        s.add_argument("--file", help="a library file instead of the bridge's library")
        if name == "csv":
            s.add_argument("-o", help="write to this file instead of stdout")
    s = sub.add_parser("add-scene")
    s.add_argument("scene_file", metavar="FILE")
    s = sub.add_parser("remove-scene")
    s.add_argument("id", metavar="ID")
    for name in ("set-inventory", "set-modules"):
        s = sub.add_parser(name)
        s.add_argument("list_file", metavar="FILE")
    s = sub.add_parser("add-show")
    s.add_argument("id", metavar="ID")
    s.add_argument("name", metavar="NAME")
    s.add_argument("scene_ids", metavar="SCENE_ID", nargs="+")
    s = sub.add_parser("remove-show")
    s.add_argument("id", metavar="ID")
    for name in EDITS:
        sub.choices[name].add_argument("--file", help="edit this local library file instead of the bridge's")
    a = ap.parse_args()
    try:
        run(a)
    except (BridgeError, LibraryError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    except OSError as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
