import { StatusBar } from "expo-status-bar";
import { StyleSheet, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { DarkTheme, NavigationContainer } from "@react-navigation/native";

import AppProviders from "./src/providers";
import { documentTitle, linking } from "./src/navigation/linking";
import RootTabs from "./src/navigation/RootTabs";
import { COLORS } from "./src/theme";

const navTheme = {
  ...DarkTheme,
  colors: {
    ...DarkTheme.colors,
    background: COLORS.bg,
    card: COLORS.surface1,
    border: COLORS.hairlineStrong,
    text: COLORS.text,
    primary: COLORS.accent,
  },
};

export default function App() {
  return (
    <SafeAreaProvider>
      <AppProviders>
        <View style={styles.root}>
          <StatusBar style="light" />
          <NavigationContainer
            theme={navTheme}
            linking={linking}
            documentTitle={{ formatter: (options, route) => documentTitle(options?.title ?? route?.name) }}
          >
            <RootTabs />
          </NavigationContainer>
        </View>
      </AppProviders>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.bg },
});
