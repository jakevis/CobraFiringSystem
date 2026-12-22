/**
 * Full validation of a library document, as `tools/scenes.py validate`
 * does it (docs/scene-library.md), plus the stock rules: errors (the
 * document is not valid) and warnings (worth knowing). Used before an
 * import is applied. Messages name items by name or id, not by index, so
 * the same problem reads the same before and after an edit.
 */
import { RACK_ANGLE_MAX, BURST_ALIASES, BURST_TYPES, EFFECT_COLOURS, MAX_BREAKS, moduleChannels, PATTERNS, RACK_CORNERS, RACK_MAX, RACK_NUMBERING, RACK_SIDES, RISING_EFFECTS } from "./model";

export interface Validation {
  errors: string[];
  warnings: string[];
}

const T_MAX = 99 * 360000 + 59 * 6000 + 5999; // 99:59:59.99
const SCRIPTS_MAX = 100;
const EVENTS_MAX = 1000;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const show = (v: unknown) => (v === undefined ? "missing" : JSON.stringify(v));

export function validateLibrary(lib: unknown): Validation {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!isObj(lib)) return { errors: ["The document is not a JSON object."], warnings };

  const text = (where: string, v: unknown, required: boolean, csv = false) => {
    if (v === undefined || v === null) {
      if (required) errors.push(`${where}: missing.`);
      return;
    }
    if (typeof v !== "string") {
      errors.push(`${where}: not text.`);
      return;
    }
    const bad = [/,/.test(v) && "a comma", /"/.test(v) && "a quote mark", /[\r\n]/.test(v) && "a line break"].filter(Boolean);
    if (bad.length) errors.push(`${where}: "${v}" contains ${bad.join(" and ")}.`);
    if (csv && /[^\x20-\x7e]/.test(v)) warnings.push(`${where}: "${v}" has characters outside plain ASCII (the remote may not show them).`);
  };
  const range = (where: string, v: unknown, lo: number, hi: number, required: boolean): boolean => {
    if (v === undefined || v === null) {
      if (required) errors.push(`${where}: missing.`);
      return false;
    }
    if (!isInt(v) || v < lo || v > hi) {
      errors.push(`${where}: ${show(v)} is not a whole number ${lo}-${hi}.`);
      return false;
    }
    return true;
  };
  const ident = (where: string, v: unknown): v is string => {
    if (typeof v !== "string" || !v) {
      errors.push(`${where}: id missing or empty.`);
      return false;
    }
    return true;
  };
  const label = (kind: string, i: number, o: Obj) =>
    typeof o.name === "string" && o.name ? `${kind} "${o.name}"` : typeof o.id === "string" && o.id ? `${kind} ${o.id}` : `${kind} ${i + 1}`;

  if (lib.v !== 1) errors.push(`"v" is ${show(lib.v)}, not 1.`);
  for (const k of ["inventory", "scenes", "shows"]) if (!Array.isArray(lib[k])) errors.push(`"${k}": missing or not a list.`);
  if ("modules" in lib && !Array.isArray(lib.modules)) errors.push('"modules": not a list.');
  if ("stock" in lib && !Array.isArray(lib.stock)) errors.push('"stock": not a list.');
  for (const k of ["racks", "ematches"]) if (k in lib && !Array.isArray(lib[k])) errors.push(`"${k}": not a list.`);
  const list = (k: string): unknown[] => (Array.isArray(lib[k]) ? (lib[k] as unknown[]) : []);

  // firing positions: a show's own (or the legacy global list); `scope` prefixes messages
  const positionsOf = (scope: string, raw: unknown): Set<string> => {
    const posIds = new Set<string>();
    if (raw !== undefined && !Array.isArray(raw)) {
      errors.push(`${scope}positions: not a list.`);
      return posIds;
    }
    ((raw as unknown[] | undefined) ?? []).forEach((p, i) => {
      if (!isObj(p)) return errors.push(`${scope}Position ${i + 1}: not an object.`);
      const w = scope + label("Position", i, p);
      if (ident(w, p.id)) {
        if (posIds.has(p.id)) errors.push(`${w}: position id "${p.id}" is used twice.`);
        posIds.add(p.id);
      }
      text(`${w} name`, p.name, true);
      if (!isNum(p.x_m)) errors.push(`${w} x_m: ${show(p.x_m)} is not a number (metres along the front).`);
      if ("depth_m" in p && !isNum(p.depth_m)) errors.push(`${w} depth_m: ${show(p.depth_m)} is not a number (metres back).`);
    });
    return posIds;
  };
  const posRef = (posIds: Set<string>, where: string, v: unknown) => {
    if (typeof v !== "string" || !v) errors.push(`${where} position_id: ${show(v)} is not a position id.`);
    else if (!posIds.has(v)) warnings.push(`${where}: position "${v}" is not in the positions list.`);
  };
  const legacyPos = "positions" in lib ? positionsOf("", lib.positions) : new Set<string>();

  // racks and e-matches
  const oneOf = (where: string, v: unknown, known: readonly string[]) => {
    if (typeof v !== "string" || !known.includes(v)) errors.push(`${where}: ${show(v)} is not one of ${known.join(", ")}.`);
  };
  const above0 = (where: string, v: unknown) => {
    if (!(isNum(v) && v > 0)) errors.push(`${where}: ${show(v)} is not a number above 0 (metres).`);
  };
  const angles = (w: string, r: Record<string, unknown>) => {
    for (const [f, lo] of [["lean_deg", -RACK_ANGLE_MAX], ["fan_deg", 0]] as const) {
      const v = r[f];
      if (f in r && !(isNum(v) && v >= lo && v <= RACK_ANGLE_MAX)) errors.push(`${w} ${f}: ${show(v)} is not a number ${lo} to ${RACK_ANGLE_MAX} (degrees).`);
    }
  };
  /** Rack id -> its name and tube count (null when its size is not valid). */
  const racks = new Map<string, { name: string; size: number | null }>();
  const rackNames = new Set<string>();
  list("racks").forEach((r, i) => {
    if (!isObj(r)) return errors.push(`Rack ${i + 1}: not an object.`);
    const w = label("Rack", i, r);
    text(`${w} name`, r.name, true);
    if (typeof r.name === "string") {
      const n = r.name.trim().toLowerCase();
      if (rackNames.has(n)) warnings.push(`${w}: another rack has the same name, so tube labels are not clear.`);
      rackNames.add(n);
    }
    const a = range(`${w} rows`, r.rows, 1, RACK_MAX, true);
    const b = range(`${w} cols`, r.cols, 1, RACK_MAX, true);
    for (const f of ["spacing_m", "spacing_depth_m", "height_m"]) if (f in r) above0(`${w} ${f}`, r[f]);
    angles(w, r);
    if ("first_tube" in r) oneOf(`${w} first_tube`, r.first_tube, RACK_CORNERS);
    if ("numbering" in r) oneOf(`${w} numbering`, r.numbering, RACK_NUMBERING);
    text(`${w} notes`, r.notes, false);
    if (ident(w, r.id)) {
      if (racks.has(r.id)) errors.push(`${w}: rack id "${r.id}" is used twice.`);
      else racks.set(r.id, { name: String(r.name), size: a && b ? (r.rows as number) * (r.cols as number) : null });
    }
  });
  const matchLengths = new Set<number>();
  list("ematches").forEach((e, i) => {
    const w = `E-matches ${i + 1}`;
    if (!isObj(e)) return errors.push(`${w}: not an object.`);
    above0(`${w} length_m`, e.length_m);
    if ("count" in e && !(isInt(e.count) && e.count >= 0)) errors.push(`${w} count: ${show(e.count)} is not a whole number 0 or more.`);
    if (isNum(e.length_m)) {
      if (matchLengths.has(e.length_m)) errors.push(`${w}: ${e.length_m} m is listed twice.`);
      matchLengths.add(e.length_m);
    }
  });
  const rackRef = (where: string, v: unknown): v is string => {
    if (typeof v !== "string" || !v) {
      errors.push(`${where} rack_id: ${show(v)} is not a rack id.`);
      return false;
    }
    if (!racks.has(v)) warnings.push(`${where}: rack "${v}" is not in the racks list.`);
    return true;
  };

  // modules
  const modules = list("modules");
  const moduleList = (scope: string, raw: unknown[]): Map<number, Obj> => {
    const modCh = new Map<number, Obj>();
    raw.forEach((m, i) => {
      if (!isObj(m)) return errors.push(`${scope}Module ${i + 1}: not an object.`);
      const w = `${scope}${isInt(m.channel) ? `Module on channel ${m.channel}` : `Module ${i + 1}`}`;
      if (typeof m.type !== "string" || !m.type) errors.push(`${w}: type missing or empty.`);
      else text(`${w} type`, m.type, true);
      text(`${w} name`, m.name, false);
      if ("position_id" in m) posRef(legacyPos, w, m.position_id);
      if (!range(`${w} channel`, m.channel, 0, 199, true)) return;
      const chans = moduleChannels({ channel: m.channel as number, type: String(m.type) });
      const last = chans[chans.length - 1];
      if (last > 199) return errors.push(`${w}: a 36M there would need channel ${last} for bank B (0-199).`);
      for (const c of chans) {
        const o = modCh.get(c);
        if (o) errors.push(`${w}: channel ${c} is already covered by the ${String(o.type)} on channel ${String(o.channel)}.`);
        else modCh.set(c, m);
      }
    });
    return modCh;
  };
  const modCh = moduleList("", modules);
  // channels any show plans for itself count as planned
  for (const sh of list("shows"))
    if (isObj(sh) && Array.isArray(sh.modules))
      for (const m of sh.modules) if (isObj(m) && isInt(m.channel)) moduleChannels({ channel: m.channel as number, type: String(m.type) }).forEach((c) => modCh.set(c, m));
  const unplanned = new Map<number, string>();
  const planned = (where: string, ch: number) => {
    if (modules.length && !modCh.has(ch) && !unplanned.has(ch)) unplanned.set(ch, where);
  };

  // a stock item's effect details: wrong types are errors, words the simulation does not know are warnings
  const colourList = (where: string, v: unknown) => {
    if (!Array.isArray(v) || v.some((c) => typeof c !== "string")) return errors.push(`${where}: ${show(v)} is not a list of colour names.`);
    const odd = (v as string[]).filter((c) => !(EFFECT_COLOURS as readonly string[]).includes(c.trim().toLowerCase()));
    if (odd.length) warnings.push(`${where}: ${odd.map((c) => `"${c}"`).join(", ")} not known (known: ${EFFECT_COLOURS.join(", ")}); ignored by the preview.`);
  };
  const burstWord = (where: string, v: unknown) => {
    const words = Array.isArray(v) && v.length ? v : [v];
    if (words.some((x) => typeof x !== "string")) return errors.push(`${where}: ${show(v)} is not a burst word or a list of them.`);
    const odd = (words as string[]).filter((x) => !(BURST_TYPES as readonly string[]).includes(x.trim().toLowerCase()) && !(x.trim().toLowerCase() in BURST_ALIASES));
    if (odd.length) warnings.push(`${where}: ${odd.map((x) => `"${x}"`).join(", ")} not a known burst (known: ${BURST_TYPES.join(", ")}); ignored by the preview.`);
  };
  const word = (where: string, v: unknown, known: readonly string[]) => {
    if (typeof v !== "string") errors.push(`${where}: ${show(v)} is not text.`);
    else if (!known.includes(v.trim().toLowerCase())) warnings.push(`${where}: "${v}" is not known (known: ${known.join(", ")}); ignored by the preview.`);
  };
  const posNum = (where: string, v: unknown) => {
    if (!(isNum(v) && v > 0)) errors.push(`${where}: ${show(v)} is not a number above 0.`);
  };
  /** The fields a stock item, a segment and a variant share. */
  const effect = (w: string, s: Obj) => {
    if ("colours" in s) colourList(`${w} colours`, s.colours);
    if ("burst" in s) burstWord(`${w} burst`, s.burst);
    if ("rising" in s) word(`${w} rising`, s.rising, RISING_EFFECTS);
    if ("pattern" in s) word(`${w} pattern`, s.pattern, PATTERNS);
    if ("height_m" in s) posNum(`${w} height_m`, s.height_m);
    if ("breaks" in s) {
      const b = s.breaks;
      if (!Array.isArray(b) || b.length < 1 || b.length > MAX_BREAKS) return errors.push(`${w} breaks: not a list of 1 to ${MAX_BREAKS} breaks.`);
      b.forEach((x: unknown, k: number) => {
        if (!isObj(x)) return errors.push(`${w} break ${k + 1}: not an object.`);
        if ("burst" in x) burstWord(`${w} break ${k + 1} burst`, x.burst);
        if ("colours" in x) colourList(`${w} break ${k + 1} colours`, x.colours);
      });
    }
  };
  const stockVariantNames = new Map<string, Set<string>>();
  const effectParts = (w: string, s: Obj) => {
    effect(w, s);
    if ("per_pack" in s && !(isInt(s.per_pack) && s.per_pack >= 1)) errors.push(`${w} per_pack: ${show(s.per_pack)} is not a whole number 1 or more.`);
    if ("compound" in s && typeof s.compound !== "boolean") errors.push(`${w} compound: ${show(s.compound)} is not true or false.`);
    if ("segments" in s) {
      const segs = s.segments;
      if (!Array.isArray(segs) || !segs.length) errors.push(`${w} segments: not a list with at least one segment.`);
      else {
        let sum = 0;
        let all = true;
        segs.forEach((g: unknown, k: number) => {
          const wg = `${w} segment ${k + 1}`;
          if (!isObj(g)) return errors.push(`${wg}: not an object.`);
          text(`${wg} name`, g.name, false);
          if ("shots" in g && !(isInt(g.shots) && g.shots >= 1)) errors.push(`${wg} shots: ${show(g.shots)} is not a whole number 1 or more.`);
          if (isInt(g.shots)) sum += g.shots;
          else all = false;
          effect(wg, g);
        });
        if (all && isInt(s.shots) && sum !== s.shots) warnings.push(`${w}: the segments add up to ${sum} shots but the item says ${s.shots}.`);
      }
    }
    if ("variants" in s) {
      const vs = s.variants;
      if (!Array.isArray(vs) || !vs.length) return errors.push(`${w} variants: not a list with at least one variant.`);
      const names = new Set<string>();
      vs.forEach((v: unknown, k: number) => {
        const wv = `${w} variant ${k + 1}`;
        if (!isObj(v)) return errors.push(`${wv}: not an object.`);
        text(`${wv} name`, v.name, true);
        if (typeof v.name === "string") {
          const n = v.name.trim().toLowerCase();
          if (names.has(n)) errors.push(`${wv}: the name "${v.name}" is used twice.`);
          names.add(n);
        }
        if ("calibre_mm" in v) posNum(`${wv} calibre_mm`, v.calibre_mm);
        effect(wv, v);
      });
      if (typeof s.id === "string") stockVariantNames.set(s.id, names);
    }
  };

  // stock
  const stockIds = new Map<string, number>();
  const stockQty = new Map<string, { name: string; qty: number; perPack: number; fired: number }>();
  list("stock").forEach((s, i) => {
    if (!isObj(s)) return errors.push(`Stock item ${i + 1}: not an object.`);
    const w = label("Stock", i, s);
    if (ident(w, s.id)) {
      if (stockIds.has(s.id)) errors.push(`${w}: stock id "${s.id}" is used twice.`);
      else stockIds.set(s.id, i);
    }
    text(`${w} name`, s.name, true, true);
    for (const f of ["category", "supplier", "sku", "notes"]) text(`${w} ${f}`, s[f], false);
    let qty = 1;
    if ("qty" in s) {
      if (!isInt(s.qty) || s.qty < 0) errors.push(`${w} qty: ${show(s.qty)} is not a whole number 0 or more.`);
      else qty = s.qty;
    }
    if ("duration_s" in s && !(isNum(s.duration_s) && s.duration_s >= 0)) errors.push(`${w} duration_s: ${show(s.duration_s)} is not a number 0 or more.`);
    if ("shots" in s && !(isInt(s.shots) && s.shots >= 1)) errors.push(`${w} shots: ${show(s.shots)} is not a whole number 1 or more.`);
    if ("calibre_mm" in s && !(isNum(s.calibre_mm) && s.calibre_mm > 0)) errors.push(`${w} calibre_mm: ${show(s.calibre_mm)} is not a number above 0.`);
    let fired = 0;
    if ("fired" in s) {
      if (!isInt(s.fired) || s.fired < 0) errors.push(`${w} fired: ${show(s.fired)} is not a whole number 0 or more.`);
      else fired = s.fired;
    }
    effectParts(w, s);
    const perPack = isInt(s.per_pack) && s.per_pack >= 1 ? s.per_pack : 1;
    if (typeof s.id === "string" && !stockQty.has(s.id)) stockQty.set(s.id, { name: typeof s.name === "string" ? s.name : s.id, qty, perPack, fired });
  });

  // pieces of each stock item on each show's own cue map, for the check across shows
  const showUse: { name: string; used: Map<string, number> }[] = [];
  // a cue map: a show's (or the legacy global one); returns the channel/cue keys it holds.
  // `used` given: the pieces per stock item go there; else a map over owned warns here.
  const cueMap = (scope: string, raw: unknown, posIds: Set<string>, usedOut?: Map<string, number>): Set<string> => {
    const inv = new Map<string, string>();
    const tubes = new Map<string, string>();
    const invIds = new Set<string>();
    const used = usedOut ?? new Map<string, number>();
    if (raw !== undefined && !Array.isArray(raw)) {
      errors.push(`${scope}inventory: not a list.`);
      return new Set();
    }
    ((raw as unknown[] | undefined) ?? []).forEach((e, i) => {
      if (!isObj(e)) return errors.push(`${scope}Cue entry ${i + 1}: not an object.`);
      const where = scope + (isInt(e.channel) && isInt(e.cue) ? `Cue ${e.channel}/${e.cue}` : label("Cue entry", i, e));
      if (ident(where, e.id)) {
        if (invIds.has(e.id)) errors.push(`${where}: inventory id "${e.id}" is used twice.`);
        invIds.add(e.id);
      }
      const a = range(`${where} channel`, e.channel, 0, 199, true);
      const b = range(`${where} cue`, e.cue, 1, 18, true);
      if (a) planned(where, e.channel as number);
      if (a && b) {
        const key = `${e.channel}/${e.cue}`;
        const other = inv.get(key);
        if (other !== undefined) errors.push(`${scope}Channel ${e.channel} cue ${e.cue} has two entries ("${other}" and "${String(e.name)}").`);
        else inv.set(key, String(e.name));
      }
      text(`${where} name`, e.name, true, true);
      if ("duration_s" in e && !(isNum(e.duration_s) && e.duration_s >= 0)) errors.push(`${where} duration_s: ${show(e.duration_s)} is not a number 0 or more.`);
      text(`${where} notes`, e.notes, false);
      if ("wired" in e && typeof e.wired !== "boolean") errors.push(`${where} wired: ${show(e.wired)} is not true or false.`);
      if ("position_id" in e) posRef(posIds, where, e.position_id);
      if ("variant" in e) {
        text(`${where} variant`, e.variant, true);
        const names = typeof e.stock_id === "string" ? stockVariantNames.get(e.stock_id) : undefined;
        if (typeof e.variant === "string" && (!names || !names.has(e.variant.trim().toLowerCase())))
          warnings.push(`${where} ("${String(e.name)}"): variant "${e.variant}" is not one of its stock item's variants.`);
      }
      if ("stock_id" in e) {
        if (typeof e.stock_id !== "string" || !e.stock_id) errors.push(`${where} stock_id: ${show(e.stock_id)} is not a stock id.`);
        else if (!stockQty.has(e.stock_id)) warnings.push(`${where} ("${String(e.name)}"): stock item "${e.stock_id}" is not in the stock list.`);
        else used.set(e.stock_id, (used.get(e.stock_id) ?? 0) + (isInt(e.qty) && e.qty >= 1 ? e.qty : 1));
      }
      if ("tubes" in e) {
        if (!Array.isArray(e.tubes)) errors.push(`${where} tubes: not a list.`);
        else {
          e.tubes.forEach((t: unknown, k: number) => {
            const wt = `${where} tube ${k + 1}`;
            if (!isObj(t)) return errors.push(`${wt}: not an object.`);
            const known = rackRef(wt, t.rack_id);
            if (!isInt(t.tube) || t.tube < 1) return errors.push(`${wt}: ${show(t.tube)} is not a whole number 1 or more.`);
            if (!known) return;
            const r = racks.get(t.rack_id as string);
            if (r && r.size !== null && t.tube > r.size) warnings.push(`${wt}: rack "${r.name}" has only ${r.size} tubes, not a tube ${t.tube}.`);
            const key = `${String(t.rack_id)}/${t.tube}`;
            const other = tubes.get(key);
            if (other !== undefined) errors.push(`${wt}: tube ${t.tube} of rack "${r?.name ?? String(t.rack_id)}" is already used by ${other}.`);
            else tubes.set(key, where.slice(scope.length));
          });
          const n = isInt(e.qty) && e.qty >= 1 ? e.qty : 1;
          if (e.tubes.length && e.tubes.length !== n) warnings.push(`${where}: ${e.tubes.length} tube${e.tubes.length === 1 ? "" : "s"} but qty is ${n}.`);
        }
      }
      if ("qty" in e && !(isInt(e.qty) && e.qty >= 1)) errors.push(`${where} qty: ${show(e.qty)} is not a whole number 1 or more.`);
    });
    if (!usedOut) for (const [id, n] of used) {
      const s = stockQty.get(id)!;
      const owned = s.qty * s.perPack;
      if (n > owned) warnings.push(`${scope}Stock "${s.name}": ${n} ${n === 1 ? "is" : "are"} on cues but only ${owned} ${owned === 1 ? "is" : "are"} owned.`);
    }
    return new Set(inv.keys());
  };
  const legacyInv = cueMap("", lib.inventory, legacyPos);

  // scenes
  const sceneIds = new Set<string>();
  const sceneCues = new Map<string, { where: string; key: string; channel: number; cue: number }[]>();
  list("scenes").forEach((s, i) => {
    if (!isObj(s)) return errors.push(`Scene ${i + 1}: not an object.`);
    const w = label("Scene", i, s);
    if (ident(w, s.id)) {
      if (sceneIds.has(s.id)) errors.push(`${w}: scene id "${s.id}" is used twice.`);
      sceneIds.add(s.id);
    }
    text(`${w} name`, s.name, true, true);
    range(`${w} trigger_channel`, s.trigger_channel, 0, 199, false);
    const tb = s.trigger_button;
    if (!((isInt(tb) && tb >= 1 && tb <= 18) || tb === "STEP" || tb === "AUTO-FIRE"))
      errors.push(`${w} trigger_button: ${show(tb)} is not 1-18, "STEP" or "AUTO-FIRE".`);
    range(`${w} return_channel`, s.return_channel, 0, 199, false);
    if (!Array.isArray(s.events)) return errors.push(`${w} events: missing or not a list.`);
    if (!s.events.length) warnings.push(`${w}: no events.`);
    if (s.events.length > EVENTS_MAX) warnings.push(`${w}: ${s.events.length} events; the remote's limit is about ${EVENTS_MAX} per script.`);
    s.events.forEach((e: unknown, k: number) => {
      const we = `${w} event ${k + 1}`;
      if (!isObj(e)) return errors.push(`${we}: not an object.`);
      range(`${we} t`, e.t, 0, T_MAX, true);
      const a = range(`${we} channel`, e.channel, 0, 199, true);
      const b = range(`${we} cue`, e.cue, 1, 18, true);
      text(`${we} note`, e.note, false, true);
      if (a) planned(we, e.channel as number);
      if (a && b && typeof s.id === "string") sceneCues.set(s.id, [...(sceneCues.get(s.id) ?? []), { where: we, key: `${e.channel}/${e.cue}`, channel: e.channel as number, cue: e.cue as number }]);
    });
  });
  for (const [ch, where] of [...unplanned].sort((x, y) => x[0] - y[0]))
    warnings.push(`Channel ${ch} is used (${where}, maybe more) but no planned module covers it.`);

  // shows
  const showIds = new Set<string>();
  const missing = new Set<string>();
  list("shows").forEach((sh, i) => {
    if (!isObj(sh)) return errors.push(`Show ${i + 1}: not an object.`);
    const w = label("Show", i, sh);
    if (ident(w, sh.id)) {
      if (showIds.has(sh.id)) errors.push(`${w}: show id "${sh.id}" is used twice.`);
      showIds.add(sh.id);
    }
    text(`${w} name`, sh.name, true);
    if ("archived" in sh && typeof sh.archived !== "boolean") errors.push(`${w} archived: ${show(sh.archived)} is not true or false.`);
    for (const f of ["fired", "last_fired"])
      if (f in sh) {
        if (typeof sh[f] !== "string") errors.push(`${w} ${f}: ${show(sh[f])} is not a date.`);
        else if (!/^\d{4}-\d{2}-\d{2}$/.test(sh[f] as string)) warnings.push(`${w} ${f}: "${sh[f] as string}" is not a date like 2026-12-31.`);
      }
    if ("fired_pieces" in sh && !(isObj(sh.fired_pieces) && Object.values(sh.fired_pieces).every((n) => isInt(n) && n >= 0)))
      errors.push(`${w} fired_pieces: not an object of whole numbers 0 or more.`);
    if ("fired" in sh && sh.archived !== true) warnings.push(`${w}: has a fired date but is not archived.`);
    if (!Array.isArray(sh.scene_ids)) return errors.push(`${w} scene_ids: missing or not a list.`);
    for (const sid of sh.scene_ids) if (typeof sid !== "string" || !sceneIds.has(sid)) errors.push(`${w}: scene ${show(sid)} does not exist.`);
    if (sh.scene_ids.length > SCRIPTS_MAX) errors.push(`${w}: ${sh.scene_ids.length} scenes; the remote holds at most ${SCRIPTS_MAX} scripts.`);
    if (!sh.scene_ids.length) warnings.push(`${w}: no scenes.`);
    // the show's own cue map; events resolve against it (or the legacy global one if the show has none)
    const scope = `${w}: `;
    const posIds = "positions" in sh ? positionsOf(scope, sh.positions) : legacyPos;
    if ("modules" in sh) {
      if (!Array.isArray(sh.modules)) errors.push(`${scope}modules: not a list.`);
      else moduleList(scope, sh.modules);
    }
    const mine = Array.isArray(sh.modules) ? sh.modules : modules;
    if ("module_positions" in sh) {
      if (!Array.isArray(sh.module_positions)) errors.push(`${scope}module_positions: not a list.`);
      else {
        const seen = new Set<number>();
        sh.module_positions.forEach((m: unknown, k: number) => {
          if (!isObj(m)) return errors.push(`${scope}module position ${k + 1}: not an object.`);
          const wm = `${scope}Module position on channel ${String(m.channel)}`;
          if (!range(`${wm} channel`, m.channel, 0, 199, true)) return;
          if (seen.has(m.channel as number)) errors.push(`${wm}: channel ${String(m.channel)} is placed twice.`);
          seen.add(m.channel as number);
          if (mine.length && !mine.some((x) => isObj(x) && x.channel === m.channel)) warnings.push(`${wm}: no planned module on channel ${String(m.channel)}.`);
          posRef(posIds, wm, m.position_id);
        });
      }
    }
    if ("wire_slack_m" in sh && !(isNum(sh.wire_slack_m) && sh.wire_slack_m >= 0)) errors.push(`${scope}wire_slack_m: ${show(sh.wire_slack_m)} is not a number 0 or more (metres).`);
    if ("rack_gap_m" in sh && !(isNum(sh.rack_gap_m) && sh.rack_gap_m >= 0)) errors.push(`${scope}rack_gap_m: ${show(sh.rack_gap_m)} is not a number 0 or more (metres).`);
    if ("rack_modules" in sh) {
      if (!Array.isArray(sh.rack_modules)) errors.push(`${scope}rack_modules: not a list.`);
      else {
        const seen = new Set<string>();
        sh.rack_modules.forEach((m: unknown, k: number) => {
          const wm = `${scope}rack module ${k + 1}`;
          if (!isObj(m)) return errors.push(`${wm}: not an object.`);
          const known = rackRef(wm, m.rack_id);
          if ("side" in m) oneOf(`${wm} side`, m.side, RACK_SIDES);
          if ("gap_m" in m && !(isNum(m.gap_m) && m.gap_m >= 0)) errors.push(`${wm} gap_m: ${show(m.gap_m)} is not a number 0 or more (metres).`);
          if (!range(`${wm} channel`, m.channel, 0, 199, true) || !known) return;
          const key = `${String(m.channel)}/${String(m.rack_id)}`;
          if (seen.has(key)) errors.push(`${wm}: channel ${String(m.channel)} is placed twice at rack "${racks.get(m.rack_id as string)?.name ?? String(m.rack_id)}".`);
          seen.add(key);
          if (mine.length && !mine.some((x) => isObj(x) && x.channel === m.channel)) warnings.push(`${wm}: no planned module on channel ${String(m.channel)}.`);
        });
      }
    }
    if ("rack_angles" in sh) {
      if (!Array.isArray(sh.rack_angles)) errors.push(`${scope}rack_angles: not a list.`);
      else {
        const seen = new Set<string>();
        sh.rack_angles.forEach((a: unknown, k: number) => {
          const wa = `${scope}rack angle ${k + 1}`;
          if (!isObj(a)) return errors.push(`${wa}: not an object.`);
          angles(wa, a);
          if (!rackRef(wa, a.rack_id)) return;
          if (seen.has(a.rack_id)) errors.push(`${wa}: rack "${racks.get(a.rack_id)?.name ?? a.rack_id}" is listed twice.`);
          seen.add(a.rack_id);
        });
      }
    }
    let cues = legacyInv;
    if ("inventory" in sh) {
      const used = new Map<string, number>();
      cues = cueMap(scope, sh.inventory, posIds, used);
      // an archived show claims no stock
      if (sh.archived !== true) showUse.push({ name: typeof sh.name === "string" ? sh.name : String(sh.id), used });
    }
    for (const sid of sh.scene_ids) {
      if (typeof sid !== "string") continue;
      for (const e of sceneCues.get(sid) ?? []) if (!cues.has(e.key)) missing.add(`${e.where}: channel ${e.channel} cue ${e.cue} is not in the cue map of show ${JSON.stringify(sh.name ?? sh.id)}.`);
    }
  });
  warnings.push(...missing);

  // stock across shows: every show uses up what is on its cues, so left is owned minus fired minus the
  // pieces on cues in all shows that are not archived
  for (const [id, s] of stockQty) {
    const by = showUse.filter((x) => (x.used.get(id) ?? 0) > 0);
    const n = by.reduce((t, x) => t + x.used.get(id)!, 0);
    const owned = s.qty * s.perPack;
    if (n + s.fired > owned) {
      const claims = by.map((x) => `${x.name} ${x.used.get(id)}`).join(" + ");
      warnings.push(`Stock "${s.name}" is over by ${n + s.fired - owned}: ${claims ? `${claims}, ` : ""}you own ${owned}${s.fired ? `, ${s.fired} fired` : ""}.`);
    }
  }

  return { errors, warnings };
}
