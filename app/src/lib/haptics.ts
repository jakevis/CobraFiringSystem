/**
 * Haptic feedback on iPhone/iPad (and Android); does nothing on the web.
 * Failures are ignored: haptics are a nicety, never part of a command.
 */
import * as Haptics from "expo-haptics";
import { Platform } from "react-native";

const native = Platform.OS === "ios" || Platform.OS === "android";

function run(p: () => Promise<void>) {
  if (!native) return;
  p().catch(() => undefined);
}

export const haptics = {
  /** The hold is complete: release now to send. */
  holdComplete: () => run(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy)),
  /** A light tick for selections. */
  select: () => run(() => Haptics.selectionAsync()),
  success: () => run(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)),
  error: () => run(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)),
  warning: () => run(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning)),
};
