/**
 * Pieces shared by the library screens: text fields that commit as you
 * type (when valid), a sheet (modal card), a pick-one chip grid, the quiet
 * saved / not saved line, the conflict banner and the cue picker.
 */
import Ionicons from "@expo/vector-icons/Ionicons";
import { PropsWithChildren, ReactNode, useEffect, useRef, useState } from "react";
import { KeyboardTypeOptions, Modal, ScrollView, StyleProp, StyleSheet, Text, TextInput, View, ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { BridgeStatus } from "../api/status";
import { channelInfos, liveContinuity } from "../library/channels";
import { cueName, CUES_PER_CHANNEL, inventoryAt, Library, RACK_ANGLE_MAX } from "../library/model";
import type { Angles } from "../library/racks";
import { describeKey, findItem } from "../library/sync";
import { formatAge } from "../lib/format";
import { useLibrary } from "../hooks/useLibrary";
import { useLayout } from "../hooks/useLayout";
import { useNow } from "../hooks/useNow";
import { COLORS, ELEVATION, HAIRLINE, RADIUS, SPACE, TOUCH, TOUCH_MIN, TYPE } from "../theme";
import { Button, IconButton, Tap } from "./ui";

// ---------------------------------------------------------------- Field

/**
 * Labelled text input. `parse` turns the text into a value or an error
 * message; a valid value is passed to `onCommit` as the person types. The
 * text follows `value` from outside while the field is not focused.
 */
export function Field<T>({
  label,
  value,
  format,
  parse,
  onCommit,
  placeholder,
  keyboardType,
  hint,
  autoFocus,
  style,
  error: outerError,
}: {
  /** An error decided outside (the field commits every text; see `raw`). */
  error?: string | null;
  label: string;
  value: T;
  format: (v: T) => string;
  parse: (text: string) => { ok: true; value: T } | { ok: false; error: string };
  onCommit: (v: T) => void;
  placeholder?: string;
  keyboardType?: KeyboardTypeOptions;
  hint?: string;
  autoFocus?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const [text, setText] = useState(() => format(value));
  const [innerError, setError] = useState<string | null>(null);
  const error = innerError ?? outerError ?? null;
  const focused = useRef(false);
  const formatted = format(value);
  useEffect(() => {
    if (!focused.current) {
      setText(formatted);
      setError(null);
    }
  }, [formatted]);
  const change = (t: string) => {
    setText(t);
    const r = parse(t);
    if (r.ok) {
      setError(null);
      if (format(r.value) !== formatted) onCommit(r.value);
    } else setError(r.error);
  };
  return (
    <View style={[styles.field, style]}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput
        value={text}
        onChangeText={change}
        onFocus={() => (focused.current = true)}
        onBlur={() => {
          focused.current = false;
          if (!innerError) setText(formatted);
        }}
        placeholder={placeholder}
        placeholderTextColor={COLORS.text3}
        keyboardType={keyboardType}
        autoCorrect={false}
        autoCapitalize={keyboardType ? "none" : "sentences"}
        autoFocus={autoFocus}
        accessibilityLabel={label}
        style={[styles.input, error ? styles.inputError : null]}
      />
      {error ? <Text style={styles.fieldError}>{error}</Text> : hint ? <Text style={styles.fieldHint}>{hint}</Text> : null}
    </View>
  );
}

/** A number changed with - and +, with its label and an optional hint. */
export function Stepper({
  label,
  text,
  onStep,
  canLess = true,
  canMore = true,
  hint,
}: {
  label: string;
  /** The value as shown. */
  text: string;
  onStep: (dir: -1 | 1) => void;
  canLess?: boolean;
  canMore?: boolean;
  hint?: string;
}) {
  return (
    <View style={styles.stepper}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={styles.fieldLabel}>{label}</Text>
        {hint ? <Text style={styles.fieldHint}>{hint}</Text> : null}
      </View>
      <IconButton icon="remove" accessibilityLabel={`${label}: less`} disabled={!canLess} onPress={() => onStep(-1)} />
      <Text style={styles.stepperText} accessibilityLabel={`${label}: ${text}`}>
        {text}
      </Text>
      <IconButton icon="add" accessibilityLabel={`${label}: more`} disabled={!canMore} onPress={() => onStep(1)} />
    </View>
  );
}

/** Every text is committed as it is (validate with Field's `error`). */
export const raw = (t: string): { ok: true; value: string } => ({ ok: true, value: t });

export const asText =
  (check: (s: string) => string | null, required = false) =>
  (t: string): { ok: true; value: string } | { ok: false; error: string } => {
    const s = t.trim();
    if (required && !s) return { ok: false, error: "Needs a name." };
    const p = check(s);
    return p ? { ok: false, error: p } : { ok: true, value: s };
  };

/** Optional whole number in a range ("" = none). */
export const asOptInt =
  (lo: number, hi: number) =>
  (t: string): { ok: true; value: number | undefined } | { ok: false; error: string } => {
    const s = t.trim();
    if (!s) return { ok: true, value: undefined };
    if (!/^\d+$/.test(s) || Number(s) < lo || Number(s) > hi) return { ok: false, error: `A number ${lo}-${hi}, or empty.` };
    return { ok: true, value: Number(s) };
  };

// ---------------------------------------------------------------- Sheet

/** A card over the screen: bottom sheet on a phone, centred on wider screens. */
export function Sheet({
  visible,
  onClose,
  title,
  children,
  footer,
  width = 560,
}: PropsWithChildren<{ visible: boolean; onClose: () => void; title: string; footer?: ReactNode; width?: number }>) {
  const { nav, height } = useLayout();
  const insets = useSafeAreaInsets();
  const phone = nav === "tabs";
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={[styles.scrim, phone ? styles.scrimPhone : styles.scrimCenter]}>
        <Tap style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Close" pressedStyle={{}} />
        <View
          style={[
            styles.sheet,
            phone ? [styles.sheetPhone, { paddingBottom: insets.bottom + SPACE.md, maxHeight: height - insets.top - SPACE.xl }] : { width, maxWidth: "94%", maxHeight: height * 0.88 },
          ]}
        >
          <View style={styles.sheetHead}>
            <Text style={styles.sheetTitle} accessibilityRole="header" numberOfLines={1}>
              {title}
            </Text>
            <Tap onPress={onClose} accessibilityRole="button" accessibilityLabel="Close" hitSlop={6} style={styles.close}>
              <Ionicons name="close" size={22} color={COLORS.text2} />
            </Tap>
          </View>
          <ScrollView contentContainerStyle={styles.sheetBody} keyboardShouldPersistTaps="handled">
            {children}
          </ScrollView>
          {footer ? <View style={styles.sheetFoot}>{footer}</View> : null}
        </View>
      </View>
    </Modal>
  );
}

// ---------------------------------------------------------------- ChipGrid

/** Pick one of many short options (trigger button, module type). Wraps. */
export function ChipGrid<T extends string | number>({
  options,
  value,
  onChange,
  label,
  accessibilityLabel,
}: {
  options: readonly T[];
  value: T | null | undefined;
  onChange: (v: T) => void;
  label?: (v: T) => string;
  accessibilityLabel?: string;
}) {
  return (
    <View style={styles.chipGrid} accessibilityRole="radiogroup" accessibilityLabel={accessibilityLabel}>
      {options.map((o) => {
        const active = o === value;
        return (
          <Tap
            key={String(o)}
            accessibilityRole="radio"
            accessibilityState={{ selected: active }}
            onPress={() => onChange(o)}
            style={[styles.gridChip, active && styles.gridChipActive]}
          >
            <Text style={[styles.gridChipText, active && styles.gridChipTextActive]} numberOfLines={1}>
              {label ? label(o) : String(o)}
            </Text>
          </Tap>
        );
      })}
    </View>
  );
}

// ---------------------------------------------------------------- saved state

/** One quiet line: saved to the bridge, saving, or kept on this device only. */
export function SaveState({ style }: { style?: StyleProp<ViewStyle> }) {
  const { state, pending, syncNow } = useLibrary();
  const now = useNow(5000);
  let icon: keyof typeof Ionicons.glyphMap = "checkmark-circle-outline";
  let color: string = COLORS.text3;
  let text: string;
  if (state.wiped) {
    icon = "alert-circle-outline";
    color = COLORS.warningText;
    text = "The bridge's library was erased or replaced: choose below";
  } else if (state.conflict) {
    icon = "git-compare-outline";
    color = COLORS.warningText;
    text = "Changed here and on the bridge: choose above";
  } else if (state.refused) {
    icon = "alert-circle-outline";
    color = COLORS.armedText;
    text = state.refused;
  } else if (state.busy && pending && state.reach !== "unreachable") {
    icon = "sync-outline";
    text = "Saving to the bridge";
  } else if (pending) {
    icon = "phone-portrait-outline";
    color = COLORS.warningText;
    text =
      state.reach === "unsupported"
        ? "On this device only: the bridge firmware has no library store"
        : state.reach === "unreachable"
          ? "On this device only: not saved to the bridge yet (bridge not reachable)"
          : "Not saved to the bridge yet";
  } else if (state.reach === "unsupported") {
    icon = "information-circle-outline";
    text = "The bridge firmware has no library store; kept on this device";
  } else if (state.reach === "unreachable") {
    icon = "cloud-offline-outline";
    text = state.syncedAt ? `Bridge not reachable; this copy was in step ${formatAge(now - state.syncedAt)} ago` : "Bridge not reachable; working on this device's copy";
  } else if (state.syncedAt) {
    text = "Saved to the bridge";
  } else {
    icon = "sync-outline";
    text = "Reading the library from the bridge";
  }
  return (
    <Tap
      onPress={syncNow}
      accessibilityRole="button"
      accessibilityLabel={`${text}. Tap to sync now.`}
      style={[styles.saveState, style]}
      pressedStyle={{ opacity: 0.6 }}
    >
      <Ionicons name={icon} size={15} color={color} />
      <Text style={[styles.saveText, { color }]} numberOfLines={2}>
        {text}
      </Text>
    </Tap>
  );
}

const count = (lib: Library) => {
  const n = lib.scenes.length;
  const cues = lib.shows.reduce((k, s) => k + (s.inventory?.length ?? 0), lib.inventory.length); // cue maps are per show (top level: legacy)
  const parts = [`${n} scene${n === 1 ? "" : "s"}`, `${lib.shows.length} show${lib.shows.length === 1 ? "" : "s"}`, `${cues} cue${cues === 1 ? "" : "s"}`];
  if (lib.stock?.length) parts.push(`${lib.stock.length} stock item${lib.stock.length === 1 ? "" : "s"}`);
  return parts.join(", ");
};

/** Shown when the bridge's store went back to an older rev (erased, or replaced from elsewhere). */
function WipedBanner() {
  const { state, resolveWiped } = useLibrary();
  const w = state.wiped;
  if (!w) return null;
  return (
    <View style={styles.conflict} accessibilityRole="alert">
      <View style={styles.conflictHead}>
        <Ionicons name="alert-circle-outline" size={20} color={COLORS.warningText} />
        <Text style={styles.conflictTitle}>{"The bridge's library was erased or replaced"}</Text>
      </View>
      <Text style={styles.conflictText}>
        The bridge now has an older or empty library ({count(w.remote)}). This device has {count(state.local)}. Nothing has been overwritten. Which one should
        be kept?
      </Text>
      <View style={styles.stackButtons}>
        <Button label="Put this device's copy on the bridge" icon="cloud-upload-outline" onPress={() => resolveWiped("mine")} style={styles.wide} />
        <Button label="Use the bridge's" icon="cloud-download-outline" onPress={() => resolveWiped("theirs")} style={styles.wide} />
      </View>
    </View>
  );
}

/** Shown while a save found the same item changed on the bridge, or the bridge's store went back. */
export function ConflictBanner() {
  const { state, lib, resolveConflict } = useLibrary();
  const c = state.conflict;
  if (state.wiped) return <WipedBanner />;
  if (!c) return null;
  const names = c.keys.map((k) => {
    const mine = describeKey(k, lib, c.remote);
    const theirs = describeKey(k, c.remote, null);
    return mine === theirs || !findItem(c.remote, k) ? mine + (findItem(c.remote, k) ? "" : " (deleted on the bridge)") : `${mine} (on the bridge: ${theirs})`;
  });
  return (
    <View style={styles.conflict} accessibilityRole="alert">
      <View style={styles.conflictHead}>
        <Ionicons name="git-compare-outline" size={20} color={COLORS.warningText} />
        <Text style={styles.conflictTitle}>Changed on the bridge while you were editing</Text>
      </View>
      <Text style={styles.conflictText}>
        {names.join(", ")} {names.length > 1 ? "were" : "was"} also changed somewhere else (another device or the assistant on the Mac). Nothing is lost
        until you choose. Which version should be kept?
      </Text>
      <View style={styles.conflictButtons}>
        <Button label="Keep mine" icon="phone-portrait-outline" onPress={() => resolveConflict("mine")} style={styles.flex} />
        <Button label="Use the newer one" icon="cloud-download-outline" onPress={() => resolveConflict("theirs")} style={styles.flex} />
      </View>
    </View>
  );
}

// ---------------------------------------------------------------- cue picker

/**
 * Channel chips, then the 18 cues of the chosen channel with the firework
 * from the inventory and, when the module is live, its continuity.
 */
export function CuePicker({
  lib,
  status,
  channel,
  cue,
  onPick,
  usedHere,
}: {
  lib: Library;
  status: BridgeStatus | null;
  channel: number | null;
  cue: number | null;
  onPick: (channel: number, cue: number) => void;
  /** "channel/cue" keys already used by other events in this scene. */
  usedHere?: Set<string>;
}) {
  const [ch, setCh] = useState<number | null>(channel);
  const infos = channelInfos(lib, status, ch !== null ? [ch] : []);
  const info = infos.find((i) => i.channel === ch) ?? null;
  const cont = info ? liveContinuity(info) : null;
  const { width } = useLayout();
  return (
    <View style={styles.picker}>
      <Text style={styles.fieldLabel}>Channel</Text>
      <View style={styles.chipGrid}>
        {infos.map((i) => {
          const active = i.channel === ch;
          return (
            <Tap
              key={i.channel}
              onPress={() => setCh(i.channel)}
              accessibilityRole="radio"
              accessibilityState={{ selected: active }}
              accessibilityLabel={`Channel ${i.channel}, ${i.label}${i.live.length ? ", live" : ""}`}
              style={[styles.chChip, active && styles.gridChipActive]}
            >
              <Text style={[styles.gridChipText, active && styles.gridChipTextActive]}>Ch {i.channel}</Text>
              <Text style={styles.chChipSub} numberOfLines={1}>
                {i.live.length ? "● " : ""}
                {i.label}
              </Text>
            </Tap>
          );
        })}
      </View>
      <Field
        label="Other channel"
        value={ch !== null && !infos.some((i) => i.channel === ch && (i.planned || i.live.length)) ? ch : undefined}
        format={(v) => (v === undefined ? "" : String(v))}
        parse={asOptInt(0, 199)}
        onCommit={(v) => v !== undefined && setCh(v)}
        placeholder="0-199"
        keyboardType="number-pad"
      />
      {ch !== null ? (
        <>
          <Text style={styles.fieldLabel}>
            Cue on channel {ch}
            {cont ? "  ·  ● continuity from the live module" : ""}
          </Text>
          <View style={[styles.cueList, width >= 600 && styles.cueListTwo]}>
            {Array.from({ length: CUES_PER_CHANNEL }, (_, k) => k + 1).map((n) => {
              const item = inventoryAt(lib, ch, n);
              const active = ch === channel && n === cue;
              const used = usedHere?.has(`${ch}/${n}`);
              return (
                <Tap
                  key={n}
                  onPress={() => onPick(ch, n)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  accessibilityLabel={`Cue ${n}${item ? `, ${cueName(item)}` : ", nothing in the inventory"}${used ? ", already used in this scene" : ""}`}
                  style={[styles.cueRow, width >= 600 && styles.cueRowTwo, active && styles.gridChipActive]}
                >
                  <Text style={styles.cueNum}>{n}</Text>
                  {cont ? <View style={[styles.dot, { backgroundColor: cont.has(n) ? COLORS.continuity : COLORS.surface3 }]} /> : null}
                  <Text style={[styles.cueName, !item && styles.cueEmpty]} numberOfLines={1}>
                    {item ? cueName(item) : "empty"}
                    {item?.duration_s ? <Text style={styles.cueDur}>  {item.duration_s} s</Text> : null}
                  </Text>
                  {used ? <Text style={styles.used}>in use</Text> : null}
                </Tap>
              );
            })}
          </View>
        </>
      ) : (
        <Text style={styles.fieldHint}>Pick a channel. Plan modules under Cues to list them here, even with the remote off.</Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  stepper: { flexDirection: "row", alignItems: "center", gap: SPACE.sm },
  stepperText: { ...TYPE.headline, color: COLORS.text, minWidth: 56, textAlign: "center", ...TYPE.num },
  flex: { flex: 1, paddingHorizontal: SPACE.sm },
  wide: { paddingHorizontal: SPACE.sm },
  stackButtons: { gap: SPACE.sm },
  field: { gap: SPACE.xs },
  fieldLabel: { ...TYPE.caption, color: COLORS.text2 },
  fieldHint: { ...TYPE.caption, color: COLORS.text3, fontWeight: "400" },
  fieldError: { ...TYPE.caption, color: COLORS.armedText },
  input: {
    minHeight: TOUCH,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.hairlineStrong,
    backgroundColor: COLORS.surface2,
    color: COLORS.text,
    fontSize: 17,
    paddingHorizontal: SPACE.md,
    minWidth: 0,
  },
  inputError: { borderColor: COLORS.danger },
  scrim: { flex: 1, backgroundColor: COLORS.scrim },
  scrimPhone: { justifyContent: "flex-end" },
  scrimCenter: { justifyContent: "center", alignItems: "center" },
  sheet: { backgroundColor: COLORS.surface1, borderRadius: RADIUS.xl, overflow: "hidden", ...ELEVATION.floating },
  sheetPhone: { borderBottomLeftRadius: 0, borderBottomRightRadius: 0 },
  sheetHead: {
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: SPACE.lg,
    paddingRight: SPACE.sm,
    paddingVertical: SPACE.sm,
    borderBottomWidth: HAIRLINE,
    borderBottomColor: COLORS.hairlineStrong,
  },
  sheetTitle: { ...TYPE.title, color: COLORS.text, flex: 1 },
  close: { width: TOUCH_MIN, height: TOUCH_MIN, alignItems: "center", justifyContent: "center" },
  sheetBody: { padding: SPACE.lg, gap: SPACE.lg },
  sheetFoot: { padding: SPACE.lg, paddingTop: SPACE.sm, gap: SPACE.sm, borderTopWidth: HAIRLINE, borderTopColor: COLORS.hairline },
  chipGrid: { flexDirection: "row", flexWrap: "wrap", gap: SPACE.xs },
  gridChip: {
    minWidth: 48,
    minHeight: TOUCH_MIN,
    paddingHorizontal: SPACE.md,
    borderRadius: RADIUS.sm,
    backgroundColor: COLORS.surface2,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "transparent",
  },
  gridChipActive: { backgroundColor: COLORS.surface3, borderColor: COLORS.accent },
  gridChipText: { ...TYPE.headline, color: COLORS.text2, ...TYPE.num },
  gridChipTextActive: { color: COLORS.text, fontWeight: "700" },
  chChip: {
    minHeight: TOUCH_MIN,
    maxWidth: 170,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.xs,
    borderRadius: RADIUS.sm,
    backgroundColor: COLORS.surface2,
    borderWidth: 1,
    borderColor: "transparent",
    justifyContent: "center",
  },
  chChipSub: { ...TYPE.caption, fontSize: 11, color: COLORS.text3 },
  saveState: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 28, alignSelf: "flex-start" },
  saveText: { ...TYPE.caption, fontWeight: "500", flexShrink: 1 },
  conflict: {
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    borderColor: COLORS.warning,
    backgroundColor: COLORS.warningTint,
    padding: SPACE.lg,
    gap: SPACE.md,
  },
  conflictHead: { flexDirection: "row", alignItems: "center", gap: SPACE.sm },
  conflictTitle: { ...TYPE.headline, color: COLORS.warningText, flex: 1 },
  conflictText: { ...TYPE.callout, color: COLORS.text },
  conflictButtons: { flexDirection: "row", gap: SPACE.sm, flexWrap: "wrap" },
  picker: { gap: SPACE.md },
  cueList: { gap: SPACE.xxs },
  cueListTwo: { flexDirection: "row", flexWrap: "wrap", columnGap: SPACE.sm },
  cueRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.sm,
    minHeight: TOUCH_MIN,
    paddingHorizontal: SPACE.md,
    borderRadius: RADIUS.sm,
    backgroundColor: COLORS.surface2,
    borderWidth: 1,
    borderColor: "transparent",
  },
  cueRowTwo: { width: "49%" },
  cueNum: { ...TYPE.headline, color: COLORS.text, width: 26, ...TYPE.num },
  dot: { width: 10, height: 10, borderRadius: 5 },
  cueName: { ...TYPE.callout, color: COLORS.text, flex: 1, minWidth: 0 },
  cueEmpty: { color: COLORS.text3 },
  cueDur: { ...TYPE.caption, color: COLORS.text3 },
  used: { ...TYPE.caption, color: COLORS.warningText },
});

/** A rack's sideways angle and fan, 5 degrees a step. */
export function AngleSteppers({ value, onChange }: { value: Angles; onChange: (v: Angles) => void }) {
  const { lean, fan } = value;
  return (
    <>
      <Stepper
        label="Tube angle, sideways"
        text={lean ? `${Math.abs(lean)}° ${lean < 0 ? "left" : "right"}` : "Straight up"}
        canLess={lean > -RACK_ANGLE_MAX}
        canMore={lean < RACK_ANGLE_MAX}
        onStep={(d) => onChange({ fan, lean: Math.max(-RACK_ANGLE_MAX, Math.min(RACK_ANGLE_MAX, lean + 5 * d)) })}
        hint="The whole rack leans, seen from the front."
      />
      <Stepper
        label="Fan"
        text={fan ? `${fan}° at the ends` : "None"}
        canLess={fan > 0}
        canMore={fan < RACK_ANGLE_MAX}
        onStep={(d) => onChange({ lean, fan: Math.max(0, Math.min(RACK_ANGLE_MAX, fan + 5 * d)) })}
        hint="The end tubes lean outwards, the middle ones stay straight."
      />
    </>
  );
}
