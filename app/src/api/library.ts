/**
 * The bridge's library store and drive mode, over HTTP.
 *
 * Library (one JSON document with a revision):
 *   GET  /api/library        -> document, header ETag: "<rev>"
 *   PUT  /api/library        If-Match: "<rev>" -> {"ok":true,"rev":N} | 409 {"ok":false,"error":"conflict","rev":N}
 *   GET  /api/library/info   -> {"rev":N,"bytes":N,"max_bytes":N}
 *
 * Drive mode (firmware/README.md, "Drive mode"):
 *   POST /api/drive/csv      raw file body
 *   POST /api/drive/start    {"restart":false}: be a USB drive at the next power-up
 *   POST /api/drive/start?reboot_remote=1  {}: send the remote reboot (0x24), restart into drive mode
 *                            at once; the remote reloads the CSV and is back in about 30 s
 *   POST /api/drive/start?reboot_remote=1  {"restart":false}: refused (400) by firmware that can do
 *                            the above, so the app asks this first; older firmware only arms
 *   POST /api/drive/stop     clears a pending arm
 *   GET  /api/drive/csv      the stored file; 404 if none
 *   GET  /api/drive          `drive` line, then `drive_session` or `drive_last`
 */
import { Library, parseLibrary } from "../library/model";
import { deviceId } from "./ndjson";
import { TransportError } from "./transport";

const READ_MS = 5000;
const WRITE_MS = 8000;

export type PutResult =
  | { kind: "ok"; rev: number }
  | { kind: "conflict"; rev: number | null }
  | { kind: "refused"; status: number; error: string };

export interface LibraryInfo {
  rev: number;
  bytes: number | null;
  maxBytes: number | null;
  /** The bridge's fixed id; null on older firmware. */
  device: string | null;
}

export interface DriveUpload {
  ok: boolean;
  status: number;
  bytes: number | null;
  warnings: string[];
  error: string | null;
}

export interface DriveState {
  /** "normal" | "drive" (null when unknown). */
  mode: string | null;
  /** Drive mode will start at the next power-up. */
  armed: boolean | null;
  csvBytes: number | null;
  /** The last (or live) session: did the host read the whole file, and how it ended. */
  session: { live: boolean; fileRead: boolean | null; exit: string | null; enumerated: boolean | null } | null;
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function revFromEtag(etag: string | null): number | null {
  if (!etag) return null;
  const m = /"?(\d+)"?/.exec(etag.replace(/^W\//, ""));
  return m ? Number(m[1]) : null;
}

export class LibraryClient {
  constructor(
    /** Base URL, e.g. "http://cobra-bridge.local". */
    readonly base: string,
    private readonly fetchImpl: typeof fetch = (i, init) => fetch(i, init),
  ) {}

  private async req(path: string, init: RequestInit, ms: number): Promise<Response> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), ms);
    try {
      return await this.fetchImpl(`${this.base}${path}`, { ...init, signal: ctl.signal });
    } catch (e) {
      if (ctl.signal.aborted) throw new TransportError(`No answer from ${this.base} (timed out)`, "timeout");
      throw new TransportError(`Cannot reach ${this.base}: ${e instanceof Error ? e.message : String(e)}`, "unreachable");
    } finally {
      clearTimeout(timer);
    }
  }

  private static notSupported(path: string) {
    return new TransportError(`${path} is not available on this bridge firmware`, "not_supported", 404);
  }

  async get(): Promise<{ lib: Library; rev: number }> {
    const res = await this.req("/api/library", { method: "GET" }, READ_MS);
    if (res.status === 404) throw LibraryClient.notSupported("/api/library");
    const text = await res.text();
    if (res.status !== 200) throw new TransportError(`/api/library: HTTP ${res.status}`, "http", res.status);
    let v: unknown;
    try {
      v = JSON.parse(text);
    } catch {
      throw new TransportError("/api/library: the bridge sent something that is not JSON", "http", 200);
    }
    const rev = revFromEtag(res.headers.get("ETag")) ?? 0;
    return { lib: parseLibrary(v), rev };
  }

  async info(): Promise<LibraryInfo> {
    const res = await this.req("/api/library/info", { method: "GET" }, READ_MS);
    if (res.status === 404) throw LibraryClient.notSupported("/api/library/info");
    const text = await res.text();
    if (res.status !== 200) throw new TransportError(`/api/library/info: HTTP ${res.status}`, "http", res.status);
    const v = JSON.parse(text) as Record<string, unknown>;
    const rev = num(v.rev);
    if (rev === null) throw new TransportError("/api/library/info: no rev", "http", 200);
    return { rev, bytes: num(v.bytes), maxBytes: num(v.max_bytes), device: deviceId(v.device) };
  }

  async put(lib: Library, rev: number): Promise<PutResult> {
    const res = await this.req(
      "/api/library",
      { method: "PUT", headers: { "Content-Type": "application/json", "If-Match": `"${rev}"` }, body: JSON.stringify(lib) },
      WRITE_MS,
    );
    if (res.status === 404) throw LibraryClient.notSupported("/api/library");
    const text = await res.text();
    let v: Record<string, unknown> = {};
    try {
      v = JSON.parse(text) as Record<string, unknown>;
    } catch {
      v = {};
    }
    if (res.status === 200 && v.ok === true && num(v.rev) !== null) return { kind: "ok", rev: num(v.rev)! };
    if (res.status === 409) return { kind: "conflict", rev: num(v.rev) };
    const error =
      res.status === 413
        ? "The library is too big for the bridge."
        : typeof v.error === "string"
          ? `The bridge refused the library: ${v.error}${typeof v.detail === "string" ? ` (${v.detail})` : ""}`
          : `The bridge refused the library (HTTP ${res.status}).`;
    return { kind: "refused", status: res.status, error };
  }

  // ---------------------------------------------------------------- drive mode

  async uploadCsv(csv: string): Promise<DriveUpload> {
    // A plain string body is sent as text/plain: a "simple" request, no CORS preflight.
    const res = await this.req("/api/drive/csv", { method: "POST", body: csv }, WRITE_MS);
    if (res.status === 404) throw LibraryClient.notSupported("/api/drive/csv");
    const v = safeJson(await res.text());
    return {
      ok: res.status === 200 && v.ok === true,
      status: res.status,
      bytes: num(v.bytes),
      warnings: Array.isArray(v.warnings) ? v.warnings.map(String) : [],
      error: res.status === 200 && v.ok === true ? null : errorText(v, res.status),
    };
  }

  /** Arms drive mode for the next power-up only (no restart now). */
  async armDrive(): Promise<{ ok: boolean; error: string | null }> {
    const res = await this.req(
      "/api/drive/start",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ restart: false }) },
      WRITE_MS,
    );
    if (res.status === 404) throw LibraryClient.notSupported("/api/drive/start");
    const v = safeJson(await res.text());
    const ok = res.status === 200 && v.ok === true;
    return { ok, error: ok ? null : errorText(v, res.status) };
  }

  /** The stored cobra.csv, or null if none (404). */
  async getCsv(): Promise<string | null> {
    const res = await this.req("/api/drive/csv", { method: "GET" }, READ_MS);
    if (res.status === 404) return null;
    const text = await res.text();
    if (res.status !== 200) throw new TransportError(`/api/drive/csv: HTTP ${res.status}`, "http", res.status);
    return text;
  }

  /**
   * Restart the remote through drive mode (lib/remoteRestart.ts): 0x24, then the bridge restarts into
   * drive mode and the remote reloads the stored CSV. Check the CSV matches the remote's scripts first.
   */
  async restartRemoteViaDrive(): Promise<{ ok: boolean; error: string | null }> {
    const res = await this.req(
      "/api/drive/start?reboot_remote=1",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" },
      WRITE_MS,
    );
    if (res.status === 404) throw LibraryClient.notSupported("/api/drive/start");
    const v = safeJson(await res.text());
    // Firmware that ignores ?reboot_remote=1 answers without "reboot_remote": true.
    const ok = res.status === 200 && v.ok === true && v.reboot_remote === true;
    return { ok, error: ok ? null : res.status === 200 && v.ok === true ? "this bridge firmware cannot reboot the remote into drive mode" : errorText(v, res.status) };
  }

  /**
   * Can this firmware restart the remote into drive mode? Asked without restarting anything:
   * `?reboot_remote=1` with `{"restart":false}` is refused (400 bad_option, "reboot_remote needs a
   * restart") by firmware that has it, before anything is stored. Firmware without it ignores the
   * query and only arms drive mode for the next power-up: `armed`, which is what the manual send
   * flow does anyway.
   */
  async probeRebootRemote(): Promise<{ kind: "supported" } | { kind: "armed" } | { kind: "error"; error: string }> {
    const res = await this.req(
      "/api/drive/start?reboot_remote=1",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ restart: false }) },
      WRITE_MS,
    );
    if (res.status === 404) throw LibraryClient.notSupported("/api/drive/start");
    const v = safeJson(await res.text());
    if (res.status === 400 && v.error === "bad_option" && typeof v.detail === "string" && v.detail.includes("reboot_remote")) return { kind: "supported" };
    if (res.status === 200 && v.ok === true && v.reboot_remote !== true) return { kind: "armed" };
    return { kind: "error", error: errorText(v, res.status) };
  }

  async stopDrive(): Promise<{ ok: boolean; error: string | null }> {
    const res = await this.req("/api/drive/stop", { method: "POST" }, WRITE_MS);
    const v = safeJson(await res.text());
    const ok = res.status === 200 && v.ok === true;
    return { ok, error: ok ? null : errorText(v, res.status) };
  }

  async drive(): Promise<DriveState> {
    const res = await this.req("/api/drive", { method: "GET" }, READ_MS);
    if (res.status === 404) throw LibraryClient.notSupported("/api/drive");
    return driveStateFrom(await res.text());
  }
}

function safeJson(text: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function errorText(v: Record<string, unknown>, status: number): string {
  const e = typeof v.error === "string" ? v.error : `HTTP ${status}`;
  return typeof v.detail === "string" ? `${e}: ${v.detail}` : e;
}

export function driveStateFrom(text: string): DriveState {
  const out: DriveState = { mode: null, armed: null, csvBytes: null, session: null };
  const lines = text.split("\n").map((l) => safeJson(l.trim()));
  for (const l of lines) {
    if (l.t === "drive") {
      out.mode = typeof l.mode === "string" ? l.mode : null;
      out.armed = typeof l.armed === "boolean" ? l.armed : null;
      const csv = l.csv as Record<string, unknown> | null | undefined;
      out.csvBytes = csv && typeof csv === "object" ? num(csv.bytes) : null;
    } else if (l.t === "drive_session" || l.t === "drive_last") {
      out.session = {
        live: l.t === "drive_session",
        fileRead: typeof l.file_read === "boolean" ? l.file_read : null,
        exit: typeof l.exit === "string" ? l.exit : null,
        enumerated: typeof l.enumerated === "boolean" ? l.enumerated : typeof l.mounts === "number" ? l.mounts > 0 : null,
      };
    }
  }
  return out;
}
