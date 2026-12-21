import { createNativeStackNavigator } from "@react-navigation/native-stack";

import ImportScreen from "../screens/ImportScreen";
import LibraryScreen, { LibraryTab } from "../screens/LibraryScreen";
import PackingListScreen from "../screens/PackingListScreen";
import SceneEditScreen from "../screens/SceneEditor";
import ShowEditScreen from "../screens/ShowEditor";

export type LibraryStackParamList = {
  LibraryHome: { tab?: LibraryTab } | undefined;
  SceneEdit: { id: string };
  ShowEdit: { id: string };
  PackingList: { id: string };
  /** pick: open the file chooser at once (Import file). */
  Import: { pick?: boolean } | undefined;
};

const Stack = createNativeStackNavigator<LibraryStackParamList>();

export default function LibraryStack() {
  return (
    <Stack.Navigator screenOptions={{ headerShown: false }}>
      <Stack.Screen name="LibraryHome" options={{ title: "Library" }} component={LibraryScreen} />
      <Stack.Screen name="SceneEdit" options={{ title: "Scene" }} component={SceneEditScreen} />
      <Stack.Screen name="ShowEdit" options={{ title: "Show" }} component={ShowEditScreen} />
      <Stack.Screen name="PackingList" options={{ title: "Packing list" }} component={PackingListScreen} />
      <Stack.Screen name="Import" options={{ title: "Import" }} component={ImportScreen} />
    </Stack.Navigator>
  );
}
