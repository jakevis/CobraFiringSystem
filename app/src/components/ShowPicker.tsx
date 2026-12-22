/**
 * Which show's cue map a tab works on. Each show has its own cue map
 * (inventory, modules, firing positions, module positions); stock is
 * shared. The pick is remembered on this device.
 */
import { NavigationProp, useNavigation } from "@react-navigation/native";
import { StyleSheet, Text, View } from "react-native";

import { ChipGrid } from "./LibraryBits";
import { isArchived } from "../library/model";
import type { CueShow, SceneShow } from "../hooks/useCueShow";
import type { RootTabParamList } from "../navigation/RootTabs";
import { Button } from "./ui";
import { COLORS, SPACE, TYPE } from "../theme";

export function ShowPicker({ cs, what = "cue map" }: { cs: CueShow; what?: string }) {
  if (!cs.shows.length) return <NoShows what={what} />;
  if (cs.shows.length === 1)
    return (
      <Text style={styles.one} accessibilityRole="header">
        Show: <Text style={styles.name}>{cs.show?.name}</Text>
        {isArchived(cs.show) ? " (archived)" : ""}
      </Text>
    );
  const names = new Map(cs.shows.map((s) => [s.id, isArchived(s) ? `${s.name} (archived)` : s.name]));
  return (
    <View style={{ gap: SPACE.xs }}>
      <Text style={styles.label}>Show</Text>
      <ChipGrid options={cs.shows.map((s) => s.id)} value={cs.show?.id ?? null} onChange={cs.pick} label={(id) => names.get(id) ?? id} accessibilityLabel="Show whose cue map is shown" />
      <Text style={styles.hint}>Each show has its own {what}; stock is shared.</Text>
    </View>
  );
}

/** No shows yet: say where shows are made, with a button that goes there (from Modules Wire up too). */
function NoShows({ what }: { what: string }) {
  const navigation = useNavigation<NavigationProp<RootTabParamList>>();
  return (
    <View style={styles.none}>
      <Text style={styles.noneText}>No current shows. Each show has its own {what}. Make one, or unarchive one, in Library &gt; Shows first.</Text>
      <Button
        label="Go to Library > Shows"
        icon="albums-outline"
        size="sm"
        onPress={() => navigation.navigate("Library", { screen: "LibraryHome", params: { tab: "Shows" } })}
        style={{ alignSelf: "flex-start" }}
      />
    </View>
  );
}

/**
 * Which show's cue map a scene is seen through (scene editor, preview). The
 * scene's own show; a pick when it is in several; with none, a show can be
 * picked or the fireworks are guessed from their names.
 */
export function SceneShowPicker({ ss }: { ss: SceneShow }) {
  const names = new Map(ss.shows.map((s) => [s.id, s.name]));
  if (ss.inShow && ss.shows.length === 1)
    return (
      <Text style={styles.one}>
        Fireworks from the cue map of <Text style={styles.name}>{ss.show?.name}</Text>
      </Text>
    );
  if (!ss.shows.length) return <Text style={styles.hint}>No current shows, so nothing is known about the fireworks: the preview guesses from the names.</Text>;
  const NONE = "\u0000none";
  const options = ss.inShow ? ss.shows.map((s) => s.id) : [...ss.shows.map((s) => s.id), NONE];
  return (
    <View style={{ gap: SPACE.xs }}>
      <Text style={styles.hint}>
        {ss.inShow
          ? "This scene is in several shows. Fireworks come from the cue map of:"
          : ss.show
            ? "This scene is in no show yet. Fireworks come from the cue map of:"
            : "This scene is in no show yet, so nothing is known about its fireworks (guessed from names). Use the cue map of:"}
      </Text>
      <ChipGrid
        options={options}
        value={ss.show?.id ?? NONE}
        onChange={(id) => ss.pick(id === NONE ? null : id)}
        label={(id) => (id === NONE ? "No show" : (names.get(id) ?? id))}
        accessibilityLabel="Show whose cue map the scene uses"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  label: { ...TYPE.caption, color: COLORS.text2 },
  hint: { ...TYPE.caption, color: COLORS.text3 },
  one: { ...TYPE.caption, color: COLORS.text2 },
  name: { color: COLORS.text, fontWeight: "600" },
  none: { gap: SPACE.sm },
  noneText: { ...TYPE.callout, color: COLORS.text2 },
});
