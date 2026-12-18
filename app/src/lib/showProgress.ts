/**
 * What a running script has just done and what it does next: pure functions
 * of the event list and the remote's progress (elapsed time and next event
 * index from the 0x46 frames, via the bridge's `show` line). No React here,
 * so a later visual can use the same answers.
 *
 * Rules:
 * - Events with the same time (in the same STEP segment) form one group and
 *   fire together.
 * - A STEP event starts a new segment: the script waits there until the
 *   operator presses STEP, and times after it restart from zero
 *   (docs/script-format.md).
 * - Before the first STEP the remote's elapsed time decides (verified on
 *   hardware): an event whose time has been reached is past.
 * - After a STEP it is not known whether the remote's elapsed time restarts,
 *   so the bridge's next-event index decides and no countdown or "ago" time
 *   is given. "Waiting for STEP" is claimed only when that index points at a
 *   STEP event.
 */
import type { EventMsg } from "../api/types";
import type { InventoryItem, Scene } from "../library/model";

export interface CueGroup {
  /** Index of the group's first event (stable key). */
  key: number;
  /** Time in hundredths from the start of its segment; a STEP group is 0. Null when unknown. */
  time: number | null;
  /** Fired by the STEP button. */
  step: boolean;
  /** 0 before the first STEP, then 1, 2, ... */
  segment: number;
  events: EventMsg[];
}

export type GroupPhase = "past" | "next" | "future";

export interface ShowProgress {
  groups: CueGroup[];
  /** One per group. */
  phases: GroupPhase[];
  justFired: CueGroup | null;
  /** How long ago `justFired` fired (hundredths); null when not known. */
  justFiredAgoCs: number | null;
  next: CueGroup | null;
  /** Time until `next` fires (hundredths); null when not known (STEP, or after a STEP). */
  nextInCs: number | null;
  /** The remote is held at a STEP event (from its next-event index). */
  waitingForStep: boolean;
  /** Every event is past. False when there are no events. */
  allDone: boolean;
}

/** Groups events (any order) by index into fire-together groups. */
export function groupEvents(events: readonly EventMsg[]): CueGroup[] {
  const sorted = [...events].sort((a, b) => a.index - b.index);
  const groups: CueGroup[] = [];
  let segment = 0;
  for (const e of sorted) {
    if (e.step) segment++;
    const time = e.step ? 0 : e.time;
    const last = groups[groups.length - 1];
    // A STEP event always starts a group; later events at time 0 of that segment join it.
    if (!e.step && last && last.segment === segment && time !== null && last.time === time) {
      last.events.push(e);
    } else {
      groups.push({ key: e.index, time, step: e.step, segment, events: [e] });
    }
  }
  return groups;
}

/**
 * Progress through `groups` at `elapsedCs` (the remote's elapsed time, or
 * null when not reported) with the bridge's next-event index (null when not
 * reported or past the end).
 */
export function showProgress(groups: readonly CueGroup[], elapsedCs: number | null, nextIndex: number | null): ShowProgress {
  const empty: ShowProgress = {
    groups: [...groups],
    phases: groups.map(() => "future"),
    justFired: null,
    justFiredAgoCs: null,
    next: null,
    nextInCs: null,
    waitingForStep: false,
    allDone: false,
  };
  if (groups.length === 0) return empty;

  // The group holding the bridge's next event, if that index is known and in the list.
  let byIndex = -1;
  if (nextIndex !== null) byIndex = groups.findIndex((g) => g.events.some((e) => e.index >= nextIndex));

  let nextAt: number;
  let timed: boolean;
  if (byIndex >= 0 && groups[byIndex].segment > 0) {
    // After a STEP: the index decides.
    nextAt = byIndex;
    timed = false;
  } else if (elapsedCs !== null) {
    // Before the first STEP: the clock decides. The next group is the first one in segment 0
    // not yet reached; past segment 0, the first STEP group (when the script has one).
    const t = elapsedCs;
    nextAt = groups.findIndex((g) => g.segment > 0 || g.time === null || g.time > t);
    timed = true;
  } else if (byIndex >= 0) {
    nextAt = byIndex;
    timed = false;
  } else {
    return empty; // neither clock nor index: say nothing
  }

  const phases: GroupPhase[] = groups.map((_, i) =>
    nextAt < 0 || i < nextAt ? "past" : i === nextAt ? "next" : "future",
  );
  const next = nextAt >= 0 ? groups[nextAt] : null;
  const prevAt = nextAt < 0 ? groups.length - 1 : nextAt - 1;
  const justFired = prevAt >= 0 ? groups[prevAt] : null;

  const clockOk = timed && elapsedCs !== null;
  const justFiredAgoCs =
    clockOk && justFired && justFired.segment === 0 && justFired.time !== null
      ? Math.max(0, elapsedCs - justFired.time)
      : null;
  const nextInCs =
    clockOk && next && next.segment === 0 && next.time !== null ? Math.max(0, next.time - elapsedCs) : null;
  const waitingForStep = !timed && next !== null && next.step && byIndex === nextAt;

  return {
    groups: [...groups],
    phases,
    justFired,
    justFiredAgoCs,
    next,
    nextInCs,
    waitingForStep,
    allDone: next === null,
  };
}

// ---------------------------------------------------------------- names

/** "CH 0 · cue 1, 2" for one event. */
export function eventWhere(e: EventMsg): string {
  return `CH ${e.channel ?? "?"} · cue ${e.cues.length ? e.cues.join(", ") : "?"}`;
}

/**
 * The event's name: its own description from the bridge, else the cue
 * names from the library inventory for its channel and cues, else null.
 */
export function eventName(e: EventMsg, inventory: readonly InventoryItem[]): string | null {
  const own = e.description?.trim();
  if (own) return own;
  if (e.channel === null) return null;
  const names = e.cues
    .map((c) => inventory.find((it) => it.channel === e.channel && it.cue === c)?.name?.trim())
    .filter((n): n is string => !!n);
  return names.length ? [...new Set(names)].join(" + ") : null;
}

/** Names of a group's events ("Blue comet + strobe"), or its channels and cues when none have names. */
export function groupTitle(g: CueGroup, inventory: readonly InventoryItem[]): string {
  const names = g.events.map((e) => eventName(e, inventory) ?? eventWhere(e));
  return names.join(" + ");
}

/** "CH 0 · cue 4 / CH 0 · cue 5" for a group (only the events that have a name shown in the title). */
export function groupWhere(g: CueGroup, inventory: readonly InventoryItem[]): string | null {
  const named = g.events.filter((e) => eventName(e, inventory) !== null);
  return named.length ? named.map(eventWhere).join(" / ") : null;
}

// ---------------------------------------------------------------- library fallback

const norm = (s: string) => s.trim().toLowerCase();

/** The library scene named like the script (trimmed, any case), or null. */
export function sceneForScript(scenes: readonly Scene[], name: string | null): Scene | null {
  if (!name || !name.trim()) return null;
  return scenes.find((s) => typeof s.name === "string" && norm(s.name) === norm(name)) ?? null;
}

/** A scene's events as a script timeline (index = order by time). */
export function timelineFromScene(scene: Scene, scriptId: number): EventMsg[] {
  return [...scene.events]
    .filter((e) => typeof e.t === "number" && typeof e.channel === "number" && typeof e.cue === "number")
    .sort((a, b) => a.t - b.t)
    .map((e, index) => ({
      t: "event" as const,
      script: scriptId,
      index,
      time: e.t,
      step: false,
      channel: e.channel,
      cues: [e.cue],
      row: null,
      description: typeof e.note === "string" && e.note.trim() ? e.note.trim() : null,
    }));
}

/** "4.7 s" under a minute, else "1:05". */
export function formatSpan(cs: number): string {
  const s = Math.round(Math.max(0, cs) / 10) / 10;
  if (s < 60) return `${s.toFixed(1)} s`;
  const whole = Math.round(s);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

// ---------------------------------------------------------------- just fired

/** How long the just-fired group flashes (ms), unless the next one fires first. */
export const JUST_FIRED_FLASH_MS = 5000;

/**
 * Whether the just-fired group still flashes, like the remote's own light for
 * the cue that has just fired. `agoCs`: how long ago it fired on the remote's
 * clock (null when not known, e.g. after a STEP); `seenMs`: how long the app
 * has shown it as just fired. Flashes for 5 s, by the remote's clock when
 * known (so opening the screen mid-show does not flash an old event) and by
 * the app's clock too (so a pause does not flash forever). The next event
 * firing ends it, as it becomes the just-fired one.
 */
export function justFiredFlashing(agoCs: number | null, seenMs: number): boolean {
  if (agoCs !== null && agoCs * 10 >= JUST_FIRED_FLASH_MS) return false;
  return seenMs >= 0 && seenMs < JUST_FIRED_FLASH_MS;
}
