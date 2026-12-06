/**
 * The COBRA script file (docs/script-format.md) for a show: for each scene
 * in show order a header row, then its events sorted by time; one `end`
 * line at the end. CRLF line endings, as in examples/cobra.csv (the file
 * verified on the remote).
 */
import { inventoryAt, Library, Scene, Show, showView, sortedEvents } from "./model";

const CRLF = "\r\n";
const p2 = (n: number) => String(n).padStart(2, "0");

/** Hundredths as the file's hh:mm:ss.ss (100 -> "00:00:01.00"). */
export function csvTime(cs: number): string {
  const h = Math.max(0, Math.round(cs));
  const hh = Math.floor(h / 360000);
  const mm = Math.floor((h % 360000) / 6000);
  const ss = Math.floor((h % 6000) / 100);
  return `${p2(hh)}:${p2(mm)}:${p2(ss)}.${p2(h % 100)}`;
}

const opt = (v: unknown) => (v === undefined || v === null ? "" : String(v));

/**
 * Header row: trigger_channel,trigger_button,,return_channel,,name.
 * The 18R2 (fw 6.1.9) refuses a file whose header has an empty trigger
 * channel (Er 001, the whole file rejected; docs/protocol/verified.md), so a
 * scene without one is written as channel 0, and a missing return channel
 * as the trigger channel.
 */
export function sceneHeader(scene: Scene): string {
  const trig = scene.trigger_channel ?? 0;
  const ret = scene.return_channel ?? trig;
  return [String(trig), opt(scene.trigger_button), "", String(ret), "", opt(scene.name)].join(",");
}

/** Rows for one scene (header first), without line endings. */
export function sceneRows(scene: Scene, lib: Pick<Library, "inventory">): string[] {
  const rows = [sceneHeader(scene)];
  for (const e of sortedEvents(scene.events)) {
    const desc = e.note ? e.note : (inventoryAt(lib as Library, e.channel, e.cue)?.name ?? "");
    rows.push(`${csvTime(e.t)},${e.channel},${e.cue},${desc}`);
  }
  return rows;
}

/** The whole file for these scenes, in this order. */
export function scenesCsv(scenes: Scene[], lib: Pick<Library, "inventory">): string {
  const rows = scenes.flatMap((s) => sceneRows(s, lib));
  rows.push("end");
  return rows.join(CRLF) + CRLF;
}

/** The scenes of a show, in show order (missing ids skipped). */
export function showScenes(lib: Library, show: Show): Scene[] {
  return show.scene_ids.map((id) => lib.scenes.find((s) => s.id === id)).filter((s): s is Scene => !!s);
}

/** A show's file; descriptions come from that show's cue map. */
export function showCsv(lib: Library, show: Show): string {
  return scenesCsv(showScenes(lib, show), showView(lib, show.id));
}
