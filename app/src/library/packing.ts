/**
 * A show's packing list: what to pull from stock for one show, worked out
 * from that show's cue map. Pure: no storage, no UI. The ticks ("pulled")
 * live on the device (storage/packing.ts), never in the library.
 */
import { cueQty, InventoryItem, Library, moduleChannels, plannedModules, showById, showView, stockPerPack, stockQty } from "./model";

export interface PackRow {
  /** Stable key for the tick: the stock id, or "name:<name>" for a cue with no stock item. */
  key: string;
  stockId: string | null;
  name: string;
  /** Lowercase category, "" when none. */
  category: string;
  /** Pieces to pull: the sum of qty over the show's cues carrying it. */
  pieces: number;
  /** Cues carrying it. */
  cues: number;
  /** Pieces per pack (1 when not packed). */
  perPack: number;
  /** Packs to pull (pieces / perPack, rounded up); null when not packed. */
  packs: number | null;
  /** Pieces in those packs that are not on a cue. */
  spare: number;
  /** Pieces owned (qty x per_pack); null for a cue with no stock item. */
  owned: number | null;
  sku?: string;
  supplier?: string;
}

export interface PackGroup {
  /** The category as in Stock ("cake", "shell"), or "No category". */
  title: string;
  rows: PackRow[];
}

export interface ModuleCues {
  /** "36M ch 4-5", "Front rail (18M ch 0)", or "Channel 7 (no planned module)". */
  label: string;
  cues: number;
}

export interface PackingList {
  showId: string;
  showName: string;
  groups: PackGroup[];
  /** Cues whose firework is not linked to a stock item, one row per name. */
  notInStock: PackRow[];
  modules: ModuleCues[];
  /** Cue-map entries. */
  cues: number;
  /** Pieces on all cues (stock or not): one igniter each. */
  igniters: number;
}

const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/** Cakes first, then shells, then the other categories A-Z, then no category. */
function catRank(c: string): number {
  return c === "cake" ? 0 : c === "shell" ? 1 : c === "" ? 3 : 2;
}

/** "cake" -> cakes, "shell" -> shells, anything else -> pieces. */
export function pieceNoun(category: string, n: number): string {
  const base = category === "cake" ? "cake" : category === "shell" ? "shell" : "piece";
  return n === 1 ? base : `${base}s`;
}

export function packingList(lib: Library, showId: string): PackingList | null {
  const show = showById(lib, showId);
  if (!show) return null;
  const view = showView(lib, show.id);
  const inv: InventoryItem[] = view.inventory.filter((i) => typeof i === "object" && i !== null);
  const stock = new Map((lib.stock ?? []).map((s) => [s.id, s]));

  const rows = new Map<string, PackRow>();
  for (const e of inv) {
    const s = typeof e.stock_id === "string" ? stock.get(e.stock_id) : undefined;
    const name = s ? s.name : (text(e.name) ?? "(no name)");
    const key = s ? s.id : `name:${name.toLowerCase()}`;
    let r = rows.get(key);
    if (!r) {
      const perPack = s ? stockPerPack(s) : 1;
      r = {
        key,
        stockId: s ? s.id : null,
        name,
        category: s && typeof s.category === "string" ? s.category.trim().toLowerCase() : "",
        pieces: 0,
        cues: 0,
        perPack,
        packs: null,
        spare: 0,
        owned: s ? stockQty(s) * perPack : null,
      };
      const sku = s ? text(s.sku) : undefined;
      const supplier = s ? text(s.supplier) : undefined;
      if (sku) r.sku = sku;
      if (supplier) r.supplier = supplier;
      rows.set(key, r);
    }
    r.pieces += cueQty(e);
    r.cues += 1;
  }
  for (const r of rows.values()) {
    if (r.perPack > 1) {
      r.packs = Math.ceil(r.pieces / r.perPack);
      r.spare = r.packs * r.perPack - r.pieces;
    }
  }

  const all = [...rows.values()];
  const inStock = all.filter((r) => r.stockId !== null);
  // stock order within a category (the order the person keeps the list in)
  const order = new Map((lib.stock ?? []).map((s, i) => [s.id, i]));
  inStock.sort((a, b) => catRank(a.category) - catRank(b.category) || a.category.localeCompare(b.category) || (order.get(a.stockId!) ?? 0) - (order.get(b.stockId!) ?? 0));
  const groups: PackGroup[] = [];
  for (const r of inStock) {
    const title = r.category || "No category";
    const last = groups[groups.length - 1];
    if (last && last.title === title) last.rows.push(r);
    else groups.push({ title, rows: [r] });
  }
  const notInStock = all.filter((r) => r.stockId === null).sort((a, b) => a.name.localeCompare(b.name));

  // cues per planned module; cues on a channel no planned module covers, per channel
  const modules: ModuleCues[] = [];
  const covered = new Set<number>();
  for (const m of plannedModules(view)) {
    const chs = moduleChannels(m);
    chs.forEach((c) => covered.add(c));
    const n = inv.filter((e) => chs.includes(e.channel)).length;
    if (!n) continue;
    const where = `${m.type} ch ${chs.length > 1 ? `${chs[0]}-${chs[chs.length - 1]}` : chs[0]}`;
    modules.push({ label: text(m.name) ? `${text(m.name)} (${where})` : where, cues: n });
  }
  const loose = new Map<number, number>();
  for (const e of inv) if (typeof e.channel === "number" && !covered.has(e.channel)) loose.set(e.channel, (loose.get(e.channel) ?? 0) + 1);
  for (const [c, n] of [...loose].sort((a, b) => a[0] - b[0])) modules.push({ label: `Channel ${c} (no planned module)`, cues: n });

  return {
    showId: show.id,
    showName: show.name,
    groups,
    notInStock,
    modules,
    cues: inv.length,
    igniters: inv.reduce((n, e) => n + cueQty(e), 0),
  };
}

/** "52 shells · pull 9 packs of 6 (2 spare)", "4 cakes", "2 pieces". */
export function rowAmount(r: PackRow): string {
  const main = `${r.pieces} ${pieceNoun(r.category, r.pieces)}`;
  if (r.packs === null) return main;
  return `${main} · pull ${r.packs} pack${r.packs === 1 ? "" : "s"} of ${r.perPack}${r.spare ? ` (${r.spare} spare)` : ""}`;
}

/** "only 40 owned" when the show needs more than is owned, else null. */
export function rowShort(r: PackRow): string | null {
  return r.owned !== null && r.pieces > r.owned ? `only ${r.owned} owned` : null;
}

/** The list as plain text, for Share / Copy. `ticked` marks pulled rows with [x]. */
export function packingText(p: PackingList, ticked: ReadonlySet<string> = new Set()): string {
  const box = (r: PackRow) => (ticked.has(r.key) ? "[x]" : "[ ]");
  const line = (r: PackRow) => {
    const small = [r.sku, r.supplier].filter(Boolean).join(", ");
    const short = rowShort(r);
    return `${box(r)} ${r.name}${small ? ` (${small})` : ""}: ${rowAmount(r)}${short ? ` - ${short}` : ""}`;
  };
  const out = [`Packing list: ${p.showName}`, `${p.cues} cue${p.cues === 1 ? "" : "s"}, ${p.igniters} piece${p.igniters === 1 ? "" : "s"}`];
  for (const g of p.groups) out.push("", g.title, ...g.rows.map(line));
  if (p.notInStock.length) out.push("", "Not in stock list", ...p.notInStock.map(line));
  out.push("", "Also", ...p.modules.map((m) => `${m.label}: ${m.cues} cue${m.cues === 1 ? "" : "s"}`), `igniters: ${p.igniters} (one per piece)`);
  return out.join("\n");
}
