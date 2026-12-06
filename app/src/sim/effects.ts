/**
 * Events + library -> effect specs for the show simulation. Pure: no React,
 * no clock, no randomness other than seeds derived from the event, so the
 * same input always gives the same picture. Rules: docs/simulation.md.
 */
import type { EventMsg } from "../api/types";
import { inventoryAt, Library, sceneLengthCs, Scene, Show, stockById } from "../library/model";
import {
  burstFromText,
  calibreFromText,
  COLOUR_HEX,
  coloursFromText,
  defaultBurst,
  defaultColours,
  deliveryFromCategory,
  deliveryFromText,
  durationFromText,
  isCometShots,
  isFan,
  shotsFromText,
} from "./classify";
import { hash32, rng, SPARK_LIFE_S } from "./shared";
import type { Assumed, Burst, ColourName, Delivery, EffectSpec, Shot, SimEvent, SimSceneMark, SimTimeline } from "./types";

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

/**
 * Ground positions: every channel/cue in the events gets its own slot,
 * ordered by channel then cue, spread evenly from 6% to 94% across, with
 * an extra half slot between channels. The same cue always lands on the
 * same spot within one preview (a whole show is laid out together).
 */
export function layoutSlots(events: { channel: number; cue: number }[]): Map<string, number> {
  const keys = [...new Set(events.map((e) => `${e.channel}/${e.cue}`))]
    .map((k) => k.split("/").map(Number) as [number, number])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out = new Map<string, number>();
  if (keys.length === 0) return out;
  if (keys.length === 1) {
    out.set(`${keys[0][0]}/${keys[0][1]}`, 0.5);
    return out;
  }
  const pos: number[] = [];
  let p = 0;
  keys.forEach((k, i) => {
    if (i > 0) p += keys[i - 1][0] === k[0] ? 1 : 1.5;
    pos.push(p);
  });
  keys.forEach((k, i) => out.set(`${k[0]}/${k[1]}`, 0.06 + (0.88 * pos[i]) / p));
  return out;
}

// ---------------------------------------------------------------- description of one cue

export interface CueDescription {
  label: string;
  delivery: Delivery;
  burst: Burst;
  colours: ColourName[];
  calibreMm: number | null;
  durationS: number | null;
  shots: number | null;
  fan: boolean;
  cometShots: boolean;
  assumed: Assumed[];
}

/**
 * What the library says about the firework on a cue. The inventory entry
 * (and its stock item) win; the event's note or the remote's description is
 * only read when the cue has nothing in the inventory, so a note like
 * "strobe with the comet" does not turn a strobe into a comet.
 */
export function describeCue(lib: Library | null, channel: number, cue: number, note?: string): CueDescription {
  const inv = lib ? inventoryAt(lib, channel, cue) : null;
  const stock = lib && inv ? stockById(lib, inv.stock_id) : null;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
  const texts = inv ? [str(inv.name), str(inv.notes), str(stock?.name), str(stock?.notes)] : [str(note)];
  const text = texts.filter(Boolean).join(" · ");
  const label = (inv && str(inv.name).trim()) || str(note).trim() || `Ch ${channel} cue ${cue}`;
  const assumed: Assumed[] = [];

  let delivery = deliveryFromCategory(str(stock?.category) || undefined) ?? deliveryFromText(text);
  if (delivery === null) {
    delivery = "shell";
    assumed.push("type");
  }
  let burst = burstFromText(text);
  if (delivery === "comet" || delivery === "candle" || delivery === "wheel") burst = burst === "crackle" || burst === "strobe" ? burst : burst === "crossette" && delivery === "comet" ? "crossette" : "none";
  if (delivery === "fountain" || delivery === "mine") burst = burst === "crackle" || burst === "strobe" ? burst : "none";
  if (burst === null) {
    burst = defaultBurst(delivery);
    if (delivery === "shell" || delivery === "cake" || delivery === "rocket") assumed.push("type");
  }
  let colours = coloursFromText(text);
  if (colours.length === 0) {
    colours = defaultColours(delivery, burst);
    assumed.push("colour");
  }
  const calibreMm = num(stock?.calibre_mm) ?? calibreFromText(text);
  if (calibreMm === null && delivery !== "fountain" && delivery !== "wheel") assumed.push("size");
  const durationS = num(inv?.duration_s) ?? num(stock?.duration_s) ?? durationFromText(text);
  const shots = num(stock?.shots) ?? shotsFromText(text);
  return {
    label,
    delivery,
    burst,
    colours,
    calibreMm,
    durationS,
    shots,
    fan: isFan(text),
    cometShots: delivery === "cake" && isCometShots(text),
    assumed: [...new Set(assumed)],
  };
}

// ---------------------------------------------------------------- one event -> one effect

export function effectFor(ev: SimEvent, index: number, x: number, d: CueDescription): EffectSpec {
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

  const shellShot = (launchS: number, heightM: number, colours: string[], burst: Burst, lifeS: number, bx: number, i: number, sizeScale = 1): Shot => {
    const lift = liftSeconds(heightM);
    const h = heightFraction(heightM);
    const sz = h * BURST_RADIUS_PER_HEIGHT * sizeScale * (burst === "report" ? 0.5 : 1);
    return {
      launchCs: ev.t + cs(launchS),
      burstCs: ev.t + cs(launchS + lift),
      endCs: ev.t + cs(launchS + lift + lifeS + 0.3),
      x,
      bx,
      height: h,
      size: sz,
      colours,
      burst,
      lifeS,
      seed: hash32(`${seed}/${i}`),
    };
  };

  switch (d.delivery) {
    case "shell":
    case "rocket": {
      const heightM = calibre * HEIGHT_M_PER_MM * (d.delivery === "rocket" ? 1.1 : 1);
      const lift = liftSeconds(heightM);
      let life = BURST_LIFE_S[d.burst];
      // a long cue time on a single shell lengthens the burst (hanging willow, long strobe), never shortens it
      if (d.durationS !== null && d.burst !== "report") life = clamp(Math.max(life, d.durationS - lift), life, 7);
      const s = shellShot(0, heightM, hex, d.burst, life, x, 0);
      shots.push(s);
      height = s.height;
      size = s.size;
      if (d.durationS === null) assumed.push("duration");
      durationS = lift + life;
      endS = (s.endCs - ev.t) / 100;
      break;
    }
    case "cake":
    case "candle": {
      const candle = d.delivery === "candle";
      let n = d.shots ?? (candle ? CANDLE_DEFAULT_SHOTS : CAKE_DEFAULT_SHOTS);
      if (d.shots === null) assumed.push("shots");
      n = clamp(Math.round(n), 1, 300);
      if (d.durationS === null) {
        durationS = n * (candle ? CANDLE_INTERVAL_S : CAKE_INTERVAL_S);
        assumed.push("duration");
      }
      const interval = durationS / n;
      const heightM = calibre * (candle ? 1 : HEIGHT_M_PER_MM);
      const asComet = candle || d.cometShots;
      for (let i = 0; i < n; i++) {
        const launchS = i === 0 ? 0 : i * interval + (r() - 0.5) * interval * 0.3;
        const colour = hex.length > 1 ? [hex[i % hex.length]] : hex;
        let bx = x + (r() - 0.5) * 0.03;
        if (d.fan) {
          const phase = (i % 8) / 8; // 0..1 sweep, back and forth
          bx = x + (phase < 0.5 ? phase * 4 - 1 : 3 - phase * 4) * 0.1;
        }
        const hM = heightM * (0.92 + r() * 0.16);
        if (asComet) {
          const top = 0.2 + hM / 32;
          const burst: Burst = d.burst === "none" ? "none" : d.burst;
          const s: Shot = {
            launchCs: ev.t + cs(launchS),
            burstCs: ev.t + cs(launchS + top),
            endCs: ev.t + cs(launchS + top + STAR_FADE_S + (burst !== "none" ? BURST_LIFE_S[burst] * 0.7 : 0)),
            x,
            bx,
            height: heightFraction(hM),
            size: heightFraction(hM) * BURST_RADIUS_PER_HEIGHT * 0.6,
            colours: colour,
            burst,
            lifeS: burst !== "none" ? BURST_LIFE_S[burst] * 0.7 : STAR_FADE_S,
            seed: hash32(`${seed}/${i}`),
            star: true,
          };
          shots.push(s);
        } else {
          shots.push(shellShot(launchS, hM, colour, d.burst, BURST_LIFE_S[d.burst] * 0.8, bx, i, 0.8));
        }
      }
      height = heightFraction(heightM);
      size = shots[0].size;
      endS = Math.max(...shots.map((s) => s.endCs - ev.t)) / 100;
      break;
    }
    case "comet": {
      const heightM = calibre;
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
      const heightM = calibre * 0.5;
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
      height = heightFraction(d.delivery === "fountain" ? 4 : 2);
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
    assumed: [...new Set(assumed)],
  };
}

/** Effects for a list of events (any order), laid out together. Sorted by start time. */
export function buildEffects(events: SimEvent[], lib: Library | null): EffectSpec[] {
  const valid = events.filter((e) => Number.isFinite(e.t) && Number.isFinite(e.channel) && Number.isFinite(e.cue));
  const slots = layoutSlots(valid);
  return valid
    .map((e, i) => effectFor(e, i, slots.get(`${e.channel}/${e.cue}`) ?? 0.5, describeCue(lib, e.channel, e.cue, e.note)))
    .sort((a, b) => a.startCs - b.startCs || a.eventIndex - b.eventIndex);
}

const lengthOf = (effects: EffectSpec[], min = 0) => effects.reduce((m, e) => Math.max(m, e.endCs), min) + 100;

/** One scene from 0. */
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
export function showTimeline(lib: Library, show: Show): SimTimeline {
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
