#!/usr/bin/env python3
"""The scene library on the bridge: one JSON document with the stock, the planned modules, the cue
inventory, scenes and shows, shared with the phone app (docs/scene-library.md). Standard library only.

Nothing here talks to the remote. `send` only stores a show's CSV on the bridge (POST /api/drive/csv);
it never starts drive mode. The bridge's HTTP API is unauthenticated (trusted network only).

Usage:
    tools/scenes.py [--host H] get [-o FILE] [--pretty]  the stored library (stdout or FILE); rev on stderr
    tools/scenes.py [--host H] info                      rev, size and the size limit
    tools/scenes.py [--host H] put FILE [--rev N]        validate FILE, then replace the library with it
    tools/scenes.py validate FILE                        check FILE offline: a library, or an import document
    tools/scenes.py [--host H] import FILE --add|--replace [--show SHOW] [--file LIB] [--yes]
                                                         load an import document (e.g. from an AI assistant,
                                                         skills/cobra-library): preview; writes only with --yes.
                                                         Its cue map goes into SHOW (else the import's "show",
                                                         else the only show)
    tools/scenes.py [--host H] import EXPORT [--overwrite KEY]... [--whole] [--file LIB] [--yes]
                                                         load an export file (below): preview; writes only
                                                         with --yes. Nothing is overwritten unless asked
    tools/scenes.py [--host H] export SHOW -o FILE [--file LIB]
    tools/scenes.py [--host H] export --all -o FILE [--file LIB]
                                                         one show (with its scenes, the stock it uses and its
                                                         modules), or the whole library, as an export file
    tools/scenes.py [--host H] stock [--show SHOW] [--file LIB]
                                                         stock items with used / fired / left (left counts
                                                         every show that is not archived)
    tools/scenes.py [--host H] csv SHOW [-o FILE] [--file LIB]
                                                         the show's CSV, from the bridge's library or LIB
    tools/scenes.py [--host H] send SHOW [--file LIB]    build the show's CSV and store it on the bridge
                                                         as cobra.csv (drive mode is NOT started)
  Editing helpers (on the bridge's library, or on a local file with --file LIB):
    tools/scenes.py [--host H] add-scene FILE [--file LIB]     add a scene, or replace the one with its id
    tools/scenes.py [--host H] remove-scene ID [--file LIB]    (also removes it from every show)
    tools/scenes.py [--host H] set-inventory FILE [--show SHOW] [--file LIB]
                                                         replace a show's whole inventory (cue map)
    tools/scenes.py [--host H] set-modules FILE [--show SHOW] [--file LIB]
                                                         replace SHOW's planned modules (its own list);
                                                         without --show, the library's list, used by
                                                         every show without its own
    tools/scenes.py [--host H] add-show ID NAME SCENE_ID... [--copy-from SHOW] [--file LIB]
                                                         add a show, or replace the one with this id;
                                                         --copy-from copies that show's cue map
    tools/scenes.py [--host H] remove-show ID [--file LIB]
    tools/scenes.py --selftest                           fake bridge on 127.0.0.1; never touches the board

Each show has its own cue map (inventory, positions, module positions) and, once changed in it, its own
planned modules (else the library's list); stock and scenes are shared. An older library with one global inventory is read as that inventory copied into every show.
--show may be left out when the library has one show.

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
# The rules live in one place, shared with the AI skill (skills/cobra-library/validate_import.py), so the
# tool, the skill's own checker and docs/scene-library.md describe one format.

sys.path.insert(0, os.path.join(HERE, "..", "skills", "cobra-library"))
from validate_import import (BUTTON_WORDS, EVENTS_MAX, IMPORT_KIND, SCRIPTS_MAX, SECTIONS, T_MAX,  # noqa: E402,F401
                             NotFound, find_import, is_import, is_int, is_num, module_channels, stock_qty,
                             stock_per_pack, stock_units, migrate_cue_maps, show_view, apply_view,
                             stock_usage, stock_usage_by_show, validate, DEFAULT_SHOW_ID, DEFAULT_SHOW_NAME,
                             stock_fired, is_archived)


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


def target_show(lib, show):
    """The show a cue-map command acts on: SHOW, else the only show."""
    if show:
        return find_show(lib, show)
    shows = [s for s in lib.get("shows", []) if isinstance(s, dict)]
    if len(shows) == 1:
        return shows[0]
    raise LibraryError(f"cue maps belong to a show and the library has {len(shows)}; say which with --show")


def show_csv(lib, show):
    """The CSV bytes for a show (docs/script-format.md): CRLF lines, `end` last. Descriptions come from
    that show's cue map."""
    lib = migrate_cue_maps(lib)
    sh = find_show(lib, show)
    scenes = {s["id"]: s for s in lib.get("scenes", [])}
    names = {(e["channel"], e["cue"]): e.get("name", "") for e in show_view(lib, sh["id"])["inventory"]}

    def f(v):
        return "" if v is None else str(v)

    lines = []
    for sid in sh["scene_ids"]:
        s = scenes[sid]
        # The 18R2 refuses an empty trigger channel (Er 001, whole file rejected): default 0,
        # and the return channel defaults to the trigger channel (docs/protocol/verified.md).
        trig = s.get("trigger_channel")
        trig = 0 if trig is None else trig
        ret = s.get("return_channel")
        ret = trig if ret is None else ret
        lines.append(",".join([str(trig), f(s.get("trigger_button")), "", str(ret), "", f(s.get("name"))]))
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


def edit_in_show(lib, show, change):
    """Applies change(view) to SHOW's view and writes it back into lib (in place). Returns the show."""
    sh = target_show(lib, show)
    view = show_view(lib, sh["id"])
    change(view)
    out = apply_view(lib, sh["id"], view)
    lib.clear()
    lib.update(out)
    return sh


def file_inventory(doc, show):
    """The inventory in a list file: an array, or a whole library file (whose cue maps are per show:
    the show with SHOW's id or name, else its only show)."""
    if isinstance(doc, dict) and isinstance(doc.get("shows"), list):
        m = migrate_cue_maps(json.loads(json.dumps(doc)))
        shows = [sh for sh in m["shows"] if isinstance(sh, dict)]
        want = str(show).strip().lower() if show else None
        same = [sh for sh in shows if want and want in (str(sh.get("id")).lower(), str(sh.get("name", "")).strip().lower())]
        if same or len(shows) == 1:
            return (same or shows)[0].get("inventory", [])
        if shows:
            raise LibraryError("the library file has several shows, each with its own cue map, and none matches --show")
    return pick_list(doc, "inventory")


def edit_set_inventory(lib, show, doc):
    items = file_inventory(doc, show)
    sh = edit_in_show(lib, show, lambda v: v.update(inventory=items))
    return f"set the inventory of show {sh.get('id')!r}: {len(items)} entr{'y' if len(items) == 1 else 'ies'}"


def edit_set_modules(lib, show, doc):
    items = pick_list(doc, "modules")
    if show or any(isinstance(m, dict) and "position_id" in m for m in items):
        sh = edit_in_show(lib, show, lambda v: v.update(modules=items))
        return f"set the modules of show {sh.get('id')!r}: {len(items)}"
    return edit_set(lib, "modules", items)


def edit_add_show(lib, sid, name, scene_ids, copy_from=None):
    show = {"id": sid, "name": name, "scene_ids": list(scene_ids)}
    if copy_from:
        src = find_show(lib, copy_from)
        for k in ("inventory", "positions", "module_positions", "modules", "rack_modules", "rack_angles", "wire_slack_m", "rack_gap_m"):
            if k in src and (src[k] != [] or k == "modules"):
                show[k] = json.loads(json.dumps(src[k]))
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
    for k in ("scenes", "shows"):
        if not isinstance(lib.get(k), list):
            raise LibraryError(f'the library has no "{k}" array; fix it first')
    if a.cmd == "add-scene":
        return edit_add_scene(lib, read_json_file(a.scene_file))
    if a.cmd == "remove-scene":
        return edit_remove_scene(lib, a.id)
    if a.cmd == "set-inventory":
        return edit_set_inventory(lib, getattr(a, "show", None), read_json_file(a.list_file))
    if a.cmd == "set-modules":
        return edit_set_modules(lib, getattr(a, "show", None), read_json_file(a.list_file))
    if a.cmd == "add-show":
        return edit_add_show(lib, a.id, a.name, a.scene_ids, getattr(a, "copy_from", None))
    if a.cmd == "remove-show":
        return edit_remove_show(lib, a.id)
    raise LibraryError(f"unknown edit {a.cmd}")


# ------------------------------------------------------------- import

MAX_BYTES = 126976      # what the bridge stores at most


def read_import(path):
    """The import document in a file of text: bare JSON, or prose and a ```json fence around it."""
    with open(path, encoding="utf-8") as f:
        text = f.read()
    try:
        return find_import(text)
    except NotFound as e:
        raise LibraryError(f"{path}: {e}") from None


def _key(section, item):
    if not isinstance(item, dict):
        return None
    return item.get({"modules": "channel", "ematches": "length_m"}.get(section, "id"))


def _label(section, item):
    if section == "modules":
        return f"{item.get('type')} on channel {item.get('channel')}"
    if section == "ematches":
        return f"{item.get('length_m')} m"
    if section == "inventory":
        return f"{item.get('id')} (channel {item.get('channel')} cue {item.get('cue')})"
    return str(item.get("id"))


def _covers(m):
    if isinstance(m, dict) and is_int(m.get("channel")):
        return set(module_channels(m))
    return set()


APPLY_ORDER = ("stock", "racks", "ematches", "scenes", "shows", "modules", "positions", "inventory")
PER_SHOW = ("positions", "inventory")


def needs_show(doc, lib=None):
    """Whether an import carries a cue map (inventory, positions or module positions), or modules for one show."""
    if "modules" in doc and (doc.get("show") or any(isinstance(s, dict) and isinstance(s.get("modules"), list)
                                                    for s in (lib or {}).get("shows") or [])):
        return True
    return any(k in doc for k in PER_SHOW) or any(isinstance(m, dict) and "position_id" in m
                                                     for m in doc.get("modules") or [])


def import_show(lib, doc, show=None):
    """(show, created) a cue-map import goes into: show (the --show pick), else the import's "show", matched by
    id then name (any case), else the only show; a library with no shows gets a new "Main show"."""
    want = show or doc.get("show")
    shows = [s for s in lib.get("shows", []) if isinstance(s, dict)]
    if want:
        for s in shows:
            if s.get("id") == want:
                return s, False
        for s in shows:
            if isinstance(s.get("name"), str) and s["name"].strip().lower() == str(want).strip().lower():
                return s, False
        raise LibraryError(f"the import is for show {want!r}, which is not in the library or the import's shows")
    if len(shows) == 1:
        return shows[0], False
    if not shows:
        return {"id": DEFAULT_SHOW_ID, "name": DEFAULT_SHOW_NAME, "scene_ids": []}, True
    raise LibraryError(f"cue maps belong to a show and the library has {len(shows)}: say which (\"show\" in the "
                       "import, or --show)")


def merge_import(lib, doc, mode, show=None):
    """(merged library, report) for an import document applied with mode "add" or "replace"
    (docs/scene-library.md, "Import"). Neither argument is changed. report: {section: dict}, plus
    report["_show"] = the show id the cue map went into (when it has one). The inventory and positions
    sections and the modules' position_id go into one show (see import_show)."""
    assert mode in ("add", "replace")
    out = migrate_cue_maps(json.loads(json.dumps(lib)))
    report = {}
    target = None
    for k in APPLY_ORDER:
        if k not in doc:
            continue
        pasted = json.loads(json.dumps(doc[k]))
        if k in PER_SHOW or (k == "modules" and (show or needs_show(doc, out))):
            if target is None:
                sh, created = import_show(out, doc, show)
                target = sh["id"]
                if created:
                    out["shows"] = list(out.get("shows") or []) + [sh]
        placed = {}
        if k == "modules":
            placed = {m.get("channel"): m["position_id"] for m in pasted if isinstance(m, dict) and "position_id" in m}
            pasted = [{kk: v for kk, v in m.items() if kk != "position_id"} if isinstance(m, dict) else m
                      for m in pasted]
        # modules for a show go into its own list, so no other show changes (with one show the library's is that show's)
        in_show = k in PER_SHOW or (k == "modules" and target is not None and (
            len(out.get("shows") or []) > 1 or isinstance((find_show(out, target) or {}).get("modules"), list)))
        scope = show_view(out, target) if in_show else out
        old = scope.get(k) if isinstance(scope.get(k), list) else []
        r = {"added": [], "updated": [], "unchanged": [], "removed": [], "before": len(old)}
        if mode == "replace":
            old_keys = {_key(k, x) for x in old}
            new_keys = {_key(k, x) for x in pasted}
            for p in pasted:
                (r["updated"] if _key(k, p) in old_keys else r["added"]).append(_label(k, p))
            r["removed"] = [_label(k, x) for x in old if _key(k, x) not in new_keys]
            if k == "shows":     # a show kept by id keeps its own cue map unless the paste carries one
                olds = {_key(k, x): x for x in old}
                for p in pasted:
                    o = olds.get(_key(k, p))
                    if isinstance(o, dict) and isinstance(p, dict):
                        for f in ("inventory", "positions", "module_positions", "modules", "rack_modules", "rack_angles", "wire_slack_m", "rack_gap_m"):
                            if f in o and f not in p:
                                p[f] = o[f]
            items = pasted
        else:
            items = list(old)
            where = {}
            for i, x in enumerate(items):
                where.setdefault(_key(k, x), i)
            mine = set()
            for p in pasted:
                key = _key(k, p)
                mine.add(key)
                if key in where:
                    cur = items[where[key]]
                    merged = {**cur, **p} if isinstance(cur, dict) else p
                    r["updated" if merged != cur else "unchanged"].append(_label(k, p))
                    items[where[key]] = merged
                else:
                    where[key] = len(items)
                    items.append(p)
                    r["added"].append(_label(k, p))
            # Entries from the paste take their place: whatever else sits there goes (after all the updates,
            # so two pasted entries that swap places do not remove each other).
            if k == "inventory":
                taken = {}
                for x in items:
                    if _key(k, x) in mine:
                        taken[(x.get("channel"), x.get("cue"))] = x.get("id")
                keep = []
                for x in items:
                    slot = (x.get("channel"), x.get("cue")) if isinstance(x, dict) else None
                    if _key(k, x) not in mine and slot in taken:
                        r["removed"].append(f"{_label(k, x)}: its cue goes to {taken[slot]}")
                    else:
                        keep.append(x)
                items = keep
            elif k == "modules":
                covered = {}
                for x in items:
                    if _key(k, x) in mine:
                        for c in _covers(x):
                            covered[c] = x
                keep = []
                for x in items:
                    hit = [covered[c] for c in sorted(_covers(x)) if c in covered]
                    if _key(k, x) not in mine and hit:
                        r["removed"].append(f"{_label(k, x)}: overlaps the pasted {_label(k, hit[0])}")
                    else:
                        keep.append(x)
                items = keep
        if in_show:
            scope[k] = items
            out = apply_view(out, target, scope)
        else:
            out[k] = items
        if placed:
            view = show_view(out, target)
            view["modules"] = [dict(m, position_id=placed[m.get("channel")]) if isinstance(m, dict) and
                               m.get("channel") in placed else m for m in view.get("modules") or []]
            out = apply_view(out, target, view)
        r["after"] = len(items)
        report[k] = r
    report = {k: report[k] for k in SECTIONS if k in report}
    if target is not None:
        report["_show"] = target
    return out, report


def describe_report(report, mode):
    lines = []
    if "_show" in report:
        lines.append(f"cue map for show {report['_show']!r}")
    for k, r in report.items():
        if k == "_show":
            continue
        if mode == "replace":
            head = (f"{k}: replace all {r['before']} with {r['after']} ({len(r['updated'])} with an id already "
                    f"there, {len(r['added'])} new, {len(r['removed'])} dropped)")
            if k == "modules":
                head = head.replace("with an id", "on a channel")
            lines.append(head)
            if r["removed"]:
                lines.append("    dropped: " + ", ".join(r["removed"]))
            continue
        parts = [f"{len(r['added'])} added", f"{len(r['updated'])} updated"]
        if r["unchanged"]:
            parts.append(f"{len(r['unchanged'])} unchanged")
        if r["removed"]:
            parts.append(f"{len(r['removed'])} removed")
        lines.append(f"{k}: " + ", ".join(parts) + f" ({r['before']} -> {r['after']})")
        if r["updated"]:
            lines.append("    updated: " + ", ".join(r["updated"]))
        for x in r["removed"]:
            lines.append(f"    removed: {x}")
    return lines


def do_import(a, say):
    doc = read_import(a.import_file)
    if read_export(doc) is not None:
        return do_import_export(a, doc, say)
    if getattr(a, "overwrite", None) or getattr(a, "whole", False):
        raise LibraryError("--overwrite and --whole are for export files; this is an import document")
    if not (a.add or a.replace):
        raise LibraryError("an import document needs --add or --replace")
    errs, warns = validate(doc, partial=True)
    if errs:
        raise LibraryError(f"{a.import_file}: {len(errs)} error(s) in the import:\n" +
                           "\n".join(f"  {e}" for e in errs))
    mode = "add" if a.add else "replace"
    if a.file:
        lib, rev, target = read_json_file(a.file), None, a.file
    else:
        data, rev = fetch(a.host)
        lib, target = parse(data, "the bridge's library"), f"the bridge's library (rev {rev})"
    for k in ("scenes", "shows"):
        if not isinstance(lib.get(k), list):
            raise LibraryError(f'{target} has no "{k}" array; fix it first')
    merged, report = merge_import(lib, doc, mode, getattr(a, "show", None))
    src = f" from {doc['source']!r}" if isinstance(doc.get("source"), str) else ""
    say(f"{a.import_file}{src}: " + ", ".join(f"{len(doc[k])} {k}" for k in report if k != "_show") +
        f"; {'Add items' if a.add else 'Replace with'} into {target}")
    for line in describe_report(report, mode):
        say(f"  {line}")
    for w in warns:
        say(f"  in the import: {w}")
    errs, warns = validate(merged)
    for w in warns:
        say(f"  warning: {w}")
    if errs:
        raise LibraryError(f"the library after the import would have {len(errs)} error(s); nothing was "
                           "written:\n" + "\n".join(f"  {e}" for e in errs))
    body = encode(merged)
    if len(body) > MAX_BYTES:
        raise LibraryError(f"the library after the import would be {len(body)} bytes; the bridge stores at most "
                           f"{MAX_BYTES}. Nothing was written.")
    if not a.yes:
        say(f"dry run, nothing written ({len(body)} bytes after). Run again with --yes to apply.")
        return merged
    if a.file:
        with open(a.file, "w", encoding="utf-8") as f:
            f.write(json.dumps(merged, indent=2, ensure_ascii=False) + "\n")
        say(f"written to {a.file}")
    else:
        new = store(a.host, body, rev)
        say(f"imported: rev {rev} -> {new}, {len(body)} bytes")
    return merged


def stock_lines(lib, show=None):
    """Stock with used / fired / left. Every show fires for real and uses up what is on its cues, and an archived
    show claims nothing, so left = owned - fired - the pieces on cues in all shows that are not archived. With
    SHOW, used is that show's; left still counts every show."""
    lib = migrate_cue_maps(lib)
    rows_by = stock_usage_by_show(lib)
    if not rows_by:
        return ["no stock"]
    arch_by = stock_usage_by_show(lib, archived=True)
    sh = find_show(lib, show) if show else None
    single = stock_usage(show_view(lib, sh["id"])) if sh else None
    w = max(len(str(s.get("id"))) for s, _, _ in rows_by)
    out = [f"{'id':<{w}}  {'qty':>4} {'used':>4} {'left':>4} {'fired':>5}  name"]
    tq = tu = tl = tf = 0
    for i, (s, uses, total) in enumerate(rows_by):
        q = stock_units(s)
        fired = stock_fired(s)
        used = single[i][1] if single else total
        left = q - fired - total
        tq, tu, tl, tf = tq + q, tu + used, tl + max(left, 0), tf + fired
        packs = f"{stock_qty(s)} packs of {stock_per_pack(s)}" if stock_per_pack(s) > 1 else None
        extra = ", ".join(str(x) for x in (s.get("category"), packs,
                                           f"{s['shots']} shot{'' if s['shots'] == 1 else 's'}" if "shots" in s else None,
                                           f"{s['duration_s']} s" if "duration_s" in s else None,
                                           f"{s['calibre_mm']} mm" if "calibre_mm" in s else None) if x)
        shown = [(x, n) for x, n in uses if not sh or x.get("id") != sh.get("id")]
        by = "" if not shown else "  {" + ("also " if sh else "") + ", ".join(f"{x.get('id')}: {n}" for x, n in shown) + "}"
        if sh and is_archived(sh):
            used = next((n for x, n in arch_by[i][1] if x.get("id") == sh.get("id")), 0)
        claims = " + ".join(f"{x.get('name', x.get('id'))} {n}" for x, n in uses)
        flag = ("  (over by " + str(-left) + ": " + (f"{claims}, " if claims else "") + f"you own {q}"
                + (f", {fired} fired" if fired else "") + ")") if left < 0 else ""
        arch = arch_by[i][1]
        note = ("  (archived, not counted: " + ", ".join(f"{x.get('id')}: {n}" for x, n in arch) + ")") if arch else ""
        out.append(f"{str(s.get('id')):<{w}}  {q:>4} {used:>4} {left:>4} {fired:>5}  {s.get('name')}"
                   + (f"  [{extra}]" if extra else "") + by + flag + note)
    fired_txt = f", {tf} fired" if tf else ""
    if sh:
        out.append(f"{len(rows_by)} items, {tq} pieces{fired_txt}, {tu} on cues in show {sh.get('id')!r}"
                   + (" (archived: claims nothing)" if is_archived(sh) else "")
                   + "; left counts the cues of every show that is not archived")
    else:
        out.append(f"{len(rows_by)} items, {tq} pieces{fired_txt}, {tu} on cues in all shows, {tl} left (every show "
                   "uses up what is on its cues; left is what is not fired and no show has claimed; archived shows "
                   "claim nothing)")
    ids = {s.get("id") for s, _, _ in rows_by}
    for x in lib.get("shows") or []:
        if not isinstance(x, dict) or (sh and x is not sh and x.get("id") != sh.get("id")):
            continue
        for e in x.get("inventory") or []:
            if isinstance(e, dict) and "stock_id" in e and e["stock_id"] not in ids:
                out.append(f"show {x.get('id')!r} inventory {e.get('id')} (channel {e.get('channel')} cue "
                           f"{e.get('cue')}): stock_id {e['stock_id']!r} is not in the stock")
    return out


# ------------------------------------------------------------- export files
# The same format and merge rules as the app (app/src/library/exportDoc.ts, docs/scene-library.md "Export
# files"): a library document with a small header; nothing is overwritten unless asked.

EXPORT_VERSION = 1
HEADER_KEYS = ("cobra_export", "kind", "exported", "app_version", "source_rev", "show_name")
COPY_SUFFIX = "(imported)"
EXPORT_SECTIONS = ("shows", "scenes", "stock", "modules", "racks", "ematches")


def _stable(x):
    return json.dumps(x, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def _same(a, b):
    return _stable(a) == _stable(b)


def _norm(v):
    return v.strip().lower() if isinstance(v, str) else ""


def today_iso():
    import datetime
    return datetime.date.today().isoformat()


def export_header(kind, rev, date=None):
    return {"cobra_export": EXPORT_VERSION, "kind": kind, "exported": date or today_iso(),
            "app_version": "tools/scenes.py", "source_rev": rev}


def _tubes(entry):
    """An inventory entry's tubes that are objects."""
    return [t for t in entry.get("tubes") or [] if isinstance(t, dict)] if isinstance(entry.get("tubes"), list) else []


def export_show(lib, show, rev=None, date=None):
    """One show and everything needed to recreate it elsewhere: the show (cue map, positions, module positions,
    archived / fired fields), its scenes, the stock items its cues use (whole), the planned modules and the racks it needs."""
    lib = migrate_cue_maps(lib)
    sh = find_show(lib, show)
    ids = list(dict.fromkeys(x for x in sh.get("scene_ids", []) if isinstance(x, str)))
    scenes = [s for i in ids for s in lib.get("scenes", []) if isinstance(s, dict) and s.get("id") == i]
    used = {e.get("stock_id") for e in sh.get("inventory") or [] if isinstance(e, dict)}
    stock = [s for s in lib.get("stock") or [] if isinstance(s, dict) and s.get("id") in used]
    chans = {e.get("channel") for e in sh.get("inventory") or [] if isinstance(e, dict)}
    chans |= {m.get("channel") for m in sh.get("module_positions") or [] if isinstance(m, dict)}
    chans |= {e.get("channel") for s in scenes for e in s.get("events", []) if isinstance(e, dict)}
    # a show with its own module list carries it
    shared = [] if isinstance(sh.get("modules"), list) else lib.get("modules") or []
    modules = [m for m in shared if isinstance(m, dict) and is_int(m.get("channel"))
               and any(c in chans for c in module_channels(m))]
    doc = export_header("show", rev, date)
    doc.update({"show_name": sh.get("name"), "v": 1, "stock": stock, "modules": modules, "scenes": scenes,
                "shows": [sh], "inventory": []})
    rack_ids = {t.get("rack_id") for e in sh.get("inventory") or [] if isinstance(e, dict) for t in _tubes(e)}
    rack_ids |= {m.get("rack_id") for k in ("rack_modules", "rack_angles") for m in sh.get(k) or [] if isinstance(m, dict)}
    racks = [r for r in lib.get("racks") or [] if isinstance(r, dict) and r.get("id") in rack_ids]
    if racks:
        doc["racks"] = racks
    return json.loads(json.dumps(doc))


def export_library(lib, rev=None, date=None):
    body = {k: v for k, v in migrate_cue_maps(lib).items() if k not in HEADER_KEYS}
    doc = export_header("library", rev, date)
    doc.update(body)
    doc["v"] = 1
    return json.loads(json.dumps(doc))


def export_file_name(kind, name=None, date=None):
    import re
    import unicodedata
    date = date or today_iso()
    slug = unicodedata.normalize("NFKD", (name or "").lower())
    slug = re.sub(r"[^a-z0-9]+", "-", slug).strip("-")[:40]
    return f"cobra-show-{slug or 'show'}-{date}.json" if kind == "show" else f"cobra-library-{date}.json"


def read_export(obj):
    """(kind, header dict, library) for an export file's object; None when it is not an export file."""
    if not isinstance(obj, dict) or "cobra_export" not in obj:
        return None
    if obj["cobra_export"] != EXPORT_VERSION:
        raise LibraryError(f"export version {obj['cobra_export']!r}; this tool reads version {EXPORT_VERSION}")
    if obj.get("kind") not in ("show", "library"):
        raise LibraryError(f"export kind {obj.get('kind')!r} is not \"show\" or \"library\"")
    for k in ("scenes", "shows"):
        if not isinstance(obj.get(k), list):
            raise LibraryError(f'the export file has no "{k}" list')
    if obj["kind"] == "show" and len(obj["shows"]) != 1:
        raise LibraryError("a show export should hold exactly one show")
    body = {k: v for k, v in obj.items() if k not in HEADER_KEYS}
    body.setdefault("inventory", [])
    return obj["kind"], {k: obj.get(k) for k in HEADER_KEYS if k in obj}, migrate_cue_maps(body)


def _free_name(name, taken):
    used = {_norm(t) for t in taken}
    n = 1
    while True:
        c = f"{name} {COPY_SUFFIX if n == 1 else f'(imported {n})'}"
        if _norm(c) not in used:
            return c
        n += 1


def _free_id(prefix, taken):
    while True:
        c = f"{prefix}-{os.urandom(5).hex()}"
        if c not in taken:
            return c


def _mod_name(m):
    return " ".join(str(x) for x in (f"Ch {m.get('channel')}", m.get("type"), m.get("name")) if x not in (None, ""))


def merge_export(lib, src, replace=()):
    """(merged library, items) for an export file's library `src` imported into `lib`. items: [dict(section, key,
    name, status: new|same|differs, action: add|skip|keep|copy|replace, existing, copy_name)]. Neither argument
    is changed. `replace`: keys ("shows:<id>", "scenes:<id>", "stock:<id>", "modules:<channel>",
    "racks:<id>") to replace."""
    replace = set(replace)
    out = json.loads(json.dumps(migrate_cue_maps(lib)))
    src = json.loads(json.dumps(src))
    items, stock_map, scene_map, rack_map = [], {}, {}, {}

    def item(section, key, name, status, action, **kw):
        items.append(dict(section=section, key=key, name=name, status=status, action=action, **kw))

    def defn(x):   # a stock item without its owned and fired counts
        return {k: v for k, v in x.items() if k not in ("qty", "fired")}

    def no_id(x):
        return {k: v for k, v in x.items() if k != "id"}

    for s in src.get("stock") or []:
        stock = out.setdefault("stock", [])
        key = f"stock:{s.get('id')}"
        by_id = next((x for x in stock if x.get("id") == s.get("id")), None)
        by_name = None if by_id else next((x for x in stock if _norm(x.get("name")) == _norm(s.get("name"))
                                            and _same(no_id(defn(x)), no_id(defn(s)))), None)
        if by_id and _same(defn(by_id), defn(s)):
            item("stock", key, s.get("name"), "same", "skip")
            stock_map[s["id"]] = by_id["id"]
        elif by_name:
            item("stock", key, s.get("name"), "same", "skip", existing=by_name.get("name"))
            stock_map[s["id"]] = by_name["id"]
        elif by_id:
            take = key in replace
            item("stock", key, s.get("name"), "differs", "replace" if take else "keep", existing=by_id.get("name"))
            stock_map[s["id"]] = by_id["id"]
            if take:
                nxt = defn(s)
                for k in ("qty", "fired"):
                    if k in by_id:
                        nxt[k] = by_id[k]
                stock[stock.index(by_id)] = nxt
        else:
            item("stock", key, s.get("name"), "new", "add")
            stock_map[s["id"]] = s["id"]
            stock.append(s)

    for m in src.get("modules") or []:
        if not is_int(m.get("channel")):
            continue
        mods = out.setdefault("modules", [])
        key = f"modules:{m['channel']}"
        covers = set(module_channels(m))
        over = [x for x in mods if is_int(x.get("channel")) and covers & set(module_channels(x))]
        same = next((x for x in mods if x.get("channel") == m["channel"]), None)
        if same is not None and _same(same, m) and len(over) == 1:
            item("modules", key, _mod_name(m), "same", "skip")
        elif not over:
            item("modules", key, _mod_name(m), "new", "add")
            mods.append(m)
        else:
            take = key in replace
            item("modules", key, _mod_name(m), "differs", "replace" if take else "keep",
                 existing=", ".join(_mod_name(x) for x in over))
            if take:
                at = mods.index(over[0])
                rest = [x for x in mods if not any(x is o for o in over)]
                rest.insert(min(at, len(rest)), m)
                out["modules"] = rest

    for r in src.get("racks") or []:
        racks = out.setdefault("racks", [])
        key = f"racks:{r.get('id')}"
        match = next((x for x in racks if x.get("id") == r.get("id")), None) or \
            next((x for x in racks if _norm(x.get("name")) == _norm(r.get("name"))), None)
        rack_map[r["id"]] = match["id"] if match else r["id"]
        if match is None:
            item("racks", key, r.get("name"), "new", "add")
            racks.append(r)
        elif _same(no_id(match), no_id(r)):
            item("racks", key, r.get("name"), "same", "skip", existing=match.get("name"))
        else:
            take = key in replace
            item("racks", key, r.get("name"), "differs", "replace" if take else "keep", existing=match.get("name"))
            if take:
                racks[racks.index(match)] = dict(r, id=match["id"])

    for e in src.get("ematches") or []:    # lengths not listed here are added; the counts here never change
        have = any(x.get("length_m") == e.get("length_m") for x in out.get("ematches") or [])
        item("ematches", f"ematches:{e.get('length_m')}", _label("ematches", e), "same" if have else "new",
             "skip" if have else "add")
        if not have:
            out.setdefault("ematches", []).append(e)

    def rack_to(x):
        return dict(x, rack_id=rack_map[x["rack_id"]]) if isinstance(x, dict) and x.get("rack_id") in rack_map else x

    def place(section, inc, prefix, id_map):
        lst = out.setdefault(section, [])
        key = f"{section}:{inc.get('id')}"
        by_id = next((x for x in lst if x.get("id") == inc.get("id")), None)
        by_name = None if by_id else next((x for x in lst if _norm(x.get("name")) == _norm(inc.get("name"))), None)
        match = by_id or by_name
        if match is None:
            item(section, key, inc.get("name"), "new", "add")
            if id_map is not None:
                id_map[inc["id"]] = inc["id"]
            lst.append(inc)
            return
        if _same(by_id, inc) if by_id else _same(no_id(match), no_id(inc)):
            item(section, key, inc.get("name"), "same", "skip", existing=match.get("name"))
            if id_map is not None:
                id_map[inc["id"]] = match["id"]
            return
        if key in replace:
            item(section, key, inc.get("name"), "differs", "replace", existing=match.get("name"))
            if id_map is not None:
                id_map[inc["id"]] = match["id"]
            lst[lst.index(match)] = dict(inc, id=match["id"])
            return
        new_id = _free_id(prefix, {x.get("id") for x in lst}) if by_id else inc["id"]
        name = _free_name(inc.get("name", ""), [x.get("name") for x in lst])
        item(section, key, inc.get("name"), "differs", "copy", existing=match.get("name"), copy_name=name)
        if id_map is not None:
            id_map[inc["id"]] = new_id
        lst.append(dict(inc, id=new_id, name=name))

    for sc in src.get("scenes") or []:
        place("scenes", sc, "sc", scene_map)
    for sh in src.get("shows") or []:
        sh = dict(sh, scene_ids=[scene_map.get(i, i) for i in sh.get("scene_ids", [])])
        if isinstance(sh.get("inventory"), list):
            sh["inventory"] = [dict(e, stock_id=stock_map[e["stock_id"]]) if isinstance(e, dict) and
                               e.get("stock_id") in stock_map else e for e in sh["inventory"]]
            sh["inventory"] = [dict(e, tubes=[rack_to(t) for t in _tubes(e)]) if isinstance(e, dict) and _tubes(e)
                               else e for e in sh["inventory"]]
        for k in ("rack_modules", "rack_angles"):
            if isinstance(sh.get(k), list):
                sh[k] = [rack_to(m) for m in sh[k]]
        place("shows", sh, "sh", None)
    return out, items


def describe_export_items(items):
    """Preview lines, per section: what happens to each item that is not already here."""
    lines = []
    words = {"add": "added", "copy": "added as a copy", "replace": "replaced", "keep": "kept as it is here",
             "skip": "already here"}
    for sec in EXPORT_SECTIONS:
        its = [i for i in items if i["section"] == sec]
        if not its:
            continue
        counts = {}
        for i in its:
            counts[words[i["action"]]] = counts.get(words[i["action"]], 0) + 1
        lines.append(f"{sec}: " + ", ".join(f"{n} {w}" for w, n in counts.items()))
        for i in its:
            if i["action"] == "add":
                lines.append(f"    + {i['name']}")
            elif i["action"] == "copy":
                lines.append(f"    + {i['name']}: different from {i['existing']!r} here, added as {i['copy_name']!r}"
                             f"  (--overwrite {i['key']} to replace it instead)")
            elif i["action"] == "keep":
                lines.append(f"    = {i['name']}: different from {i['existing']!r} here, yours kept"
                             f"  (--overwrite {i['key']} to take the file's" +
                             (", keeping your qty and fired)" if sec == "stock" else ")"))
            elif i["action"] == "replace":
                lines.append(f"    ! {i['name']}: replaces {i['existing']!r}" +
                             (" (your qty and fired kept)" if sec == "stock" else ""))
    return lines


def do_import_export(a, obj, say):
    kind, head, src = read_export(obj)
    if getattr(a, "add", False) or getattr(a, "replace", False) or getattr(a, "show", None):
        raise LibraryError("an export file is imported without --add, --replace or --show (see --overwrite, --whole)")
    errs, _ = validate(src)
    if errs:
        raise LibraryError(f"{a.import_file}: {len(errs)} error(s) in the export file:\n" +
                           "\n".join(f"  {e}" for e in errs))
    if a.file:
        lib, rev, target = read_json_file(a.file), None, a.file
    else:
        data, rev = fetch(a.host)
        lib, target = parse(data, "the bridge's library"), f"the bridge's library (rev {rev})"
    what = f"show {head.get('show_name')!r}" if kind == "show" else "a whole library"
    say(f"{a.import_file}: {what}, exported {head.get('exported')} by {head.get('app_version')}: "
        f"{len(src.get('shows', []))} shows, {len(src.get('scenes', []))} scenes, {len(src.get('stock') or [])} stock "
        f"items, {len(src.get('modules') or [])} modules; into {target}")
    whole, overwrite = getattr(a, "whole", False), getattr(a, "overwrite", None) or ()
    if whole:
        if kind != "library":
            raise LibraryError("--whole takes a library export, not a show")
        merged = src
        say("  replace the whole library with the file's (anything not in the file is gone)")
    else:
        merged, items = merge_export(lib, src, overwrite)
        unknown = set(overwrite) - {i["key"] for i in items if i["status"] == "differs"}
        if unknown:
            raise LibraryError("--overwrite " + ", ".join(sorted(unknown)) + ": not an item that differs here")
        for line in describe_export_items(items):
            say(f"  {line}")
        if all(i["action"] in ("skip", "keep") for i in items) and _same(merged, migrate_cue_maps(lib)):
            say("nothing to import: everything in the file is already here")
            return merged
    had = set(validate(migrate_cue_maps(lib))[1])
    errs, warns = validate(merged)
    for w in warns:
        if w not in had:
            say(f"  warning: {w}")
    if errs:
        raise LibraryError(f"the library after the import would have {len(errs)} error(s); nothing was "
                           "written:\n" + "\n".join(f"  {e}" for e in errs))
    body = encode(merged)
    if len(body) > MAX_BYTES:
        raise LibraryError(f"the library after the import would be {len(body)} bytes; the bridge stores at most "
                           f"{MAX_BYTES}. Nothing was written.")
    if not a.yes:
        say(f"dry run, nothing written ({len(body)} bytes after). Run again with --yes to apply.")
        return merged
    if a.file:
        with open(a.file, "w", encoding="utf-8") as f:
            f.write(json.dumps(merged, indent=2, ensure_ascii=False) + "\n")
        say(f"written to {a.file}")
    else:
        new = store(a.host, body, rev)
        say(f"imported: rev {rev} -> {new}, {len(body)} bytes")
    return merged


def do_export(a, say):
    if a.file:
        lib, rev = read_json_file(a.file), None
    else:
        data, rev = fetch(a.host)
        lib = parse(data, "the bridge's library")
    if a.all:
        doc = export_library(lib, rev)
    elif a.show:
        doc = export_show(lib, a.show, rev)
    else:
        raise LibraryError("say which show to export, or --all")
    text = json.dumps(doc, indent=2, ensure_ascii=False) + "\n"
    out = a.o or export_file_name(doc["kind"], doc.get("show_name"))
    with open(out, "w", encoding="utf-8") as f:
        f.write(text)
    say(f"{doc['kind']} export: {len(doc.get('shows', []))} shows, {len(doc.get('scenes', []))} scenes, "
        f"{len(doc.get('stock') or [])} stock items, {len(doc.get('modules') or [])} modules -> {out}")
    return doc


# ------------------------------------------------------------------ run

EDITS =("add-scene", "remove-scene", "set-inventory", "set-modules", "add-show", "remove-show")


def load(a):
    """The library for csv/send: from --file, else from the bridge."""
    if getattr(a, "file", None):
        return migrate_cue_maps(read_json_file(a.file))
    data, _ = fetch(a.host)
    return migrate_cue_maps(parse(data, "the bridge's library"))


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
        with open(a.lib_file, "rb") as f:
            raw = f.read()
        try:
            lib = json.loads(raw)
        except ValueError:   # maybe pasted text around an import document
            lib = read_import(a.lib_file)
        if is_import(lib):
            errs, warns = validate(lib, partial=True)
            for w in warns:
                say(f"  warning: {w}")
            if errs:
                raise LibraryError(f"{a.lib_file}: {len(errs)} error(s):\n" + "\n".join(f"  {e}" for e in errs))
            say(f"{a.lib_file}: valid import document with " +
                ", ".join(f"{len(lib[k])} {k}" for k in SECTIONS if k in lib))
        else:
            checked(lib, say, a.lib_file)
            m = migrate_cue_maps(lib)
            n = {k: len(m[k]) for k in ("scenes", "shows")}
            n["inventory"] = sum(len(sh.get("inventory") or []) for sh in m["shows"] if isinstance(sh, dict))
            say(f"{a.lib_file}: valid ({len(lib.get('stock', []))} stock items, {len(lib.get('modules', []))} "
                f"modules, {n['inventory']} cue entries across the shows, {n['scenes']} scenes, {n['shows']} shows; "
                f"{len(encode(lib))} bytes compact)")
    elif a.cmd == "import":
        do_import(a, say)
    elif a.cmd == "export":
        do_export(a, say)
    elif a.cmd == "stock":
        for line in stock_lines(load(a), getattr(a, "show", None)):
            say(line)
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
            lib = migrate_cue_maps(read_json_file(a.file))
            msg = apply_edit(a, lib)
            checked(lib, say, a.file)
            with open(a.file, "w", encoding="utf-8") as f:
                f.write(json.dumps(lib, indent=2, ensure_ascii=False) + "\n")
            say(f"{a.file}: {msg}")
        else:
            data, rev = fetch(host)
            lib = migrate_cue_maps(parse(data, "the bridge's library"))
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
    checks = [0]

    def check(cond, what):
        checks[0] += 1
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
    check("\r\n0,STEP,,0,,Finale\r\n" in ev, "header with no trigger channel: written as 0")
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
    check(not errs and any("channel 5 cue 1 is not in the cue map of show 'Bench test'" in w for w in warns),
          f"inventory warning {warns}")
    # ---- one cue map per show: an old library's global inventory is copied into every show
    inv0 = lib0["shows"][1]["inventory"]  # examples/library.json: both shows hold the same cue map
    check(lib0["inventory"] == [] and inv0 and lib0["shows"][0]["inventory"] == inv0, "example is per show")
    legacy = json.loads(json.dumps(lib0))
    legacy["inventory"] = json.loads(json.dumps(inv0))
    for sh in legacy["shows"]:
        sh.pop("inventory", None)
    mg = migrate_cue_maps(legacy)
    check(mg == lib0, "migration copies the old inventory into every show (gives examples/library.json)")
    check(migrate_cue_maps(mg) == mg and not validate(mg)[0] and not validate(mg)[1], "migrated: stable and valid")
    old = {"v": 1, "inventory": [inv0[0]], "positions": [{"id": "p", "name": "P", "x_m": 0}],
           "modules": [{"channel": 0, "type": "18M", "position_id": "p"}], "scenes": [], "shows": []}
    mg2 = migrate_cue_maps(old)
    check(mg2["shows"] == [{"id": "main", "name": "Main show", "scene_ids": [], "inventory": [inv0[0]],
                            "positions": [{"id": "p", "name": "P", "x_m": 0}],
                            "module_positions": [{"channel": 0, "position_id": "p"}]}] and
          mg2["modules"] == [{"channel": 0, "type": "18M"}] and "positions" not in mg2, f"default show {mg2}")
    check(show_view(mg2, "main")["modules"][0]["position_id"] == "p" and
          apply_view(mg2, "main", show_view(mg2, "main")) == mg2, "show view round trip")
    two = json.loads(json.dumps(mg))
    two["shows"][1]["inventory"][2]["name"] = "Only in evening"
    two["shows"][0]["scene_ids"].append("finale")
    check("0,3,Only in evening" in show_csv(two, "evening").decode() and
          "0,3,Gold willow 50mm" in show_csv(two, "bench").decode(), "CSV descriptions come from the show's own cue map")

    def bad(mutate, needle):
        lib = json.loads(json.dumps(legacy))  # an old file (global inventory): still validated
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
    check(show_csv(lib, "bench").startswith(b"0,AUTO-FIRE,,0,,BridgeTest\r\n"), "header with absent fields: 0, return = trigger")
    check(validate(dict(EMPTY))[0] == [], "empty document valid")

    # ---- stock
    def with_stock(lib):
        lib["stock"] = [{"id": "cake25", "name": "25 shot cake", "qty": 2, "category": "cake", "shots": 25,
                         "duration_s": 18, "calibre_mm": 30, "supplier": "S", "sku": "C-25", "price": 9.5},
                        {"id": "salute", "name": "Salute"}]
        lib["inventory"][7]["stock_id"] = "cake25"
        return lib

    lib = with_stock(json.loads(json.dumps(legacy)))
    errs, warns = validate(lib)
    check(not errs and not warns, f"stock valid: {errs} {warns}")
    check(show_csv(lib, "evening") == show_csv(lib0, "evening"), "stock does not change the CSV")
    check([(s["id"], u, left) for s, u, left in stock_usage(lib)] == [("cake25", 1, 1), ("salute", 0, 1)],
          "used / left (qty absent = 1)")

    def bad_stock(mutate, needle):
        bad(lambda l: mutate(with_stock(l)), needle)

    bad_stock(lambda l: l["stock"].append({"id": "cake25", "name": "x"}), "stock id 'cake25' is used twice")
    bad_stock(lambda l: l["stock"].append({"id": "", "name": "x"}), "stock[2].id: missing")
    bad_stock(lambda l: l["stock"].append({"id": "x"}), "stock 'x'.name: missing")
    bad_stock(lambda l: l["stock"][0].update(name="Gold, red"), "a comma")
    for k in ("category", "supplier", "sku", "notes"):
        bad_stock(lambda l, k=k: l["stock"][0].update({k: 'a "b"'}), f"stock 'cake25'.{k}")
    bad_stock(lambda l: l["stock"][0].update(qty=-1), "qty: -1")
    bad_stock(lambda l: l["stock"][0].update(qty=1.5), "qty: 1.5")
    bad_stock(lambda l: l["stock"][0].update(shots=0), "shots: 0")
    bad_stock(lambda l: l["stock"][0].update(calibre_mm=0), "calibre_mm: 0")
    bad_stock(lambda l: l["stock"][0].update(duration_s=-2), "duration_s: -2")
    bad_stock(lambda l: l.update(stock={}), '"stock": not an array')
    bad_stock(lambda l: l["inventory"][0].update(stock_id=5), "stock_id: 5")
    lib = with_stock(json.loads(json.dumps(legacy)))
    lib["stock"][0]["qty"] = 0
    lib["inventory"][0]["stock_id"] = "nope"
    errs, warns = validate(lib)
    check(not errs and any("'nope' is not in the stock" in w for w in warns) and
          any("stock 'cake25': the cue map uses 1 but qty is 0" in w for w in warns), f"stock warnings {warns}")
    lines = stock_lines(lib)
    # the legacy cue map is read as a copy in each of the two shows: both use it up
    check(lines[1].split()[:4] == ["cake25", "0", "2", "-2"] and
          "(over by 2: Bench test 1 + Evening show 1, you own 0)" in lines[1] and
          "'nope' is not in the stock" in lines[-1], f"stock listing {lines}")
    check(stock_lines(lib0) == ["no stock"], "stock listing, none")
    packs = with_stock(json.loads(json.dumps(legacy)))
    packs["stock"][1].update(qty=2, per_pack=6)
    lines = stock_lines(packs)
    check(lines[2].split()[:4] == ["salute", "12", "0", "12"] and "2 packs of 6" in lines[2] and
          "14 pieces, 2 on cues in all shows, 12 left" in lines[-1], f"stock listing counts pieces per pack {lines}")
    errs, warns = validate(packs)
    check(not errs and not warns, f"per_pack valid {errs} {warns}")
    # across shows: every show uses up what is on its cues, so left = owned - all shows together
    per = migrate_cue_maps(with_stock(json.loads(json.dumps(legacy))))
    per["stock"][0]["qty"] = 2
    per["shows"][0]["inventory"][7]["stock_id"] = "cake25"   # bench uses one (evening already does)
    rows = stock_usage_by_show(per)
    check([(x["id"], n) for x, n in rows[0][1]] == [("bench", 1), ("evening", 1)] and rows[0][2] == 2,
          f"stock per show {rows[0]}")
    check(not any("cake25" in w for w in validate(per)[1]), "two shows share two exactly: not over")
    lines = stock_lines(per)
    check(lines[1].split()[:4] == ["cake25", "2", "2", "0"] and "{bench: 1, evening: 1}" in lines[1] and
          "over by" not in lines[1], f"shared exactly, none left {lines}")
    check(lines[2].split()[:4] == ["salute", "1", "0", "1"] and "{" not in lines[2], f"used by no show {lines}")
    lines = stock_lines(per, "bench")
    check(lines[1].split()[:4] == ["cake25", "2", "1", "0"] and "{also evening: 1}" in lines[1] and
          "on cues in show 'bench'" in lines[-1], f"stock --show: used in the show, left over every show {lines}")
    per["stock"][0]["qty"] = 3
    check(stock_lines(per)[1].split()[:4] == ["cake25", "3", "2", "1"], "under: some left")
    per["stock"][0]["qty"] = 1
    per["shows"][1]["inventory"][0]["stock_id"] = "cake25"
    check(validate(per)[1] == ["stock 'cake25' is over by 2: Bench test 1 + Evening show 2, you own 1"],
          f"over: named with each show {validate(per)[1]}")
    lines = stock_lines(per)
    check(lines[1].split()[:4] == ["cake25", "1", "3", "-2"] and
          "(over by 2: Bench test 1 + Evening show 2, you own 1)" in lines[1], f"over listing {lines}")
    # qty on a cue: several pieces of one stock item on one cue; used is the sum of qty, not the count of cues
    multi = migrate_cue_maps(with_stock(json.loads(json.dumps(legacy))))
    multi["stock"][1].update(qty=2, per_pack=6, category="shell")            # 12 shells
    ev = multi["shows"][1]["inventory"]
    ev[0].update(stock_id="salute", qty=4)
    ev[1].update(stock_id="salute")                                           # qty absent = 1
    ev[2].update(stock_id="salute", qty=4, shells=9)                          # a stray field is ignored
    check([(s["id"], u, left) for s, u, left in stock_usage(show_view(multi, "evening"))][1] == ("salute", 9, 3),
          "used = sum of qty (4 + 1 + 4)")
    errs, warns = validate(multi)
    check(not errs and not any("salute" in w for w in warns), f"qty on a cue valid {errs} {warns}")
    lines = stock_lines(multi)
    check(lines[2].split()[:4] == ["salute", "12", "9", "3"] and "{evening: 9}" in lines[2], f"stock listing qty {lines}")
    check(stock_lines(multi, "evening")[2].split()[:4] == ["salute", "12", "9", "3"], "stock --show sums qty")
    both = json.loads(json.dumps(multi))
    both["shows"][0]["inventory"][8].update(stock_id="salute", qty=3)       # bench: 3 more shells on one cue
    lines = stock_lines(both)
    check(lines[2].split()[:4] == ["salute", "12", "12", "0"] and "{bench: 3, evening: 9}" in lines[2] and
          not any("salute" in w for w in validate(both)[1]), f"qty across two shows: 3 + 9 of 12, none left {lines}")
    ev[2]["qty"] = 8                                                          # 13 > 12
    check(any("stock 'salute' is over by 1: Evening show 13, you own 12 (2 x 6)" == w
              for w in validate(multi)[1]), f"over-stock warning sums qty {validate(multi)[1]}")
    for v in (0, -1, 1.5, "4", True, None):
        m2 = json.loads(json.dumps(multi))
        m2["shows"][1]["inventory"][0]["qty"] = v
        check(any(".qty: " in e and "is not a whole number >= 1" in e for e in validate(m2)[0]), f"cue qty {v!r} refused")
    check(not validate({"v": 1, "inventory": [{"id": "i", "channel": 0, "cue": 1, "name": "x", "qty": 3}]},
                       partial=True)[0], "cue qty in an import")
    check(validate({"v": 1, "inventory": [{"id": "i", "channel": 0, "cue": 1, "name": "x", "qty": 0}]},
                   partial=True)[0], "cue qty 0 in an import refused")

    # ---- import documents: finding one in pasted text, and partial validation
    doc = {"v": 1, "stock": [{"id": "a", "name": "A"}]}
    j = json.dumps(doc)
    check(find_import(j) == doc, "bare JSON")
    check(find_import(f"Here you go:\n```json\n{j}\n```\nDone {{really}}.") == doc, "fenced, prose")
    check(find_import('An {aside} and {"x": {"v": 1}} then ' + j) == doc, "skips other objects, not nested")
    check(find_import('{"v": 2} {"v": true} ' + j) == doc, "v must be exactly 1")
    for t, needle in (("no json here", "no JSON object"), ('```json\n{"v": 1, "stock": [1,]}\n```', "does not parse")):
        try:
            find_import(t)
            check(False, f"found an import in {t!r}")
        except NotFound as e:
            check(needle in str(e), f"NotFound {e}")
    check(is_import(doc) and is_import({"v": 1, "kind": IMPORT_KIND, "inventory": [], "scenes": [], "shows": []})
          and not is_import(lib0), "is_import")
    errs, warns = validate({"v": 1, "shows": [{"id": "s", "name": "S", "scene_ids": ["finale"]}],
                            "inventory": [{"id": "i", "channel": 0, "cue": 1, "name": "x", "stock_id": "elsewhere"}]},
                           partial=True)
    check(not errs and any("'finale' is not in this import" in w for w in warns) and
          not any("stock" in w for w in warns), f"partial: references left to the merge {errs} {warns}")
    check("none of the sections" in validate({"v": 1, "kind": IMPORT_KIND}, partial=True)[0][0], "empty import")
    check(any("not imported" in w for w in validate({"v": 1, "stock": [], "extra": 1}, partial=True)[1]),
          "extra top-level field noted")

    # ---- merge rules
    base = json.loads(json.dumps(legacy))  # an old file: merge migrates it
    base["inventory"][0]["x_app"] = "kept"
    snap = json.dumps(base)
    swap = {"v": 1, "kind": IMPORT_KIND, "source": "s", "show": "evening",
            "inventory": [{"id": "c0-1", "channel": 0, "cue": 2, "name": "Red peony 30mm"},
                          {"id": "c0-2", "channel": 0, "cue": 1, "name": "Green peony 30mm"}]}
    m, r = merge_import(base, swap, "add")
    check(json.dumps(base) == snap, "merge does not change its input")
    ev_inv = show_view(m, "evening")["inventory"]
    check([(e["id"], e["cue"]) for e in ev_inv[:2]] == [("c0-1", 2), ("c0-2", 1)] and
          len(ev_inv) == 9 and not r["inventory"]["removed"] and ev_inv[0]["x_app"] == "kept",
          f"two pasted entries swapping cues keep both, fields kept: {r}")
    check(show_view(m, "bench")["inventory"] == show_view(migrate_cue_maps(base), "bench")["inventory"],
          "the other show's cue map is untouched")
    check("kind" not in m and "source" not in m and "show" not in m and set(r) == {"inventory", "_show"},
          "kind/source/show not copied; one section")
    try:
        merge_import(base, {"v": 1, "inventory": swap["inventory"]}, "add")
        check(False, "an inventory import with two shows and no show accepted")
    except LibraryError as e:
        check("say which" in str(e), f"no show: {e}")
    m, r = merge_import(base, {"v": 1, "inventory": swap["inventory"]}, "add", show="Bench test")
    check(r["_show"] == "bench", "--show by name")
    m, r = merge_import(base, {"v": 1, "inventory": [dict(base["inventory"][0])]}, "add", show="evening")
    check(r["inventory"]["unchanged"] == ["c0-1 (channel 0 cue 1)"] and not r["inventory"]["updated"], "unchanged")
    m, r = merge_import(base, {"v": 1, "modules": [{"channel": 1, "type": "36M"}, {"channel": 3, "type": "18M"}]},
                        "add")
    check(m["modules"] == [{"channel": 1, "type": "36M"}, {"channel": 3, "type": "18M"}] and
          len(r["modules"]["removed"]) == 2, f"a pasted 36M pushes out what it overlaps {m['modules']}")

    # each show's own modules
    two = {"v": 1, "modules": [{"channel": 0, "type": "36M"}, {"channel": 3, "type": "36M"}], "inventory": [], "scenes": [],
           "shows": [{"id": "a", "name": "A", "scene_ids": [], "rack_modules": [{"rack_id": "r", "channel": 3}]},
                     {"id": "b", "name": "B", "scene_ids": []}]}
    cut = json.loads(json.dumps(two))
    edit_in_show(cut, "a", lambda v: v.update(modules=v["modules"][:1]))
    check(cut["modules"] == two["modules"] and cut["shows"][0]["modules"] == two["modules"][:1] and
          cut["shows"][0]["rack_modules"] == [] and cut["shows"][1] == two["shows"][1], f"modules of one show {cut}")
    check([m["channel"] for m in show_view(cut, "b")["modules"]] == [0, 3], "the other show keeps its modules")
    check(export_show(cut, "a")["modules"] == [] and len(export_show(cut, "a")["shows"][0]["modules"]) == 1,
          "export carries the show's own modules")
    m, _ = merge_import(cut, {"v": 1, "modules": [{"channel": 5, "type": "18M"}]}, "add", show="a")
    check([x["channel"] for x in m["shows"][0]["modules"]] == [0, 5] and m["modules"] == two["modules"],
          "modules import into one show")
    bad_ = json.loads(json.dumps(cut))
    bad_["shows"][0]["modules"].append({"channel": 1, "type": "18M"})
    check(any("channel 1 is already covered by show 'a': modules[0]" in e for e in validate(bad_)[0]), "own modules overlap")

    # ---- the shared fixtures (examples/import/cases.json; also used by the app's tests)
    fx = os.path.join(HERE, "..", "examples", "import")
    checker = os.path.join(HERE, "..", "skills", "cobra-library", "validate_import.py")
    with open(os.path.join(fx, "cases.json")) as f:
        cases = json.load(f)
    check(len(cases) >= 10, "fixture cases")
    for c in cases:
        name = f"fixture {c['import']} {c['mode']} on {c['base']}"
        base = read_json_file(os.path.join(fx, c["base"]))
        doc = read_import(os.path.join(fx, c["import"]))
        errs, _ = validate(doc, partial=True)
        if not errs:
            m, _ = merge_import(base, doc, c["mode"])
            errs = validate(m)[0]
        if c["expected"] == "error":
            check(errs, f"{name}: expected an error")
        else:
            check(not errs, f"{name}: {errs}")
            check(not errs and m == read_json_file(os.path.join(fx, c["expected"])), f"{name}: result differs")
    # The skill's checker, run as an assistant would run it, agrees with the tool on every fixture.
    import subprocess
    for fn in sorted(os.listdir(fx)):
        if fn == "cases.json" or not fn.endswith((".json", ".txt")):
            continue
        p = os.path.join(fx, fn)
        doc = read_import(p)
        errs, _ = validate(doc, partial=is_import(doc))
        out = subprocess.run([sys.executable, checker, p], capture_output=True, text=True)
        check(out.returncode == (1 if errs else 0) and out.stdout.count("ERROR:") == len(errs),
              f"validate_import.py on {fn}: exit {out.returncode}, {out.stdout[-300:]}")
    out = subprocess.run([sys.executable, checker], input="no json", capture_output=True, text=True)
    check(out.returncode == 2, "validate_import.py: nothing found")

    # ---- archived and fired shows; export files (the same rules as the app, app/scripts/verify-export.ts)
    xl = {"v": 1, "inventory": [],
          "modules": [{"channel": 0, "type": "36M", "name": "Rack"}, {"channel": 2, "type": "18M"}],
          "stock": [{"id": "shell", "name": "Red shell", "qty": 4, "per_pack": 24},
                    {"id": "cake", "name": "Gold cake", "qty": 2}],
          "scenes": [{"id": "x1", "name": "Xmas", "trigger_button": 1, "events": [{"t": 0, "channel": 0, "cue": 1}]},
                     {"id": "n1", "name": "NY", "trigger_button": 2, "events": [{"t": 0, "channel": 2, "cue": 1}]}],
          "shows": [{"id": "xmas", "name": "Christmas", "scene_ids": ["x1"],
                     "inventory": [{"id": "i1", "channel": 0, "cue": 1, "name": "Red shell", "stock_id": "shell",
                                    "qty": 36},
                                   {"id": "i2", "channel": 1, "cue": 1, "name": "Gold cake", "stock_id": "cake"}]},
                    {"id": "nye", "name": "New Year", "scene_ids": ["n1"],
                     "inventory": [{"id": "j1", "channel": 2, "cue": 1, "name": "Red shell", "stock_id": "shell",
                                    "qty": 30}]}]}
    check(validate(xl) == ([], []), f"export fixture valid {validate(xl)}")
    check(stock_lines(xl)[1].split()[:5] == ["shell", "96", "66", "30", "0"], f"before archiving {stock_lines(xl)}")
    fx_ = json.loads(json.dumps(xl))      # Christmas archived as fired: 36 shells and a cake gone
    fx_["shows"][0].update(archived=True, fired="2026-12-25", fired_pieces={"shell": 36, "cake": 1})
    fx_["stock"][0]["fired"], fx_["stock"][1]["fired"] = 36, 1
    check(validate(fx_) == ([], []), f"archived as fired valid {validate(fx_)}")
    lines = stock_lines(fx_)
    check(lines[1].split()[:5] == ["shell", "96", "30", "30", "36"] and "(archived, not counted: xmas: 36)" in lines[1]
          and "{nye: 30}" in lines[1], f"archived as fired: left = 96 - 36 fired - 30 {lines}")
    check(lines[2].split()[:5] == ["cake", "2", "0", "1", "1"], f"cake fired {lines}")
    check("37 fired" in lines[-1], f"fired total {lines[-1]}")
    again = json.loads(json.dumps(fx_))   # next year: unarchived, it claims its 36 again
    for k in ("archived", "fired", "fired_pieces"):
        del again["shows"][0][k]
    again["shows"][0]["last_fired"] = "2026-12-25"
    check(validate(again)[1] == ["stock 'shell' is over by 6: Christmas 36 + New Year 30, you own 96 (4 x 24), "
                                 "36 fired"], f"fire again: over {validate(again)[1]}")
    check("(over by 6: Christmas 36 + New Year 30, you own 96, 36 fired)" in stock_lines(again)[1], "over listing")
    check(stock_lines(fx_, "xmas")[1].split()[:5] == ["shell", "96", "36", "30", "36"] and
          "(archived: claims nothing)" in stock_lines(fx_, "xmas")[-1], f"--show archived {stock_lines(fx_, 'xmas')}")
    bad = json.loads(json.dumps(fx_))
    bad["stock"][0]["fired"] = -1
    bad["shows"][0]["archived"] = "yes"
    bad["shows"][1]["last_fired"] = "soon"
    errs, warns = validate(bad)
    check(errs == ["stock 'shell'.fired: -1 is not a whole number >= 0", "show 'xmas'.archived: 'yes' is not true or false"]
          and "show 'nye'.last_fired: 'soon' is not a date like 2026-12-31" in warns and
          "show 'xmas': has a fired date but is not archived" in warns, f"bad new fields {errs} {warns}")
    # export a show: the show, its scenes, the stock it uses (whole), the modules it needs
    doc = export_show(fx_, "Christmas", rev=7, date="2026-12-21")
    check([doc[k] for k in ("cobra_export", "kind", "exported", "source_rev", "show_name", "v")] ==
          [1, "show", "2026-12-21", 7, "Christmas", 1], f"export header {doc}")
    check([x["id"] for x in doc["scenes"]] == ["x1"] and [x["id"] for x in doc["stock"]] == ["shell", "cake"] and
          [m["channel"] for m in doc["modules"]] == [0] and doc["shows"] == [fx_["shows"][0]] and
          doc["inventory"] == [], f"export contents {doc}")
    check(validate(doc)[0] == [], "an export is a valid library")
    check(export_file_name("show", "Christmas Eve!", "2026-12-21") == "cobra-show-christmas-eve-2026-12-21.json",
          "export file name")
    kind, head, src = read_export(doc)
    check(kind == "show" and "cobra_export" not in src and head["show_name"] == "Christmas", "read_export")
    check(read_export({"v": 1, "stock": []}) is None, "plain import is not an export")
    # round trip: delete the show and its scene, import the file
    gone = json.loads(json.dumps(fx_))
    gone["shows"] = gone["shows"][1:]
    gone["scenes"] = gone["scenes"][1:]
    rt, items = merge_export(gone, src)
    check([s for s in rt["shows"] if s["id"] == "xmas"] == [fx_["shows"][0]] and
          [s for s in rt["scenes"] if s["id"] == "x1"] == [fx_["scenes"][0]] and rt["stock"] == fx_["stock"],
          f"round trip {rt}")
    check([(i["section"], i["action"]) for i in items] == [("stock", "skip"), ("stock", "skip"), ("modules", "skip"),
                                                          ("scenes", "add"), ("shows", "add")], f"plan {items}")
    out2, items2 = merge_export(rt, src)
    check(_same(out2, rt) and all(i["action"] == "skip" for i in items2), "import again: nothing to do")
    # conflicts: a different show and scene become copies; a different stock item and module are kept
    ch = json.loads(json.dumps(rt))
    ch["shows"][-1]["scene_ids"] = []
    ch["scenes"][-1]["events"] = []
    ch["stock"][1].update(duration_s=30, qty=9)
    ch["modules"][0] = {"channel": 0, "type": "18M", "name": "Rack"}
    out3, items3 = merge_export(ch, src)
    acts = {(i["section"], i["name"]): i["action"] for i in items3}
    check(acts == {("stock", "Red shell"): "skip", ("stock", "Gold cake"): "keep", ("modules", "Ch 0 36M Rack"): "keep",
                   ("scenes", "Xmas"): "copy", ("shows", "Christmas"): "copy"}, f"conflict actions {acts}")
    cp = [s for s in out3["shows"] if s["name"] == "Christmas (imported)"]
    cs = [s for s in out3["scenes"] if s["name"] == "Xmas (imported)"]
    check(len(cp) == 1 and len(cs) == 1 and cp[0]["id"] != "xmas" and cp[0]["scene_ids"] == [cs[0]["id"]],
          f"copies {cp} {cs}")
    out4, _ = merge_export(ch, src, {"shows:xmas", "scenes:x1", "stock:cake", "modules:0"})
    check([s for s in out4["shows"] if s["id"] == "xmas"] == [fx_["shows"][0]] and
          out4["stock"][1] == dict(fx_["stock"][1], qty=9) and out4["modules"][0] == fx_["modules"][0] and
          len(out4["shows"]) == len(ch["shows"]), f"--overwrite {out4}")
    # ---- racks, tubes and e-matches
    rk = json.loads(json.dumps(fx_))
    rk["racks"] = [{"id": "rack-a", "name": "A", "rows": 5, "cols": 10},
                   {"id": "rack-b", "name": "B", "rows": 2, "cols": 4, "spacing_m": 0.1, "first_tube": "back-right"},
                   {"id": "rack-z", "name": "Z", "rows": 1, "cols": 1}]
    rk["ematches"] = [{"length_m": 1}, {"length_m": 2, "count": 120}]
    xm = rk["shows"][0]
    xm["inventory"][0].update(qty=2, tubes=[{"rack_id": "rack-a", "tube": 50}, {"rack_id": "rack-b", "tube": 1}])
    xm["rack_modules"] = [{"rack_id": "rack-a", "channel": 0, "side": "left", "gap_m": 0.5}]
    xm["wire_slack_m"] = 0.2
    xm["rack_gap_m"] = 0.4
    xm["rack_angles"] = [{"rack_id": "rack-a", "fan_deg": 20}]
    check(validate(rk) == ([], []), f"racks are valid {validate(rk)}")
    plain = json.loads(json.dumps(rk))
    for k in ("racks", "ematches"):
        del plain[k]
    for k in ("rack_modules", "rack_angles", "wire_slack_m", "rack_gap_m"):
        del plain["shows"][0][k]
    del plain["shows"][0]["inventory"][0]["tubes"]
    check(show_csv(rk, "xmas") == show_csv(plain, "xmas"), "racks and tubes do not change the CSV")

    def rack_msgs(change):
        x = json.loads(json.dumps(rk))
        change(x)
        return validate(x)

    def first(x):
        return x["shows"][0]["inventory"][0]
    for what, change, needle in (
            ("rack id twice", lambda x: x["racks"][1].update(id="rack-a"), "used twice"),
            ("rows 0", lambda x: x["racks"][0].update(rows=0), "racks[0].rows"),
            ("cols 51", lambda x: x["racks"][0].update(cols=51), "racks[0].cols"),
            ("rows 2.5", lambda x: x["racks"][0].update(rows=2.5), "racks[0].rows"),
            ("spacing 0", lambda x: x["racks"][0].update(spacing_m=0), "racks[0].spacing_m"),
            ("depth spacing", lambda x: x["racks"][0].update(spacing_depth_m="x"), "racks[0].spacing_depth_m"),
            ("height", lambda x: x["racks"][0].update(height_m=-1), "racks[0].height_m"),
            ("corner", lambda x: x["racks"][0].update(first_tube="middle"), "racks[0].first_tube"),
            ("numbering", lambda x: x["racks"][0].update(numbering="zigzag"), "racks[0].numbering"),
            ("length 0", lambda x: x["ematches"][0].update(length_m=0), "ematches[0].length_m"),
            ("length twice", lambda x: x["ematches"][0].update(length_m=2), "listed twice"),
            ("count", lambda x: x["ematches"][1].update(count=1.5), "ematches[1].count"),
            ("racks not a list", lambda x: x.update(racks={}), '"racks"'),
            ("tube twice", lambda x: first(x).update(tubes=[{"rack_id": "rack-a", "tube": 1}] * 2), "already used"),
            ("tube 0", lambda x: first(x)["tubes"][0].update(tube=0), "tubes[0].tube"),
            ("tube without a rack", lambda x: first(x)["tubes"][0].pop("rack_id"), "tubes[0].rack_id"),
            ("side", lambda x: x["shows"][0]["rack_modules"][0].update(side="top"), "rack_modules[0].side"),
            ("gap", lambda x: x["shows"][0]["rack_modules"][0].update(gap_m=-1), "rack_modules[0].gap_m"),
            ("rack module twice", lambda x: x["shows"][0]["rack_modules"].append({"rack_id": "rack-a", "channel": 0}),
             "placed twice"),
            ("slack", lambda x: x["shows"][0].update(wire_slack_m="x"), "wire_slack_m"),
            ("rack angle", lambda x: x["shows"][0].update(rack_angles=[{"rack_id": "rack-a", "fan_deg": 60}]), "rack_angles[0].fan_deg"),
            ("rack angle twice", lambda x: x["shows"][0].update(rack_angles=[{"rack_id": "rack-a"}] * 2), "listed twice"),
            ("rack gap", lambda x: x["shows"][0].update(rack_gap_m=-1), "rack_gap_m")):
        errs, _ = rack_msgs(change)
        check(any(needle in e for e in errs), f"racks, {what}: {errs}")
    for what, change, needle in (
            ("out of range", lambda x: x["racks"][0].update(rows=4), "has only 40 tubes, not a tube 50"),
            ("unknown rack", lambda x: x["racks"].pop(1), "'rack-b' is not in the racks"),
            ("tubes and qty", lambda x: first(x).update(qty=4), "2 tube(s) but qty is 4"),
            ("same name", lambda x: x["racks"][1].update(name="a"), "is named 'a' too"),
            ("no module", lambda x: x["shows"][0]["rack_modules"][0].update(channel=9), "no planned module on channel 9")):
        errs, warns = rack_msgs(change)
        check(not errs and any(needle in w for w in warns), f"racks, {what}: {errs} {warns}")
    rdoc = export_show(rk, "xmas", rev=1, date="2026-12-21")
    check([r["id"] for r in rdoc["racks"]] == ["rack-a", "rack-b"] and "ematches" not in rdoc,
          "a show export carries the racks it uses, not the e-matches owned")
    _, _, rsrc = read_export(rdoc)
    rgone = json.loads(json.dumps(gone))
    rgone["racks"] = [{"id": "mine", "name": "a", "rows": 5, "cols": 10}]    # rack A under another id
    rout, ritems = merge_export(rgone, rsrc)
    rshow = [s for s in rout["shows"] if s["id"] == "xmas"][0]
    check([r["id"] for r in rout["racks"]] == ["mine", "rack-b"] and
          [t["rack_id"] for t in rshow["inventory"][0]["tubes"]] == ["mine", "rack-b"] and
          rshow["rack_modules"][0]["rack_id"] == rshow["rack_angles"][0]["rack_id"] == "mine" and validate(rout)[0] == [], f"racks follow the match {ritems}")
    check(_same(merge_export(rk, read_export(export_library(rk))[2])[0], migrate_cue_maps(rk)), "racks: export onto itself")

    # a whole-library export survives with its archived and fired fields
    ldoc = export_library(fx_, rev=3, date="2026-12-21")
    k2, _, lsrc = read_export(json.loads(json.dumps(ldoc)))
    check(k2 == "library" and _same(lsrc, migrate_cue_maps(fx_)), "library export round trip")
    check(_same(merge_export(fx_, lsrc)[0], migrate_cue_maps(fx_)), "library export onto itself: nothing")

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
            try:
                run(ns(host=host, cmd="set-inventory", list_file=example_lib, file=None), say)
                check(False, "set-inventory without --show on two shows accepted")
            except LibraryError as e:
                check("--show" in str(e), f"set-inventory needs --show: {e}")
            run(ns(host=host, cmd="set-inventory", list_file=example_lib, file=None, show="evening"), say)
            check(show_view(json.loads(state["lib"]), "evening")["inventory"] == inv0,
                  "set-inventory from a library file")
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
            # import: a dry run writes nothing; --yes writes once with the rev it read
            so = os.path.join(fx, "stock-order.json")
            rev0, lib_before, n_req = state["rev"], state["lib"], len(state["requests"])
            run(ns(host=host, cmd="import", import_file=so, add=True, replace=False, file=None, yes=False), say)
            check(state["rev"] == rev0 and state["lib"] == lib_before and
                  not any(r[0] == "PUT" for r in state["requests"][n_req:]), "import dry run writes nothing")
            check(any("dry run" in s for s in said) and any("stock: 20 added" in s for s in said), "import preview")
            run(ns(host=host, cmd="import", import_file=so, add=True, replace=False, file=None, yes=True), say)
            puts = [r for r in state["requests"][n_req:] if r[0] == "PUT"]
            check(state["rev"] == rev0 + 1 and puts == [("PUT", "/api/library", f'"{rev0}"')], f"import --yes {puts}")
            got = json.loads(state["lib"])
            check(len(got["stock"]) == 20 and got["shows"] == json.loads(lib_before)["shows"],
                  "import --yes stored the stock, nothing else changed")
            # a result that would not validate is refused and nothing is sent
            mx = os.path.join(fx, "mixed.txt")
            n_req = len(state["requests"])
            try:
                run(ns(host=host, cmd="import", import_file=mx, add=False, replace=True, file=None, yes=True), say)
                check(False, "invalid import result accepted")
            except LibraryError as e:
                check("nothing was written" in str(e) and "'bridgetest' does not exist" in str(e), f"refused: {e}")
            check(not any(r[0] == "PUT" for r in state["requests"][n_req:]), "refused import sent nothing")
            badf = os.path.join(fx, "bad.json")
            try:
                run(ns(host=host, cmd="import", import_file=badf, add=True, replace=False, file=None, yes=True), say)
                check(False, "bad import accepted")
            except LibraryError as e:
                check("error(s) in the import" in str(e), f"bad import: {e}")
            # stock listing from the bridge
            n_said = len(said)
            run(ns(host=host, cmd="stock", file=None), say)
            check(any(s.startswith("20 items, 275 pieces, 0 on cues in all shows, 275 left") for s in said[n_said:]),
                  f"stock {said[-1]}")
            # import into a local file: only with --yes
            with open(lf, "w") as f:
                json.dump(lib0, f)
            wf = os.path.join(fx, "wiring.json")
            run(ns(host="127.0.0.1:9", cmd="import", import_file=wf, add=True, replace=False, file=lf, yes=False), say)
            check(read_json_file(lf) == lib0, "local import dry run")
            run(ns(host="127.0.0.1:9", cmd="import", import_file=wf, add=True, replace=False, file=lf, yes=True), say)
            check(read_json_file(lf) == read_json_file(os.path.join(fx, "wiring.add.expected.json")), "local import")
            run(ns(host="127.0.0.1:9", cmd="validate", lib_file=mx), say)
            check(said[-1].endswith("valid import document with 2 stock, 1 scenes, 1 shows"), f"validate import {said[-1]}")
            # export and import files on a local library: dry run by default, --yes writes, nothing overwritten
            xf, ef = os.path.join(tmp, "x.json"), os.path.join(tmp, "xmas-export.json")
            with open(xf, "w") as f:
                json.dump(fx_, f)
            run(ns(host="127.0.0.1:9", cmd="export", show="xmas", all=False, o=ef, file=xf), say)
            check(said[-1].startswith("show export: 1 shows, 1 scenes, 2 stock items, 1 modules ->"), f"export {said[-1]}")
            with open(xf, "w") as f:
                json.dump(gone, f)
            imp = dict(host="127.0.0.1:9", cmd="import", import_file=ef, add=False, replace=False, file=xf)
            run(ns(**imp, yes=False), say)
            check(read_json_file(xf) == gone and any("dry run" in x for x in said[-3:]) and
                  "  shows: 1 added" in said, f"export import dry run {said[-8:]}")
            run(ns(**imp, yes=True), say)
            check(_same(read_json_file(xf), rt), "export import --yes")
            n_said = len(said)
            run(ns(**imp, yes=True), say)
            check("nothing to import: everything in the file is already here" in said[n_said:], "import again")
            with open(xf, "w") as f:
                json.dump(ch, f)
            run(ns(**imp, yes=False), say)
            check(any("--overwrite shows:xmas" in x for x in said[n_said:]), "preview names the --overwrite key")
            try:
                run(ns(**imp, yes=False, overwrite=["shows:nope"]), say)
                check(False, "unknown --overwrite accepted")
            except LibraryError as e:
                check("not an item that differs" in str(e), f"--overwrite unknown {e}")
            try:
                run(ns(**dict(imp, add=True), yes=False), say)
                check(False, "--add with an export accepted")
            except LibraryError:
                pass
            lf2 = os.path.join(tmp, "lib-export.json")
            run(ns(host="127.0.0.1:9", cmd="export", show=None, all=True, o=lf2, file=xf), say)
            with open(xf, "w") as f:
                json.dump(xl, f)
            run(ns(**dict(imp, import_file=lf2), yes=True, whole=True), say)
            check(_same(read_json_file(xf), migrate_cue_maps(ch)), "--whole replaces the library")
        except Exception as e:  # noqa: BLE001
            fails.append(f"exception: {e!r}")
        finally:
            srv.shutdown()

    for f in fails:
        print("FAIL", f)
    print(f"scenes.py selftest: {'ALL PASSED' if not fails else f'{len(fails)} FAILED'} ({checks[0]} checks)")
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
    s = sub.add_parser("import")
    s.add_argument("import_file", metavar="FILE")
    g = s.add_mutually_exclusive_group()
    g.add_argument("--add", action="store_true", help="merge: add new items, update those with the same id")
    g.add_argument("--replace", action="store_true", help="each section in FILE replaces that whole section")
    s.add_argument("--file", help="a local library file instead of the bridge's library")
    s.add_argument("--show", help="the show the import's cue map goes into (id or name)")
    s.add_argument("--overwrite", action="append", metavar="KEY",
                   help="export files: replace this item here with the file's (KEY as the preview shows it)")
    s.add_argument("--whole", action="store_true", help="library export files: replace the whole library")
    s.add_argument("--yes", action="store_true", help="write the result (without it: preview only)")
    s = sub.add_parser("export")
    s.add_argument("show", metavar="SHOW", nargs="?")
    s.add_argument("--all", action="store_true", help="the whole library")
    s.add_argument("-o", help="the file to write (default: cobra-show-<name>-<date>.json / cobra-library-<date>.json)")
    s.add_argument("--file", help="a library file instead of the bridge's library")
    s = sub.add_parser("stock")
    s.add_argument("--file", help="a library file instead of the bridge's library")
    s.add_argument("--show", help="count the cues of this show only (id or name)")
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
        s.add_argument("--show", help="the show whose cue map this is (id or name; not needed with one show)")
    s = sub.add_parser("add-show")
    s.add_argument("id", metavar="ID")
    s.add_argument("name", metavar="NAME")
    s.add_argument("scene_ids", metavar="SCENE_ID", nargs="+")
    s.add_argument("--copy-from", dest="copy_from", help="copy this show's cue map into the new show")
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
