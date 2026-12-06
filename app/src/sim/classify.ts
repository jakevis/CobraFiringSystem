/**
 * Reading a firework's description: delivery (how it flies) from the stock
 * category first, then keywords; burst style, colours, calibre, shot count
 * and burn time from the words in its name and notes. Pure, no React.
 * The rules are written up in docs/simulation.md.
 */
import type { Burst, ColourName, Delivery } from "./types";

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
  [/\b(rainbow|multi[- ]?colou?r(ed)?|assorted|mixed colou?rs?|variety|colou?rful|multi)\b/, "multi"],
  [/\bred\b/, "red"],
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
  [/\bcrossettes?\b|\bcross\b/, "crossette"],
  [/\b(willow|horsetail|kamuro|brocade|rain)s?\b/, "willow"],
  [/\bpalms?\b/, "palm"],
  [/\b(chrysanthemum|chrys|mum)s?\b/, "chrysanthemum"],
  [/\b(strobe|strobing|glitter|twinkl\w*|blink\w*|flash)\b/, "strobe"],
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

/** Shot count from "25-shot", "100 Shot", "8 ball"; "single shot" = 1. Null when none. */
export function shotsFromText(text: string): number | null {
  const t = text.toLowerCase();
  if (/\bsingle[- ]shot\b/.test(t)) return 1;
  const m = /\b(\d{1,4})\s*[- ]?\s*(?:shots?|balls?)\b/.exec(t);
  return m ? Number(m[1]) : null;
}

/** Burn time in seconds from "45 sec", "30 seconds", "20s". Null when none. */
export function durationFromText(text: string): number | null {
  const m = /\b(\d+(?:\.\d+)?)\s*(?:s|secs?|seconds?)\b/.exec(text.toLowerCase());
  return m ? Number(m[1]) : null;
}

/** Fan / zipper cakes sweep their shots side to side. */
export function isFan(text: string): boolean {
  return /\b(fan|zipper|sweep|sweeping)\b/i.test(text) || /\b[vwz][- ](shape|pattern|fan)\b/i.test(text);
}

/** Cake shots that rise as comets (no break), e.g. "Gold comet cake". */
export function isCometShots(text: string): boolean {
  return /\b(comet|meteor)s?\b/i.test(text);
}
