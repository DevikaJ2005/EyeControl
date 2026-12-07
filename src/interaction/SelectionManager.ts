/**
 * SelectionManager
 * Manages element hit testing, target registration, dwell execution,
 * magnetic target snapping, hysteresis tolerance, reading protection,
 * rest mode, and audio feedback.
 */

import { DwellEngine } from './DwellEngine';
import { DwellTarget, Point2D, GazeConfidenceResult } from '../types/tracking';

export class SelectionManager {
  private static instance: SelectionManager | null = null;
  private dwellEngine: DwellEngine;
  private targets: Map<string, DwellTarget> = new Map();
  private isRestModeActive: boolean = false;
  private isReadingModeActive: boolean = false;
  private soundFeedbackEnabled: boolean = true;
  private audioCtx: AudioContext | null = null;

  // Selection method: hybrid (both dwell & intentional blink), dwell_only, or blink_only
  private selectionMethod: 'hybrid' | 'dwell' | 'blink' = 'hybrid';
  private blinkStartTime: number | null = null;
  private intentionalBlinkThresholdMs = 550;
  private blinkTarget: string | null = null;
  private lastReliableAt = -Infinity;
  private lastBlinkFrame = -Infinity;
  private blinkFrames = 0;
  private lastActivation = -Infinity;
  private blinkRearmTarget: string | null = null;
  private practice?: (duration: number) => void;

  // Hysteresis & Magnetic Snapping
  private lastHoveredTargetId: string | null = null;
  private currentSnappedPoint: Point2D | null = null;
  private enterTolerancePx: number = 24;
  private exitTolerancePx: number = 48;
  private magneticSnapRadiusPx: number = 96; // Aligned with entry envelope + typical button half-size
  private magneticSnapStrength: number = 0.75;

  // Recovery protection: prevents accidental click immediately after face-loss / uncalibrated state
  private requiresRecoveryStabilization: boolean = false;
  private recoveryStartTime: number | null = null;
  private readonly recoveryCooldownMs: number = 450;

  public static getInstance(): SelectionManager {
    if (!SelectionManager.instance) {
      SelectionManager.instance = new SelectionManager();
    }
    return SelectionManager.instance;
  }

  private constructor() {
    this.dwellEngine = new DwellEngine({}, (targetId) => this.handleTargetSelected(targetId));
  }

  public setSelectionMethod(method: 'hybrid' | 'dwell' | 'blink'): void {
    this.selectionMethod = method;
    this.cancel();
  }

  public setBlinkDuration(ms: number): void {
    if (Number.isFinite(ms)) this.intentionalBlinkThresholdMs = Math.max(450, Math.min(1000, ms));
  }

  public practiceBlink(onDuration?: (duration: number) => void): void {
    this.cancel();
    this.practice = onDuration;
  }

  public getSelectionMethod(): 'hybrid' | 'dwell' | 'blink' {
    return this.selectionMethod;
  }

  public getDwellEngine(): DwellEngine {
    return this.dwellEngine;
  }

  public registerTarget(target: DwellTarget): () => void {
    this.targets.set(target.id, target);
    return () => {
      this.targets.delete(target.id);
      if (this.lastHoveredTargetId === target.id) {
        this.lastHoveredTargetId = null;
        this.currentSnappedPoint = null;
      }
      if (this.dwellEngine['currentTargetId'] === target.id) {
        this.dwellEngine.resetDwell();
      }
    };
  }

  public setRestMode(active: boolean): void {
    this.isRestModeActive = active;
    if (active) this.cancel();
  }

  public cancel(): void {
    this.getActiveHoveredTarget()?.element?.removeAttribute?.('data-gaze-lock');
    this.dwellEngine.cancel();
    this.lastHoveredTargetId = null;
    this.currentSnappedPoint = null;
    this.blinkStartTime = null;
    this.blinkTarget = null;
    this.blinkRearmTarget = null;
    this.lastReliableAt = -Infinity;
  }

  public getRestMode(): boolean {
    return this.isRestModeActive;
  }

  public setReadingMode(active: boolean): void {
    this.isReadingModeActive = active;
    if (active) {
      this.dwellEngine.resetDwell();
    }
  }

  public getReadingMode(): boolean {
    return this.isReadingModeActive;
  }

  public setSoundFeedback(enabled: boolean): void {
    this.soundFeedbackEnabled = enabled;
  }

  public reset(): void {
    this.targets.clear();
    this.practice = undefined;
    this.lastActivation = -Infinity;
    this.isRestModeActive = false;
    this.isReadingModeActive = false;
    this.lastHoveredTargetId = null;
    this.currentSnappedPoint = null;
    this.blinkStartTime = null;
    this.blinkTarget = null;
    this.lastReliableAt = -Infinity;
    this.requiresRecoveryStabilization = false;
    this.recoveryStartTime = null;
    this.dwellEngine.setOnSelect((targetId) => this.handleTargetSelected(targetId));
    this.dwellEngine.cancel();
  }

  /**
   * Returns the magnetically-stabilized point (or raw point if not near a button)
   */
  public getSnappedGazePoint(): Point2D | null {
    return this.currentSnappedPoint;
  }

  public getActiveHoveredTarget(): DwellTarget | null {
    if (!this.lastHoveredTargetId) return null;
    return this.targets.get(this.lastHoveredTargetId) ?? null;
  }

  /**
   * Process current focus point and evaluate selection with strict safety gating:
   * - Uncalibrated or low-confidence tracking never activates selections.
   * - Face loss / extreme pose / out-of-bounds cancels ongoing dwell and enforces recovery cooldown.
   */
  public update(point: Point2D, confidence: GazeConfidenceResult, now: number = performance.now()): void {
    const blockedStatus =
      confidence.systemStatus === 'calibration_required' ||
      confidence.systemStatus === 'validation_failed' ||
      confidence.systemStatus === 'camera_unavailable' ||
      (confidence.systemStatus === 'eyes_not_detected' && !confidence.canConfirmBlink);

    // 0. Mandatory Safety Gate: cancel selection on tracking loss, uncalibrated state, or non-blink unreliability
    if (
      blockedStatus ||
      !Number.isFinite(point.x) || !Number.isFinite(point.y) ||
      confidence.isFaceLost ||
      confidence.isOutOfBounds ||
      confidence.isPoseExtreme ||
      (!confidence.isReliable && !confidence.isBlinking)
    ) {
      this.requiresRecoveryStabilization = true;
      this.recoveryStartTime = null;
      this.cancel();
      return;
    }

    // Recovery cooldown after face loss / tracking interruption prevents immediate accidental clicks
    if (this.requiresRecoveryStabilization) {
      if (confidence.isBlinking) {
        return;
      }
      if (this.recoveryStartTime === null) {
        this.recoveryStartTime = now;
      }
      if (now - this.recoveryStartTime < this.recoveryCooldownMs) {
        this.currentSnappedPoint = null;
        return;
      }
      this.requiresRecoveryStabilization = false;
      this.recoveryStartTime = null;
    }

    // Emergency corner abort: Looking at top corners (within 60px) cancels ongoing dwell
    const isCornerAbort =
      point.y <= 60 &&
      (point.x <= 60 || (typeof window !== 'undefined' && point.x >= window.innerWidth - 60));

    if (isCornerAbort) {
      this.cancel();
      return;
    }

    if (this.isRestModeActive && !this.practice) {
      const wakeTargetId = this.findRestModeTarget(point);
      if (wakeTargetId) {
        this.computeMagneticSnap(point, wakeTargetId);
        this.dwellEngine.update(wakeTargetId, confidence, now);
      } else {
        this.currentSnappedPoint = null;
        this.dwellEngine.cancel();
      }
      return;
    }

    // 1. Proximity Hit Testing with enter/exit hysteresis (use prior hovered target during blinks)
    const hoveredTargetId = confidence.isBlinking
      ? this.lastHoveredTargetId
      : this.findHoveredTargetWithProximity(point);
    if (hoveredTargetId !== this.lastHoveredTargetId) {
      this.getActiveHoveredTarget()?.element?.removeAttribute?.('data-gaze-lock');
      this.lastHoveredTargetId = hoveredTargetId;
    }
    this.getActiveHoveredTarget()?.element?.setAttribute?.('data-gaze-lock', confidence.canConfirmBlink ? 'blink' : 'target');

    if (hoveredTargetId) {
      this.computeMagneticSnap(point, hoveredTargetId);
    } else {
      this.currentSnappedPoint = null;
    }

    if (confidence.canConfirmBlink) {
      if (now-this.lastReliableAt <= 200 && this.blinkStartTime === null) {
        this.blinkStartTime = now;
        this.blinkFrames = 0;
        this.blinkTarget = hoveredTargetId;
      }
      if (this.blinkFrames && now-this.lastBlinkFrame > 220) this.blinkTarget = null;
      this.blinkFrames++;
      this.lastBlinkFrame = now;
    } else if (confidence.isBlinking) {
      this.blinkStartTime = null;
      this.blinkTarget = null;
    } else {
      const duration = now-(this.blinkStartTime ?? now);
      const lockedTarget = this.blinkTarget;
      const observed = this.blinkFrames >= 3 && now-this.lastBlinkFrame <= 220 && duration <= 1500;
      this.blinkStartTime = null;
      this.blinkTarget = null;
      this.lastReliableAt = now;
      if (hoveredTargetId !== this.blinkRearmTarget) this.blinkRearmTarget = null;
      if (this.practice) {
        if (observed && duration >= 250) this.practice(Math.round(duration));
        return;
      }
      if (observed && duration >= this.intentionalBlinkThresholdMs && this.selectionMethod !== 'dwell' &&
          lockedTarget && lockedTarget === hoveredTargetId && lockedTarget !== this.blinkRearmTarget &&
          now-this.lastActivation >= 700) {
        this.lastActivation = now;
        this.blinkRearmTarget = lockedTarget;
        this.handleTargetSelected(lockedTarget);
        this.dwellEngine.cancel();
        return;
      }
    }

    // 3. Continuous Dwell Timer Selection (if enabled)
    if (!this.practice && this.selectionMethod !== 'blink' && now-this.lastActivation >= 700 &&
      (this.blinkRearmTarget === null || this.blinkRearmTarget !== hoveredTargetId)) {
      this.dwellEngine.update(hoveredTargetId, confidence, now);
    }
  }

  /** Mouse hover dwell for Hybrid Mouse + Gaze Mode; bypasses gaze-calibration gates. */
  public updateMouse(point: Point2D, now: number = performance.now()): void {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || this.practice) {
      this.cancel();
      return;
    }
    this.blinkStartTime = null;
    this.blinkTarget = null;
    this.blinkFrames = 0;
    this.blinkRearmTarget = null;

    const targetId = this.isRestModeActive
      ? this.findRestModeTarget(point)
      : this.findHoveredTargetWithProximity(point);
    if (targetId !== this.lastHoveredTargetId) {
      this.getActiveHoveredTarget()?.element?.removeAttribute?.('data-gaze-lock');
      this.lastHoveredTargetId = targetId;
    }
    this.getActiveHoveredTarget()?.element?.setAttribute?.('data-gaze-lock', 'mouse');
    this.currentSnappedPoint = targetId ? point : null;

    // Mouse mode always provides hover dwell, even if gaze selection is blink-only.
    this.dwellEngine.update(targetId, {
      confidence: 1,
      isReliable: true,
      isBlinking: false,
      isFaceLost: false,
      isPoseExtreme: false,
      isOutOfBounds: false,
    }, now);
  }

  /**
   * Applies gentle magnetic attraction toward target center
   */
  private computeMagneticSnap(rawPoint: Point2D, targetId: string): void {
    const target = this.targets.get(targetId);
    if (!target || !target.element) {
      this.currentSnappedPoint = rawPoint;
      return;
    }

    const rect = target.element.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;

    const dx = centerX - rawPoint.x;
    const dy = centerY - rawPoint.y;
    const dist = Math.sqrt(dx * dx + dy * dy);

    if (dist < this.magneticSnapRadiusPx) {
      const snapFactor = Math.min(12 / Math.max(1, dist), 0.35 * (1 - dist / this.magneticSnapRadiusPx));
      this.currentSnappedPoint = {
        x: rawPoint.x + dx * snapFactor,
        y: rawPoint.y + dy * snapFactor,
      };
    } else {
      this.currentSnappedPoint = rawPoint;
    }
  }

  /**
   * Targets accessible while resting (Wake Up button or Toggle Rest)
   */
  private findRestModeTarget(point: Point2D): string | null {
    for (const [id, target] of this.targets.entries()) {
      if (target.disabled) continue;
      if (!target.allowInRestMode && id !== 'btn-wake-up' && id !== 'btn-toggle-rest') continue;

      if (target.element) {
        const rect = target.element.getBoundingClientRect();
        if (
          point.x >= rect.left - 40 &&
          point.x <= rect.right + 40 &&
          point.y >= rect.top - 40 &&
          point.y <= rect.bottom + 40
        ) {
          return id;
        }
      }
    }
    return null;
  }

  /**
   * Proximity Hit Testing with enter/exit hysteresis:
   * Selects the nearest interactive button within enterTolerancePx (and retains it up to exitTolerancePx).
   */
  private findHoveredTargetWithProximity(point: Point2D): string | null {
    let retainedId: string | null = null;
    // If still comfortably near the active target, retain it (hysteresis)
    if (this.lastHoveredTargetId) {
      const current = this.targets.get(this.lastHoveredTargetId);
      if (current && !current.disabled && current.element) {
        if (!(current.isArticleReadingArea && this.isReadingModeActive)) {
          const rect = current.element.getBoundingClientRect();
          const dx = Math.max(rect.left - point.x, 0, point.x - rect.right);
          const dy = Math.max(rect.top - point.y, 0, point.y - rect.bottom);
          const edgeDist = Math.sqrt(dx * dx + dy * dy);
          if (edgeDist <= this.exitTolerancePx) {
            retainedId = this.lastHoveredTargetId;
          }
        }
      }
    }

    // Otherwise, search for the closest target within enter tolerance
    let closestId: string | null = null;
    let closestScore = Infinity;
    const MAX_EDGE_DISTANCE = this.enterTolerancePx;

    for (const [id, target] of this.targets.entries()) {
      if (target.disabled) continue;
      if (target.isArticleReadingArea && this.isReadingModeActive) continue;

      if (target.element) {
        const rect = target.element.getBoundingClientRect();
        const dx = Math.max(rect.left - point.x, 0, point.x - rect.right);
        const dy = Math.max(rect.top - point.y, 0, point.y - rect.bottom);
        const edgeDist = Math.sqrt(dx * dx + dy * dy);

        if (edgeDist === 0 && id === retainedId) return id;
        if (edgeDist <= MAX_EDGE_DISTANCE && (!retainedId || edgeDist === 0)) {
          const cx = rect.left + rect.width / 2;
          const cy = rect.top + rect.height / 2;
          const centerDist = Math.sqrt((point.x - cx) ** 2 + (point.y - cy) ** 2);
          const score = edgeDist === 0 ? centerDist / Math.max(1, Math.hypot(rect.width, rect.height))
            : 1 + edgeDist;

          if (score < closestScore) {
            closestScore = score;
            closestId = id;
          }
        }
      }
    }

    return closestId ?? retainedId;
  }

  private handleTargetSelected(targetId: string): void {
    const target = this.targets.get(targetId);
    if (!target || target.disabled) return;
    this.lastActivation = Math.max(this.lastActivation, this.lastReliableAt);

    if (this.soundFeedbackEnabled) {
      this.playSoftSelectionTone();
    }

    try {
      target.onSelect();
    } catch (err) {
      console.error(`Error activating target ${targetId}:`, err);
    }
  }

  /**
   * Synthesize a gentle, non-jarring acoustic feedback chime
   */
  private playSoftSelectionTone(): void {
    try {
      if (!this.audioCtx) {
        const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
        if (AudioContextClass) {
          this.audioCtx = new AudioContextClass();
        }
      }

      if (!this.audioCtx) return;
      if (this.audioCtx.state === 'suspended') {
        this.audioCtx.resume();
      }

      const osc = this.audioCtx.createOscillator();
      const gain = this.audioCtx.createGain();

      osc.type = 'sine';
      // Crisp blue selection chime: C5 (523.25 Hz) -> E5 (659.25 Hz)
      osc.frequency.setValueAtTime(523.25, this.audioCtx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(659.25, this.audioCtx.currentTime + 0.1);

      gain.gain.setValueAtTime(0.08, this.audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, this.audioCtx.currentTime + 0.16);

      osc.connect(gain);
      gain.connect(this.audioCtx.destination);

      osc.start();
      osc.stop(this.audioCtx.currentTime + 0.16);
    } catch {
      // Audio playback fails silently if browser blocks autoplay
    }
  }
}
