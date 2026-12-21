/**
 * Checks on scenes and shows: what the editor flags and what blocks
 * sending a show to the remote. Pure functions, tested in npm test.
 */
import { showScenes } from "./csv";
import { CHANNEL_MAX, CUES_PER_CHANNEL, inventoryAt, Library, MAX_SCRIPTS, overText, Scene, Show, showView, stockUsageByShow, TriggerButton, triggerLabel } from "./model";

/** Characters the script file cannot hold in a name or note. */
export function textProblem(s: string): string | null {
  if (/[,]/.test(s)) return "No commas: the remote's file is comma-separated.";
  if (/["]/.test(s)) return "No quote marks.";
  if (/[\r\n]/.test(s)) return "One line only.";
  return null;
}

export const validChannel = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= CHANNEL_MAX;
export const validCue = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= CUES_PER_CHANNEL;
export const validTime = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
export function validTrigger(v: unknown): v is TriggerButton {
  return v === "STEP" || v === "AUTO-FIRE" || (typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 18);
}

export interface SceneIssues {
  /** Event indexes that share a channel + cue with another event. */
  duplicate: Set<number>;
  /** Event indexes whose channel + cue has nothing in the inventory. */
  notInInventory: Set<number>;
  /** Event indexes earlier in time than the event before them. */
  outOfOrder: Set<number>;
  /** Event indexes with a bad time, channel, cue or note. */
  invalid: Set<number>;
  /** Problems with the scene's own fields (name, trigger, channels). */
  fields: string[];
}

export function sceneIssues(scene: Scene, lib: Pick<Library, "inventory">): SceneIssues {
  const out: SceneIssues = {
    duplicate: new Set(),
    notInInventory: new Set(),
    outOfOrder: new Set(),
    invalid: new Set(),
    fields: [],
  };
  const name = typeof scene.name === "string" ? scene.name : "";
  if (!name.trim()) out.fields.push("The scene has no name.");
  else {
    const p = textProblem(name);
    if (p) out.fields.push(`Name: ${p}`);
  }
  if (!validTrigger(scene.trigger_button)) out.fields.push("Trigger button must be 1-18, STEP or AUTO-FIRE.");
  if (scene.trigger_channel !== undefined && !validChannel(scene.trigger_channel)) out.fields.push("Trigger channel must be 0-199.");
  if (scene.return_channel !== undefined && !validChannel(scene.return_channel)) out.fields.push("Return channel must be 0-199.");

  const seen = new Map<string, number>();
  scene.events.forEach((e, i) => {
    const bad =
      !validTime(e.t) ||
      !validChannel(e.channel) ||
      !validCue(e.cue) ||
      (e.note !== undefined && (typeof e.note !== "string" || textProblem(e.note) !== null));
    if (bad) out.invalid.add(i);
    const key = `${e.channel}/${e.cue}`;
    const first = seen.get(key);
    if (first !== undefined) {
      out.duplicate.add(first);
      out.duplicate.add(i);
    } else seen.set(key, i);
    if (!inventoryAt(lib as Library, e.channel, e.cue)) out.notInInventory.add(i);
    if (i > 0 && typeof e.t === "number" && e.t < scene.events[i - 1].t) out.outOfOrder.add(i);
  });
  return out;
}

/** A scene with no trigger channel is written to the CSV as channel 0 (csv.ts). */
export const triggerKey = (s: Scene) => `${s.trigger_channel ?? 0}/${s.trigger_button}`;

export interface ShowCheck {
  /** Each blocks sending the show. */
  blockers: string[];
  /** Worth knowing, does not block. */
  warnings: string[];
}

export function showCheck(lib: Library, show: Show): ShowCheck {
  const blockers: string[] = [];
  const warnings: string[] = [];
  const scenes = showScenes(lib, show);
  const missing = show.scene_ids.length - scenes.length;
  if (scenes.length === 0) blockers.push("The show has no scenes.");
  if (missing > 0) warnings.push(`${missing} scene${missing > 1 ? "s" : ""} in this show no longer exist${missing > 1 ? "" : "s"} and will be left out.`);
  if (scenes.length > MAX_SCRIPTS) blockers.push(`The remote holds at most ${MAX_SCRIPTS} scripts; this show has ${scenes.length}.`);

  const byTrigger = new Map<string, Scene[]>();
  for (const s of scenes) byTrigger.set(triggerKey(s), [...(byTrigger.get(triggerKey(s)) ?? []), s]);
  for (const group of byTrigger.values()) {
    if (group.length < 2) continue;
    const s = group[0];
    const ch = `trigger channel ${s.trigger_channel ?? 0}`;
    blockers.push(`${group.map((g) => `"${g.name}"`).join(", ")} share ${ch} and ${triggerLabel(s.trigger_button).toLowerCase()}. Give each its own trigger.`);
  }
  const ids = new Set<string>();
  const view = showView(lib, show.id);
  for (const s of scenes) {
    if (ids.has(s.id)) blockers.push(`"${s.name}" is in the show twice.`);
    ids.add(s.id);
    const iss = sceneIssues(s, view);
    for (const f of iss.fields) blockers.push(`"${s.name || "Unnamed"}": ${f}`);
    if (iss.invalid.size) blockers.push(`"${s.name}": ${iss.invalid.size} event${iss.invalid.size > 1 ? "s are" : " is"} not valid.`);
    if (s.events.length === 0) warnings.push(`"${s.name}" has no events.`);
    if (iss.duplicate.size) warnings.push(`"${s.name}" uses a cue more than once.`);
    if (iss.notInInventory.size)
      warnings.push(`"${s.name}": ${iss.notInInventory.size} event${iss.notInInventory.size > 1 ? "s" : ""} on a cue with nothing in this show's cue map.`);
  }
  // stock: every show uses up what is on its cues, so the shows together must not need more than owned
  for (const u of stockUsageByShow(lib)) if (u.left < 0 && u.shows.some((x) => x.show.id === show.id)) warnings.push(`Stock "${u.item.name}" is ${overText(u)}.`);
  return { blockers, warnings };
}

/** Cue entries of a show that none of its scenes uses (pass a show view; `scenes`: that show's). */
export function unusedInventory(lib: Library, scenes: Scene[] = lib.scenes) {
  const used = new Set<string>();
  for (const s of scenes) for (const e of s.events) used.add(`${e.channel}/${e.cue}`);
  return lib.inventory.filter((i) => !used.has(`${i.channel}/${i.cue}`));
}

/** Scene events pointing at a cue with nothing in the cue map (pass a show view; `scenes`: that show's). */
export function eventsOnEmptyCues(lib: Library, scenes: Scene[] = lib.scenes) {
  const out: { scene: Scene; index: number; channel: number; cue: number }[] = [];
  for (const s of scenes)
    s.events.forEach((e, index) => {
      if (!inventoryAt(lib, e.channel, e.cue)) out.push({ scene: s, index, channel: e.channel, cue: e.cue });
    });
  return out;
}

/**
 * Time typed by a person, in hundredths: "12", "12.5", "1:02.5",
 * "1:02:03.25". Null when it cannot be read.
 */
export function parseTimeInput(text: string): number | null {
  const s = text.trim();
  if (!s) return null;
  const parts = s.split(":");
  if (parts.length > 3) return null;
  let total = 0;
  for (let i = 0; i < parts.length; i++) {
    const last = i === parts.length - 1;
    const p = parts[i];
    if (!(last ? /^\d+(\.\d{0,2})?$/ : /^\d+$/).test(p)) return null;
    total = total * 60 + (last ? Number(p) : Number(p));
  }
  return Math.round(total * 100);
}

/** Wire up: what to say about one cue (`text` and how loud). */
export type CueNote = { text: string; tone: "danger" | "warning" | "quiet" } | null;

/**
 * Wire up, one cue: planned (a firework in the cue map), ticked as wired,
 * and the live continuity (`has` null: not known, no bridge or the module
 * not live, so nothing is said). Ticked with no continuity is the problem;
 * unticked with no continuity is only "Not wired".
 */
export function cueNote(planned: boolean, wired: boolean, has: boolean | null): CueNote {
  if (has === null) return null;
  if (planned && !has) return wired ? { text: "Wired, but no continuity", tone: "danger" } : { text: "Not wired", tone: "quiet" };
  if (!planned && has) return { text: "Continuity, but nothing planned here", tone: "warning" };
  return null;
}
