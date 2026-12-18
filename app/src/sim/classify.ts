/**
 * Reading a firework's description: delivery (how it flies) from the stock
 * category first, then keywords; burst style, colours, calibre, shot count
 * and burn time from the words in its name and notes. Pure, no React.
 * The rules are written up in docs/simulation.md.
 */
import type { Burst, ColourName, Delivery, Pattern, Rising } from "./types";

export const COLOUR_HEX: Record<ColourName, string> = {
  red: "#ff3b2f",
  green: "#3dff6e",
  blue: "#4f82ff",
  gold: "#ffbf3f",
  silver: "#e6ecf7",
  white: "#ffffff",
  purple: "#c46bff",
  orange: "#ff8a1f",
  pink: "#ff6fcf",
  yellow: "#fff04a",
  aqua: "#40f0ff",
};

/** "Rainbow", "multicolour", "assorted"...: these, in this order. */
export const MULTI: ColourName[] = ["red", "green", "blue", "gold", "purple"];

const COLOUR_WORDS: [RegExp, ColourName | "multi"][] = [
  // "colour" on its own ("colour strobe", "Color Tail", "colour peonies") means several colours; "colours" (plural) does not
  [/\b(rainbow|multi[- ]?colou?r(ed)?|assorted|mixed colou?rs?|variety|colou?rful|colou?r(ed)?|multi)\b/, "multi"],
  // "pigeon blood" is a deep red
  [/\bred\b|\bpigeon[- ]?blood\b/, "red"],
  [/\bgreen\b/, "green"],
  [/\bblue\b/, "blue"],
  [/\bgold(en)?\b|\bbrocade\b/, "gold"],
  [/\bsilver\b|\btitanium\b/, "silver"],
  [/\bwhite\b/, "white"],
  [/\b(purple|violet)\b/, "purple"],
  [/\borange\b/, "orange"],
  [/\b(pink|magenta)\b/, "pink"],
  [/\b(yellow|lemon)\b/, "yellow"],
  [/\b(aqua|cyan|teal|turquoise)\b/, "aqua"],
];

/** Colour words in the order they appear ("Red Green and Blue" = red, green, blue). Empty when none. */
export function coloursFromText(text: string): ColourName[] {
  const t = text.toLowerCase();
  const found: { at: number; c: ColourName | "multi" }[] = [];
  for (const [re, c] of COLOUR_WORDS) {
    const m = re.exec(t);
    if (m) found.push({ at: m.index, c });
  }
  found.sort((a, b) => a.at - b.at);
  const out: ColourName[] = [];
  for (const f of found) for (const c of f.c === "multi" ? MULTI : [f.c]) if (!out.includes(c)) out.push(c);
  return out;
}

// ---------------------------------------------------------------- tails

/** A colour word (or "colour", "multicolour", "pigeon blood") as it may stand before "tail". */
const COLOURISH =
  "(?:red|green|blue|gold(?:en)?|silver|titanium|white|purple|violet|orange|pink|magenta|yellow|lemon|aqua|cyan|teal|turquoise|rainbow|multi[- ]?colou?r(?:ed)?|colou?r(?:ed|ful)?|pigeon[- ]?blood)";
/** "<colour words> [coconut|crackling] tail": "Red Green Blue Purple Tail", "Red Coconut Tail", "Color Tail". */
const COLOUR_TAIL = new RegExp(`((?:\\b${COLOURISH}\\b(?:\\s*(?:,|/|&|\\+|and)\\s*|\\s+))+)(?:(?:coconut|crackling|crackle)\\s+)?tails?\\b`, "gi");
/** A rising-effect phrase with no colour ("Coconut Tail", "crackling tail"): not a burst word. */
const BARE_TAIL = /\b(?:coconut|crackling|crackle)\s+tails?\b/gi;

/**
 * The colours of a rising tail named in the text ("Blue Tail to Gold
 * Willow" = blue; "Red Green Blue Purple Tail" = red, green, blue, purple;
 * "Color Tail" = the multicolour set). Null when no colour tail is named.
 */
export function tailColoursFromText(text: string): ColourName[] | null {
  COLOUR_TAIL.lastIndex = 0;
  const m = COLOUR_TAIL.exec(text);
  if (!m) return null;
  const c = coloursFromText(m[1]);
  return c.length ? c : null;
}

/** The text without its tail phrases, so "Red Coconut Tail to Willow" reads as a willow (not a red palm). */
export function withoutTails(text: string): string {
  return text.replace(COLOUR_TAIL, " ").replace(BARE_TAIL, " ");
}

// ---------------------------------------------------------------- delivery

const CATEGORY: Record<string, Delivery> = {
  cake: "cake",
  "single shot": "shell",
  comet: "comet",
  mine: "mine",
  fountain: "fountain",
  rocket: "rocket",
  "roman candle": "candle",
  shell: "shell",
  wheel: "wheel",
  novelty: "fountain",
};

/** Delivery from the stock category (null for "other", free text it does not know, or none). */
export function deliveryFromCategory(category: string | undefined): Delivery | null {
  if (typeof category !== "string") return null;
  return CATEGORY[category.trim().toLowerCase()] ?? null;
}

/** Delivery from words, most specific first. Null when no word says. */
export function deliveryFromText(text: string): Delivery | null {
  const t = text.toLowerCase();
  if (/\b(fountain|gerb)s?\b/.test(t)) return "fountain";
  if (/\b(wheel|spinner|pinwheel|catherine)s?\b/.test(t)) return "wheel";
  if (/\bmines?\b/.test(t)) return "mine";
  if (/\b(roman candle|candle)s?\b/.test(t)) return "candle";
  if (/\b(rocket|missile|whistl\w*)s?\b/.test(t)) return "rocket";
  const shots = shotsFromText(t);
  if (/\b(cake|barrage|repeater|zipper)s?\b/.test(t) || (shots !== null && shots > 1)) return "cake";
  if (/\b(comet|meteor)s?\b/.test(t)) return "comet";
  if (/\b(shell|aerial|mortar|canister|salute|report|bang|thunder)s?\b/.test(t)) return "shell";
  if (/\brain\b/.test(t)) return "fountain";
  return null;
}

// ---------------------------------------------------------------- burst

const BURST_WORDS: [RegExp, Burst][] = [
  [/\btime[- ]?rain\b/, "timerain"],
  [/\bcrossettes?\b|\bcross\b/, "crossette"],
  [/\b(willow|horsetail|kamuro|brocade|nishiki|rain)s?\b/, "willow"],
  [/\b(palm|coconut)s?\b/, "palm"],
  [/\b(chrysanthemum|chrys|mum|crown)s?\b/, "chrysanthemum"],
  [/\b(strobe|strobing|glitter|twinkl\w*|blink\w*|flash|lace)\b/, "strobe"],
  [/\b(crackl\w*|dragon eggs?)\b/, "crackle"],
  [/\b(salute|report|bang|thunder|boom)s?\b/, "report"],
  [/\b(ring|halo|heart)s?\b/, "ring"],
  [/\b(peony|peonies|dahlia)s?\b/, "peony"],
];

/** The first burst word in the text (reading order). Null when none. */
export function burstFromText(text: string): Burst | null {
  const t = text.toLowerCase();
  let best: { at: number; b: Burst } | null = null;
  for (const [re, b] of BURST_WORDS) {
    const m = re.exec(t);
    if (m && (best === null || m.index < best.at)) best = { at: m.index, b };
  }
  return best?.b ?? null;
}

/** The burst a delivery has when no word says. */
export function defaultBurst(d: Delivery): Burst {
  return d === "shell" || d === "cake" || d === "rocket" ? "peony" : "none";
}

/** Colours when no colour word is given. */
export function defaultColours(d: Delivery, b: Burst): ColourName[] {
  if (b === "strobe" || b === "report") return ["white"];
  if (b === "peony" || b === "ring") return ["white"];
  if (b === "chrysanthemum") return ["silver"];
  if (d === "fountain") return ["silver", "gold"];
  return ["gold"];
}

// ---------------------------------------------------------------- numbers in names

/** Calibre in mm from "30mm", "50 mm", "1.75 inch", '3"', "2-inch". Null when none. */
export function calibreFromText(text: string): number | null {
  const t = text.toLowerCase();
  const mm = /(\d+(?:\.\d+)?)\s*mm\b/.exec(t);
  if (mm) return Number(mm[1]);
  const inch = /(\d+(?:\.\d+)?)\s*(?:-\s*)?(?:inch(?:es)?\b|in\.|"|”)/.exec(t);
  if (inch) return Math.round(Number(inch[1]) * 25.4);
  return null;
}

/** "42s", "200s": a whole number with a bare "s". */
const BARE_S = /\b(\d{1,4})\s?s\b/;

/**
 * A bare "NNs" is a shot count in cake names ("42s Blue Tail", "Compound
 * Cake 200s", "Cake 49s Elegance"): when it leads the name, or the name says
 * cake, compound, barrage or repeater. Elsewhere ("Fountain 20s") it is seconds.
 */
function bareSIsShots(t: string): boolean {
  return /^\s*\d{1,4}\s?s\b/.test(t) || /\b(cake|compound|barrage|repeater)s?\b/.test(t);
}

/** Shot count from "25-shot", "100 Shot", "8 ball", a cake's "42s"; "single shot" = 1. Null when none. */
export function shotsFromText(text: string): number | null {
  const t = text.toLowerCase();
  if (/\bsingle[- ]shot\b/.test(t)) return 1;
  const m = /\b(\d{1,4})\s*[- ]?\s*(?:shots?|balls?)\b/.exec(t);
  if (m) return Number(m[1]);
  const s = bareSIsShots(t) ? BARE_S.exec(t) : null;
  return s ? Number(s[1]) : null;
}

/** Burn time in seconds from "45 sec", "30 seconds", and "20s" except where that is a cake's shot count. Null when none. */
export function durationFromText(text: string): number | null {
  const t = text.toLowerCase();
  const m = /\b(\d+(?:\.\d+)?)\s*(?:secs?|seconds?)\b/.exec(t);
  if (m) return Number(m[1]);
  const s = bareSIsShots(t) ? null : /\b(\d+(?:\.\d+)?)\s?s\b/.exec(t);
  return s ? Number(s[1]) : null;
}

/** Fan / zipper cakes sweep their shots side to side. */
export function isFan(text: string): boolean {
  return /\b(fan|zipper|sweep|sweeping)\b/i.test(text) || /\b[vwz][- ](shape|pattern|fan)\b/i.test(text);
}

/** Cake shots that rise as comets (no break), e.g. "Gold comet cake". */
export function isCometShots(text: string): boolean {
  return /\b(comet|meteor)s?\b/i.test(text);
}

// ---------------------------------------------------------------- explicit stock fields

const COLOUR_SET = new Set(Object.keys(COLOUR_HEX));

/** A stock item's `colours` (or a break's): the known names in order, lower case. Null when absent, not a list or none known. */
export function coloursFromField(v: unknown): ColourName[] | null {
  if (!Array.isArray(v)) return null;
  const out: ColourName[] = [];
  for (const c of v) {
    const n = typeof c === "string" ? c.trim().toLowerCase() : "";
    if (COLOUR_SET.has(n) && !out.includes(n as ColourName)) out.push(n as ColourName);
  }
  return out.length ? out : null;
}

const BURST_FIELD: Record<string, Burst> = {
  peony: "peony",
  chrysanthemum: "chrysanthemum",
  willow: "willow",
  brocade: "willow",
  palm: "palm",
  crossette: "crossette",
  strobe: "strobe",
  crackle: "crackle",
  ring: "ring",
  salute: "report",
  report: "report",
  crown: "chrysanthemum",
  nishiki: "willow",
  kamuro: "willow",
  lace: "strobe",
  "time rain": "timerain",
  coconut: "palm",
};

/** A stock item's `burst` (or a break's). Null when absent or not a known word. */
export function burstFromField(v: unknown): Burst | null {
  return typeof v === "string" ? (BURST_FIELD[v.trim().toLowerCase()] ?? null) : null;
}

const RISING_FIELD: Record<string, Rising> = { none: "none", tail: "tail", "crackling tail": "crackle", whistle: "whistle", "coconut tail": "coconut" };

/** A stock item's `rising`. Null when absent or not a known word. */
export function risingFromField(v: unknown): Rising | null {
  return typeof v === "string" ? (RISING_FIELD[v.trim().toLowerCase()] ?? null) : null;
}

/** `burst` as one word or a list (alternated shot by shot): the known ones in order. Null when none known. */
export function burstsFromField(v: unknown): Burst[] | null {
  const out: Burst[] = [];
  for (const w of Array.isArray(v) ? v : [v]) {
    const b = burstFromField(w);
    if (b && !out.includes(b)) out.push(b);
  }
  return out.length ? out : null;
}

const PATTERN_FIELD: Record<string, Pattern> = { straight: "straight", fan: "fan", zipper: "zipper", v: "v" };

/** A cake's `pattern`. Null when absent or not a known word. */
export function patternFromField(v: unknown): Pattern | null {
  return typeof v === "string" ? (PATTERN_FIELD[v.trim().toLowerCase()] ?? null) : null;
}

/** Pattern from words: zipper, V / W shape, fan / sweep. Null when none. */
export function patternFromText(text: string): Pattern | null {
  if (/\bzipper\b/i.test(text)) return "zipper";
  if (/\b[vw][- ](shape|pattern)\b/i.test(text)) return "v";
  return isFan(text) ? "fan" : null;
}
