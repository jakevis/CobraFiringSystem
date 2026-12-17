/**
 * URLs for each screen (React Navigation linking). On the web build these
 * are the page paths, e.g. http://host:8090/Settings or /Modules/2; in the
 * native app the same paths work after cobrabridge://.
 */
import type { LinkingOptions } from "@react-navigation/native";

import type { RootTabParamList } from "./RootTabs";

const toId = (v: string) => Number(v);

export const linking: LinkingOptions<RootTabParamList> = {
  prefixes: ["cobrabridge://"],
  config: {
    initialRouteName: "Status",
    screens: {
      Status: { path: "Status", alias: [""] },
      Modules: {
        path: "Modules",
        initialRouteName: "ModuleList",
        screens: {
          ModuleList: "",
          ModuleDetail: { path: ":id", parse: { id: toId } },
        },
      },
      Fire: "Fire",
      Scripts: {
        path: "Scripts",
        initialRouteName: "ScriptList",
        screens: {
          ScriptList: "",
          ScriptDetail: { path: ":id", parse: { id: toId } },
        },
      },
      Library: {
        path: "Library",
        initialRouteName: "LibraryHome",
        screens: {
          LibraryHome: "",
          SceneEdit: "scene/:id",
          ShowEdit: "show/:id",
          PackingList: "show/:id/packing",
          Import: "import",
        },
      },
      Settings: "Settings",
      Icons: "Icons",
    },
  },
};

/** Browser tab title: "Settings - Cobra Bridge". */
export function documentTitle(title: string | undefined): string {
  return title ? `${title} - Cobra Bridge` : "Cobra Bridge";
}
