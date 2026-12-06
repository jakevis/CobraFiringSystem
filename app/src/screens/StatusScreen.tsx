/**
 * Status: the remote's mode, big, then the remote, bridge, network and
 * modules, and the tools. Phone: one column of grouped sections. iPad: a
 * dashboard of tiles.
 */
import { ReactNode, useEffect, useMemo, useState } from "react";
import { RefreshControl, StyleSheet, Text, View } from "react-native";

import { refreshCommand } from "../api/commands";
import { LibraryClient } from "../api/library";
import { bridgeProblem, ModeHero } from "../components/BridgeBits";
import { BridgeIcon, ContinuityIcon, KeyArmIcon, ModuleIcon, RefreshModulesIcon, RemoteIcon, RestartIcon, SignalIcon } from "../components/icons";
import { Screen, useOpenSettings } from "../components/Screen";
import { Button, Chip, ConfirmButton, Row, Section, SectionBlock, Tile } from "../components/ui";
import { useBridge } from "../hooks/useBridge";
import { useCommand } from "../hooks/useCommand";
import { useLayout } from "../hooks/useLayout";
import { useNow } from "../hooks/useNow";
import { useScripts } from "../hooks/useScripts";
import { formatAge, formatLevel, formatUptime } from "../lib/format";
import { checkRestart, RestartCheck } from "../lib/remoteRestart";
import { STALE_MS } from "../lib/safety";
import { COLORS, SPACE, TYPE } from "../theme";

const USB_WORDS: Record<string, string> = {
  open: "Remote connected",
  waiting: "Waiting for the remote",
  starting: "Starting",
  reenumerating: "Re-connecting",
  error: "USB error",
};

/**
 * Restart remote progress (lib/remoteRestart.ts): sent -> the bridge restarts into drive mode and the
 * remote reloads its show (status gone, or USB not open) -> the bridge is back in bridge mode with the
 * remote open, having restarted since the request (its uptime is shorter than the time since).
 */
type RemoteRestart =
  | { phase: "sending" }
  | { phase: "waiting"; at: number }
  | { phase: "offline"; at: number }
  | { phase: "back"; at: number; backAt: number }
  | { phase: "late"; at: number }
  | { phase: "failed"; why: string };

const RESTART_CONFIRM =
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

function Stat({ label, value, tone, half }: { label: string; value: string | number; tone?: string; half?: boolean }) {
  return (
    <View style={[styles.stat, half && { flexBasis: "45%" }]} accessible accessibilityLabel={`${label}: ${value}`}>
      <Text style={[styles.statValue, tone ? { color: tone } : null]} numberOfLines={1}>
        {value}
      </Text>
      <Text style={styles.statLabel} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

export default function StatusScreen() {
  const { state, refreshNow, transport } = useBridge();
  const { run, restart } = useCommand();
  const { tablet, wide } = useLayout();
  const now = useNow(500);
  const openSettings = useOpenSettings();
  const [pulling, setPulling] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [remoteRestart, setRemoteRestart] = useState<RemoteRestart | null>(null);
  const [restartArmed, setRestartArmed] = useState(false);
  const [restartCheck, setRestartCheck] = useState<RestartCheck | null>(null);
  const { scripts, load: loadScripts } = useScripts();
  const client = useMemo(() => new LibraryClient(transport.label), [transport]);

  const s = state.status;
  const stale = !s || now - s.receivedAt > STALE_MS;
  const remote = s?.remote ?? null;
  const bridge = s?.bridge ?? null;
  const net = s?.net ?? null;
  const mods = s?.modules ?? [];

  const onPull = async () => {
    setPulling(true);
    await refreshNow();
    setPulling(false);
  };
  const onRefreshModules = async () => {
    setRefreshing(true);
    try {
      await run("Refresh modules", refreshCommand());
    } finally {
      setRefreshing(false);
    }
  };
  const onRestart = async () => {
    setRestarting(true);
    try {
      await restart();
    } finally {
      setRestarting(false);
    }
  };

  // Restart remote reloads the bridge's stored CSV onto the remote: offer it only when that copy holds
  // the remote's current scripts. Checked when the scripts are (re)loaded, and again just before sending.
  useEffect(() => {
    if (scripts === null) void loadScripts();
  }, [scripts, loadScripts]);
  useEffect(() => {
    let live = true;
    client
      .getCsv()
      .then((csv) => live && setRestartCheck(checkRestart(scripts, csv)))
      .catch((e: unknown) => live && setRestartCheck({ ok: false, why: `Cannot read the bridge's copy of the show: ${e instanceof Error ? e.message : String(e)}` }));
    return () => {
      live = false;
    };
  }, [client, scripts]);

  const onRestartRemote = async () => {
    setRemoteRestart({ phase: "sending" });
    try {
      const [fresh, csv] = await Promise.all([transport.getScripts(), client.getCsv()]);
      const check = checkRestart(fresh, csv);
      setRestartCheck(check);
      if (!check.ok) return setRemoteRestart({ phase: "failed", why: check.why });
      const reply = await client.restartRemoteViaDrive();
      setRemoteRestart(reply.ok ? { phase: "waiting", at: Date.now() } : { phase: "failed", why: reply.error ?? "error" });
    } catch (e) {
      setRemoteRestart({ phase: "failed", why: e instanceof Error ? e.message : String(e) });
    }
  };

  // Follow the restart from the latest status and the clock (worked out while rendering).
  const advanced = advanceRestart(
    remoteRestart,
    {
      fresh: !!s && now - s.receivedAt <= STALE_MS,
      usb: s?.bridge?.usb ?? null,
      upMs: s?.bridge?.up_ms ?? null,
      receivedAt: s?.receivedAt ?? null,
    },
    now,
  );
  if (advanced !== remoteRestart) setRemoteRestart(advanced);
  const backAt = remoteRestart?.phase === "back" ? remoteRestart.backAt : null;
  useEffect(() => {
    if (backAt === null) return;
    // the bridge reads the scripts again after reconnecting: give it a few seconds, then count them
    const t = setTimeout(() => void loadScripts(), 5000);
    return () => clearTimeout(t);
  }, [backAt, loadScripts]);
  const restartBusy = remoteRestart !== null && (remoteRestart.phase === "sending" || remoteRestart.phase === "waiting" || remoteRestart.phase === "offline");

  const refresh = <RefreshControl refreshing={pulling} onRefresh={onPull} tintColor={COLORS.text2} />;

  if (!s) {
    return (
      <Screen title="Status" refreshControl={refresh}>
        {bridgeProblem({ status: s, state, onOpenSettings: openSettings, needRemote: false })}
      </Screen>
    );
  }

  const usbOk = bridge?.usb === "open";
  const keyed = mods.filter((m) => !m.stale && m.key === "ARM").length;
  const withCont = mods.filter((m) => !m.stale && m.cont.length > 0).length;
  const notHeard = mods.filter((m) => m.stale).length;

  const remoteRows = [
    <Row key="type" icon={RemoteIcon} label="Remote" value={remote ? `${remote.type_name ?? "?"} · fw ${remote.fw ?? "?"}` : "none"} />,
    <Row key="ch" icon="keypad-outline" label="Channel" value={remote?.channel ?? "?"} numeric />,
    <Row key="batt" icon="battery-half-outline" label="Battery" value={formatLevel(remote?.battery ?? null)} numeric />,
    <Row key="age" icon="time-outline" label="Remote status age" value={formatAge(remote?.status_age_ms ?? null)} numeric />,
  ];
  const bridgeRows = [
    <Row
      key="usb"
      icon={BridgeIcon}
      label="USB"
      value={<Chip text={bridge?.usb ? (USB_WORDS[bridge.usb] ?? bridge.usb) : "?"} icon={usbOk ? "checkmark-circle" : "alert-circle"} tone={usbOk ? "ok" : "warning"} />}
    />,
    bridge?.open_err ? <Row key="err" icon="warning-outline" label="Last USB error" value={bridge.open_err} /> : null,
    <Row key="fw" icon={BridgeIcon} label="Firmware" value={s.hello?.fw_ver ?? "?"} />,
    <Row key="up" icon="timer-outline" label="Uptime" value={formatUptime(bridge?.up_ms ?? s.hello?.up_ms ?? null)} numeric />,
    <Row key="ctl" icon="options-outline" label="Control" value={s.hello ? (s.hello.read_only ? "read only" : (s.hello.control ?? "?")) : "?"} />,
  ];
  const netRows = [
    <Row key="wifi" icon="wifi" label="WiFi" value={net ? `${net.sta ?? "?"}${net.ssid ? ` · ${net.ssid}` : ""}` : "?"} />,
    <Row key="ip" icon="globe-outline" label="IP" value={net?.ip ?? "?"} numeric />,
    <Row key="rssi" icon={SignalIcon} label="Signal" value={net?.rssi !== null && net?.rssi !== undefined ? `${net.rssi} dBm` : "?"} numeric />,
    <Row key="ap" icon="radio-outline" label="Own WiFi" value={net?.ap_ssid ?? "?"} />,
  ];
  const modStatsFor = (grid: boolean) => (
    <View style={[styles.stats, grid && styles.statsGrid]}>
      <Stat half={grid} label="modules" value={mods.length} />
      <Stat half={grid} label="key in ARM" value={keyed} tone={keyed ? COLORS.armedText : undefined} />
      <Stat half={grid} label="continuity" value={withCont} tone={withCont ? COLORS.continuityText : undefined} />
      <Stat half={grid} label="not heard" value={notHeard} tone={notHeard ? COLORS.warningText : undefined} />
    </View>
  );
  const modStats = modStatsFor(false);
  const tools = (
    <View style={[styles.tools, tablet && styles.toolsRow]}>
      <Button
        label="Refresh modules"
        icon={RefreshModulesIcon}
        onPress={onRefreshModules}
        loading={refreshing}
        disabled={!usbOk}
        style={tablet ? styles.flex : undefined}
        accessibilityHint="Asks the remote to have every module report again."
      />
      <ConfirmButton
        label="Restart bridge"
        confirmLabel="Tap again to restart"
        icon={RestartIcon}
        onConfirm={onRestart}
        loading={restarting}
        style={tablet ? styles.flex : undefined}
        accessibilityHint="Restarts the bridge; it is back in a few seconds. Tap twice."
      />
      <ConfirmButton
        label="Restart remote"
        confirmLabel="Tap again to restart"
        icon={RemoteIcon}
        onConfirm={onRestartRemote}
        onArmedChange={setRestartArmed}
        loading={restartBusy}
        disabled={!restartBusy && (!usbOk || !restartCheck?.ok)}
        style={tablet ? styles.flex : undefined}
        accessibilityHint={`${RESTART_CONFIRM} Tap twice.`}
      />
    </View>
  );
  const restartInfo = restartArmed
    ? { text: RESTART_CONFIRM, tone: COLORS.warningText }
    : remoteRestart && !(remoteRestart.phase === "back" && now - remoteRestart.backAt > 120000)
      ? restartLine(remoteRestart, now, remoteRestart.phase === "back" ? (scripts?.length ?? null) : null)
      : restartCheck && !restartCheck.ok && usbOk
        ? { text: `Restart remote is off: ${restartCheck.why}`, tone: COLORS.text2 }
        : null;
  const toolsNote =
    "Restart remote resets the remote's lights and fired cues: the remote restarts and reloads its show from the bridge's copy, " +
    "so it is offered only when that copy matches the scripts on the remote. " +
    "Restart bridge and Restart remote: tap, then tap again within 4 s. Nothing is resent automatically.";
  const restartText = restartInfo ? (
    <Text style={[styles.restartLine, { color: restartInfo.tone }]} accessibilityLiveRegion="polite">
      {restartInfo.text}
    </Text>
  ) : null;

  if (!tablet) {
    return (
      <Screen title="Status" refreshControl={refresh} dimWhenStale>
        <ModeHero status={s} stale={stale} />
        <Section title="Modules" footer={mods.length === 0 && usbOk ? "No modules yet: turn them on, on the remote's channel, then Refresh modules." : undefined}>
          <SectionBlock>{modStats}</SectionBlock>
        </Section>
        <Section title="Remote">{remoteRows}</Section>
        <Section title="Bridge">{bridgeRows}</Section>
        <Section title="Network">{netRows}</Section>
        <Section title="Tools" footer={toolsNote}>
          <SectionBlock>
            {tools}
            {restartText}
          </SectionBlock>
        </Section>
      </Screen>
    );
  }

  const tile = (title: string, icon: Parameters<typeof Tile>[0]["icon"], body: ReactNode, style?: object) => (
    <Tile title={title} icon={icon} style={[styles.flex, style]}>
      {body}
    </Tile>
  );

  return (
    <Screen title="Status" refreshControl={refresh} dimWhenStale maxWidth={1300}>
      <View style={styles.tileRow}>
        <ModeHero status={s} stale={stale} style={wide ? { flex: 2 } : styles.flex} />
        {wide
          ? tile("Modules", ModuleIcon, (
              <>
                {modStatsFor(true)}
                <View style={styles.modChips}>
                  {keyed ? <Chip text={`${keyed} keyed to ARM`} icon={KeyArmIcon} tone="live" /> : null}
                  {withCont ? <Chip text={`${withCont} with continuity`} icon={ContinuityIcon} tone="continuity" /> : null}
                </View>
              </>
            ))
          : null}
      </View>
      {wide ? null : (
        <View style={styles.tileRow}>
          {tile("Modules", ModuleIcon, modStats)}
        </View>
      )}
      <View style={styles.tileRow}>
        {tile("Remote", RemoteIcon, <Section plain>{remoteRows}</Section>)}
        {tile("Bridge", BridgeIcon, <Section plain>{bridgeRows}</Section>)}
        {wide ? tile("Network", "wifi", <Section plain>{netRows}</Section>) : null}
      </View>
      <View style={styles.tileRow}>
        {wide ? null : tile("Network", "wifi", <Section plain>{netRows}</Section>)}
        {tile(
          "Tools",
          "construct-outline",
          <>
            {tools}
            {restartText}
            <Text style={styles.note}>{toolsNote}</Text>
          </>,
        )}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  tileRow: { flexDirection: "row", gap: SPACE.lg, alignItems: "stretch" },
  stats: { flexDirection: "row", gap: SPACE.sm },
  stat: { flex: 1, minWidth: 0 },
  statsGrid: { flexWrap: "wrap", rowGap: SPACE.lg },
  statValue: { ...TYPE.numLarge, fontSize: 34, lineHeight: 40, color: COLORS.text },
  statLabel: { ...TYPE.caption, color: COLORS.text3 },
  modChips: { flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm },
  tools: { gap: SPACE.sm },
  toolsRow: { flexDirection: "row" },
  note: { ...TYPE.caption, color: COLORS.text3 },
  restartLine: { ...TYPE.caption, marginTop: SPACE.sm },
});
