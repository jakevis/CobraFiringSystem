import { createNativeStackNavigator } from "@react-navigation/native-stack";

import ModuleDetailScreen from "../screens/ModuleDetailScreen";
import ModulesScreen, { ModulesView } from "../screens/ModulesScreen";
import type { WireView } from "../screens/WireUpPanel";

export type ModulesStackParamList = {
  ModuleList: { view?: ModulesView; wire?: WireView } | undefined;
  ModuleDetail: { id: number };
};

const Stack = createNativeStackNavigator<ModulesStackParamList>();

export default function ModulesStack() {
  return (
    <Stack.Navigator screenOptions={{ headerShown: false }}>
      <Stack.Screen name="ModuleList" options={{ title: "Modules" }} component={ModulesScreen} />
      <Stack.Screen
        name="ModuleDetail"
        options={({ route }) => ({ title: `Module #${route.params.id}` })}
        component={ModuleDetailScreen}
      />
    </Stack.Navigator>
  );
}
