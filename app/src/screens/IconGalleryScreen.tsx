/** The app's own icon set at 24 and 48 pt, outline and filled (reached at /Icons). */
import { StyleSheet, Text, View } from "react-native";

import { ICONS } from "../components/icons";
import { Screen } from "../components/Screen";
import { COLORS, RADIUS, SPACE, TYPE } from "../theme";

export default function IconGalleryScreen() {
  return (
    <Screen title="Icons" subtitle="24 pt and 48 pt, outline and filled">
      <View style={styles.grid}>
        {ICONS.map(({ name, Icon }) => (
          <View key={name} style={styles.cell}>
            <View style={styles.row}>
              <Icon size={24} color={COLORS.text} />
              <Icon size={24} color={COLORS.accent} filled />
              <Icon size={48} color={COLORS.text} />
            </View>
            <Text style={styles.name} numberOfLines={1}>
              {name}
            </Text>
          </View>
        ))}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: "row", flexWrap: "wrap", gap: SPACE.md },
  cell: { width: 168, padding: SPACE.md, gap: SPACE.sm, borderRadius: RADIUS.lg, backgroundColor: COLORS.surface1, alignItems: "center" },
  row: { flexDirection: "row", alignItems: "center", gap: SPACE.md, height: 52 },
  name: { ...TYPE.caption, color: COLORS.text2 },
});
