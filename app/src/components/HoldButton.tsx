/**
 * Press-and-hold to confirm. While the finger is down a fill rises (or runs
 * across) for `holdMs`; when it completes there is a heavy haptic tap, and
 * releasing on the button then calls `onConfirm` once. Releasing early,
 * sliding off, or a scroll taking over the touch cancels: nothing is sent.
 */
import { ReactNode, useEffect, useRef, useState } from "react";
import { Animated, Easing, Platform, Pressable, StyleProp, StyleSheet, ViewStyle } from "react-native";

import { haptics } from "../lib/haptics";

export const HOLD_MS = 600;

const NATIVE = Platform.OS !== "web";

export function HoldButton({
  onConfirm,
  disabled,
  holdMs = HOLD_MS,
  fillColor,
  direction = "up",
  style,
  pressedStyle,
  children,
  accessibilityLabel,
  accessibilityHint = "Press and hold until the fill completes, then release, to confirm",
}: {
  onConfirm: () => void;
  disabled?: boolean;
  holdMs?: number;
  fillColor: string;
  /** "up": fills from the bottom (cues); "right": fills from the left (wide buttons). */
  direction?: "up" | "right";
  style?: StyleProp<ViewStyle>;
  pressedStyle?: StyleProp<ViewStyle>;
  children: ReactNode;
  accessibilityLabel: string;
  accessibilityHint?: string;
}) {
  const [progress] = useState(() => new Animated.Value(0));
  const complete = useRef(false);
  const anim = useRef<Animated.CompositeAnimation | null>(null);

  useEffect(() => {
    if (disabled) {
      anim.current?.stop();
      complete.current = false;
      progress.setValue(0);
    }
  }, [disabled, progress]);

  const start = () => {
    if (disabled) return;
    complete.current = false;
    progress.setValue(0);
    anim.current = Animated.timing(progress, {
      toValue: 1,
      duration: holdMs,
      easing: Easing.inOut(Easing.quad),
      useNativeDriver: NATIVE,
    });
    anim.current.start(({ finished }) => {
      if (finished) {
        complete.current = true;
        haptics.holdComplete();
      }
    });
  };

  // Called on release and on cancel: stop the fill, keep `complete` for onPress.
  const end = () => {
    anim.current?.stop();
    Animated.timing(progress, { toValue: 0, duration: 180, useNativeDriver: NATIVE }).start();
  };

  // Only called for a release on the button (never on cancel), after onPressOut.
  const release = () => {
    const fire = complete.current && !disabled;
    complete.current = false;
    if (fire) onConfirm();
  };

  const fill =
    direction === "up"
      ? { transform: [{ scaleY: progress }], transformOrigin: "bottom" as const }
      : { transform: [{ scaleX: progress }], transformOrigin: "left" as const };

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPressIn={start}
      onPressOut={end}
      onPress={release}
      style={({ pressed }) => [styles.base, style, pressed && !disabled && pressedStyle]}
    >
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: fillColor }, fill]} />
      {children}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: { overflow: "hidden" },
});
