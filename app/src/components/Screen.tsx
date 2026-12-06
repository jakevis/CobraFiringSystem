/**
 * A screen: header (large title, optional back, accessories on the right,
 * and on phones the connection pill) and content. Safe-area insets are
 * applied on every edge the navigation chrome does not already cover.
 * `dimWhenStale` dims the content while the bridge's last status is old.
 * `fill` makes the scrolling content at least as tall as the screen, so a
 * child with flexGrow can take the height that is left (it still scrolls
 * when the content is taller).
 */
import Ionicons from "@expo/vector-icons/Ionicons";
import { useNavigation } from "@react-navigation/native";
import { PropsWithChildren, ReactNode } from "react";
import { RefreshControlProps, ScrollView, StyleProp, StyleSheet, Text, View, ViewStyle } from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";

import { useBridge } from "../hooks/useBridge";
import { useLayout } from "../hooks/useLayout";
import { useNow } from "../hooks/useNow";
import { COLORS, SPACE, TOUCH_MIN, TYPE } from "../theme";
import { ScrollHostContext, useScrollHost } from "./AutoScroll";
import { bridgeHealth, ConnectionPill } from "./BridgeBits";
import { Tap } from "./ui";

export function useOpenSettings() {
  const navigation = useNavigation();
  return () => navigation.navigate("Settings" as never);
}

export function Screen({
  title,
  subtitle,
  onBack,
  right,
  children,
  refreshControl,
  scroll = true,
  maxWidth = 1100,
  dimWhenStale = false,
  fill = false,
  contentStyle,
}: PropsWithChildren<{
  title: string;
  subtitle?: string;
  onBack?: () => void;
  right?: ReactNode;
  refreshControl?: React.ReactElement<RefreshControlProps>;
  scroll?: boolean;
  maxWidth?: number;
  dimWhenStale?: boolean;
  fill?: boolean;
  contentStyle?: StyleProp<ViewStyle>;
}>) {
  const { nav, tablet } = useLayout();
  const { state } = useBridge();
  const now = useNow(1000);
  const insets = useSafeAreaInsets();
  const openSettings = useOpenSettings();
  const scrollHost = useScrollHost();
  const health = bridgeHealth(state, now);
  const dim = dimWhenStale && state.status !== null && health.stale;
  const padH = tablet ? SPACE.xxl : SPACE.lg;
  const bottomPad = (nav === "tabs" ? 0 : insets.bottom) + SPACE.xxl;

  const header = (
    <View style={[styles.header, { paddingHorizontal: padH, maxWidth: maxWidth + 2 * padH }]}>
      {onBack ? (
        <Tap onPress={onBack} accessibilityRole="button" accessibilityLabel="Back" hitSlop={6} style={styles.back}>
          <Ionicons name="chevron-back" size={26} color={COLORS.accent} />
        </Tap>
      ) : null}
      <View style={styles.titles}>
        <Text style={[styles.title, onBack && styles.titleSmall]} accessibilityRole="header" numberOfLines={1}>
          {title}
        </Text>
        {subtitle ? (
          <Text style={styles.subtitle} numberOfLines={1}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      <View style={styles.right}>
        {right}
        {nav === "tabs" ? <ConnectionPill now={now} onOpenSettings={openSettings} /> : null}
      </View>
    </View>
  );

  const inner = (
    <View style={[styles.inner, { maxWidth }, dim && styles.dim, contentStyle]} accessibilityHint={dim ? "Out of date" : undefined}>
      {children}
    </View>
  );

  return (
    <SafeAreaView style={styles.screen} edges={nav === "tabs" ? ["top", "left", "right"] : ["top", "right"]}>
      {header}
      {scroll ? (
        <ScrollView
          {...scrollHost.props}
          contentContainerStyle={[styles.content, fill && styles.grow, { paddingHorizontal: padH, paddingBottom: bottomPad }]}
          refreshControl={refreshControl}
          keyboardShouldPersistTaps="handled"
        >
          <ScrollHostContext.Provider value={scrollHost.host}>{inner}</ScrollHostContext.Provider>
        </ScrollView>
      ) : (
        <View style={[styles.content, styles.fill, { paddingHorizontal: padH, paddingBottom: nav === "tabs" ? SPACE.md : insets.bottom + SPACE.md }]}>
          {inner}
        </View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLORS.bg },
  header: {
    width: "100%",
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.sm,
    paddingTop: SPACE.sm,
    paddingBottom: SPACE.md,
    minHeight: 60,
  },
  back: { width: TOUCH_MIN, height: TOUCH_MIN, marginLeft: -SPACE.md, alignItems: "center", justifyContent: "center" },
  titles: { flex: 1, minWidth: 0 },
  title: { ...TYPE.largeTitle, color: COLORS.text },
  titleSmall: { ...TYPE.title, fontSize: 24 },
  subtitle: { ...TYPE.caption, color: COLORS.text2 },
  right: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, flexShrink: 0 },
  content: { paddingTop: SPACE.xs },
  fill: { flex: 1 },
  grow: { flexGrow: 1 },
  inner: { width: "100%", alignSelf: "center", gap: SPACE.xl, flexGrow: 1 },
  dim: { opacity: 0.45 },
});
