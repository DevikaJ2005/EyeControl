/**
 * Milestone 1 Safety, Schema, Dwell & SOS Integrity Tests
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  GAZE_FEATURE_SCHEMA_ID,
  GAZE_FEATURE_VERSION,
  GAZE_REGRESSION_FEATURE_NAMES,
  GAZE_AUXILIARY_FEATURE_NAMES,
  GAZE_REGRESSION_FEATURE_COUNT,
  extractRegressionFeaturesV2,
  assertValidRegressionFeatures,
} from '../vision/FeatureSchema';
import { EyeFeatureExtractor } from '../vision/EyeFeatureExtractor';
import { RidgeRegression } from '../eyeTracking/RidgeRegression';
import { GazeModel } from '../eyeTracking/GazeModel';
import { SYNTHETIC_DEV_ONLY_PRIOR } from '../eyeTracking/PretrainedWeights';
import { SelectionManager } from '../interaction/SelectionManager';
import { DwellEngine } from '../interaction/DwellEngine';
import { CalibrationManager } from '../calibration/CalibrationManager';
import { CoordinateManager } from '../calibration/CoordinateManager';
import { DEFAULT_SETTINGS } from '../accessibility/AccessibilitySettings';

it('confirmed blink selection requires reopening on the same reliable target', () => {
  const selection = SelectionManager.getInstance();
  selection.reset();
  selection.setSelectionMethod('blink');
  selection.setSoundFeedback(false);
  const clicked = vi.fn();
  const rect = {left:100,right:220,top:100,bottom:170,width:120,height:70} as DOMRect;
  selection.registerTarget({id:'blink-confirm',label:'Blink confirm',element:{getBoundingClientRect:()=>rect} as HTMLElement,
    rect,onSelect:clicked});
  const point = {x:160,y:125};
  const open = {confidence:.95,isReliable:true,isBlinking:false,isFaceLost:false,isPoseExtreme:false,isOutOfBounds:false};
  const closed = {...open,isReliable:false,isBlinking:true,canConfirmBlink:true};
  selection.update(point,open,0);
  selection.update(point,closed,100);
  selection.update(point,open,220);
  expect(clicked).not.toHaveBeenCalled();
  for(const t of [300,400,500,600,700,800,900]) selection.update(point,closed,t);
  expect(clicked).not.toHaveBeenCalled();
  selection.update(point,open,950);
  selection.update(point,open,1000);
  expect(clicked).toHaveBeenCalledTimes(1);
  selection.update(point,closed,1100);
  selection.update(point,closed,1400);
  selection.update(point,open,1800);
  expect(clicked).toHaveBeenCalledTimes(1);
  selection.setSelectionMethod('hybrid');
  selection.reset();
});
import { ExtensionBridge } from '../services/ExtensionBridge';
import { SosBroadcastLoop, requestExternalDialerHandoff } from '../services/SosService';
import { EyeFeatureVector, GazeConfidenceResult } from '../types/tracking';

describe('Milestone 1 — Feature Schema Compatibility & Quarantine', () => {
  it('enforces canonical v2 9-feature schema', () => {
    expect(GAZE_FEATURE_SCHEMA_ID).toBe('eyecontrol-gaze-features-v2');
    expect(GAZE_FEATURE_VERSION).toBe(2);
    expect(GAZE_REGRESSION_FEATURE_COUNT).toBe(9);
    expect(GAZE_REGRESSION_FEATURE_NAMES).toEqual([
      'dAvgX',
      'dAvgY',
      'dLeftX',
      'dLeftY',
      'dRightX',
      'dRightY',
      'dYaw',
      'dPitch',
      'dRoll',
    ]);
    expect(GAZE_AUXILIARY_FEATURE_NAMES).toEqual([
      'leftOpenness',
      'rightOpenness',
      'faceScale',
    ]);
  });

  it('sanitizes NaN/Infinity inputs in EyeFeatureExtractor and rejects non-finite regression inputs', () => {
    const badFv: EyeFeatureVector = {
      leftIrisX: Number.NaN,
      leftIrisY: Number.POSITIVE_INFINITY,
      rightIrisX: Number.NEGATIVE_INFINITY,
      rightIrisY: 0.52,
      leftOpenness: Number.NaN,
      rightOpenness: 0.3,
      headYaw: Number.NaN,
      headPitch: Number.POSITIVE_INFINITY,
      headRoll: 0,
      faceCenterX: 0.5,
      faceCenterY: 0.5,
      faceScale: 0.35,
      timestamp: 1000,
    };

    const vec = EyeFeatureExtractor.toNumericArray(badFv, null);
    expect(vec).toHaveLength(9);
    expect(vec.every((n) => Number.isFinite(n))).toBe(true);
    expect(() => assertValidRegressionFeatures(vec)).not.toThrow();

    expect(() => assertValidRegressionFeatures([0, 0, 0, 0, 0, 0, 0, 0, Number.NaN])).toThrow();
    expect(() => assertValidRegressionFeatures([0, 0, 0, 0, 0, 0, 0, 0, Number.POSITIVE_INFINITY])).toThrow();
    expect(() => assertValidRegressionFeatures([0, 0, 0])).toThrow();
  });

  it('rejects dimension mismatches and non-finite inputs in RidgeRegression', () => {
    const ridge = new RidgeRegression(0.01, 1);
    const X = [
      [0.0, 0.0, 0, 0, 0, 0, 0, 0, 0],
      [0.1, 0.0, 0.1, 0, 0.1, 0, 0, 0, 0],
      [0.0, 0.1, 0, 0.1, 0, 0.1, 0, 0, 0],
      [-0.1, -0.1, -0.1, -0.1, -0.1, -0.1, 0, 0, 0],
    ];
    const y = [0.5, 0.7, 0.7, 0.3];
    ridge.fit(X, y);

    expect(() => ridge.predict([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])).toThrow(/dimension mismatch/i);
    expect(() => ridge.predict([0, 0, 0, 0, 0, 0, 0, 0, Number.NaN])).toThrow(/Non-finite/i);
    expect(() => extractRegressionFeaturesV2(mockNeutralFv(), null)).not.toThrow();
  });

  it('quarantines synthetic dev-only prior and blocks incompatible loading', () => {
    expect(SYNTHETIC_DEV_ONLY_PRIOR.isSyntheticDevOnly).toBe(true);
    expect(SYNTHETIC_DEV_ONLY_PRIOR.schemaVersion).toBe(1);
    expect(SYNTHETIC_DEV_ONLY_PRIOR.weightsX).toHaveLength(12);

    const model = new GazeModel();
    expect(() => model.loadPretrainedPrior()).toThrow(/quarantined synthetic prior/i);
    expect(() => model.loadPretrainedPrior({ allowSyntheticDevOnly: true })).toThrow(/incompatible/i);
    expect(model.getIsTrained()).toBe(false);
  });
});

function mockNeutralFv(): EyeFeatureVector {
  return {
    leftIrisX: 0.5,
    leftIrisY: 0.5,
    rightIrisX: 0.5,
    rightIrisY: 0.5,
    leftOpenness: 0.3,
    rightOpenness: 0.3,
    headYaw: 0,
    headPitch: 0,
    headRoll: 0,
    faceCenterX: 0.5,
    faceCenterY: 0.5,
    faceScale: 0.3,
    timestamp: 0,
  };
}

describe('Milestone 1 — Calibration & Confidence Safety Gating', () => {
  let selectionManager: SelectionManager;
  let selectedCount: number;

  const reliableConf: GazeConfidenceResult = {
    confidence: 0.92,
    isReliable: true,
    isBlinking: false,
    isFaceLost: false,
    isPoseExtreme: false,
    isOutOfBounds: false,
    systemStatus: 'validated_tracking',
  };

  beforeEach(() => {
    selectionManager = SelectionManager.getInstance();
    selectionManager.reset();
    selectionManager.getDwellEngine().setDwellDuration(1000);
    selectedCount = 0;

    selectionManager.registerTarget({
      id: 'safe-btn',
      element: {
        getBoundingClientRect: () => ({ left: 100, right: 300, top: 100, bottom: 200, width: 200, height: 100 }),
      } as unknown as HTMLElement,
      rect: { left: 100, right: 300, top: 100, bottom: 200 } as DOMRect,
      onSelect: () => {
        selectedCount++;
      },
      label: 'Safe Button',
    });
  });

  it('never activates selections when gaze is uncalibrated (even with prolonged fixation or blink)', () => {
    const uncalibratedConf: GazeConfidenceResult = {
      confidence: 0.3,
      isReliable: false,
      isBlinking: false,
      isFaceLost: false,
      isPoseExtreme: false,
      isOutOfBounds: false,
      systemStatus: 'calibration_required',
    };

    selectionManager.update({ x: 200, y: 150 }, uncalibratedConf, 1000);
    selectionManager.update({ x: 200, y: 150 }, uncalibratedConf, 2500);
    expect(selectedCount).toBe(0);
    expect(selectionManager.getActiveHoveredTarget()).toBeNull();

    const uncalibratedBlink: GazeConfidenceResult = {
      ...uncalibratedConf,
      isBlinking: true,
    };
    selectionManager.update({ x: 200, y: 150 }, uncalibratedBlink, 2600);
    selectionManager.update({ x: 200, y: 150 }, uncalibratedBlink, 3200);
    expect(selectedCount).toBe(0);
  });

  it('never activates selections during low-confidence non-blink tracking', () => {
    const lowConf: GazeConfidenceResult = {
      confidence: 0.4,
      isReliable: false,
      isBlinking: false,
      isFaceLost: false,
      isPoseExtreme: false,
      isOutOfBounds: false,
      systemStatus: 'temporarily_unavailable',
    };

    selectionManager.update({ x: 200, y: 150 }, lowConf, 1000);
    selectionManager.update({ x: 200, y: 150 }, lowConf, 2500);
    expect(selectedCount).toBe(0);
    expect(selectionManager.getDwellEngine()['state']).toBe('idle');
  });

  it('pauses/cancels on face loss and enforces stabilization cooldown on recovery', () => {
    selectionManager.update({ x: 200, y: 150 }, reliableConf, 1000);
    selectionManager.update({ x: 200, y: 150 }, reliableConf, 1800);
    expect(selectedCount).toBe(0);

    const faceLostConf: GazeConfidenceResult = {
      confidence: 0,
      isReliable: false,
      isBlinking: false,
      isFaceLost: true,
      isPoseExtreme: false,
      isOutOfBounds: false,
      systemStatus: 'face_not_detected',
    };
    selectionManager.update({ x: 200, y: 150 }, faceLostConf, 1900);
    expect(selectionManager.getDwellEngine()['state']).toBe('idle');

    // Recovery inside 450ms cooldown must NOT trigger accidental click
    selectionManager.update({ x: 200, y: 150 }, reliableConf, 2000);
    selectionManager.update({ x: 200, y: 150 }, reliableConf, 2300);
    expect(selectedCount).toBe(0);

    // After cooldown clears at 2500ms, full 1000ms dwell starts fresh
    selectionManager.update({ x: 200, y: 150 }, reliableConf, 2500);
    selectionManager.update({ x: 200, y: 150 }, reliableConf, 3100);
    expect(selectedCount).toBe(0);

    selectionManager.update({ x: 200, y: 150 }, reliableConf, 3550);
    expect(selectedCount).toBe(1);
  });
});

describe('Milestone 1 — Dwell Consistency & Proximity Alignment', () => {
  it('synchronizes default 1000ms dwell duration across AccessibilitySettings and DwellEngine', () => {
    const engine = new DwellEngine();
    expect(DEFAULT_SETTINGS.dwellDurationMs).toBe(1000);
    expect(engine.getDwellDuration()).toBe(1000);
  });

  it('syncs dwellTimeMs settings via ExtensionBridge safely even without browser storage', () => {
    const bridge = ExtensionBridge.getInstance();
    expect(() => bridge.syncSettings({ dwellTimeMs: 1500, soundFeedback: true })).not.toThrow();
  });

  it('uses consistent proximity entry/exit hysteresis', () => {
    const sm = SelectionManager.getInstance();
    sm.reset();
    sm.registerTarget({
      id: 'target-box',
      element: {
        getBoundingClientRect: () => ({ left: 200, right: 300, top: 200, bottom: 260, width: 100, height: 60 }),
      } as unknown as HTMLElement,
      rect: { left: 200, right: 300, top: 200, bottom: 260 } as DOMRect,
      onSelect: () => {},
      label: 'Target Box',
    });

    const reliableConf: GazeConfidenceResult = {
      confidence: 0.95,
      isReliable: true,
      isBlinking: false,
      isFaceLost: false,
      isPoseExtreme: false,
      isOutOfBounds: false,
      systemStatus: 'validated_tracking',
    };

    // 10px outside left edge (within 24px enter tolerance) -> enters & snaps
    sm.update({ x: 190, y: 230 }, reliableConf, 1000);
    expect(sm.getActiveHoveredTarget()?.id).toBe('target-box');
    const snapped = sm.getSnappedGazePoint();
    expect(snapped).not.toBeNull();
    expect(snapped!.x).toBeGreaterThan(190);

    // 60px outside right edge (beyond 48px exit tolerance) -> exits cleanly
    sm.update({ x: 360, y: 230 }, reliableConf, 1100);
    expect(sm.getActiveHoveredTarget()).toBeNull();
  });
});

describe('Milestone 1 — SOS Cancellation & Truthful Delivery Reporting', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reports truthful unconfirmed or failed dialer handoff and never claims confirmed delivery', () => {
    const noPhone = requestExternalDialerHandoff('');
    expect(noPhone.status).toBe('not_attempted');
    expect(noPhone.confirmedDelivery).toBe(false);

    const blocked = requestExternalDialerHandoff('+1-555-0199', () => null);
    expect(blocked.status).toBe('handoff_failed');
    expect(blocked.confirmedDelivery).toBe(false);

    const requested = requestExternalDialerHandoff('+1-555-0199', () => ({}));
    expect(requested.status).toBe('handoff_requested_unconfirmed');
    expect(requested.confirmedDelivery).toBe(false);
    expect(requested.message).toMatch(/NOT confirmed/i);
  });

  it('stops SOS repeat broadcast loop immediately upon cancellation without stale timer leaks', () => {
    vi.useFakeTimers();
    const loop = new SosBroadcastLoop(5000);
    let chimeCount = 0;
    let speakCount = 0;
    const pendingCallbacks: Array<() => void> = [];

    loop.start(
      () => {
        chimeCount++;
      },
      (onEnd) => {
        speakCount++;
        pendingCallbacks.push(onEnd);
      }
    );

    expect(loop.isActive()).toBe(true);
    expect(chimeCount).toBe(1);
    expect(speakCount).toBe(1);

    // Cancel before speech finishes -> even if speech onEnd fires late, next cycle must NOT schedule
    loop.stop();
    expect(loop.isActive()).toBe(false);
    pendingCallbacks.forEach((cb) => cb());
    vi.advanceTimersByTime(10000);

    expect(chimeCount).toBe(1);
    expect(speakCount).toBe(1);
  });
});

describe('Milestone 1 Post-Validation — 17-Point Calibration & Coordinate Mapping', () => {
  it('configures 17-point calibration targets + 4 validation targets in CalibrationManager', () => {
    let fakeNow = 1000;
    const perfSpy = vi.spyOn(performance, 'now').mockImplementation(() => fakeNow);
    try {
      const model = new GazeModel();
      const manager = new CalibrationManager(model);
      manager.start(1920, 1080, '17-point');

      const initialState = manager.getState();
      expect(initialState.step).toBe('baseline');

      // Advance past 1000ms settle duration and feed 35 baseline samples
      fakeNow = 2200;
      for (let i = 0; i < 35; i++) {
        manager.processFeatureVector(mockNeutralFv(), 1920, 1080, true);
      }
      const calibState = manager.getState();
      expect(calibState.step).toBe('calibrating');
      expect(calibState.totalTargets).toBe(17);
      expect(calibState.statusMessage).toContain('17-Point Calibration');
    } finally {
      perfSpy.mockRestore();
    }
  });

  it('maps normalized gaze coordinates accurately across viewports and scroll offsets', () => {
    const vpSmall = { width: 1280, height: 720 };
    const vpLarge = { width: 1920, height: 1080 };
    const norm = { x: 0.25, y: 0.75 };

    const pxSmall = CoordinateManager.normalizedToViewportPixels(norm, vpSmall);
    const pxLarge = CoordinateManager.normalizedToViewportPixels(norm, vpLarge);
    expect(pxSmall).toEqual({ x: 320, y: 540 });
    expect(pxLarge).toEqual({ x: 480, y: 810 });

    // Round-trip invariance
    expect(CoordinateManager.viewportPixelsToNormalized(pxSmall, vpSmall)).toEqual(norm);
    expect(CoordinateManager.viewportPixelsToNormalized(pxLarge, vpLarge)).toEqual(norm);

    // elementToNormalizedCenter uses viewport-relative getBoundingClientRect() (immune to scrollY)
    const mockElement = {
      getBoundingClientRect: () => ({ left: 400, top: 200, width: 200, height: 100 }),
    } as unknown as HTMLElement;
    const centerNorm = CoordinateManager.elementToNormalizedCenter(mockElement, { width: 1000, height: 500 });
    expect(centerNorm).toEqual({ x: 0.5, y: 0.5 });
  });
});
