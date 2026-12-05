/**
 * Full validation of a library document, as `tools/scenes.py validate`
 * does it (docs/scene-library.md), plus the stock rules: errors (the
 * document is not valid) and warnings (worth knowing). Used before an
 * import is applied. Messages name items by name or id, not by index, so
 * the same problem reads the same before and after an edit.
 */
import { moduleChannels } from "./model";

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
  const list = (k: string): unknown[] => (Array.isArray(lib[k]) ? (lib[k] as unknown[]) : []);

  // modules
  const modCh = new Map<number, Obj>();
  const modules = list("modules");
  modules.forEach((m, i) => {
    if (!isObj(m)) return errors.push(`Module ${i + 1}: not an object.`);
    const w = isInt(m.channel) ? `Module on channel ${m.channel}` : `Module ${i + 1}`;
    if (typeof m.type !== "string" || !m.type) errors.push(`${w}: type missing or empty.`);
    else text(`${w} type`, m.type, true);
    text(`${w} name`, m.name, false);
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
  const unplanned = new Map<number, string>();
  const planned = (where: string, ch: number) => {
    if (modules.length && !modCh.has(ch) && !unplanned.has(ch)) unplanned.set(ch, where);
  };

  // stock
  const stockIds = new Map<string, number>();
  const stockQty = new Map<string, { name: string; qty: number }>();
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
    if (typeof s.id === "string" && !stockQty.has(s.id)) stockQty.set(s.id, { name: typeof s.name === "string" ? s.name : s.id, qty });
  });

  // inventory
  const inv = new Map<string, string>();
  const invIds = new Set<string>();
  const used = new Map<string, number>();
  list("inventory").forEach((e, i) => {
    if (!isObj(e)) return errors.push(`Cue entry ${i + 1}: not an object.`);
    const where = isInt(e.channel) && isInt(e.cue) ? `Cue ${e.channel}/${e.cue}` : label("Cue entry", i, e);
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
      if (other !== undefined) errors.push(`Channel ${e.channel} cue ${e.cue} has two entries ("${other}" and "${String(e.name)}").`);
      else inv.set(key, String(e.name));
    }
    text(`${where} name`, e.name, true, true);
    if ("duration_s" in e && !(isNum(e.duration_s) && e.duration_s >= 0)) errors.push(`${where} duration_s: ${show(e.duration_s)} is not a number 0 or more.`);
    text(`${where} notes`, e.notes, false);
    if ("wired" in e && typeof e.wired !== "boolean") errors.push(`${where} wired: ${show(e.wired)} is not true or false.`);
    if ("stock_id" in e) {
      if (typeof e.stock_id !== "string" || !e.stock_id) errors.push(`${where} stock_id: ${show(e.stock_id)} is not a stock id.`);
      else if (!stockQty.has(e.stock_id)) warnings.push(`${where} ("${String(e.name)}"): stock item "${e.stock_id}" is not in the stock list.`);
      else used.set(e.stock_id, (used.get(e.stock_id) ?? 0) + 1);
    }
  });
  for (const [id, n] of used) {
    const s = stockQty.get(id)!;
    if (n > s.qty) warnings.push(`Stock "${s.name}": ${n} cues use it but only ${s.qty} ${s.qty === 1 ? "is" : "are"} owned.`);
  }

  // scenes
  const sceneIds = new Set<string>();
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
      if (a && b && !inv.has(`${e.channel}/${e.cue}`)) warnings.push(`${we}: channel ${e.channel} cue ${e.cue} is not in the inventory.`);
    });
  });
  for (const [ch, where] of [...unplanned].sort((x, y) => x[0] - y[0]))
    warnings.push(`Channel ${ch} is used (${where}, maybe more) but no planned module covers it.`);

  // shows
  const showIds = new Set<string>();
  list("shows").forEach((sh, i) => {
    if (!isObj(sh)) return errors.push(`Show ${i + 1}: not an object.`);
    const w = label("Show", i, sh);
    if (ident(w, sh.id)) {
      if (showIds.has(sh.id)) errors.push(`${w}: show id "${sh.id}" is used twice.`);
      showIds.add(sh.id);
    }
    text(`${w} name`, sh.name, true);
    if (!Array.isArray(sh.scene_ids)) return errors.push(`${w} scene_ids: missing or not a list.`);
    for (const sid of sh.scene_ids) if (typeof sid !== "string" || !sceneIds.has(sid)) errors.push(`${w}: scene ${show(sid)} does not exist.`);
    if (sh.scene_ids.length > SCRIPTS_MAX) errors.push(`${w}: ${sh.scene_ids.length} scenes; the remote holds at most ${SCRIPTS_MAX} scripts.`);
    if (!sh.scene_ids.length) warnings.push(`${w}: no scenes.`);
  });

  return { errors, warnings };
}
