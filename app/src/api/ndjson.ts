/**
 * Defensive newline-delimited JSON parsing for the bridge's replies.
 *
 * - Lines that are not JSON objects with a string `t` are skipped (counted).
 * - Unknown `t` values are ignored, so newer firmware can add line types.
 * - Each known type is normalised field by field: a field of the wrong type
 *   becomes null instead of throwing, so one odd value never blanks a screen.
 */
import type {
  BridgeMessage,
  BridgeMsg,
  ControlMsg,
  EventMsg,
  FiredCuesMsg,
  FiredMsg,
  FiredSessionMsg,
  FrameMsg,
  HelloMsg,
  ModuleMsg,
  ModulesEndMsg,
  NetMsg,
  RemoteMsg,
  ScriptMsg,
  ShowMsg,
  UsbDevMsg,
  VersionInfo,
} from "./types";

export interface ParseResult {
  messages: BridgeMessage[];
  /** Lines that were not JSON objects with a string `t`. */
  badLines: number;
  /** Well-formed lines of a type this app does not know. */
  unknownLines: number;
}

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function int(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) ? v : null;
}

function str(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

function bool(v: unknown): boolean | null {
  return typeof v === "boolean" ? v : null;
}

/** Integers in an array, others dropped; non-arrays give []. */
function intList(v: unknown): number[] {
  return Array.isArray(v) ? v.filter((x): x is number => typeof x === "number" && Number.isInteger(x)) : [];
}

/** Cue numbers 1-18, sorted and de-duplicated. */
export function cueList(v: unknown): number[] {
  return [...new Set(intList(v).filter((c) => c >= 1 && c <= 18))].sort((a, b) => a - b);
}

function oneOf<T extends string>(v: unknown, options: readonly T[]): T | null {
  return typeof v === "string" && (options as readonly string[]).includes(v) ? (v as T) : null;
}

/** One parsed JSON object to a typed message, or null if its type is unknown or unusable. */
export function normalizeMessage(o: Obj): BridgeMessage | null {
  switch (o.t) {
    case "hello":
      return {
        t: "hello",
        v: int(o.v),
        fw: str(o.fw),
        fw_ver: str(o.fw_ver),
        up_ms: num(o.up_ms),
        read_only: bool(o.read_only),
        control: str(o.control),
        device: deviceId(o.device),
      } satisfies HelloMsg;
    case "net":
      return {
        t: "net",
        sta: str(o.sta),
        ssid: str(o.ssid),
        ip: str(o.ip),
        rssi: num(o.rssi),
        hostname: str(o.hostname),
        mdns: bool(o.mdns),
        ap_ssid: str(o.ap_ssid),
      } satisfies NetMsg;
    case "bridge":
      return {
        t: "bridge",
        up_ms: num(o.up_ms),
        usb: str(o.usb),
        vid: str(o.vid),
        pid: str(o.pid),
        led: str(o.led),
        led_words: str(o.led_words),
        opens: int(o.opens),
        rx: int(o.rx),
        tx: int(o.tx),
        last_rx_ago_ms: num(o.last_rx_ago_ms),
        refused: int(o.refused),
        tx_err: int(o.tx_err),
        watchdog: int(o.watchdog),
        modules: int(o.modules),
        stale: int(o.stale),
        open_err: str(o.open_err),
      } satisfies BridgeMsg;
    case "remote":
      return {
        t: "remote",
        type: int(o.type),
        type_name: str(o.type_name),
        fw: str(o.fw),
        channel: int(o.channel),
        mode: oneOf(o.mode, ["TEST", "ARMED", "unknown"] as const),
        mode_raw: int(o.mode_raw),
        battery: int(o.battery),
        status_hex: str(o.status_hex),
        status_age_ms: num(o.status_age_ms),
        script: isObj(o.script) ? { started: bool(o.script.started), running: bool(o.script.running) } : null,
      } satisfies RemoteMsg;
    case "module": {
      const id = int(o.id);
      if (id === null) return null;
      const batt = Array.isArray(o.batt) ? o.batt : [];
      return {
        t: "module",
        id,
        type: str(o.type),
        bank: str(o.bank),
        channel: int(o.channel),
        batt: [int(batt[0]), int(batt[1])],
        signal_dbm: num(o.signal_dbm),
        igniter: oneOf(o.igniter, ["eMatch", "clip-on"] as const),
        volts: num(o.volts),
        key: oneOf(o.key, ["ARM", "TEST"] as const),
        armed: bool(o.armed),
        cont: cueList(o.cont),
        heard_ms: num(o.heard_ms),
        stale: o.stale === true,
      } satisfies ModuleMsg;
    }
    case "modules_end":
      return {
        t: "modules_end",
        n: int(o.n),
        ids: Array.isArray(o.ids) ? intList(o.ids) : null,
      } satisfies ModulesEndMsg;
    case "usbdev":
      return {
        t: "usbdev",
        addr: int(o.addr),
        vid: str(o.vid),
        pid: str(o.pid),
        class: int(o.class),
        parent: int(o.parent),
        port: int(o.port),
        product: str(o.product),
        mfr: str(o.mfr),
        cobra: o.cobra === true,
        err: str(o.err),
      } satisfies UsbDevMsg;
    case "control": {
      const last = isObj(o.last)
        ? {
            cmd: str(o.last.cmd),
            result: str(o.last.result),
            frame: str(o.last.frame),
            src: str(o.last.src),
            ago_ms: num(o.last.ago_ms),
          }
        : null;
      return {
        t: "control",
        enabled: bool(o.enabled),
        settings: bool(o.settings),
        firing: bool(o.firing),
        accepted: int(o.accepted),
        refused: int(o.refused),
        last,
      } satisfies ControlMsg;
    }
    case "fired": {
      const channel = int(o.channel);
      if (channel === null) return null;
      return { t: "fired", channel, fired: cueList(o.fired), last: cueList(o.last) } satisfies FiredMsg;
    }
    case "fired_cues": {
      const channel = int(o.channel);
      if (channel === null) return null;
      const cues = Array.isArray(o.cues) ? o.cues : [];
      const ago = Array.isArray(o.ago_ms) ? o.ago_ms : [];
      // keep ago_ms aligned with the cues that survive the cue filter
      const pairs = cues
        .map((c, i) => [c, ago[i]] as const)
        .filter(([c]) => typeof c === "number" && Number.isInteger(c) && c >= 1 && c <= 18);
      return {
        t: "fired_cues",
        channel,
        cues: pairs.map(([c]) => c as number),
        agoMs: pairs.map(([, a]) => num(a)),
        app: cueList(o.app),
        remote: cueList(o.remote),
        script: cueList(o.script),
        pending: cueList(o.pending),
        readMs: num(o.read_ms),
      } satisfies FiredCuesMsg;
    }
    case "fired_session":
      return {
        t: "fired_session",
        cues: int(o.cues),
        cleared: str(o.cleared),
        clearedAgoMs: num(o.cleared_ago_ms),
      } satisfies FiredSessionMsg;
    case "show":
      return {
        t: "show",
        running: bool(o.running),
        script: int(o.script),
        elapsed_cs: num(o.elapsed_cs),
        next_event: int(o.next_event),
        age_ms: num(o.age_ms),
        count: num(o.count),
        paused: bool(o.paused),
      } satisfies ShowMsg;
    case "frame": {
      const hex = str(o.hex);
      if (hex === null) return null;
      return {
        t: "frame",
        t_ms: num(o.t_ms),
        dir: oneOf(o.dir, ["rx", "tx"] as const),
        len: int(o.len),
        hex,
        cut: o.cut === true,
      } satisfies FrameMsg;
    }
    case "script": {
      const id = int(o.id);
      if (id === null) return null;
      const extra: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(o)) {
        if (!["t", "id", "name", "events", "length", "length_cs"].includes(k)) extra[k] = v;
      }
      return {
        t: "script",
        id,
        name: str(o.name),
        events: int(o.events),
        // The firmware in progress names it length_cs; accept either.
        length: num(o.length_cs) ?? num(o.length),
        extra,
      } satisfies ScriptMsg;
    }
    case "event": {
      const script = int(o.script);
      const index = int(o.index);
      if (script === null || index === null) return null;
      return {
        t: "event",
        script,
        index,
        // time_cs / desc in the firmware in progress; time / description accepted too.
        time: num(o.time_cs) ?? num(o.time),
        step: o.step === true,
        channel: int(o.channel),
        cues: cueList(o.cues),
        row: int(o.row),
        description: str(o.desc) ?? str(o.description),
      } satisfies EventMsg;
    }
    default:
      return null;
  }
}

/** Splits text on newlines (CRLF tolerated) and parses each line. */
export function parseNdjson(text: string): ParseResult {
  const messages: BridgeMessage[] = [];
  let badLines = 0;
  let unknownLines = 0;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      badLines++;
      continue;
    }
    if (!isObj(value) || typeof value.t !== "string") {
      badLines++;
      continue;
    }
    const msg = normalizeMessage(value);
    if (msg) messages.push(msg);
    else unknownLines++;
  }
  return { messages, badLines, unknownLines };
}

/**
 * Reassembles a byte/notification stream into lines (for the later Bluetooth
 * transport: notifications are appended and split on "\n").
 */
export class LineAssembler {
  private buf = "";
  /** Appends a chunk; returns complete lines (without the newline). */
  push(chunk: string): string[] {
    this.buf += chunk;
    const parts = this.buf.split("\n");
    this.buf = parts.pop() ?? "";
    if (this.buf.length > 4096) this.buf = ""; // a line is < 512 bytes; drop garbage
    return parts.filter((l) => l.trim().length > 0);
  }
}

/** A bridge's fixed id: 12 lowercase hex characters, else null. */
export function deviceId(v: unknown): string | null {
  return typeof v === "string" && /^[0-9a-f]{12}$/.test(v) ? v : null;
}

export function parseVersion(value: unknown): VersionInfo | null {
  if (!isObj(value)) return null;
  return {
    project: str(value.project),
    device: deviceId(value.device),
    version: str(value.version),
    build_time: str(value.build_time),
    idf: str(value.idf),
    partition: str(value.partition),
    state: str(value.state),
    up_ms: num(value.up_ms),
  };
}
