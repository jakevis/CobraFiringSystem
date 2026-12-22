/**
 * Unit checks for the show simulation (src/sim): reading names and stock
 * (type, burst, colours, calibre, shots, burn time), timing (launch at the
 * event, break after the lift), cakes and fountains over their duration,
 * the stable ground layout, show and script timelines, the renderer being a
 * pure function of time (seek and rewind draw the same frame), the player's
 * external clock, and the native WebView bundle being up to date.
 * Run with:  npm test
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { EventMsg } from "../src/api/types";
import { Library, parseLibrary, showView } from "../src/library/model";
import {
  burstFromText,
  calibreFromText,
  coloursFromText,
  deliveryFromCategory,
  deliveryFromText,
  durationFromText,
  isFan,
  shotsFromText,
  tailColoursFromText,
  withoutTails,
} from "../src/sim/classify";
import {
  BREAK_GAP_S,
  buildEffects,
  cakeShotLook,
  cakeShotOffset,
  FAN_HALF,
  MAX_FAN,
  STRAIGHT_SCATTER,
  V_HALF,
  describeCue,
  layoutGround,
  heightFraction,
  layoutSlots,
  liftSeconds,
  SCENE_GAP_CS,
  sceneTimeline,
  scriptEvents,
  showTimeline,
} from "../src/sim/effects";
import { SimPlayer } from "../src/sim/player";
import type { Burst, ColourName } from "../src/sim/types";
import { drawFrame } from "../src/sim/render";
import { SIM_BUNDLE_PATH, simBundleSource } from "./build-sim-bundle";

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown): void {
  if (JSON.stringify(actual) === JSON.stringify(expected)) pass++;
  else {
    fail++;
    console.log(`FAIL ${name}: got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`);
  }
}
const ok = (name: string, cond: boolean, detail?: unknown) => check(name, cond ? true : { false: detail ?? null }, true);

const examples = join(__dirname, "..", "..", "examples");
// the example library seen through the evening show's cue map (cue maps are per show)
const exampleLib = showView(parseLibrary(JSON.parse(readFileSync(join(examples, "library.json"), "utf8"))), "evening");
const stockOrder = JSON.parse(readFileSync(join(examples, "import", "stock-order.json"), "utf8")) as { stock: Library["stock"] };

// ---------------------------------------------------------------- words

check("colours: Red Green and Blue, in order", coloursFromText("Peony Shell 1.75 inch Red Green and Blue"), ["red", "green", "blue"]);
check("colours: golden", coloursFromText("Golden Rain Fountain 45 sec"), ["gold"]);
check("colours: rainbow", coloursFromText("Rainbow peony"), ["red", "green", "blue", "gold", "purple"]);
check("colours: none", coloursFromText("Salute"), []);
check("colours: not inside words", coloursFromText("Bluebird whistler"), []);
check("calibre: 30mm", calibreFromText("Red peony 30mm"), 30);
check("calibre: 50 mm", calibreFromText("Gold willow 50 mm"), 50);
check("calibre: 1.75 inch", calibreFromText("Peony Shell 1.75 inch Red Green and Blue"), 44);
check('calibre: 3"', calibreFromText('3" chrysanthemum'), 76);
check("calibre: 2 m lead is not a calibre", calibreFromText("Electric Igniter 2 m Lead"), null);
check("calibre: 3 in 1 is not a calibre", calibreFromText("3 in 1 cake"), null);
check("shots: 25-shot", shotsFromText("25-shot cake"), 25);
check("shots: 100 Shot", shotsFromText("100 Shot Crackling Barrage"), 100);
check("shots: 10 Ball", shotsFromText("10 Ball Roman Candle"), 10);
check("shots: single shot", shotsFromText("30mm Red Peony Single Shot"), 1);
check("duration: 45 sec", durationFromText("Golden Rain Fountain 45 sec"), 45);
check("duration: 20 Second", durationFromText("Silver Fountain 20 Second"), 20);
check("duration: 16 Shot is not seconds", durationFromText("16 Shot Palm Tree Cake"), null);
check("duration: 42s cake name is shots, not seconds", durationFromText("42s Blue Tail to Gold Ti Willow and Blue Star"), null);
check("duration: Compound 200s is not seconds", durationFromText("Compound Cake 200s WTF Way To Fantastic"), null);
check("duration: Cake 49s is not seconds", durationFromText("Cake 49s Elegance"), null);
check("duration: fountain 20s is seconds", durationFromText("Silver Fountain 20s"), 20);
check("duration: 30 s with a space", durationFromText("Gold Gerb 30 s"), 30);
check("shots: leading 42s", shotsFromText("42s Blue Tail to Gold Ti Willow and Blue Star"), 42);
check("shots: Compound 200s", shotsFromText("Compound Cake 200s WTF Way To Fantastic"), 200);
check("shots: Cake 49s", shotsFromText("Cake 49s Elegance"), 49);
check("shots: fountain 20s is not shots", shotsFromText("Silver Fountain 20s"), null);
check("fan: fan cake", isFan("49 Shot Red Green and Blue Fan Cake"), true);
check("fan: zipper", isFan("36 Shot Zipper Fan Cake"), true);
check("fan: plain cake", isFan("25-shot cake"), false);

const deliveries: [string, string | null][] = [
  ["Red peony 30mm", null],
  ["Blue comet", "comet"],
  ["Crackling mine", "mine"],
  ["Silver fountain", "fountain"],
  ["Golden Rain Fountain 45 sec", "fountain"],
  ["25-shot cake", "cake"],
  ["100 Shot Crackling Barrage", "cake"],
  ["Gold comet cake", "cake"],
  ["Salute", "shell"],
  ["10 Ball Roman Candle", "candle"],
  ["Whistling rocket", "rocket"],
  ["Small Spinning Wheel", "wheel"],
  ["Golden rain", "fountain"],
];
for (const [name, want] of deliveries) check(`delivery from words: ${name}`, deliveryFromText(name), want);
check("delivery from category: single shot", deliveryFromCategory("single shot"), "shell");
check("delivery from category: Roman Candle (any case)", deliveryFromCategory("Roman Candle"), "candle");
check("delivery from category: other", deliveryFromCategory("other"), null);

const bursts: [string, string | null][] = [
  ["Red peony 30mm", "peony"],
  ["Gold willow 50mm", "willow"],
  ["White strobe", "strobe"],
  ["Crackling mine", "crackle"],
  ["Salute", "report"],
  ["16 Shot Palm Tree Cake", "palm"],
  ["Purple crossette", "crossette"],
  ['3" chrysanthemum', "chrysanthemum"],
  ["75mm Brocade Crown Shell", "willow"],
  ["Gold willow with crackling tips", "willow"],
  ["Green ring shell", "ring"],
  ["25-shot cake", null],
];
for (const [name, want] of bursts) check(`burst from words: ${name}`, burstFromText(name), want);

// ---------------------------------------------------------------- cue descriptions

{
  const d = describeCue(exampleLib, 0, 1);
  check("cue: Red peony 30mm", [d.label, d.delivery, d.burst, d.colours, d.calibreMm, d.durationS], ["Red peony 30mm", "shell", "peony", ["red"], 30, 2.5]);
  check("cue: Red peony assumes the type (no delivery word)", d.assumed.includes("type"), true);
  const strobe = describeCue(exampleLib, 0, 5, "strobe with the comet");
  check("cue: the event note is not read when the cue has an inventory entry", [strobe.delivery, strobe.burst, strobe.colours], ["shell", "strobe", ["white"]]);
  const noInv = describeCue(exampleLib, 9, 9, "Blue comet");
  check("cue: no inventory, the note names it", [noInv.label, noInv.delivery, noInv.colours], ["Blue comet", "comet", ["blue"]]);
  const blank = describeCue(null, 3, 4);
  check("cue: nothing known: a white peony shell, all assumed", [blank.label, blank.delivery, blank.burst, blank.colours, blank.assumed], [
    "Ch 3 cue 4",
    "shell",
    "peony",
    ["white"],
    ["type", "colour", "size"],
  ]);
  const mine = describeCue(exampleLib, 0, 6);
  check("cue: Crackling mine", [mine.delivery, mine.burst, mine.colours], ["mine", "crackle", ["gold"]]);
  const fountain = describeCue(exampleLib, 1, 1);
  check("cue: Silver fountain", [fountain.delivery, fountain.burst, fountain.colours, fountain.durationS], ["fountain", "none", ["silver"], 20]);
}
{
  // stock: category first, numbers from the stock item, inventory duration wins
  const lib: Library = {
    ...exampleLib,
    stock: stockOrder.stock,
    inventory: [
      { id: "a", channel: 5, cue: 1, name: "49 Shot Red Green and Blue Fan Cake", stock_id: "bl-c49-rgb" },
      { id: "b", channel: 5, cue: 2, name: "Mystery", stock_id: "bl-sh75-sal" },
      { id: "c", channel: 5, cue: 3, name: "10 Ball Roman Candle", stock_id: "bl-rc-10", duration_s: 12 },
      { id: "d", channel: 5, cue: 4, name: "Comet-looking name", stock_id: "bl-c16-palm" },
    ],
  };
  const cake = describeCue(lib, 5, 1);
  check("stock: RGB fan cake", [cake.delivery, cake.colours, cake.shots, cake.calibreMm, cake.durationS, cake.fan], ["cake", ["red", "green", "blue"], 49, 25, 30, true]);
  const sal = describeCue(lib, 5, 2);
  check("stock: salute shell via stock name and category", [sal.delivery, sal.burst, sal.calibreMm], ["shell", "report", 75]);
  const candle = describeCue(lib, 5, 3);
  check("stock: candle, inventory duration wins over stock", [candle.delivery, candle.shots, candle.durationS], ["candle", 10, 12]);
  check("stock: category beats words in the name", describeCue(lib, 5, 4).delivery, "cake");

  const fx = buildEffects([{ t: 100, channel: 5, cue: 1 }], lib)[0];
  check("cake: 49 shots", fx.shots.length, 49);
  check("cake: first shot at the event time", fx.shots[0].launchCs, 100);
  ok("cake: last shot before the end of its duration", fx.shots[48].launchCs <= 100 + 3000, fx.shots[48].launchCs);
  ok("cake: shots in time order", fx.shots.every((s, i) => i === 0 || s.launchCs >= fx.shots[i - 1].launchCs - 30));
  check("cake: colours cycle shot by shot", fx.shots.slice(0, 4).map((s) => s.colours), [["#ff3b2f"], ["#3dff6e"], ["#4f82ff"], ["#ff3b2f"]]);
  ok("cake: fan shots break left and right of the launch point", Math.min(...fx.shots.map((s) => s.bx)) < fx.x - 0.05 && Math.max(...fx.shots.map((s) => s.bx)) > fx.x + 0.05);
  const c = buildEffects([{ t: 0, channel: 5, cue: 3 }], lib)[0];
  check("candle: 10 stars over 12 s, rising as stars", [c.shots.length, c.shots.every((s) => s.star), c.durationCs], [10, true, 1200]);
}

// ---------------------------------------------------------------- timing

{
  const fx = buildEffects([{ t: 1000, channel: 0, cue: 3 }], exampleLib)[0]; // Gold willow 50mm, 4 s
  const heightM = 50 * 1.2;
  check("shell: launches at the event time", fx.shots[0].launchCs, 1000);
  check("shell: breaks after the lift for its calibre", fx.shots[0].burstCs, 1000 + Math.round(liftSeconds(heightM) * 100));
  check("shell: height from calibre", fx.height, heightFraction(heightM));
  check("shell: willow lives its style time (4 s cue < lift + 3.8 s)", fx.shots[0].lifeS, 3.8);
  check("shell: visible from the event", fx.startCs, 1000);
  ok("shell: 75mm breaks higher and later than 30mm", (() => {
    const lib: Library = { ...exampleLib, inventory: [{ id: "x", channel: 0, cue: 1, name: "Red peony 75mm" }, { id: "y", channel: 0, cue: 2, name: "Red peony 30mm" }] };
    const [a, b] = buildEffects([{ t: 0, channel: 0, cue: 1 }, { t: 0, channel: 0, cue: 2 }], lib);
    return a.height > b.height && a.shots[0].burstCs > b.shots[0].burstCs;
  })());
  const strobe = buildEffects([{ t: 0, channel: 0, cue: 5 }], exampleLib)[0]; // White strobe, 6 s
  ok("shell: a long cue time lengthens the burst", strobe.shots[0].lifeS > 2.8, strobe.shots[0].lifeS);
  const f = buildEffects([{ t: 200, channel: 1, cue: 1 }], exampleLib)[0]; // Silver fountain, 20 s
  check("fountain: burns its duration, no shots", [f.durationCs, f.shots.length, f.startCs], [2000, 0, 200]);
  check("fountain: sparks linger a moment after", f.endCs, 200 + 2000 + 110);
  ok("fountain: low", f.height < 0.15, f.height);
  const cake = buildEffects([{ t: 0, channel: 2, cue: 1 }], exampleLib)[0]; // 25-shot cake, 18 s
  check("cake: 25-shot cake over 18 s", [cake.delivery, cake.shots.length, cake.durationCs], ["cake", 25, 1800]);
  ok("cake: assumes calibre and colour, not shots", cake.assumed.includes("size") && cake.assumed.includes("colour") && !cake.assumed.includes("shots"), cake.assumed);
  const sal = buildEffects([{ t: 0, channel: 2, cue: 18 }], exampleLib)[0];
  check("salute: a shell with a report", [sal.delivery, sal.burst, sal.colourNames], ["shell", "report", ["white"]]);
  const comet = buildEffects([{ t: 0, channel: 0, cue: 4 }], exampleLib)[0];
  check("comet: one star, from the event", [comet.delivery, comet.shots.length, comet.shots[0].star, comet.shots[0].launchCs], ["comet", 1, true, 0]);
  const mine = buildEffects([{ t: 50, channel: 0, cue: 6 }], exampleLib)[0];
  check("mine: bursts from the ground at the event time", [mine.shots[0].launchCs, mine.shots[0].burstCs], [50, 50]);
}

// ---------------------------------------------------------------- layout

{
  const slots = layoutSlots([
    { channel: 2, cue: 1 },
    { channel: 0, cue: 2 },
    { channel: 0, cue: 1 },
    { channel: 0, cue: 1 },
  ]);
  const x = (c: number, q: number) => slots.get(`${c}/${q}`) as number;
  check("layout: one slot per channel/cue", slots.size, 3);
  ok("layout: by channel then cue, left to right", x(0, 1) < x(0, 2) && x(0, 2) < x(2, 1));
  check("layout: no positions = one point, fanned FAN_STEP apart around the middle", [x(0, 1), x(0, 2), x(2, 1)].map((v) => Math.round(v * 1000)), [488, 500, 512]);
  check("layout: a single cue is in the middle", layoutSlots([{ channel: 7, cue: 7 }]).get("7/7"), 0.5);
  // 54 cues with no positions: a tight cluster at the middle, not a walk across the screen
  const many = layoutSlots(Array.from({ length: 54 }, (_, i) => ({ channel: Math.floor(i / 18), cue: (i % 18) + 1 })));
  const xs = [...many.values()];
  ok("layout: 54 cues with no positions stay within MAX_FAN", Math.max(...xs) - Math.min(...xs) <= MAX_FAN + 1e-9 && Math.abs((Math.max(...xs) + Math.min(...xs)) / 2 - 0.5) < 1e-9, [Math.min(...xs), Math.max(...xs)]);
}

// ---------------------------------------------------------------- scenes, shows, scripts

{
  const evening = exampleLib.shows.find((s) => s.id === "evening")!;
  const tl = showTimeline(exampleLib, evening);
  check("show: two scene marks", tl.scenes.map((s) => s.name), ["BridgeTest", "Finale"]);
  const bt = sceneTimeline(exampleLib, exampleLib.scenes[0]);
  check("show: the second scene starts after the first has died away, plus the gap", tl.scenes[1].startCs, bt.lengthCs - 100 + SCENE_GAP_CS);
  check("show: every event becomes an effect", tl.effects.length, 5 + 6);
  const xs = new Map<string, Set<number>>();
  for (const e of tl.effects) xs.set(`${e.channel}/${e.cue}`, (xs.get(`${e.channel}/${e.cue}`) ?? new Set()).add(e.x));
  check("show: the same cue is in the same spot in every scene", [...xs.values()].every((s) => s.size === 1), true);
  const xsAll = [...xs.values()].map((s) => [...s][0]);
  check("show: different cues in different spots", new Set(xsAll).size, xs.size);
  ok("show: length covers the last effect", tl.lengthCs >= Math.max(...tl.effects.map((e) => e.endCs)));
  check("show: effects sorted by start", tl.effects.every((e, i) => i === 0 || e.startCs >= tl.effects[i - 1].startCs), true);
  check("determinism: same input, same effects", JSON.stringify(showTimeline(exampleLib, evening)), JSON.stringify(tl));
}
{
  const ev = (index: number, time: number | null, channel: number | null, cues: number[], description: string | null): EventMsg => ({
    t: "event",
    script: 0,
    index,
    time,
    step: time === null,
    channel,
    cues,
    row: null,
    description,
  });
  const events = scriptEvents([ev(0, 100, 0, [1, 2], "Red peony 30mm"), ev(1, null, 0, [3], "step"), ev(2, 250, 2, [18], null)]);
  check("script: one effect per cue, STEP events left out", events, [
    { t: 100, channel: 0, cue: 1, note: "Red peony 30mm" },
    { t: 100, channel: 0, cue: 2, note: "Red peony 30mm" },
    { t: 250, channel: 2, cue: 18 },
  ]);
}

// ---------------------------------------------------------------- renderer: a pure function of time

type Call = string;
function fakeCtx(): { ctx: CanvasRenderingContext2D; log: Call[] } {
  const log: Call[] = [];
  const r = (v: unknown) => (typeof v === "number" ? Math.round(v * 100) / 100 : v);
  const grad = { addColorStop: () => undefined };
  const target: Record<string, unknown> = {};
  const ctx = new Proxy(target, {
    get(_t, prop: string) {
      if (prop === "createLinearGradient" || prop === "createRadialGradient") return () => grad;
      if (prop === "measureText") return (s: string) => ({ width: s.length * 6 });
      if (prop in target) return target[prop];
      return (...args: unknown[]) => log.push(`${prop}(${args.map(r).join(",")})`);
    },
    set(_t, prop: string, value) {
      target[prop] = value;
      log.push(`${prop}=${typeof value === "object" ? "obj" : r(value)}`);
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, log };
}
{
  const tl = showTimeline(exampleLib, exampleLib.shows.find((s) => s.id === "evening")!);
  const frame = (t: number) => {
    const { ctx, log } = fakeCtx();
    drawFrame(ctx, tl.effects, t, 1180, 800, { labels: true });
    return log;
  };
  const sample = [150, 420, 700, 2600, 3000];
  const fresh = sample.map(frame);
  // play forwards, jump back, jump around: every frame equals a fresh draw at that time
  const order = [3000, 150, 2600, 420, 700, 150];
  check(
    "render: frames depend only on the time (rewind and jumps)",
    order.map((t) => frame(t).join("|") === fresh[sample.indexOf(t)].join("|")),
    order.map(() => true),
  );
  ok("render: something is drawn mid-show", fresh[1].filter((c) => c.startsWith("arc(") || c.startsWith("fillRect(")).length > 100, fresh[1].length);
  const before = frame(0).filter((c) => c.startsWith("arc(")).length;
  check("render: nothing in the sky before the first event", before, 0);
  ok("render: labels at the ground when a cue fires", frame(110).some((c) => c.startsWith("fillText(Red peony 30mm")));
  check("render: no labels when off", (() => {
    const { ctx, log } = fakeCtx();
    drawFrame(ctx, tl.effects, 110, 1180, 800, { labels: false });
    return log.some((c) => c.startsWith("fillText("));
  })(), false);
  check("render: zero size draws nothing", (() => {
    const { ctx, log } = fakeCtx();
    drawFrame(ctx, tl.effects, 500, 0, 0, { labels: true });
    return log.length;
  })(), 0);
}

// ---------------------------------------------------------------- player: external clock

{
  const g = globalThis as unknown as { requestAnimationFrame: (f: () => void) => number; cancelAnimationFrame: (n: number) => void };
  g.requestAnimationFrame = () => 1;
  g.cancelAnimationFrame = () => undefined;
  let now = 0;
  const { ctx } = fakeCtx();
  const canvas = { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement;
  const p = new SimPlayer(canvas, () => now);
  p.resize(400, 300, 2);
  check("player: canvas at device pixels", [canvas.width, canvas.height], [800, 600]);
  p.setClock(100, true);
  now = 500;
  check("player: runs on from the last report while playing", p.timeAt(now), 150);
  now = 3000;
  check("player: stops 1 s past the last report if reports stop", p.timeAt(now), 200);
  p.setClock(320, true); // close to... no: 200 shown vs 320 reported = jump
  check("player: a big difference is a jump", p.timeAt(now), 320);
  now = 3100; // shown 330
  p.setClock(340, true); // 10 cs drift: eased
  check("player: small drift is eased, not jumped", p.timeAt(now), 330);
  now = 3100 + 250;
  check("player: drift eased out after a quarter second", Math.round(p.timeAt(now)), 340 + 25);
  p.setClock(500, false);
  now = 9000;
  check("player: paused shows exactly the reported time", p.timeAt(now), 500);
  p.setClock(10, false);
  check("player: seek back while paused", p.timeAt(now), 10);
  p.setClock(100, true, 2);
  now += 300;
  check("player: double speed", p.timeAt(now), 160);
  p.setClock(160, true, 0.25);
  now += 400;
  check("player: changing to quarter speed goes on from there", p.timeAt(now), 170);
  p.destroy();
}


// ---------------------------------------------------------------- explicit effect fields, breaks, segments, variants

{
  const base: Library = { ...exampleLib, stock: [], inventory: [], modules: [] };
  const withStock = (stock: Record<string, unknown>, inv: Record<string, unknown> = {}): Library => ({
    ...base,
    stock: [{ id: "s", name: "Red peony 50mm", ...stock } as Library["stock"] extends (infer T)[] | undefined ? T : never],
    inventory: [{ id: "c", channel: 0, cue: 1, name: String(stock.name ?? "Red peony 50mm"), stock_id: "s", ...inv }],
  });
  // explicit fields beat words
  const words = describeCue(withStock({}), 0, 1);
  check("explicit: words alone", [words.burst, words.colours], ["peony", ["red"]]);
  const ex = describeCue(withStock({ colours: ["green", "gold"], burst: "willow" }), 0, 1);
  check("explicit: colours and burst beat the name's words", [ex.burst, ex.colours, ex.assumed.includes("colour")], ["willow", ["green", "gold"], false]);
  check("explicit: salute = report, brocade/nishiki = willow, coconut = palm, time rain", ["salute", "brocade", "nishiki", "coconut", "time rain", "crown", "lace"].map((b) => describeCue(withStock({ burst: b }), 0, 1).burst), [
    "report",
    "willow",
    "willow",
    "palm",
    "timerain",
    "chrysanthemum",
    "strobe",
  ]);
  check("explicit: unknown words are ignored (falls back to the name)", describeCue(withStock({ burst: "sparkly", colours: ["mauve"] }), 0, 1).colours, ["red"]);
  check("words: nishiki, time rain, coconut", ["Nishiki kamuro", "Time rain 75mm", "Coconut tree"].map((t) => burstFromText(t)), ["willow", "timerain", "palm"]);

  // height override
  const tall = buildEffects([{ t: 0, channel: 0, cue: 1 }], withStock({ height_m: 100 }))[0];
  const plain = buildEffects([{ t: 0, channel: 0, cue: 1 }], withStock({}))[0];
  ok("height_m: higher than the 50 mm guess", tall.height > plain.height, [tall.height, plain.height]);
  ok("height_m: lift time follows the height", tall.shots[0].burstCs > plain.shots[0].burstCs);

  // rising effect
  const rise = buildEffects([{ t: 0, channel: 0, cue: 1 }], withStock({ rising: "crackling tail" }))[0];
  check("rising: on the shell's climb", [rise.shots[0].rising, rise.rising], ["crackle", "crackle"]);
  check("rising: coconut tail", buildEffects([{ t: 0, channel: 0, cue: 1 }], withStock({ rising: "coconut tail" }))[0].shots[0].rising, "coconut");
  check("rising: none drawn as the dim spark", plain.shots[0].rising, undefined);

  // a double-break shell
  const dbl = buildEffects([{ t: 0, channel: 0, cue: 1 }], withStock({ breaks: [{ burst: "peony", colours: ["red"] }, { burst: "willow", colours: ["gold"] }] }))[0];
  check("breaks: two shots", [dbl.shots.length, dbl.breaks], [2, 2]);
  const [b1, b2] = dbl.shots;
  check("breaks: each with its own burst and colours", [b1.burst, b1.colours, b2.burst, b2.colours], ["peony", ["#ff3b2f"], "willow", ["#ffbf3f"]]);
  check("breaks: the second climbs from the first break, a beat later", [b2.launchCs, b2.burstCs - b1.burstCs, b2.fromHeight, b2.bx], [b1.burstCs, Math.round(BREAK_GAP_S * 100), b1.height, b1.bx]);
  ok("breaks: the second a little higher", b2.height > b1.height, [b1.height, b2.height]);
  ok("breaks: the effect lasts until the second burst is gone", dbl.endCs >= b2.endCs);
  const triple = describeCue(withStock({ breaks: [{ burst: "peony" }, { burst: "ring" }, {}] }), 0, 1);
  check("breaks: missing fields fall back to the item's (name)", triple.segments[0].breaks.map((b) => [b.bursts, b.colours]), [
    [["peony"], ["red"]],
    [["ring"], ["red"]],
    [["peony"], ["red"]],
  ]);
  check("breaks: a cake fires every shot double", buildEffects([{ t: 0, channel: 0, cue: 1 }], withStock({ category: "cake", shots: 5, breaks: [{}, {}] }))[0].shots.length, 10);

  // a compound cake: chained pieces, in order, duration split by shot count
  const compound = withStock({
    name: "Compound Cake 10s",
    category: "cake",
    duration_s: 10,
    segments: [
      { name: "gold willow", shots: 2 },
      { shots: 3, burst: ["peony", "salute"], colours: ["red", "white", "blue"], pattern: "v" },
      { shots: 5, burst: "chrysanthemum", colours: ["green"] },
    ],
  });
  const cd = describeCue(compound, 0, 1);
  check("compound: shots = sum of the pieces", [cd.shots, cd.segments.length], [10, 3]);
  const cfx = buildEffects([{ t: 0, channel: 0, cue: 1 }], compound)[0];
  check("compound: shots in piece order", cfx.shots.map((x) => x.burst), ["willow", "willow", "peony", "report", "peony", "chrysanthemum", "chrysanthemum", "chrysanthemum", "chrysanthemum", "chrysanthemum"]);
  check("compound: piece colours (words in a piece's name)", [cfx.shots[0].colours, cfx.shots[2].colours, cfx.shots[3].colours, cfx.shots[9].colours], [["#ffbf3f"], ["#ff3b2f"], ["#ffffff"], ["#3dff6e"]]);
  ok("compound: V pattern alternates left and right", cfx.shots[2].bx < cfx.x && cfx.shots[3].bx > cfx.x, cfx.shots.slice(2, 5).map((x) => x.bx));
  ok("compound: last piece ends within the duration", cfx.shots[9].launchCs <= 1000);
  check("compound: shots given on the item win; pieces without a count share the rest", (() => {
    const l = withStock({ category: "cake", shots: 20, segments: [{ shots: 4 }, {}, {}] });
    return buildEffects([{ t: 0, channel: 0, cue: 1 }], l)[0].shots.length;
  })(), 20);

  // a shell assortment: the cue picks the variant
  const assort = (inv: Record<string, unknown>) =>
    withStock(
      {
        name: "Assorted 6 inch shells",
        category: "shell",
        per_pack: 6,
        variants: [
          { name: "Red peony to gold", burst: "peony", colours: ["red"] },
          { name: "Double break green ring", breaks: [{ burst: "ring", colours: ["green"] }, { burst: "strobe", colours: ["white"] }] },
          { name: "Big one", burst: "willow", height_m: 150 },
        ],
      },
      { name: "Assorted 6 inch shells", ...inv },
    );
  const v0 = describeCue(assort({}), 0, 1);
  check("variants: none picked: the first, marked assumed", [v0.variant, v0.burst, v0.assumed.includes("variant")], ["Red peony to gold", "peony", true]);
  const v1 = describeCue(assort({ variant: "double break green ring" }), 0, 1);
  check("variants: picked by name (any case)", [v1.variant, v1.segments[0].breaks.length, v1.label, v1.assumed.includes("variant")], ["Double break green ring", 2, "Assorted 6 inch shells (Double break green ring)", false]);
  check("variants: named in the notes", describeCue(assort({ notes: "the big one at the end" }), 0, 1).variant, "Big one");
  check("variants: the variant's height", describeCue(assort({ variant: "Big one" }), 0, 1).heightM, 150);
}

// ---------------------------------------------------------------- firing positions

{
  const events = [
    { channel: 0, cue: 1 },
    { channel: 0, cue: 2 },
    { channel: 1, cue: 1 },
    { channel: 1, cue: 2 },
    { channel: 2, cue: 1 },
  ];
  const lib: Library = {
    ...exampleLib,
    positions: [
      { id: "left", name: "Left", x_m: 0 },
      { id: "right", name: "Right", x_m: 30 },
      { id: "mid", name: "Middle", x_m: 10 },
    ],
    modules: [
      { channel: 0, type: "18M", position_id: "left" },
      { channel: 1, type: "18M", position_id: "right" },
      { channel: 2, type: "18M" },
    ],
    inventory: [{ id: "x", channel: 1, cue: 2, name: "On a cable", position_id: "mid" }],
  };
  const g = layoutGround(events, lib);
  const at = (k: string) => g.get(k)!;
  ok("positions: module at Left sits left of module at Right", at("0/1") < at("1/1"), [...g]);
  ok("positions: cues at one position are fanned, not stacked", at("0/1") !== at("0/2") && Math.abs(at("0/1") - at("0/2")) <= 0.0121, [at("0/1"), at("0/2")]);
  ok("positions: a cue override moves just that cue (10 m of 30)", at("1/2") > at("0/2") && at("1/2") < at("1/1"), [at("0/2"), at("1/2"), at("1/1")]);
  ok("positions: a cue with no position stands right of the span", at("2/1") > at("1/1"), at("2/1"));
  ok("positions: metres map across the span", Math.abs((at("0/1") + at("0/2")) / 2 - 0.08) < 0.03, [at("0/1"), at("0/2")]);
  check("positions: none defined = the plain layout", [...layoutGround(events, { ...lib, positions: [] })], [...layoutSlots(events)]);
  check("positions: defined but none used = the plain layout", [...layoutGround(events, { ...lib, modules: [], inventory: [] })], [...layoutSlots(events)]);
  const fx = buildEffects([{ t: 0, channel: 1, cue: 1 }, { t: 0, channel: 0, cue: 1 }], lib);
  ok("positions: effects launch from their position", fx.find((e) => e.channel === 0)!.x < fx.find((e) => e.channel === 1)!.x);
  check("positions: one position used = the middle", [...layoutGround([{ channel: 0, cue: 1 }], lib)], [["0/1", 0.5]]);
  // one position with 54 cues (the owner's shows): one point, not 65% of the width
  const one: Library = { ...lib, positions: [{ id: "c", name: "Centre", x_m: 0 }], modules: [{ channel: 0, type: "36M", position_id: "c" }, { channel: 2, type: "18M", position_id: "c" }], inventory: [] };
  const ev54 = Array.from({ length: 54 }, (_, i) => ({ channel: Math.floor(i / 18), cue: (i % 18) + 1 }));
  const g54 = [...layoutGround(ev54, one).values()];
  ok("positions: 54 cues at one position fan at most MAX_FAN wide, centred", Math.max(...g54) - Math.min(...g54) <= MAX_FAN + 1e-9 && Math.abs((Math.max(...g54) + Math.min(...g54)) / 2 - 0.5) < 1e-9, [Math.min(...g54), Math.max(...g54)]);
  ok("positions: ...and still in cue order", g54.every((v, i) => i === 0 || v > g54[i - 1]));
  // two positions with many cues each: the fans do not overlap
  const two: Library = { ...one, positions: [{ id: "c", name: "L", x_m: 0 }, { id: "r", name: "R", x_m: 20 }], modules: [{ channel: 0, type: "36M", position_id: "c" }, { channel: 2, type: "18M", position_id: "r" }] };
  const g2 = layoutGround(ev54, two);
  const left = ev54.filter((e) => e.channel < 2).map((e) => g2.get(`${e.channel}/${e.cue}`)!);
  const right = ev54.filter((e) => e.channel === 2).map((e) => g2.get(`${e.channel}/${e.cue}`)!);
  ok("positions: two positions stay two separate tight clusters", Math.max(...left) < Math.min(...right) && Math.max(...left) - Math.min(...left) <= MAX_FAN + 1e-9, [Math.min(...left), Math.max(...left), Math.min(...right)]);
}


// ---------------------------------------------------------------- colours match the names

check("colours: pigeon blood is red", coloursFromText("Pigeon blood blue dahlia"), ["red", "blue"]);
check("colours: colour on its own is the multicolour set", coloursFromText("Colour palm"), ["red", "green", "blue", "gold", "purple"]);
check("colours: 'strobe colours not listed' is not a colour", coloursFromText("strobe colours not listed"), []);
check("tails: Red Green Blue Purple Tail", tailColoursFromText("49s Red Green Blue Purple Tail Gold Crown"), ["red", "green", "blue", "purple"]);
check("tails: Blue Tail to Gold Willow", tailColoursFromText("42s Blue Tail to Gold Ti Willow and Blue Star"), ["blue"]);
check("tails: Red Coconut Tail", tailColoursFromText("42s Red Coconut Tail to Crackling Willow and Red Strobe"), ["red"]);
check("tails: no colour tail", tailColoursFromText("crackling tail to white strobe"), null);
check("tails: a coconut tail is not a palm", burstFromText(withoutTails("Red Coconut Tail to Crackling Willow")), "crackle");
check("tails: tail colours are not burst colours", coloursFromText(withoutTails("49s Red Green Blue Purple Tail Gold Crown")), ["gold"]);
{
  const look = (bursts: Burst[], colours: ColourName[], n: number) => Array.from({ length: n }, (_, j) => cakeShotLook({ bursts, colours }, j)).map((l) => `${l.burst}:${l.colours.join("/")}`);
  check("cake look: willow-type shots take gold, the others the other colours (any order)", look(["willow", "peony"], ["blue", "gold"], 4), ["willow:gold", "peony:blue", "willow:gold", "peony:blue"]);
  check("cake look: time rain gold, colour strobe cycles", look(["timerain", "strobe"], ["gold", "red", "green", "blue"], 6), ["timerain:gold", "strobe:red", "timerain:gold", "strobe:green", "timerain:gold", "strobe:blue"]);
  check("cake look: white strobe, red and blue peonies", look(["peony", "strobe"], ["red", "white", "blue"], 4), ["peony:red", "strobe:white", "peony:blue", "strobe:white"]);
  check("cake look: one burst cycles all colours", look(["peony"], ["red", "white", "blue"], 4), ["peony:red", "peony:white", "peony:blue", "peony:red"]);
  check("cake look: an all-gold list is left alone", look(["willow", "peony"], ["gold"], 2), ["willow:gold", "peony:gold"]);
}
{
  const lib: Library = {
    ...exampleLib,
    inventory: [
      { id: "a", channel: 8, cue: 1, name: "Assorted (A1)", stock_id: "box", notes: "Over Gold Crown" },
      { id: "b", channel: 8, cue: 2, name: "Assorted (A2-A3)", stock_id: "box", qty: 2 },
      { id: "c", channel: 8, cue: 3, name: "Assorted", stock_id: "box", variant: "Green" },
      { id: "d", channel: 8, cue: 4, name: "Assorted (A4)", stock_id: "box" },
      { id: "e", channel: 8, cue: 5, name: "Crown", stock_id: "crown" },
    ],
    stock: [
      { id: "box", name: "Assorted shells", category: "shell", per_pack: 3, variants: [{ name: "Red", colours: ["red"] }, { name: "Blue", colours: ["blue"] }, { name: "Green", colours: ["green"] }] },
      { id: "crown", name: "49s Red Green Blue Purple Tail Gold Crown", category: "cake", shots: 49, rising: "tail", burst: "crown", colours: ["gold"] },
    ],
  };
  const fx = (cue: number) => buildEffects([{ t: 0, channel: 8, cue }], lib)[0];
  check("variants: dealt out in turn (cue 1 = first)", fx(1).colourNames, ["red"]);
  check("variants: the next cue's two pieces are the next two", fx(2).shots.map((s) => s.colours[0]), ["#4f82ff", "#3dff6e"]);
  check("variants: ...and the label names both", fx(2).label, "Assorted (A2-A3) (Blue · Green)");
  check("variants: a cue that names its variant keeps it and does not count", [fx(3).colourNames, fx(4).colourNames], [["green"], ["red"]]);
  ok("variants: dealt-out ones are marked assumed", fx(1).assumed.includes("variant") && !fx(3).assumed.includes("variant"));
  ok("notes: the cue's notes ('Over Gold Crown') do not colour a stock item", !fx(1).colourNames.includes("gold"));
  const crown = fx(5).shots;
  check("tails: each shot's tail in the next tail colour, the crown gold", [crown.slice(0, 4).map((s) => s.tail), crown[0].colours], [["#ff3b2f", "#3dff6e", "#4f82ff", "#c46bff"], ["#ffbf3f"]]);
}

// ---------------------------------------------------------------- cakes fire from one point

{
  const lib: Library = {
    ...exampleLib,
    inventory: [
      { id: "s", channel: 9, cue: 1, name: "I", stock_id: "s" },
      { id: "f", channel: 9, cue: 2, name: "F", stock_id: "f" },
      { id: "z", channel: 9, cue: 3, name: "Z", stock_id: "z" },
      { id: "v", channel: 9, cue: 4, name: "V", stock_id: "v" },
      { id: "q", channel: 9, cue: 5, name: "Q", stock_id: "q", qty: 4 },
    ],
    stock: [
      { id: "s", name: "Straight", category: "cake", shots: 24, pattern: "straight" },
      { id: "f", name: "Fan", category: "cake", shots: 24, pattern: "fan" },
      { id: "z", name: "Zip", category: "cake", shots: 24, pattern: "zipper" },
      { id: "v", name: "Vee", category: "cake", shots: 24, pattern: "v" },
      { id: "q", name: "Shell", category: "shell", calibre_mm: 44 },
    ],
  };
  const fx = (cue: number) => buildEffects([{ t: 0, channel: 9, cue }], lib)[0];
  const offs = (cue: number) => fx(cue).shots.map((s) => s.bx - s.x);
  const span = (a: number[]) => Math.max(...a) - Math.min(...a);
  for (const cue of [1, 2, 3, 4]) ok(`cake pattern ${cue}: every shot launches from the cake's one spot`, fx(cue).shots.every((s) => s.x === fx(cue).x));
  ok("cake straight: breaks straight above, scatter under 1% of the width", span(offs(1)) <= STRAIGHT_SCATTER + 1e-9, span(offs(1)));
  const fan = offs(2);
  ok("cake fan: sweeps left to right within +/-FAN_HALF", fan.slice(0, 8).every((v, i) => i === 0 || v > fan[i - 1]) && Math.max(...fan.map(Math.abs)) <= FAN_HALF + 0.003, fan.slice(0, 8));
  const zip = offs(3);
  ok("cake zipper: alternates left and right within +/-FAN_HALF", zip.slice(0, 8).every((v, i) => (i % 2 ? v > 0 : v < 0)) && Math.max(...zip.map(Math.abs)) <= FAN_HALF + 0.003, zip.slice(0, 8));
  const vee = offs(4);
  ok("cake v: two fixed angles", vee.every((v, i) => Math.abs(Math.abs(v) - V_HALF) < 0.003 && (i % 2 ? v > 0 : v < 0)), vee.slice(0, 4));
  check("cakeShotOffset: unknown pattern reads as straight (the parser gives straight)", Math.abs(cakeShotOffset("straight", 5, 0.5)), 0);
  // the climb is a straight line from the cake to the break (no sideways hook near the top)
  const e = fx(2);
  const shot = e.shots[0];
  const { ctx, log } = fakeCtx();
  drawFrame(ctx, [{ ...e, shots: [shot] }], Math.round((shot.launchCs + shot.burstCs) / 2), 1000, 800, { labels: false });
  const pts = log
    .map((c) => /^(?:arc|fillRect)\(([-\d.]+),([-\d.]+),([-\d.]+)(?:,([-\d.]+))?/.exec(c))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => (m[0].startsWith("arc") ? [Number(m[1]), Number(m[2])] : [Number(m[1]) + Number(m[3]) / 2, Number(m[2]) + Number(m[4]) / 2]));
  const [gx, gy] = [shot.x * 1000, Math.round(800 * 0.88)];
  const dir = [(shot.bx - shot.x) * 1000, -shot.height * (Math.round(800 * 0.88) - 800 * 0.04)];
  // the shell's trail is the last few dots drawn (the sky's stars come first)
  const trail = pts.slice(-6);
  const off = trail.map(([px, py]) => Math.abs((px - gx) * dir[1] - (py - gy) * dir[0]) / Math.hypot(dir[0], dir[1]));
  ok("cake fan: the rising trail lies on the straight line from the cake to the break", trail.length === 6 && Math.max(...off) < 1, { trail, off });
  const q = fx(5).shots;
  ok("shells: 4 pieces on one cue launch from tubes side by side, each straight up, within 4% of the width", q.every((s) => Math.abs(s.bx - s.x) <= STRAIGHT_SCATTER) && span(q.map((s) => s.x)) <= 0.04 + 1e-9, q.map((s) => [s.x, s.bx]));
}

// ---------------------------------------------------------------- renderer: new kinds draw

{
  const lib: Library = {
    ...exampleLib,
    stock: [
      { id: "d", name: "Double", breaks: [{ burst: "peony", colours: ["red"] }, { burst: "time rain", colours: ["gold"] }], rising: "whistle" },
      { id: "t", name: "Tail", rising: "coconut tail" },
    ],
    inventory: [
      { id: "1", channel: 0, cue: 1, name: "Double", stock_id: "d" },
      { id: "2", channel: 0, cue: 2, name: "Tail", stock_id: "t" },
    ],
  };
  const effects = buildEffects([{ t: 0, channel: 0, cue: 1 }, { t: 0, channel: 0, cue: 2 }], lib);
  for (const t of [50, 150, 250, 300, 400, 600]) {
    const { ctx, log } = fakeCtx();
    drawFrame(ctx, effects, t, 375, 600, { labels: true });
    ok(`renderer: double break, time rain, whistle and coconut tail draw at ${t}`, log.length > 50, log.length);
  }
}

// ---------------------------------------------------------------- pieces per cue (qty)

{
  const lib = (qty?: number, category = "shell"): Library =>
    ({
      ...exampleLib,
      stock: [{ id: "s", name: "Red peony 50mm", category }],
      inventory: [{ id: "c", channel: 0, cue: 1, name: "Red peony 50mm", stock_id: "s", ...(qty === undefined ? {} : { qty }) }],
      modules: [],
    }) as Library;
  check("qty: describeCue reads the pieces", [describeCue(lib(), 0, 1).pieces, describeCue(lib(4), 0, 1).pieces, describeCue(lib(0), 0, 1).pieces], [1, 4, 1]);
  const one = buildEffects([{ t: 0, channel: 0, cue: 1 }], lib())[0];
  const four = buildEffects([{ t: 0, channel: 0, cue: 1 }], lib(4))[0];
  check("qty: four shells on a cue fire four times", [one.shots.length, four.shots.length], [1, 4]);
  ok("qty: the pieces are a little apart in time and place", new Set(four.shots.map((s) => s.bx.toFixed(3))).size === 4 && four.shots.every((s, i) => i === 0 || s.launchCs > four.shots[i - 1].launchCs - 5) && four.shots[3].launchCs <= 40, four.shots.map((s) => [s.launchCs, s.bx]));
  check("qty: capped", buildEffects([{ t: 0, channel: 0, cue: 1 }], lib(50))[0].shots.length, 12);
  check("qty: a cake with qty 2 is still drawn once", buildEffects([{ t: 0, channel: 0, cue: 1 }], lib(2, "cake"))[0].shots.length, buildEffects([{ t: 0, channel: 0, cue: 1 }], lib(1, "cake"))[0].shots.length);
}

// ---------------------------------------------------------------- outer positions and rack angles
{
  const lib: Library = {
    ...exampleLib,
    modules: [{ channel: 0, type: "18M", position_id: "l" }, { channel: 1, type: "18M", position_id: "r" }],
    positions: [{ id: "l", name: "Left", x_m: -15 }, { id: "r", name: "Right", x_m: 15 }],
    stock: [{ id: "q", name: "Shell", category: "shell", calibre_mm: 60, burst: "peony" }],
    inventory: [
      { id: "a", channel: 0, cue: 1, name: "Shell", stock_id: "q", qty: 2, tubes: [{ rack_id: "k", tube: 1 }, { rack_id: "k", tube: 3 }] },
      { id: "b", channel: 1, cue: 1, name: "Shell", stock_id: "q" },
    ],
    racks: [{ id: "k", name: "K", rows: 1, cols: 3 }],
  };
  const events = [{ t: 0, channel: 0, cue: 1 }, { t: 0, channel: 1, cue: 1 }];
  /** Sideways travel (px) of the first piece's rising trail between early and late in the climb. */
  const drift = (l: Library, i: number, w: number) => {
    const fx = buildEffects(events, l);
    const shot = fx[i].shots[0];
    const only = [{ ...fx[i], shots: [shot] }];
    const xAt = (f: number) => {
      const { ctx, log } = fakeCtx();
      drawFrame(ctx, only, Math.round(shot.launchCs + (shot.burstCs - shot.launchCs) * f), w, 800, { labels: false });
      const m = log.map((c) => /^(arc|fillRect)\(([-\d.]+),([-\d.]+),([-\d.]+)/.exec(c)).filter((x): x is RegExpExecArray => !!x).pop()!;
      return m[1] === "arc" ? Number(m[2]) : Number(m[2]) + Number(m[4]) / 2;
    };
    return xAt(0.95) - xAt(0.2);
  };
  for (const w of [1180, 375]) ok(`outer positions: left and right go straight up (${w} px wide)`, Math.abs(drift(lib, 0, w)) < 6 && Math.abs(drift(lib, 1, w)) < 6, [drift(lib, 0, w), drift(lib, 1, w)]);
  const fan: Library = { ...lib, racks: [{ id: "k", name: "K", rows: 1, cols: 3, fan_deg: 20 }] };
  const d = buildEffects(events, fan)[0].shots.map((x) => x.drift ?? 0);
  ok("rack fan: the end tubes lean outwards", d[0] < 0 && d[1] > 0 && Math.abs(d[0] + buildEffects(events, fan)[0].shots[0].height * Math.tan((20 * Math.PI) / 180)) < 1e-9, d);
  ok("rack fan: drawn to the left", drift(fan, 0, 1180) < -30, drift(fan, 0, 1180));
  ok("rack angle: none set, no lean", buildEffects(events, lib).every((e) => e.shots.every((x) => x.drift === undefined)));
}

// ---------------------------------------------------------------- native bundle

check("bundle: src/sim/rendererBundle.generated.ts is up to date (run npm run build:sim)", readFileSync(SIM_BUNDLE_PATH, "utf8") === simBundleSource(), true);

console.log(`verify-sim: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
