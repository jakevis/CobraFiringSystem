/**
 * Draws one frame of the show simulation on a Canvas 2D context. A pure
 * function of (effects, show time, size): nothing is carried from one frame
 * to the next, so pausing, rewinding and jumping always draw the right
 * picture. Every star's position is a closed-form function of its age
 * (drag and gravity), and every random choice comes from the shot's seed.
 *
 * No React, no DOM lookups: runs on the web (a <canvas>) and inside the
 * native app's WebView (bundled by scripts/build-sim-bundle.ts).
 */
import { rng, SPARK_LIFE_S } from "./shared";
import type { Burst, EffectSpec, Shot } from "./types";

export interface DrawOptions {
  /** Show the firework's name at the ground when it fires. */
  labels: boolean;
}

interface Geo {
  w: number;
  h: number;
  groundY: number;
  skyH: number;
  /** Burst radius scale: narrow screens shrink bursts so they fit across. */
  rScale: number;
  /** Star size scale for the screen size. */
  dot: number;
  /** Room left at each side, so bursts above the outer positions fit without bending their path. */
  side: number;
}

const SKY_TOP = "#02030a";
const SKY_LOW = "#0c1530";
const GROUND = "#040507";

function geometry(w: number, h: number): Geo {
  const groundY = Math.round(h * 0.88);
  const skyH = groundY - h * 0.04;
  return { w, h, groundY, skyH, rScale: Math.min(1, w / (skyH * 1.1)), dot: Math.min(1.6, Math.max(0.8, Math.min(w, h) / 600)), side: 0 };
}

/** Most of the width left free at each side. */
const MAX_SIDE = 0.3;
const sides = new WeakMap<EffectSpec[], Map<string, number>>();

/** The least room at the sides (px) with which every burst fits, at most MAX_SIDE of the width (then the edge cuts it off). */
function sideRoom(g: Geo, effects: EffectSpec[]): number {
  const key = `${g.w}x${g.h}`;
  const known = sides.get(effects) ?? new Map<string, number>();
  sides.set(effects, known);
  let side = known.get(key);
  if (side === undefined) {
    side = 0;
    for (const e of effects)
      for (const s of e.shots) {
        const r = burstR(g, s);
        const off = (s.drift ?? 0) * g.skyH;
        for (const [x, d] of [[s.bx, off], [1 - s.bx, -off]]) if (x < 0.45) side = Math.max(side, (r - d - x * g.w) / (1 - 2 * x));
      }
    side = Math.min(side, MAX_SIDE * g.w);
    known.set(key, side);
  }
  return side;
}

const px = (g: Geo, x: number) => g.side + x * (g.w - 2 * g.side);
const burstR = (g: Geo, s: Shot) => (s.burst === "none" ? 0 : s.size * g.skyH * g.rScale * 0.9);
/** Break point across: straight above the launch unless the shot itself goes sideways (a fan cake, a leaning tube). */
const burstX = (g: Geo, s: Shot) => px(g, s.bx) + (s.drift ?? 0) * g.skyH;
const py = (g: Geo, height: number) => g.groundY - height * g.skyH;

// ---------------------------------------------------------------- burst particles (cached per shot seed)

interface Star {
  dx: number;
  dy: number;
  sp: number;
  c: number;
  ph: number;
}

const cache = new Map<string, Star[]>();

function stars(seed: number, burst: Burst, n: number): Star[] {
  const key = `${seed}/${burst}/${n}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const r = rng(seed);
  const out: Star[] = [];
  const tilt = (r() - 0.5) * 2.2;
  for (let i = 0; i < n; i++) {
    let dx: number;
    let dy: number;
    if (burst === "ring") {
      const a = (i / n) * Math.PI * 2;
      dx = Math.cos(a);
      dy = Math.sin(a) * Math.cos(tilt);
    } else if (burst === "palm") {
      const a = (i / n) * Math.PI * 2 + r() * 0.3;
      dx = Math.cos(a);
      dy = Math.sin(a) * 0.8 - 0.25;
    } else {
      // uniform on a sphere, seen from the side
      const u = r() * 2 - 1;
      const a = r() * Math.PI * 2;
      const s = Math.sqrt(1 - u * u);
      dx = s * Math.cos(a);
      dy = u;
    }
    out.push({ dx, dy, sp: 0.85 + r() * 0.2, c: i, ph: r() });
  }
  if (cache.size > 4000) cache.clear();
  cache.set(key, out);
  return out;
}

interface Style {
  n: number;
  k: number; // drag, 1/s
  g: number; // gravity as a share of the radius per s^2
  trail: number; // trail samples
  dt: number; // s between trail samples
  head: number; // star radius, px
}

const STYLE: Record<Exclude<Burst, "none" | "report">, Style> = {
  peony: { n: 70, k: 2.6, g: 0.55, trail: 3, dt: 0.035, head: 1.8 },
  chrysanthemum: { n: 80, k: 2.4, g: 0.5, trail: 9, dt: 0.03, head: 1.5 },
  willow: { n: 60, k: 3.0, g: 1.15, trail: 14, dt: 0.07, head: 1.3 },
  palm: { n: 8, k: 1.8, g: 0.7, trail: 16, dt: 0.035, head: 3 },
  crossette: { n: 12, k: 2.2, g: 0.5, trail: 4, dt: 0.035, head: 2 },
  strobe: { n: 55, k: 2.2, g: 0.45, trail: 0, dt: 0, head: 2.2 },
  crackle: { n: 50, k: 2.4, g: 0.6, trail: 2, dt: 0.035, head: 1.3 },
  ring: { n: 48, k: 2.6, g: 0.45, trail: 3, dt: 0.035, head: 1.8 },
  timerain: { n: 55, k: 3.0, g: 1.1, trail: 12, dt: 0.07, head: 1.3 },
};

/** Distance travelled after `a` s with drag k: (1 - e^-ka) / k. */
const fk = (a: number, k: number) => (1 - Math.exp(-k * a)) / k;

/** Hash of two integers to 0-1, for flicker that depends only on time. */
function h01(a: number, b: number): number {
  let x = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be5ab, 0xc2b2ae35);
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15;
  return (x >>> 0) / 4294967296;
}

function dot(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, colour: string, alpha: number): void {
  if (alpha <= 0.01) return;
  ctx.globalAlpha = Math.min(1, alpha);
  ctx.fillStyle = colour;
  if (r < 1.4) {
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
    return;
  }
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

function glow(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, colour: string, alpha: number): void {
  if (alpha <= 0.01 || r <= 0) return;
  const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
  grad.addColorStop(0, colour);
  grad.addColorStop(1, "rgba(0,0,0,0)");
  ctx.globalAlpha = Math.min(1, alpha);
  ctx.fillStyle = grad;
  ctx.fillRect(x - r, y - r, r * 2, r * 2);
}

// ---------------------------------------------------------------- the break

function drawBurst(ctx: CanvasRenderingContext2D, g: Geo, s: Shot, a: number, cx: number, cy: number): void {
  const R = s.size * g.skyH * g.rScale;
  const life = s.lifeS;
  const first = s.colours[0] ?? "#ffffff";
  if (s.burst === "none") return;
  if (s.burst === "report") {
    if (a < 0.14) {
      glow(ctx, cx, cy, R * (1.2 + a * 6), "#ffffff", 1 - a / 0.14);
      dot(ctx, cx, cy, R * 0.25 * (1 - a / 0.14) + 2, "#ffffff", 1);
    }
    const sp = stars(s.seed, "peony", 24);
    for (const st of sp) {
      const f = fk(a, 6);
      const al = 1 - a / 0.35;
      dot(ctx, cx + st.dx * R * 6 * st.sp * f, cy + st.dy * R * 6 * st.sp * f, 1.2 * g.dot, "#fff6d8", al);
    }
    return;
  }
  const st = STYLE[s.burst];
  if (a < 0.1) glow(ctx, cx, cy, R * 0.6, s.burst === "willow" || s.burst === "crackle" || s.burst === "timerain" ? "#ffcf70" : "#ffffff", (1 - a / 0.1) * 0.55);
  const list = stars(s.seed, s.burst, st.n);
  const G = st.g * R;
  const fadeEnd = life;
  const pos = (star: Star, t: number): [number, number] => {
    const v = R * st.k * star.sp;
    const f = fk(t, st.k);
    return [cx + star.dx * v * f, cy + star.dy * v * f + (G * (t - f)) / st.k];
  };
  for (const star of list) {
    const colour = s.colours[star.c % s.colours.length] ?? first;
    const ownLife = fadeEnd * (0.85 + star.ph * 0.25);
    if (a > ownLife) continue;
    const hanging = s.burst === "willow" || s.burst === "timerain";
    const fade = Math.pow(1 - a / ownLife, hanging ? 0.7 : 1.2);
    const head = st.head * g.dot;

    if (s.burst === "crossette" && a > 0.55) {
      // each star splits into four
      const [sx, sy] = pos(star, 0.55);
      const r2 = rng(Math.floor(star.ph * 1e9));
      const base = Math.atan2(star.dy, star.dx) + Math.PI / 4;
      for (let q = 0; q < 4; q++) {
        const ang = base + (q * Math.PI) / 2 + (r2() - 0.5) * 0.3;
        const v2 = R * 0.55 * st.k;
        for (let j = 0; j <= 3; j++) {
          const t2 = a - 0.55 - j * 0.03;
          if (t2 < 0) break;
          const f = fk(t2, st.k);
          const x = sx + Math.cos(ang) * v2 * f;
          const y = sy + Math.sin(ang) * v2 * f + (G * (t2 - f)) / st.k;
          dot(ctx, x, y, j === 0 ? head * 0.8 : head * 0.5, colour, fade * (1 - j / 4));
        }
      }
      continue;
    }

    if (s.burst === "strobe" && a > 0.35) {
      if (h01(star.c + s.seed, Math.floor(a * 14)) < 0.5) continue;
      const [x, y] = pos(star, a);
      dot(ctx, x, y, head * 1.2, colour, Math.max(0.5, fade));
      continue;
    }

    // crackle: stars turn to flashes; time rain: hanging willow stars that start crackling late
    if ((s.burst === "crackle" && a > ownLife * 0.45) || (s.burst === "timerain" && a > ownLife * 0.55)) {
      const [x, y] = pos(star, a);
      const fr = Math.floor(a * 22);
      for (let q = 0; q < 3; q++) {
        if (h01(star.c * 7 + q + s.seed, fr) < 0.55) continue;
        const ox = (h01(star.c * 13 + q, fr + 99) - 0.5) * R * 0.18;
        const oy = (h01(star.c * 17 + q, fr + 7) - 0.5) * R * 0.18;
        dot(ctx, x + ox, y + oy, head * 1.1, "#fff4d0", fade + 0.3);
      }
      continue;
    }

    for (let j = st.trail; j >= 0; j--) {
      const t = a - j * st.dt;
      if (t < 0) continue;
      const [x, y] = pos(star, t);
      const tf = 1 - j / (st.trail + 1);
      dot(ctx, x, y, j === 0 ? head : head * (0.4 + 0.5 * tf), colour, fade * (j === 0 ? 1 : tf * (hanging ? 0.55 : 0.7)));
    }
  }
}

// ---------------------------------------------------------------- deliveries

function drawShell(ctx: CanvasRenderingContext2D, g: Geo, e: EffectSpec, s: Shot, t: number): void {
  if (t < s.launchCs) return;
  const x0 = px(g, s.x);
  const x1 = burstX(g, s);
  const y1 = py(g, s.height);
  const later = s.fromHeight !== undefined;
  // a later break of a multi-break shell climbs from the previous break point
  const xs = later ? x1 : x0;
  const y0 = later ? py(g, s.fromHeight!) : g.groundY;
  if (!later && t < s.launchCs + 6) glow(ctx, x0, g.groundY, 14 * g.dot, "#ffd38a", 0.5 * (1 - (t - s.launchCs) / 6));
  const rocket = e.delivery === "rocket" && !later;
  const rising = later ? "none" : (s.rising ?? "none");
  if (t < s.burstCs) {
    const span = s.burstCs - s.launchCs;
    const coconut = rising === "coconut";
    const tail = rising === "tail" || rising === "crackle" || coconut;
    const bright = rocket || rising === "whistle" || tail;
    const n = rocket || rising === "whistle" ? 10 : coconut ? 16 : tail ? 12 : later ? 3 : 5;
    const colour = rising === "whistle" ? "#fff3d6" : tail ? (s.tail ?? "#ffc864") : rocket ? "#ffd58a" : "#ffcf88";
    const at = (tt: number): [number, number] | null => {
      const p = (tt - s.launchCs) / span;
      if (p < 0) return null;
      const e2 = 1 - (1 - p) * (1 - p);
      const wob = rocket || rising === "whistle" ? Math.sin(p * 18 + s.seed) * 3 * g.dot : 0;
      // x and y ease alike: the climb is a straight line from the tube to the break (no sideways hook at the top)
      return [xs + (x1 - xs) * e2 + wob, y0 + (y1 - y0) * e2];
    };
    for (let j = n; j >= 0; j--) {
      const pt = at(t - j * 2.5);
      if (!pt) continue;
      // a coconut tail is thick, like a palm's arm
      const size = (coconut ? (j === 0 ? 3 : 2.2 - j * 0.06) : j === 0 ? (bright ? 2 : 1.6) : bright ? 1.3 : 1) * g.dot;
      dot(ctx, pt[0], pt[1], size, colour, (bright ? 0.95 : 0.55) * (1 - j / (n + 1)));
    }
    if (rising === "crackle") {
      // crackling flashes along the tail
      const fr = Math.floor(t / 3);
      for (let q = 0; q < 6; q++) {
        if (h01(q + s.seed, fr) < 0.45) continue;
        const pt = at(t - h01(q, fr + 3) * 30);
        if (pt) dot(ctx, pt[0] + (h01(q + 9, fr) - 0.5) * 10 * g.dot, pt[1] + (h01(q + 4, fr) - 0.5) * 10 * g.dot, 1.4 * g.dot, "#fff4d0", 1);
      }
    }
    if (rising === "whistle") {
      const pt = at(t);
      if (pt) glow(ctx, pt[0], pt[1], 9 * g.dot, "#fff3d6", 0.35);
    }
    return;
  }
  drawBurst(ctx, g, s, (t - s.burstCs) / 100, x1, y1);
}

function drawStar(ctx: CanvasRenderingContext2D, g: Geo, e: EffectSpec, s: Shot, t: number): void {
  // comets and candle stars: a bright star with a tail, rising and slowing to the top
  if (t < s.launchCs) return;
  const x0 = px(g, s.x);
  const x1 = burstX(g, s);
  const y1 = py(g, s.height);
  const span = Math.max(1, s.burstCs - s.launchCs);
  const colour = s.colours[0] ?? "#ffbf3f";
  const candle = e.delivery === "candle";
  const head = (candle ? 3 : 2.6) * g.dot;
  const after = t - s.burstCs;
  if (after > 0 && s.burst !== "none") {
    drawBurst(ctx, g, s, after / 100, x1, y1);
    return;
  }
  const fadeCs = 60;
  const fade = after > 0 ? Math.max(0, 1 - after / fadeCs) : 1;
  if (fade <= 0) return;
  const at = (tt: number): [number, number] => {
    const p = Math.min(1, Math.max(0, (tt - s.launchCs) / span));
    const e2 = 1 - (1 - p) * (1 - p);
    const sag = tt > s.burstCs ? ((tt - s.burstCs) / 100) ** 2 * 0.05 * g.skyH : 0;
    return [x0 + (x1 - x0) * e2, g.groundY + (y1 - g.groundY) * e2 + sag];
  };
  const n = candle ? 6 : 14;
  for (let j = n; j >= 0; j--) {
    const tt = t - j * 2;
    if (tt < s.launchCs) continue;
    const [x, y] = at(tt);
    const tf = 1 - j / (n + 1);
    dot(ctx, x, y, j === 0 ? head : head * 0.35 + head * 0.4 * tf, colour, fade * (j === 0 ? 1 : tf * 0.8));
    if (j === 0) glow(ctx, x, y, head * 5, colour, fade * 0.35);
  }
  if (!candle) {
    // crumbs falling off the tail
    const r = rng(s.seed ^ Math.floor(t / 4));
    for (let q = 0; q < 6; q++) {
      const back = r() * 30;
      if (t - back < s.launchCs) continue;
      const [x, y] = at(t - back);
      dot(ctx, x + (r() - 0.5) * 6, y + back * 0.25 * g.dot, 0.9 * g.dot, q % 2 ? colour : "#ffd9a0", fade * (1 - back / 30) * 0.8);
    }
  }
  if (s.burst === "crackle" && after > -20) {
    const [x, y] = at(t);
    for (let q = 0; q < 5; q++) if (h01(q + s.seed, Math.floor(t / 3)) > 0.5) dot(ctx, x + (h01(q, Math.floor(t)) - 0.5) * 20, y + (h01(q + 5, Math.floor(t)) - 0.5) * 20, 1.2, "#fff4d0", fade);
  }
}

function drawMine(ctx: CanvasRenderingContext2D, g: Geo, s: Shot, t: number): void {
  const a = (t - s.launchCs) / 100;
  if (a < 0 || a > s.lifeS + 0.3) return;
  const x0 = px(g, s.x);
  const H = s.height * g.skyH;
  if (a < 0.12) glow(ctx, x0, g.groundY, 40 * g.dot, "#ffd38a", 0.7 * (1 - a / 0.12));
  const list = stars(s.seed, "peony", 60);
  const k = 1.4;
  for (const st of list) {
    const ang = (st.ph - 0.5) * 0.9; // +-26 degrees from straight up
    const v = H * 2.6 * st.sp;
    const vx = Math.sin(ang) * v;
    const vy = -Math.cos(ang) * v;
    const G = H * 3.2;
    const ownLife = s.lifeS * (0.7 + st.ph * 0.4);
    if (a > ownLife) continue;
    const fade = Math.pow(1 - a / ownLife, 0.9);
    const colour = s.colours[st.c % s.colours.length] ?? "#ffbf3f";
    for (let j = 4; j >= 0; j--) {
      const tt = a - j * 0.03;
      if (tt < 0) continue;
      const f = fk(tt, k);
      const x = x0 + vx * f;
      const y = g.groundY + vy * f + (G * (tt - f)) / k;
      if (y > g.groundY) continue;
      if (j === 0 && s.burst === "crackle" && a > ownLife * 0.5) {
        if (h01(st.c + s.seed, Math.floor(a * 22)) > 0.45) dot(ctx, x, y, 1.6 * g.dot, "#fff4d0", fade + 0.3);
        continue;
      }
      if (j === 0 && s.burst === "strobe" && h01(st.c + s.seed, Math.floor(a * 14)) < 0.5) continue;
      dot(ctx, x, y, (j === 0 ? 2 : 1) * g.dot, colour, fade * (1 - j / 5));
    }
  }
}

function drawFountain(ctx: CanvasRenderingContext2D, g: Geo, e: EffectSpec, t: number): void {
  const start = e.tCs / 100;
  const end = (e.tCs + e.durationCs) / 100;
  const now = t / 100;
  const L = SPARK_LIFE_S;
  if (now < start || now > end + L) return;
  const x0 = px(g, e.x);
  const wheel = e.delivery === "wheel";
  const H = e.height * g.skyH;
  const cy = wheel ? g.groundY - H : g.groundY;
  const dt = wheel ? 0.012 : 0.02;
  const first = Math.max(0, Math.ceil((now - L - start) / dt));
  const last = Math.floor((Math.min(now, end) - start) / dt);
  const ramp = Math.min(1, (now - start) / 0.4) * Math.min(1, Math.max(0, (end - now) / 0.6 + 0.2));
  if (now <= end) glow(ctx, x0, cy, (wheel ? 22 : 18) * g.dot, e.colours[0] ?? "#ffffff", 0.35 * ramp);
  const k = 1.2;
  for (let j = first; j <= last; j++) {
    const emit = start + j * dt;
    const age = now - emit;
    const life = L * (wheel ? 0.55 : 1);
    if (age < 0 || age > life) continue;
    const r = rng(e.seed + j * 7919);
    const colour = e.colours[j % e.colours.length] ?? "#ffffff";
    let vx: number;
    let vy: number;
    let G: number;
    if (wheel) {
      const spin = emit * 9;
      const sp = H * 2.2 * (0.7 + r() * 0.5);
      vx = -Math.sin(spin) * sp;
      vy = Math.cos(spin) * sp;
      G = H * 3;
    } else {
      const ang = (r() - 0.5) * 0.55;
      const sp = H * 3.1 * (0.75 + r() * 0.35);
      vx = Math.sin(ang) * sp;
      vy = -Math.cos(ang) * sp;
      G = H * 5.5;
    }
    const fade = (1 - age / life) * (0.6 + 0.4 * ramp);
    for (let q = 2; q >= 0; q--) {
      const tt = age - q * 0.025;
      if (tt < 0) continue;
      const f = fk(tt, k);
      const x = x0 + (wheel ? Math.cos(emit * 9) * 6 : 0) + vx * f;
      const y = cy + (wheel ? Math.sin(emit * 9) * 6 : 0) + vy * f + (G * (tt - f)) / k;
      if (y > g.groundY) continue;
      if (q === 0 && e.burst === "crackle" && age > life * 0.6) {
        if (h01(j, Math.floor(now * 22)) > 0.5) dot(ctx, x, y, 1.5 * g.dot, "#fff4d0", 1);
        continue;
      }
      dot(ctx, x, y, (q === 0 ? 1.3 : 0.8) * g.dot, colour, fade * (1 - q / 3));
    }
  }
}

// ---------------------------------------------------------------- frame

/** Light thrown on the sky by bursts in their first half second (0-1). */
function skyLight(effects: EffectSpec[], t: number): { amount: number; colour: string } {
  let amount = 0;
  let colour = "#ffffff";
  let best = 0;
  for (const e of effects) {
    if (t < e.startCs || t > e.endCs) continue;
    for (const s of e.shots) {
      const a = (t - s.burstCs) / 100;
      if (a < 0 || a > 0.6 || s.burst === "none") continue;
      const v = (1 - a / 0.6) * s.size * (s.burst === "report" ? 3 : 1);
      amount += v;
      if (v > best) {
        best = v;
        colour = s.burst === "report" ? "#ffffff" : (s.colours[0] ?? "#ffffff");
      }
    }
  }
  return { amount: Math.min(1, amount * 1.5), colour };
}

let starField: { x: number; y: number; r: number; a: number }[] | null = null;

function background(ctx: CanvasRenderingContext2D, g: Geo, light: { amount: number; colour: string }): void {
  const grad = ctx.createLinearGradient(0, 0, 0, g.groundY);
  grad.addColorStop(0, SKY_TOP);
  grad.addColorStop(1, SKY_LOW);
  ctx.globalCompositeOperation = "source-over";
  ctx.globalAlpha = 1;
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, g.w, g.groundY);
  if (!starField) {
    const r = rng(12345);
    starField = Array.from({ length: 90 }, () => ({ x: r(), y: r() * 0.8, r: 0.4 + r() * 0.8, a: 0.15 + r() * 0.45 }));
  }
  ctx.fillStyle = "#cfd8ff";
  for (const s of starField) {
    ctx.globalAlpha = s.a;
    ctx.fillRect(s.x * g.w, s.y * g.groundY, s.r, s.r);
  }
  if (light.amount > 0.01) {
    ctx.globalAlpha = light.amount * 0.14;
    ctx.fillStyle = light.colour;
    ctx.fillRect(0, 0, g.w, g.groundY);
  }
  ctx.globalAlpha = 1;
  ctx.fillStyle = GROUND;
  ctx.fillRect(0, g.groundY, g.w, g.h - g.groundY);
  ctx.fillStyle = "rgba(140,160,200,0.18)";
  ctx.fillRect(0, g.groundY, g.w, 1);
}

function labels(ctx: CanvasRenderingContext2D, g: Geo, effects: EffectSpec[], t: number): void {
  const show = effects.filter((e) => t >= e.tCs && t < e.tCs + 260).sort((a, b) => a.x - b.x);
  if (!show.length) return;
  const size = Math.round(11 * Math.min(1.3, Math.max(0.9, g.dot)));
  ctx.font = `600 ${size}px -apple-system, system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  const rowEnds: number[] = [];
  for (const e of show) {
    const text = e.label.length > 26 ? `${e.label.slice(0, 25)}…` : e.label;
    const w = ctx.measureText(text).width + 8;
    const x = Math.min(g.w - w / 2 - 2, Math.max(w / 2 + 2, px(g, e.x)));
    let row = rowEnds.findIndex((end) => end < x - w / 2);
    if (row < 0) {
      row = rowEnds.length;
      rowEnds.push(0);
    }
    rowEnds[row] = x + w / 2;
    const y = g.groundY + 6 + row * (size + 4);
    if (y + size > g.h) continue;
    const age = (t - e.tCs) / 100;
    const alpha = age < 1.8 ? 1 : Math.max(0, 1 - (age - 1.8) / 0.8);
    ctx.globalAlpha = alpha * 0.9;
    ctx.fillStyle = e.colours[0] ?? "#ffffff";
    ctx.fillRect(px(g, e.x) - 1, g.groundY - 3, 2, 3);
    ctx.fillStyle = "#e9edf5";
    ctx.fillText(text, x, y);
  }
  ctx.globalAlpha = 1;
}

/**
 * Draws the show at time `tCs` (hundredths) into a w x h area (CSS pixels;
 * the caller sets the device-pixel transform). Effects must be sorted by
 * startCs (buildEffects does that).
 */
export function drawFrame(ctx: CanvasRenderingContext2D, effects: EffectSpec[], tCs: number, w: number, h: number, opts: DrawOptions): void {
  if (w <= 0 || h <= 0) return;
  const g = geometry(w, h);
  g.side = sideRoom(g, effects);
  background(ctx, g, skyLight(effects, tCs));
  ctx.globalCompositeOperation = "lighter";
  for (const e of effects) {
    if (e.startCs > tCs) break;
    if (tCs > e.endCs) continue;
    if (e.delivery === "fountain" || e.delivery === "wheel") drawFountain(ctx, g, e, tCs);
    else if (e.delivery === "mine") for (const s of e.shots) drawMine(ctx, g, s, tCs);
    else
      for (const s of e.shots) {
        if (tCs < s.launchCs || tCs > s.endCs) continue;
        if (s.star) drawStar(ctx, g, e, s, tCs);
        else drawShell(ctx, g, e, s, tCs);
      }
  }
  ctx.globalCompositeOperation = "source-over";
  ctx.globalAlpha = 1;
  if (opts.labels) labels(ctx, g, effects, tCs);
}
