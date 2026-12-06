import { useCallback, useEffect, useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";

import { CHANNEL_MAX, CommandError, remoteChannelCommand } from "../api/commands";
import type { FrameMsg, VersionInfo } from "../api/types";
import { BridgeIcon, ChannelIcon } from "../components/icons";
import { Screen } from "../components/Screen";
import { Button, Row, Section, SectionBlock, Segmented } from "../components/ui";
import { useBridge } from "../hooks/useBridge";
import { useCommand } from "../hooks/useCommand";
import { useLayout } from "../hooks/useLayout";
import { DEFAULT_ADDRESS, isNameAddress, SOFT_AP_ADDRESS, usableIp } from "../lib/address";
import { formatUptime } from "../lib/format";
import { UNIT_OPTIONS, unitName } from "../lib/units";
import { POLL_OPTIONS } from "../storage/settings";
import { COLORS, RADIUS, SPACE, TOUCH, TYPE } from "../theme";

/** The mock bridge (scripts/mock-bridge.ts) as seen from the iOS Simulator. */
const MOCK_ADDRESS = "localhost:8787";

export default function SettingsScreen() {
  const { settings, settingsLoaded, updateSettings, transport, route, state } = useBridge();
  const { run } = useCommand();
  const { tablet, contentWidth } = useLayout();
  const twoCols = tablet && contentWidth >= 820;
  const [ipDraft, setIpDraft] = useState<string | null>(null);
  const [ipError, setIpError] = useState<string | null>(null);
  // null = show the saved address; a string = being edited.
  const [draft, setDraft] = useState<string | null>(null);
  const address = draft ?? settings.address;
  const [channelText, setChannelText] = useState("");
  const [channelError, setChannelError] = useState<string | null>(null);
  const [channelBusy, setChannelBusy] = useState(false);
  const [version, setVersion] = useState<VersionInfo | null>(null);
  const [versionError, setVersionError] = useState<string | null>(null);
  const [frames, setFrames] = useState<FrameMsg[] | null>(null);
  const [framesError, setFramesError] = useState<string | null>(null);
  const [framesLoading, setFramesLoading] = useState(false);

  const fetchVersion = useCallback(async () => {
    try {
      return { version: await transport.getVersion(), error: null };
    } catch (e) {
      return { version: null, error: e instanceof Error ? e.message : String(e) };
    }
  }, [transport]);

  const loadVersion = async () => {
    const r = await fetchVersion();
    setVersion(r.version);
    setVersionError(r.error);
  };

  useEffect(() => {
    // Not before the saved address is known (it would ask the default address).
    if (!settingsLoaded) return;
    let active = true;
    void fetchVersion().then((r) => {
      if (!active) return;
      setVersion(r.version);
      setVersionError(r.error);
    });
    return () => {
      active = false;
    };
  }, [fetchVersion, settingsLoaded]);

  const quick = [DEFAULT_ADDRESS, SOFT_AP_ADDRESS, ...(__DEV__ ? [MOCK_ADDRESS] : [])];

  const sendChannel = async () => {
    setChannelError(null);
    let cmd;
    try {
      cmd = remoteChannelCommand(Number(channelText.trim() === "" ? NaN : channelText.trim()));
    } catch (e) {
      setChannelError(e instanceof CommandError ? e.message : String(e));
      return;
    }
    setChannelBusy(true);
    try {
      await run(`Remote channel ${channelText.trim()}`, cmd);
    } finally {
      setChannelBusy(false);
    }
  };

  const loadFrames = async () => {
    setFramesLoading(true);
    setFramesError(null);
    try {
      setFrames(await transport.getFrames());
    } catch (e) {
      setFramesError(e instanceof Error ? e.message : String(e));
    } finally {
      setFramesLoading(false);
    }
  };

  const hello = state.status?.hello ?? null;
  const nameAddress = isNameAddress(settings.address);
  const savedIp = settings.fallbackFor === settings.address ? settings.fallbackIp : null;
  const ipText = ipDraft ?? savedIp ?? "";

  const saveIp = () => {
    const ip = usableIp(ipText.trim());
    if (!ip) {
      setIpError("Enter an IPv4 address such as 192.168.1.50.");
      return;
    }
    setIpError(null);
    updateSettings({ fallbackIp: ip, fallbackFor: settings.address });
    setIpDraft(null);
  };

  const left = (
    <>
      <Section
        title="Bridge address"
        footer={`cobra-bridge.local on the home network; 192.168.4.1 when joined to the bridge's own WiFi (cobra-bridge-XXXX). Now using ${transport.label}.`}
      >
        <SectionBlock>
          <TextInput
            value={address}
            onChangeText={setDraft}
            onSubmitEditing={() => {
              updateSettings({ address: address.trim() || DEFAULT_ADDRESS });
              setDraft(null);
            }}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            returnKeyType="done"
            placeholder={DEFAULT_ADDRESS}
            placeholderTextColor={COLORS.text3}
            style={styles.input}
            accessibilityLabel="Bridge address"
          />
          <Button
            label="Use this address"
            icon="checkmark"
            variant="filled"
            onPress={() => {
              updateSettings({ address: address.trim() || DEFAULT_ADDRESS });
              setDraft(null);
            }}
            disabled={address.trim() === settings.address}
          />
          <Segmented<string>
            options={quick}
            value={settings.address}
            onChange={(a) => {
              updateSettings({ address: a });
              setDraft(null);
            }}
            label={(a) => (a === SOFT_AP_ADDRESS ? `${a} (own WiFi)` : a === MOCK_ADDRESS ? `${a} (mock)` : a)}
            accessibilityLabel="Quick addresses"
          />
        </SectionBlock>
      </Section>

      <Section
        title="Fallback IP"
        footer={
          nameAddress
            ? `Saved automatically while ${settings.address} answers. If the name fails twice in a row, status is read from this IP and the name is tried again every 15 s. A command is never resent.`
            : "Only used when the bridge address is a name (such as cobra-bridge.local), not an IP."
        }
      >
        {nameAddress ? <Row label="Saved for this address" value={savedIp ?? "none yet"} /> : null}
        {nameAddress ? (
          <SectionBlock>
            <View style={styles.inline}>
              <TextInput
                value={ipText}
                onChangeText={(t) => {
                  setIpDraft(t);
                  setIpError(null);
                }}
                onSubmitEditing={saveIp}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="numbers-and-punctuation"
                placeholder="192.168.1.50"
                placeholderTextColor={COLORS.text3}
                style={[styles.input, styles.inlineInput]}
                accessibilityLabel="Fallback IP address"
              />
              <Button label="Save" onPress={saveIp} disabled={ipDraft === null} style={styles.inlineButton} />
              <Button
                label="Clear"
                variant="plain"
                onPress={() => {
                  updateSettings({ fallbackIp: null, fallbackFor: null });
                  setIpDraft(null);
                  setIpError(null);
                }}
                disabled={!savedIp}
                style={styles.inlineButton}
              />
            </View>
            {ipError ? <Text style={styles.error}>{ipError}</Text> : null}
            {route.usingFallback ? (
              <Text style={styles.warn}>
                {route.primaryLabel} is not answering; the app is using {route.fallbackLabel}.
              </Text>
            ) : null}
          </SectionBlock>
        ) : null}
      </Section>

      <Section title="Status polling" footer="While the app is open. Every 250 ms while a script is running on the remote.">
        <SectionBlock>
          <Segmented<number>
            options={POLL_OPTIONS}
            value={settings.pollMs}
            onChange={(pollMs) => updateSettings({ pollMs })}
            label={(ms) => (ms < 1000 ? `${ms} ms` : `${ms / 1000} s`)}
            accessibilityLabel="Status polling interval"
          />
        </SectionBlock>
      </Section>

      <Section title="Units" footer="How firing positions and heights are shown and typed, on this device. The library always stores metres. Calibre stays in mm.">
        <SectionBlock>
          <Segmented<string>
            options={UNIT_OPTIONS}
            value={settings.units}
            onChange={(u) => updateSettings({ units: u === "ft" ? "ft" : "m" })}
            label={(u) => unitName(u === "ft" ? "ft" : "m")}
            accessibilityLabel="Length units"
          />
        </SectionBlock>
      </Section>
    </>
  );

  const rightCol = (
    <>
      <Section title="Remote channel">
        <Row icon={ChannelIcon} label="Remote is on channel" value={state.status?.remote?.channel ?? "?"} numeric />
        <SectionBlock>
          <View style={styles.inline}>
            <TextInput
              value={channelText}
              onChangeText={setChannelText}
              keyboardType="number-pad"
              placeholder={`0-${CHANNEL_MAX}`}
              placeholderTextColor={COLORS.text3}
              style={[styles.input, styles.inlineInput]}
              accessibilityLabel="New remote channel"
            />
            <Button
              label="Set channel"
              onPress={sendChannel}
              loading={channelBusy}
              disabled={!channelText.trim()}
              style={styles.inlineButton}
            />
          </View>
          {channelError ? <Text style={styles.error}>{channelError}</Text> : null}
        </SectionBlock>
      </Section>

      <Section title="Bridge firmware" right={<Button label="Reload" icon="refresh" variant="plain" size="sm" onPress={loadVersion} />}>
        <Row icon={BridgeIcon} label="Version" value={version?.version ?? hello?.fw_ver ?? "?"} />
        <Row label="Built" value={version?.build_time ?? "?"} />
        <Row label="Partition" value={version ? `${version.partition ?? "?"} (${version.state ?? "?"})` : "?"} />
        <Row label="Uptime" value={formatUptime(version?.up_ms ?? hello?.up_ms ?? null)} numeric />
        <Row label="Protocol" value={hello?.v ?? "?"} />
        <Row label="Control" value={hello ? (hello.read_only ? "read only" : (hello.control ?? "?")) : "?"} />
        {versionError ? (
          <SectionBlock>
            <Text style={styles.error}>{versionError}</Text>
          </SectionBlock>
        ) : null}
      </Section>

      <Section
        title="Recent frames (debug)"
        right={<Button label="Load" icon="download-outline" variant="plain" size="sm" onPress={loadFrames} loading={framesLoading} />}
        footer={frames ? `${frames.length} frames, oldest first. Orange = sent to the remote.` : undefined}
      >
        {framesError ? (
          <SectionBlock>
            <Text style={styles.error}>{framesError}</Text>
          </SectionBlock>
        ) : null}
        {frames && frames.length ? (
          <SectionBlock style={styles.frames}>
            {frames.map((f, i) => (
              <Text key={i} style={[styles.frame, { color: f.dir === "tx" ? COLORS.accent : COLORS.text2 }]} selectable>
                {String(f.t_ms ?? "?").padStart(8)} {f.dir ?? "??"} {f.hex}
                {f.cut ? "..." : ""}
              </Text>
            ))}
          </SectionBlock>
        ) : null}
      </Section>
    </>
  );

  return (
    <Screen title="Settings" maxWidth={1300}>
      {twoCols ? (
        <View style={styles.cols}>
          <View style={styles.col}>{left}</View>
          <View style={styles.col}>{rightCol}</View>
        </View>
      ) : (
        <>
          {left}
          {rightCol}
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  input: {
    minHeight: TOUCH,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.hairlineStrong,
    backgroundColor: COLORS.surface2,
    color: COLORS.text,
    fontSize: 17,
    paddingHorizontal: SPACE.md,
  },
  cols: { flexDirection: "row", gap: SPACE.xl, alignItems: "flex-start" },
  col: { flex: 1, minWidth: 0, gap: SPACE.xl },
  frames: { gap: 2 },
  inline: { flexDirection: "row", gap: SPACE.sm, alignItems: "center", width: "100%" },
  // flexBasis 0 + minWidth 0: the input gives up width (a web <input> otherwise keeps ~20 characters).
  inlineInput: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 },
  inlineButton: { flexShrink: 0, paddingHorizontal: SPACE.md },
  warn: { ...TYPE.callout, color: COLORS.warningText, fontWeight: "600" },
  error: { ...TYPE.callout, color: COLORS.armedText, fontWeight: "600" },
  frame: { ...TYPE.mono },
});
