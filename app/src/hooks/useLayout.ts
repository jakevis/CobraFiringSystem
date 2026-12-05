import { useWindowDimensions } from "react-native";

/**
 * Layout classes, from the window width (so iPad Split View and Slide Over
 * get the layout that fits the width they actually have):
 *
 * - below 768 pt: phone layout, bottom tab bar;
 * - 768-1023 pt (iPad portrait, 2/3 Split View): a narrow navigation rail;
 * - 1024 pt and up (iPad landscape): a full sidebar.
 *
 * `contentWidth` is what is left for the screen beside the rail or sidebar.
 */
export const TABLET_MIN = 768;
export const SIDEBAR_MIN = 1024;
export const RAIL_WIDTH = 96;
export const SIDEBAR_WIDTH = 232;

export type NavKind = "tabs" | "rail" | "sidebar";

export interface Layout {
  width: number;
  height: number;
  nav: NavKind;
  /** Width available to the screen content. */
  contentWidth: number;
  /** Tablet: master-detail, dashboards. */
  tablet: boolean;
  /** Content is wide enough for a side panel next to a large grid (iPad landscape). */
  wide: boolean;
  landscape: boolean;
}

export function layoutFor(width: number, height: number): Layout {
  const nav: NavKind = width >= SIDEBAR_MIN ? "sidebar" : width >= TABLET_MIN ? "rail" : "tabs";
  const contentWidth = width - (nav === "sidebar" ? SIDEBAR_WIDTH : nav === "rail" ? RAIL_WIDTH : 0);
  return {
    width,
    height,
    nav,
    contentWidth,
    tablet: nav !== "tabs",
    wide: nav !== "tabs" && contentWidth >= 900,
    landscape: width > height,
  };
}

export function useLayout(): Layout {
  const { width, height } = useWindowDimensions();
  return layoutFor(width, height);
}
