/**
 * Show simulation, web build: a <canvas> driven by SimPlayer. Same props
 * as the native version (ShowSimulation.tsx, a WebView running the same
 * renderer). A pure function of `timeCs`: seeking or rewinding redraws.
 */
import { useEffect, useRef, useState } from "react";
import { LayoutChangeEvent, StyleProp, View, ViewStyle } from "react-native";

import { SimPlayer } from "../sim/player";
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

export default function ShowSimulation({ effects, timeCs, playing, rate = 1, labels = true, maxAheadCs = 100, style }: ShowSimulationProps) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const player = useRef<SimPlayer | null>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);

  useEffect(() => {
    if (!canvas.current) return;
    const p = new SimPlayer(canvas.current);
    player.current = p;
    return () => {
      p.destroy();
      player.current = null;
    };
  }, []);
  useEffect(() => {
    if (size) player.current?.resize(size.w, size.h, window.devicePixelRatio || 1);
  }, [size]);
  useEffect(() => player.current?.setEffects(effects), [effects]);
  useEffect(() => player.current?.setOptions({ labels, maxAheadCs }), [labels, maxAheadCs]);
  useEffect(() => player.current?.setClock(timeCs, playing, rate), [timeCs, playing, rate]);

  const onLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    setSize((s) => (s && s.w === width && s.h === height ? s : { w: width, h: height }));
  };

  return (
    <View style={[{ overflow: "hidden", backgroundColor: "#02030a" }, style]} onLayout={onLayout} pointerEvents="none">
      <canvas ref={canvas} style={{ position: "absolute", left: 0, top: 0, width: "100%", height: "100%", display: "block" }} />
    </View>
  );
}
