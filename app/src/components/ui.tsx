/**
 * Shared UI primitives on the design system in theme.ts: pressables with
 * press feedback, buttons, chips, grouped sections with hairline rows,
 * segmented choices, tiles and empty states.
 */
import Ionicons from "@expo/vector-icons/Ionicons";
import { Children, Fragment, isValidElement, PropsWithChildren, ReactNode, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  PressableProps,
  StyleProp,
  StyleSheet,
  Text,
  TextStyle,
  View,
  ViewStyle,
} from "react-native";

import type { CustomIcon } from "./icons";
import { COLORS, HAIRLINE, RADIUS, SPACE, TOUCH, TOUCH_MIN, TYPE } from "../theme";

export type IconName = keyof typeof Ionicons.glyphMap;
/** An Ionicons name or one of the app's own icons (components/icons). */
export type AnyIcon = IconName | CustomIcon;

/** Renders an Ionicons glyph or a custom icon at the same size and colour. */
export function Glyph({ icon, size, color, filled }: { icon: AnyIcon; size: number; color: string; filled?: boolean }) {
  if (typeof icon === "string") return <Ionicons name={icon} size={size} color={color} />;
  const Icon = icon;
  return <Icon size={size} color={color} filled={filled} />;
}

/**
 * Pressable with a consistent pressed state (dimmed, slightly scaled) and a
 * minimum touch size. All tappable controls in the app use it.
 */
export function Tap({
  style,
  pressedStyle,
  children,
  ...rest
}: Omit<PressableProps, "style" | "children"> & {
  style?: StyleProp<ViewStyle>;
  pressedStyle?: StyleProp<ViewStyle>;
  children?: ReactNode;
}) {
  return (
    <Pressable
      {...rest}
      style={({ pressed }) => [style, pressed && !rest.disabled && (pressedStyle ?? ui.pressed)]}
    >
      {children}
    </Pressable>
  );
}

export type Tone = "neutral" | "accent" | "test" | "live" | "ok" | "warning" | "danger" | "continuity";

export const TONES: Record<Tone, { fg: string; bg: string; solid: string }> = {
  neutral: { fg: COLORS.text2, bg: COLORS.surface3, solid: COLORS.surface3 },
  accent: { fg: COLORS.accent, bg: COLORS.accentTint, solid: COLORS.accent },
  test: { fg: COLORS.testText, bg: COLORS.testTint, solid: COLORS.test },
  live: { fg: COLORS.armedText, bg: COLORS.armedTint, solid: COLORS.armed },
  ok: { fg: COLORS.continuityText, bg: COLORS.continuityTint, solid: COLORS.ok },
  continuity: { fg: COLORS.continuityText, bg: COLORS.continuityTint, solid: COLORS.continuity },
  warning: { fg: COLORS.warningText, bg: COLORS.warningTint, solid: COLORS.warning },
  danger: { fg: COLORS.armedText, bg: COLORS.armedTint, solid: COLORS.danger },
};

/** Status chip: tinted background, coloured text and optional icon. `solid` for strong emphasis. */
export function Chip({
  text,
  icon,
  tone = "neutral",
  solid,
  size = "md",
  style,
  accessibilityLabel,
}: {
  text: string;
  icon?: AnyIcon;
  tone?: Tone;
  solid?: boolean;
  size?: "sm" | "md" | "lg";
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
}) {
  const t = TONES[tone];
  const fg = solid ? (tone === "warning" ? COLORS.black : COLORS.onColor) : t.fg;
  const s = CHIP_SIZES[size];
  return (
    <View
      accessible={!!accessibilityLabel}
      accessibilityLabel={accessibilityLabel}
      style={[ui.chip, { backgroundColor: solid ? t.solid : t.bg, minHeight: s.h, paddingHorizontal: s.px }, style]}
    >
      {icon ? <Glyph icon={icon} size={s.icon} color={fg} /> : null}
      <Text style={[ui.chipText, { color: fg, fontSize: s.font }]} numberOfLines={1}>
        {text}
      </Text>
    </View>
  );
}
const CHIP_SIZES = {
  sm: { h: 22, px: 8, font: 12, icon: 12 },
  md: { h: 28, px: 10, font: 13, icon: 14 },
  lg: { h: 36, px: 14, font: 16, icon: 18 },
};

type ButtonVariant = "filled" | "tinted" | "plain" | "danger" | "warning";

export function Button({
  label,
  icon,
  onPress,
  disabled,
  loading,
  variant = "tinted",
  size = "md",
  style,
  accessibilityLabel,
  accessibilityHint,
}: {
  label: string;
  icon?: AnyIcon;
  onPress: () => void;
  disabled?: boolean;
  loading?: boolean;
  variant?: ButtonVariant;
  size?: "sm" | "md" | "lg";
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
  accessibilityHint?: string;
}) {
  const v = BUTTON_VARIANTS[variant];
  const h = size === "lg" ? 60 : size === "sm" ? TOUCH_MIN : TOUCH;
  return (
    <Tap
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: !!(disabled || loading), busy: !!loading }}
      disabled={disabled || loading}
      onPress={onPress}
      style={[
        ui.button,
        { backgroundColor: v.bg, minHeight: h, borderColor: v.border ?? "transparent" },
        (disabled || loading) && ui.disabled,
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={v.fg} />
      ) : (
        <>
          {icon ? <Glyph icon={icon} size={size === "lg" ? 22 : 19} color={v.fg} /> : null}
          <Text style={[ui.buttonText, { color: v.fg }, size === "lg" && ui.buttonTextLg]} numberOfLines={1}>
            {label}
          </Text>
        </>
      )}
    </Tap>
  );
}
const BUTTON_VARIANTS: Record<ButtonVariant, { bg: string; fg: string; border?: string }> = {
  filled: { bg: COLORS.accent, fg: COLORS.black },
  tinted: { bg: COLORS.surface3, fg: COLORS.text },
  plain: { bg: "transparent", fg: COLORS.accent },
  danger: { bg: COLORS.armed, fg: COLORS.onColor },
  warning: { bg: COLORS.warningTint, fg: COLORS.warningText, border: COLORS.warning },
};

export function IconButton({
  icon,
  onPress,
  accessibilityLabel,
  disabled,
  color = COLORS.text,
  style,
}: {
  icon: AnyIcon;
  onPress: () => void;
  accessibilityLabel: string;
  disabled?: boolean;
  color?: string;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <Tap
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={4}
      style={[ui.iconButton, disabled && ui.disabled, style]}
    >
      <Glyph icon={icon} size={22} color={color} />
    </Tap>
  );
}

/**
 * Tap, then tap again within 4 s to confirm. For non-firing actions that are
 * still disruptive (restart the bridge, refresh modules).
 */
export function ConfirmButton({
  label,
  confirmLabel,
  icon,
  onConfirm,
  disabled,
  loading,
  accessibilityHint,
  style,
  onArmedChange,
}: {
  label: string;
  confirmLabel: string;
  /** Called when the first tap arms the button and when it disarms (second tap or 4 s timeout). */
  onArmedChange?: (armed: boolean) => void;
  icon?: AnyIcon;
  onConfirm: () => void;
  disabled?: boolean;
  loading?: boolean;
  accessibilityHint?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const [armed, setArmed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const press = () => {
    if (timer.current) clearTimeout(timer.current);
    if (!armed) {
      setArmed(true);
      onArmedChange?.(true);
      timer.current = setTimeout(() => {
        setArmed(false);
        onArmedChange?.(false);
      }, 4000);
      return;
    }
    setArmed(false);
    onArmedChange?.(false);
    onConfirm();
  };
  return (
    <Button
      label={armed ? confirmLabel : label}
      icon={armed ? "alert-circle" : icon}
      onPress={press}
      disabled={disabled}
      loading={loading}
      variant={armed ? "warning" : "tinted"}
      style={style}
      accessibilityHint={accessibilityHint ?? "Tap, then tap again to confirm"}
    />
  );
}

/**
 * A grouped section: an overline title, then rows on one rounded surface
 * separated by hairlines (no box per row). Optional footer note.
 */
export function Section({
  title,
  right,
  footer,
  children,
  style,
  flush,
  plain,
}: PropsWithChildren<{
  title?: string;
  right?: ReactNode;
  footer?: ReactNode;
  style?: StyleProp<ViewStyle>;
  /** No inner padding (for full-bleed content such as a grid). */
  flush?: boolean;
  /** Rows only: no surface (inside a Tile). */
  plain?: boolean;
}>) {
  const items = Children.toArray(children).filter((c) => c !== "");
  return (
    <View style={[ui.section, style]}>
      {title || right ? (
        <View style={ui.sectionHead}>
          {title ? (
            <Text style={ui.sectionTitle} accessibilityRole="header">
              {title}
            </Text>
          ) : (
            <View />
          )}
          {right}
        </View>
      ) : null}
      {items.length ? (
        <View style={[ui.group, flush && { paddingHorizontal: 0 }, plain && ui.groupPlain]}>
          {items.map((c, i) => (
            <Fragment key={isValidElement(c) && c.key !== null ? c.key : i}>
              {i > 0 ? <View style={ui.separator} /> : null}
              {c}
            </Fragment>
          ))}
        </View>
      ) : null}
      {footer ? (typeof footer === "string" ? <Text style={ui.sectionFooter}>{footer}</Text> : footer) : null}
    </View>
  );
}

/** Block inside a Section that is not a label/value row (controls, grids). */
export function SectionBlock({ children, style }: PropsWithChildren<{ style?: StyleProp<ViewStyle> }>) {
  return <View style={[ui.block, style]}>{children}</View>;
}

/** Label / value row with optional leading icon, inside a Section. */
export function Row({
  label,
  value,
  icon,
  iconColor,
  valueStyle,
  onPress,
  accessory,
  numeric,
}: {
  label: string;
  value?: ReactNode;
  icon?: AnyIcon;
  iconColor?: string;
  valueStyle?: StyleProp<TextStyle>;
  onPress?: () => void;
  accessory?: ReactNode;
  numeric?: boolean;
}) {
  const body = (
    <>
      {icon ? <View style={ui.rowIcon}><Glyph icon={icon} size={20} color={iconColor ?? COLORS.text2} /></View> : null}
      <Text style={ui.rowLabel} numberOfLines={1}>
        {label}
      </Text>
      {typeof value === "string" || typeof value === "number" ? (
        <Text style={[ui.rowValue, numeric && TYPE.num, valueStyle]} numberOfLines={2} selectable>
          {value}
        </Text>
      ) : (
        <View style={ui.rowValueNode}>{value}</View>
      )}
      {accessory}
      {onPress ? <Ionicons name="chevron-forward" size={18} color={COLORS.text3} /> : null}
    </>
  );
  if (onPress) {
    return (
      <Tap onPress={onPress} accessibilityRole="button" style={ui.row} pressedStyle={ui.rowPressed}>
        {body}
      </Tap>
    );
  }
  return (
    <View style={ui.row} accessible accessibilityLabel={`${label}: ${typeof value === "string" || typeof value === "number" ? value : ""}`}>
      {body}
    </View>
  );
}

/** Segmented single-select (igniter, voltage, poll interval). Wraps on narrow widths. */
export function Segmented<T extends string | number>({
  options,
  value,
  onChange,
  label,
  disabled,
  accessibilityLabel,
  compact,
}: {
  options: readonly T[];
  value: T | null;
  onChange: (next: T) => void;
  label?: (v: T) => string;
  disabled?: boolean;
  accessibilityLabel?: string;
  /** Tighter segments, so more fit on one line on a phone. */
  compact?: boolean;
}) {
  return (
    <View style={ui.segmented} accessibilityRole="radiogroup" accessibilityLabel={accessibilityLabel}>
      {options.map((o) => {
        const active = o === value;
        return (
          <Tap
            key={String(o)}
            accessibilityRole="radio"
            accessibilityState={{ selected: active, disabled }}
            disabled={disabled}
            onPress={() => onChange(o)}
            style={[ui.segment, compact && ui.segmentCompact, active && ui.segmentActive, disabled && ui.disabled]}
          >
            <Text style={[ui.segmentText, compact && ui.segmentTextCompact, active && ui.segmentTextActive]} numberOfLines={1}>
              {label ? label(o) : String(o)}
            </Text>
          </Tap>
        );
      })}
    </View>
  );
}

/** Dashboard tile (tablet Status). */
export function Tile({
  title,
  icon,
  right,
  children,
  style,
}: PropsWithChildren<{ title: string; icon?: AnyIcon; right?: ReactNode; style?: StyleProp<ViewStyle> }>) {
  return (
    <View style={[ui.tile, style]}>
      <View style={ui.tileHead}>
        {icon ? <Glyph icon={icon} size={16} color={COLORS.text2} /> : null}
        <Text style={ui.tileTitle} accessibilityRole="header" numberOfLines={1}>
          {title}
        </Text>
        <View style={{ flex: 1 }} />
        {right}
      </View>
      {children}
    </View>
  );
}

/** Empty or error state: icon, title, one line saying what to do, optional action. */
export function EmptyState({
  icon,
  title,
  message,
  tone = "neutral",
  action,
  compact,
}: {
  icon: AnyIcon;
  title: string;
  message: string;
  tone?: Tone;
  action?: { label: string; icon?: AnyIcon; onPress: () => void };
  compact?: boolean;
}) {
  const t = TONES[tone];
  return (
    <View style={[ui.empty, compact && ui.emptyCompact]} accessible accessibilityLabel={`${title}. ${message}`}>
      <View style={[ui.emptyIcon, { backgroundColor: t.bg }]}>
        <Glyph icon={icon} size={32} color={tone === "neutral" ? COLORS.text2 : t.fg} />
      </View>
      <Text style={ui.emptyTitle}>{title}</Text>
      <Text style={ui.emptyText}>{message}</Text>
      {action ? <Button label={action.label} icon={action.icon} onPress={action.onPress} style={ui.emptyAction} /> : null}
    </View>
  );
}

export function Muted({ children, style }: PropsWithChildren<{ style?: StyleProp<TextStyle> }>) {
  return <Text style={[ui.muted, style]}>{children}</Text>;
}

export const ui = StyleSheet.create({
  pressed: { opacity: 0.7, transform: [{ scale: 0.98 }] },
  disabled: { opacity: 0.38 },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    justifyContent: "center",
    borderRadius: RADIUS.pill,
  },
  chipText: { fontWeight: "700", letterSpacing: 0.3, ...TYPE.num },
  button: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: SPACE.sm,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    paddingHorizontal: SPACE.lg,
  },
  buttonText: { ...TYPE.headline, fontWeight: "700" },
  buttonTextLg: { fontSize: 19, letterSpacing: 0.5 },
  iconButton: {
    width: TOUCH_MIN,
    height: TOUCH_MIN,
    borderRadius: RADIUS.pill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: COLORS.surface2,
  },
  section: { gap: SPACE.sm },
  sectionHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: SPACE.xs,
    minHeight: 20,
  },
  sectionTitle: { ...TYPE.overline, color: COLORS.text3 },
  sectionFooter: { ...TYPE.caption, color: COLORS.text3, paddingHorizontal: SPACE.xs, fontWeight: "400" },
  group: {
    backgroundColor: COLORS.surface1,
    borderRadius: RADIUS.lg,
    paddingHorizontal: SPACE.lg,
    overflow: "hidden",
  },
  groupPlain: { backgroundColor: "transparent", paddingHorizontal: 0, borderRadius: 0 },
  separator: { height: HAIRLINE, backgroundColor: COLORS.hairlineStrong },
  block: { paddingVertical: SPACE.md, gap: SPACE.md },
  row: { flexDirection: "row", alignItems: "center", gap: SPACE.md, minHeight: TOUCH, paddingVertical: SPACE.sm },
  rowPressed: { opacity: 0.6 },
  rowIcon: { width: 22 },
  rowLabel: { ...TYPE.body, color: COLORS.text2, flexShrink: 0, maxWidth: "55%" },
  rowValue: { ...TYPE.body, color: COLORS.text, fontWeight: "600", flex: 1, textAlign: "right" },
  rowValueNode: { flex: 1, alignItems: "flex-end" },
  segmented: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: SPACE.xs,
    padding: SPACE.xs,
    borderRadius: RADIUS.md,
    backgroundColor: COLORS.surface2,
  },
  segment: {
    flexGrow: 1,
    minWidth: 64,
    minHeight: TOUCH_MIN,
    paddingHorizontal: SPACE.md,
    borderRadius: RADIUS.sm,
    alignItems: "center",
    justifyContent: "center",
  },
  segmentCompact: { minWidth: 0, flexBasis: 0, paddingHorizontal: SPACE.xxs },
  segmentTextCompact: { fontSize: 15 },
  segmentActive: { backgroundColor: COLORS.surface3, borderWidth: 1, borderColor: COLORS.accent },
  segmentText: { ...TYPE.headline, color: COLORS.text2, ...TYPE.num },
  segmentTextActive: { color: COLORS.text, fontWeight: "700" },
  tile: {
    backgroundColor: COLORS.surface1,
    borderRadius: RADIUS.lg,
    padding: SPACE.lg,
    gap: SPACE.md,
    borderWidth: HAIRLINE,
    borderColor: COLORS.hairline,
  },
  tileHead: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, minHeight: 24 },
  tileTitle: { ...TYPE.overline, color: COLORS.text3 },
  empty: { alignItems: "center", gap: SPACE.sm, paddingVertical: SPACE.xxxl * 1.5, paddingHorizontal: SPACE.xl },
  emptyCompact: { paddingVertical: SPACE.xxl },
  emptyIcon: { width: 64, height: 64, borderRadius: 32, alignItems: "center", justifyContent: "center", marginBottom: SPACE.xs },
  emptyTitle: { ...TYPE.title, color: COLORS.text, textAlign: "center" },
  emptyText: { ...TYPE.callout, color: COLORS.text2, textAlign: "center", maxWidth: 420 },
  emptyAction: { marginTop: SPACE.md, alignSelf: "center" },
  muted: { ...TYPE.callout, color: COLORS.text2 },
});
