/**
 * Connection + status state, as a plain reducer (unit-tested).
 *
 * The last good status is kept after an error so the screens can still show
 * it, dimmed and marked stale; anything that fires checks freshness itself
 * (lib/safety.ts).
 */
import type { BridgeStatus } from "../api/status";
import { firedOnChannel } from "../api/status";

/** How long a newly reported fired cue flashes before it shows solid. */
export const FLASH_MS = 3000;

export type Connection = "searching" | "connected" | "error";

export interface BridgeState {
  connection: Connection;
  /** Why the last poll failed (connection === "error"). */
  error: string | null;
  status: BridgeStatus | null;
  /** Local time of the last poll attempt that finished. */
  lastAttemptAt: number | null;
  /** Consecutive failed polls. */
  failures: number;
  /** "channel:cue" -> local time until which the cue flashes as firing. */
  flashUntil: Record<string, number>;
}

export type BridgeAction =
  | { type: "reset" }
  | { type: "poll_ok"; status: BridgeStatus }
  | { type: "poll_error"; reason: string; at: number };

export const initialBridgeState: BridgeState = {
  connection: "searching",
  error: null,
  status: null,
  lastAttemptAt: null,
  failures: 0,
  flashUntil: {},
};

export const cueKey = (channel: number, cue: number) => `${channel}:${cue}`;

export function bridgeReducer(state: BridgeState, action: BridgeAction): BridgeState {
  switch (action.type) {
    case "reset":
      return initialBridgeState;
    case "poll_ok": {
      const now = action.status.receivedAt;
      const flashUntil: Record<string, number> = {};
      // keep running flashes
      for (const [k, until] of Object.entries(state.flashUntil)) if (until > now) flashUntil[k] = until;
      // cues that are fired now and were not before start flashing (skip the very first status)
      if (state.status) {
        const channels = new Set([
          ...Object.keys(action.status.fired),
          ...Object.keys(action.status.firedCues),
        ].map(Number));
        for (const ch of channels) {
          const before = firedOnChannel(state.status, ch);
          for (const cue of firedOnChannel(action.status, ch)) if (!before.has(cue)) flashUntil[cueKey(ch, cue)] = now + FLASH_MS;
        }
      }
      return {
        connection: "connected",
        error: null,
        status: action.status,
        lastAttemptAt: now,
        failures: 0,
        flashUntil,
      };
    }
    case "poll_error":
      return {
        ...state,
        connection: "error",
        error: action.reason,
        lastAttemptAt: action.at,
        failures: state.failures + 1,
      };
    default:
      return state;
  }
}

/** Cues on a channel that are flashing at `now`. */
export function flashingCues(state: BridgeState, channel: number, now: number): Set<number> {
  const out = new Set<number>();
  for (const [k, until] of Object.entries(state.flashUntil)) {
    if (until <= now) continue;
    const [ch, cue] = k.split(":").map(Number);
    if (ch === channel) out.add(cue);
  }
  return out;
}
