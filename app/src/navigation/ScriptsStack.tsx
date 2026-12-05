import { createNativeStackNavigator } from "@react-navigation/native-stack";

import ScriptDetailScreen from "../screens/ScriptDetailScreen";
import ScriptsScreen from "../screens/ScriptsScreen";

export type ScriptsStackParamList = {
  ScriptList: undefined;
  ScriptDetail: { id: number };
};

const Stack = createNativeStackNavigator<ScriptsStackParamList>();

export default function ScriptsStack() {
  return (
    <Stack.Navigator screenOptions={{ headerShown: false }}>
      <Stack.Screen name="ScriptList" options={{ title: "Scripts" }} component={ScriptsScreen} />
      <Stack.Screen
        name="ScriptDetail"
        options={({ route }) => ({ title: `Script #${route.params.id}` })}
        component={ScriptDetailScreen}
      />
    </Stack.Navigator>
  );
}
