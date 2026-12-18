/**
 * Message types the bridge sends, as newline-delimited JSON.
 *
 * Field names follow firmware/main/ble_json.c (the authoritative source) and
 * firmware/README.md ("HTTP API", "Bluetooth LE interface", "Control").
 * Every field is optional/nullable here on purpose: the parser keeps what it
 * can read and the model decides what to show when something is missing.
 */

export type Mode = "TEST" | "ARMED" | "unknown";

export interface HelloMsg {
  t: "hello";
  v: number | null;
  fw: string | null;
  fw_ver: string | null;
  up_ms: number | null;
  read_only: boolean | null;
  control: string | null;
  /** The bridge's fixed id (12 lowercase hex), null on older firmware. */
  device: string | null;
}

export interface NetMsg {
  t: "net";
  sta: string | null;
  ssid: string | null;
  ip: string | null;
  rssi: number | null;
  hostname: string | null;
  mdns: boolean | null;
  ap_ssid: string | null;
}

export interface BridgeMsg {
  t: "bridge";
  up_ms: number | null;
  usb: string | null;
  vid: string | null;
  pid: string | null;
  led: string | null;
  led_words: string | null;
  opens: number | null;
  rx: number | null;
  tx: number | null;
  last_rx_ago_ms: number | null;
  refused: number | null;
  tx_err: number | null;
  watchdog: number | null;
  modules: number | null;
  stale: number | null;
  open_err: string | null;
}

export interface RemoteMsg {
  t: "remote";
  type: number | null;
  type_name: string | null;
  fw: string | null;
  channel: number | null;
  mode: Mode | null;
  mode_raw: number | null;
  battery: number | null;
  status_hex: string | null;
  status_age_ms: number | null;
  /** Script state from the remote's status frame (newer firmware), else null. */
  script: RemoteScriptState | null;
}

/**
 * `remote.script`: {"started":true,"running":false,...}. On 6.1.9 a paused
 * script reads started true, running false (seen 2026-12-18).
 */
export interface RemoteScriptState {
  started: boolean | null;
  running: boolean | null;
}

export interface ModuleMsg {
  t: "module";
  id: number;
  type: string | null;
  bank: string | null;
  channel: number | null;
  batt: [number | null, number | null];
  signal_dbm: number | null;
  igniter: "eMatch" | "clip-on" | null;
  volts: number | null;
  key: "ARM" | "TEST" | null;
  armed: boolean | null;
  cont: number[];
  heard_ms: number | null;
  stale: boolean;
}

export interface ModulesEndMsg {
  t: "modules_end";
  n: number | null;
  ids: number[] | null;
}

/**
 * One USB device the bridge's host stack has enumerated:
 * {"t":"usbdev","addr":3,"vid":"2504","pid":"0300","class":2,"speed":"full","parent":0,"port":0,...,"cobra":true}.
 * `parent` is the hub's address, 0 = the bridge's own port, null = unknown; a hub has class 9.
 */
export interface UsbDevMsg {
  t: "usbdev";
  addr: number | null;
  vid: string | null;
  pid: string | null;
  /** bDeviceClass (9 = hub). */
  class: number | null;
  /** Address of the hub it hangs off; 0 = straight on the bridge's port; null = unknown or not sent. */
  parent: number | null;
  port: number | null;
  product: string | null;
  mfr: string | null;
  cobra: boolean;
  err: string | null;
}

export interface ControlLast {
  cmd: string | null;
  result: string | null;
  frame: string | null;
  src: string | null;
  ago_ms: number | null;
}

export interface ControlMsg {
  t: "control";
  enabled: boolean | null;
  settings: boolean | null;
  firing: boolean | null;
  accepted: number | null;
  refused: number | null;
  last: ControlLast | null;
}

/** Fired cues for one channel (newer firmware): {"t":"fired","channel":2,"fired":[1,18],"last":[1]}. */
export interface FiredMsg {
  t: "fired";
  channel: number;
  fired: number[];
  last: number[];
}

/**
 * The bridge's "fired this session" record for one channel (newer firmware):
 * {"t":"fired_cues","channel":2,"cues":[10,15],"ago_ms":[120000,30000],"app":[10],"remote":[15],"script":[],
 *  "pending":[],"read_ms":800}. ago_ms is per cue, in the order of `cues`; `pending` are cues the bridge
 * sent a fire for that the remote's own record does not list yet.
 */
export interface FiredCuesMsg {
  t: "fired_cues";
  channel: number;
  cues: number[];
  agoMs: (number | null)[];
  app: number[];
  remote: number[];
  script: number[];
  pending: number[];
  readMs: number | null;
}

/** Header of the session record, always sent by newer firmware: {"t":"fired_session","cues":3,"cleared":"reboot_remote",...}. */
export interface FiredSessionMsg {
  t: "fired_session";
  cues: number | null;
  /** Why it was last cleared: "boot", "remote reconnected", "reboot_remote". */
  cleared: string | null;
  clearedAgoMs: number | null;
}

/**
 * Script playback on the remote (newer firmware):
 * {"t":"show","running":true,"script":0,"elapsed_cs":483,"next_event":3,"age_ms":40}.
 * Idle: running false, next_event null. `count` is the number of 0x46 frames
 * seen (keeps rising while paused). `paused` is optional: the real bridge does
 * not send it (lib/showPause works it out); the mock can.
 */
export interface ShowMsg {
  t: "show";
  running: boolean | null;
  script: number | null;
  /** Time since the script started, hundredths of a second. */
  elapsed_cs: number | null;
  /** Index of the next event to fire; null when idle or past the last event. */
  next_event: number | null;
  /** Age of this information at the bridge (ms). */
  age_ms: number | null;
  /** 0x46 frames received so far; null when not sent. */
  count?: number | null;
  paused: boolean | null;
}

export interface FrameMsg {
  t: "frame";
  t_ms: number | null;
  dir: "rx" | "tx" | null;
  len: number | null;
  hex: string;
  cut: boolean;
}

/** A script stored on the remote (GET /api/scripts, newer firmware). */
export interface ScriptMsg {
  t: "script";
  id: number;
  name: string | null;
  events: number | null;
  /** Script length in hundredths of a second (`length_cs`), when the bridge reports it. */
  length: number | null;
  /** Any other fields the bridge sends, kept for display/debugging. */
  extra: Record<string, unknown>;
}

export interface EventMsg {
  t: "event";
  script: number;
  index: number;
  /** Event time in hundredths of a second from the trigger (`time_cs`). */
  time: number | null;
  /** A STEP event (fired by the step button, no time). */
  step: boolean;
  channel: number | null;
  cues: number[];
  row: number | null;
  description: string | null;
}

export type BridgeMessage =
  | HelloMsg
  | NetMsg
  | BridgeMsg
  | RemoteMsg
  | ModuleMsg
  | ModulesEndMsg
  | UsbDevMsg
  | ControlMsg
  | FiredMsg
  | FiredCuesMsg
  | FiredSessionMsg
  | ShowMsg
  | FrameMsg
  | ScriptMsg
  | EventMsg;

/** GET /api/version: one JSON object. */
export interface VersionInfo {
  project: string | null;
  /** The bridge's fixed id, null on older firmware. */
  device: string | null;
  version: string | null;
  build_time: string | null;
  idf: string | null;
  partition: string | null;
  state: string | null;
  up_ms: number | null;
}

/** Reply to POST /api/control/send. */
export interface ControlReply {
  ok: boolean;
  /** HTTP status of the reply (0 when the request never got an answer). */
  http: number;
  result: string | null;
  error: string | null;
  detail: string | null;
  frame: string | null;
  /** The raw reply object, for display. */
  raw: Record<string, unknown> | null;
}
