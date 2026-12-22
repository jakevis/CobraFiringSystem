/**
 * Entry point of the renderer inside the native app's WebView. Bundled into
 * src/sim/rendererBundle.generated.ts by scripts/build-sim-bundle.ts (run
 * `npm run build:sim` after changing anything under src/sim that the
 * renderer uses; `npm test` fails while the bundle is out of date).
 *
 * The app talks to it with injected calls:
 *   window.__sim.effects([...]); window.__sim.clock(timeCs, playing, rate); window.__sim.options({labels})
 */
import { SimPlayer } from "./player";
import type { EffectSpec } from "./types";

declare global {
  interface Window {
    __sim?: {
      effects: (e: EffectSpec[]) => void;
      clock: (timeCs: number, playing: boolean, rate?: number) => void;
      options: (o: { labels?: boolean; maxAheadCs?: number }) => void;
    };
    ReactNativeWebView?: { postMessage: (s: string) => void };
  }
}

const canvas = document.getElementById("sim") as HTMLCanvasElement;
const player = new SimPlayer(canvas);
const fit = () => player.resize(window.innerWidth, window.innerHeight, window.devicePixelRatio || 1);
window.addEventListener("resize", fit);
fit();
window.__sim = {
  effects: (e) => player.setEffects(e),
  clock: (t, p, r) => player.setClock(t, p, r),
  options: (o) => player.setOptions(o),
};
window.ReactNativeWebView?.postMessage("ready");
