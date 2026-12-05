/** Scripts stored on the remote, from GET /api/scripts (`script` and `event` lines). */
import { parseNdjson } from "./ndjson";
import type { EventMsg, ScriptMsg, ShowMsg } from "./types";

export interface Script extends ScriptMsg {
  /** Events in index order (may be fewer than `events` if the bridge sent only some). */
  timeline: EventMsg[];
}

export function scriptsFromText(text: string): Script[] {
  const { messages } = parseNdjson(text);
  const scripts = new Map<number, Script>();
  const events: EventMsg[] = [];
  for (const m of messages) {
    if (m.t === "script") scripts.set(m.id, { ...m, timeline: [] });
    else if (m.t === "event") events.push(m);
  }
  for (const e of events) scripts.get(e.script)?.timeline.push(e);
  for (const s of scripts.values()) s.timeline.sort((a, b) => a.index - b.index);
  return [...scripts.values()].sort((a, b) => a.id - b.id);
}

/** Hundredths of a second as mm:ss.cc ("--:--.--" when unknown). */
export function formatScriptTime(hundredths: number | null): string {
  if (hundredths === null || !Number.isFinite(hundredths) || hundredths < 0) return "--:--.--";
  const h = Math.round(hundredths);
  const cc = h % 100;
  const totalS = Math.floor(h / 100);
  const ss = totalS % 60;
  const mm = Math.floor(totalS / 60);
  const p2 = (n: number) => String(n).padStart(2, "0");
  return `${p2(mm)}:${p2(ss)}.${p2(cc)}`;
}

/** Script length in hundredths: the reported length, else the last event's time, else 0. */
export function scriptLengthCs(s: Script): number {
  if (s.length !== null && s.length > 0) return s.length;
  let max = 0;
  for (const e of s.timeline) if (e.time !== null && e.time > max) max = e.time;
  return max;
}

/** How far a running script has got, for the live view. */
export interface ShowView {
  /** This script is the one running on the remote. */
  live: boolean;
  paused: boolean;
  /** Elapsed time (hundredths), advanced locally between polls while running. */
  elapsedCs: number;
  lengthCs: number;
  /** 0..1 across the script length. */
  progress: number;
  /** Index of the next event (from the bridge), null when all have fired. */
  nextIndex: number | null;
}

/** Longest the clock is advanced past the bridge's last report (ms), so a lost link does not run on. */
export const SHOW_EXTRAPOLATE_MAX_MS = 1000;

/**
 * The live view of `script`, from the bridge's `show` line received at local
 * time `receivedAt`. Null when the script is not the one running.
 */
export function showView(
  script: Script,
  show: ShowMsg | null,
  receivedAt: number,
  now: number,
): ShowView | null {
  if (!show || show.running !== true || show.script !== script.id) return null;
  const paused = show.paused === true;
  let elapsedCs = show.elapsed_cs ?? 0;
  if (!paused) {
    const ms = Math.max(0, (show.age_ms ?? 0) + (now - receivedAt));
    elapsedCs += Math.min(ms, SHOW_EXTRAPOLATE_MAX_MS) / 10;
  }
  const lengthCs = scriptLengthCs(script);
  const progress = lengthCs > 0 ? Math.min(1, Math.max(0, elapsedCs / lengthCs)) : 0;
  return { live: true, paused, elapsedCs, lengthCs, progress, nextIndex: show.next_event };
}

export type EventPhase = "past" | "next" | "future";

/** Past / next / future for one event, from the bridge's next_event (never from the local clock). */
export function eventPhase(index: number, view: ShowView | null): EventPhase {
  if (!view) return "future";
  if (view.nextIndex === null) return "past";
  if (index < view.nextIndex) return "past";
  return index === view.nextIndex ? "next" : "future";
}
