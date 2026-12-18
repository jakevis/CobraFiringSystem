/**
 * Control command builders for POST /api/control/send.
 *
 * The bridge's parser (firmware/main/control.c) is strict: unknown keys,
 * wrong types and out-of-range values are refused with 400. These builders
 * check the same ranges first, so a bad value never leaves the phone, and
 * throw CommandError instead.
 *
 * The script commands (play_legacy, play, pause, resume, step) and fired/fired_walk/
 * scripts/reboot_remote are being added to the firmware now; the field names
 * here match the work in progress in firmware/main/control.c (play takes
 * script, row and paused) and may need adjusting once it lands.
 */
import { VOLTS, Volts } from "./status";

export const CHANNEL_MAX = 199;
export const MODULE_MAX = 65533;
export const CUE_MIN = 1;
export const CUE_MAX = 18;

export class CommandError extends Error {}

export type ControlCommand =
  | { cmd: "fire"; channel: number; cues: number[] }
  | { cmd: "stop" }
  | { cmd: "refresh" }
  | { cmd: "remote_channel"; channel: number }
  | { cmd: "module_mode"; module: number; ematch: boolean; volts: Volts }
  | { cmd: "play"; script: number; row: number; paused: boolean }
  | { cmd: "play_legacy"; script: number; paused: boolean }
  | { cmd: "pause" }
  | { cmd: "resume" }
  | { cmd: "step" }
  | { cmd: "fired"; channel: number }
  | { cmd: "fired_walk" }
  | { cmd: "scripts" }
  | { cmd: "reboot_remote" }
  | { cmd: "clear_scripts"; confirm: "erase" };

/** Commands that can make something go bang (or start doing so). */
export const FIRING_COMMANDS: ReadonlySet<ControlCommand["cmd"]> = new Set(["fire", "play", "play_legacy", "resume", "step"]);

function intIn(v: number, lo: number, hi: number, what: string): number {
  if (!Number.isInteger(v) || v < lo || v > hi) throw new CommandError(`${what} must be a whole number ${lo}-${hi}`);
  return v;
}

export function fireCommand(channel: number, cues: number[]): ControlCommand {
  intIn(channel, 0, CHANNEL_MAX, "channel");
  if (cues.length === 0) throw new CommandError("at least one cue");
  for (const c of cues) intIn(c, CUE_MIN, CUE_MAX, "cue");
  const unique = [...new Set(cues)].sort((a, b) => a - b);
  return { cmd: "fire", channel, cues: unique };
}

export function stopCommand(): ControlCommand {
  return { cmd: "stop" };
}

export function refreshCommand(): ControlCommand {
  return { cmd: "refresh" };
}

export function remoteChannelCommand(channel: number): ControlCommand {
  return { cmd: "remote_channel", channel: intIn(channel, 0, CHANNEL_MAX, "channel") };
}

export function moduleModeCommand(module: number, ematch: boolean, volts: string): ControlCommand {
  intIn(module, 0, MODULE_MAX, "module");
  if (!(VOLTS as readonly string[]).includes(volts)) throw new CommandError(`volts must be one of ${VOLTS.join(", ")}`);
  return { cmd: "module_mode", module, ematch, volts: volts as Volts };
}

/**
 * Play a script from the beginning, not paused: opcode 0x68 (the bridge's
 * `play_legacy`), on every remote firmware. This is how the vendor app
 * starts a script too. Do not use `play` (0x78) with row 0 for this: on
 * 6.1.9 that skipped the first event and fired the second at once.
 */
export function playCommand(script: number): ControlCommand {
  return { cmd: "play_legacy", script: intIn(script, 0, 99, "script"), paused: false };
}

/**
 * Play a script from a chosen row (0x78, "play from row"). Only for a start
 * part-way through. On 6.1.9 the remote appears to start at the event after
 * the given row (seen once, with row 0; other rows not yet tried), so check
 * on hardware before relying on it. A start from the beginning is playCommand.
 */
export function playFromRowCommand(script: number, row: number): ControlCommand {
  return { cmd: "play", script: intIn(script, 0, 99, "script"), row: intIn(row, 0, 65535, "row"), paused: false };
}

/** Ask the bridge to read the script list from the remote. */
export function readScriptsCommand(): ControlCommand {
  return { cmd: "scripts" };
}

/** Erase every script stored on the remote. The bridge refuses it without the confirm field. */
export function clearScriptsCommand(): ControlCommand {
  return { cmd: "clear_scripts", confirm: "erase" };
}

export function pauseCommand(): ControlCommand {
  return { cmd: "pause" };
}

export function resumeCommand(): ControlCommand {
  return { cmd: "resume" };
}

/** The exact request body: compact JSON, one flat object. */
export function encodeCommand(c: ControlCommand): string {
  return JSON.stringify(c);
}

/** Short human description, e.g. "fire channel 2 cues 1,18". */
export function describeCommand(c: ControlCommand): string {
  switch (c.cmd) {
    case "fire":
      return `fire channel ${c.channel} cue${c.cues.length > 1 ? "s" : ""} ${c.cues.join(",")}`;
    case "remote_channel":
      return `remote channel ${c.channel}`;
    case "module_mode":
      return `module ${c.module}: ${c.ematch ? "eMatch" : "clip-on"} ${c.volts} V`;
    case "play":
      return `play script ${c.script} from row ${c.row}`;
    case "play_legacy":
      return `play script ${c.script}`;
    case "fired":
      return `read fired cues, channel ${c.channel}`;
    case "clear_scripts":
      return "remove all scripts from the remote";
    default:
      return c.cmd.replace("_", " ");
  }
}
