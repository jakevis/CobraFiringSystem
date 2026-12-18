/**
 * Cobra Bridge design system. Dark only: the app is used outdoors at night,
 * so backgrounds are near-black, text is bright but not pure white, and the
 * state colours (TEST blue, ARMED red, continuity green) carry the meaning
 * together with words and icons, never colour alone.
 *
 * Surfaces step up in lightness: bg (screen) < surface1 (grouped sections,
 * sidebar) < surface2 (tiles, inputs, controls) < surface3 (pressed, chips).
 * Separators are hairlines, not boxes.
 */
import { Platform, StyleSheet, TextStyle, ViewStyle } from "react-native";

export const COLORS = {
  bg: "#07090c",
  surface1: "#0f1318",
  surface2: "#161b22",
  surface3: "#202731",
  hairline: "rgba(255,255,255,0.08)",
  hairlineStrong: "rgba(255,255,255,0.16)",
  scrim: "rgba(0,0,0,0.6)",

  text: "#f1f3f6",
  text2: "#a9b2bd",
  text3: "#6f7a86",
  onColor: "#ffffff",

  /** Selection, focus and neutral emphasis. */
  accent: "#ff9f0a",
  accentTint: "rgba(255,159,10,0.15)",

  /** Remote in TEST: commands are sent, nothing fires. */
  test: "#3d8bff",
  testText: "#8dbaff",
  testTint: "rgba(61,139,255,0.14)",
  testDeep: "#0b2550",

  /** Remote ARMED: commands fire for real. */
  armed: "#ff3b30",
  armedText: "#ff8a80",
  armedTint: "rgba(255,59,48,0.15)",
  armedDeep: "#4d0c08",

  continuity: "#2fbf5b",
  continuityText: "#6ee08f",
  continuityTint: "rgba(47,191,91,0.15)",
  continuityCell: "#1e9e46",

  fired: "#d8352b",
  firedText: "#ff8a80",
  firedCell: "#b3261e",
  firing: "#ff4d40",
  /** Background of the event that has just fired (script timeline, run cards). */
  firedTint: "rgba(216,53,43,0.22)",

  warning: "#ffb020",
  warningText: "#ffc95c",
  warningTint: "rgba(255,176,32,0.15)",

  ok: "#30d158",
  danger: "#ff453a",

  cueEmpty: "#161c24",
  white: "#ffffff",
  black: "#000000",
} as const;

/** 4-point spacing scale. */
export const SPACE = {
  xxs: 2,
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  xxxl: 32,
} as const;

export const RADIUS = {
  xs: 6,
  sm: 10,
  md: 14,
  lg: 18,
  xl: 24,
  pill: 999,
} as const;

/** Minimum touch target (points); above the 44 pt guideline for gloves and the dark. */
export const TOUCH = 48;
/** Absolute minimum for small secondary targets. */
export const TOUCH_MIN = 44;

const tabular: TextStyle["fontVariant"] = ["tabular-nums"];

/**
 * Type scale. `num*` styles use tabular numerals for times, voltages and
 * counts so digits do not jitter as they change.
 */
export const TYPE = {
  largeTitle: { fontSize: 32, lineHeight: 38, fontWeight: "800", letterSpacing: 0.2 },
  title: { fontSize: 22, lineHeight: 28, fontWeight: "700" },
  headline: { fontSize: 17, lineHeight: 22, fontWeight: "600" },
  body: { fontSize: 16, lineHeight: 22, fontWeight: "400" },
  callout: { fontSize: 15, lineHeight: 20, fontWeight: "400" },
  caption: { fontSize: 13, lineHeight: 17, fontWeight: "500" },
  overline: { fontSize: 12, lineHeight: 16, fontWeight: "700", letterSpacing: 1.1, textTransform: "uppercase" },
  numDisplay: { fontSize: 56, lineHeight: 62, fontWeight: "800", fontVariant: tabular, letterSpacing: -0.5 },
  numLarge: { fontSize: 40, lineHeight: 46, fontWeight: "800", fontVariant: tabular },
  numTitle: { fontSize: 26, lineHeight: 30, fontWeight: "700", fontVariant: tabular },
  num: { fontVariant: tabular },
  mono: { fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }), fontSize: 12, lineHeight: 16 },
} satisfies Record<string, TextStyle>;

/** Elevation for floating layers (toast, sheet). Flat surfaces use tone, not shadow. */
export const ELEVATION = {
  floating: { boxShadow: "0px 10px 30px rgba(0,0,0,0.55)" },
  raised: { boxShadow: "0px 2px 10px rgba(0,0,0,0.35)" },
} satisfies Record<string, ViewStyle>;

export const HAIRLINE = StyleSheet.hairlineWidth;

/** Colours for the remote's mode, used by every TEST / ARMED indicator. */
export function modeColors(mode: "test" | "live" | null) {
  if (mode === "test") return { main: COLORS.test, text: COLORS.testText, tint: COLORS.testTint, deep: COLORS.testDeep };
  if (mode === "live") return { main: COLORS.armed, text: COLORS.armedText, tint: COLORS.armedTint, deep: COLORS.armedDeep };
  return { main: COLORS.text3, text: COLORS.text2, tint: COLORS.surface2, deep: COLORS.surface1 };
}

export type AppColors = typeof COLORS;
