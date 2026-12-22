/**
 * Export and import files (docs/scene-library.md, "Export files").
 *
 * An export file is a library document ("v":1) with a small header:
 *   {"cobra_export":1, "kind":"show"|"library", "exported":"YYYY-MM-DD",
 *    "app_version":"0.1.0", "source_rev":12, "v":1, "stock":[...], ...}
 * A show export holds the show (cue map, positions, module positions and
 * its archived / fired fields), its scenes, the stock items its cues use
 * (whole), the planned modules and the racks it needs. A library export is the whole
 * document. Either is a valid library on its own.
 *
 * Importing never overwrites without being asked. Per item:
 * - the same as what is there: skipped;
 * - new: added (with its own id);
 * - a show or scene with the same id or name but different content: added
 *   as a copy with a new id and " (imported)" on its name, unless the person
 *   picks Replace for it;
 * - a stock item with the same id but a different definition: the existing
 *   one is kept, unless Replace (which takes the file's definition but keeps
 *   the owned and fired counts here); the same for a planned module on the
 *   same channel, or one whose channels another module covers, and for a
 *   rack with the same id or name;
 * - e-matches (library files only): lengths not listed here are added; the
 *   counts here never change.
 * A library export can also replace the whole library (a separate, clearly
 * confirmed choice). Pure functions; the screen is ImportScreen.tsx.
 */
import { findV1Object } from "./importDoc";
import { Library, moduleChannels, newId, parseLibrary, PlannedModule, Rack, Scene, Show, StockItem, todayIso } from "./model";
import { cueTubes } from "./racks";
import { differingKeys, ItemKey, sameItem } from "./sync";
import { validateLibrary } from "./validate";

export const EXPORT_VERSION = 1;
export type ExportKind = "show" | "library";
/** Header fields of an export file: never copied into the library. */
export const HEADER_KEYS = ["cobra_export", "kind", "exported", "app_version", "source_rev", "show_name"] as const;
/** The suffix a copy gets when an item with its id or name is already there. */
export const COPY_SUFFIX = "(imported)";

type Obj = Record<string, unknown>;
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

export interface ExportMeta {
  appVersion: string;
  /** The bridge rev the library was read at (null: never saved there). */
  rev: number | null;
  /** YYYY-MM-DD; today when absent. */
  date?: string;
}

function header(kind: ExportKind, meta: ExportMeta): Obj {
  return { cobra_export: EXPORT_VERSION, kind, exported: meta.date ?? todayIso(), app_version: meta.appVersion, source_rev: meta.rev };
}

/** The channels a show uses: its cues, its scenes' events and its module positions. */
function showChannels(lib: Library, show: Show): Set<number> {
  const out = new Set<number>();
  for (const i of show.inventory ?? []) if (typeof i.channel === "number") out.add(i.channel);
  for (const m of show.module_positions ?? []) if (typeof m.channel === "number") out.add(m.channel);
  for (const sid of show.scene_ids) for (const e of lib.scenes.find((s) => s.id === sid)?.events ?? []) if (typeof e.channel === "number") out.add(e.channel);
  return out;
}

/** One show and everything needed to recreate it elsewhere, as an export document. Null when there is no such show. */
export function exportShow(lib: Library, showId: string, meta: ExportMeta): Obj | null {
  const show = lib.shows.find((s) => s.id === showId);
  if (!show) return null;
  const sceneIds = [...new Set(show.scene_ids)];
  const scenes = sceneIds.map((id) => lib.scenes.find((s) => s.id === id)).filter((s): s is Scene => !!s);
  const stockIds = new Set((show.inventory ?? []).map((i) => i.stock_id).filter((x): x is string => typeof x === "string"));
  const stock = (lib.stock ?? []).filter((s) => stockIds.has(s.id));
  const chans = showChannels(lib, show);
  // a show with its own module list carries it
  const modules = (show.modules ? [] : (lib.modules ?? [])).filter((m) => typeof m.channel === "number" && moduleChannels(m).some((c) => chans.has(c)));
  const rackIds = new Set([...(show.inventory ?? []).flatMap((i) => cueTubes(i).map((t) => t.rack_id)), ...(show.rack_modules ?? []).map((m) => m.rack_id), ...(show.rack_angles ?? []).map((a) => a.rack_id)]);
  const racks = (lib.racks ?? []).filter((r) => rackIds.has(r.id));
  return clone({ ...header("show", meta), show_name: show.name, v: 1, stock, modules, ...(racks.length ? { racks } : {}), scenes, shows: [show], inventory: [] });
}

/** The whole library as an export document. */
export function exportLibrary(lib: Library, meta: ExportMeta): Obj {
  const body: Obj = clone(lib);
  for (const k of HEADER_KEYS) delete body[k];
  return { ...header("library", meta), ...body, v: 1 };
}

/** "cobra-show-christmas-2026-12-21.json", "cobra-library-2026-12-21.json". */
export function exportFileName(kind: ExportKind, name: string | null, date = todayIso()): string {
  const slug = (name ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return kind === "show" ? `cobra-show-${slug || "show"}-${date}.json` : `cobra-library-${date}.json`;
}

/** The file's text: indented JSON, easy to read and to paste back. */
export function exportText(doc: Obj): string {
  return `${JSON.stringify(doc, null, 2)}\n`;
}

/** Bytes the library takes on the bridge (compact JSON, UTF-8), as the app sends it. */
export function libraryBytes(lib: Library): number {
  const s = JSON.stringify(lib);
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

/** "28 KB" (1 KB = 1024 bytes, rounded up so a nearly full store never reads as having room). */
export function kbText(bytes: number): string {
  return `${Math.max(1, Math.ceil(bytes / 1024))} KB`;
}

// ---------------------------------------------------------------- reading a file

export interface ExportFile {
  kind: ExportKind;
  exported: string | null;
  appVersion: string | null;
  sourceRev: number | null;
  /** For a show export, the show's name. */
  showName: string | null;
  /** The library document in the file (header removed). */
  lib: Library;
}

export type ReadExport = { ok: true; file: ExportFile } | { ok: false; error: string } | { ok: "not-export" };

/** Whether a parsed JSON object is an export file (has "cobra_export"). */
export const isExportObject = (o: Obj): boolean => "cobra_export" in o;

/**
 * An export file in text (the file, or the same JSON pasted, prose around
 * it allowed). "not-export" when the JSON found is a plain import document.
 */
export function readExport(text: string): ReadExport {
  const found = findV1Object(text);
  if (!found.ok) return found;
  return readExportObject(found.value);
}

export function readExportObject(o: Obj): ReadExport {
  if (!isExportObject(o)) return { ok: "not-export" };
  if (o.cobra_export !== EXPORT_VERSION)
    return { ok: false, error: `This file is export version ${JSON.stringify(o.cobra_export)}; this app reads version ${EXPORT_VERSION}. Update the app.` };
  if (o.kind !== "show" && o.kind !== "library") return { ok: false, error: `This file's kind is ${JSON.stringify(o.kind)}, not "show" or "library".` };
  for (const k of ["scenes", "shows"]) if (!Array.isArray(o[k])) return { ok: false, error: `The file has no "${k}" list.` };
  if (o.kind === "show" && (o.shows as unknown[]).length !== 1) return { ok: false, error: "A show file should hold exactly one show." };
  const body: Obj = { ...o };
  for (const k of HEADER_KEYS) delete body[k];
  if (!Array.isArray(body.inventory)) body.inventory = [];
  return {
    ok: true,
    file: {
      kind: o.kind,
      exported: typeof o.exported === "string" ? o.exported : null,
      appVersion: typeof o.app_version === "string" ? o.app_version : null,
      sourceRev: typeof o.source_rev === "number" ? o.source_rev : null,
      showName: typeof o.show_name === "string" ? o.show_name : null,
      lib: parseLibrary(body),
    },
  };
}

// ---------------------------------------------------------------- the merge

export type ExportSection = "stock" | "modules" | "racks" | "ematches" | "scenes" | "shows";
export const EXPORT_SECTIONS: ExportSection[] = ["shows", "scenes", "stock", "modules", "racks", "ematches"];
export const EXPORT_SECTION_TITLE: Record<ExportSection, string> = { shows: "Shows", scenes: "Scenes", stock: "Stock", modules: "Modules", racks: "Racks", ematches: "E-matches" };

/** new: added. same: already here, skipped. differs: something with the same id, name or channel is different. */
export type ItemStatus = "new" | "same" | "differs";
/** What happens to it: add, skip, keep the library's, add as a copy, or replace the library's. */
export type ItemAction = "add" | "skip" | "keep" | "copy" | "replace";

export interface PlanItem {
  section: ExportSection;
  /** Stable key for the Replace choice: section and the file's id (or channel). */
  key: string;
  name: string;
  status: ItemStatus;
  action: ItemAction;
  /** For differs: the library's item it was matched with, by id, name or channel. */
  existing?: string;
  matchedBy?: "id" | "name" | "channel";
  /** The new name, for a copy. */
  copyName?: string;
  /** Replace can be picked for it. */
  canReplace: boolean;
}

export interface ExportImportResult {
  lib: Library;
  items: PlanItem[];
  keys: ItemKey[];
  errors: string[];
  /** Warnings the import brings (not ones the library already had). */
  warnings: string[];
  /** Size after, in bytes, on the bridge. */
  bytes: number;
}

const norm = (v: unknown) => (typeof v === "string" ? v.trim().toLowerCase() : "");
const withoutId = <T extends Obj>(x: T): Obj => {
  const c: Obj = { ...x };
  delete c.id;
  return c;
};
/** A stock item's definition: everything but the owned and fired counts (a show import never changes those). */
const stockDef = (x: StockItem): Obj => {
  const c: Obj = { ...x };
  delete c.qty;
  delete c.fired;
  return c;
};
const modName = (m: PlannedModule) => [`Ch ${m.channel}`, m.type, m.name].filter((s) => s !== undefined && s !== "").join(" ");

/** A name not used by any of `taken`: "Christmas (imported)", then "Christmas (imported 2)". */
function freeName(name: string, taken: string[]): string {
  const used = new Set(taken.map(norm));
  for (let n = 1; ; n++) {
    const candidate = `${name} ${n === 1 ? COPY_SUFFIX : `(imported ${n})`}`;
    if (!used.has(norm(candidate))) return candidate;
  }
}

/** A new id that is not in `taken`. */
function freeId(prefix: string, taken: Set<string>): string {
  let id = newId(prefix);
  while (taken.has(id)) id = newId(prefix);
  return id;
}

/**
 * The library after importing `file` with the merge rules above, and what
 * happens to each item. `replace`: the keys (PlanItem.key) the person chose
 * Replace for. `maxBytes`: the bridge's limit, to say when it will not fit.
 */
export function applyExportFile(lib0: Library, file: ExportFile, replace: ReadonlySet<string> = new Set(), maxBytes: number | null = null): ExportImportResult {
  const src = file.lib;
  let lib: Library = {
    ...lib0,
    stock: lib0.stock ? [...lib0.stock] : lib0.stock,
    modules: lib0.modules ? [...lib0.modules] : lib0.modules,
    scenes: [...lib0.scenes],
    shows: [...lib0.shows],
  };
  const items: PlanItem[] = [];
  const stockMap = new Map<string, string>();
  const sceneMap = new Map<string, string>();

  // stock: kept unless Replace; new ones come with the file's counts
  for (const s of src.stock ?? []) {
    const key = `stock:${s.id}`;
    const list = lib.stock ?? [];
    const byId = list.find((x) => x.id === s.id);
    const byName = byId ? null : list.find((x) => norm(x.name) === norm(s.name) && sameItem(withoutId(stockDef(x)), withoutId(stockDef(s))));
    if (byId && sameItem(stockDef(byId), stockDef(s))) {
      items.push({ section: "stock", key, name: s.name, status: "same", action: "skip", canReplace: false });
      stockMap.set(s.id, byId.id);
    } else if (byName) {
      items.push({ section: "stock", key, name: s.name, status: "same", action: "skip", matchedBy: "name", existing: byName.name, canReplace: false });
      stockMap.set(s.id, byName.id);
    } else if (byId) {
      const take = replace.has(key);
      items.push({
        section: "stock",
        key,
        name: s.name,
        status: "differs",
        action: take ? "replace" : "keep",
        matchedBy: "id",
        existing: byId.name,
        canReplace: true,
      });
      stockMap.set(s.id, byId.id);
      if (take) {
        const next: StockItem = { ...clone(s) };
        delete next.qty;
        delete next.fired;
        if ("qty" in byId) next.qty = byId.qty;
        if ("fired" in byId) next.fired = byId.fired;
        lib = { ...lib, stock: list.map((x) => (x.id === byId.id ? next : x)) };
      }
    } else {
      items.push({ section: "stock", key, name: s.name, status: "new", action: "add", canReplace: false });
      stockMap.set(s.id, s.id);
      lib = { ...lib, stock: [...list, clone(s)] };
    }
  }

  // modules: by channel; one that overlaps another module keeps the library's unless Replace
  for (const m of src.modules ?? []) {
    if (typeof m.channel !== "number") continue;
    const key = `modules:${m.channel}`;
    const list = lib.modules ?? [];
    const same = list.find((x) => x.channel === m.channel);
    const covers = new Set(moduleChannels(m));
    const overlaps = list.filter((x) => typeof x.channel === "number" && moduleChannels(x).some((c) => covers.has(c)));
    if (same && sameItem(same, m) && overlaps.length === 1) {
      items.push({ section: "modules", key, name: modName(m), status: "same", action: "skip", canReplace: false });
    } else if (!overlaps.length) {
      items.push({ section: "modules", key, name: modName(m), status: "new", action: "add", canReplace: false });
      lib = { ...lib, modules: [...list, clone(m)] };
    } else {
      const take = replace.has(key);
      items.push({
        section: "modules",
        key,
        name: modName(m),
        status: "differs",
        action: take ? "replace" : "keep",
        matchedBy: "channel",
        existing: overlaps.map(modName).join(", "),
        canReplace: true,
      });
      if (take) {
        const gone = new Set(overlaps);
        const at = list.findIndex((x) => gone.has(x));
        const rest = list.filter((x) => !gone.has(x));
        rest.splice(Math.min(at, rest.length), 0, clone(m));
        lib = { ...lib, modules: rest };
      }
    }
  }

  // racks: by id, else by name; a different one keeps the library's unless Replace (tube numbers stay as assigned)
  const rackMap = new Map<string, string>();
  for (const r of src.racks ?? []) {
    const key = `racks:${r.id}`;
    const list: Rack[] = lib.racks ?? [];
    const byId = list.find((x) => x.id === r.id);
    const match = byId ?? list.find((x) => norm(x.name) === norm(r.name));
    rackMap.set(r.id, match?.id ?? r.id);
    if (!match) {
      items.push({ section: "racks", key, name: r.name, status: "new", action: "add", canReplace: false });
      lib = { ...lib, racks: [...list, clone(r)] };
      continue;
    }
    const matchedBy = byId ? ("id" as const) : ("name" as const);
    if (sameItem(withoutId(match), withoutId(r))) {
      items.push({ section: "racks", key, name: r.name, status: "same", action: "skip", matchedBy, existing: match.name, canReplace: false });
      continue;
    }
    const take = replace.has(key);
    items.push({ section: "racks", key, name: r.name, status: "differs", action: take ? "replace" : "keep", matchedBy, existing: match.name, canReplace: true });
    if (take) lib = { ...lib, racks: list.map((x) => (x === match ? { ...clone(r), id: match.id } : x)) };
  }
  for (const e of src.ematches ?? []) {
    const have = (lib.ematches ?? []).some((x) => x.length_m === e.length_m);
    items.push({ section: "ematches", key: `ematches:${e.length_m}`, name: `${e.length_m} m`, status: have ? "same" : "new", action: have ? "skip" : "add", canReplace: false });
    if (!have) lib = { ...lib, ematches: [...(lib.ematches ?? []), clone(e)] };
  }

  // scenes and shows: a different one with the same id or name becomes a copy, unless Replace
  const place = <T extends Scene | Show>(section: "scenes" | "shows", incoming: T, prefix: string, idMap: Map<string, string> | null) => {
    const list = lib[section] as T[];
    const key = `${section}:${incoming.id}`;
    const byId = list.find((x) => x.id === incoming.id);
    const byName = byId ? undefined : list.find((x) => norm(x.name) === norm(incoming.name));
    const match = byId ?? byName;
    const set = (next: T[]) => {
      lib = { ...lib, [section]: next };
    };
    if (!match) {
      items.push({ section, key, name: incoming.name, status: "new", action: "add", canReplace: false });
      idMap?.set(incoming.id, incoming.id);
      set([...list, clone(incoming)]);
      return;
    }
    const equal = byId ? sameItem(byId, incoming) : sameItem(withoutId(match), withoutId(incoming));
    if (equal) {
      items.push({
        section,
        key,
        name: incoming.name,
        status: "same",
        action: "skip",
        matchedBy: byId ? "id" : "name",
        existing: match.name,
        canReplace: false,
      });
      idMap?.set(incoming.id, match.id);
      return;
    }
    if (replace.has(key)) {
      items.push({
        section,
        key,
        name: incoming.name,
        status: "differs",
        action: "replace",
        matchedBy: byId ? "id" : "name",
        existing: match.name,
        canReplace: true,
      });
      idMap?.set(incoming.id, match.id);
      set(list.map((x) => (x === match ? { ...clone(incoming), id: match.id } : x)));
      return;
    }
    const taken = new Set(list.map((x) => x.id));
    const id = byId ? freeId(prefix, taken) : incoming.id;
    const copyName = freeName(
      incoming.name,
      list.map((x) => x.name),
    );
    items.push({
      section,
      key,
      name: incoming.name,
      status: "differs",
      action: "copy",
      matchedBy: byId ? "id" : "name",
      existing: match.name,
      copyName,
      canReplace: true,
    });
    idMap?.set(incoming.id, id);
    set([...list, { ...clone(incoming), id, name: copyName }]);
  };

  for (const sc of src.scenes) place("scenes", sc, "sc", sceneMap);
  for (const sh0 of src.shows) {
    // the show's references follow where its scenes and stock items went
    const sh: Show = { ...sh0, scene_ids: sh0.scene_ids.map((id) => sceneMap.get(id) ?? id) };
    const rackTo = <T extends { rack_id: string }>(x: T): T => (rackMap.has(x.rack_id) ? { ...x, rack_id: rackMap.get(x.rack_id)! } : x);
    if (Array.isArray(sh0.inventory))
      sh.inventory = sh0.inventory.map((i) => {
        const n = typeof i.stock_id === "string" && stockMap.has(i.stock_id) ? { ...i, stock_id: stockMap.get(i.stock_id)! } : i;
        return cueTubes(n).length ? { ...n, tubes: cueTubes(n).map(rackTo) } : n;
      });
    if (Array.isArray(sh0.rack_modules)) sh.rack_modules = sh0.rack_modules.map(rackTo);
    if (Array.isArray(sh0.rack_angles)) sh.rack_angles = sh0.rack_angles.map(rackTo);
    place("shows", sh, "sh", null);
  }

  const out = parseLibrary(lib);
  const v = validateLibrary(out);
  const had = new Set(validateLibrary(lib0).warnings);
  const bytes = libraryBytes(out);
  const errors = [...v.errors];
  if (maxBytes !== null && bytes > maxBytes)
    errors.push(`The library would be ${kbText(bytes)}; the bridge holds at most ${kbText(maxBytes)}. Export and delete shows you are not using to make room.`);
  return { lib: out, items, keys: differingKeys(lib0, out), errors, warnings: v.warnings.filter((w) => !had.has(w)), bytes };
}

/** The whole library replaced by a library export (only behind its own confirm). */
export function replaceWholeLibrary(lib0: Library, file: ExportFile, maxBytes: number | null = null): ExportImportResult {
  const out = parseLibrary(clone(file.lib));
  const v = validateLibrary(out);
  const bytes = libraryBytes(out);
  const errors = [...v.errors];
  if (maxBytes !== null && bytes > maxBytes) errors.push(`The library would be ${kbText(bytes)}; the bridge holds at most ${kbText(maxBytes)}.`);
  return { lib: out, items: [], keys: differingKeys(lib0, out), errors, warnings: v.warnings, bytes };
}

/** Counts per action, for one line: "3 added, 2 already here, 1 as a copy". */
export function planSummary(items: PlanItem[]): string {
  const n = (a: ItemAction) => items.filter((i) => i.action === a).length;
  const parts = [
    n("add") && `${n("add")} added`,
    n("copy") && `${n("copy")} added as a copy`,
    n("replace") && `${n("replace")} replaced`,
    n("keep") && `${n("keep")} kept as they are here`,
    n("skip") && `${n("skip")} already here`,
  ].filter(Boolean);
  return parts.join(", ") || "nothing";
}

/** The scenes only this show uses (deleted with it by "Delete from the bridge"). */
export function scenesOnlyIn(lib: Library, showId: string): Scene[] {
  const show = lib.shows.find((s) => s.id === showId);
  if (!show) return [];
  const elsewhere = new Set(lib.shows.filter((s) => s.id !== showId).flatMap((s) => s.scene_ids));
  return lib.scenes.filter((s) => show.scene_ids.includes(s.id) && !elsewhere.has(s.id));
}

/** Deletes a show and the scenes only it uses. Stock and modules stay. */
export function deleteShowAndScenes(lib: Library, showId: string): Library {
  const gone = new Set(scenesOnlyIn(lib, showId).map((s) => s.id));
  return { ...lib, shows: lib.shows.filter((s) => s.id !== showId), scenes: lib.scenes.filter((s) => !gone.has(s.id)) };
}
