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
