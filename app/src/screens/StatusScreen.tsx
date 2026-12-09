/**
 * Status: the remote's mode, big, a show load waiting for the remote (if
 * any), then the remote, bridge, network and modules, and the tools. Phone: one column of grouped sections. iPad: a
 * dashboard of tiles.
 */
import { ReactNode, useState } from "react";
import { RefreshControl, StyleSheet, Text, View } from "react-native";

import { refreshCommand } from "../api/commands";
import { bridgeProblem, ModeHero } from "../components/BridgeBits";
import { PendingLoadCard } from "../components/DriveLoad";
import { RestartRemoteButton, RestartRemoteLine, useRemoteRestart } from "../components/RemoteRestart";
import { BridgeIcon, ContinuityIcon, KeyArmIcon, ModuleIcon, RefreshModulesIcon, RemoteIcon, RestartIcon, SignalIcon } from "../components/icons";
import { Screen, useOpenSettings } from "../components/Screen";
import { Button, Chip, ConfirmButton, Row, Section, SectionBlock, Tile } from "../components/ui";
import { useBridge } from "../hooks/useBridge";
import { useCommand } from "../hooks/useCommand";
import { useLayout } from "../hooks/useLayout";
import { useNow } from "../hooks/useNow";
import { formatAge, formatLevel, formatUptime } from "../lib/format";
import { STALE_MS } from "../lib/safety";
import { COLORS, SPACE, TYPE } from "../theme";

const USB_WORDS: Record<string, string> = {
  open: "Remote connected",
  waiting: "Waiting for the remote",
  starting: "Starting",
  reenumerating: "Re-connecting",
  error: "USB error",
};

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
  const { state, refreshNow } = useBridge();
  const { run, restart } = useCommand();
  const { tablet, wide } = useLayout();
  const now = useNow(500);
  const openSettings = useOpenSettings();
  const [pulling, setPulling] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const remoteRestart = useRemoteRestart();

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

  const refresh = <RefreshControl refreshing={pulling} onRefresh={onPull} tintColor={COLORS.text2} />;

  if (!s) {
    return (
      <Screen title="Status" refreshControl={refresh}>
        {bridgeProblem({ status: s, state, onOpenSettings: openSettings, needRemote: false })}
        <PendingLoadCard />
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
      <RestartRemoteButton r={remoteRestart} style={tablet ? styles.flex : undefined} />
    </View>
  );
  const toolsNote =
    "Restart remote resets the remote's lights and fired cues: the remote restarts and reloads its show from the bridge's copy, " +
    "so it is offered only when that copy matches the scripts on the remote. " +
    "Restart bridge and Restart remote: tap, then tap again within 4 s. Nothing is resent automatically.";
  const restartText = <RestartRemoteLine r={remoteRestart} />;

  if (!tablet) {
    return (
      <Screen title="Status" refreshControl={refresh} dimWhenStale>
        <ModeHero status={s} stale={stale} />
        <PendingLoadCard />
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
      <PendingLoadCard />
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
});
