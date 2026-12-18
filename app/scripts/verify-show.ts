/**
 * Unit checks for src/lib/showProgress.ts: which events of a running script
 * have just fired and which is next, from the event list and the remote's
 * progress. No device or bridge needed. Part of `npm test`.
 */
import { runningScript, showView, type Script } from "../src/api/scripts";
import { statusFromMessages } from "../src/api/status";
import type { EventMsg, RemoteMsg, ShowMsg } from "../src/api/types";
import { bridgeReducer, initialBridgeState, showPause, type BridgeState } from "../src/lib/bridgeState";
import { EXPECT_MS, IDLE_PAUSE, PAUSE_FROZEN_MS, trackPause, type PauseTrack } from "../src/lib/showPause";
import { parseLibrary, type InventoryItem, type Scene } from "../src/library/model";
import { liveSimClock, previewMatch, sceneOffsetCs } from "../src/lib/livePreview";
import { showTimeline } from "../src/sim/effects";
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

// ---------------------------------------------------------------- paused (lib/showPause)

// The real bridge sends no `paused`. Captured on remote firmware 6.1.9 (2026-12-18), /api/status while a
// script ran, was paused at the remote for about 20 s, then resumed: elapsed froze at 6543 while the
// 0x46 frames kept coming (count rising, age_ms 10-80), and remote.script read started true, running false.
function live(elapsed: number, count: number, age = 40): ShowMsg {
  return { t: "show", running: true, script: null, elapsed_cs: elapsed, next_event: 9, age_ms: age, count, paused: null };
}
function remoteLine(running: boolean, ageMs = 500): RemoteMsg {
  return {
    t: "remote", type: null, type_name: null, fw: "6.1.9", channel: 10, mode: "ARMED",
    mode_raw: running ? 50 : 18,
    battery: 9,
    status_hex: running ? "00 00 00 00 08 01 03 97" : "00 00 00 00 09 01 01 76",
    status_age_ms: ageMs,
    script: { started: true, running },
  };
}
const POLL = 250;
/** Feeds reads 250 ms apart; returns the decision after each. */
function feed(start: PauseTrack, t0: number, reads: { show: ShowMsg | null; remote?: RemoteMsg | null }[]): { track: PauseTrack; paused: boolean[] } {
  let track = start;
  const paused: boolean[] = [];
  reads.forEach((r, i) => {
    track = trackPause(track, { show: r.show, remote: r.remote ?? null, receivedAt: t0 + i * POLL });
    paused.push(track.paused);
  });
  return { track, paused };
}

// Running: elapsed rising, the remote says running.
const run1 = feed(IDLE_PAUSE, 0, [6270, 6295, 6320, 6345].map((e, i) => ({ show: live(e, 600 + i * 3), remote: remoteLine(true) })));
check("pause: running is not paused", run1.paused, [false, false, false, false]);

// Paused at the remote, the remote line not updated yet (still says running, taken before the stop).
const stopAt = 1000;
const frozenOnly = feed(run1.track, stopAt, [0, 1, 2, 3, 4, 5].map((i) => ({ show: live(6543, 700 + i * 3), remote: remoteLine(true, 2000 + i * POLL) })));
check("pause: frozen elapsed with new frames -> paused after 600 ms", frozenOnly.paused, [false, false, false, true, true, true]);
check("pause: the frozen threshold", PAUSE_FROZEN_MS, 600);
check("pause: held clock while frozen", frozenOnly.track.stalled, true);

// One identical pair at a poll boundary (same frame read twice, count unchanged) is not a pause.
const samePair = feed(run1.track, stopAt, [
  { show: live(6370, 620) },
  { show: live(6370, 620) },
  { show: live(6395, 623) },
]);
check("pause: same frame read twice: no flicker", samePair.paused, [false, false, false]);
// Elapsed equal for one read with new frames (a hiccup): still no PAUSED.
const hiccup = feed(run1.track, stopAt, [{ show: live(6370, 620) }, { show: live(6370, 623) }, { show: live(6395, 626) }]);
check("pause: one stalled read: no flicker", hiccup.paused, [false, false, false]);
// Two stalled reads (500 ms) is still under the threshold.
const twoStalled = feed(run1.track, stopAt, [{ show: live(6370, 620) }, { show: live(6370, 623) }, { show: live(6370, 626) }, { show: live(6420, 629) }]);
check("pause: 500 ms stalled then moving: never paused", twoStalled.paused, [false, false, false, false]);

// The remote's frame says paused and was taken after elapsed last moved: paused at once.
// (The first read is the stop itself: elapsed moved from 6345 to 6543 there.)
const byRemote = feed(run1.track, stopAt, [
  { show: live(6543, 700), remote: remoteLine(true, 300) },
  { show: live(6543, 703), remote: remoteLine(false, 100) },
]);
check("pause: remote says paused (fresh): paused on the next read", byRemote.paused, [false, true]);
// A paused frame from before elapsed last moved (old) does not count.
const oldRemote = feed(IDLE_PAUSE, 0, [
  { show: live(6500, 1) },
  { show: live(6525, 4), remote: remoteLine(false, 3000) },
]);
check("pause: an old 'paused' remote frame is ignored while elapsed moves", oldRemote.paused, [false, false]);

// Opening the app during a pause: the remote line decides on the first read; without it, after 600 ms.
check("pause: app opened mid-pause, remote line", feed(IDLE_PAUSE, 0, [{ show: live(6543, 900), remote: remoteLine(false, 2000) }]).paused, [true]);
check(
  "pause: app opened mid-pause, no remote line",
  feed(IDLE_PAUSE, 0, [0, 1, 2, 3, 4].map((i) => ({ show: live(6543, 900 + i * 3) }))).paused,
  [false, false, false, true, true],
);

// Resumed (at the remote or by the app): running again as soon as elapsed moves, even with the
// remote line still saying paused.
const resumed = feed(frozenOnly.track, 3000, [
  { show: live(6543, 760), remote: remoteLine(false, 1000) },
  { show: live(6582, 763), remote: remoteLine(false, 1250) },
  { show: live(6607, 766), remote: remoteLine(false, 1500) },
  { show: live(6632, 769), remote: remoteLine(true, 100) },
]);
check("pause: resumed when elapsed moves again", resumed.paused, [true, false, false, false]);
// Resumed at the remote, its frame says running before elapsed has visibly moved.
check(
  "pause: remote says running after the stop: not paused",
  feed(frozenOnly.track, 3000, [{ show: live(6543, 760), remote: remoteLine(true, 50) }]).paused,
  [false],
);
// Frames stop coming (age grows): no claim of a pause from the clock alone.
check(
  "pause: no new frames: not paused by the clock",
  feed(run1.track, stopAt, [0, 1, 2, 3, 4, 5].map((i) => ({ show: live(6370, 620, 40 + i * POLL) }))).paused,
  [false, false, false, false, false, false],
);
// Stopped: idle.
check("pause: not running -> idle", trackPause(frozenOnly.track, { show: showMsg(false, null), remote: null, receivedAt: 9999 }), IDLE_PAUSE);
// A bridge that sends `paused` (the old mock) is believed.
check("pause: show.paused true is believed", trackPause(IDLE_PAUSE, { show: { ...live(10, 1), paused: true }, remote: null, receivedAt: 0 }).paused, true);
check("pause: show.paused false is believed", feed(frozenOnly.track, 0, [{ show: { ...live(6543, 800), paused: false } }]).paused, [false]);

// showView: the clock freezes when paused or held, not extrapolated.
const scr9 = scr(9);
const frozenShow = { ...live(6543, 800), script: 9 };
check("view: paused clock does not run on", showView(scr9, frozenShow, 0, 900, 9, { paused: true, hold: true })?.elapsedCs, 6543);
check("view: held clock does not run on", showView(scr9, frozenShow, 0, 900, 9, { paused: false, hold: true })?.elapsedCs, 6543);
check("view: running clock runs on", showView(scr9, frozenShow, 0, 100, 9, { paused: false, hold: false })?.elapsedCs, 6557);

// Through the reducer: the app's Pause / Resume shows at once, until a read confirms it or 3 s pass.
function status(show: ShowMsg, remote: RemoteMsg | null, at: number) {
  return statusFromMessages(remote ? [remote, show] : [show], at);
}
let st: BridgeState = initialBridgeState;
for (let i = 0; i < 4; i++) st = bridgeReducer(st, { type: "poll_ok", status: status(live(6270 + i * 25, 600 + i * 3), remoteLine(true), i * POLL) });
check("reducer: running", showPause(st, 800), { paused: false, hold: false });
st = bridgeReducer(st, { type: "expect_show", paused: true, at: 900 });
check("reducer: Pause sent -> paused at once", showPause(st, 901), { paused: true, hold: true });
st = bridgeReducer(st, { type: "poll_ok", status: status(live(6370, 615), remoteLine(true), 1000) });
check("reducer: still moving (not yet paused at the remote): Pause still shown", showPause(st, 1001).paused, true);
check("reducer: ... but not past 3 s", showPause(st, 900 + EXPECT_MS).paused, false);
st = bridgeReducer(st, { type: "poll_ok", status: status(live(6370, 618), remoteLine(false, 50), 1250) });
check("reducer: remote confirms: expectation dropped", st.expectShow, null);
check("reducer: paused (confirmed)", showPause(st, 5000).paused, true);
st = bridgeReducer(st, { type: "expect_show", paused: false, at: 5100 });
check("reducer: Resume sent -> running at once", showPause(st, 5101).paused, false);
st = bridgeReducer(st, { type: "poll_ok", status: status(live(6370, 640), remoteLine(false, 2000), 5200) });
check("reducer: not moved yet: Resume still shown", showPause(st, 5201).paused, false);
st = bridgeReducer(st, { type: "poll_ok", status: status(live(6395, 643), remoteLine(false, 2250), 5450) });
check("reducer: moving: confirmed", [st.expectShow, showPause(st, 9000).paused], [null, false]);
// Nothing running: Pause is not expected.
check("reducer: no run, no expectation", bridgeReducer(initialBridgeState, { type: "expect_show", paused: true, at: 0 }).expectShow, null);

// ---------------------------------------------------------------- live preview: which show and scene, and the clock

{
  const scA = { id: "a", name: "Opener", trigger_button: 1, events: [{ t: 0, channel: 0, cue: 1 }, { t: 250, channel: 0, cue: 2 }] };
  const scB = { id: "b", name: "Finale", trigger_button: 2, events: [{ t: 0, channel: 0, cue: 3 }, { t: 400, channel: 1, cue: 1 }] };
  const scC = { id: "c", name: "Other", trigger_button: 3, events: [{ t: 0, channel: 2, cue: 1 }] };
  const lib = parseLibrary({
    v: 1,
    inventory: [],
    scenes: [scA, scB, scC],
    shows: [
      { id: "s1", name: "Show 1", scene_ids: ["a", "b"] },
      { id: "s2", name: "Show 2", scene_ids: ["c", "b"] },
    ],
  });
  const script = (id: number, sc: { name: string; events: { t: number; channel: number; cue: number }[] }): Script => ({
    t: "script",
    id,
    name: sc.name,
    events: sc.events.length,
    length: null,
    extra: {},
    timeline: sc.events.map((e, i) => ({ t: "event" as const, script: id, index: i, time: e.t, step: false, channel: e.channel, cues: [e.cue], row: null, description: null })),
  });
  const held = [script(0, scA), script(1, scB)];
  const m = previewMatch(lib, held, 1);
  check("preview: whole show held: its scene at the script's place", [m?.show.id, m?.scene.id, m?.wholeShow], ["s1", "b", true]);
  check("preview: unknown script id: none", previewMatch(lib, held, 7), null);
  check("preview: no scripts read: none", previewMatch(lib, null, 0), null);
  // Only "Finale" on the remote: no whole show matches; the scene matches on its own, in the preferred show first.
  const alone = [script(4, scB)];
  check("preview: scene alone, first show holding it", previewMatch(lib, alone, 4)?.show.id, "s1");
  check("preview: scene alone, the Cues tab's show first", previewMatch(lib, alone, 4, "s2")?.show.id, "s2");
  // Same name, different events: no preview.
  const changed = [script(0, { name: "Opener", events: [{ t: 0, channel: 0, cue: 1 }, { t: 300, channel: 0, cue: 2 }] })];
  check("preview: same name, other events: none", previewMatch(lib, changed, 0), null);
  // Scene offset in the show's timeline: scene 2 starts after scene 1.
  const tl = showTimeline(lib, lib.shows[0]);
  check("preview: first scene starts at 0", sceneOffsetCs(tl, lib.shows[0], lib, lib.scenes[0]), 0);
  check("preview: second scene's offset is its mark", sceneOffsetCs(tl, lib.shows[0], lib, lib.scenes[1]), tl.scenes[1].startCs);

  const sm = (elapsed: number | null, running = true, age = 40): ShowMsg => ({ t: "show", running, script: 1, elapsed_cs: elapsed, next_event: 0, age_ms: age, paused: null });
  check("sim clock: no run: idle at the scene start", liveSimClock(null, 0, 0, false, false, 900), { timeCs: 899, playing: false, live: false });
  check("sim clock: another script runs: idle", liveSimClock(sm(500), 0, 0, false, false, 900), { timeCs: 899, playing: false, live: false });
  check("sim clock: running: elapsed + age, plays", liveSimClock(sm(500), 1000, 1000, true, false, 900), { timeCs: 1404, playing: true, live: true });
  check("sim clock: running, read later: runs on", liveSimClock(sm(500), 1000, 1200, true, false), { timeCs: 524, playing: true, live: true });
  check("sim clock: at most 1 s past the report", liveSimClock(sm(500), 1000, 9000, true, false).timeCs, 600);
  check("sim clock: paused / held: stands at the report", liveSimClock(sm(500), 1000, 9000, true, true), { timeCs: 500, playing: false, live: true });
  check("sim clock: stopped: idle", liveSimClock(sm(500, false), 0, 0, true, false).live, false);
}

console.log(`verify-show: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
