/**
 * The decision behind a hold-to-confirm button, kept free of React so it can
 * be unit-checked (scripts/verify-model.ts).
 *
 * One gesture: press -> (moves) -> hold completes -> release. It confirms
 * exactly once, and only if the hold completed and the pointer never left
 * the button's own bounds (no retention margin, no hit slop). Leaving the
 * bounds cancels the gesture for good: coming back in does not re-arm it, a
 * new press is needed. A release with no prior press, or a second release,
 * confirms nothing.
 */

export interface HoldBounds {
  /** Centre of the button, in the same coordinates as the pointer (page). */
  cx: number;
  cy: number;
  /** Untransformed size of the button. */
  w: number;
  h: number;
}

export type Point = { x: number; y: number };

export function insideBounds(b: HoldBounds | null, p: Point | null): boolean {
  // Unknown bounds or position: cannot tell, so do not cancel on that alone.
  if (!b || !p || !(b.w > 0) || !(b.h > 0)) return true;
  return Math.abs(p.x - b.cx) <= b.w / 2 && Math.abs(p.y - b.cy) <= b.h / 2;
}

export class HoldTracker {
  private active = false;
  private cancelled = false;
  private completed = false;
  private bounds: HoldBounds | null = null;

  /** A new press (a fresh touch or pointer down). */
  press(bounds: HoldBounds | null = null): void {
    this.active = true;
    this.cancelled = false;
    this.completed = false;
    this.bounds = bounds;
  }

  /** Bounds measured after the press started. */
  setBounds(bounds: HoldBounds | null): void {
    if (this.active) this.bounds = bounds;
  }

  /** The pointer moved. Returns true if this move cancelled the gesture. */
  move(p: Point | null): boolean {
    if (!this.active || this.cancelled) return false;
    if (insideBounds(this.bounds, p)) return false;
    this.cancel();
    return true;
  }

  /** The hold time has run out while pressed. */
  complete(): void {
    if (this.active && !this.cancelled) this.completed = true;
  }

  /** The gesture was taken away (scroll, interruption) or left the bounds. */
  cancel(): void {
    this.cancelled = true;
    this.completed = false;
  }

  /** Whether the fill should still be running / shown. */
  get live(): boolean {
    return this.active && !this.cancelled;
  }

  /** Release. Returns true exactly when this release confirms. */
  release(p: Point | null = null): boolean {
    if (!this.active) return false;
    this.move(p);
    const fire = this.completed && !this.cancelled;
    this.active = false;
    this.completed = false;
    return fire;
  }
}
