/**
 * Show simulation, native (iPhone, iPad, Mac): a WebView running the same
 * Canvas 2D renderer as the web build (src/sim, bundled into
 * rendererBundle.generated.ts). The web build uses ShowSimulation.web.tsx.
 * Props are sent into the page as small injected calls; the page animates
 * between clock reports by itself, so the app does not re-render per frame.
 */
import { useEffect, useRef, useState } from "react";
import { StyleProp, View, ViewStyle } from "react-native";
import { WebView } from "react-native-webview";

import { SIM_HTML } from "../sim/rendererBundle.generated";
import type { EffectSpec } from "../sim/types";

export interface ShowSimulationProps {
  effects: EffectSpec[];
  /** Show time now, hundredths of a second. */
  timeCs: number;
  /** True while the show clock runs: the picture moves on smoothly between timeCs updates. */
  playing: boolean;
  /** Playback speed (default 1: real time). */
  rate?: number;
  /** Firework names at the ground when they fire (default on). */
  labels?: boolean;
  /** How far past the last timeCs to run on if updates stop, cs (default 100). */
  maxAheadCs?: number;
  style?: StyleProp<ViewStyle>;
}

const SOURCE = { html: SIM_HTML };

function run(web: WebView | null, js: string): void {
  web?.injectJavaScript(`window.__sim&&(${js});true;`);
}

export default function ShowSimulation({ effects, timeCs, playing, rate = 1, labels = true, maxAheadCs = 100, style }: ShowSimulationProps) {
  const web = useRef<WebView>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (ready) run(web.current, `window.__sim.effects(${JSON.stringify(effects)})`);
  }, [ready, effects]);
  useEffect(() => {
    if (ready) run(web.current, `window.__sim.options(${JSON.stringify({ labels, maxAheadCs })})`);
  }, [ready, labels, maxAheadCs]);
  useEffect(() => {
    if (ready) run(web.current, `window.__sim.clock(${Number(timeCs) || 0},${playing ? "true" : "false"},${rate})`);
  }, [ready, timeCs, playing, rate]);

  return (
    <View style={[{ overflow: "hidden", backgroundColor: "#02030a" }, style]} pointerEvents="none">
      <WebView
        ref={web}
        source={SOURCE}
        originWhitelist={["about:blank", "*"]}
        onMessage={(e) => e.nativeEvent.data === "ready" && setReady(true)}
        onContentProcessDidTerminate={() => {
          setReady(false);
          web.current?.reload();
        }}
        scrollEnabled={false}
        bounces={false}
        overScrollMode="never"
        javaScriptEnabled
        setSupportMultipleWindows={false}
        style={{ flex: 1, backgroundColor: "#02030a" }}
        containerStyle={{ backgroundColor: "#02030a" }}
      />
    </View>
  );
}
