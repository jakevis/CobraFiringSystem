/**
 * The status model: one GET /api/status reply turned into what the screens
 * show. Pure functions, unit-tested in scripts/verify-model.ts.
 */
import { parseNdjson } from "./ndjson";
import type {
  BridgeMessage,
  BridgeMsg,
  ControlMsg,
  FiredCuesMsg,
  FiredMsg,
  FiredSessionMsg,
  HelloMsg,
  ModuleMsg,
  NetMsg,
  RemoteMsg,
  ShowMsg,
  UsbDevMsg,
} from "./types";

export interface BridgeStatus {
  /** Local clock (ms) when this reply was received. */
  receivedAt: number;
  hello: HelloMsg | null;
  net: NetMsg | null;
  bridge: BridgeMsg | null;
  remote: RemoteMsg | null;
  control: ControlMsg | null;
  /** Script playback (null when the firmware sends no `show` line). */
  show: ShowMsg | null;
  /** Modules sorted by channel, then id; filtered to modules_end.ids when present. */
  modules: ModuleMsg[];
  /** Fired cues by channel (empty when the firmware sends no `fired` lines). */
  fired: Record<number, FiredMsg>;
  /** The bridge's "fired this session" record by channel (newer firmware; empty otherwise). */
  firedCues: Record<number, FiredCuesMsg>;
  /** Its header (null on firmware without it). */
  firedSession: FiredSessionMsg | null;
  usbDevices: UsbDevMsg[];
  /** True when a `fired` or `fired_session` line was present (the firmware reports fired cues). */
  reportsFired: boolean;
  badLines: number;
}

export function statusFromMessages(messages: BridgeMessage[], receivedAt: number, badLines = 0): BridgeStatus {
  const status: BridgeStatus = {
    receivedAt,
    hello: null,
    net: null,
    bridge: null,
    remote: null,
    control: null,
    show: null,
    modules: [],
    fired: {},
    firedCues: {},
    firedSession: null,
    usbDevices: [],
    reportsFired: false,
    badLines,
  };
  const modules = new Map<number, ModuleMsg>();
  let ids: number[] | null = null;
  for (const m of messages) {
    switch (m.t) {
      case "hello":
        status.hello = m;
        break;
      case "net":
        status.net = m;
        break;
      case "bridge":
        status.bridge = m;
        break;
      case "remote":
        status.remote = m;
        break;
      case "control":
        status.control = m;
        break;
      case "show":
        status.show = m;
        break;
      case "module":
        modules.set(m.id, m);
        break;
      case "modules_end":
        ids = m.ids;
        break;
      case "usbdev":
        status.usbDevices.push(m);
        break;
      case "fired":
        status.fired[m.channel] = m;
        status.reportsFired = true;
        break;
      case "fired_cues":
        status.firedCues[m.channel] = m;
        break;
      case "fired_session":
        status.firedSession = m;
        status.reportsFired = true;
        break;
      default:
        break;
    }
  }
  // "A client should drop any module whose id is not listed" in modules_end.
  let list = [...modules.values()];
  if (ids) {
    const keep = new Set(ids);
    list = list.filter((m) => keep.has(m.id));
  }
  list.sort((a, b) => (a.channel ?? 999) - (b.channel ?? 999) || a.id - b.id);
  status.modules = list;
  return status;
}

export function parseStatus(text: string, receivedAt: number): BridgeStatus {
  const { messages, badLines } = parseNdjson(text);
  return statusFromMessages(messages, receivedAt, badLines);
}

/** Channels that have at least one module, ascending. */
export function moduleChannels(status: BridgeStatus | null): number[] {
  if (!status) return [];
  const set = new Set<number>();
  for (const m of status.modules) if (m.channel !== null) set.add(m.channel);
  return [...set].sort((a, b) => a - b);
}

export function modulesOnChannel(status: BridgeStatus | null, channel: number): ModuleMsg[] {
  return status ? status.modules.filter((m) => m.channel === channel) : [];
}

/** Union of continuity over the non-stale modules on a channel (cue numbers 1-18). */
export function channelContinuity(status: BridgeStatus | null, channel: number): Set<number> {
  const out = new Set<number>();
  for (const m of modulesOnChannel(status, channel)) {
    if (m.stale) continue;
    for (const c of m.cont) out.add(c);
  }
  return out;
}

/**
 * Fired cues on a channel: the bridge's session record when the firmware sends one (the remote's own record
 * read back, plus fires the bridge just sent that the next read will confirm), else the remote's record.
 */
export function firedOnChannel(status: BridgeStatus | null, channel: number): Set<number> {
  if (!status) return new Set();
  if (status.firedSession) return new Set(status.firedCues[channel]?.cues ?? []);
  const f = status.fired[channel];
  return new Set(f ? f.fired : []);
}

/** The remote's "last fired" cue(s) on a channel (the one its own cue lights flash), still fired. */
export function lastFiredOnChannel(status: BridgeStatus | null, channel: number): Set<number> {
  const f = status?.fired[channel];
  if (!f) return new Set();
  const fired = firedOnChannel(status, channel);
  return new Set(f.last.filter((c) => fired.has(c)));
}

export type FiredSource = "app" | "remote" | "script" | null;

export interface FiredCueInfo {
  cue: number;
  source: FiredSource;
  /** How long ago it was first recorded, at the time of the reply (ms); null if not known. */
  agoMs: number | null;
  /** Sent by the bridge, not yet in the remote's own record. */
  pending: boolean;
}

/** Fired cues on a channel with where they came from and when, in cue order. */
export function firedDetails(status: BridgeStatus | null, channel: number): FiredCueInfo[] {
  const f = status?.firedCues[channel];
  if (!f) return [...firedOnChannel(status, channel)].sort((a, b) => a - b).map((cue) => ({ cue, source: null, agoMs: null, pending: false }));
  return f.cues.map((cue, i) => ({
    cue,
    source: f.app.includes(cue) ? "app" : f.remote.includes(cue) ? "remote" : f.script.includes(cue) ? "script" : null,
    agoMs: f.agoMs[i] ?? null,
    pending: f.pending.includes(cue),
  }));
}

/** Module label: "36M bank A" / "18M", plus id. */
export function moduleTitle(m: ModuleMsg): string {
  const type = m.type ?? "Module";
  return m.bank ? `${type} bank ${m.bank}` : type;
}

export type CueState = "none" | "continuity" | "firing" | "last" | "fired" | "needed";

/**
 * Display state of one cue.
 * `flashingUntil` is the local time until which a newly fired cue flashes
 * (the app's job: the bridge only reports fired / last fired).
 */
export function cueState(
  cue: number,
  continuity: Set<number>,
  fired: Set<number>,
  flashing: Set<number>,
  last: Set<number> = new Set(),
  needed: Set<number> = new Set(),
): CueState {
  if (flashing.has(cue)) return "firing";
  if (last.has(cue) && fired.has(cue)) return "last";
  if (fired.has(cue)) return "fired";
  if (continuity.has(cue)) return "continuity";
  if (needed.has(cue)) return "needed";
  return "none";
}

export const VOLTS = ["9", "12", "14.8", "18", "24"] as const;
export type Volts = (typeof VOLTS)[number];

/** A module's reported volts (e.g. 14.8, 9.0) as one of the settable values, or null. */
export function voltsOption(v: number | null): Volts | null {
  if (v === null) return null;
  const hit = VOLTS.find((o) => Math.abs(Number(o) - v) < 0.05);
  return hit ?? null;
}
