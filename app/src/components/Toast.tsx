/**
 * Toast / snackbar for command results, so a reply never shifts the layout.
 * One toast at a time; a new one replaces the old. Tap to dismiss.
 * Slides up and fades in (fades only with reduced motion). Announced to
 * screen readers.
 */
import Ionicons from "@expo/vector-icons/Ionicons";
import { createContext, PropsWithChildren, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AccessibilityInfo, Animated, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useLayout } from "../hooks/useLayout";
import { useReducedMotion } from "../hooks/useReducedMotion";
import { COLORS, ELEVATION, RADIUS, SPACE, TYPE } from "../theme";

export type ToastKind = "success" | "error" | "info" | "pending";

export interface ToastSpec {
  kind: ToastKind;
  title: string;
  detail?: string | null;
  /** ms; default 3.5 s, 6 s for errors, until replaced for pending. */
  duration?: number;
}

interface ToastValue {
  show: (t: ToastSpec) => void;
  hide: () => void;
}

const ToastContext = createContext<ToastValue>({ show: () => undefined, hide: () => undefined });

const ICON: Record<ToastKind, keyof typeof Ionicons.glyphMap> = {
  success: "checkmark-circle",
  error: "alert-circle",
  info: "information-circle",
  pending: "time",
};
const TINT: Record<ToastKind, string> = {
  success: COLORS.ok,
  error: COLORS.danger,
  info: COLORS.text2,
  pending: COLORS.text2,
};

/** Height of the phone tab bar above the bottom inset (see navigation/TabBar.tsx). */
export const TAB_BAR_HEIGHT = 60;

/** Height of the phone's run bar above the tab bar (0 when hidden), so a toast never covers its STOP. */
let runBarHeight = 0;
const runBarListeners = new Set<() => void>();
export function setRunBarHeight(h: number) {
  if (h === runBarHeight) return;
  runBarHeight = h;
  runBarListeners.forEach((l) => l());
}
const subscribeRunBar = (l: () => void) => {
  runBarListeners.add(l);
  return () => runBarListeners.delete(l);
};

export function ToastProvider({ children }: PropsWithChildren) {
  const [toast, setToast] = useState<(ToastSpec & { id: number }) | null>(null);
  const [anim] = useState(() => new Animated.Value(0));
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const nextId = useRef(1);
  const reduced = useReducedMotion();
  const insets = useSafeAreaInsets();
  const { nav } = useLayout();
  const runBar = useSyncExternalStore(subscribeRunBar, () => runBarHeight);

  const hide = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    Animated.timing(anim, { toValue: 0, duration: 160, useNativeDriver: Platform.OS !== "web" }).start(({ finished }) => {
      if (finished) setToast(null);
    });
  }, [anim]);

  const show = useCallback(
    (t: ToastSpec) => {
      if (timer.current) clearTimeout(timer.current);
      setToast({ ...t, id: nextId.current++ });
      Animated.timing(anim, { toValue: 1, duration: 200, useNativeDriver: Platform.OS !== "web" }).start();
      AccessibilityInfo.announceForAccessibility(t.detail ? `${t.title}. ${t.detail}` : t.title);
      const ms = t.duration ?? (t.kind === "error" ? 6000 : t.kind === "pending" ? 0 : 3500);
      timer.current = ms > 0 ? setTimeout(hide, ms) : null;
    },
    [anim, hide],
  );

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const value = useMemo(() => ({ show, hide }), [show, hide]);
  const bottom = (nav === "tabs" ? TAB_BAR_HEIGHT + runBar + insets.bottom : insets.bottom) + SPACE.md;

  return (
    <ToastContext.Provider value={value}>
      {children}
      {toast ? (
        <View pointerEvents="box-none" style={[styles.host, { bottom }]}>
          <Animated.View
            style={[
              styles.toastWrap,
              {
                opacity: anim,
                transform: reduced ? [] : [{ translateY: anim.interpolate({ inputRange: [0, 1], outputRange: [24, 0] }) }],
              },
            ]}
          >
            <Pressable
              onPress={hide}
              accessibilityRole="alert"
              accessibilityLabel={toast.detail ? `${toast.title}. ${toast.detail}` : toast.title}
              accessibilityHint="Tap to dismiss"
              style={[styles.toast, { borderColor: toast.kind === "error" ? COLORS.danger : COLORS.hairlineStrong }]}
            >
              <Ionicons name={ICON[toast.kind]} size={22} color={TINT[toast.kind]} />
              <View style={styles.texts}>
                <Text style={styles.title} numberOfLines={2}>
                  {toast.title}
                </Text>
                {toast.detail ? (
                  <Text style={styles.detail} numberOfLines={3}>
                    {toast.detail}
                  </Text>
                ) : null}
              </View>
            </Pressable>
          </Animated.View>
        </View>
      ) : null}
    </ToastContext.Provider>
  );
}

export function useToast(): ToastValue {
  return useContext(ToastContext);
}

const styles = StyleSheet.create({
  host: { position: "absolute", left: 0, right: 0, alignItems: "center", paddingHorizontal: SPACE.lg },
  toastWrap: { width: "100%", maxWidth: 520 },
  toast: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.md,
    minHeight: 56,
    paddingHorizontal: SPACE.lg,
    paddingVertical: SPACE.md,
    borderRadius: RADIUS.lg,
    backgroundColor: COLORS.surface3,
    borderWidth: 1,
    ...ELEVATION.floating,
  },
  texts: { flex: 1, minWidth: 0 },
  title: { ...TYPE.headline, color: COLORS.text },
  detail: { ...TYPE.caption, color: COLORS.text2, marginTop: 2 },
});
