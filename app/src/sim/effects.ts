/**
 * Events + library -> effect specs for the show simulation. Pure: no React,
 * no clock, no randomness other than seeds derived from the event, so the
 * same input always gives the same picture. Rules: docs/simulation.md.
 */
import type { EventMsg } from "../api/types";
import { cuePosition, cueQty, inventoryAt, Library, pickVariant, sceneLengthCs, Scene, Show, showView, stockById, StockVariant, stockVariants } from "../library/model";
import {
  burstsFromField,
  burstFromText,
  calibreFromText,
  COLOUR_HEX,
  coloursFromField,
  coloursFromText,
  defaultBurst,
  defaultColours,
  deliveryFromCategory,
  deliveryFromText,
  durationFromText,
  isCometShots,
  patternFromField,
  patternFromText,
  risingFromField,
  shotsFromText,
  tailColoursFromText,
  withoutTails,
} from "./classify";
import { cueTubes, rackAngles, rackById, tubeLean } from "../library/racks";
import { hash32, rng, SPARK_LIFE_S } from "./shared";
import type { Assumed, Burst, ColourName, Delivery, EffectSpec, Pattern, Rising, Shot, SimEvent, SimSceneMark, SimTimeline } from "./types";

export { hash32, rng } from "./shared";

// ---------------------------------------------------------------- constants (see docs/simulation.md)

/** Metres the top of the sky stands for. */
export const SKY_TOP_M = 120;
/** Break height per mm of calibre (the "100 ft per inch" rule of thumb). */
export const HEIGHT_M_PER_MM = 1.2;
/** Average climb speed of a shell or cake star, m/s: sets the lift time before the break. */
export const LIFT_SPEED_MPS = 30;
/** Fixed part of the lift time (leaving the tube), s. */
export const LIFT_BASE_S = 0.4;
/** Burst radius as a share of break height (on screen). */
export const BURST_RADIUS_PER_HEIGHT = 0.38;
/** A later break of a multi-break shell: this much higher than the one before (share of its height)... */
export const BREAK_RISE = 0.12;
/** ...and this long after it, s. */
export const BREAK_GAP_S = 0.45;
/** Cues at the same firing position are fanned this far apart (share of the width), at most... */
export const FAN_STEP = 0.012;
/** ...and the whole fan of one position is at most this wide, however many cues it has. */
export const MAX_FAN = 0.06;
/** Gap between scenes in a show preview, cs. */
export const SCENE_GAP_CS = 200;

const DEFAULT_CALIBRE_MM: Record<Delivery, number> = { shell: 50, cake: 30, candle: 20, comet: 30, rocket: 40, mine: 30, fountain: 0, wheel: 0 };
/** Burn time when nothing says, s (cakes: from shots; shells etc.: not used for timing). */
const DEFAULT_DURATION_S: Record<Delivery, number> = { shell: 0, cake: 0, candle: 0, comet: 0, rocket: 0, mine: 0, fountain: 20, wheel: 10 };
const BURST_LIFE_S: Record<Burst, number> = {
  peony: 1.6,
  chrysanthemum: 2.1,
  willow: 3.8,
  palm: 2.6,
  crossette: 2.2,
  strobe: 2.8,
  crackle: 2.4,
  ring: 1.6,
  report: 0.9,
  timerain: 4.2,
  none: 0,
};
/** Seconds a cake shot apart when there is no duration. */
const CAKE_INTERVAL_S = 0.45;
const CANDLE_INTERVAL_S = 0.8;
const CANDLE_DEFAULT_SHOTS = 8;
const CAKE_DEFAULT_SHOTS = 25;
/** A comet or candle star's tail lingers this long after it tops out, s. */
const STAR_FADE_S = 0.6;
/** Mine stars live this long, s. */
const MINE_LIFE_S = 1.6;

// ---------------------------------------------------------------- small helpers

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const cs = (s: number) => Math.round(s * 100);

/** Metres above ground -> 0-1 of the sky. Compressed so low effects stay visible and high ones fit. */
export function heightFraction(m: number): number {
  return clamp(0.04 + 0.9 * Math.pow(Math.max(0, m) / SKY_TOP_M, 0.8), 0.05, 0.95);
}

/** Seconds from launch to break for a given break height in metres. */
export function liftSeconds(heightM: number): number {
  return LIFT_BASE_S + heightM / LIFT_SPEED_MPS;
}

// ---------------------------------------------------------------- layout

/** Sorted channel/cue keys of the events, each once. */
function cueKeys(events: { channel: number; cue: number }[]): string[] {
  return [...new Set(events.map((e) => `${e.channel}/${e.cue}`))]
    .map((k) => k.split("/").map(Number) as [number, number])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1])
    .map(([ch, cue]) => `${ch}/${cue}`);
}

/** The fan step for `n` cues at one spot: FAN_STEP, less so the whole fan stays within MAX_FAN (and `limit`). */
function fanStep(n: number, limit = Infinity): number {
  return n > 1 ? Math.min(FAN_STEP, MAX_FAN / (n - 1), limit) : 0;
}

/**
 * Ground positions with no firing positions to go by: one unknown point,
 * so every cue is at the middle, fanned a little (FAN_STEP apart, the whole
 * fan at most MAX_FAN wide) in channel/cue order so cues that overlap in
 * time stay distinguishable. The same cue always lands on the same spot
 * within one preview (a whole show is laid out together).
 */
export function layoutSlots(events: { channel: number; cue: number }[]): Map<string, number> {
  const keys = cueKeys(events);
  const out = new Map<string, number>();
  const step = fanStep(keys.length);
  keys.forEach((k, j) => out.set(k, 0.5 + (j - (keys.length - 1) / 2) * step));
  return out;
}

/**
 * Ground positions from the library's firing positions: a cue fires from
 * its own position (override), else its module's. Metres map to 8%-92%
 * across the span of the positions used; cues at one position are fanned
 * slightly (FAN_STEP apart, the whole fan at most MAX_FAN wide, less when
 * positions are close), so one position looks like one point. Cues with no
 * position stand together just right of the span. With no positions
 * defined, or none used, this is layoutSlots (all at the middle).
 */
export function layoutGround(events: { channel: number; cue: number }[], lib: Library | null): Map<string, number> {
  if (!lib || !(lib.positions ?? []).length) return layoutSlots(events);
  const groups = new Map<string, { m: number; keys: string[] }>();
  const unplaced: string[] = [];
  for (const key of cueKeys(events)) {
    const [ch, cue] = key.split("/").map(Number);
    const p = cuePosition(lib, ch, cue);
    if (!p) {
      unplaced.push(key);
      continue;
    }
    const g = groups.get(p.position.id) ?? { m: p.position.x_m, keys: [] };
    g.keys.push(key);
    groups.set(p.position.id, g);
  }
  if (!groups.size) return layoutSlots(events);
  const ms = [...groups.values()].map((g) => g.m);
  let lo = Math.min(...ms);
  let hi = Math.max(...ms);
  if (unplaced.length) {
    const m = hi + Math.max((hi - lo) * 0.15, 1);
    groups.set("", { m, keys: unplaced });
    hi = m;
  }
  const frac = (m: number) => (hi === lo ? 0.5 : 0.08 + (0.84 * (m - lo)) / (hi - lo));
  const centres = [...new Set([...groups.values()].map((g) => frac(g.m)))].sort((a, b) => a - b);
  let gap = 1;
  for (let i = 1; i < centres.length; i++) gap = Math.min(gap, centres[i] - centres[i - 1]);
  const out = new Map<string, number>();
  for (const g of groups.values()) {
    const n = g.keys.length;
    const step = fanStep(n, (gap * 0.7) / n);
    g.keys.forEach((k, j) => out.set(k, clamp(frac(g.m) + (j - (n - 1) / 2) * step, 0.03, 0.97)));
  }
  return out;
}

// ---------------------------------------------------------------- description of one cue

/** One break: its burst(s) (alternated shot by shot when several) and colours. */
export interface BreakDesc {
  bursts: Burst[];
  colours: ColourName[];
}

/** One section of a cake (effect section, or a compound's chained cake); a plain firework has one. */
export interface SegmentDesc {
  /** Shots in this segment, when the library says. */
  shots: number | null;
  breaks: BreakDesc[];
  rising: Rising;
  /** Colours of the rising tail (cycled shot by shot), from "Blue Tail", "Red Green Blue Purple Tail"; empty: the plain gold tail. */
  tail: ColourName[];
  pattern: Pattern;
}

/** What one piece on a cue looks like when the pieces differ (assortment shells dealt out in turn). */
export interface PieceDesc {
  variant: string | null;
  segments: SegmentDesc[];
  calibreMm: number | null;
  heightM: number | null;
}

export interface CueDescription {
  label: string;
  delivery: Delivery;
  /** The first segment's first burst and colours (for labels and plain effects). */
  burst: Burst;
  colours: ColourName[];
  calibreMm: number | null;
  durationS: number | null;
  shots: number | null;
  fan: boolean;
  cometShots: boolean;
  segments: SegmentDesc[];
  /** The assortment variant on the cue (the first piece's), if the stock item has variants. */
  variant: string | null;
  /** Height override in metres (stock or variant `height_m`), else null (from calibre). */
  heightM: number | null;
  /** Pieces on the cue (the inventory entry's `qty`, 1 when absent); shells and rockets fire that many. */
  pieces?: number;
  /**
   * Per piece (index = piece), when the pieces are different shells: an
   * assortment whose variant the cue does not name deals its variants out
   * in turn. Absent: every piece is like the first.
   */
  perPiece?: PieceDesc[];
  assumed: Assumed[];
}

/**
 * Burst families with a colour of their own: willow-type bursts (willow,
 * brocade, nishiki, kamuro, time rain) are charcoal, gold; strobes are
 * usually white.
 */
const FAMILY_COLOUR: [ReadonlySet<Burst>, ColourName][] = [
  [new Set<Burst>(["willow", "timerain"]), "gold"],
  [new Set<Burst>(["strobe"]), "white"],
];

/**
 * Burst and colours of shot `j` of a cake (or candle) break, cycling both
 * shot by shot. When the break alternates willow-type bursts with others
 * and its colours include gold and others, the willow-type shots take gold
 * and the other shots cycle the other colours ("blue tail to gold willow
 * and blue star": gold willows, blue stars), whatever the list order. The
 * same for strobes and white ("red blue dahlia with white strobe").
 */
export function cakeShotLook(b: BreakDesc, j: number): { burst: Burst; colours: ColourName[] } {
  const nb = b.bursts.length;
  const burst = b.bursts[j % nb];
  const cols = b.colours;
  const owned = new Map<Burst, ColourName>();
  for (const [set, c] of FAMILY_COLOUR) {
    const inFam = b.bursts.filter((x) => set.has(x));
    if (cols.includes(c) && inFam.length && inFam.length < nb) for (const x of inFam) owned.set(x, c);
  }
  const rest = cols.filter((c) => ![...owned.values()].includes(c));
  if (owned.size && rest.length) {
    const own = owned.get(burst);
    if (own) return { burst, colours: [own] };
    const others = b.bursts.filter((x) => !owned.has(x));
    const k = Math.floor(j / nb) * others.length + others.indexOf(burst);
    return { burst, colours: [rest[k % rest.length]] };
  }
  return { burst, colours: cols.length > 1 ? [cols[j % cols.length]] : cols };
}

/**
 * What the library says about the firework on a cue. The inventory entry
 * (and its stock item) win; the event's note or the remote's description is
 * only read when the cue has nothing in the inventory, so a note like
 * "strobe with the comet" does not turn a strobe into a comet. When the cue
 * carries a stock item, the cue's own notes are not read for effect words
 * either ("Over Gold Crown" says where it fires, not what it is).
 *
 * Explicit effect fields win over words: the variant's (an assortment
 * shell picked by the cue), then the stock item's; a cake's sections (or a compound's cakes)
 * each take their own fields, then words in the segment's name,
 * then the item's.
 *
 * An assortment whose variant the cue does not name (not by `variant`, not
 * in its name or notes) deals its variants out in turn, piece by piece, in
 * channel/cue order over the cue map: the first such shell is variant 1,
 * the next variant 2, and so on (marked assumed).
 */
export function describeCue(lib: Library | null, channel: number, cue: number, note?: string): CueDescription {
  const inv = lib ? inventoryAt(lib, channel, cue) : null;
  const stock = lib && inv ? stockById(lib, inv.stock_id) : null;
  const pick = stock ? pickVariant(stock, inv) : null;
  const pieces = inv ? cueQty(inv) : 1;
  const list = stockVariants(stock);
  if (!lib || !inv || !stock || !pick?.assumed || list.length < 2) return describeWith(lib, channel, cue, note, pick?.variant ?? null, !!pick?.assumed);
  // pieces of this item on earlier cues that do not name their variant either
  let before = 0;
  for (const o of lib.inventory) {
    if (o.stock_id !== stock.id || !(o.channel < channel || (o.channel === channel && o.cue < cue))) continue;
    if (pickVariant(stock, o)?.assumed) before += cueQty(o);
  }
  const drawn = Math.min(Math.max(1, pieces), MAX_PIECES);
  const per = Array.from({ length: drawn }, (_, p) => describeWith(lib, channel, cue, note, list[(before + p) % list.length], true));
  const d = per[0];
  if (drawn > 1) {
    d.perPiece = per.map((x) => ({ variant: x.variant, segments: x.segments, calibreMm: x.calibreMm, heightM: x.heightM }));
    const names = [...new Set(per.map((x) => x.variant ?? ""))].filter(Boolean);
    const base = str(inv.name).trim() || `Ch ${channel} cue ${cue}`;
    d.label = `${base} (${names.join(" · ")})`;
  }
  return d;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

function describeWith(lib: Library | null, channel: number, cue: number, note: string | undefined, variant: StockVariant | null, variantAssumed: boolean): CueDescription {
  const inv = lib ? inventoryAt(lib, channel, cue) : null;
  const stock = lib && inv ? stockById(lib, inv.stock_id) : null;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
  const texts = inv ? [str(variant?.name), str(inv.name), stock ? "" : str(inv.notes), str(stock?.name), str(stock?.notes)] : [str(note)];
  const text = texts.filter(Boolean).join(" · ");
  /** The text without tail phrases, for burst and colour words ("Red Coconut Tail" is neither a palm nor a red burst). */
  const words = withoutTails(text);
  const baseLabel = (inv && str(inv.name).trim()) || str(note).trim() || `Ch ${channel} cue ${cue}`;
  const label = variant && !baseLabel.toLowerCase().includes(variant.name.toLowerCase()) ? `${baseLabel} (${variant.name})` : baseLabel;
  const assumed: Assumed[] = [];
  if (variantAssumed) assumed.push("variant");
  /** A field of the variant when it has it, else of the stock item. */
  const field = (k: string): unknown => (variant && k in variant ? variant[k] : stock?.[k]);

  let delivery = deliveryFromCategory(str(stock?.category) || undefined) ?? deliveryFromText(text);
  if (delivery === null) {
    delivery = "shell";
    assumed.push("type");
  }
  const dl = delivery;
  /** Comets, candles, wheels, fountains and mines only take some bursts (as a texture). */
  const restrict = (b: Burst): Burst => {
    if (dl === "comet" || dl === "candle" || dl === "wheel") return b === "crackle" || b === "strobe" || (b === "crossette" && dl === "comet") ? b : "none";
    if (dl === "fountain" || dl === "mine") return b === "crackle" || b === "strobe" ? b : "none";
    return b;
  };
  const restrictAll = (bs: Burst[]) => [...new Set(bs.map(restrict))];
  const breaksOK = dl === "shell" || dl === "cake" || dl === "rocket";
  const fromWords = (t: string) => {
    const b = burstFromText(withoutTails(t));
    return b ? [b] : null;
  };
  const f = (b: unknown, k: string) => (typeof b === "object" && b !== null ? (b as Record<string, unknown>)[k] : undefined);
  const breaksFrom = (raw: unknown, bursts: Burst[], colours: ColourName[]): BreakDesc[] => {
    if (!breaksOK || !Array.isArray(raw) || raw.length < 2) return [{ bursts, colours }];
    return raw.slice(0, 3).map((b) => ({ bursts: restrictAll(burstsFromField(f(b, "burst")) ?? bursts), colours: coloursFromField(f(b, "colours")) ?? colours }));
  };
  /** Bursts the item's `breaks` give (a double-break shell names them there, not in `burst`). */
  const breakBursts = (raw: unknown): boolean => breaksOK && Array.isArray(raw) && raw.length >= 2 && raw.every((b) => burstsFromField(f(b, "burst")) !== null);

  let explicitColours = false;
  let burstDefaulted = false;
  let bursts0 = burstsFromField(field("burst")) ?? fromWords(text);
  if (bursts0 === null) {
    bursts0 = [defaultBurst(delivery)];
    burstDefaulted = breaksOK && !breakBursts(field("breaks"));
  }
  const bursts = restrictAll(bursts0);
  let colours = coloursFromField(field("colours"));
  if (colours) explicitColours = true;
  else colours = coloursFromText(words);
  let coloursDefaulted = false;
  if (colours.length === 0) {
    colours = defaultColours(delivery, bursts[0]);
    coloursDefaulted = true;
  }
  const rising = risingFromField(field("rising")) ?? "none";
  const tail = tailColoursFromText(text) ?? [];
  const pattern = patternFromField(field("pattern")) ?? patternFromText(text) ?? "straight";

  let segments: SegmentDesc[] = [{ shots: null, breaks: breaksFrom(field("breaks"), bursts, colours), rising, tail, pattern }];
  const rawSegs = !variant && Array.isArray(stock?.segments) ? (stock.segments as unknown[]).filter((g): g is Record<string, unknown> => typeof g === "object" && g !== null) : [];
  if (rawSegs.length) {
    segments = rawSegs.map((g) => {
      const name = str(g.name);
      const gb = restrictAll(burstsFromField(g.burst) ?? fromWords(name) ?? bursts);
      let gc = coloursFromField(g.colours);
      if (gc) explicitColours = true;
      else {
        const wc = coloursFromText(withoutTails(name));
        gc = wc.length ? wc : colours;
        if (wc.length) explicitColours = true;
      }
      return {
        shots: typeof g.shots === "number" && Number.isInteger(g.shots) && g.shots >= 1 ? g.shots : null,
        breaks: breaksFrom(g.breaks, gb, gc),
        rising: risingFromField(g.rising) ?? rising,
        // a segment that names its tail ("crackling tail to white strobe") has that tail's colours (none = gold), else the item's
        tail: /\btails?\b/i.test(name) ? (tailColoursFromText(name) ?? []) : tail,
        pattern: patternFromField(g.pattern) ?? patternFromText(name) ?? pattern,
      };
    });
  }
  // the item's burst was a default, but every section names its own: nothing was guessed
  if (burstDefaulted && !(rawSegs.length && rawSegs.every((g) => burstsFromField(g.burst) !== null || breakBursts(g.breaks)))) assumed.push("type");
  if (segments.some((g) => g.breaks.length > 1 && g.breaks.every((b) => b.colours !== colours))) explicitColours = true;
  if (coloursDefaulted && !explicitColours) assumed.push("colour");

  const calibreMm = num(variant?.calibre_mm) ?? num(stock?.calibre_mm) ?? calibreFromText(text);
  const heightM = num(variant?.height_m) ?? num(stock?.height_m);
  if (calibreMm === null && heightM === null && delivery !== "fountain" && delivery !== "wheel") assumed.push("size");
  const durationS = num(inv?.duration_s) ?? num(stock?.duration_s) ?? durationFromText(text);
  const segShots = segments.map((g) => g.shots);
  const shots = num(stock?.shots) ?? (rawSegs.length && segShots.every((n) => n !== null) ? segShots.reduce<number>((a, n) => a + (n ?? 0), 0) : null) ?? shotsFromText(text);
  const first = segments[0].breaks[0];
  return {
    label,
    delivery,
    burst: first.bursts[0],
    colours: first.colours,
    calibreMm,
    durationS,
    shots,
    fan: pattern === "fan" || pattern === "zipper",
    cometShots: delivery === "cake" && isCometShots(text),
    segments,
    variant: variant?.name ?? null,
    heightM,
    pieces: inv ? cueQty(inv) : 1,
    assumed: [...new Set(assumed)],
  };
}

// ---------------------------------------------------------------- one event -> one effect

/** Pieces on one cue (qty): drawn at most this many, PIECE_GAP_S apart, PIECE_SPREAD apart sideways (screen fraction). */
const MAX_PIECES = 12;
const PIECE_GAP_S = 0.08;
const PIECE_SPREAD = 0.01;
/**
 * Cake shots' break points, share of the width from the cake: every shot
 * leaves the one box on the ground and flies straight to its break. Straight
 * (I shape): a tiny scatter. Fan: a sweep left to right across +/-FAN_HALF.
 * Zipper (W, wave): alternately left and right, widening to +/-FAN_HALF and
 * back. V: two fixed angles, +/-V_HALF.
 */
export const STRAIGHT_SCATTER = 0.004;
export const FAN_HALF = 0.05;
export const V_HALF = 0.04;

/** Break-point offset of shot `j` of a cake segment with this pattern (r: a 0-1 random number for the scatter). */
export function cakeShotOffset(pattern: Pattern, j: number, r: number): number {
  const scatter = (r - 0.5) * STRAIGHT_SCATTER;
  if (pattern === "fan") return -FAN_HALF + (2 * FAN_HALF * (j % 8)) / 7 + scatter * 0.5;
  if (pattern === "zipper") return (j % 2 ? 1 : -1) * FAN_HALF * ((Math.floor(j / 2) % 4) + 1) / 4 + scatter * 0.5;
  if (pattern === "v") return (j % 2 ? 1 : -1) * V_HALF + scatter * 0.5;
  return scatter;
}

/** Sideways angles (degrees; the show's own when it is a show view) of the rack tubes a cue's shells are in, piece by piece; empty when it has none. */
export function cueLeans(lib: Library | null, channel: number, cue: number): number[] {
  const item = lib ? inventoryAt(lib, channel, cue) : null;
  if (!lib || !item) return [];
  return cueTubes(item).map((t) => {
    const rack = rackById(lib, t.rack_id);
    return rack ? tubeLean(rack, t.tube, rackAngles(rack, lib)) : 0;
  });
}

/** `leans`: the angle of each piece's tube (cueLeans); without them everything goes straight up. */
export function effectFor(ev: SimEvent, index: number, x: number, d: CueDescription, leans: number[] = []): EffectSpec {
  const assumed = [...d.assumed];
  const seed = hash32(`${ev.channel}/${ev.cue}/${ev.t}/${index}`);
  const r = rng(seed);
  const calibre = d.calibreMm ?? DEFAULT_CALIBRE_MM[d.delivery];
  const hex = d.colours.map((c) => COLOUR_HEX[c]);
  const shots: Shot[] = [];
  let height = 0;
  let size = 0;
  let durationS = d.durationS ?? DEFAULT_DURATION_S[d.delivery];
  let endS = 0; // relative to ev.t

  const shellShot = (launchS: number, heightM: number, colours: string[], burst: Burst, lifeS: number, bx: number, i: number, sizeScale = 1, lx = x): Shot => {
    const lift = liftSeconds(heightM);
    const h = heightFraction(heightM);
    const sz = h * BURST_RADIUS_PER_HEIGHT * sizeScale * (burst === "report" ? 0.5 : 1);
    return {
      launchCs: ev.t + cs(launchS),
      burstCs: ev.t + cs(launchS + lift),
      endCs: ev.t + cs(launchS + lift + lifeS + 0.3),
      x: lx,
      bx,
      height: h,
      size: sz,
      colours,
      burst,
      lifeS,
      seed: hash32(`${seed}/${i}`),
    };
  };

  /**
   * One shell (or cake shot) with all its breaks: the first climbs from the
   * ground (with the rising effect), each later one from the previous break
   * point, BREAK_RISE higher and BREAK_GAP_S later, with its own burst and
   * colours. Shot `j` of a segment takes burst j and (cakes) colour j of each
   * break, cycling.
   */
  function breakShots(launchS: number, heightM: number, bx: number, i: number, j: number, seg: SegmentDesc, sizeScale: number, lifeScale: number, cycleColours: boolean, lastLife?: number, lx = x): Shot[] {
    const out: Shot[] = [];
    seg.breaks.forEach((b, k) => {
      const look = cycleColours ? cakeShotLook(b, j) : { burst: b.bursts[j % b.bursts.length], colours: b.colours };
      const colours = look.colours.map((c) => COLOUR_HEX[c]);
      const burst = look.burst;
      const life = k === seg.breaks.length - 1 && lastLife !== undefined ? lastLife : BURST_LIFE_S[burst] * lifeScale;
      if (k === 0) {
        const s = shellShot(launchS, heightM, colours, burst, life, bx, i, sizeScale, lx);
        if (seg.rising !== "none") {
          s.rising = seg.rising;
          if (seg.tail.length) s.tail = COLOUR_HEX[seg.tail[j % seg.tail.length]];
        }
        out.push(s);
        return;
      }
      const prev = out[k - 1];
      const h = heightFraction(heightM * (1 + BREAK_RISE * k));
      const burstCs = prev.burstCs + cs(BREAK_GAP_S);
      out.push({
        launchCs: prev.burstCs,
        burstCs,
        endCs: burstCs + cs(life + 0.3),
        x: prev.bx,
        bx: prev.bx,
        height: h,
        size: h * BURST_RADIUS_PER_HEIGHT * sizeScale * (burst === "report" ? 0.5 : 1),
        colours,
        burst,
        lifeS: life,
        seed: hash32(`${seed}/${i}/${k}`),
        fromHeight: prev.height,
      });
    });
    return out;
  }

  switch (d.delivery) {
    case "shell":
    case "rocket": {
      /** One piece: its break height, how long until its last break, and its last burst's life. */
      const plan = (pd: { segments: SegmentDesc[]; heightM: number | null; calibreMm: number | null }) => {
        const heightM = pd.heightM ?? (pd.calibreMm ?? calibre) * HEIGHT_M_PER_MM * (d.delivery === "rocket" ? 1.1 : 1);
        const seg = pd.segments[0];
        const last = seg.breaks[seg.breaks.length - 1].bursts[0];
        let life = BURST_LIFE_S[last];
        // a long cue time on a single shell lengthens the (last) burst (hanging willow, long strobe), never shortens it
        const before = liftSeconds(heightM) + (seg.breaks.length - 1) * BREAK_GAP_S;
        if (d.durationS !== null && last !== "report") life = clamp(Math.max(life, d.durationS - before), life, 7);
        return { heightM, seg, before, life };
      };
      const p0 = plan(d);
      /** One piece's shots leaning with its tube: all its breaks are off to the side by the climb to the first. */
      const leaning = (list: Shot[], p: number): Shot[] => {
        const deg = leans[p] ?? 0;
        if (deg) for (const s of list) s.drift = Math.tan((deg * Math.PI) / 180) * list[0].height;
        return list;
      };
      const chain = leaning(breakShots(0, p0.heightM, x, 0, 0, p0.seg, 1, 1, false, p0.life), 0);
      shots.push(...chain);
      // several pieces on one cue (4 shells wired together): another shell (the next of an assortment when the
      // pieces differ) a few hundredths later from a tube beside it, straight up (at most MAX_PIECES drawn)
      const pieces = Math.min(Math.max(1, d.pieces ?? 1), MAX_PIECES);
      for (let p = 1; p < pieces; p++) {
        const pp = d.perPiece?.[p] ? plan(d.perPiece[p]) : p0;
        const launchS = p * PIECE_GAP_S + r() * 0.02;
        const px = x + (p % 2 ? 1 : -1) * Math.ceil(p / 2) * PIECE_SPREAD;
        const hM = pp.heightM * (0.95 + r() * 0.1);
        shots.push(...leaning(breakShots(launchS, hM, px + (r() - 0.5) * STRAIGHT_SCATTER, p, p, pp.seg, 1, 1, false, pp.life, px), p));
      }
      height = chain[0].height;
      size = chain[0].size;
      if (d.durationS === null) assumed.push("duration");
      durationS = p0.before + p0.life;
      endS = Math.max(...shots.map((c) => c.endCs - ev.t)) / 100;
      break;
    }
    case "cake":
    case "candle": {
      const candle = d.delivery === "candle";
      // shots per segment: the given counts; the rest of the item's shots shared by the segments that give none
      const segs = d.segments;
      const given = segs.reduce((a, g) => a + (g.shots ?? 0), 0);
      const open = segs.filter((g) => g.shots === null).length;
      let total = d.shots ?? (open === 0 ? given : given + open * Math.max(1, Math.round((candle ? CANDLE_DEFAULT_SHOTS : CAKE_DEFAULT_SHOTS) / segs.length)));
      if (d.shots === null) assumed.push("shots");
      total = clamp(Math.round(total), 1, 300);
      const share = open ? Math.max(1, Math.floor((total - given) / open)) : 0;
      let spare = open ? Math.max(0, total - given - share * open) : 0;
      const counts = segs.map((g) => {
        if (g.shots !== null) return g.shots;
        const extra = spare > 0 ? 1 : 0;
        spare -= extra;
        return share + extra;
      });
      const n = clamp(counts.reduce((a, c) => a + c, 0), 1, 300);
      if (d.durationS === null) {
        durationS = n * (candle ? CANDLE_INTERVAL_S : CAKE_INTERVAL_S);
        assumed.push("duration");
      }
      const interval = durationS / n;
      const heightM = d.heightM ?? calibre * (candle ? 1 : HEIGHT_M_PER_MM);
      const asComet = candle || d.cometShots;
      let i = 0;
      segs.forEach((seg, gi) => {
        for (let j = 0; j < counts[gi] && i < n; j++, i++) {
          const launchS = i === 0 ? 0 : i * interval + (r() - 0.5) * interval * 0.3;
          const bx = x + cakeShotOffset(seg.pattern, j, r());
          const hM = heightM * (0.92 + r() * 0.16);
          if (asComet) {
            const top = 0.2 + hM / 32;
            const look = cakeShotLook(seg.breaks[0], j);
            const burst: Burst = look.burst;
            const hexes = look.colours.map((c) => COLOUR_HEX[c]);
            const s: Shot = {
              launchCs: ev.t + cs(launchS),
              burstCs: ev.t + cs(launchS + top),
              endCs: ev.t + cs(launchS + top + STAR_FADE_S + (burst !== "none" ? BURST_LIFE_S[burst] * 0.7 : 0)),
              x,
              bx,
              height: heightFraction(hM),
              size: heightFraction(hM) * BURST_RADIUS_PER_HEIGHT * 0.6,
              colours: hexes,
              burst,
              lifeS: burst !== "none" ? BURST_LIFE_S[burst] * 0.7 : STAR_FADE_S,
              seed: hash32(`${seed}/${i}`),
              star: true,
            };
            shots.push(s);
          } else {
            shots.push(...breakShots(launchS, hM, bx, i, j, seg, 0.8, 0.8, true));
          }
        }
      });
      height = heightFraction(heightM);
      size = shots[0].size;
      endS = Math.max(...shots.map((s) => s.endCs - ev.t)) / 100;
      break;
    }
    case "comet": {
      const heightM = d.heightM ?? calibre;
      const top = 0.3 + heightM / 35;
      const life = d.burst !== "none" ? BURST_LIFE_S[d.burst] : STAR_FADE_S;
      const h = heightFraction(heightM);
      shots.push({
        launchCs: ev.t,
        burstCs: ev.t + cs(top),
        endCs: ev.t + cs(top + life + 0.3),
        x,
        bx: x,
        height: h,
        size: h * BURST_RADIUS_PER_HEIGHT * 0.7,
        colours: hex,
        burst: d.burst,
        lifeS: life,
        seed: hash32(`${seed}/0`),
        star: true,
      });
      height = h;
      size = shots[0].size;
      durationS = top + life;
      if (d.durationS === null) assumed.push("duration");
      endS = (shots[0].endCs - ev.t) / 100;
      break;
    }
    case "mine": {
      const heightM = d.heightM ?? calibre * 0.5;
      const h = heightFraction(heightM);
      shots.push({ launchCs: ev.t, burstCs: ev.t, endCs: ev.t + cs(MINE_LIFE_S + 0.3), x, bx: x, height: h, size: h * 0.5, colours: hex, burst: d.burst, lifeS: MINE_LIFE_S, seed: hash32(`${seed}/0`) });
      height = h;
      size = h * 0.5;
      durationS = MINE_LIFE_S;
      if (d.durationS === null) assumed.push("duration");
      endS = MINE_LIFE_S + 0.3;
      break;
    }
    case "fountain":
    case "wheel": {
      if (d.durationS === null) assumed.push("duration");
      height = heightFraction(d.heightM ?? (d.delivery === "fountain" ? 4 : 2));
      size = height;
      endS = durationS + SPARK_LIFE_S;
      break;
    }
  }

  return {
    id: String(index),
    eventIndex: index,
    channel: ev.channel,
    cue: ev.cue,
    label: d.label,
    tCs: ev.t,
    delivery: d.delivery,
    burst: d.burst,
    colourNames: d.colours,
    colours: hex,
    x,
    height,
    size,
    calibreMm: d.calibreMm,
    durationCs: cs(durationS),
    startCs: ev.t,
    endCs: ev.t + cs(endS),
    shots,
    seed,
    breaks: Math.max(...d.segments.map((g) => g.breaks.length)),
    rising: d.segments[0].rising,
    segments: d.segments.length,
    assumed: [...new Set(assumed)],
  };
}

/** Effects for a list of events (any order), laid out together. Sorted by start time. */
export function buildEffects(events: SimEvent[], lib: Library | null): EffectSpec[] {
  const valid = events.filter((e) => Number.isFinite(e.t) && Number.isFinite(e.channel) && Number.isFinite(e.cue));
  const slots = layoutGround(valid, lib);
  return valid
    .map((e, i) => effectFor(e, i, slots.get(`${e.channel}/${e.cue}`) ?? 0.5, describeCue(lib, e.channel, e.cue, e.note), cueLeans(lib, e.channel, e.cue)))
    .sort((a, b) => a.startCs - b.startCs || a.eventIndex - b.eventIndex);
}

const lengthOf = (effects: EffectSpec[], min = 0) => effects.reduce((m, e) => Math.max(m, e.endCs), min) + 100;

/** One scene from 0. `lib`: the show view it is seen in (showView), or the plain library to guess from words. */
export function sceneTimeline(lib: Library, scene: Scene): SimTimeline {
  const effects = buildEffects(scene.events.map((e) => ({ t: e.t, channel: e.channel, cue: e.cue, note: e.note })), lib);
  const lengthCs = lengthOf(effects, sceneLengthCs(scene));
  return { effects, scenes: [{ name: scene.name, startCs: 0, endCs: lengthCs }], lengthCs };
}

/**
 * A show: its scenes one after another (on the night each is started by
 * its trigger; here the next starts SCENE_GAP_CS after everything of the
 * previous one has died away). The whole show is laid out together.
 */
export function showTimeline(full: Library, show: Show): SimTimeline {
  const lib = showView(full, show.id);
  const scenes = show.scene_ids.map((id) => lib.scenes.find((s) => s.id === id)).filter((s): s is Scene => !!s);
  const events: SimEvent[] = [];
  const marks: SimSceneMark[] = [];
  let offset = 0;
  for (const s of scenes) {
    const own = sceneTimeline(lib, s);
    const end = offset + own.lengthCs - 100;
    marks.push({ name: s.name, startCs: offset, endCs: end });
    for (const e of s.events) events.push({ t: e.t + offset, channel: e.channel, cue: e.cue, note: e.note });
    offset = end + SCENE_GAP_CS;
  }
  const effects = buildEffects(events, lib);
  return { effects, scenes: marks, lengthCs: lengthOf(effects, marks.length ? marks[marks.length - 1].endCs : 0) };
}

/**
 * A script as the remote reports it: one effect per cue of each timed
 * event, the description as the name hint. STEP events (no time) are left
 * out: they fire when someone presses STEP.
 */
export function scriptEvents(timeline: EventMsg[]): SimEvent[] {
  const out: SimEvent[] = [];
  for (const e of timeline) {
    if (e.time === null || e.channel === null) continue;
    for (const cue of e.cues) out.push({ t: e.time, channel: e.channel, cue, note: e.description ?? undefined });
  }
  return out;
}

export function scriptTimeline(name: string, timeline: EventMsg[], lib: Library | null): SimTimeline {
  const effects = buildEffects(scriptEvents(timeline), lib);
  const lengthCs = lengthOf(effects);
  return { effects, scenes: [{ name, startCs: 0, endCs: lengthCs }], lengthCs };
}
