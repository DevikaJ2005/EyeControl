import type { Point2D } from '../types/tracking';

export type HybridInputSource = 'mouse' | 'gaze' | 'handoff' | 'idle';

export interface HybridInputSnapshot {
  enabled: boolean;
  source: HybridInputSource;
  point: Point2D | null;
  allowsGazeActions: boolean;
}

/** Input arbitration for the temporary mouse + gaze demonstration mode. */
export class HybridInputController {
  private enabled = false;
  private source: HybridInputSource = 'idle';
  private point: Point2D | null = null;
  private lastMouseAt = -Infinity;
  private handoffFrom: Point2D | null = null;
  private handoffTo: Point2D | null = null;
  private handoffStartedAt = 0;

  constructor(
    private readonly mouseQuietMs = 2000,
    private readonly handoffMs = 320,
  ) {}

  setEnabled(enabled: boolean, now = 0, initialPoint: Point2D | null = null,
    initialSource: 'mouse' | 'gaze' | 'idle' = 'mouse'): HybridInputSnapshot {
    if (enabled === this.enabled) return this.snapshot(now);
    this.enabled = enabled;
    this.handoffFrom = this.handoffTo = null;
    if (enabled) {
      this.source = initialSource;
      this.point = initialPoint;
      this.lastMouseAt = initialSource === 'mouse' ? now : -Infinity;
    } else {
      this.source = 'idle';
      this.point = null;
    }
    return this.snapshot(now);
  }

  noteMouse(point: Point2D, now: number): HybridInputSnapshot {
    if (!this.enabled) return this.snapshot(now);
    this.source = 'mouse';
    this.point = point;
    this.lastMouseAt = now;
    this.handoffFrom = this.handoffTo = null;
    return this.snapshot(now);
  }

  noteGaze(point: Point2D, reliable: boolean, now: number): HybridInputSnapshot {
    if (!this.enabled) return this.snapshot(now);
    if (!reliable || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
      if (this.source === 'gaze') {
        this.source = 'idle';
        this.point = null;
      } else if (this.source === 'handoff') {
        this.source = 'idle';
        this.point = null;
        this.handoffFrom = this.handoffTo = null;
      }
      return this.snapshot(now);
    }

    if (this.source === 'mouse') {
      if (now - this.lastMouseAt < this.mouseQuietMs) return this.snapshot(now);
      this.source = 'handoff';
      this.handoffFrom = this.point ?? point;
      this.handoffTo = point;
      this.handoffStartedAt = now;
    } else if (this.source === 'idle') {
      // Tracking recovery resumes only from a fresh, reliable prediction.
      this.source = 'handoff';
      this.handoffFrom = this.point ?? point;
      this.handoffTo = point;
      this.handoffStartedAt = now;
    } else if (this.source === 'handoff') {
      this.handoffTo = point;
    } else {
      this.point = point;
      return this.snapshot(now);
    }

    const progress = Math.max(0, Math.min(1, (now - this.handoffStartedAt) / this.handoffMs));
    const eased = progress * progress * (3 - 2 * progress);
    const from = this.handoffFrom ?? point;
    const to = this.handoffTo ?? point;
    this.point = { x: from.x + (to.x - from.x) * eased, y: from.y + (to.y - from.y) * eased };
    if (progress >= 1) {
      this.source = 'gaze';
      this.point = point;
      this.handoffFrom = this.handoffTo = null;
    }
    return this.snapshot(now);
  }

  snapshot(_now = 0): HybridInputSnapshot {
    return {
      enabled: this.enabled,
      source: this.source,
      point: this.point ? { ...this.point } : null,
      allowsGazeActions: !this.enabled || this.source === 'gaze',
    };
  }
}
