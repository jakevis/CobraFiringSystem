/**
 * Restart remote, the safe way: POST /api/drive/start?reboot_remote=1 sends
 * the remote reboot (0x24) and restarts the bridge into drive mode at once, so
 * the rebooting remote finds the bridge as a USB drive, reloads the stored
 * cobra.csv and comes back by itself (about 30 s, verified on 6.1.9). A plain
 * 0x24 with no drive there can leave the remote off USB until its power
 * button is pressed, so the app never sends one.
 *
 * Loading a file replaces every script on the remote, so the restart is only
 * offered when the bridge's stored CSV holds the scripts the remote has now:
 * same number of scripts, and for each (in order) the same name and event
 * count. Anything else, or no CSV, and the restart is not sent.
 *
 * The same route loads a new show: "Send to remote" uploads the file, then
 * restarts the remote this way when `sendRoute` allows it (remote answering,
 * cabled straight to the bridge, not ARMED, no script running). There the
 * point is to replace the scripts, so `checkRestart` does not apply.
 * `advanceRestart` follows either from the status the app polls.
 */
import type { Script } from "../api/scripts";

export interface CsvScript {
  name: string;
  events: number;
}

/**
 * The scripts in a COBRA CSV (docs/script-format.md): a header row starts a
 * script, its event rows follow, `end` stops. An event row's first column is a
 * time (has ":" or ".") or STEP; a header row's is the trigger channel.
 */
export function csvScripts(csv: string): CsvScript[] {
  const out: CsvScript[] = [];
  for (const raw of csv.split(/\r?\n/)) {
    const l = raw.trim();
    if (!l) continue;
    if (l.toLowerCase() === "end") break;
    const f = l.split(",");
    const a = (f[0] ?? "").trim();
    const isEvent = /[:.]/.test(a) || a.toUpperCase() === "STEP";
    if (!isEvent) out.push({ name: (f[5] ?? "").trim(), events: 0 });
    else if (out.length) out[out.length - 1].events++;
  }
  return out;
}

export type RestartCheck = { ok: true; scripts: number } | { ok: false; why: string };

const REPLACES = "Restarting would reload the bridge's copy and replace the remote's scripts.";

/** Whether the stored CSV (null = none) holds the remote's current scripts (null = not read). */
export function checkRestart(remote: Pick<Script, "name" | "events">[] | null, csv: string | null): RestartCheck {
  if (csv === null || !csv.trim())
    return { ok: false, why: "The bridge holds no copy of the remote's show to reload. Send the show from the Library first." };
  if (remote === null) return { ok: false, why: "The remote's scripts have not been read yet." };
  const stored = csvScripts(csv);
  if (stored.length === 0) return { ok: false, why: "The bridge's copy of the show holds no scripts." };
  if (stored.length !== remote.length) {
    const n = (k: number) => `${k} script${k === 1 ? "" : "s"}`;
    return { ok: false, why: `The bridge's copy has ${n(stored.length)}; the remote holds ${n(remote.length)}. ${REPLACES}` };
  }
  for (let i = 0; i < remote.length; i++) {
    const r = remote[i];
    const c = stored[i];
    const name = (r.name ?? "").trim();
    if (name !== c.name || r.events !== c.events) {
      const ev = (k: number | null) => (k === null ? "unknown events" : `${k} event${k === 1 ? "" : "s"}`);
      return {
        ok: false,
        why: `Script ${i + 1} differs: the remote holds "${name}" (${ev(r.events)}), the bridge's copy "${c.name}" (${ev(c.events)}). ${REPLACES}`,
      };
    }
  }
  return { ok: true, scripts: remote.length };
}

// ---------------------------------------------------------------- following a restart

/** A restart through drive mode, from the request to the remote being back. */
export type RemoteRestart =
  | { phase: "sending" }
  | { phase: "waiting"; at: number }
  | { phase: "offline"; at: number }
  | { phase: "back"; at: number; backAt: number }
  | { phase: "late"; at: number }
  | { phase: "failed"; why: string };

/** Verified at about 26-30 s; the drive gives up after 180 s. */
export const RESTART_LATE_MS = 90000;

export interface RestartSeen {
  /** A status received recently. */
  fresh: boolean;
  usb: string | null;
  upMs: number | null;
  receivedAt: number | null;
}

/**
 * Sent -> the bridge restarts into drive mode and the remote reloads (status
 * gone, or USB not open) -> back: the bridge in bridge mode with the remote
 * open, having restarted since the request (its uptime is shorter than the
 * time since). After RESTART_LATE_MS without that: late.
 */
export function advanceRestart(r: RemoteRestart | null, seen: RestartSeen, now: number): RemoteRestart | null {
  if (!r || r.phase === "sending" || r.phase === "back" || r.phase === "failed") return r;
  const restarted =
    seen.fresh && seen.usb === "open" && seen.upMs !== null && seen.receivedAt !== null && seen.upMs + 500 < seen.receivedAt - r.at;
  if (restarted) return { phase: "back", at: r.at, backAt: seen.receivedAt ?? now };
  if (r.phase === "waiting" && (!seen.fresh || seen.usb !== "open")) return { phase: "offline", at: r.at };
  if (r.phase !== "late" && now - r.at > RESTART_LATE_MS) return { phase: "late", at: r.at };
  return r;
}

// ---------------------------------------------------------------- send to remote: which way

/** What the send flow needs from the latest status (null fields: not reported). */
export interface SendSeen {
  /** A status received recently (within STALE_MS). */
  fresh: boolean;
  /** bridge.usb: "open" when the remote is on USB and the session is up. */
  usb: string | null;
  /** remote.mode, null when no remote line. */
  mode: string | null;
  /** A script is running on the remote. */
  running: boolean;
  usbDevices: { cobra: boolean; class: number | null; parent: number | null }[];
}

/**
 * How "Send to remote" loads the file:
 * - `restart`: the remote is on USB, answering and cabled straight to the
 *   bridge, so the bridge can restart it into drive mode (one press);
 * - `manual`: arm drive mode for the next power-up and a person does the
 *   steps at the remote; `why` says in one line why it is not automatic;
 * - `refused`: do not send now (`why` says what to do first).
 * Behind a hub the remote can stay off USB after a restart until its power
 * button is pressed, so `restart` needs the remote's `usbdev` line with
 * parent 0 and no hub on the bus.
 */
export type SendRoute = { kind: "restart" } | { kind: "manual"; why: string } | { kind: "refused"; why: string };

export const MANUAL_OLD_FIRMWARE = "This bridge's firmware cannot restart the remote.";
export const MANUAL_HUB = "The remote is on the hub, so the bridge cannot restart it.";

export function sendRoute(s: SendSeen | null): SendRoute {
  if (s && s.fresh && s.mode === "ARMED")
    return { kind: "refused", why: "The remote is ARMED. Set it to TEST first, then send." };
  if (s && s.fresh && s.running) return { kind: "refused", why: "A script is running on the remote. Stop it first, then send." };
  if (!s || !s.fresh) return { kind: "manual", why: "No up-to-date status from the bridge, so it cannot restart the remote." };
  if (s.usb !== "open" || s.mode === null)
    return { kind: "manual", why: "The remote is not answering on USB, so the bridge cannot restart it." };
  const cobra = s.usbDevices.find((d) => d.cobra);
  if (!cobra) return { kind: "manual", why: "The bridge does not report how the remote is cabled, so it will not restart the remote." };
  if (s.usbDevices.some((d) => d.class === 9) || (cobra.parent !== null && cobra.parent !== 0)) return { kind: "manual", why: MANUAL_HUB };
  if (cobra.parent === null)
    return { kind: "manual", why: "The bridge does not report how the remote is cabled, so it will not restart the remote." };
  return { kind: "restart" };
}

/** UTF-8 length of a string, to check the bridge stored the whole file. */
export function utf8Bytes(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}
