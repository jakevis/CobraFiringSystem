/**
 * Is the script on the remote paused? One pure answer for every screen.
 *
 * The real bridge sends no `paused` field (remote firmware 6.1.9, seen
 * 2026-12-18). Two things show a pause instead:
 *
 * 1. The remote's own status frame: `remote.script` reads started true,
 *    running false while paused (started true, running true while it runs).
 *    The `remote` line can be a few seconds old (`status_age_ms`).
 * 2. The `show` line: the 0x46 progress frames keep coming while paused
 *    (`count` rises, `age_ms` stays small), but `elapsed_cs` stops.
 *
 * Rule (trackPause, fed every status read in order):
 * - A bridge that sends `show.paused` (the old mock) is believed as is.
 * - Elapsed moved since the last read: running, at once.
 * - Elapsed has not moved while new frames arrived (count rose, or no count
 *   and the frame is fresh) for PAUSE_FROZEN_MS or more: paused.
 * - The remote's status frame says paused and was taken after elapsed last
 *   moved: paused. Says running and was taken after elapsed stopped: running.
 * - Otherwise (a short stop, or the same frame read twice): the last answer
 *   stands, so a single identical pair never flashes PAUSED.
 *
 * After the app sends Pause or Resume, the expected state is shown until a
 * status read agrees, for at most EXPECT_MS (expectShow / pausedNow).
 */
import type { RemoteMsg, ShowMsg } from "../api/types";

/** Elapsed must stand still this long, with new frames arriving, to count as paused. */
export const PAUSE_FROZEN_MS = 600;
/** A progress frame older than this at the bridge is not evidence of anything. */
export const SHOW_FRESH_MS = 1000;
/** How long the state the app asked for is shown before a status read confirms it. */
export const EXPECT_MS = 3000;

export interface PauseTrack {
  /** The decision. */
  paused: boolean;
  /** Elapsed stood still between the last two reads while frames kept coming: hold the clock. */
  stalled: boolean;
  /** Last elapsed seen (null: none yet). */
  elapsedCs: number | null;
  /** Last frame count seen (null: the bridge sends none). */
  count: number | null;
  /** Local time the current elapsed value was first seen. */
  sameSince: number | null;
  /** Local time elapsed was last seen to move. */
  lastMoveAt: number | null;
}

export const IDLE_PAUSE: PauseTrack = {
  paused: false,
  stalled: false,
  elapsedCs: null,
  count: null,
  sameSince: null,
  lastMoveAt: null,
};

/** One status read: the parts the rule needs. */
export interface PauseRead {
  show: ShowMsg | null;
  remote: RemoteMsg | null;
  /** Local time the read arrived (ms). */
  receivedAt: number;
}

/** The next decision from the previous one and a new status read. */
export function trackPause(prev: PauseTrack, read: PauseRead): PauseTrack {
  const { show, remote, receivedAt } = read;
  if (!show || show.running !== true) return IDLE_PAUSE;

  const e = show.elapsed_cs;
  const count = show.count ?? null;
  const known = prev.elapsedCs !== null && e !== null;
  const moved = known && e !== prev.elapsedCs;
  // A new frame since the last read: the count rose, or (no count) the frame is fresh.
  const newFrame =
    count !== null && prev.count !== null
      ? count !== prev.count
      : show.age_ms !== null && show.age_ms <= SHOW_FRESH_MS;
  const fresh = show.age_ms === null || show.age_ms <= SHOW_FRESH_MS;
  const stalled = known && !moved && newFrame && fresh;
  const sameSince = !known || moved ? receivedAt : (prev.sameSince ?? receivedAt);
  const lastMoveAt = moved ? receivedAt : prev.lastMoveAt;
  const base = { stalled, elapsedCs: e, count, sameSince, lastMoveAt };

  // A bridge that says so itself.
  if (typeof show.paused === "boolean") return { ...base, paused: show.paused };
  if (moved) return { ...base, paused: false };

  // The remote's status frame, when it was taken after the last change seen.
  const rs = remote?.script ?? null;
  const remoteAt = remote ? receivedAt - (remote.status_age_ms ?? 0) : null;
  if (rs && rs.started === true && remoteAt !== null) {
    if (rs.running === false && (lastMoveAt === null || remoteAt > lastMoveAt)) return { ...base, paused: true };
    if (rs.running === true && remoteAt > sameSince && known) return { ...base, paused: false };
  }

  if (stalled && receivedAt - sameSince >= PAUSE_FROZEN_MS) return { ...base, paused: true };
  // Not enough to change the answer.
  return { ...base, paused: known ? prev.paused : false };
}

/** What the app asked for with Pause / Resume, and when. */
export interface ShowExpect {
  paused: boolean;
  at: number;
}

/** The expectation still stands after a read that decided `track` at `now`? (null: drop it). */
export function keepExpect(expect: ShowExpect | null, track: PauseTrack, running: boolean, now: number): ShowExpect | null {
  if (!expect || !running) return null;
  if (now - expect.at >= EXPECT_MS) return null;
  if (track.paused === expect.paused) return null; // confirmed
  return expect;
}

/** Paused as the screens show it: the app's own request for up to 3 s, else the tracked state. */
export function pausedNow(track: PauseTrack, expect: ShowExpect | null, now: number): boolean {
  if (expect && now - expect.at < EXPECT_MS) return expect.paused;
  return track.paused;
}
