/**
 * How the app talks to the bridge. Version 1 is HTTP over WiFi
 * (httpTransport.ts); a Bluetooth LE transport carrying the same
 * newline-delimited JSON can implement this interface later.
 */
import type { ControlCommand } from "./commands";
import type { Script } from "./scripts";
import type { BridgeStatus } from "./status";
import type { ControlReply, FrameMsg, VersionInfo } from "./types";

export class TransportError extends Error {
  constructor(
    message: string,
    /** "unreachable" | "timeout" | "http" | "aborted" | "not_supported" */
    readonly kind: "unreachable" | "timeout" | "http" | "aborted" | "not_supported",
    readonly httpStatus = 0,
  ) {
    super(message);
  }
}

export interface RequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface BridgeTransport {
  /** Human-readable target, e.g. "http://cobra-bridge.local". */
  readonly label: string;
  getStatus(opts?: RequestOptions): Promise<BridgeStatus>;
  /** Throws TransportError kind "not_supported" when the firmware has no scripts endpoint. */
  getScripts(opts?: RequestOptions): Promise<Script[]>;
  getFrames(opts?: RequestOptions): Promise<FrameMsg[]>;
  getVersion(opts?: RequestOptions): Promise<VersionInfo | null>;
  /**
   * Sends one control command, exactly once. Never retried, by the transport
   * or by callers: a network error is reported, not resent.
   * Resolves with the bridge's reply, or with ok:false and error "no_reply"
   * when no answer arrived (the command may or may not have been sent).
   */
  sendControl(cmd: ControlCommand, opts?: RequestOptions): Promise<ControlReply>;
  /**
   * Asks the bridge to restart (POST /api/restart). One request, never
   * retried. Resolves with error "not_supported" when the firmware has no
   * restart endpoint, and "no_reply" when no answer arrived.
   */
  restart(opts?: RequestOptions): Promise<ControlReply>;
}
