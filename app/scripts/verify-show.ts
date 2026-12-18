/**
 * Unit checks for src/lib/showProgress.ts: which events of a running script
 * have just fired and which is next, from the event list and the remote's
 * progress. No device or bridge needed. Part of `npm test`.
 */
import { runningScript, showView, type Script } from "../src/api/scripts";
import type { EventMsg, ShowMsg } from "../src/api/types";
import type { InventoryItem, Scene } from "../src/library/model";
import {
  eventName,
  formatSpan,
  groupEvents,
  groupTitle,
  groupWhere,
  justFiredFlashing,
  sceneForScript,
  showProgress,
  timelineFromScene,
} from "../src/lib/showProgress";

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown): void {
  if (JSON.stringify(actual) === JSON.stringify(expected)) pass++;
  else {
    fail++;
    console.log(`FAIL ${name}: got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`);
  }
}

function ev(index: number, time: number | null, channel: number, cues: number[], description: string | null = null, step = false): EventMsg {
  return { t: "event", script: 0, index, time, step, channel, cues, row: index + 2, description };
}

// The bench remote's "Opener" (GET /api/scripts on the real bridge, 2026-12-05).
const OPENER = [
  ev(0, 0, 0, [1], "Red peony 30mm"),
  ev(1, 250, 0, [2], "Green peony 30mm"),
  ev(2, 500, 0, [3], "Gold willow 50mm"),
  ev(3, 700, 0, [4], "Blue comet"),
  ev(4, 900, 1, [1], "fountain under the comet"),
  ev(5, 2900, 0, [6], "Crackling mine"),
];
// "Finale": two events at 1.50 s fire together.
const FINALE = [
  ev(0, 0, 0, [3], "Gold willow 50mm"),
  ev(1, 150, 0, [4], "Blue comet"),
  ev(2, 150, 0, [5], "strobe with the comet"),
  ev(3, 400, 2, [1], "25-shot cake"),
  ev(4, 2400, 0, [6], "Crackling mine"),
  ev(5, 2450, 2, [18], "Salute"),
];

// ---------------------------------------------------------------- grouping

const og = groupEvents(OPENER);
check("opener: one group per event", og.map((g) => g.key), [0, 1, 2, 3, 4, 5]);
const fg = groupEvents([...FINALE].reverse());
check("finale: same time grouped, any input order", fg.map((g) => g.events.map((e) => e.index)), [[0], [1, 2], [3], [4], [5]]);
check("finale: group time", fg[1].time, 150);
check("no events: no groups", groupEvents([]), []);

// ---------------------------------------------------------------- progress by time

let p = showProgress(og, 0, 1);
check("t=0: first event fired at once", [p.justFired?.key, p.justFiredAgoCs, p.next?.key, p.nextInCs], [0, 0, 1, 250]);
check("t=0: phases", p.phases, ["past", "next", "future", "future", "future", "future"]);

p = showProgress(og, 620, 3);
check("t=6.2 s: just fired gold willow 1.2 s ago, next blue comet in 0.8 s", [p.justFired?.key, p.justFiredAgoCs, p.next?.key, p.nextInCs], [2, 120, 3, 80]);
check("t=6.2 s: not done", p.allDone, false);

p = showProgress(og, 2300, 5);
check("t=23 s of 29 s: next is the crackling mine in 6 s, not 'all done'", [p.next?.key, p.nextInCs, p.allDone], [5, 600, false]);
check("t=23 s: just fired the fountain 14 s ago", [p.justFired?.key, p.justFiredAgoCs], [4, 1400]);

p = showProgress(og, 2900, null);
check("t=29 s: all done", [p.allDone, p.next, p.nextInCs, p.justFired?.key, p.justFiredAgoCs], [true, null, null, 5, 0]);
check("t=29 s: every phase past", p.phases.every((x) => x === "past"), true);

p = showProgress(og, 700, 3);
check("an event exactly at the clock counts as fired", [p.justFired?.key, p.next?.key], [3, 4]);

p = showProgress(fg, 200, 3);
check("finale: the pair is the last fired group", [p.justFired?.events.length, p.justFiredAgoCs, p.next?.key, p.nextInCs], [2, 50, 3, 200]);

p = showProgress(og, null, 2);
check("no clock: index decides, no times", [p.justFired?.key, p.next?.key, p.nextInCs, p.justFiredAgoCs], [1, 2, null, null]);
p = showProgress(og, null, null);
check("no clock, no index: nothing claimed", [p.justFired, p.next, p.allDone, p.phases[0]], [null, null, false, "future"]);
p = showProgress([], 2300, null);
check("no events: nothing claimed, not 'all done'", [p.justFired, p.next, p.allDone], [null, null, false]);

// ---------------------------------------------------------------- STEP scripts

// Two timed events, a STEP (with a cue), then times restart from zero.
const STEPPED = [
  ev(0, 0, 0, [1], "Open"),
  ev(1, 300, 0, [2], "Second"),
  ev(2, 0, 0, [3], "On STEP", true),
  ev(3, 0, 0, [4], "With the STEP"),
  ev(4, 200, 0, [5], "After STEP"),
];
const sg = groupEvents(STEPPED);
check("step: groups and segments", sg.map((g) => [g.key, g.segment, g.step, g.events.length]), [[0, 0, false, 1], [1, 0, false, 1], [2, 1, true, 2], [4, 1, false, 1]]);

p = showProgress(sg, 100, 1);
check("step: before the STEP the clock decides", [p.justFired?.key, p.next?.key, p.nextInCs, p.waitingForStep], [0, 1, 200, false]);

p = showProgress(sg, 400, 2);
check("step: held at the STEP (index points at it)", [p.justFired?.key, p.justFiredAgoCs, p.next?.key, p.nextInCs, p.waitingForStep], [1, null, 2, null, true]);   // the clock at a STEP hold is not known: no "ago"

p = showProgress(sg, 400, null);
check("step: segment 0 done, no index: STEP is next but waiting is not claimed", [p.next?.key, p.nextInCs, p.waitingForStep], [2, null, false]);

p = showProgress(sg, 50, 4);
check("step: after the STEP the index decides, no countdown", [p.justFired?.key, p.justFiredAgoCs, p.next?.key, p.nextInCs, p.waitingForStep], [2, null, 4, null, false]);
check("step: phases after the STEP", p.phases, ["past", "past", "past", "next"]);

// ---------------------------------------------------------------- names

const INV: InventoryItem[] = [
  { id: "a", channel: 0, cue: 1, name: "Red peony (inventory)" },
  { id: "b", channel: 2, cue: 1, name: "Big cake" },
  { id: "c", channel: 2, cue: 2, name: "Small cake" },
];
check("name: own description first", eventName(ev(0, 0, 0, [1], "Red peony 30mm"), INV), "Red peony 30mm");
check("name: empty description falls back to the inventory", eventName(ev(0, 0, 0, [1], "  "), INV), "Red peony (inventory)");
check("name: several cues", eventName(ev(0, 0, 2, [1, 2]), INV), "Big cake + Small cake");
check("name: nothing known", eventName(ev(0, 0, 5, [1]), INV), null);
const mixed = groupEvents([ev(0, 100, 2, [1]), ev(1, 100, 9, [3])])[0];
check("group title: names, or where when unnamed", groupTitle(mixed, INV), "Big cake + CH 9 · cue 3");
check("group where: only for named events", groupWhere(mixed, INV), "CH 2 · cue 1");

// ---------------------------------------------------------------- library fallback

const SCENES: Scene[] = [
  { id: "s1", name: "Finale", trigger_button: 24 as never, events: [] },
  {
    id: "s2",
    name: " opener ",
    trigger_button: 2,
    events: [
      { t: 250, channel: 0, cue: 2 },
      { t: 0, channel: 0, cue: 1, note: "Start" },
    ],
  },
];
const sc = sceneForScript(SCENES, "Opener");
check("scene: matched by name, trimmed, any case", sc?.id, "s2");
check("scene: no name, no match", [sceneForScript(SCENES, null), sceneForScript(SCENES, "Other")], [null, null]);
const tl = timelineFromScene(sc!, 0);
check("scene: events in time order with notes", tl.map((e) => [e.index, e.time, e.channel, e.cues, e.description]), [[0, 0, 0, [1], "Start"], [1, 250, 0, [2], null]]);

check("span: seconds", [formatSpan(0), formatSpan(470), formatSpan(5940), formatSpan(5999)], ["0.0 s", "4.7 s", "59.4 s", "1:00"]);
check("span: minutes", formatSpan(6500), "1:05");

// ---------------------------------------------------------------- just fired flashes

check("just fired: flashes when fresh", justFiredFlashing(0, 0), true);
check("just fired: still at 4.9 s", justFiredFlashing(490, 4900), true);
check("just fired: steady at 5 s by the remote's clock", justFiredFlashing(500, 100), false);
check("just fired: steady after 5 s on screen (paused)", justFiredFlashing(120, 5000), false);
check("just fired: no remote clock, the app's decides", [justFiredFlashing(null, 1000), justFiredFlashing(null, 6000)], [true, false]);

// ---------------------------------------------------------------- which script is running

function showMsg(running: boolean, script: number | null): ShowMsg {
  return { t: "show", running, script, elapsed_cs: 542, next_event: 2, age_ms: 0, paused: false };
}
function scr(id: number): Script {
  return { t: "script", id, name: `S${id}`, events: 0, length: 1000, extra: {}, timeline: [] };
}
const NOT_RUNNING = { running: false, id: null, unknown: false };
const UNKNOWN = { running: true, id: null, unknown: true };

check("running: not running", runningScript(showMsg(false, null), [scr(0)]), NOT_RUNNING);
check("running: not running, even with an id", runningScript(showMsg(false, 3), [scr(3)]), NOT_RUNNING);
check("running: no show line", [runningScript(null, [scr(0)]), runningScript(undefined, null)], [NOT_RUNNING, NOT_RUNNING]);
check("running: the bridge gives the id", runningScript(showMsg(true, 2), [scr(0), scr(2)]), { running: true, id: 2, unknown: false });
check("running: the bridge's id wins over a one-script list", runningScript(showMsg(true, 5), [scr(0)]), { running: true, id: 5, unknown: false });
check("running: the bridge's id with the list not read yet", runningScript(showMsg(true, 1), null), { running: true, id: 1, unknown: false });
check("running: from the remote, one script on it", runningScript(showMsg(true, null), [scr(4)]), { running: true, id: 4, unknown: false });
check("running: from the remote, several scripts", runningScript(showMsg(true, null), [scr(0), scr(1)]), UNKNOWN);
check("running: from the remote, list not read yet", runningScript(showMsg(true, null), null), UNKNOWN);
check("running: from the remote, no scripts listed", runningScript(showMsg(true, null), []), UNKNOWN);

// The live view follows the inferred id: a remote-started run of the only script is followed.
const fromRemote = showMsg(true, null);
const one = scr(4);
check("view: remote-started run, not followed without an id", showView(one, fromRemote, 0, 0), null);
check("view: remote-started run of the only script is followed", showView(one, fromRemote, 0, 0, runningScript(fromRemote, [one]).id)?.elapsedCs, 542);
check("view: another script is not followed", showView(scr(1), fromRemote, 0, 0, 4), null);

console.log(`verify-show: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
