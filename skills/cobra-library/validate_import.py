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

SECTIONS = ("stock", "racks", "ematches", "positions", "modules", "inventory", "scenes", "shows")
REQUIRED = ("inventory", "scenes", "shows")      # in a whole library; an import may hold any subset
IMPORT_KIND = "cobra-library-import"
BUTTON_WORDS = ("STEP", "AUTO-FIRE")
T_MAX = 99 * 360000 + 59 * 6000 + 5999   # 99:59:59.99 in hundredths
SCRIPTS_MAX = 100                        # the remote holds at most 100 scripts
EVENTS_MAX = 1000                        # per script
COLOURS = ("red", "green", "blue", "gold", "silver", "white", "purple", "orange", "pink", "yellow", "aqua")
BURSTS = ("peony", "chrysanthemum", "willow", "palm", "crossette", "strobe", "crackle", "ring", "salute", "crown",
          "nishiki", "lace", "time rain", "coconut")
BURST_ALIASES = {"brocade": "willow", "kamuro": "willow", "report": "salute"}
RISING = ("none", "tail", "crackling tail", "whistle", "coconut tail")
PATTERNS = ("straight", "fan", "zipper", "v")
MAX_BREAKS = 3
RACK_MAX = 50      # rows, and tubes in a row
RACK_CORNERS = ("front-left", "front-right", "back-left", "back-right")
RACK_NUMBERING = ("rows", "columns")
RACK_SIDES = ("front", "left", "right", "back")
SLUG = re.compile(r"^[a-z0-9]+(?:[-_.][a-z0-9]+)*$")
DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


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


def stock_per_pack(item):
    """per_pack (pieces per pack), absent or invalid meaning 1."""
    p = item.get("per_pack", 1)
    return p if is_int(p) and p >= 1 else 1


def stock_fired(item):
    """fired (pieces already fired and gone), absent or invalid meaning 0."""
    f = item.get("fired", 0)
    return f if is_int(f) and f >= 0 else 0


def is_archived(show):
    """An archived show claims no stock."""
    return isinstance(show, dict) and show.get("archived") is True


def stock_units(item):
    """Pieces owned: qty (packs) x per_pack."""
    return stock_qty(item) * stock_per_pack(item)


def cue_qty(entry):
    """Pieces of its stock item on one cue-map entry: its qty, absent or invalid meaning 1."""
    q = entry.get("qty", 1)
    return q if is_int(q) and q >= 1 else 1


DEFAULT_SHOW_ID = "main"
DEFAULT_SHOW_NAME = "Main show"
CUE_MAP_KEYS = ("inventory", "positions", "module_positions", "modules", "rack_modules", "rack_angles")


def migrate_cue_maps(lib):
    """One cue map per show (as the app's migrateCueMaps). An older library's global inventory, positions and
    module position_id are copied into every show without its own (into a new "Main show" when there are no
    shows); the global ones are emptied. A library already in this shape comes back unchanged. Returns a new
    dict; the input is not changed."""
    if not isinstance(lib, dict):
        return lib
    inv = [e for e in lib.get("inventory") or [] if isinstance(e, dict)] if isinstance(lib.get("inventory"), list) else []
    pos = [p for p in lib.get("positions") or [] if isinstance(p, dict)] if isinstance(lib.get("positions"), list) else []
    mods = lib.get("modules") if isinstance(lib.get("modules"), list) else []
    placed = [m for m in mods if isinstance(m, dict) and isinstance(m.get("position_id"), str) and is_int(m.get("channel"))]
    legacy = bool(inv or pos or placed)
    if not legacy and "positions" not in lib:
        return lib
    out = dict(lib)
    out["inventory"] = []
    out.pop("positions", None)
    if not legacy:
        return out
    mp = [{"channel": m["channel"], "position_id": m["position_id"]} for m in placed]
    shows = lib.get("shows") if isinstance(lib.get("shows"), list) and lib.get("shows") else \
        [{"id": DEFAULT_SHOW_ID, "name": DEFAULT_SHOW_NAME, "scene_ids": []}]
    new_shows = []
    for sh in shows:
        if not isinstance(sh, dict):
            new_shows.append(sh)
            continue
        n = dict(sh)
        if not isinstance(sh.get("inventory"), list) and inv:
            n["inventory"] = json.loads(json.dumps(inv))
        if not isinstance(sh.get("positions"), list) and pos:
            n["positions"] = json.loads(json.dumps(pos))
        if not isinstance(sh.get("module_positions"), list) and mp:
            n["module_positions"] = json.loads(json.dumps(mp))
        new_shows.append(n)
    out["shows"] = new_shows
    if "modules" in lib and isinstance(lib["modules"], list):
        out["modules"] = [{k: v for k, v in m.items() if k != "position_id"} if isinstance(m, dict) else m
                          for m in lib["modules"]]
    return out


def find_show(lib, want):
    """The show with id want, else the one named want (any case); None if neither."""
    shows = [s for s in lib.get("shows") or [] if isinstance(s, dict)]
    for s in shows:
        if s.get("id") == want:
            return s
    for s in shows:
        if isinstance(s.get("name"), str) and s["name"].strip().lower() == str(want).strip().lower():
            return s
    return None


def show_view(lib, show_id):
    """The library as seen from one show (as the app's showView): that show's inventory and positions, and
    its own planned modules (else the library's), each with its position_id in that show."""
    sh = find_show(lib, show_id) if show_id is not None else None
    view = dict(lib)
    view["inventory"] = list((sh or {}).get("inventory") or [])
    view["positions"] = list((sh or {}).get("positions") or [])
    mp = {m.get("channel"): m.get("position_id") for m in (sh or {}).get("module_positions") or [] if isinstance(m, dict)}
    own = (sh or {}).get("modules")
    if isinstance(own, list) or isinstance(lib.get("modules"), list):
        mods = []
        for m in own if isinstance(own, list) else lib["modules"]:
            if not isinstance(m, dict):
                mods.append(m)
                continue
            c = {k: v for k, v in m.items() if k != "position_id"}
            if m.get("channel") in mp:
                c["position_id"] = mp[m.get("channel")]
            mods.append(c)
        view["modules"] = mods
    return view


def apply_view(lib, show_id, view):
    """Writes a show view back (as the app's applyView): inventory, positions and module positions into the
    show; stock and scenes from the view. Changed modules go into the show's own list, so no other show changes."""
    out = dict(view)
    out["inventory"] = lib.get("inventory", [])
    if "positions" in lib:
        out["positions"] = lib["positions"]
    else:
        out.pop("positions", None)
    mods = view.get("modules") if isinstance(view.get("modules"), list) else None
    shows = []
    for sh in view.get("shows") or []:
        if isinstance(sh, dict) and sh.get("id") == show_id:
            n = dict(sh)
            mp = [{"channel": m["channel"], "position_id": m["position_id"]} for m in mods or []
                  if isinstance(m, dict) and isinstance(m.get("position_id"), str)]
            for k, v in (("inventory", view.get("inventory") or []), ("positions", view.get("positions") or []),
                         ("module_positions", mp)):
                if v or isinstance(sh.get(k), list):
                    n[k] = v
                else:
                    n.pop(k, None)
            if mods is not None:
                bare = [{k: v for k, v in m.items() if k != "position_id"} if isinstance(m, dict) else m for m in mods]
                if isinstance(sh.get("modules"), list) or bare != (lib.get("modules") or []):
                    n["modules"] = bare
                was = sh["modules"] if isinstance(sh.get("modules"), list) else lib.get("modules") or []
                gone = {m.get("channel") for m in was if isinstance(m, dict)} - \
                    {m.get("channel") for m in bare if isinstance(m, dict)}
                if gone and isinstance(sh.get("rack_modules"), list):   # a module taken out leaves its rack
                    n["rack_modules"] = [m for m in sh["rack_modules"]
                                         if not (isinstance(m, dict) and m.get("channel") in gone)]
            sh = n
        shows.append(sh)
    out["shows"] = shows
    if "modules" in lib:
        out["modules"] = lib["modules"]
    else:
        out.pop("modules", None)
    return out


def stock_usage_by_show(lib, archived=False):
    """[(stock item, [(show, used)], used by all those shows together)] in stock order, for every show that uses
    it. Every show uses up what is on its cues, and an archived show claims nothing, so
    left = qty x per_pack - fired - the third value. archived=True: the archived shows instead (shown, not counted)."""
    per = [(sh, {s.get("id"): u for s, u, _ in stock_usage(show_view(lib, sh.get("id")))})
           for sh in lib.get("shows") or [] if isinstance(sh, dict) and is_archived(sh) == archived]
    out = []
    for s in lib.get("stock") or []:
        if isinstance(s, dict):
            uses = [(sh, u.get(s.get("id"), 0)) for sh, u in per if u.get(s.get("id"), 0)]
            out.append((s, uses, sum(n for _, n in uses)))
    return out


def stock_usage(lib):
    """[(stock item, used, left)] in stock order: used = the sum of qty (absent = 1) over the inventory entries
    whose stock_id is the item's id, over one cue map (pass a show view, see show_view); left = qty x per_pack -
    used."""
    used = {}
    for e in lib.get("inventory") or []:
        if isinstance(e, dict) and isinstance(e.get("stock_id"), str):
            used[e["stock_id"]] = used.get(e["stock_id"], 0) + cue_qty(e)
    out = []
    for s in lib.get("stock") or []:
        if isinstance(s, dict):
            u = used.get(s.get("id"), 0)
            out.append((s, u, stock_units(s) - u))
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
        if "show" in lib and (not isinstance(lib["show"], str) or not lib["show"].strip()):
            errs.append('"show": not a show id or name')
        if "show" in lib and not any(k in lib for k in ("inventory", "positions", "modules")):
            warns.append('"show" is set but the import has no inventory, positions or modules for it')
        extra = [k for k in lib if k not in SECTIONS + ("v", "kind", "source", "show")]
        if extra:
            warns.append("top-level field(s) " + ", ".join(repr(k) for k in extra) + " are not imported")
    else:
        for k in REQUIRED:
            if not isinstance(lib.get(k), list):
                errs.append(f'"{k}": missing or not an array')
        for k in ("modules", "stock", "positions", "racks", "ematches"):
            if k in lib and not isinstance(lib[k], list):
                errs.append(f'"{k}": not an array')

    def section(k):
        return lib.get(k) if isinstance(lib.get(k), list) else []

    def positions_of(scope, items, label="positions"):
        """{id: index} of one positions list (a show's, an import's or the legacy global one)."""
        ids = {}
        for i, p in enumerate(items):
            w = f"{scope}{label}[{i}]"
            if not isinstance(p, dict):
                errs.append(f"{w}: not an object")
                continue
            if ident(f"{w}.id", p.get("id")):
                if p["id"] in ids:
                    errs.append(f"{w}: position id {p['id']!r} is used twice ({label}[{ids[p['id']]}])")
                ids.setdefault(p["id"], i)
                w = f"{scope}position {p['id']!r}"
            text(f"{w}.name", p.get("name"))
            if not is_num(p.get("x_m")):
                errs.append(f"{w}.x_m: {p.get('x_m')!r} is not a number (metres along the front)")
            if "depth_m" in p and not is_num(p["depth_m"]):
                errs.append(f"{w}.depth_m: {p['depth_m']!r} is not a number (metres back)")
        return ids

    pos_ids = positions_of("", section("positions"))
    check_pos_refs = not partial or "positions" in lib

    def pos_ref(where, v, ids=None, check=None):
        ids = pos_ids if ids is None else ids
        check = check_pos_refs if check is None else check
        if not isinstance(v, str) or not v:
            errs.append(f"{where}.position_id: {v!r} is not a non-empty string")
        elif check and v not in ids:
            warns.append(f"{where}.position_id: {v!r} is not in the positions")

    def one_of(where, v, known):
        if not isinstance(v, str) or v not in known:
            errs.append(f"{where}: {v!r} is not one of {', '.join(known)}")

    def metres(where, v, zero=False):
        if not (is_num(v) and (v >= 0 if zero else v > 0)):
            errs.append(f"{where}: {v!r} is not a number {'>= 0' if zero else '> 0'} (metres)")

    def angles(where, r):
        for k, lo in (("lean_deg", -45), ("fan_deg", 0)):
            if k in r and not (is_num(r[k]) and lo <= r[k] <= 45):
                errs.append(f"{where}.{k}: {r[k]!r} is not a number {lo} to 45 (degrees)")

    racks = {}           # rack id -> its tube count (None when its size is not valid)
    rack_names = set()
    for i, r in enumerate(section("racks")):
        w = f"racks[{i}]"
        if not isinstance(r, dict):
            errs.append(f"{w}: not an object")
            continue
        text(f"{w}.name", r.get("name"))
        if isinstance(r.get("name"), str):
            n = r["name"].strip().lower()
            if n in rack_names:
                warns.append(f"{w}: another rack is named {r['name']!r} too, so tube labels are not clear")
            rack_names.add(n)
        a = rng(f"{w}.rows", r.get("rows"), 1, RACK_MAX)
        b = rng(f"{w}.cols", r.get("cols"), 1, RACK_MAX)
        for k in ("spacing_m", "spacing_depth_m", "height_m"):
            if k in r:
                metres(f"{w}.{k}", r[k])
        angles(w, r)
        if "first_tube" in r:
            one_of(f"{w}.first_tube", r["first_tube"], RACK_CORNERS)
        if "numbering" in r:
            one_of(f"{w}.numbering", r["numbering"], RACK_NUMBERING)
        text(f"{w}.notes", r.get("notes"), required=False)
        if ident(f"{w}.id", r.get("id")):
            if r["id"] in racks:
                errs.append(f"{w}: rack id {r['id']!r} is used twice")
            racks.setdefault(r["id"], r["rows"] * r["cols"] if a and b else None)
    check_rack_refs = not partial or "racks" in lib

    lengths = set()
    for i, e in enumerate(section("ematches")):
        w = f"ematches[{i}]"
        if not isinstance(e, dict):
            errs.append(f"{w}: not an object")
            continue
        metres(f"{w}.length_m", e.get("length_m"))
        if "count" in e and not (is_int(e["count"]) and e["count"] >= 0):
            errs.append(f"{w}.count: {e['count']!r} is not a whole number >= 0")
        if is_num(e.get("length_m")):
            if e["length_m"] in lengths:
                errs.append(f"{w}: {e['length_m']} m is listed twice")
            lengths.add(e["length_m"])

    def rack_ref(where, v):
        if not isinstance(v, str) or not v:
            errs.append(f"{where}.rack_id: {v!r} is not a non-empty string")
            return False
        if check_rack_refs and v not in racks:
            warns.append(f"{where}.rack_id: {v!r} is not in the racks")
        return True

    def colour_list(where, v):
        if not isinstance(v, list) or not all(isinstance(c, str) for c in v):
            errs.append(f"{where}: {v!r} is not an array of colour names")
            return
        odd = [c for c in v if c.strip().lower() not in COLOURS]
        if odd:
            warns.append(f"{where}: {', '.join(repr(c) for c in odd)} not known (known: {', '.join(COLOURS)}); "
                         "ignored by the preview")

    def burst_word(where, v):
        words = v if isinstance(v, list) and v else [v]
        if not all(isinstance(x, str) for x in words):
            errs.append(f"{where}: {v!r} is not a burst word or an array of them")
            return
        odd = [x for x in words if x.strip().lower() not in BURSTS and x.strip().lower() not in BURST_ALIASES]
        if odd:
            warns.append(f"{where}: {', '.join(repr(x) for x in odd)} not a known burst (known: {', '.join(BURSTS)}); "
                         "ignored by the preview")

    def word(where, v, known):
        if not isinstance(v, str):
            errs.append(f"{where}: {v!r} is not a string")
        elif v.strip().lower() not in known:
            warns.append(f"{where}: {v!r} is not known (known: {', '.join(known)}); ignored by the preview")

    def effect(w, s):
        """The fields a stock item, a segment and a variant share."""
        if "colours" in s:
            colour_list(f"{w}.colours", s["colours"])
        if "burst" in s:
            burst_word(f"{w}.burst", s["burst"])
        if "rising" in s:
            word(f"{w}.rising", s["rising"], RISING)
        if "pattern" in s:
            word(f"{w}.pattern", s["pattern"], PATTERNS)
        if "height_m" in s and not (is_num(s["height_m"]) and s["height_m"] > 0):
            errs.append(f"{w}.height_m: {s['height_m']!r} is not a number > 0")
        if "breaks" in s:
            b = s["breaks"]
            if not isinstance(b, list) or not 1 <= len(b) <= MAX_BREAKS:
                errs.append(f"{w}.breaks: not an array of 1 to {MAX_BREAKS} breaks")
                return
            for k, x in enumerate(b):
                if not isinstance(x, dict):
                    errs.append(f"{w}.breaks[{k}]: not an object")
                    continue
                if "burst" in x:
                    burst_word(f"{w}.breaks[{k}].burst", x["burst"])
                if "colours" in x:
                    colour_list(f"{w}.breaks[{k}].colours", x["colours"])

    variant_names = {}   # stock id -> set of lower-case variant names

    def effect_parts(w, s):
        effect(w, s)
        if "per_pack" in s and not (is_int(s["per_pack"]) and s["per_pack"] >= 1):
            errs.append(f"{w}.per_pack: {s['per_pack']!r} is not a whole number >= 1")
        if "compound" in s and not isinstance(s["compound"], bool):
            errs.append(f"{w}.compound: {s['compound']!r} is not true or false")
        if "segments" in s:
            segs = s["segments"]
            if not isinstance(segs, list) or not segs:
                errs.append(f"{w}.segments: not an array with at least one segment")
            else:
                total, every = 0, True
                for k, g in enumerate(segs):
                    wg = f"{w}.segments[{k}]"
                    if not isinstance(g, dict):
                        errs.append(f"{wg}: not an object")
                        continue
                    text(f"{wg}.name", g.get("name"), required=False)
                    if "shots" in g and not (is_int(g["shots"]) and g["shots"] >= 1):
                        errs.append(f"{wg}.shots: {g['shots']!r} is not a whole number >= 1")
                    if is_int(g.get("shots")):
                        total += g["shots"]
                    else:
                        every = False
                    effect(wg, g)
                if every and is_int(s.get("shots")) and total != s["shots"]:
                    warns.append(f"{w}: the segments add up to {total} shots but shots is {s['shots']}")
        if "variants" in s:
            vs = s["variants"]
            if not isinstance(vs, list) or not vs:
                errs.append(f"{w}.variants: not an array with at least one variant")
                return
            names = set()
            for k, v in enumerate(vs):
                wv = f"{w}.variants[{k}]"
                if not isinstance(v, dict):
                    errs.append(f"{wv}: not an object")
                    continue
                text(f"{wv}.name", v.get("name"))
                if isinstance(v.get("name"), str):
                    n = v["name"].strip().lower()
                    if n in names:
                        errs.append(f"{wv}: the name {v['name']!r} is used twice")
                    names.add(n)
                if "calibre_mm" in v and not (is_num(v["calibre_mm"]) and v["calibre_mm"] > 0):
                    errs.append(f"{wv}.calibre_mm: {v['calibre_mm']!r} is not a number > 0")
                effect(wv, v)
            if isinstance(s.get("id"), str):
                variant_names[s["id"]] = names

    modules = section("modules")

    def module_list(scope, mods):
        """Checks a list of planned modules; {channel: index of the module covering it}."""
        mod_ch = {}
        for i, m in enumerate(mods):
            w = f"{scope}modules[{i}]"
            if not isinstance(m, dict):
                errs.append(f"{w}: not an object")
                continue
            if not isinstance(m.get("type"), str) or not m.get("type"):
                errs.append(f"{w}.type: missing or empty")
            else:
                text(f"{w}.type", m["type"])
            text(f"{w}.name", m.get("name"), required=False)
            if "position_id" in m:
                pos_ref(w, m["position_id"])
            if not rng(f"{w}.channel", m.get("channel"), 0, 199):
                continue
            chans = module_channels(m)
            if chans[-1] > 199:
                errs.append(f"{w}: a 36M on channel {m['channel']} would need channel {chans[-1]} for bank B (0-199)")
                continue
            for c in chans:
                if c in mod_ch:
                    o = mods[mod_ch[c]]
                    errs.append(f"{w}: channel {c} is already covered by {scope}modules[{mod_ch[c]}] "
                                f"({o.get('type')} on channel {o.get('channel')})")
                else:
                    mod_ch[c] = i
        return mod_ch

    mod_ch = module_list("", modules)
    for sh in section("shows"):      # channels a show plans for itself count as planned
        for m in sh.get("modules") if isinstance(sh, dict) and isinstance(sh.get("modules"), list) else []:
            if isinstance(m, dict) and is_int(m.get("channel")):
                for c in module_channels(m):
                    mod_ch.setdefault(c, -1)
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
        if "fired" in s and not (is_int(s["fired"]) and s["fired"] >= 0):
            errs.append(f"{w}.fired: {s['fired']!r} is not a whole number >= 0")
        if "duration_s" in s and not (is_num(s["duration_s"]) and s["duration_s"] >= 0):
            errs.append(f"{w}.duration_s: {s['duration_s']!r} is not a number >= 0")
        if "shots" in s and not (is_int(s["shots"]) and s["shots"] >= 1):
            errs.append(f"{w}.shots: {s['shots']!r} is not a whole number >= 1")
        if "calibre_mm" in s and not (is_num(s["calibre_mm"]) and s["calibre_mm"] > 0):
            errs.append(f"{w}.calibre_mm: {s['calibre_mm']!r} is not a number > 0")
        effect_parts(w, s)
    check_stock_refs = not partial or "stock" in lib

    show_use = []      # [(show name, {stock id: pieces})] for the check across shows

    def cue_map(scope, items, ids, check_pos, collect=None):
        """{(channel, cue): index} of one cue map (a show's, an import's or the legacy global one). With collect
        (a dict), the pieces per stock id go there for the check across shows instead of being checked here."""
        inv = {}
        inv_ids = {}
        tubes = {}       # (rack id, tube) -> the entry using it
        for i, e in enumerate(items):
            w = f"{scope}inventory[{i}]"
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
            if "position_id" in e:
                pos_ref(w, e["position_id"], ids, check_pos)
            if "variant" in e:
                text(f"{w}.variant", e["variant"])
                if isinstance(e["variant"], str) and check_stock_refs and \
                        e["variant"].strip().lower() not in variant_names.get(e.get("stock_id"), set()):
                    warns.append(f"{w}.variant: {e['variant']!r} is not one of its stock item's variants")
            if "tubes" in e and not isinstance(e["tubes"], list):
                errs.append(f"{w}.tubes: not an array")
            elif "tubes" in e:
                for k, t in enumerate(e["tubes"]):
                    wt = f"{w}.tubes[{k}]"
                    if not isinstance(t, dict):
                        errs.append(f"{wt}: not an object")
                        continue
                    known = rack_ref(wt, t.get("rack_id"))
                    if not is_int(t.get("tube")) or t["tube"] < 1:
                        errs.append(f"{wt}.tube: {t.get('tube')!r} is not a whole number >= 1")
                        continue
                    if not known:
                        continue
                    size = racks.get(t["rack_id"])
                    if size is not None and t["tube"] > size:
                        warns.append(f"{wt}: rack {t['rack_id']!r} has only {size} tubes, not a tube {t['tube']}")
                    key = (t["rack_id"], t["tube"])
                    if key in tubes:
                        errs.append(f"{wt}: tube {key[1]} of rack {key[0]!r} is already used by inventory[{tubes[key]}]")
                    tubes.setdefault(key, i)
                if e["tubes"] and len(e["tubes"]) != cue_qty(e):
                    warns.append(f"{w}: {len(e['tubes'])} tube(s) but qty is {cue_qty(e)}")
            if "qty" in e and not (is_int(e["qty"]) and e["qty"] >= 1):
                errs.append(f"{w}.qty: {e['qty']!r} is not a whole number >= 1")
            if "stock_id" in e:
                if not isinstance(e["stock_id"], str) or not e["stock_id"]:
                    errs.append(f"{w}.stock_id: {e['stock_id']!r} is not a non-empty string")
                elif check_stock_refs and e["stock_id"] not in stock_ids:
                    warns.append(f"{w}.stock_id: {e['stock_id']!r} is not in the stock")
        if check_stock_refs:
            for s, used, left in stock_usage({"stock": section("stock"), "inventory": items}):
                if collect is not None:
                    if used and isinstance(s.get("id"), str):
                        collect[s["id"]] = used
                    continue
                if left < 0 and stock_qty(s) >= 0 and isinstance(s.get("id"), str):
                    owned = f"qty is {stock_qty(s)}" if stock_per_pack(s) == 1 else \
                        f"qty x per_pack is {stock_qty(s)} x {stock_per_pack(s)} = {stock_units(s)}"
                    warns.append(f"{scope}stock {s['id']!r}: the cue map uses {used} but {owned}")
        return inv

    inv = cue_map("", section("inventory"), pos_ids, check_pos_refs)
    check_inv_refs = not partial or "inventory" in lib

    scene_ids = {}
    scene_cues = {}     # scene id -> [(where, channel, cue)]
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
            if a and b:
                scene_cues.setdefault(s.get("id"), []).append((we, e["channel"], e["cue"]))
                if partial and check_inv_refs and (e["channel"], e["cue"]) not in inv:
                    warns.append(f"{we}: channel {e['channel']} cue {e['cue']} is not in the inventory")

    for ch, where in sorted(unplanned.items()):
        warns.append(f"channel {ch} is used ({where}, maybe more) but no planned module covers it")

    show_ids = {}
    missing = []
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
        if "archived" in sh and not isinstance(sh["archived"], bool):
            errs.append(f"{w}.archived: {sh['archived']!r} is not true or false")
        for k in ("fired", "last_fired"):
            if k in sh:
                if not isinstance(sh[k], str):
                    errs.append(f"{w}.{k}: {sh[k]!r} is not a date")
                elif not DATE.match(sh[k]):
                    warns.append(f"{w}.{k}: {sh[k]!r} is not a date like 2026-12-31")
        if "fired_pieces" in sh and not (isinstance(sh["fired_pieces"], dict) and
                                         all(is_int(n) and n >= 0 for n in sh["fired_pieces"].values())):
            errs.append(f"{w}.fired_pieces: not an object of whole numbers >= 0")
        if "fired" in sh and sh.get("archived") is not True:
            warns.append(f"{w}: has a fired date but is not archived")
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
        # the show's own cue map; its scenes' events resolve against it
        scope = f"{w}: "
        for k in CUE_MAP_KEYS:
            if k in sh and not isinstance(sh[k], list):
                errs.append(f"{scope}{k}: not an array")
        if isinstance(sh.get("positions"), list):
            sh_pos, sh_check = positions_of(scope, sh["positions"]), True
        else:
            sh_pos, sh_check = pos_ids, check_pos_refs
        mine = sh["modules"] if isinstance(sh.get("modules"), list) else modules
        if mine is not modules:
            module_list(scope, mine)
        seen = set()
        for k, m in enumerate(sh.get("module_positions") if isinstance(sh.get("module_positions"), list) else []):
            wm = f"{scope}module_positions[{k}]"
            if not isinstance(m, dict):
                errs.append(f"{wm}: not an object")
                continue
            if not rng(f"{wm}.channel", m.get("channel"), 0, 199):
                continue
            if m["channel"] in seen:
                errs.append(f"{wm}: channel {m['channel']} is placed twice")
            seen.add(m["channel"])
            if mine and not any(isinstance(x, dict) and x.get("channel") == m["channel"] for x in mine):
                warns.append(f"{wm}: no planned module on channel {m['channel']}")
            pos_ref(wm, m.get("position_id"), sh_pos, sh_check)
        if "wire_slack_m" in sh:
            metres(f"{scope}wire_slack_m", sh["wire_slack_m"], zero=True)
        if "rack_gap_m" in sh:
            metres(f"{scope}rack_gap_m", sh["rack_gap_m"], zero=True)
        seen = set()
        for k, m in enumerate(sh.get("rack_modules") if isinstance(sh.get("rack_modules"), list) else []):
            wm = f"{scope}rack_modules[{k}]"
            if not isinstance(m, dict):
                errs.append(f"{wm}: not an object")
                continue
            known = rack_ref(wm, m.get("rack_id"))
            if "side" in m:
                one_of(f"{wm}.side", m["side"], RACK_SIDES)
            if "gap_m" in m:
                metres(f"{wm}.gap_m", m["gap_m"], zero=True)
            if not rng(f"{wm}.channel", m.get("channel"), 0, 199) or not known:
                continue
            if (m["channel"], m["rack_id"]) in seen:
                errs.append(f"{wm}: channel {m['channel']} is placed twice at rack {m['rack_id']!r}")
            seen.add((m["channel"], m["rack_id"]))
            if mine and not any(isinstance(x, dict) and x.get("channel") == m["channel"] for x in mine):
                warns.append(f"{wm}: no planned module on channel {m['channel']}")
        seen = set()
        for k, a in enumerate(sh.get("rack_angles") if isinstance(sh.get("rack_angles"), list) else []):
            wa = f"{scope}rack_angles[{k}]"
            if not isinstance(a, dict):
                errs.append(f"{wa}: not an object")
                continue
            angles(wa, a)
            if not rack_ref(wa, a.get("rack_id")):
                continue
            if a["rack_id"] in seen:
                errs.append(f"{wa}: rack {a['rack_id']!r} is listed twice")
            seen.add(a["rack_id"])
        if isinstance(sh.get("inventory"), list):
            used = {}
            cues = cue_map(scope, sh["inventory"], sh_pos, sh_check, used)
            if not is_archived(sh):       # an archived show claims no stock
                show_use.append((str(sh.get("name", sh.get("id"))), used))
        else:
            cues = inv
        if not partial:
            for sid in ids:
                for we, ch, cue in scene_cues.get(sid, []):
                    msg = f"{we}: channel {ch} cue {cue} is not in the cue map of show {sh.get('name', sh.get('id'))!r}"
                    if (ch, cue) not in cues and msg not in missing:
                        missing.append(msg)
    warns.extend(missing)
    # stock across shows: every show fires for real and uses up what is on its cues, so the shows together
    # may not need more than is owned and not fired (left = owned - fired - the pieces on cues in all shows
    # that are not archived)
    for s in section("stock") if check_stock_refs else []:
        if not isinstance(s, dict) or not isinstance(s.get("id"), str) or stock_qty(s) < 0:
            continue
        by = [(name, u[s["id"]]) for name, u in show_use if u.get(s["id"])]
        n = sum(k for _, k in by) + stock_fired(s)
        if n > stock_units(s):
            owned = f"{stock_units(s)}" + (f" ({stock_qty(s)} x {stock_per_pack(s)})" if stock_per_pack(s) > 1 else "")
            claims = " + ".join(f"{name} {k}" for name, k in by)
            warns.append(f"stock {s['id']!r} is over by {n - stock_units(s)}: " + (f"{claims}, " if claims else "")
                         + f"you own {owned}" + (f", {stock_fired(s)} fired" if stock_fired(s) else ""))
    return errs, warns


def style_notes(doc):
    """Advice for an assistant's output that is not a rule of the format: ids that are not lowercase slugs."""
    notes = []
    for k in SECTIONS:
        if k in ("modules", "ematches") or not isinstance(doc.get(k), list):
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
