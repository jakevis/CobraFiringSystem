/**
 * Mock Cobra bridge for developing the app without hardware.
 *
 *   npm run mock-bridge                    # http://localhost:8787
 *   npm run mock-bridge -- --port 9000 --armed --key-arm
 *   npm run mock-bridge -- --old-firmware  # no /api/scripts, no `fired` lines
 *   npm run mock-bridge -- --no-events     # /api/scripts without `event` lines (bridge firmware before
 *                                          # the per-script event store: the app falls back to the library)
 *   npm run mock-bridge -- --cable direct  # remote straight on the bridge's port (default: behind a hub)
 *   npm run mock-bridge -- --cable direct --never-back   # a drive-route reboot never brings the remote back
 *   npm run mock-bridge -- --one-script      # the remote holds only one script (for remote-started runs)
 *   npm run mock-bridge -- --no-reboot-remote            # drive firmware that ignores ?reboot_remote=1
 *   npm run mock-bridge -- --report-paused   # the old mock: `paused` in the show line (the real bridge has none)
 *
 * Serves the bridge's HTTP API (firmware/README.md, "HTTP API" and "Control")
 * with realistic lines: an 18R2 on firmware 6.1.9r in TEST, a 36M with banks
 * A and B on channels 0 and 1, an 18M on channel 2 (eMatch 14.8 V, continuity
 * on cue 1), a 5-event script "BridgeTest", the bench remote's "Opener" and
 * "Finale" (two events at the same time), and "Stepped" with a STEP event:
 * the run holds there until {"cmd":"step"}, then its clock restarts from 0
 * (an assumption: not yet seen on hardware).
 *
 * Behaviour, as seen on the bench (docs/protocol/verified.md):
 * - the remote cannot be armed over USB: {"cmd":"mode","mode":"arm"} is sent
 *   but the mock remote stays in TEST;
 * - fire and play are accepted in TEST (the remote marks the cues on its own
 *   display and runs the timeline) but nothing fires; the remote still lists
 *   the cues as fired (verified 2026-12-05), and so does the mock, in any mode;
 * - fired cues come as `fired` (the remote's record) plus `fired_session` and
 *   `fired_cues` (the bridge's record with sources and ages);
 * - reboot_remote: the remote drops off USB for 13 s, then is back with its
 *   fired cues cleared and its scripts kept;
 * - module_mode changes the module 2 s after the reply;
 * - play_legacy (0x68, a start from the beginning, what the app sends) runs
 *   the script from its first event: a `show` line reports elapsed time and
 *   the next event, and each event's cues are marked fired when its time comes
 *   (with the same rule as fire: remote ARMED and a module on the event's
 *   channel keyed to ARM). pause/resume hold and continue the clock, stop
 *   ends the run, and the run ends by itself after the last event;
 * - a pause is reported as the real bridge does on 6.1.9 (2026-12-18): the
 *   `show` line has no `paused` field, keeps running true with elapsed_cs
 *   frozen while `count` (0x46 frames, about 10 a second) keeps rising and
 *   age_ms stays small; the `remote` line's `script` reads started true,
 *   running false and mode_raw 18 (50 while running), from the remote's
 *   status frame, refreshed once a second (so up to 1 s behind);
 * - play (0x78, "play from row") mimics what the remote did on 6.1.9 with
 *   row 0 (2026-12-18): it skips the event at the given row and starts at
 *   the next one, fired at once, with the clock starting at that event's
 *   time. Here `row` is taken as the event's index in the script (0 = first);
 *   what the remote does with other rows is not yet known;
 * - POST /api/restart answers, then the mock is unreachable for 3 s and
 *   comes back with up_ms from 0 (fired cues and any run are cleared).
 *
 * Mock-only controls (also typed on stdin: `a` toggles ARMED, `k` toggles the
 * 18M's key, `u` unplugs/replugs the remote, `d` drops the bridge for 10 s,
 * `r` resets fired cues):
 *   POST /mock/arm     {"armed":true}
 *   POST /mock/key     {"module":2,"key":"ARM"}
 *   POST /mock/usb     {"open":false}     (remote unplugged: no remote, no modules)
 *   POST /mock/cable   {"cable":"direct"} (remote straight on the bridge, `usbdev` parent 0;
 *                                          "hub": behind a hub, the default; `c` on stdin toggles)
 *   POST /mock/never-back {"on":true}     (a drive-route reboot leaves the remote off USB)
 *   POST /mock/down    {"seconds":10}     (requests hang, as if out of range)
 *   POST /mock/reset
 *   POST /api/restart  (as the real bridge: reply, then 3 s unreachable)
 *   POST /mock/remote-play {"script":0} (the script started with the remote's own trigger button:
 *                       runs like play from the start, but the `show` line has "script":null, as the
 *                       real bridge reports a run it did not start; `p` on stdin plays the first script)
 *   POST /mock/remote-pause, /mock/remote-resume (the remote's own pause / resume
 *                       buttons; `z` on stdin pauses, `x` resumes)
 *   POST /mock/load    (as if the remote was powered on with the bridge as its
 *                       USB drive: the uploaded CSV becomes the scripts)
 *   GET  /mock         (state summary)
 *
 * Library store (in memory): GET/PUT /api/library with ETag / If-Match and
 * 409 on a stale rev, GET /api/library/info. Change it under the app with
 *   curl -X PUT localhost:8787/api/library -H 'If-Match: "N"' -d @lib.json
 * or `POST /mock/library-touch` (renames the first scene, as another writer),
 * or `POST /mock/library-wipe` (store erased: empty, rev 0). The bridge's
 * fixed device id is 0123456789ab (MOCK_DEVICE=... to change it).
 * Drive mode: POST /api/drive/csv, /api/drive/start, /api/drive/stop and
 * GET /api/drive, enough for the app's send flow (`l` on stdin = /mock/load).
 * GET /api/drive/csv returns the stored file; POST /api/drive/start?reboot_remote=1
 * plays the Restart remote sequence (bridge down 8 s, drive mode, the remote
 * reloads the CSV, bridge down 4 s, remote open at about 27 s). Behind a hub
 * or with --never-back the remote does not come back (it stays off USB, as on
 * the bench) and nothing is loaded. With {"restart":false} the query is
 * refused (400 bad_option), as the real firmware does; the app asks that first.
 * `usbdev` lines follow the cabling: a hub (class 9) and the remote with
 * parent 1, or the remote alone with parent 0; no remote line while unplugged.
 */
import { createServer, IncomingMessage, ServerResponse } from "node:http";
import * as readline from "node:readline";

// ---------------------------------------------------------------- options

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const opt = (name: string, def: string) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const PORT = Number(opt("--port", process.env.PORT ?? "8787"));
const OLD_FIRMWARE = flag("--old-firmware");
const NO_EVENTS = flag("--no-events");
// The remote holds only its first script (BridgeTest): the app can then tell which one a remote-started run is.
const ONE_SCRIPT = flag("--one-script");
// How the remote is cabled (its `usbdev` line): "hub" (behind a USB hub, the bench setup) or "direct"
// (straight on the bridge's port, parent 0). POST /mock/cable {"cable":"direct"} or `c` changes it.
let cable: "hub" | "direct" = opt("--cable", "hub") === "direct" ? "direct" : "hub";
// After a drive-route remote reboot the remote never comes back (stays off USB): the app's timeout path.
let neverBack = flag("--never-back");
// Drive firmware without ?reboot_remote=1: the query is ignored (only {"restart":false} arms).
const NO_REBOOT_REMOTE = flag("--no-reboot-remote") || OLD_FIRMWARE;
// The old mock behaviour: `paused` in the show line. The real bridge never sends it.
const REPORT_PAUSED = flag("--report-paused");

// ---------------------------------------------------------------- state

let boot = Date.now();
const up = () => Date.now() - boot;

interface MockModule {
  id: number;
  type: string;
  bank: string | null;
  channel: number;
  batt: [number, number];
  signal: number; // dBm without the sign
  ematch: boolean;
  volts: number;
  key: "ARM" | "TEST";
  cont: number[];
  heardAt: number;
}

/** Script state from the remote's last status frame (null: no script started). */
let remoteScript: { started: boolean; running: boolean } | null = null;

const remote = {
  channel: 0,
  mode: "TEST" as "TEST" | "ARMED",
  battery: 9,
  statusAt: Date.now(),
};

function initialModules(): MockModule[] {
  const now = Date.now();
  return [
    { id: 0, type: "36M", bank: "A", channel: 0, batt: [9, 9], signal: 7, ematch: false, volts: 14.8, key: "TEST", cont: [], heardAt: now },
    { id: 1, type: "36M", bank: "B", channel: 1, batt: [9, 9], signal: 8, ematch: false, volts: 14.8, key: "TEST", cont: [], heardAt: now },
    { id: 2, type: "18M", bank: null, channel: 2, batt: [5, 5], signal: 28, ematch: true, volts: 14.8, key: "TEST", cont: [1], heardAt: now },
  ];
}
let modules = initialModules();
if (flag("--armed")) remote.mode = "ARMED";
if (flag("--key-arm")) modules.forEach((m) => (m.key = "ARM"));

/** channel -> fired cues, and the cues of the latest fire on that channel. */
let fired = new Map<number, { fired: Set<number>; last: number[] }>();

const control = {
  accepted: 0,
  refused: 0,
  last: null as null | { cmd: string; result: string; frame: string | null; src: string; at: number },
};

let downUntil = 0;
/** false: the remote is unplugged from the bridge's USB (no remote or module lines). */
let usbOpen = true;

/** A script run (play): clock in ms of run time, excluding pauses. */
interface Show {
  script: number;
  startedAt: number;
  /** Run time already accumulated before `startedAt` (start row, earlier segments). */
  baseMs: number;
  pausedAt: number | null;
  /** Events already fired (by index). */
  done: number;
  /** Held at a STEP event since (ms): the clock stands until {"cmd":"step"}. */
  heldAt: number | null;
  updatedAt: number;
  /** Started with the remote's own trigger button: the bridge did not send the play, so it reports no script number. */
  fromRemote: boolean;
  /** When the run began (for the 0x46 frame count, about 10 a second, paused or not). */
  createdAt: number;
}
let show: Show | null = null;

interface MockScript {
  id: number;
  name: string;
  trigger_channel: number;
  /** Trigger button from the file's header row (1 when not given). */
  button?: number | string;
  events: { time_cs: number; step: boolean; channel: number; cues: number[]; group: number; row: number; desc: string }[];
}

let SCRIPTS: MockScript[] = [
  {
    id: 0,
    name: "BridgeTest",
    trigger_channel: 2,
    events: [
      { time_cs: 0, step: false, channel: 2, cues: [1], group: 0, row: 2, desc: "Opening single" },
      { time_cs: 150, step: false, channel: 2, cues: [2], group: 0, row: 3, desc: "Comet" },
      { time_cs: 325, step: false, channel: 2, cues: [3, 4], group: 0, row: 4, desc: "Pair of mines" },
      { time_cs: 500, step: false, channel: 2, cues: [5], group: 0, row: 5, desc: "Cake" },
      { time_cs: 1250, step: false, channel: 2, cues: [18], group: 0, row: 6, desc: "Finale salute" },
    ],
  },
  // As read from the bench remote (GET /api/scripts on the real bridge, 2026-12-05).
  {
    id: 1,
    name: "Opener",
    trigger_channel: 0,
    button: 2,
    events: [
      { time_cs: 0, step: false, channel: 0, cues: [1], group: 0, row: 2, desc: "Red peony 30mm" },
      { time_cs: 250, step: false, channel: 0, cues: [2], group: 0, row: 3, desc: "Green peony 30mm" },
      { time_cs: 500, step: false, channel: 0, cues: [3], group: 0, row: 4, desc: "Gold willow 50mm" },
      { time_cs: 700, step: false, channel: 0, cues: [4], group: 0, row: 5, desc: "Blue comet" },
      { time_cs: 900, step: false, channel: 1, cues: [1], group: 0, row: 6, desc: "fountain under the comet" },
      { time_cs: 2900, step: false, channel: 0, cues: [6], group: 0, row: 7, desc: "Crackling mine" },
    ],
  },
  {
    id: 2,
    name: "Finale",
    trigger_channel: 0,
    button: 24,
    events: [
      { time_cs: 0, step: false, channel: 0, cues: [3], group: 0, row: 9, desc: "Gold willow 50mm" },
      { time_cs: 150, step: false, channel: 0, cues: [4], group: 0, row: 10, desc: "Blue comet" },
      { time_cs: 150, step: false, channel: 0, cues: [5], group: 0, row: 11, desc: "strobe with the comet" },
      { time_cs: 400, step: false, channel: 2, cues: [1], group: 0, row: 12, desc: "" },
      { time_cs: 2400, step: false, channel: 0, cues: [6], group: 0, row: 13, desc: "Crackling mine" },
      { time_cs: 2450, step: false, channel: 2, cues: [18], group: 0, row: 14, desc: "Salute" },
    ],
  },
  {
    id: 3,
    name: "Stepped",
    trigger_channel: 0,
    button: 3,
    events: [
      { time_cs: 0, step: false, channel: 0, cues: [7], group: 0, row: 16, desc: "Opening comet" },
      { time_cs: 300, step: false, channel: 0, cues: [8], group: 0, row: 17, desc: "Second comet" },
      { time_cs: 0, step: true, channel: 0, cues: [9], group: 0, row: 18, desc: "Big shell on STEP" },
      { time_cs: 0, step: false, channel: 0, cues: [10], group: 0, row: 19, desc: "with the shell" },
      { time_cs: 400, step: false, channel: 0, cues: [11], group: 0, row: 20, desc: "Close" },
    ],
  },
];

if (ONE_SCRIPT) SCRIPTS = SCRIPTS.slice(0, 1);

// ---------------------------------------------------------------- show (script runs)

function showElapsedMs(sh: Show, now = Date.now()): number {
  const stop = sh.pausedAt !== null && sh.heldAt !== null ? Math.min(sh.pausedAt, sh.heldAt) : (sh.pausedAt ?? sh.heldAt ?? now);
  return sh.baseMs + (stop - sh.startedAt);
}

/** The bridge's "fired this session" record: "channel:cue" -> source and when. */
let session = new Map<string, { src: "app" | "remote" | "script"; at: number }>();
let sessionCleared = { why: "boot", at: Date.now() };

function clearSession(why: string) {
  session = new Map();
  sessionCleared = { why, at: Date.now() };
}

function markFired(ch: number, cues: number[], why: string, src: "app" | "remote" | "script" = why.startsWith("script") ? "script" : "app") {
  const armedModule = modules.some((m) => m.channel === ch && m.key === "ARM");
  // The remote records the cues in any mode (verified on 6.1.9); only an armed module actually fires.
  const f = fired.get(ch) ?? { fired: new Set<number>(), last: [] };
  cues.forEach((c) => f.fired.add(c));
  f.last = [...cues];
  fired.set(ch, f);
  for (const c of cues) if (!session.has(`${ch}:${c}`)) session.set(`${ch}:${c}`, { src, at: Date.now() });
  if (remote.mode === "TEST") {
    console.log(`[mock] ${why}: channel ${ch} cues ${cues.join(",")} accepted in TEST: recorded as fired, nothing fires`);
  } else if (armedModule) {
    console.log(`[mock] FIRED channel ${ch} cues ${cues.join(",")} (${why})`);
  } else {
    console.log(`[mock] ${why}: channel ${ch} cues ${cues.join(",")} recorded, nothing fires (no module key in ARM on the channel)`);
  }
}

/** Starts a run of `script` at event index `first` (earlier events count as done; the clock starts at its time). */
function startShow(script: MockScript, first: number, paused: boolean, fromRemote = false) {
  const now = Date.now();
  const at = Math.min(first, script.events.length);
  show = {
    script: script.id,
    startedAt: now,
    baseMs: at > 0 && at < script.events.length ? script.events[at].time_cs * 10 : 0,
    pausedAt: paused ? now : null,
    heldAt: null,
    done: at,
    updatedAt: now,
    fromRemote,
    createdAt: now,
  };
  console.log(
    `[mock] script ${script.id} playing${at > 0 ? ` from event ${at}` : ""}${paused ? " (paused)" : ""}${fromRemote ? " (started at the remote: the show line gives no script number)" : ""}`,
  );
  tickShow(); // an event at the start time fires at once
}

/** As if the operator pressed the script's trigger button on the remote: runs from the start, no script number reported. */
function remotePlay(id: number): boolean {
  const script = SCRIPTS.find((x) => x.id === id);
  if (!script) {
    console.log(`[mock] remote play: no script ${id} on the remote`);
    return false;
  }
  startShow(script, 0, false, true);
  return true;
}

/** Pause (the remote's own button, or 0x69 from the bridge): the clock stands, frames keep coming. */
function pauseShow(why: string): boolean {
  if (!show || show.pausedAt !== null) return false;
  show.pausedAt = Date.now();
  console.log(`[mock] script ${show.script} paused (${why})`);
  return true;
}

/** Resume (the remote's own button, or 0x70). */
function resumeShow(why: string): boolean {
  if (!show || show.pausedAt === null) return false;
  const now = Date.now();
  show.baseMs = showElapsedMs(show, now);
  show.startedAt = now;
  show.pausedAt = null;
  if (show.heldAt !== null) show.heldAt = now;
  console.log(`[mock] script ${show.script} resumed (${why})`);
  return true;
}

/** Fires the events whose time has come; ends the run after the last one. */
function tickShow() {
  if (!show) return;
  const script = SCRIPTS.find((x) => x.id === show!.script);
  if (!script) {
    show = null;
    return;
  }
  const cs = showElapsedMs(show) / 10;
  while (show.done < script.events.length && script.events[show.done].time_cs <= cs) {
    const e = script.events[show.done];
    if (e.step) {
      // The remote waits here for the STEP button.
      if (show.heldAt === null) {
        show.heldAt = Date.now();
        console.log(`[mock] script ${script.id} waiting for STEP`);
      }
      break;
    }
    markFired(e.channel, e.cues, `script ${script.id} event ${show.done}`);
    show.done++;
  }
  show.updatedAt = Date.now();
  if (show.done >= script.events.length) {
    console.log(`[mock] script ${script.id} finished`);
    show = null;
  }
}
setInterval(tickShow, 20);

// ---------------------------------------------------------------- library store and drive mode

const LIBRARY_MAX = 262144;
/** The bridge's fixed id (made up), as in hello, /api/version and /api/library/info. */
const DEVICE_ID = process.env.MOCK_DEVICE ?? "0123456789ab";
let library: Record<string, unknown> = { v: 1, inventory: [], scenes: [], shows: [] };
let libraryRev = 0;
let libraryBytes = JSON.stringify(library).length;

function libraryProblem(v: unknown): string | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return "not an object";
  const o = v as Record<string, unknown>;
  if (o.v !== 1) return "v must be 1";
  for (const k of ["inventory", "scenes", "shows"]) if (!Array.isArray(o[k])) return `${k} must be a list`;
  if (o.modules !== undefined && !Array.isArray(o.modules)) return "modules must be a list";
  const seen = new Set<string>();
  for (const i of o.inventory as Record<string, unknown>[]) {
    const key = `${i?.channel}/${i?.cue}`;
    if (seen.has(key)) return `two inventory entries for channel/cue ${key}`;
    seen.add(key);
  }
  return null;
}

const drive = {
  csv: null as string | null,
  seq: 0,
  armed: false,
  last: null as Record<string, unknown> | null,
};

function csvWarnings(csv: string): string[] {
  const w: string[] = [];
  const lines = csv.split("\r\n");
  if (!csv.endsWith("\r\n")) w.push("no final line ending");
  if (/[^\r]\n/.test(csv)) w.push("LF-only line endings");
  if (/[^\x00-\x7f]/.test(csv)) w.push("non-ASCII bytes");
  const ends = lines.filter((l) => l.trim().toLowerCase() === "end").length;
  if (ends === 0) w.push("no end line");
  if (ends > 1) w.push("more than one end line");
  return w;
}

/** As the remote reads cobra.csv at power-on: header rows start scripts, `end` stops. */
function scriptsFromCsv(csv: string): MockScript[] {
  const out: MockScript[] = [];
  let row = 0;
  for (const raw of csv.split(/\r?\n/)) {
    row++;
    const l = raw.trim();
    if (!l) continue;
    if (l.toLowerCase() === "end") break;
    const f = l.split(",");
    const isEvent = /[:.]/.test(f[0]) || f[0].toUpperCase() === "STEP";
    if (!isEvent) {
      const b = (f[1] ?? "").trim();
      out.push({ id: out.length, name: f[5] ?? "", trigger_channel: Number(f[0] || 0), button: /^\d+$/.test(b) ? Number(b) : b || 1, events: [] });
      continue;
    }
    const s = out[out.length - 1];
    if (!s) continue;
    const parts = f[0].split(":").map(Number);
    const secs = parts.reduce((a, b) => a * 60 + b, 0);
    s.events.push({ time_cs: Math.round(secs * 100), step: false, channel: Number(f[1]), cues: [Number(f[2])], group: 0, row, desc: f[3] ?? "" });
  }
  return out;
}

function mockLoad() {
  if (!drive.armed || !drive.csv) {
    console.log("[mock] load: drive mode not armed or no CSV stored; the remote boots without loading");
    return false;
  }
  SCRIPTS = scriptsFromCsv(drive.csv);
  show = null;
  drive.armed = false;
  drive.last = { t: "drive_last", live: false, session: drive.seq, exit: "host_gone", enumerated: true, mounts: 1, file_read: true };
  console.log(`[mock] the remote loaded ${SCRIPTS.length} script(s) from the drive: ${SCRIPTS.map((x) => x.name).join(", ")}`);
  return true;
}

/** As if the bridge's store was erased (full flash erase): empty document, rev 0. */
function wipeLibrary() {
  library = { v: 1, inventory: [], scenes: [], shows: [] };
  libraryRev = 0;
  libraryBytes = JSON.stringify(library).length;
  console.log("[mock] library store wiped, rev 0");
}

function touchLibrary() {
  const scenes = library.scenes as Record<string, unknown>[];
  if (scenes.length) scenes[0] = { ...scenes[0], name: `${String(scenes[0].name)} (Mac)` };
  else scenes.push({ id: "mac-1", name: "From the Mac", trigger_channel: 0, trigger_button: 5, return_channel: 0, events: [{ t: 0, channel: 2, cue: 1 }] });
  libraryRev++;
  libraryBytes = JSON.stringify(library).length;
  console.log(`[mock] library changed by another writer, rev ${libraryRev}`);
}

// ---------------------------------------------------------------- frames

const frames: { t_ms: number; dir: "rx" | "tx"; hex: string }[] = [];
function logFrame(dir: "rx" | "tx", bytes: number[]) {
  const sum = bytes.reduce((a, b) => (a + b) & 0xff, 0);
  const all = [...bytes, sum];
  frames.push({ t_ms: up(), dir, hex: all.map((b) => b.toString(16).padStart(2, "0")).join("") });
  while (frames.length > 50) frames.shift();
}
const spaced = (hex: string) => hex.match(/../g)?.join(" ") ?? "";

// Background chatter: heartbeat and status replies, like the real log.
setInterval(() => {
  logFrame("rx", [0x30, 0x09, 0x01, 0x01, 0x00, 0x02, 0x00, 0x20]);
  logFrame("tx", [0x66]);
  logFrame("rx", [0x41, 0x10, 0x00, remote.channel, 0x01, 0x00, remote.battery, remote.mode === "ARMED" ? 2 : 1]);
  remote.statusAt = Date.now();
  // The script state as the remote's status frame gives it, as of this frame.
  remoteScript = show ? { started: true, running: show.pausedAt === null } : null;
  // modules report regularly
  for (const m of modules) m.heardAt = Date.now() - Math.floor(Math.random() * 1500);
}, 1000);

// ---------------------------------------------------------------- lines

const line = (o: unknown) => JSON.stringify(o) + "\n";

function statusText(): string {
  const now = Date.now();
  let out = "";
  out += line({
    t: "hello",
    v: 1,
    fw: "cobra_bridge",
    fw_ver: "mock-0.1",
    up_ms: up(),
    read_only: false,
    control: "settings,firing",
    device: DEVICE_ID,
  });
  out += line({
    t: "net",
    sta: "connected",
    ssid: "Home",
    ip: "127.0.0.1",
    rssi: -55,
    bssid: "a4:2b:b0:01:fe:0c",
    channel: 6,
    retries: 0,
    reason: 0,
    hostname: "cobra-bridge",
    mdns: true,
    ap_ssid: "cobra-bridge-MOCK",
  });
  out += line({
    t: "control",
    enabled: true,
    settings: true,
    firing: true,
    auth: "none",
    accepted: control.accepted,
    refused: control.refused,
    last: control.last
      ? {
          cmd: control.last.cmd,
          result: control.last.result,
          frame: control.last.frame,
          src: control.last.src,
          ago_ms: now - control.last.at,
        }
      : null,
  });
  out += line({
    t: "bridge",
    up_ms: up(),
    usb: usbOpen ? "open" : "waiting",
    vid: "2504",
    pid: "0300",
    led: "answering",
    led_words: "green, steady (remote answering, modules listed)",
    opens: 1,
    first_rx_ms: 2350,
    rx: frames.filter((f) => f.dir === "rx").length,
    tx: frames.filter((f) => f.dir === "tx").length,
    junk: 0,
    last_rx_ago_ms: 300,
    refused: 0,
    tx_err: 0,
    watchdog: 0,
    modules: usbOpen ? modules.length : 0,
    stale: usbOpen ? modules.filter((m) => now - m.heardAt > 30000).length : 0,
    open_err: null,
  });
  const shown = usbOpen ? modules : [];
  if (usbOpen) out += line({
    t: "remote",
    type: 1,
    type_name: "18R2",
    fw: "6.1.9r",
    channel: remote.channel,
    mode: remote.mode,
    // During a run: 50 running, 18 paused, as seen on 6.1.9 (2026-12-18); the status_hex there is the captured one.
    mode_raw: remoteScript ? (remoteScript.running ? 50 : 18) : remote.mode === "ARMED" ? 2 : 1,
    battery: remote.battery,
    status_hex: remoteScript
      ? remoteScript.running
        ? "00 00 00 00 08 01 03 97"
        : "00 00 00 00 09 01 01 76"
      : `00 00 00 00 0${remote.mode === "ARMED" ? 2 : 1} 00 65 c3`,
    status_age_ms: now - remote.statusAt,
    hb: { device: 0, module: 2, fired: 0, extra: 32 },
    script: remoteScript
      ? { started: remoteScript.started, running: remoteScript.running, awaiting_timecode: false, awaiting_deadman: false, alt1: null, alt2: null, event_index: null }
      : { started: false, running: false, awaiting_timecode: false, awaiting_deadman: false, alt1: null, alt2: null, event_index: null },
  });
  for (const m of shown) {
    out += line({
      t: "module",
      id: m.id,
      type: m.type,
      bank: m.bank,
      channel: m.channel,
      batt: m.batt,
      signal_dbm: -m.signal,
      igniter: m.ematch ? "eMatch" : "clip-on",
      volts: m.volts,
      key: m.key,
      armed: m.key === "ARM" && remote.mode === "ARMED",
      cont: m.cont,
      heard_ms: now - m.heardAt,
      stale: now - m.heardAt > 30000,
    });
  }
  out += line({ t: "modules_end", n: shown.length, ids: shown.map((m) => m.id) });
  // The USB bus as cabled (--cable / POST /mock/cable): the hub stays listed with the remote off it.
  if (cable === "hub")
    out += line({
      t: "usbdev",
      addr: 1,
      vid: "1A40",
      pid: "0101",
      class: 9,
      speed: "full",
      parent: 0,
      port: 1,
      ifaces: [9],
      n_if: 1,
      mfr: "",
      product: "USB 2.0 Hub",
      cobra: false,
    });
  if (usbOpen)
    out += line({
      t: "usbdev",
      addr: cable === "hub" ? 2 : 1,
      vid: "2504",
      pid: "0300",
      class: 2,
      speed: "full",
      parent: cable === "hub" ? 1 : 0,
      port: cable === "hub" ? 4 : 0,
      ifaces: [2, 10],
      n_if: 2,
      mfr: "COBRA FIRING SYSTEMS",
      product: "COBRA 18R2",
      cobra: true,
    });
  if (!OLD_FIRMWARE) {
    // As the firmware's `show` line. No `paused` (the real bridge has none) unless --report-paused.
    // While paused the 0x46 frames keep coming: count rises, age_ms stays small, elapsed_cs stands.
    const count = show ? Math.floor((now - show.createdAt) / 100) + 1 : 0;
    // The latest frame's time: elapsed moves in frame steps, as on the remote.
    const frameAt = show ? Math.max(show.startedAt, show.createdAt + (count - 1) * 100) : now;
    out += line(
      show
        ? {
            t: "show",
            running: true,
            // As the real bridge: the script number is known only when the bridge sent the play.
            script: show.fromRemote ? null : show.script,
            elapsed_cs: Math.floor(showElapsedMs(show, frameAt) / 10),
            next_event: show.done,
            age_ms: now - frameAt,
            count,
            ...(REPORT_PAUSED ? { paused: show.pausedAt !== null } : {}),
          }
        : { t: "show", running: false, script: null, elapsed_cs: 0, next_event: null, age_ms: 0, count, ...(REPORT_PAUSED ? { paused: false } : {}) },
    );
    const channels = [...new Set(shown.map((m) => m.channel))].sort((a, b) => a - b);
    for (const c of channels) {
      const f = fired.get(c);
      out += line({ t: "fired", channel: c, fired: f ? [...f.fired].sort((a, b) => a - b) : [], last: f?.last ?? [] });
    }
    const byCh = new Map<number, { cue: number; src: string; at: number }[]>();
    for (const [k, v] of session) {
      const [ch, cue] = k.split(":").map(Number);
      byCh.set(ch, [...(byCh.get(ch) ?? []), { cue, ...v }]);
    }
    out += line({ t: "fired_session", channels: byCh.size, cues: session.size, refused: 0, cleared: sessionCleared.why, cleared_ago_ms: now - sessionCleared.at });
    for (const ch of [...byCh.keys()].sort((a, b) => a - b)) {
      const list = byCh.get(ch)!.sort((a, b) => a.cue - b.cue);
      const of = (src: string) => list.filter((x) => x.src === src).map((x) => x.cue);
      out += line({ t: "fired_cues", channel: ch, cues: list.map((x) => x.cue), ago_ms: list.map((x) => now - x.at), app: of("app"), remote: of("remote"), script: of("script"), pending: [], read_ms: 1200 });
    }
  }
  out += "not json, ignored by a defensive parser\n";
  out += line({ t: "future_line_type", x: 1 });
  return out;
}

function scriptsText(): string {
  let out = "";
  for (const s of SCRIPTS) {
    const length_cs = s.events.length ? s.events[s.events.length - 1].time_cs : 0;
    // Field names as in the firmware work in progress (firmware/main/ble_json.c blej_script/blej_event).
    out += line({
      t: "script",
      id: s.id,
      name: s.name,
      trigger_channel: s.trigger_channel,
      button: s.button ?? 1,
      button2_raw: -1,
      events: s.events.length,
      length_cs,
      step: s.events.some((e) => e.step),
      timecode: 0,
      stored: s.events.length,
      events_truncated: false,
      groups: [],
    });
    if (!NO_EVENTS)
      s.events.forEach((e, index) => {
        out += line({ t: "event", script: s.id, index, ...e });
      });
  }
  out += line({ t: "scripts_end", n: SCRIPTS.length, truncated: false, reading: false, end: null });
  return out;
}

function framesText(): string {
  return (
    frames.map((f) => line({ t: "frame", t_ms: f.t_ms, dir: f.dir, len: f.hex.length / 2, hex: f.hex, cut: false })).join("") +
    line({ t: "frames_end", n: frames.length })
  );
}

// ---------------------------------------------------------------- control

const KEYS: Record<string, string[]> = {
  flash: ["module", "on"],
  remote_channel: ["channel"],
  module_channel: ["module", "channel", "bank"],
  module_mode: ["module", "ematch", "volts"],
  mode: ["mode"],
  fire: ["channel", "cues"],
  stop: [],
  fire_disable: ["on"],
  refresh: [],
  // being added to the firmware now; accepted here so the app can be tried
  play: ["script", "row", "paused"],
  play_legacy: ["script", "paused"],
  pause: [],
  resume: [],
  step: [],
  fired: ["channel"],
  fired_walk: [],
  scripts: [],
  reboot_remote: [],
  clear_scripts: ["confirm"],
};
const VOLTS = ["9", "12", "14.8", "18", "24"];

type Reply = { status: number; body: Record<string, unknown> };

function refuse(status: number, error: string, detail: string, cmd: unknown): Reply {
  control.refused++;
  return { status, body: { ok: false, error, detail, cmd: typeof cmd === "string" ? cmd : null } };
}

function sent(cmd: string, describe: string, bytes: number[], src: string, extra: Record<string, unknown> = {}): Reply {
  logFrame("tx", bytes);
  const frame = spaced(frames[frames.length - 1].hex);
  control.accepted++;
  control.last = { cmd: describe, result: "sent 1x", frame, src, at: Date.now() };
  return { status: 200, body: { ok: true, result: "sent", detail: null, cmd, frame, sends: 1, ...extra } };
}

const isInt = (v: unknown, lo: number, hi: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;

function handleControl(raw: string, src: string): Reply {
  let req: unknown;
  try {
    req = JSON.parse(raw);
  } catch {
    return refuse(400, "bad_json", "not one flat JSON object", null);
  }
  if (typeof req !== "object" || req === null || Array.isArray(req)) return refuse(400, "bad_json", "not an object", null);
  const r = req as Record<string, unknown>;
  const cmd = r.cmd;
  if (typeof cmd !== "string") return refuse(400, "missing_field", "cmd is missing", null);
  const keys = KEYS[cmd];
  if (!keys) return refuse(400, "unknown_cmd", `unknown command ${cmd}`, cmd);
  if (OLD_FIRMWARE && ["play", "play_legacy", "pause", "resume", "step", "fired", "fired_walk", "scripts", "reboot_remote", "clear_scripts"].includes(cmd)) {
    return refuse(400, "unknown_cmd", `unknown command ${cmd}`, cmd);
  }
  for (const k of Object.keys(r)) if (k !== "cmd" && !keys.includes(k)) return refuse(400, "unknown_key", `key ${k}`, cmd);
  for (const k of keys) if (!(k in r)) return refuse(400, "missing_field", `${k} is missing`, cmd);
  if (!usbOpen) return refuse(503, "usb_not_open", "the remote is not connected to the bridge", cmd);

  switch (cmd) {
    case "fire": {
      if (!isInt(r.channel, 0, 199)) return refuse(400, "out_of_range", "channel 0-199", cmd);
      const cues = r.cues;
      if (!Array.isArray(cues) || cues.length === 0 || !cues.every((c) => isInt(c, 1, 18))) {
        return refuse(400, "out_of_range", "cues 1-18 (at least one)", cmd);
      }
      const ch = r.channel;
      const mask = (cues as number[]).reduce((m, c) => m | (1 << (c - 1)), 0);
      const reply = sent(cmd, `fire channel ${ch} cues ${cues.join(",")}`, [0x67, ch >> 8, ch & 0xff, mask & 0xff, (mask >> 8) & 0xff, (mask >> 16) & 0xff], src);
      markFired(ch, cues as number[], "fire");
      return reply;
    }
    case "reboot_remote": {
      const reply = sent(cmd, "reboot remote", [0x24], src);
      setTimeout(() => {
        setUsb(false);
        fired = new Map();
        clearSession("reboot_remote");
      }, 500);
      setTimeout(() => {
        setUsb(true);
        clearSession("remote reconnected");
      }, 13500);
      return reply;
    }
    case "stop":
      if (show) console.log(`[mock] script ${show.script} stopped`);
      show = null;
      return sent(cmd, "stop", [0x71], src);
    case "clear_scripts": {
      if (r.confirm !== "erase") return refuse(400, "bad_value", 'clear_scripts erases every script on the remote: send "confirm":"erase"', cmd);
      SCRIPTS = [];
      return sent(cmd, "CLEAR ALL SCRIPTS", [0x77], src);
    }
    case "refresh":
      return sent(cmd, "module refresh", [0x63], src);
    case "remote_channel": {
      if (!isInt(r.channel, 0, 199)) return refuse(400, "out_of_range", "channel 0-199", cmd);
      const ch = r.channel;
      setTimeout(() => (remote.channel = ch), 300);
      return sent(cmd, `remote channel ${ch}`, [0x23, ch >> 8, ch & 0xff], src);
    }
    case "module_mode": {
      if (!isInt(r.module, 0, 65533)) return refuse(400, "out_of_range", "module 0-65533", cmd);
      if (typeof r.ematch !== "boolean") return refuse(400, "wrong_type", "ematch is a boolean", cmd);
      if (typeof r.volts !== "string") return refuse(400, "wrong_type", "volts is a string", cmd);
      if (!VOLTS.includes(r.volts)) return refuse(400, "out_of_range", "volts 9/12/14.8/18/24", cmd);
      const id = r.module;
      const ematch = r.ematch;
      const volts = Number(r.volts);
      const m = modules.find((x) => x.id === id);
      const parent = m?.bank && m.bank !== "A" ? modules.find((x) => x.type === m.type && x.bank === "A") : undefined;
      const address = parent ? parent.id : id;
      setTimeout(() => {
        const target = modules.find((x) => x.id === id);
        if (!target) return;
        target.ematch = ematch;
        target.volts = volts;
        // batteries read relative to the voltage setting (verified.md)
        const level = volts >= 14.8 ? 5 : 9;
        target.batt = [level, level];
        console.log(`[mock] module ${id} now ${ematch ? "eMatch" : "clip-on"} ${volts} V`);
      }, 2000);
      return sent(cmd, `module ${id} mode ${ematch ? "ematch" : "clip"} ${r.volts} V`, [0x27, address >> 8, address & 0xff, VOLTS.indexOf(r.volts) + (ematch ? 8 : 0)], src, {
        module: id,
        address,
        address_rule: m ? (parent ? "parent" : "own") : "not_in_table",
      });
    }
    case "mode": {
      if (r.mode !== "test" && r.mode !== "arm") return refuse(400, "out_of_range", "mode test/arm", cmd);
      // The real remote ignores arm over USB (verified.md); test is honoured.
      if (r.mode === "test") remote.mode = "TEST";
      return sent(cmd, `mode ${r.mode === "arm" ? "ARM" : "TEST"}`, [r.mode === "arm" ? 0x22 : 0x21], src);
    }
    case "play_legacy": {
      // 0x68: a start from the beginning, the first event at time 0.
      if (!isInt(r.script, 0, 99)) return refuse(400, "out_of_range", "script 0-99", cmd);
      if (typeof r.paused !== "boolean") return refuse(400, "wrong_type", "paused is a boolean", cmd);
      const script = SCRIPTS.find((x) => x.id === r.script);
      if (script) startShow(script, 0, r.paused);
      return sent(cmd, `play script ${r.script}`, [0x68, r.script, r.paused ? 1 : 0], src);
    }
    case "play": {
      // 0x78 "play from row": as the remote did on 6.1.9 with row 0, the event at the row is skipped and
      // the run starts at the next one, fired at once (the clock starts at its time).
      if (!isInt(r.script, 0, 99) || !isInt(r.row, 0, 65535)) return refuse(400, "out_of_range", "script 0-99, row", cmd);
      if (typeof r.paused !== "boolean") return refuse(400, "wrong_type", "paused is a boolean", cmd);
      const script = SCRIPTS.find((x) => x.id === r.script);
      if (script) startShow(script, (r.row as number) + 1, r.paused);
      return sent(cmd, `play script ${r.script} row ${r.row}`, [0x78, r.script, r.paused ? 1 : 0, r.row >> 8, r.row & 0xff, 0], src);
    }
    case "pause":
      pauseShow("pause command");
      return sent(cmd, "pause", [0x69], src);
    case "resume":
      resumeShow("resume command");
      return sent(cmd, "resume", [0x70], src);
    case "step":
      if (show && show.heldAt !== null) {
        // Fire the STEP event; times after it restart from zero.
        const script = SCRIPTS.find((x) => x.id === show!.script);
        const e = script?.events[show.done];
        if (script && e) markFired(e.channel, e.cues, `script ${script.id} event ${show.done} (STEP)`);
        show.done++;
        show.baseMs = 0;
        show.startedAt = Date.now();
        show.heldAt = null;
      }
      return sent(cmd, "step", [0x64], src);
    default:
      return sent(cmd, cmd, [0x00], src);
  }
}

// ---------------------------------------------------------------- mock controls

function setArmed(armed: boolean) {
  remote.mode = armed ? "ARMED" : "TEST";
  console.log(`[mock] remote ${remote.mode}`);
}
function setKey(id: number, key: "ARM" | "TEST") {
  const m = modules.find((x) => x.id === id);
  if (m) m.key = key;
  console.log(`[mock] module ${id} key ${key}`);
}
function setUsb(open: boolean) {
  usbOpen = open;
  if (!open) show = null;
  console.log(`[mock] remote ${open ? "plugged in" : "unplugged"}`);
}
function setCable(c: "hub" | "direct") {
  cable = c;
  console.log(`[mock] remote cabled ${c === "direct" ? "straight to the bridge" : "behind the hub"}`);
}
function resetMock() {
  modules = initialModules();
  fired = new Map();
  clearSession("boot");
  remote.mode = "TEST";
  remote.channel = 0;
  show = null;
  usbOpen = true;
  console.log("[mock] reset");
}

// ---------------------------------------------------------------- server

function readBody(req: IncomingMessage, limit = 4096): Promise<string> {
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (c: Buffer) => {
      data += c.toString("utf8");
      if (data.length > limit) req.destroy();
    });
    req.on("end", () => resolve(data));
  });
}

function send(res: ServerResponse, status: number, body: string, type: string, headers: Record<string, string> = {}) {
  res.writeHead(status, {
    ...headers,
    "Access-Control-Expose-Headers": "ETag",
    "Content-Type": type,
    "Cache-Control": "no-store",
    // Lets the web build of the app (expo start --web) talk to the mock from a browser.
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "*",
    "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
  });
  res.end(body);
}

const server = createServer(async (req, res) => {
  if (req.method === "OPTIONS") return send(res, 204, "", "text/plain");
  const url = new URL(req.url ?? "/", "http://localhost");
  const path = url.pathname;
  const src = req.socket.remoteAddress ?? "?";

  if (!path.startsWith("/mock") && Date.now() < downUntil) {
    // Out of range: never answer (the app's timeout handles it).
    setTimeout(() => res.destroy(), 20000);
    return;
  }

  if (req.method === "GET" && path === "/api/status") return send(res, 200, statusText(), "application/x-ndjson");
  if (req.method === "GET" && path === "/api/frames") return send(res, 200, framesText(), "application/x-ndjson");
  if (req.method === "GET" && path === "/api/scripts") {
    if (OLD_FIRMWARE) return send(res, 404, "Not found", "text/plain");
    return send(res, 200, scriptsText(), "application/x-ndjson");
  }
  if (req.method === "GET" && path === "/api/version") {
    return send(
      res,
      200,
      JSON.stringify({
        project: "cobra_bridge",
        device: DEVICE_ID,
        version: "mock-0.1+20261204.120000",
        build_time: "2026-12-04T12:00:00Z",
        idf: "v5.5",
        partition: "ota_0",
        state: "valid",
        pending_verify: false,
        verified: true,
        rolled_back_from: null,
        key: "0000000000000000",
        up_ms: up(),
      }),
      "application/json",
    );
  }
  if (req.method === "POST" && path === "/api/restart") {
    console.log("[mock] restart: down for 3 s");
    setTimeout(() => send(res, 200, JSON.stringify({ ok: true, result: "restarting", detail: null }), "application/json"), 100);
    setTimeout(() => {
      downUntil = Date.now() + 3000;
      boot = Date.now() + 3000;
      show = null;
      fired = new Map();
      clearSession("boot");
    }, 200);
    return;
  }
  if (req.method === "POST" && path === "/api/control/send") {
    const body = await readBody(req);
    const reply = handleControl(body, src);
    console.log(`[mock] control ${body} -> ${reply.status} ${JSON.stringify(reply.body)}`);
    // A little latency, like the USB task round trip.
    setTimeout(() => send(res, reply.status, JSON.stringify(reply.body), "application/json"), 150);
    return;
  }

  // library store
  if (req.method === "GET" && path === "/api/library") {
    return send(res, 200, JSON.stringify(library), "application/json", { ETag: `"${libraryRev}"` });
  }
  if (req.method === "GET" && path === "/api/library/info") {
    return send(res, 200, JSON.stringify({ rev: libraryRev, bytes: libraryBytes, max_bytes: LIBRARY_MAX, device: DEVICE_ID }), "application/json");
  }
  if (req.method === "PUT" && path === "/api/library") {
    const body = await readBody(req, LIBRARY_MAX + 1024);
    const m = /"?(\d+)"?/.exec(String(req.headers["if-match"] ?? ""));
    const json = (status: number, o: unknown) => send(res, status, JSON.stringify(o), "application/json", { ETag: `"${libraryRev}"` });
    if (!m || Number(m[1]) !== libraryRev) {
      console.log(`[mock] library PUT refused: If-Match ${req.headers["if-match"]} but rev is ${libraryRev}`);
      return json(409, { ok: false, error: "conflict", rev: libraryRev });
    }
    if (Buffer.byteLength(body) > LIBRARY_MAX) return json(413, { ok: false, error: "too_large", max_bytes: LIBRARY_MAX });
    let doc: unknown;
    try {
      doc = JSON.parse(body);
    } catch {
      return json(400, { ok: false, error: "bad_json" });
    }
    const problem = libraryProblem(doc);
    if (problem) return json(400, { ok: false, error: "bad_document", detail: problem });
    library = doc as Record<string, unknown>;
    libraryRev++;
    libraryBytes = Buffer.byteLength(body);
    console.log(`[mock] library saved, rev ${libraryRev}, ${libraryBytes} bytes`);
    return send(res, 200, JSON.stringify({ ok: true, rev: libraryRev }), "application/json", { ETag: `"${libraryRev}"` });
  }

  // drive mode (enough for the send flow)
  if (req.method === "POST" && path === "/api/drive/csv") {
    const csv = await readBody(req, 258048);
    if (!csv) return send(res, 400, JSON.stringify({ ok: false, error: "empty" }), "application/json");
    drive.csv = csv;
    drive.seq++;
    const warnings = csvWarnings(csv);
    console.log(`[mock] drive: CSV stored, ${csv.length} bytes${warnings.length ? `, warnings: ${warnings.join("; ")}` : ""}`);
    return send(
      res,
      200,
      JSON.stringify({ ok: true, bytes: Buffer.byteLength(csv), crc: "00000000", seq: drive.seq, slot: "ota_1", lines: csv.split("\r\n").length - 1, end_line: true, warnings }),
      "application/json",
    );
  }
  if (req.method === "POST" && path === "/api/drive/start") {
    let opts: Record<string, unknown> = {};
    try {
      opts = JSON.parse((await readBody(req)) || "{}");
    } catch {
      return send(res, 400, JSON.stringify({ ok: false, error: "bad_json" }), "application/json");
    }
    const rebootRemote = !NO_REBOOT_REMOTE && url.searchParams.get("reboot_remote") === "1";
    // As drive.c: checked before anything is stored (the app asks this to learn the firmware can do it).
    if (rebootRemote && opts.restart === false)
      return send(res, 400, JSON.stringify({ ok: false, error: "bad_option", detail: "reboot_remote needs a restart" }), "application/json");
    if (!drive.csv) return send(res, 409, JSON.stringify({ ok: false, error: "no_csv", detail: "upload a CSV first" }), "application/json");
    const cfg = { layout: "fat32_mbr", size_mb: 64, cluster: 512, names: "lfn", readonly: false, timeout_s: 300, leave_when_done: true, done_grace_s: 5, wifi_delay_s: 0, exit: "hard" };
    if (opts.restart !== false && rebootRemote) {
      // Restart remote, the drive way: 0x24, the bridge restarts into drive mode (down 8 s, then up with
      // the remote off USB), the remote reloads the CSV, the bridge restarts back (down 4 s) and opens it.
      // Behind a hub (or with --never-back) the remote stays off USB, as seen on the bench: nothing is loaded.
      const csv = drive.csv;
      const comesBack = cable === "direct" && !neverBack;
      drive.armed = false; // the arm record is taken at the restart
      console.log(
        `[mock] drive start with reboot_remote: 0x24, restarting into drive mode${comesBack ? "" : ` (the remote will NOT come back: ${cable === "hub" ? "behind a hub" : "--never-back"}; POST /mock/usb to plug it back)`}`,
      );
      setTimeout(() => {
        setUsb(false);
        downUntil = Date.now() + 8000;
        boot = Date.now() + 8000;
        fired = new Map();
        clearSession("boot");
      }, 200);
      setTimeout(() => {
        if (comesBack) {
          SCRIPTS = scriptsFromCsv(csv);
          drive.last = { t: "drive_last", live: false, session: drive.seq, exit: "host_gone", enumerated: true, mounts: 1, file_read: true };
          console.log(`[mock] the remote reloaded ${SCRIPTS.length} script(s); bridge restarting back into bridge mode`);
        } else {
          drive.last = { t: "drive_last", live: false, session: drive.seq, exit: "timeout", enumerated: false, mounts: 0, file_read: false };
          console.log("[mock] no USB host came: the drive timed out (mock: after 14 s); bridge restarting back into bridge mode");
        }
        downUntil = Date.now() + 4000;
        boot = Date.now() + 4000;
      }, 22000);
      if (comesBack) setTimeout(() => setUsb(true), 27000);
      return send(
        res,
        200,
        JSON.stringify({ ok: true, armed: true, restarting: true, reboot_remote: true, cfg, csv_bytes: Buffer.byteLength(csv) }),
        "application/json",
      );
    }
    if (opts.restart !== false) {
      return send(res, 400, JSON.stringify({ ok: false, error: "mock_only_arm", detail: 'the mock only supports {"restart":false}' }), "application/json");
    }
    drive.armed = true;
    console.log("[mock] drive mode armed for the next power-up (POST /mock/load or `l` to simulate the remote loading it)");
    const reply: Record<string, unknown> = { ok: true, armed: true, restarting: false, cfg, csv_bytes: Buffer.byteLength(drive.csv) };
    if (!NO_REBOOT_REMOTE) reply.reboot_remote = false;
    return send(res, 200, JSON.stringify(reply), "application/json");
  }
  if (req.method === "GET" && path === "/api/drive/csv") {
    if (!drive.csv) return send(res, 404, JSON.stringify({ ok: false, error: "no_csv" }), "application/json");
    return send(res, 200, drive.csv, "text/csv");
  }
  if (req.method === "POST" && path === "/api/drive/stop") {
    drive.armed = false;
    console.log("[mock] drive arm cleared");
    return send(res, 200, JSON.stringify({ ok: true, disarmed: true }), "application/json");
  }
  if (req.method === "GET" && path === "/api/drive") {
    const lines = [
      { t: "drive", mode: "normal", armed: drive.armed, arm: drive.armed ? { restart: false } : null, csv: drive.csv ? { bytes: Buffer.byteLength(drive.csv), crc: "00000000", seq: drive.seq, slot: "ota_1" } : null, csv_max: 258048 },
      drive.last ?? { t: "drive_last", live: false, session: 0, exit: null, enumerated: false, mounts: 0, file_read: false },
    ];
    return send(res, 200, lines.map((l) => JSON.stringify(l)).join("\n") + "\n", "application/x-ndjson");
  }

  // mock-only controls
  if (path === "/mock" && req.method === "GET") {
    return send(
      res,
      200,
      JSON.stringify({ remote, usbOpen, cable, neverBack, modules: modules.map((m) => ({ id: m.id, key: m.key, channel: m.channel })), show, downUntil }),
      "application/json",
    );
  }
  if (path.startsWith("/mock/") && req.method === "POST") {
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse((await readBody(req)) || "{}");
    } catch {
      return send(res, 400, '{"ok":false}', "application/json");
    }
    if (path === "/mock/arm") setArmed(body.armed !== false);
    else if (path === "/mock/key") setKey(Number(body.module ?? 2), body.key === "TEST" ? "TEST" : "ARM");
    else if (path === "/mock/usb") setUsb(body.open !== false);
    else if (path === "/mock/cable") setCable(body.cable === "direct" ? "direct" : "hub");
    else if (path === "/mock/never-back") {
      neverBack = body.on !== false;
      console.log(`[mock] after a drive-route reboot the remote ${neverBack ? "never comes back" : "comes back"}`);
    }
    else if (path === "/mock/down") downUntil = Date.now() + Number(body.seconds ?? 10) * 1000;
    else if (path === "/mock/reset") resetMock();
    else if (path === "/mock/load") {
      if (!mockLoad()) return send(res, 409, '{"ok":false,"error":"not_armed"}', "application/json");
    } else if (path === "/mock/library-touch") touchLibrary();
    else if (path === "/mock/library-wipe") wipeLibrary();
    else if (path === "/mock/remote-pause") {
      if (!pauseShow("at the remote")) return send(res, 409, '{"ok":false,"error":"not_running"}', "application/json");
    } else if (path === "/mock/remote-resume") {
      if (!resumeShow("at the remote")) return send(res, 409, '{"ok":false,"error":"not_paused"}', "application/json");
    } else if (path === "/mock/remote-play") {
      if (!remotePlay(Number(body.script ?? SCRIPTS[0]?.id ?? 0))) return send(res, 404, '{"ok":false,"error":"no_such_script"}', "application/json");
    }
    else return send(res, 404, '{"ok":false}', "application/json");
    return send(res, 200, '{"ok":true}', "application/json");
  }
  send(res, 404, "Not found", "text/plain");
});

server.listen(PORT, () => {
  console.log(`Mock Cobra bridge on http://localhost:${PORT}${OLD_FIRMWARE ? " (old firmware: no scripts, no fired lines)" : ""}`);
  console.log(`Remote cabled ${cable === "direct" ? "straight to the bridge" : "behind a hub"}${neverBack ? "; after a reboot it never comes back" : ""}${NO_REBOOT_REMOTE ? "; drive start ignores ?reboot_remote=1" : ""}`);
  console.log("Keys: a = toggle ARMED, k = toggle 18M key, u = unplug/replug remote, c = cable hub/direct, d = drop for 10 s, r = reset, p = play the first script from the remote's own button, z / x = pause / resume at the remote, l = remote loads the drive CSV, w = wipe the library store, q = quit");
});

if (process.stdin.isTTY) {
  const rl = readline.createInterface({ input: process.stdin });
  rl.on("line", (l) => {
    const k = l.trim();
    if (k === "a") setArmed(remote.mode !== "ARMED");
    else if (k === "u") setUsb(!usbOpen);
    else if (k === "c") setCable(cable === "hub" ? "direct" : "hub");
    else if (k === "k") setKey(2, modules.find((m) => m.id === 2)?.key === "ARM" ? "TEST" : "ARM");
    else if (k === "d") {
      downUntil = Date.now() + 10000;
      console.log("[mock] down for 10 s");
    } else if (k === "r") resetMock();
    else if (k === "l") mockLoad();
    else if (k === "w") wipeLibrary();
    else if (k === "p") remotePlay(SCRIPTS[0]?.id ?? 0);
    else if (k === "z") pauseShow("at the remote");
    else if (k === "x") resumeShow("at the remote");
    else if (k === "q") process.exit(0);
  });
}
