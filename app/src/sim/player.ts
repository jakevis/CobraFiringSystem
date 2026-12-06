/**
 * Runs the simulation on one <canvas>: keeps the effects, follows an
 * external show clock and redraws. Used directly on the web and inside the
 * native app's WebView (src/sim/nativeHost.ts).
 *
 * The clock belongs to the caller (the remote's progress, or the preview's
 * own clock). Reports may come only a few times a second, so while
 * `playing` the player moves the time on smoothly from the last report, at
 * most `maxAheadCs` past it (it stops there if reports stop). Small
 * differences between its own estimate and a new report are eased out over
 * a quarter second; big ones (a seek, a restart) jump straight there.
 * Paused, it draws exactly the reported time.
 */
import { drawFrame, DrawOptions } from "./render";
import type { EffectSpec } from "./types";

/** Reports further than this from the player's own estimate are a jump, not drift (cs). */
const SNAP_CS = 30;
/** Drift is eased out over this long (ms). */
const EASE_MS = 250;

export class SimPlayer {
  private ctx: CanvasRenderingContext2D | null;
  private effects: EffectSpec[] = [];
  private opts: DrawOptions = { labels: true };
  private w = 0;
  private h = 0;
  private playing = false;
  private reportCs = 0;
  private anchorCs = 0;
  private anchorMs = 0;
  private corrCs = 0;
  private corrMs = 0;
  private raf = 0;
  private maxAheadCs = 100;

  constructor(
    private canvas: HTMLCanvasElement,
    private now: () => number = () => performance.now(),
  ) {
    this.ctx = canvas.getContext("2d");
  }

  setEffects(effects: EffectSpec[]): void {
    this.effects = effects;
    this.draw();
  }

  setOptions(o: Partial<DrawOptions> & { maxAheadCs?: number }): void {
    this.opts = { ...this.opts, labels: o.labels ?? this.opts.labels };
    if (typeof o.maxAheadCs === "number") this.maxAheadCs = o.maxAheadCs;
    this.draw();
  }

  /** Size in CSS pixels and the device pixel ratio. */
  resize(w: number, h: number, dpr: number): void {
    this.w = w;
    this.h = h;
    this.canvas.width = Math.max(1, Math.round(w * dpr));
    this.canvas.height = Math.max(1, Math.round(h * dpr));
    this.ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.draw();
  }

  /** A clock report: the show time now (cs) and whether it is running. */
  setClock(timeCs: number, playing: boolean): void {
    const t = this.now();
    const shown = this.timeAt(t);
    const jump = !this.playing || !playing || Math.abs(timeCs - shown) > SNAP_CS;
    this.reportCs = timeCs;
    if (jump) {
      this.anchorCs = timeCs;
      this.corrCs = 0;
    } else {
      this.anchorCs = shown;
      this.corrCs = timeCs - shown;
      this.corrMs = t;
    }
    this.anchorMs = t;
    this.playing = playing;
    if (playing) this.loop();
    else {
      this.stop();
      this.draw();
    }
  }

  /** The show time drawn at wall time `t` (ms). */
  timeAt(t: number): number {
    if (!this.playing) return this.anchorCs;
    const ease = this.corrCs * Math.min(1, (t - this.corrMs) / EASE_MS);
    const est = this.anchorCs + (t - this.anchorMs) / 10 + ease;
    return Math.min(est, this.reportCs + this.maxAheadCs);
  }

  destroy(): void {
    this.stop();
    this.ctx = null;
  }

  private loop(): void {
    if (this.raf) return;
    const tick = () => {
      this.raf = 0;
      if (!this.playing || !this.ctx) return;
      this.draw();
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  private stop(): void {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  private draw(): void {
    if (!this.ctx || this.w <= 0) return;
    drawFrame(this.ctx, this.effects, this.timeAt(this.now()), this.w, this.h, this.opts);
  }
}
