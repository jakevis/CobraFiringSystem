import { createBottomTabNavigator } from "@react-navigation/bottom-tabs";
import type { NavigatorScreenParams } from "@react-navigation/native";

import { useLayout } from "../hooks/useLayout";
import FireScreen from "../screens/FireScreen";
import IconGalleryScreen from "../screens/IconGalleryScreen";
import SettingsScreen from "../screens/SettingsScreen";
import StatusScreen from "../screens/StatusScreen";
import LibraryStack, { LibraryStackParamList } from "./LibraryStack";
import ModulesStack, { ModulesStackParamList } from "./ModulesStack";
import ScriptsStack, { ScriptsStackParamList } from "./ScriptsStack";
import TabBar from "./TabBar";

export type RootTabParamList = {
  Status: undefined;
  Modules: NavigatorScreenParams<ModulesStackParamList> | undefined;
  Fire: undefined;
  Scripts: NavigatorScreenParams<ScriptsStackParamList> | undefined;
  /** Scenes, shows and the cue inventory, kept on the bridge (not on the remote). */
  Library: NavigatorScreenParams<LibraryStackParamList> | undefined;
  Settings: undefined;
  /** The app's icon set (not in the navigation; /Icons on the web). */
  Icons: undefined;
};

const Tab = createBottomTabNavigator<RootTabParamList>();

export default function RootTabs() {
  const { nav } = useLayout();
  return (
    <Tab.Navigator
      initialRouteName="Status"
      tabBar={(props) => <TabBar {...props} />}
      screenOptions={{ headerShown: false, tabBarPosition: nav === "tabs" ? "bottom" : "left" }}
    >
      <Tab.Screen name="Status" component={StatusScreen} />
      <Tab.Screen name="Modules" component={ModulesStack} />
      <Tab.Screen name="Fire" component={FireScreen} />
      <Tab.Screen name="Scripts" component={ScriptsStack} />
      <Tab.Screen name="Library" component={LibraryStack} />
      <Tab.Screen name="Settings" component={SettingsScreen} />
      <Tab.Screen name="Icons" component={IconGalleryScreen} options={{ title: "Icons" }} />
    </Tab.Navigator>
  );
}
