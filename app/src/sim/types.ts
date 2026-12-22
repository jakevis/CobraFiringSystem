/**
 * Show simulation: the data the renderer draws. Built from a scene, a show
 * or a remote script by src/sim/effects.ts (pure), drawn by src/sim/render.ts
 * (Canvas 2D, a pure function of the show time). See docs/simulation.md.
 *
 * Times are hundredths of a second (cs), like everywhere else in the app.
 * Positions are fractions: x 0 (left) to 1 (right) across the field, height
 * 0 (ground) to 1 (top of the sky), size = burst radius as a fraction of the
 * sky height.
 */

/** How the effect gets into the sky (or stays on the ground). */
export type Delivery = "shell" | "cake" | "candle" | "comet" | "rocket" | "mine" | "fountain" | "wheel";

/** What a shot looks like when it breaks. "none": no break (comets, candle stars, ground effects). */
export type Burst = "peony" | "chrysanthemum" | "willow" | "palm" | "crossette" | "strobe" | "crackle" | "ring" | "report" | "timerain" | "none";

/** What a shell or cake star shows on its way up. "none" (or absent): a dim spark. */
export type Rising = "none" | "tail" | "crackle" | "whistle" | "coconut";

/** How a cake's shots are spread: straight up, sweeping back and forth, left to right, or alternating left and right. */
export type Pattern = "straight" | "fan" | "zipper" | "v";

export type ColourName = "red" | "green" | "blue" | "gold" | "silver" | "white" | "purple" | "orange" | "pink" | "yellow" | "aqua";

/** One projectile: a shell, one shot of a cake, one star of a candle, a comet, a rocket, a mine's spray. */
export interface Shot {
  /** Leaves the ground (cs, show time). */
  launchCs: number;
  /** Breaks (shells), reaches the top (comets, candle stars), or = launchCs (mine). */
  burstCs: number;
  /** Nothing of it is visible after this. */
  endCs: number;
  /** Launch point and break point, 0-1 across. */
  x: number;
  bx: number;
  /** Break height (shells) or top of the spray (mine), 0-1. */
  height: number;
  /** Burst radius, fraction of sky height. */
  size: number;
  /** Colours of this shot's stars (one or several). */
  colours: string[];
  burst: Burst;
  /** Seconds the stars live after the break. */
  lifeS: number;
  seed: number;
  /** Rises as a bright star with a tail (comets, candle stars, comet cakes) rather than a dim shell. */
  star?: boolean;
  /** The climb: a dim spark (absent / "none"), a bright tail, a crackling tail or a whistle. */
  rising?: Rising;
  /** Colour of a tail / crackling tail / coconut tail (hex); absent: the plain gold tail. */
  tail?: string;
  /**
   * A later break of a multi-break shell: it climbs from the previous
   * break's point (this height, 0-1) rather than from the ground, starting
   * at launchCs (the previous break's moment).
   */
  fromHeight?: number;
  /** From a leaning tube: the break is this far to the side of `bx` (share of the sky height; plus is right). */
  drift?: number;
}

/** What was guessed rather than read from the library (shown in the doc; may be shown in the UI). */
export type Assumed = "type" | "colour" | "size" | "duration" | "shots" | "variant";

export interface EffectSpec {
  /** Stable within one build: "<event index>". */
  id: string;
  eventIndex: number;
  channel: number;
  cue: number;
  /** The firework's name (inventory, else event note / remote description, else "Ch N cue M"). */
  label: string;
  /** The event time: when the remote fires the igniter (cs). */
  tCs: number;
  delivery: Delivery;
  burst: Burst;
  colourNames: ColourName[];
  colours: string[];
  /** Ground position, 0-1 across (stable per channel/cue within one build; from the firing position when the library has them). */
  x: number;
  /** Break height (aerials) or effect height (ground effects), 0-1. */
  height: number;
  size: number;
  calibreMm: number | null;
  /** How long the remote's cue runs (cakes: first to last shot; fountains: burn time), cs. */
  durationCs: number;
  /** First and last moment anything of it is visible (cs). */
  startCs: number;
  endCs: number;
  /** Projectiles. Fountains and wheels have none: they emit continuously from startCs to tCs + durationCs. */
  shots: Shot[];
  seed: number;
  /** Breaks per shell or cake shot (the most of any segment; 1 for a plain one). */
  breaks: number;
  rising: Rising;
  /** Sections of a cake (effect sections or a compound's cakes; 1 for anything else). */
  segments: number;
  assumed: Assumed[];
}

/** One firing: time (cs), channel, cue, and an optional name hint (a scene event's note, a remote event's description). */
export interface SimEvent {
  t: number;
  channel: number;
  cue: number;
  note?: string;
}

/** A scene's span inside a show preview. */
export interface SimSceneMark {
  name: string;
  startCs: number;
  endCs: number;
}

export interface SimTimeline {
  effects: EffectSpec[];
  scenes: SimSceneMark[];
  /** From 0 to the last visible moment, plus a little. */
  lengthCs: number;
}
