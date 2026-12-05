/**
 * Press-and-hold to confirm. While the finger is down a fill rises (or runs
 * across) for `holdMs`; when it completes there is a heavy haptic tap, and
 * releasing on the button then calls `onConfirm` once. Releasing early, a
 * scroll taking over the touch, or the finger leaving the button's own
 * bounds (by any amount) cancels: nothing is sent, the fill resets, and
 * sliding back in does not re-arm it; a new touch is needed.
 *
 * Why not Pressable's own "slide off": on native, Pressable keeps a press
 * alive up to `pressRetentionOffset` (20 pt, 30 below) outside the button,
 * and calls onPressIn again when the finger comes back in; react-native-web
 * has no such region at all and fires onPress from the DOM click. So the
 * bounds are checked here (lib/hold.ts) on every move and at release, and
 * Pressable's retention region is made effectively unlimited so that it
 * never ends and restarts the press by itself (onPressIn then only means a
 * new touch). No hit slop: the bounds are exactly the button's.
 */
import { ReactNode, useEffect, useRef, useState } from "react";
import {
  Animated,
  Easing,
  GestureResponderEvent,
  LayoutChangeEvent,
  Platform,
  Pressable,
  StyleProp,
  StyleSheet,
  View,
  ViewStyle,
} from "react-native";

import { haptics } from "../lib/haptics";
import { HoldBounds, HoldTracker, Point } from "../lib/hold";

export const HOLD_MS = 600;

const NATIVE = Platform.OS !== "web";
/** Keeps Pressable from ending / restarting a press by position; the bounds check below decides. */
const NO_RETENTION_LIMIT = { top: 10000, bottom: 10000, left: 10000, right: 10000 };

function pointOf(e: GestureResponderEvent | undefined): Point | null {
  const n = e?.nativeEvent as { pageX?: unknown; pageY?: unknown } | undefined;
  return typeof n?.pageX === "number" && typeof n?.pageY === "number" ? { x: n.pageX, y: n.pageY } : null;
}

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
  const [tracker] = useState(() => new HoldTracker());
  const anim = useRef<Animated.CompositeAnimation | null>(null);
  const ref = useRef<View>(null);
  const size = useRef({ w: 0, h: 0 });

  useEffect(() => {
    if (disabled) {
      anim.current?.stop();
      tracker.cancel();
      progress.setValue(0);
    }
  }, [disabled, progress, tracker]);

  const onLayout = (e: LayoutChangeEvent) => {
    size.current = { w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height };
  };

  // The button's centre in page coordinates (the pointer's), and its untransformed size.
  // The centre does not move under the pressed scale; the size comes from layout.
  const measure = () => {
    const node = ref.current as unknown as {
      getBoundingClientRect?: () => { left: number; top: number; width: number; height: number };
      measure?: (cb: (x: number, y: number, w: number, h: number, px: number, py: number) => void) => void;
    } | null;
    const withCentre = (cx: number, cy: number): HoldBounds => ({ cx, cy, w: size.current.w, h: size.current.h });
    if (!NATIVE && node?.getBoundingClientRect) {
      const r = node.getBoundingClientRect();
      const sx = typeof window !== "undefined" ? window.scrollX : 0;
      const sy = typeof window !== "undefined" ? window.scrollY : 0;
      tracker.setBounds(withCentre(r.left + r.width / 2 + sx, r.top + r.height / 2 + sy));
    } else {
      node?.measure?.((_x, _y, w, h, px, py) => tracker.setBounds(withCentre(px + w / 2, py + h / 2)));
    }
  };

  const resetFill = () => {
    anim.current?.stop();
    Animated.timing(progress, { toValue: 0, duration: 180, useNativeDriver: NATIVE }).start();
  };

  // A new touch (Pressable never re-enters a press here, see NO_RETENTION_LIMIT).
  const start = () => {
    if (disabled) return;
    tracker.press();
    measure();
    progress.setValue(0);
    anim.current = Animated.timing(progress, {
      toValue: 1,
      duration: holdMs,
      easing: Easing.inOut(Easing.quad),
      useNativeDriver: NATIVE,
    });
    anim.current.start(({ finished }) => {
      if (finished && tracker.live) {
        tracker.complete();
        haptics.holdComplete();
      }
    });
  };

  // Any move outside the button cancels for good.
  const move = (e: GestureResponderEvent) => {
    if (tracker.move(pointOf(e))) resetFill();
  };

  // Release or cancel (scroll took over): stop the fill. The decision is made in release().
  const end = (e: GestureResponderEvent) => {
    tracker.move(pointOf(e));
    resetFill();
  };

  // Release (native: inside the unlimited retention region; web: DOM click on the button).
  const release = (e: GestureResponderEvent) => {
    const fire = tracker.release(pointOf(e)) && !disabled;
    if (fire) onConfirm();
  };

  const fill =
    direction === "up"
      ? { transform: [{ scaleY: progress }], transformOrigin: "bottom" as const }
      : { transform: [{ scaleX: progress }], transformOrigin: "left" as const };

  return (
    <Pressable
      ref={ref}
      onLayout={onLayout}
      pressRetentionOffset={NO_RETENTION_LIMIT}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPressIn={start}
      onPressMove={move}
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
