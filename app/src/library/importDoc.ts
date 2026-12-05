/**
 * Import by paste: an assistant (or a person) turns an order sheet, a
 * wiring plan or scene ideas into an import document, the same JSON as the
 * library with "v":1 and any subset of the sections stock, modules,
 * inventory, scenes, shows. The pasted text may wrap it in prose or a
 * ```json fence. Pure functions; the screen is ImportScreen.tsx.
 *
 * Two ways to apply it (docs/scene-library.md, "Import"):
 * - "add": section by section, items matched by id (modules by channel);
 *   a matched item's fields are replaced by the pasted ones, fields only
 *   the existing item has are kept; new items are appended. A pasted cue
 *   entry takes its channel and cue from another entry holding them; a
 *   pasted module replaces the modules it overlaps.
 * - "replace": each section in the paste replaces that whole section.
 * Either way the result must pass full validation, and it is one write.
 */
import { Library, moduleChannels, parseLibrary } from "./model";
import { invKey, ItemKey, modKey, sameItem, sceneKey, showKey, stockKey } from "./sync";
import { validateLibrary } from "./validate";

export const IMPORT_SECTIONS = ["stock", "modules", "inventory", "scenes", "shows"] as const;
export type ImportSection = (typeof IMPORT_SECTIONS)[number];
export type ImportMode = "add" | "replace";

/** Plain words for the two modes, from the contract. */
export const MODE_TEXT: Record<ImportMode, { title: string; line: string }> = {
  add: {
    title: "Add items",
    line: "Adds new items and updates the ones with the same id; everything else in the library stays.",
  },
  replace: {
    title: "Replace with",
    line: "Each section in the paste replaces that whole section of the library; sections not in the paste stay as they are.",
  },
};

export const SECTION_TITLE: Record<ImportSection, string> = {
  stock: "Stock",
  modules: "Modules",
  inventory: "Cues",
  scenes: "Scenes",
  shows: "Shows",
};

export interface ImportDoc {
  /** The sections present in the paste (each a list of objects). */
  sections: Partial<Record<ImportSection, Record<string, unknown>[]>>;
  source?: string;
}

export type FindResult = { ok: true; doc: ImportDoc } | { ok: false; error: string };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** End index (exclusive) of the balanced {...} starting at `start`, minding strings; -1 if it never closes. */
function objectEnd(text: string, start: number): number {
  let depth = 0;
  let inStr = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (c === "\\") i++;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

const CURLY = /[“”„‟″]/;
const CURLY_ALL = /[“”„‟″]/g;

function tryParse(s: string): { ok: true; value: unknown } | { ok: false; error: string } {
  try {
    return { ok: true, value: JSON.parse(s) };
  } catch (e) {
    // Smart quotes from a notes app or a keyboard: names cannot hold quote marks anyway.
    if (CURLY.test(s)) {
      try {
        return { ok: true, value: JSON.parse(s.replace(CURLY_ALL, '"')) };
      } catch {
        /* report the first error */
      }
    }
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * The first top-level JSON object in the text with "v":1, checked for the
 * import's shape. A clear error when there is none or it is not valid JSON.
 */
export function findImport(text: string): FindResult {
  let firstBad: string | null = null;
  let sawVOther = false;
  let i = text.indexOf("{");
  while (i >= 0) {
    const end = objectEnd(text, i);
    if (end < 0) {
      if (/"v"\s*:/.test(text.slice(i)) && !firstBad) firstBad = "The JSON never closes (a } is missing); was the answer cut off?";
      break;
    }
    const chunk = text.slice(i, end);
    const p = tryParse(chunk);
    if (p.ok && isObj(p.value)) {
      if (p.value.v === 1) return checkShape(p.value);
      sawVOther = sawVOther || "v" in p.value;
      i = text.indexOf("{", end);
      continue;
    }
    if (!p.ok && /"v"\s*:\s*1\b/.test(chunk) && !firstBad) firstBad = `The import is not valid JSON: ${p.error}`;
    i = text.indexOf("{", i + 1);
  }
  if (firstBad) return { ok: false, error: firstBad };
  if (sawVOther) return { ok: false, error: 'Found JSON, but not a library import: it needs "v":1 at the top.' };
  return { ok: false, error: 'No import found. Paste the assistant\'s whole answer: it should contain a JSON block starting with {"v":1.' };
}

function checkShape(o: Obj): FindResult {
  const sections: ImportDoc["sections"] = {};
  const problems: string[] = [];
  for (const k of IMPORT_SECTIONS) {
    if (!(k in o)) continue;
    const v = o[k];
    if (!Array.isArray(v)) problems.push(`"${k}" is not a list.`);
    else if (v.some((x) => !isObj(x))) problems.push(`"${k}" has entries that are not objects.`);
    else sections[k] = v as Obj[];
  }
  if (problems.length) return { ok: false, error: `The import is not in the right shape: ${problems.join(" ")}` };
  if (!Object.keys(sections).length)
    return { ok: false, error: "The import has none of the sections stock, modules, inventory, scenes or shows, so there is nothing to apply." };
  return { ok: true, doc: { sections, source: typeof o.source === "string" ? o.source : undefined } };
}

// ---------------------------------------------------------------- merge

export interface SectionChange {
  section: ImportSection;
  added: string[];
  updated: string[];
  /** Pasted items identical to what the library has. */
  unchanged: number;
  /** Removed (replace), or taken over (add: another entry's channel and cue, an overlapped module). */
  removed: string[];
}

export interface ImportResult {
  lib: Library;
  changes: SectionChange[];
  /** Item keys the import changes (for the sync engine). */
  keys: ItemKey[];
  errors: string[];
  /** Warnings the import brings that the library did not already have. */
  warnings: string[];
  /** Warnings the library had before (still there after). */
  oldWarnings: number;
}

const idOf = (x: Obj) => (typeof x.id === "string" ? x.id : String(x.id));
const nameOf = (x: Obj) => (typeof x.name === "string" && x.name ? x.name : idOf(x));
const cueName = (x: Obj) => `${String(x.channel)}/${String(x.cue)} ${nameOf(x)}`;
const modName = (x: Obj) => [`Ch ${String(x.channel)}`, x.type, x.name].filter((s) => s !== undefined && s !== "").join(" ");

function describe(section: ImportSection, x: Obj): string {
  if (section === "inventory") return cueName(x);
  if (section === "modules") return modName(x);
  return nameOf(x);
}

function keyOf(section: ImportSection, x: Obj): ItemKey {
  if (section === "modules") return modKey(x.channel as number);
  const id = idOf(x);
  return section === "stock" ? stockKey(id) : section === "inventory" ? invKey(id) : section === "scenes" ? sceneKey(id) : showKey(id);
}

const matchKey = (section: ImportSection, x: Obj) => (section === "modules" ? `ch:${String(x.channel)}` : `id:${idOf(x)}`);

function current(lib: Library, section: ImportSection): Obj[] {
  return ((lib[section] as Obj[] | undefined) ?? []) as Obj[];
}

/** Add mode for one section: match, update (fields replaced, others kept), append. */
function addSection(section: ImportSection, before: Obj[], pasted: Obj[]): Obj[] {
  const list = before.map((x) => ({ ...x }));
  const index = new Map(list.map((x, i) => [matchKey(section, x), i]));
  for (const p of pasted) {
    const i = index.get(matchKey(section, p));
    if (i !== undefined) list[i] = { ...list[i], ...p };
    else {
      index.set(matchKey(section, p), list.length);
      list.push({ ...p });
    }
  }
  const pastedKeys = new Set(pasted.map((p) => matchKey(section, p)));
  const gone = new Set<Obj>();
  if (section === "inventory") {
    // A pasted entry takes its channel and cue from any other entry holding them.
    const taken = new Set(list.filter((x) => pastedKeys.has(matchKey(section, x))).map((x) => `${String(x.channel)}/${String(x.cue)}`));
    for (const x of list) if (!pastedKeys.has(matchKey(section, x)) && taken.has(`${String(x.channel)}/${String(x.cue)}`)) gone.add(x);
  } else if (section === "modules") {
    // A pasted module replaces the module(s) it overlaps on other channels.
    const covered = new Set<number>();
    for (const x of list)
      if (pastedKeys.has(matchKey(section, x)) && typeof x.channel === "number") moduleChannels({ channel: x.channel, type: String(x.type) }).forEach((c) => covered.add(c));
    for (const x of list) {
      if (pastedKeys.has(matchKey(section, x)) || typeof x.channel !== "number") continue;
      if (moduleChannels({ channel: x.channel, type: String(x.type) }).some((c) => covered.has(c))) gone.add(x);
    }
  }
  return list.filter((x) => !gone.has(x));
}

/** What applying `doc` to `lib` in `mode` gives, with a per-section summary, errors and warnings. */
export function applyImport(lib: Library, doc: ImportDoc, mode: ImportMode): ImportResult {
  let next: Library = { ...lib };
  const changes: SectionChange[] = [];
  const keys = new Set<ItemKey>();
  for (const section of IMPORT_SECTIONS) {
    const pasted = doc.sections[section];
    if (!pasted) continue;
    const before = current(lib, section);
    let after: Obj[];
    if (mode === "replace") after = pasted.map((x) => ({ ...x }));
    else after = addSection(section, before, pasted);
    next = { ...next, [section]: after };

    const beforeBy = new Map(before.map((x) => [matchKey(section, x), x]));
    const afterBy = new Map(after.map((x) => [matchKey(section, x), x]));
    const pastedKeys = new Set(pasted.map((x) => matchKey(section, x)));
    const change: SectionChange = { section, added: [], updated: [], unchanged: 0, removed: [] };
    for (const x of after) {
      const old = beforeBy.get(matchKey(section, x));
      if (!old) change.added.push(describe(section, x));
      else if (!sameItem(old, x)) change.updated.push(describe(section, x));
      else if (pastedKeys.has(matchKey(section, x))) change.unchanged++;
      if (!old || !sameItem(old, x)) keys.add(keyOf(section, x));
    }
    for (const x of before) {
      if (afterBy.has(matchKey(section, x))) continue;
      change.removed.push(describe(section, x));
      keys.add(keyOf(section, x));
    }
    changes.push(change);
  }
  const v = validateLibrary(next);
  const had = new Set(validateLibrary(lib).warnings);
  return {
    lib: parseLibrary(next),
    changes,
    keys: [...keys],
    errors: v.errors,
    warnings: v.warnings.filter((w) => !had.has(w)),
    oldWarnings: v.warnings.filter((w) => had.has(w)).length,
  };
}

/** Totals for a one-line summary ("12 added, 3 updated, 1 removed"). */
export function changeTotals(changes: SectionChange[]) {
  return changes.reduce(
    (t, c) => ({ added: t.added + c.added.length, updated: t.updated + c.updated.length, removed: t.removed + c.removed.length }),
    { added: 0, updated: 0, removed: 0 },
  );
}
