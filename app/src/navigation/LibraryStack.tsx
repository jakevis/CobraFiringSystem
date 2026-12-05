import { createNativeStackNavigator } from "@react-navigation/native-stack";

import LibraryScreen, { LibraryTab } from "../screens/LibraryScreen";
import SceneEditScreen from "../screens/SceneEditor";
import ShowEditScreen from "../screens/ShowEditor";

export type LibraryStackParamList = {
  LibraryHome: { tab?: LibraryTab } | undefined;
  SceneEdit: { id: string };
  ShowEdit: { id: string };
};

const Stack = createNativeStackNavigator<LibraryStackParamList>();

export default function LibraryStack() {
  return (
    <Stack.Navigator screenOptions={{ headerShown: false }}>
      <Stack.Screen name="LibraryHome" options={{ title: "Library" }} component={LibraryScreen} />
      <Stack.Screen name="SceneEdit" options={{ title: "Scene" }} component={SceneEditScreen} />
      <Stack.Screen name="ShowEdit" options={{ title: "Show" }} component={ShowEditScreen} />
    </Stack.Navigator>
  );
}
