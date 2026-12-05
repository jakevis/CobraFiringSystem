/**
 * The "can fire" rule. What the app offers depends on the remote's mode:
 *
 * - TEST: the remote accepts a fire command or a script play, marks the cues
 *   on its own display and runs the script timeline, but no module fires.
 *   The app offers TEST FIRE and Rehearse (mode "test").
 * - ARMED: the commands fire for real (mode "live"). For a cue, at least one
 *   module on that channel, heard recently, must also have its key in ARM.
 *
 * Locked in either mode when:
 * - the latest status from the bridge is not fresh (stale);
 * - the remote is not open over USB on the bridge;
 * - the bridge firmware lacks the firing control class (when it says);
 * - the bridge reports no remote, or the remote's mode is unknown.
 *
 * This only decides what the app offers. Arming itself is physical, at the
 * remote (ARM button) and the module key; the app cannot arm anything.
 */
import type { BridgeStatus } from "../api/status";
import { modulesOnChannel } from "../api/status";

/** Status older than this is shown as stale and locks firing. */
export const STALE_MS = 3000;

/** "test": the remote is in TEST, nothing fires. "live": the remote is ARMED. */
export type FireMode = "test" | "live";

export interface FireGate {
  ok: boolean;
  /** One line, shown when locked. Empty when ok. */
  reason: string;
  /** Set when ok: whether a command sent now is a test or live. */
  mode: FireMode | null;
}

const locked = (reason: string): FireGate => ({ ok: false, reason, mode: null });
const open = (mode: FireMode): FireGate => ({ ok: true, reason: "", mode });

/** Gate that does not depend on a channel (scripts, and the first half of fire). */
export function remoteGate(status: BridgeStatus | null, now: number): FireGate {
  if (!status) return locked("Not connected to the bridge.");
  const age = now - status.receivedAt;
  if (age > STALE_MS) return locked(`Status is ${Math.round(age / 1000)} s old. Waiting for the bridge.`);
  if (status.bridge && status.bridge.usb !== "open") {
    return locked(`The remote is not connected to the bridge (USB ${status.bridge.usb ?? "unknown"}).`);
  }
  if (status.control && (status.control.enabled === false || status.control.firing === false)) {
    return locked("This bridge firmware cannot send firing commands.");
  }
  if (!status.remote) return locked("The bridge reports no remote.");
  const mode = status.remote.mode ?? null;
  if (mode === "TEST") return open("test");
  if (mode === "ARMED") return open("live");
  return locked("Remote mode is unknown. Check the remote.");
}

export function canFire(status: BridgeStatus | null, channel: number | null, now: number): FireGate {
  const g = remoteGate(status, now);
  if (!g.ok) return g;
  if (channel === null) return locked("Pick a channel.");
  // In TEST nothing fires, so the module keys do not matter.
  if (g.mode === "test") return g;
  const mods = modulesOnChannel(status, channel);
  if (mods.length === 0) return locked(`No module on channel ${channel}.`);
  const live = mods.filter((m) => !m.stale);
  if (live.length === 0) return locked(`No module on channel ${channel} heard in the last 30 s.`);
  if (!live.some((m) => m.key === "ARM")) {
    return locked(`No module on channel ${channel} has its key in ARM. Turn a module key to ARM.`);
  }
  return g;
}

/**
 * Pause and Resume: offered whenever the latest fresh status says a script is
 * running (in TEST or ARMED). STOP is never gated.
 */
export function showControlsGate(status: BridgeStatus | null, now: number): FireGate {
  const g = remoteGate(status, now);
  if (!g.ok) return g;
  if (status?.show?.running !== true) return locked("No script is running.");
  return g;
}
