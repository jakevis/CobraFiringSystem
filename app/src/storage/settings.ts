import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";

import { DEFAULT_ADDRESS, usableIp } from "../lib/address";
import { UNIT_OPTIONS, Units } from "../lib/units";

export interface AppSettings {
  /** Host name or IP of the bridge (http is implied). */
  address: string;
  /** Status poll interval while the app is in the foreground. */
  pollMs: number;
  /**
   * The bridge's IP, learned from its `net` line (or typed in Settings), tried
   * when the name in `address` fails twice in a row.
   */
  fallbackIp: string | null;
  /** The address `fallbackIp` belongs to; the IP is used only for that address. */
  fallbackFor: string | null;
  /** How lengths are shown and typed (the library always stores metres). */
  units: Units;
  /** The show last picked on Library Cues and Stock and on Modules Wire up (whose cue map they show). */
  cueShowId: string | null;
  /** The show last uploaded with "Send to remote" (named on the "Load waiting for the remote" card). */
  driveShowId: string | null;
  /** Live preview on the script page, phones (off until turned on). */
  previewPhone: boolean;
  /** Live preview on the script page, iPad and wide web windows (on until turned off). */
  previewWide: boolean;
}

export const POLL_OPTIONS = [500, 1000, 2000, 5000] as const;

export const DEFAULT_SETTINGS: AppSettings = {
  address: DEFAULT_ADDRESS,
  pollMs: 1000,
  fallbackIp: null,
  fallbackFor: null,
  units: "m",
  cueShowId: null,
  driveShowId: null,
  previewPhone: false,
  previewWide: true,
};

const KEY = "cobra-bridge.settings.v1";

/**
 * Web only: `?bridge=<address>` in the page URL picks the bridge address
 * (handy when opening the web build from a phone). Null elsewhere.
 */
export function webAddressFromUrl(): string | null {
  if (Platform.OS !== "web" || typeof window === "undefined") return null;
  try {
    const v = new URLSearchParams(window.location.search).get("bridge");
    return v && v.trim() ? v.trim() : null;
  } catch {
    return null;
  }
}

export async function loadSettings(): Promise<AppSettings> {
  let s = DEFAULT_SETTINGS;
  try {
    const raw = await AsyncStorage.getItem(KEY);
    if (raw) {
      const v = JSON.parse(raw) as Partial<AppSettings>;
      s = {
        address: typeof v.address === "string" && v.address.trim() ? v.address.trim() : DEFAULT_SETTINGS.address,
        pollMs:
          typeof v.pollMs === "number" && (POLL_OPTIONS as readonly number[]).includes(v.pollMs)
            ? v.pollMs
            : DEFAULT_SETTINGS.pollMs,
        fallbackIp: typeof v.fallbackIp === "string" ? usableIp(v.fallbackIp) : null,
        fallbackFor: typeof v.fallbackFor === "string" ? v.fallbackFor : null,
        units: UNIT_OPTIONS.includes(v.units as Units) ? (v.units as Units) : DEFAULT_SETTINGS.units,
        cueShowId: typeof v.cueShowId === "string" ? v.cueShowId : null,
        driveShowId: typeof v.driveShowId === "string" ? v.driveShowId : null,
        previewPhone: typeof v.previewPhone === "boolean" ? v.previewPhone : DEFAULT_SETTINGS.previewPhone,
        previewWide: typeof v.previewWide === "boolean" ? v.previewWide : DEFAULT_SETTINGS.previewWide,
      };
    }
  } catch {
    s = DEFAULT_SETTINGS;
  }
  const fromUrl = webAddressFromUrl();
  if (fromUrl && fromUrl !== s.address) {
    s = { ...s, address: fromUrl };
    await saveSettings(s);
  }
  return s;
}

export async function saveSettings(s: AppSettings): Promise<void> {
  try {
    await AsyncStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // Settings are a convenience; failing to save must not break the app.
  }
}
