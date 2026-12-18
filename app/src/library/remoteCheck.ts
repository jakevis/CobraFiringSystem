/**
 * After "Send to remote": does what the remote now holds match the show?
 * Compares, in order, each script the remote reports with each scene:
 * name, event count, length, trigger (when the bridge reports it) and, when
 * the bridge sent the events too, each event's time, channel and cue. So an
 * older script with the same names is not taken for a match.
 */
import { formatScriptTime, Script, scriptLengthCs } from "../api/scripts";
import { sceneLengthCs, Scene, sortedEvents, triggerLabel } from "./model";

export interface RemoteCheck {
  match: boolean;
  /** Plain lines saying what differs (empty on a match). */
  diffs: string[];
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const MAX_DIFFS = 8;

/** What differs between one script on the remote and the scene at the same place in the show. */
function pairDiffs(i: number, r: Script, s: Scene): string[] {
  const diffs: string[] = [];
  const label = `Scene ${i + 1} "${s.name}"`;
  if ((r.name ?? "") !== s.name) {
    diffs.push(`Scene ${i + 1}: the remote has "${r.name ?? ""}", the show has "${s.name}".`);
  }
  if (r.events !== null && r.events !== s.events.length) {
    diffs.push(`${label}: ${r.events} event${r.events === 1 ? "" : "s"} on the remote, ${s.events.length} in the show.`);
  }
  const rLen = scriptLengthCs(r);
  const sLen = sceneLengthCs(s);
  if ((r.length !== null || r.timeline.length) && rLen !== sLen) {
    diffs.push(`${label}: ${formatScriptTime(rLen)} long on the remote, ${formatScriptTime(sLen)} in the show.`);
  }
  const rCh = num(r.extra.trigger_channel);
  if (rCh !== null && s.trigger_channel !== undefined && rCh !== s.trigger_channel) {
    diffs.push(`${label}: trigger channel ${rCh} on the remote, ${s.trigger_channel} in the show.`);
  }
  const rBtn = num(r.extra.button);
  if (rBtn !== null && typeof s.trigger_button === "number" && rBtn !== s.trigger_button) {
    diffs.push(`${label}: ${triggerLabel(rBtn)} on the remote, ${triggerLabel(s.trigger_button)} in the show.`);
  }
  // Event by event, when the bridge sent them all.
  if (r.timeline.length && r.timeline.length === s.events.length) {
    const want = sortedEvents(s.events);
    const k = r.timeline.findIndex((e, j) => {
      const w = want[j];
      return e.time !== w.t || e.channel !== w.channel || e.cues.length !== 1 || e.cues[0] !== w.cue;
    });
    if (k >= 0) {
      const e = r.timeline[k];
      const w = want[k];
      diffs.push(
        `${label}, event ${k + 1}: ${formatScriptTime(e.time)} ch ${e.channel ?? "?"} cue ${e.cues.join("+") || "?"} on the remote, ` +
          `${formatScriptTime(w.t)} ch ${w.channel} cue ${w.cue} in the show.`,
      );
    }
  }
  return diffs;
}

/** One script on the remote matches one scene: name, events, length, trigger (and each event when sent). */
export function scriptMatchesScene(r: Script, s: Scene): boolean {
  return pairDiffs(0, r, s).length === 0;
}

export function compareWithRemote(scenes: Scene[], scripts: Script[]): RemoteCheck {
  const diffs: string[] = [];
  if (scripts.length !== scenes.length) {
    diffs.push(`The remote has ${scripts.length} script${scripts.length === 1 ? "" : "s"}; this show has ${scenes.length} scene${scenes.length === 1 ? "" : "s"}.`);
  }
  const n = Math.min(scripts.length, scenes.length);
  for (let i = 0; i < n; i++) diffs.push(...pairDiffs(i, scripts[i], scenes[i]));
  if (diffs.length > MAX_DIFFS) {
    const more = diffs.length - MAX_DIFFS;
    diffs.splice(MAX_DIFFS, diffs.length, `And ${more} more difference${more === 1 ? "" : "s"}.`);
  }
  return { match: diffs.length === 0, diffs };
}

/**
 * Does the remote hold this show, at a glance (the show page, without a
 * send): "match" when the check above finds nothing; "absent" when none of
 * the show's scene names is among the remote's scripts; otherwise "differs",
 * with how many of the show's scenes differ (a scene with no script at its
 * place counts) and how many scripts the remote has beyond the show's.
 */
export type RemoteHolds = { kind: "match" } | { kind: "differs"; scenes: number; extra: number } | { kind: "absent" };

export function remoteHolds(scenes: Scene[], scripts: Script[]): RemoteHolds {
  if (compareWithRemote(scenes, scripts).match) return { kind: "match" };
  const names = new Set(scripts.map((r) => r.name ?? ""));
  if (!scenes.some((s) => names.has(s.name))) return { kind: "absent" };
  let differ = 0;
  scenes.forEach((s, i) => {
    if (!scripts[i] || pairDiffs(i, scripts[i], s).length) differ++;
  });
  return { kind: "differs", scenes: differ, extra: Math.max(0, scripts.length - scenes.length) };
}

/** One plain line for `remoteHolds`. */
export function remoteHoldsText(h: RemoteHolds): string {
  if (h.kind === "match") return "On the remote";
  if (h.kind === "absent") return "Not on the remote";
  const parts: string[] = [];
  if (h.scenes) parts.push(`${h.scenes} scene${h.scenes === 1 ? "" : "s"} differ${h.scenes === 1 ? "s" : ""}`);
  if (h.extra) parts.push(`${h.extra} more script${h.extra === 1 ? "" : "s"} on the remote`);
  return `Remote has a different version${parts.length ? ` (${parts.join(", ")})` : ""}`;
}

/**
 * The Scripts list's header: the first show in the library whose scenes the
 * remote holds exactly, or null when it matches none. Shows with no scenes
 * are skipped.
 */
export function matchingShow<T extends { scenes: Scene[] }>(shows: T[], scripts: Script[]): T | null {
  return shows.find((s) => s.scenes.length > 0 && compareWithRemote(s.scenes, scripts).match) ?? null;
}
