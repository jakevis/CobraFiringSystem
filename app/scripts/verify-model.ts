/**
 * Unit checks for the parts that decide what the app shows and sends.
 * No device or bridge needed. Run with:  npm test
 *
 * Status lines below are real output of firmware/main/ble_json.c (copied from
 * firmware/README.md) plus the newer `fired`, `script` and `event` lines.
 */
import {
  CommandError,
  describeCommand,
  encodeCommand,
  fireCommand,
  moduleModeCommand,
  playCommand,
  playFromRowCommand,
  remoteChannelCommand,
  stopCommand,
} from "../src/api/commands";
import { controlReplyFrom, HttpTransport } from "../src/api/httpTransport";
import { LineAssembler, parseNdjson } from "../src/api/ndjson";
import { eventPhase, formatScriptTime, scriptLengthCs, scriptsFromText, showView } from "../src/api/scripts";
import {
  cueState,
  channelContinuity,
  firedDetails,
  firedOnChannel,
  lastFiredOnChannel,
  moduleChannels,
  parseStatus,
  statusFromMessages,
  voltsOption,
} from "../src/api/status";
import { baseUrlFor, fallbackAddress, isNameAddress, splitBase, usableIp } from "../src/lib/address";
import { bridgeReducer, flashingCues, FLASH_MS, initialBridgeState } from "../src/lib/bridgeState";
import { HoldTracker, insideBounds } from "../src/lib/hold";
import { checkRestart, csvScripts } from "../src/lib/remoteRestart";
import { canFire, remoteGate, showControlsGate, STALE_MS } from "../src/lib/safety";

let pass = 0;
let fail = 0;
function check(name: string, actual: unknown, expected: unknown): void {
  if (JSON.stringify(actual) === JSON.stringify(expected)) pass++;
  else {
    fail++;
    console.log(`FAIL ${name}: got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`);
  }
}
function throws(name: string, fn: () => unknown): void {
  try {
    fn();
    fail++;
    console.log(`FAIL ${name}: did not throw`);
  } catch (e) {
    if (e instanceof CommandError) pass++;
    else {
      fail++;
      console.log(`FAIL ${name}: threw ${String(e)}`);
    }
  }
}

// ---------------------------------------------------------------- fixtures

const HELLO = `{"t":"hello","v":1,"fw":"cobra_bridge","fw_ver":"d8d8ed6-dirty","up_ms":1530900,"read_only":false,"control":"settings,firing"}`;
const BRIDGE = `{"t":"bridge","up_ms":1530900,"usb":"open","vid":"2504","pid":"0300","led":"modules_stale","led_words":"green","opens":2,"first_rx_ms":2350,"rx":1534,"tx":41,"junk":0,"last_rx_ago_ms":900,"refused":0,"tx_err":0,"watchdog":1,"modules":2,"stale":1,"open_err":"ESP_ERR_NOT_FOUND","open_err_ago_ms":130900}`;
const REMOTE_TEST = `{"t":"remote","type":1,"type_name":"18R2","fw":"6.1.9r","channel":0,"mode":"TEST","mode_raw":1,"battery":9,"status_hex":"00 00 00 00 01 00 65 c3","status_age_ms":400,"hb":{"device":0,"module":2,"fired":0,"extra":32}}`;
const CONTROL = `{"t":"control","enabled":true,"settings":true,"firing":true,"auth":"none","accepted":2,"refused":1,"last":{"cmd":"fire channel 5 cues 1,18","result":"sent 1x","frame":"67 00 05 01 00 02 6f","src":"192.168.1.20","ago_ms":30000}}`;
const MOD0 = `{"t":"module","id":0,"type":"36M","bank":"A","channel":0,"batt":[9,9],"signal_dbm":-7,"igniter":"clip-on","volts":14.8,"key":"TEST","armed":false,"cont":[2,18],"heard_ms":3099,"stale":false}`;
const MOD2 = `{"t":"module","id":2,"type":"18M","bank":null,"channel":2,"batt":[8,8],"signal_dbm":-22,"igniter":"eMatch","volts":9.0,"key":"TEST","armed":false,"cont":[1],"heard_ms":4100,"stale":false}`;
const MOD9_DROPPED = `{"t":"module","id":9,"type":"18M","bank":null,"channel":7,"batt":[8,8],"signal_dbm":-22,"igniter":"eMatch","volts":9.0,"key":"ARM","armed":false,"cont":[],"heard_ms":100,"stale":false}`;
const END = `{"t":"modules_end","n":2,"ids":[0,2]}`;
const FIRED = `{"t":"fired","channel":2,"fired":[1,18],"last":[1]}`;

const statusLines = (remote = REMOTE_TEST, extra: string[] = []) =>
  [HELLO, `{"t":"net","sta":"connected"}`, CONTROL, BRIDGE, remote, MOD0, MOD2, MOD9_DROPPED, END, ...extra].join("\n");

// ---------------------------------------------------------------- NDJSON

{
  const r = parseNdjson(
    [
      HELLO,
      "",
      "   ",
      "not json",
      "[1,2,3]",
      `{"no_t":1}`,
      `{"t":"brand_new_type","x":1}`,
      `{"t":"module","type":"18M"}`, // no id: unusable
      `{"t":"remote","mode":"SOMETHING","channel":"5","battery":9}\r`,
      MOD0,
    ].join("\n"),
  );
  check("ndjson message count", r.messages.length, 3);
  check("ndjson bad lines", r.badLines, 3);
  check("ndjson unknown lines", r.unknownLines, 2);
  const remote = r.messages.find((m) => m.t === "remote");
  check("ndjson odd mode -> null", remote && remote.t === "remote" ? remote.mode : "x", null);
  check("ndjson string channel -> null", remote && remote.t === "remote" ? remote.channel : "x", null);
  check("ndjson CRLF tolerated", remote && remote.t === "remote" ? remote.battery : "x", 9);
  const mod = r.messages.find((m) => m.t === "module");
  check("module signal kept negative", mod && mod.t === "module" ? mod.signal_dbm : null, -7);
  check("module cont", mod && mod.t === "module" ? mod.cont : null, [2, 18]);
}
{
  const r = parseNdjson(`{"t":"module","id":3,"cont":[0,19,5,5,"7",2],"batt":"x","stale":"yes"}`);
  const m = r.messages[0];
  check("cue list cleaned", m && m.t === "module" ? m.cont : null, [2, 5]);
  check("bad batt -> nulls", m && m.t === "module" ? m.batt : null, [null, null]);
  check("non-bool stale -> false", m && m.t === "module" ? m.stale : null, false);
}
{
  const a = new LineAssembler();
  check("assembler partial", a.push('{"t":"pong",'), []);
  check("assembler completes", a.push('"up_ms":1}\n{"t":"po'), ['{"t":"pong","up_ms":1}']);
  check("assembler next", a.push('ng","up_ms":2}\n'), ['{"t":"pong","up_ms":2}']);
}

// ---------------------------------------------------------------- status model

{
  const s = parseStatus(statusLines(), 1000);
  check("status remote mode", s.remote?.mode, "TEST");
  check("status hello fw", s.hello?.fw_ver, "d8d8ed6-dirty");
  check("status bridge usb", s.bridge?.usb, "open");
  check("status control firing", s.control?.firing, true);
  check("modules filtered by modules_end", s.modules.map((m) => m.id), [0, 2]);
  check("channels", moduleChannels(s), [0, 2]);
  check("continuity ch 0", [...channelContinuity(s, 0)], [2, 18]);
  check("no fired lines", s.reportsFired, false);
  check("fired empty", [...firedOnChannel(s, 2)], []);
  const f = parseStatus(statusLines(REMOTE_TEST, [FIRED]), 1000);
  check("fired reported", f.reportsFired, true);
  check("fired ch 2", [...firedOnChannel(f, 2)], [1, 18]);
  check("fired last", f.fired[2]?.last, [1]);
  // Without modules_end, every module line is kept.
  const noEnd = statusFromMessages(parseNdjson([MOD0, MOD9_DROPPED].join("\n")).messages, 0);
  check("no modules_end keeps all", noEnd.modules.map((m) => m.id), [0, 9]);
  check("volts option 9.0", voltsOption(9.0), "9");
  check("volts option 14.8", voltsOption(14.8), "14.8");
  check("volts option odd", voltsOption(13), null);
}

// ---------------------------------------------------------------- can fire

{
  const REMOTE_ARMED = REMOTE_TEST.replace('"mode":"TEST"', '"mode":"ARMED"');
  const MOD2_ARM = MOD2.replace('"key":"TEST"', '"key":"ARM"');
  const armedText = [HELLO, CONTROL, BRIDGE, REMOTE_ARMED, MOD0, MOD2_ARM, `{"t":"modules_end","n":2,"ids":[0,2]}`].join("\n");
  const t = 10_000;
  const armed = parseStatus(armedText, t);

  check("no status", canFire(null, 2, t).reason, "Not connected to the bridge.");
  const test = parseStatus(statusLines(), t);
  check("TEST opens a test fire", canFire(test, 2, t), { ok: true, reason: "", mode: "test" });
  check("TEST ignores module keys", canFire(test, 0, t).mode, "test");
  check("TEST still needs a channel", canFire(test, null, t).reason, "Pick a channel.");
  check("TEST stale locks", canFire(test, 2, t + STALE_MS + 1).ok, false);
  check("TEST usb down locks", canFire(parseStatus(statusLines().replace('"usb":"open"', '"usb":"waiting"'), t), 2, t).ok, false);
  check(
    "TEST firmware without firing locks",
    canFire(parseStatus(statusLines().replace('"firing":true', '"firing":false'), t), 2, t).reason,
    "This bridge firmware cannot send firing commands.",
  );
  const noRemote = parseStatus([HELLO, CONTROL, BRIDGE, MOD0, MOD2].join("\n"), t);
  check("no remote locks", canFire(noRemote, 2, t).reason, "The bridge reports no remote.");
  check("remote gate test", remoteGate(test, t), { ok: true, reason: "", mode: "test" });
  check("armed + key ARM fires", canFire(armed, 2, t), { ok: true, reason: "", mode: "live" });
  check("armed but module key TEST", canFire(armed, 0, t).ok, false);
  check(
    "armed but module key TEST reason",
    canFire(armed, 0, t).reason,
    "No module on channel 0 has its key in ARM. Turn a module key to ARM.",
  );
  check("no module on channel", canFire(armed, 5, t).reason, "No module on channel 5.");
  check("no channel", canFire(armed, null, t).reason, "Pick a channel.");
  check("stale status locks", canFire(armed, 2, t + STALE_MS + 1).ok, false);
  check("just fresh enough", canFire(armed, 2, t + STALE_MS).ok, true);
  const staleMod = parseStatus(armedText.replace('"stale":false}', '"stale":false}').replace(MOD2_ARM, MOD2_ARM.replace('"stale":false', '"stale":true')), t);
  check("stale module does not count", canFire(staleMod, 2, t).reason, "No module on channel 2 heard in the last 30 s.");
  const usbDown = parseStatus(armedText.replace('"usb":"open"', '"usb":"waiting"'), t);
  check("usb down locks", canFire(usbDown, 2, t).ok, false);
  const noFiring = parseStatus(armedText.replace('"firing":true', '"firing":false'), t);
  check("firmware without firing locks", canFire(noFiring, 2, t).reason, "This bridge firmware cannot send firing commands.");
  const unknownMode = parseStatus(armedText.replace('"mode":"ARMED"', '"mode":"unknown"'), t);
  check("unknown mode locks", canFire(unknownMode, 2, t).ok, false);
  const nullMode = parseStatus(armedText.replace('"mode":"ARMED"', '"mode":null'), t);
  check("null mode locks", canFire(nullMode, 2, t).ok, false);
  check("remote gate armed", remoteGate(armed, t).mode, "live");
  const SHOW_RUN = `{"t":"show","running":true,"script":0,"elapsed_cs":120,"next_event":1,"age_ms":10}`;
  const SHOW_IDLE = `{"t":"show","running":false,"script":null,"elapsed_cs":0,"next_event":null,"age_ms":0}`;
  check("show controls idle", showControlsGate(parseStatus(statusLines(REMOTE_TEST, [SHOW_IDLE]), t), t).ok, false);
  check("show controls running in TEST", showControlsGate(parseStatus(statusLines(REMOTE_TEST, [SHOW_RUN]), t), t).mode, "test");
  check("show controls running ARMED", showControlsGate(parseStatus(armedText + "\n" + SHOW_RUN, t), t).mode, "live");
  check("show controls stale", showControlsGate(parseStatus(statusLines(REMOTE_TEST, [SHOW_RUN]), t), t + STALE_MS + 1).ok, false);
}

// ---------------------------------------------------------------- reducer

{
  const s1 = parseStatus(statusLines(REMOTE_TEST, [`{"t":"fired","channel":2,"fired":[],"last":[]}`]), 1000);
  const s2 = parseStatus(statusLines(REMOTE_TEST, [`{"t":"fired","channel":2,"fired":[5],"last":[5]}`]), 2000);
  let st = bridgeReducer(initialBridgeState, { type: "poll_ok", status: s1 });
  check("connected after ok", st.connection, "connected");
  st = bridgeReducer(st, { type: "poll_ok", status: s2 });
  check("new fired cue flashes", [...flashingCues(st, 2, 2500)], [5]);
  check("flash ends", [...flashingCues(st, 2, 2000 + FLASH_MS + 1)], []);
  st = bridgeReducer(st, { type: "poll_error", reason: "Cannot reach", at: 3000 });
  check("error keeps last status", st.status?.receivedAt, 2000);
  check("error state", [st.connection, st.error, st.failures], ["error", "Cannot reach", 1]);
  // First status ever: already-fired cues do not flash.
  const first = bridgeReducer(initialBridgeState, { type: "poll_ok", status: s2 });
  check("first status no flash", [...flashingCues(first, 2, 2100)], []);
  check("reset", bridgeReducer(st, { type: "reset" }), initialBridgeState);
}

// ---------------------------------------------------------------- commands

check("fire body", encodeCommand(fireCommand(2, [18])), '{"cmd":"fire","channel":2,"cues":[18]}');
check("fire sorts and dedupes", fireCommand(5, [18, 1, 18]), { cmd: "fire", channel: 5, cues: [1, 18] });
throws("fire no cues", () => fireCommand(2, []));
throws("fire cue 0", () => fireCommand(2, [0]));
throws("fire cue 19", () => fireCommand(2, [19]));
throws("fire channel 200", () => fireCommand(200, [1]));
throws("fire fractional channel", () => fireCommand(1.5, [1]));
check("stop body", encodeCommand(stopCommand()), '{"cmd":"stop"}');
check("remote channel body", encodeCommand(remoteChannelCommand(5)), '{"cmd":"remote_channel","channel":5}');
throws("remote channel NaN", () => remoteChannelCommand(NaN));
throws("remote channel -1", () => remoteChannelCommand(-1));
check(
  "module mode body",
  encodeCommand(moduleModeCommand(2, true, "14.8")),
  '{"cmd":"module_mode","module":2,"ematch":true,"volts":"14.8"}',
);
throws("module mode bad volts", () => moduleModeCommand(2, true, "13"));
throws("module mode module 65534", () => moduleModeCommand(65534, false, "9"));
// A start from the beginning is 0x68 (play_legacy): 0x78 row 0 skipped the first event on 6.1.9.
check("play from the start body", encodeCommand(playCommand(0)), '{"cmd":"play_legacy","script":0,"paused":false}');
check("play from row body", encodeCommand(playFromRowCommand(1, 3)), '{"cmd":"play","script":1,"row":3,"paused":false}');
check("describe play", [describeCommand(playCommand(2)), describeCommand(playFromRowCommand(2, 5))], ["play script 2", "play script 2 from row 5"]);
throws("play script 100", () => playCommand(100));
check("describe fire", describeCommand(fireCommand(2, [1, 18])), "fire channel 2 cues 1,18");

// ---------------------------------------------------------------- replies, scripts, address

check(
  "reply ok",
  controlReplyFrom(200, '{"ok":true,"result":"sent","detail":null,"cmd":"stop","frame":"71 71","sends":1}').frame,
  "71 71",
);
check(
  "reply error",
  (() => {
    const r = controlReplyFrom(503, '{"ok":false,"error":"usb_down","detail":"the 18R2 is not open over USB"}');
    return [r.ok, r.error, r.detail];
  })(),
  [false, "usb_down", "the 18R2 is not open over USB"],
);
check("reply 404 html", controlReplyFrom(404, "<html>").error, "not_supported");

{
  const scripts = scriptsFromText(
    [
      `{"t":"script","id":0,"name":"BridgeTest","events":2,"length":150,"trigger_channel":2}`,
      `{"t":"event","script":0,"index":1,"time":150,"channel":2,"cues":[2],"row":3,"description":"Comet"}`,
      `{"t":"event","script":0,"index":0,"time":0,"channel":2,"cues":[1],"row":2,"description":"Opening"}`,
      `{"t":"event","script":7,"index":0,"time":0,"channel":2,"cues":[1]}`,
      `{"t":"scripts_end","n":1}`,
    ].join("\n"),
  );
  check("scripts count", scripts.length, 1);
  check("events sorted", scripts[0].timeline.map((e) => e.description), ["Opening", "Comet"]);
  check("script extra kept", scripts[0].extra, { trigger_channel: 2 });
  // Field names of the firmware in progress: length_cs, time_cs, desc, step.
  const fw = scriptsFromText(
    [
      `{"t":"script","id":3,"name":"Show","trigger_channel":2,"button":1,"events":1,"length_cs":1250,"step":false}`,
      `{"t":"event","script":3,"index":0,"time_cs":1250,"step":false,"channel":2,"cues":[18],"group":0,"row":2,"desc":"Finale"}`,
    ].join("\n"),
  );
  check("length_cs", fw[0].length, 1250);
  check("time_cs and desc", [fw[0].timeline[0].time, fw[0].timeline[0].description], [1250, "Finale"]);
}
check("time 0", formatScriptTime(0), "00:00.00");
check("time 12345", formatScriptTime(12345), "02:03.45");
check("time null", formatScriptTime(null), "--:--.--");
check("address default host", baseUrlFor("cobra-bridge.local"), "http://cobra-bridge.local");
check("address ip", baseUrlFor(" 192.168.4.1 "), "http://192.168.4.1");
check("address with scheme", baseUrlFor("http://localhost:8787/"), "http://localhost:8787");
check("address empty", baseUrlFor(""), "http://cobra-bridge.local");

// ---------------------------------------------------------------- fallback IP

check("split base", splitBase("http://localhost:8787"), { scheme: "http://", host: "localhost", port: ":8787" });
check("name address", isNameAddress("cobra-bridge.local"), true);
check("localhost is a name", isNameAddress("localhost:8787"), true);
check("ip is not a name", isNameAddress("192.168.4.1"), false);
check("usable ip", [usableIp("192.168.1.50"), usableIp("0.0.0.0"), usableIp("300.1.1.1"), usableIp(null)], [
  "192.168.1.50",
  null,
  null,
  null,
]);
check("fallback for name", fallbackAddress("cobra-bridge.local", "192.168.1.50", "cobra-bridge.local"), "http://192.168.1.50");
check("fallback keeps port", fallbackAddress("localhost:8788", "127.0.0.1", "localhost:8788"), "http://127.0.0.1:8788");
check("fallback saved for another address", fallbackAddress("cobra-bridge.local", "192.168.1.50", "localhost:8787"), null);
check("no fallback for an ip address", fallbackAddress("192.168.4.1", "192.168.1.50", "192.168.4.1"), null);
check("no fallback without ip", fallbackAddress("cobra-bridge.local", null, "cobra-bridge.local"), null);

// ---------------------------------------------------------------- show line and live view

{
  const SHOW = `{"t":"show","running":true,"script":0,"elapsed_cs":483,"next_event":3,"age_ms":40}`;
  const st = parseStatus(statusLines(REMOTE_TEST, [SHOW]), 10000);
  check("show parsed", st.show, {
    t: "show",
    running: true,
    script: 0,
    elapsed_cs: 483,
    next_event: 3,
    age_ms: 40,
    count: null,
    paused: null,
  });
  check("no show line", parseStatus(statusLines(), 0).show, null);
  // As the real bridge sends it (2026-12-18): count, and the remote line's script state.
  const real = parseStatus(
    [
      `{"t":"remote","type":1,"type_name":"18R2","fw":"6.1.9r","channel":10,"mode":"ARMED","mode_raw":18,"battery":9,"status_hex":"00 00 00 00 09 01 01 76","status_age_ms":900,"hb":null,"script":{"started":true,"running":false,"awaiting_timecode":false,"awaiting_deadman":false,"alt1":null,"alt2":null,"event_index":null}}`,
      `{"t":"show","running":true,"script":null,"elapsed_cs":6543,"next_event":9,"age_ms":30,"count":812,"raw":"00"}`,
    ].join("\n"),
    0,
  );
  check("show count parsed", real.show?.count, 812);
  check("remote script state parsed", real.remote?.script, { started: true, running: false });
  check("remote script state absent", parseStatus(REMOTE_TEST, 0).remote?.script, null);
  const idle = parseStatus(`{"t":"show","running":false,"script":null,"elapsed_cs":0,"next_event":null,"age_ms":0}`, 0).show;
  check("idle show", [idle?.running, idle?.next_event], [false, null]);

  const [script] = scriptsFromText(
    [
      `{"t":"script","id":0,"name":"BridgeTest","events":5,"length_cs":1250}`,
      ...[0, 150, 325, 500, 1250].map(
        (t, i) => `{"t":"event","script":0,"index":${i},"time_cs":${t},"channel":2,"cues":[${i + 1}]}`,
      ),
    ].join("\n"),
  );
  check("script length", scriptLengthCs(script), 1250);
  // received at 10000 with age 40: at 10060 the clock has moved on 100 ms (10 cs).
  const v = showView(script, st.show, 10000, 10060);
  check("view elapsed extrapolated", v?.elapsedCs, 493);
  check("view progress", Math.round((v?.progress ?? 0) * 1000), 394);
  check("phases", [0, 2, 3, 4].map((i) => eventPhase(i, v)), ["past", "past", "next", "future"]);
  check("extrapolation capped at 1 s", showView(script, st.show, 10000, 60000)?.elapsedCs, 583);
  check("other script: no view", showView({ ...script, id: 1 }, st.show, 10000, 10060), null);
  check("idle: no view", showView(script, idle, 0, 0), null);
  check("not live: all future", eventPhase(0, null), "future");
  const paused = showView(script, { ...st.show!, paused: true }, 10000, 20000);
  check("paused does not advance", paused?.elapsedCs, 483);
  check("all events done", eventPhase(4, showView(script, { ...st.show!, next_event: null }, 10000, 10000)), "past");
}

// ---------------------------------------------------------------- fired cues show red

check("fired beats continuity", cueState(1, new Set([1]), new Set([1]), new Set()), "fired");
check("firing beats fired", cueState(1, new Set([1]), new Set([1]), new Set([1])), "firing");
check("continuity only", cueState(2, new Set([2]), new Set([1]), new Set()), "continuity");
check("last fired beats fired", cueState(15, new Set(), new Set([10, 15]), new Set(), new Set([15])), "last");
check("last needs fired", cueState(3, new Set(), new Set([10]), new Set(), new Set([3])), "none");
check("needed: no continuity, not fired", cueState(18, new Set([1]), new Set(), new Set(), new Set(), new Set([18])), "needed");
check("needed with continuity is continuity", cueState(1, new Set([1]), new Set(), new Set(), new Set(), new Set([1])), "continuity");

// Fired this session (fired_session / fired_cues), as the real bridge sent it on 2026-12-05.
{
  const text = [
    '{"t":"fired","channel":2,"fired":[10,11,12,15],"last":[12],"heard_ms":2484}',
    '{"t":"fired_session","channels":1,"cues":4,"refused":0,"cleared":"boot","cleared_ago_ms":59790}',
    '{"t":"fired_cues","channel":2,"cues":[10,11,12,15],"ago_ms":[50464,50464,4031,50464],"app":[12],"remote":[10,11,15],"script":[],"pending":[],"read_ms":2484}',
  ].join("\n");
  const st = parseStatus(text, 1000);
  check("session: reports fired", st.reportsFired, true);
  check("session: cleared", st.firedSession?.cleared, "boot");
  check("session: fired on ch 2", [...firedOnChannel(st, 2)], [10, 11, 12, 15]);
  check("session: last fired", [...lastFiredOnChannel(st, 2)], [12]);
  check("session: details", firedDetails(st, 2).map((f) => [f.cue, f.source, f.agoMs, f.pending]), [
    [10, "remote", 50464, false],
    [11, "remote", 50464, false],
    [12, "app", 4031, false],
    [15, "remote", 50464, false],
  ]);
  check("session: other channel empty", [...firedOnChannel(st, 3)], []);
  // A pending app fire not yet in the remote's record shows fired (not last).
  const pend = parseStatus(
    [
      '{"t":"fired","channel":2,"fired":[],"last":[],"heard_ms":100}',
      '{"t":"fired_session","channels":1,"cues":1,"refused":0,"cleared":"reboot_remote","cleared_ago_ms":100}',
      '{"t":"fired_cues","channel":2,"cues":[10],"ago_ms":[50],"app":[10],"remote":[],"script":[],"pending":[10],"read_ms":null}',
    ].join("\n"),
    1000,
  );
  check("session: pending fired", [...firedOnChannel(pend, 2)], [10]);
  check("session: pending not last", [...lastFiredOnChannel(pend, 2)], []);
  check("session: pending detail", firedDetails(pend, 2)[0], { cue: 10, source: "app", agoMs: 50, pending: true });
  // Header with no channels: nothing fired, even if an old fired line lingers.
  const cleared = parseStatus(
    ['{"t":"fired","channel":2,"fired":[10],"last":[10]}', '{"t":"fired_session","channels":0,"cues":0,"cleared":"remote reconnected"}'].join("\n"),
    1000,
  );
  check("session: cleared means none", [...firedOnChannel(cleared, 2)], []);
}

// ---------------------------------------------------------------- Restart remote guard (stored CSV vs the remote)
{
  const csv = "0,2,,0,,Opener\r\n00:00:01.00,2,1,a\r\n00:00:02.50,2,2,b\r\n0,24,,0,,Finale\r\nSTEP,2,3\r\n1.5,2,4\r\nend\r\n";
  check("restart: csv scripts", csvScripts(csv), [
    { name: "Opener", events: 2 },
    { name: "Finale", events: 2 },
  ]);
  const same = [
    { name: "Opener", events: 2 },
    { name: "Finale", events: 2 },
  ];
  check("restart: same scripts ok", checkRestart(same, csv), { ok: true, scripts: 2 });
  check("restart: no csv refused", checkRestart(same, null).ok, false);
  check("restart: scripts not read refused", checkRestart(null, csv).ok, false);
  check("restart: other count refused", checkRestart(same.slice(0, 1), csv).ok, false);
  check("restart: other name refused", checkRestart([same[0], { name: "Finale 2", events: 2 }], csv).ok, false);
  check("restart: other events refused", checkRestart([same[0], { name: "Finale", events: 3 }], csv).ok, false);
  check("restart: unknown events refused", checkRestart([same[0], { name: "Finale", events: null }], csv).ok, false);
  check("restart: empty csv refused", checkRestart([], "end\r\n").ok, false);
}

// ---------------------------------------------------------------- transport: one send, never retried

async function transportChecks() {
  let calls = 0;
  const failing = (async () => {
    calls++;
    throw new TypeError("Network request failed");
  }) as unknown as typeof fetch;
  const t = new HttpTransport("localhost:1", failing);
  const reply = await t.sendControl(fireCommand(2, [1]));
  check("network error -> no_reply", [reply.ok, reply.error], [false, "no_reply"]);
  check("network error -> exactly one request", calls, 1);

  const seen: { url: string; body: unknown }[] = [];
  const okFetch = (async (url: string, init?: RequestInit) => {
    seen.push({ url, body: init?.body });
    return new Response('{"ok":true,"result":"sent","frame":"67 00 02 01 00 00 6a"}', { status: 200 });
  }) as unknown as typeof fetch;
  const t2 = new HttpTransport("cobra-bridge.local", okFetch);
  const r2 = await t2.sendControl(fireCommand(2, [1]));
  check("send ok", r2.ok, true);
  check("send url and body", seen, [
    { url: "http://cobra-bridge.local/api/control/send", body: '{"cmd":"fire","channel":2,"cues":[1]}' },
  ]);

  // Restart: one POST to /api/restart, never retried.
  let restartCalls = 0;
  const restartFail = (async () => {
    restartCalls++;
    throw new TypeError("Network request failed");
  }) as unknown as typeof fetch;
  const rr = await new HttpTransport("localhost:1", restartFail).restart();
  check("restart network error -> no_reply, one request", [rr.ok, rr.error, restartCalls], [false, "no_reply", 1]);
  const restartSeen: { url: string; method?: string }[] = [];
  const restartOk = (async (url: string, init?: RequestInit) => {
    restartSeen.push({ url, method: init?.method });
    return new Response('{"ok":true,"result":"restarting"}', { status: 200 });
  }) as unknown as typeof fetch;
  const ro = await new HttpTransport("cobra-bridge.local", restartOk).restart();
  check("restart ok", [ro.ok, ro.result], [true, "restarting"]);
  check("restart request", restartSeen, [{ url: "http://cobra-bridge.local/api/restart", method: "POST" }]);

  const notFound = (async () => new Response("Not found", { status: 404 })) as unknown as typeof fetch;
  check("restart 404 -> not_supported", (await new HttpTransport("x", notFound).restart()).error, "not_supported");
  try {
    await new HttpTransport("x", notFound).getScripts();
    check("scripts 404 throws", false, true);
  } catch (e) {
    check("scripts 404 -> not_supported", (e as { kind?: string }).kind, "not_supported");
  }
}

// --- hold-to-confirm (lib/hold.ts): one fire after a full hold, none on a tap or a drag-off
{
  const B = { cx: 100, cy: 100, w: 50, h: 50 }; // x 75..125, y 75..125
  const IN = { x: 100, y: 100 };
  const EDGE = { x: 125, y: 125 };
  const OUT5 = { x: 130, y: 100 }; // 5 pt right of the edge
  check("hold: inside centre", insideBounds(B, IN), true);
  check("hold: exactly on the edge is inside", insideBounds(B, EDGE), true);
  check("hold: 5 pt outside", insideBounds(B, OUT5), false);
  check("hold: 1 pt above", insideBounds(B, { x: 100, y: 74 }), false);
  check("hold: unknown bounds do not cancel", insideBounds(null, OUT5), true);

  const t = new HoldTracker();
  t.press(B);
  t.complete();
  check("hold: full hold, release inside fires", t.release(IN), true);
  check("hold: a second release does not fire again", t.release(IN), false);

  t.press(B);
  check("hold: short tap does not fire", t.release(IN), false);

  t.press(B);
  t.complete();
  check("hold: move 5 pt outside cancels", t.move(OUT5), true);
  check("hold: cancelled is not live", t.live, false);
  check("hold: drag-off then release outside does not fire", t.release(OUT5), false);

  t.press(B);
  t.complete();
  t.move(OUT5);
  t.move(IN);
  t.complete(); // the fill must not re-arm, even if asked
  check("hold: out and back in does not re-arm", t.release(IN), false);

  t.press(B);
  t.move(OUT5);
  t.move(IN);
  t.complete();
  check("hold: left early, back in, held: no fire", t.release(IN), false);

  t.press(B);
  t.complete();
  check("hold: release reported outside without a move does not fire", t.release(OUT5), false);

  t.press(B);
  t.move({ x: 110, y: 112 });
  t.complete();
  check("hold: small move inside still fires", t.release({ x: 110, y: 112 }), true);

  t.press(B);
  t.complete();
  t.cancel(); // scroll took the touch
  check("hold: cancelled by scroll does not fire", t.release(IN), false);

  t.press(B);
  t.complete();
  t.move(OUT5);
  t.release(OUT5);
  t.press(B);
  t.complete();
  check("hold: a new press after a cancel works again", t.release(IN), true);

  const u = new HoldTracker();
  check("hold: release without a press does not fire", u.release(IN), false);
  u.press(null); // keyboard / bounds not measured yet
  u.setBounds(B);
  u.complete();
  check("hold: bounds measured after press are used", u.move(OUT5), true);
}

transportChecks().then(() => {
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
});
