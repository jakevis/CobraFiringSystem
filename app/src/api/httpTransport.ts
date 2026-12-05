/** BridgeTransport over the bridge's HTTP API (firmware/README.md, "HTTP API"). */
import { baseUrlFor } from "../lib/address";
import { ControlCommand, encodeCommand } from "./commands";
import { parseNdjson, parseVersion } from "./ndjson";
import { scriptsFromText } from "./scripts";
import { parseStatus } from "./status";
import type { BridgeTransport, RequestOptions } from "./transport";
import { TransportError } from "./transport";
import type { BridgeStatus } from "./status";
import type { Script } from "./scripts";
import type { ControlReply, FrameMsg, VersionInfo } from "./types";

const READ_TIMEOUT_MS = 2500;
/** The bridge answers a control request after the USB task has sent it (or refused it). */
const CONTROL_TIMEOUT_MS = 8000;
const RESTART_TIMEOUT_MS = 5000;

type FetchLike = typeof fetch;

export class HttpTransport implements BridgeTransport {
  readonly label: string;
  private readonly base: string;

  constructor(address: string, private readonly fetchImpl: FetchLike = (input, init) => fetch(input, init)) {
    this.base = baseUrlFor(address);
    this.label = this.base;
  }

  private async request(path: string, init: RequestInit, opts: RequestOptions | undefined, defTimeout: number) {
    const ctl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ctl.abort();
    }, opts?.timeoutMs ?? defTimeout);
    const outer = opts?.signal;
    const onOuterAbort = () => ctl.abort();
    if (outer) {
      if (outer.aborted) ctl.abort();
      else outer.addEventListener("abort", onOuterAbort);
    }
    try {
      const res = await this.fetchImpl(`${this.base}${path}`, { ...init, signal: ctl.signal });
      const text = await res.text();
      return { status: res.status, text };
    } catch (e) {
      if (timedOut) throw new TransportError(`No answer from ${this.label} (timed out)`, "timeout");
      if (outer?.aborted) throw new TransportError("Cancelled", "aborted");
      const msg = e instanceof Error ? e.message : String(e);
      throw new TransportError(`Cannot reach ${this.label}: ${msg}`, "unreachable");
    } finally {
      clearTimeout(timer);
      outer?.removeEventListener("abort", onOuterAbort);
    }
  }

  private async getText(path: string, opts?: RequestOptions): Promise<string> {
    const { status, text } = await this.request(path, { method: "GET" }, opts, READ_TIMEOUT_MS);
    if (status === 404) throw new TransportError(`${path} is not available on this bridge firmware`, "not_supported", 404);
    if (status !== 200) throw new TransportError(`${path}: HTTP ${status}`, "http", status);
    return text;
  }

  async getStatus(opts?: RequestOptions): Promise<BridgeStatus> {
    const text = await this.getText("/api/status", opts);
    const status = parseStatus(text, Date.now());
    if (!status.hello && !status.bridge && !status.remote) {
      throw new TransportError(`${this.label} answered, but not with bridge status lines`, "http", 200);
    }
    return status;
  }

  async getScripts(opts?: RequestOptions): Promise<Script[]> {
    return scriptsFromText(await this.getText("/api/scripts", opts));
  }

  async getFrames(opts?: RequestOptions): Promise<FrameMsg[]> {
    const { messages } = parseNdjson(await this.getText("/api/frames", opts));
    return messages.filter((m): m is FrameMsg => m.t === "frame");
  }

  async getVersion(opts?: RequestOptions): Promise<VersionInfo | null> {
    const text = await this.getText("/api/version", opts);
    try {
      return parseVersion(JSON.parse(text));
    } catch {
      return null;
    }
  }

  async sendControl(cmd: ControlCommand, opts?: RequestOptions): Promise<ControlReply> {
    let status: number;
    let text: string;
    try {
      ({ status, text } = await this.request(
        "/api/control/send",
        { method: "POST", headers: { "Content-Type": "application/json" }, body: encodeCommand(cmd) },
        opts,
        CONTROL_TIMEOUT_MS,
      ));
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      return noReply(`${why}. The command may or may not have reached the remote; it will not be resent.`);
    }
    return controlReplyFrom(status, text);
  }

  async restart(opts?: RequestOptions): Promise<ControlReply> {
    let status: number;
    let text: string;
    try {
      // No body and no custom headers: a "simple" cross-origin request for the web build.
      ({ status, text } = await this.request("/api/restart", { method: "POST" }, opts, RESTART_TIMEOUT_MS));
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      return noReply(`${why}. The bridge may be restarting; the request will not be resent.`);
    }
    if (status === 404) {
      return {
        ok: false,
        http: 404,
        result: null,
        error: "not_supported",
        detail: "This bridge firmware has no restart endpoint (/api/restart).",
        frame: null,
        raw: null,
      };
    }
    return controlReplyFrom(status, text);
  }
}

function noReply(detail: string): ControlReply {
  return { ok: false, http: 0, result: null, error: "no_reply", detail, frame: null, raw: null };
}

/** Parses the bridge's control reply body (JSON) into a ControlReply. */
export function controlReplyFrom(status: number, text: string): ControlReply {
  let raw: Record<string, unknown> | null = null;
  try {
    const v: unknown = JSON.parse(text);
    if (typeof v === "object" && v !== null && !Array.isArray(v)) raw = v as Record<string, unknown>;
  } catch {
    raw = null;
  }
  const s = (k: string) => (raw && typeof raw[k] === "string" ? (raw[k] as string) : null);
  if (!raw) {
    return {
      ok: false,
      http: status,
      result: null,
      error: status === 404 ? "not_supported" : "bad_reply",
      detail: status === 404 ? "This bridge firmware has no control endpoint." : `HTTP ${status}, not a JSON reply`,
      frame: null,
      raw: null,
    };
  }
  return {
    ok: raw.ok === true,
    http: status,
    result: s("result"),
    error: raw.ok === true ? null : (s("error") ?? `http_${status}`),
    detail: s("detail"),
    frame: s("frame"),
    raw,
  };
}
