#!/usr/bin/env python3
"""Check a Cobra Bridge library import before handing it to the person.

    python3 validate_import.py FILE        (or:  python3 validate_import.py < FILE)

FILE may be the bare JSON or a whole answer with prose and a ```json fence around it: the first top-level
JSON object with "v":1 in it is checked. Prints the sections found, then errors and warnings. Exit status
0 = no errors (warnings are allowed), 1 = errors, 2 = no import document found.

Python 3 standard library only. This file is also the single source of the validation rules for the
project's own Mac tool (tools/scenes.py imports it), so the skill and the tool cannot disagree.
"""
import json
import re
import sys

SECTIONS = ("stock", "modules", "inventory", "scenes", "shows")
REQUIRED = ("inventory", "scenes", "shows")      # in a whole library; an import may hold any subset
IMPORT_KIND = "cobra-library-import"
BUTTON_WORDS = ("STEP", "AUTO-FIRE")
T_MAX = 99 * 360000 + 59 * 6000 + 5999   # 99:59:59.99 in hundredths
SCRIPTS_MAX = 100                        # the remote holds at most 100 scripts
EVENTS_MAX = 1000                        # per script
SLUG = re.compile(r"^[a-z0-9]+(?:[-_.][a-z0-9]+)*$")


def is_int(x):
    return isinstance(x, int) and not isinstance(x, bool)


def is_num(x):
    return isinstance(x, (int, float)) and not isinstance(x, bool)


def module_channels(m):
    """The channels one planned module covers: a 36M is two banks, channels N (A) and N+1 (B); an 18M or any
    other type is channel N."""
    n = m["channel"]
    return [n, n + 1] if m.get("type") == "36M" else [n]


def stock_qty(item):
    """qty, absent meaning 1."""
    q = item.get("qty", 1)
    return q if is_int(q) else 1


def stock_usage(lib):
    """[(stock item, used, left)] in stock order: used = inventory entries whose stock_id is the item's id."""
    used = {}
    for e in lib.get("inventory") or []:
        if isinstance(e, dict) and isinstance(e.get("stock_id"), str):
            used[e["stock_id"]] = used.get(e["stock_id"], 0) + 1
    out = []
    for s in lib.get("stock") or []:
        if isinstance(s, dict):
            u = used.get(s.get("id"), 0)
            out.append((s, u, stock_qty(s) - u))
    return out


def is_import(doc):
    """True if doc should be read as an import document rather than a whole library."""
    if not isinstance(doc, dict):
        return False
    return doc.get("kind") == IMPORT_KIND or not all(isinstance(doc.get(k), list) for k in REQUIRED)


def validate(lib, partial=False):
    """(errors, warnings): lists of strings. Unknown fields are allowed and kept.

    partial=False: a whole library (inventory, scenes and shows required).
    partial=True: an import document: any subset of the sections, at least one; references to things that
    are not in the document (a show's scene, an event's cue, an inventory entry's stock item) are left to
    the check of the merged library, except where the document itself holds that section."""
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
    if partial:
        if not any(k in lib for k in SECTIONS):
            errs.append("none of the sections " + ", ".join(SECTIONS) + " is present")
        for k in SECTIONS:
            if k in lib and not isinstance(lib[k], list):
                errs.append(f'"{k}": not an array')
        if "kind" in lib and lib["kind"] != IMPORT_KIND:
            warns.append(f'"kind" is {lib["kind"]!r}; expected "{IMPORT_KIND}"')
        if "source" in lib and not isinstance(lib["source"], str):
            warns.append('"source" is not a string')
        extra = [k for k in lib if k not in SECTIONS + ("v", "kind", "source")]
        if extra:
            warns.append("top-level field(s) " + ", ".join(repr(k) for k in extra) + " are not imported")
    else:
        for k in REQUIRED:
            if not isinstance(lib.get(k), list):
                errs.append(f'"{k}": missing or not an array')
        for k in ("modules", "stock"):
            if k in lib and not isinstance(lib[k], list):
                errs.append(f'"{k}": not an array')

    def section(k):
        return lib.get(k) if isinstance(lib.get(k), list) else []

    mod_ch = {}   # channel -> index of the planned module covering it
    modules = section("modules")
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

    stock_ids = {}
    for i, s in enumerate(section("stock")):
        w = f"stock[{i}]"
        if not isinstance(s, dict):
            errs.append(f"{w}: not an object")
            continue
        if ident(f"{w}.id", s.get("id")):
            if s["id"] in stock_ids:
                errs.append(f"{w}: stock id {s['id']!r} is used twice (stock[{stock_ids[s['id']]}])")
            stock_ids.setdefault(s["id"], i)
            w = f"stock {s['id']!r}"
        text(f"{w}.name", s.get("name"), csv=True)
        for k in ("category", "supplier", "sku", "notes"):
            text(f"{w}.{k}", s.get(k), required=False)
        if "qty" in s and not (is_int(s["qty"]) and s["qty"] >= 0):
            errs.append(f"{w}.qty: {s['qty']!r} is not a whole number >= 0")
        if "duration_s" in s and not (is_num(s["duration_s"]) and s["duration_s"] >= 0):
            errs.append(f"{w}.duration_s: {s['duration_s']!r} is not a number >= 0")
        if "shots" in s and not (is_int(s["shots"]) and s["shots"] >= 1):
            errs.append(f"{w}.shots: {s['shots']!r} is not a whole number >= 1")
        if "calibre_mm" in s and not (is_num(s["calibre_mm"]) and s["calibre_mm"] > 0):
            errs.append(f"{w}.calibre_mm: {s['calibre_mm']!r} is not a number > 0")
    check_stock_refs = not partial or "stock" in lib

    inv = {}
    inv_ids = {}
    for i, e in enumerate(section("inventory")):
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
        if "stock_id" in e:
            if not isinstance(e["stock_id"], str) or not e["stock_id"]:
                errs.append(f"{w}.stock_id: {e['stock_id']!r} is not a non-empty string")
            elif check_stock_refs and e["stock_id"] not in stock_ids:
                warns.append(f"{w}.stock_id: {e['stock_id']!r} is not in the stock")
    if check_stock_refs:
        for s, used, left in stock_usage({"stock": section("stock"), "inventory": section("inventory")}):
            if left < 0 and stock_qty(s) >= 0 and isinstance(s.get("id"), str):
                warns.append(f"stock {s['id']!r}: {used} inventory entries use it but qty is {stock_qty(s)}")
    check_inv_refs = not partial or "inventory" in lib

    scene_ids = {}
    for i, s in enumerate(section("scenes")):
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
            if a and b and check_inv_refs and (e["channel"], e["cue"]) not in inv:
                warns.append(f"{we}: channel {e['channel']} cue {e['cue']} is not in the inventory")

    for ch, where in sorted(unplanned.items()):
        warns.append(f"channel {ch} is used ({where}, maybe more) but no planned module covers it")

    show_ids = {}
    for i, sh in enumerate(section("shows")):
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
            if sid in scene_ids:
                continue
            if partial and "scenes" not in lib:
                warns.append(f"{w}: scene {sid!r} is not in this import (it must already be in the library)")
            elif partial:
                warns.append(f"{w}: scene {sid!r} is not in this import's scenes (it must already be in the "
                             "library)")
            else:
                errs.append(f"{w}: scene {sid!r} does not exist")
        if len(ids) > SCRIPTS_MAX:
            errs.append(f"{w}: {len(ids)} scenes; the remote holds at most {SCRIPTS_MAX} scripts")
        if not ids:
            warns.append(f"{w}: no scenes")
    return errs, warns


def style_notes(doc):
    """Advice for an assistant's output that is not a rule of the format: ids that are not lowercase slugs."""
    notes = []
    for k in SECTIONS:
        if k == "modules" or not isinstance(doc.get(k), list):
            continue
        for i, x in enumerate(doc[k]):
            if isinstance(x, dict) and isinstance(x.get("id"), str) and not SLUG.match(x["id"]):
                notes.append(f"{k}[{i}].id {x['id']!r} is not a lowercase slug (a-z, 0-9 and dashes)")
    return notes


class NotFound(Exception):
    pass


def find_import(text):
    """The first top-level JSON object in text whose "v" is 1 (prose and ```json fences around it are fine).
    Raises NotFound with the reason."""
    dec = json.JSONDecoder()
    i = 0
    first_bad = None
    while True:
        i = text.find("{", i)
        if i < 0:
            break
        try:
            obj, end = dec.raw_decode(text, i)
        except ValueError as e:
            if first_bad is None and re.match(r'\{\s*"', text[i:]) and '"v"' in text[i:i + 4000]:
                first_bad = e
            i += 1
            continue
        if isinstance(obj, dict) and is_int(obj.get("v")) and obj.get("v") == 1:
            return obj
        i = end          # a whole object that is not it: skip past it (its insides are not top level)
    if first_bad is not None:
        raise NotFound(f"the JSON does not parse: {first_bad}")
    raise NotFound('no JSON object with "v":1 found')


def summary(doc):
    parts = [f"{len(doc[k])} {k}" for k in SECTIONS if isinstance(doc.get(k), list)]
    return ", ".join(parts) if parts else "no sections"


def main(argv):
    if len(argv) > 1 and argv[1] in ("-h", "--help"):
        print(__doc__)
        return 0
    if len(argv) > 1:
        with open(argv[1], encoding="utf-8") as f:
            text = f.read()
    else:
        text = sys.stdin.read()
    try:
        doc = find_import(text)
    except NotFound as e:
        print(f"NOT FOUND: {e}")
        return 2
    partial = is_import(doc)
    errs, warns = validate(doc, partial=partial)
    what = "import document" if partial else "whole library"
    print(f"{what}: {summary(doc)}")
    for w in warns:
        print(f"  warning: {w}")
    for n in style_notes(doc):
        print(f"  style: {n}")
    for e in errs:
        print(f"  ERROR: {e}")
    print("OK" if not errs else f"{len(errs)} error(s): fix them before answering")
    return 0 if not errs else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
