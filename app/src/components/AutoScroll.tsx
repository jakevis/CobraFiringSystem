/**
 * Lets content inside a ScrollView ask to be scrolled into view (the live
 * script timeline keeps its next event visible). The ScrollView's owner
 * spreads `useScrollHost().props` on it and wraps the children in
 * <ScrollHostContext.Provider value={host}>.
 *
 * It scrolls as little as it can, and not at all for a few seconds after
 * the person has scrolled themselves.
 */
import { createContext, useContext, useMemo, useRef } from "react";
import type { LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent, ScrollView, View } from "react-native";

export interface ScrollHost {
  /** Scroll so `node` is inside the visible area, `margin` px from the edges. */
  ensureVisible: (node: View | null, margin?: number) => void;
}

export const ScrollHostContext = createContext<ScrollHost | null>(null);

export function useScrollHostContext(): ScrollHost | null {
  return useContext(ScrollHostContext);
}

/** Leave the page alone this long after the person scrolled (ms). */
const USER_QUIET_MS = 4000;
/** Our own scroll's events arrive for about this long (ms). */
const OWN_SCROLL_MS = 1500;

type Measurable = { measureInWindow?: (cb: (x: number, y: number, w: number, h: number) => void) => void };

export function useScrollHost() {
  const ref = useRef<ScrollView>(null);
  const offset = useRef(0);
  const height = useRef(0);
  const userAt = useRef(0);
  const ownUntil = useRef(0);
  const ownTarget = useRef<number | null>(null);

  return useMemo(() => {
    const host: ScrollHost = {
      ensureVisible: (node, margin = 24) => {
        const sv = ref.current as unknown as Measurable | null;
        const n = node as unknown as Measurable | null;
        if (!sv?.measureInWindow || !n?.measureInWindow) return;
        if (Date.now() - userAt.current < USER_QUIET_MS) return;
        sv.measureInWindow((_sx, sy, _sw, sh) => {
          n.measureInWindow!((_x, y, _w, h) => {
            const viewH = sh || height.current;
            if (!viewH) return;
            const rel = y - sy;
            let target: number | null = null;
            if (rel < margin) target = offset.current + rel - margin;
            else if (rel + h > viewH - margin) target = offset.current + rel + h - viewH + margin;
            if (target === null) return;
            ownUntil.current = Date.now() + OWN_SCROLL_MS;
            ownTarget.current = Math.max(0, target);
            ref.current?.scrollTo({ y: ownTarget.current, animated: true });
          });
        });
      },
    };
    const props = {
      ref,
      scrollEventThrottle: 32,
      onScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) => {
        const y = e.nativeEvent.contentOffset.y;
        offset.current = y;
        // Our own animated scroll (or its last events landing on the target) is not the person's.
        const own = Date.now() <= ownUntil.current || (ownTarget.current !== null && Math.abs(y - ownTarget.current) < 2);
        if (!own) {
          userAt.current = Date.now();
          ownTarget.current = null;
        }
      },
      onScrollBeginDrag: () => {
        userAt.current = Date.now();
      },
      onLayout: (e: LayoutChangeEvent) => {
        height.current = e.nativeEvent.layout.height;
      },
    };
    return { host, props };
  }, []);
}
