/**
 * Restart remote, shared by the Status screen and the script screen
 * (lib/remoteRestart.ts has the rules): POST /api/drive/start?reboot_remote=1,
 * only when the bridge's stored CSV holds the remote's current scripts,
 * two taps to confirm, then progress and "Remote back after N s".
 *
 * Progress: sent -> the bridge restarts into drive mode and the remote
 * reloads its show (status gone, or USB not open) -> the bridge is back in
 * bridge mode with the remote open, having restarted since the request (its
 * uptime is shorter than the time since).
 */
import { useEffect, useMemo, useState } from "react";
import { StyleProp, StyleSheet, Text, ViewStyle } from "react-native";

import { LibraryClient } from "../api/library";
import { useBridge } from "../hooks/useBridge";
import { useNow } from "../hooks/useNow";
import { useScripts } from "../hooks/useScripts";
import { checkRestart, RestartCheck } from "../lib/remoteRestart";
import { STALE_MS } from "../lib/safety";
import { COLORS, SPACE, TYPE } from "../theme";
import { RemoteIcon } from "./icons";
import { ConfirmButton } from "./ui";

type RemoteRestart =
  | { phase: "sending" }
  | { phase: "waiting"; at: number }
  | { phase: "offline"; at: number }
  | { phase: "back"; at: number; backAt: number }
  | { phase: "late"; at: number }
  | { phase: "failed"; why: string };

export const RESTART_CONFIRM =
  "Resets the remote's lights and fired cues. The remote restarts and reloads its show from the bridge; back in about 30 s.";
const RESTART_LATE_MS = 90000; // verified at about 26-30 s; the drive gives up after 180 s

interface RestartSeen {
  /** A status received recently. */
  fresh: boolean;
  usb: string | null;
  upMs: number | null;
  receivedAt: number | null;
}

function advanceRestart(r: RemoteRestart | null, seen: RestartSeen, now: number): RemoteRestart | null {
  if (!r || r.phase === "sending" || r.phase === "back" || r.phase === "failed") return r;
  const restarted =
    seen.fresh && seen.usb === "open" && seen.upMs !== null && seen.receivedAt !== null && seen.upMs + 500 < seen.receivedAt - r.at;
  if (restarted) return { phase: "back", at: r.at, backAt: seen.receivedAt ?? now };
  if (r.phase === "waiting" && (!seen.fresh || seen.usb !== "open")) return { phase: "offline", at: r.at };
  if (r.phase !== "late" && now - r.at > RESTART_LATE_MS) return { phase: "late", at: r.at };
  return r;
}

function restartLine(r: RemoteRestart, now: number, scripts: number | null): { text: string; tone: string } {
  switch (r.phase) {
    case "sending":
      return { text: "Checking the bridge's copy of the show, then sending the restart…", tone: COLORS.text2 };
    case "waiting":
    case "offline":
      return {
        text: `Remote restarting and reloading its show from the bridge (${Math.round((now - r.at) / 1000)} s)…`,
        tone: COLORS.warningText,
      };
    case "back":
      return {
        text:
          `Remote back after ${Math.round((r.backAt - r.at) / 1000)} s. Lights and fired cues reset.` +
          (scripts !== null ? ` ${scripts} script${scripts === 1 ? "" : "s"} on the remote.` : ""),
        tone: COLORS.continuityText,
      };
    case "late":
      return {
        text: "The remote is not back after 90 s. If the bridge is back but the remote is not, switch the remote off and on at its power button.",
        tone: COLORS.warningText,
      };
    case "failed":
      return { text: `Restart not sent: ${r.why}`, tone: COLORS.warningText };
  }
}

export interface RemoteRestartState {
  start: () => Promise<void>;
  /** Sending, or waiting for the remote to come back. */
  busy: boolean;
  setArmed: (armed: boolean) => void;
  /** Whether the button may be pressed now (or is showing progress). */
  enabled: boolean;
  /** The line under the button (confirm text, progress, or why it is off), or null. */
  info: { text: string; tone: string } | null;
}

/**
 * The restart's state and progress. `blocked`: a reason it must not be
 * offered now (e.g. a script is playing); shown instead of the button's
 * own checks, and the button is off.
 */
export function useRemoteRestart(blocked: string | null = null): RemoteRestartState {
  const { state, transport } = useBridge();
  const now = useNow(500);
  const { scripts, load: loadScripts } = useScripts();
  const client = useMemo(() => new LibraryClient(transport.label), [transport]);
  const [restart, setRestart] = useState<RemoteRestart | null>(null);
  const [armed, setArmed] = useState(false);
  const [check, setCheck] = useState<RestartCheck | null>(null);
  const s = state.status;

  // Restart remote reloads the bridge's stored CSV onto the remote: offer it only when that copy holds
  // the remote's current scripts. Checked when the scripts are (re)loaded, and again just before sending.
  useEffect(() => {
    if (scripts === null) void loadScripts();
  }, [scripts, loadScripts]);
  useEffect(() => {
    let live = true;
    client
      .getCsv()
      .then((csv) => live && setCheck(checkRestart(scripts, csv)))
      .catch((e: unknown) => live && setCheck({ ok: false, why: `Cannot read the bridge's copy of the show: ${e instanceof Error ? e.message : String(e)}` }));
    return () => {
      live = false;
    };
  }, [client, scripts]);

  const start = async () => {
    setRestart({ phase: "sending" });
    try {
      const [fresh, csv] = await Promise.all([transport.getScripts(), client.getCsv()]);
      const c = checkRestart(fresh, csv);
      setCheck(c);
      if (!c.ok) return setRestart({ phase: "failed", why: c.why });
      const reply = await client.restartRemoteViaDrive();
      setRestart(reply.ok ? { phase: "waiting", at: Date.now() } : { phase: "failed", why: reply.error ?? "error" });
    } catch (e) {
      setRestart({ phase: "failed", why: e instanceof Error ? e.message : String(e) });
    }
  };

  // Follow the restart from the latest status and the clock (worked out while rendering).
  const advanced = advanceRestart(
    restart,
    { fresh: !!s && now - s.receivedAt <= STALE_MS, usb: s?.bridge?.usb ?? null, upMs: s?.bridge?.up_ms ?? null, receivedAt: s?.receivedAt ?? null },
    now,
  );
  if (advanced !== restart) setRestart(advanced);
  const backAt = restart?.phase === "back" ? restart.backAt : null;
  useEffect(() => {
    if (backAt === null) return;
    // the bridge reads the scripts again after reconnecting: give it a few seconds, then count them
    const t = setTimeout(() => void loadScripts(), 5000);
    return () => clearTimeout(t);
  }, [backAt, loadScripts]);

  const busy = restart !== null && (restart.phase === "sending" || restart.phase === "waiting" || restart.phase === "offline");
  const usbOk = s?.bridge?.usb === "open";
  const info = armed
    ? { text: RESTART_CONFIRM, tone: COLORS.warningText }
    : restart && !(restart.phase === "back" && now - restart.backAt > 120000)
      ? restartLine(restart, now, restart.phase === "back" ? (scripts?.length ?? null) : null)
      : blocked
        ? { text: `Restart remote is off: ${blocked}`, tone: COLORS.text2 }
        : check && !check.ok && usbOk
          ? { text: `Restart remote is off: ${check.why}`, tone: COLORS.text2 }
          : null;
  return { start, busy, setArmed, enabled: busy || (!blocked && usbOk && !!check?.ok), info };
}

export function RestartRemoteButton({ r, style }: { r: RemoteRestartState; style?: StyleProp<ViewStyle> }) {
  return (
    <ConfirmButton
      label="Restart remote"
      confirmLabel="Tap again to restart"
      icon={RemoteIcon}
      onConfirm={() => void r.start()}
      onArmedChange={r.setArmed}
      loading={r.busy}
      disabled={!r.enabled}
      style={style}
      accessibilityHint={`${RESTART_CONFIRM} Tap twice.`}
    />
  );
}

export function RestartRemoteLine({ r }: { r: RemoteRestartState }) {
  if (!r.info) return null;
  return (
    <Text style={[styles.line, { color: r.info.tone }]} accessibilityLiveRegion="polite">
      {r.info.text}
    </Text>
  );
}

const styles = StyleSheet.create({
  line: { ...TYPE.caption, marginTop: SPACE.sm },
});
