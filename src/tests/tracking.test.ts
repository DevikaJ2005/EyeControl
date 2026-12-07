import { describe, it, expect, beforeEach, vi } from 'vitest';
import { RidgeRegression } from '../eyeTracking/RidgeRegression';
import { OneEuroFilter, OneEuroFilter2D } from '../interaction/OneEuroFilter';
import { GazeConfidence } from '../eyeTracking/GazeConfidence';
import { DwellEngine } from '../interaction/DwellEngine';
import { BlinkDetector } from '../interaction/BlinkDetector';
import { HeadPointer } from '../headTracking/HeadPointer';
import { HeadCalibration } from '../headTracking/HeadCalibration';
import { EyeFeatureExtractor } from '../vision/EyeFeatureExtractor';
import { HeadPoseEstimator } from '../vision/HeadPoseEstimator';
import { CalibrationPoints } from '../calibration/CalibrationPoints';
import { CalibrationManager } from '../calibration/CalibrationManager';
import { CalibrationValidator } from '../calibration/CalibrationValidator';
import { CoordinateManager } from '../calibration/CoordinateManager';
import { GazeModel } from '../eyeTracking/GazeModel';
import { verticalInput } from '../eyeTracking/VerticalCalibration';
import { applyGazeInversion, cameraOffsetToScreen, EyeTracker } from '../eyeTracking/EyeTracker';
import { FaceLandmarkerService } from '../vision/FaceLandmarker';
import { AdaptiveEyeRegionTracker } from '../vision/AdaptiveEyeRegionTracker';
import { resizeResearchRgb } from '../vision/ResearchEyeInput';
import { NormalizedLandmark, CalibrationResult, CalibrationSample, EyeFeatureVector, CentralBaselineData, TrackingConfigMode } from '../types/tracking';

it('maps unmirrored camera offsets to screen left/right and preserves vertical direction', () => {
  expect(cameraOffsetToScreen({ x: -0.1, y: -0.2 })).toEqual({ x: 0.1, y: -0.2 });
  expect(cameraOffsetToScreen({ x: 0.1, y: 0.2 })).toEqual({ x: -0.1, y: 0.2 });
});

it('uses round-to-even for 8-bit research eye resize ties', () => {
  const pixels = new Uint8Array([0, 1, 2, 1, 2, 3]);
  expect([...resizeResearchRgb(pixels, 2, 1, 1, 1)]).toEqual([0, 2, 2]);
});

it('preserves the width-relative vertical signal when the lid span halves', () => {
  const v2 = [0.1, 0.2, 0.1, 0.2, 0.1, 0.2, 0, 0.03, 0];
  const first = { leftIrisY:0.7, rightIrisY:0.7, leftOpenness:0.2, rightOpenness:0.2 } as EyeFeatureVector;
  const second = { ...first, leftIrisY:0.9, rightIrisY:0.9, leftOpenness:0.1, rightOpenness:0.1 };
  const a = verticalInput('eye-width', v2, first);
  const b = verticalInput('eye-width', v2, second);
  expect(a[0]).toBeCloseTo(b[0], 10);
  expect(a[1]).toBeCloseTo(b[1], 10);
  expect(a[2]).toBe(0.03);
  expect(verticalInput('legacy', v2, second)).toEqual(v2);
});

it('builds the neutral baseline exclusively from accepted post-settle frames', () => {
  const manager = new CalibrationManager(new GazeModel());
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
  const sample: EyeFeatureVector = {
    leftIrisX: 0.53, leftIrisY: 0.49, rightIrisX: 0.53, rightIrisY: 0.49,
    leftOpenness: 0.25, rightOpenness: 0.25, headYaw: 0.02, headPitch: 0, headRoll: 0,
    faceCenterX: 0.5, faceCenterY: 0.5, faceScale: 0.28, timestamp: 0,
  };
  try {
    manager.start(1920, 1080);
    for (let frame = 0; frame < 80; frame++) {
      manager.processFeatureVector({ ...sample, leftIrisX: 0.2 }, 1920, 1080);
    }
    manager.advanceTarget();
    expect(manager.getState().step).toBe('baseline');
    clock.mockReturnValue(5000);
    for (let frame = 0; frame < 80; frame++) {
      manager.processFeatureVector({ ...sample, leftIrisX: 0.2, leftOpenness: 0.02 }, 1920, 1080);
    }
    for (let frame = 0; frame < 35; frame++) manager.processFeatureVector(sample, 1920, 1080);
    expect(manager.getState().centralBaseline?.neutralLeftIris.x).toBe(0.53);
    manager.processFeatureVector(sample, 1919, 1080);
    expect(manager.getState().step).toBe('failed');
    expect(manager.getState().statusMessage).toContain('viewport changed');
  } finally {
    clock.mockRestore();
  }
});

describe('RidgeRegression Unit Tests', () => {
  it('accurately fits a known linear relationship with L2 regularization', () => {
    const ridge = new RidgeRegression(0.001, 1);
    // Known relationship: y = 2*x1 + 3*x2 + 5
    const X: number[][] = [
      [1, 2],
      [2, 1],
      [3, 4],
      [4, 3],
      [5, 5],
      [6, 7],
      [7, 6],
      [8, 9],
      [9, 8],
      [10, 10],
    ];
    const y = X.map(([x1, x2]) => 2 * x1 + 3 * x2 + 5);

    const fitResult = ridge.fit(X, y);
    expect(fitResult.r2).toBeGreaterThan(0.99);
    expect(fitResult.mse).toBeLessThan(0.01);

    // Predict on unseen point [5, 5] -> 2*5 + 3*5 + 5 = 30
    const pred = ridge.predict([5, 5]);
    expect(Math.abs(pred - 30)).toBeLessThan(0.5);
  });

  it('correctly handles polynomial feature expansion', () => {
    const ridge = new RidgeRegression(0.01, 2);
    const expanded = ridge.expandFeatures([2, 3]);
    // [x1, x2, x1^2, x2^2, x1*x2] -> [2, 3, 4, 9, 6]
    expect(expanded).toEqual([2, 3, 4, 9, 6]);
  });

  it('correctly solves linear system via Gauss-Jordan elimination', () => {
    // 2x + y = 5
    // x + 3y = 10
    // Solution: x = 1, y = 3
    const A = [
      [2, 1],
      [1, 3],
    ];
    const b = [5, 10];
    const sol = RidgeRegression.solveLinearSystem(A, b);
    expect(Math.abs(sol[0] - 1)).toBeLessThan(1e-5);
    expect(Math.abs(sol[1] - 3)).toBeLessThan(1e-5);
  });

  it('handles feature standardization correctly without division by zero', () => {
    const X = [
      [1, 5],
      [2, 5], // constant column
      [3, 5],
    ];
    const normalizer = RidgeRegression.computeNormalizer(X);
    expect(normalizer.mean[0]).toBe(2);
    expect(normalizer.std[1]).toBe(1.0); // Safe fallback for constant features
  });
});

describe('OneEuroFilter Unit Tests', () => {
  it('reduces high frequency jitter while preserving low frequency position', () => {
    const filter = new OneEuroFilter(30, 0.8, 0.007);
    let filtered = 0;
    // Feed constant 100 with random micro-noise +/- 1.0
    for (let i = 0; i < 20; i++) {
      const noisy = 100 + (i % 2 === 0 ? 0.8 : -0.8);
      filtered = filter.filter(noisy, i * 33);
    }
    expect(Math.abs(filtered - 100)).toBeLessThan(0.4);
  });

  it('2D filter smooths both X and Y dimensions', () => {
    const filter2D = new OneEuroFilter2D(30, 0.8, 0.007);
    const res = filter2D.filter(500, 300, 0);
    expect(res.x).toBe(500);
    expect(res.y).toBe(300);
  });
});

describe('GazeConfidence & BlinkDetector Unit Tests', () => {
  const confidenceEstimator = new GazeConfidence();
  const blinkDetector = new BlinkDetector(0.18);

  it('flags unreliable confidence when face is missing', () => {
    const res = confidenceEstimator.evaluate(false, null, { yaw: 0, pitch: 0, roll: 0, translation: { x: 0, y: 0, z: 0 } }, null);
    expect(res.isReliable).toBe(false);
    expect(res.isFaceLost).toBe(true);
    expect(res.confidence).toBe(0);
  });

  it('detects blinks and suspends confidence when eye openness is below threshold', () => {
    const mockEyes: any = {
      leftOpenness: 0.08, // Blink
      rightOpenness: 0.07,
    };
    const blinkRes = blinkDetector.update(mockEyes, 1000);
    expect(blinkRes.isBlinking).toBe(true);

    const confRes = confidenceEstimator.evaluate(true, mockEyes, { yaw: 0, pitch: 0, roll: 0, translation: { x: 0, y: 0, z: 0 } }, { x: 0.5, y: 0.5 });
    expect(confRes.isReliable).toBe(false);
    expect(confRes.isBlinking).toBe(true);
  });

  it('flags extreme head rotation as unreliable', () => {
    const mockEyes: any = {
      leftOpenness: 0.35,
      rightOpenness: 0.35,
    };
    // Yaw deviation > 0.5 rad (~28 deg)
    const extremePose = { yaw: 0.65, pitch: 0, roll: 0, translation: { x: 0, y: 0, z: 0 } };
    const res = confidenceEstimator.evaluate(true, mockEyes, extremePose, { x: 0.5, y: 0.5 });
    expect(res.isReliable).toBe(false);
    expect(res.isPoseExtreme).toBe(true);
  });
});

describe('DwellEngine State & Selection Rearming Unit Tests', () => {
  it('does not restore decayed dwell progress after a gap in samples', () => {
    const selected: string[] = [];
    const engine = new DwellEngine({ dwellTimeMs: 1000, gracePeriodMs: 450 }, id => selected.push(id));
    const confidence = {
      confidence: 1, isReliable: true, isBlinking: false,
      isFaceLost: false, isPoseExtreme: false, isOutOfBounds: false,
    };
    engine.update('target', confidence, 0);
    engine.update('target', confidence, 900);
    engine.update(null, confidence, 950);
    engine.update('target', confidence, 2300);
    engine.update('target', confidence, 2400);
    expect(selected).toEqual([]);
    engine.update('target', confidence, 3300);
    expect(selected).toEqual(['target']);
  });
  it('counts only observable dwell time across a blink', () => {
    const selections: string[] = [];
    const dwell = new DwellEngine({ dwellTimeMs: 1000 }, id => selections.push(id));
    const reliable = {
      confidence: 1, isReliable: true, isBlinking: false,
      isFaceLost: false, isPoseExtreme: false, isOutOfBounds: false,
    };
    dwell.update('target', reliable, 0);
    dwell.update('target', reliable, 700);
    dwell.update('target', { ...reliable, isBlinking: true, isReliable: false }, 750);
    dwell.update('target', reliable, 1100);
    expect(selections).toEqual([]);
    dwell.update('target', reliable, 1350);
    expect(selections).toEqual(['target']);
  });

  it('correctly manages dwell progression, completion, and rearming lockout', () => {
    let selectedId: string | null = null;
    const dwell = new DwellEngine({ dwellTimeMs: 1000 }, (id) => {
      selectedId = id;
    });

    const confidenceReliable = {
      confidence: 1.0,
      isReliable: true,
      isBlinking: false,
      isFaceLost: false,
      isPoseExtreme: false,
      isOutOfBounds: false,
    };

    // Hover over target 'button-1' at t = 0
    dwell.update('button-1', confidenceReliable, 0);

    // Update at t = 500ms (50% progress)
    dwell.update('button-1', confidenceReliable, 500);
    expect(selectedId).toBeNull();

    // Update at t = 1000ms (dwell complete!)
    dwell.update('button-1', confidenceReliable, 1000);
    expect(selectedId).toBe('button-1');

    // Continuing to look at 'button-1' at t = 1500ms MUST NOT re-trigger (rearming protection)
    selectedId = null;
    dwell.update('button-1', confidenceReliable, 1500);
    expect(selectedId).toBeNull(); // Still locked out

    // User looks away to null
    dwell.update(null, confidenceReliable, 1600);

    // Now look back at 'button-1' at t = 2000ms
    dwell.update('button-1', confidenceReliable, 2000);
    dwell.update('button-1', confidenceReliable, 3000);
    expect(selectedId).toBe('button-1'); // Re-triggers only after looking away
  });

  it('cancels dwell immediately when tracking confidence drops', () => {
    let triggered = false;
    const dwell = new DwellEngine({ dwellTimeMs: 1000 }, () => {
      triggered = true;
    });

    const confidenceReliable = {
      confidence: 1.0,
      isReliable: true,
      isBlinking: false,
      isFaceLost: false,
      isPoseExtreme: false,
      isOutOfBounds: false,
    };
    const confidenceLost = {
      confidence: 0,
      isReliable: false,
      isBlinking: false,
      isFaceLost: true,
      isPoseExtreme: false,
      isOutOfBounds: false,
    };

    dwell.update('target-1', confidenceReliable, 0);
    dwell.update('target-1', confidenceReliable, 400);

    // Tracking lost at t = 500ms
    dwell.update('target-1', confidenceLost, 500);

    // Even if time reaches 1100ms with lost tracking, must NOT fire
    dwell.update('target-1', confidenceLost, 1100);
    expect(triggered).toBe(false);
  });
});

describe('HeadPointer Dead Zone & Sensitivity Unit Tests', () => {
  it('applies dead zone around neutral position to prevent cursor jitter', () => {
    const pointer = new HeadPointer({ deadZoneYaw: 0.05, deadZonePitch: 0.05 });
    pointer.setNeutralPose({
      neutralYaw: 0,
      neutralPitch: 0,
      neutralRoll: 0,
      neutralFaceX: 0.5,
      neutralFaceY: 0.5,
    });

    // Small head tremor within deadzone (yaw = 0.02 rad)
    const pos = pointer.mapToScreen(
      { yaw: 0.02, pitch: 0.01, roll: 0, translation: { x: 0, y: 0, z: 0 } },
      1920,
      1080
    );
    // Should remain centered at 1920/2 = 960 and 1080/2 = 540
    expect(pos.x).toBe(960);
    expect(pos.y).toBe(540);
  });

  it('moves pointer proportionally when head turns past dead zone', () => {
    const pointer = new HeadPointer({ deadZoneYaw: 0.02, deadZonePitch: 0.02 });
    pointer.setNeutralPose({
      neutralYaw: 0,
      neutralPitch: 0,
      neutralRoll: 0,
      neutralFaceX: 0.5,
      neutralFaceY: 0.5,
    });

    // Turning head to user's right (camera left: negative yaw) moves pointer right
    const posRight = pointer.mapToScreen(
      { yaw: -0.15, pitch: 0, roll: 0, translation: { x: 0, y: 0, z: 0 } },
      1920,
      1080
    );
    expect(posRight.x).toBeGreaterThan(960);

    // Turning head to user's left moves pointer left
    const posLeft = pointer.mapToScreen(
      { yaw: 0.15, pitch: 0, roll: 0, translation: { x: 0, y: 0, z: 0 } },
      1920,
      1080
    );
    expect(posLeft.x).toBeLessThan(960);

    // Tilting head down (+pitch) moves pointer down (>540)
    const posDown = pointer.mapToScreen(
      { yaw: 0, pitch: 0.15, roll: 0, translation: { x: 0, y: 0, z: 0 } },
      1920,
      1080
    );
    expect(posDown.y).toBeGreaterThan(540);

    // Tilting head up (-pitch) moves pointer up (<540)
    const posUp = pointer.mapToScreen(
      { yaw: 0, pitch: -0.15, roll: 0, translation: { x: 0, y: 0, z: 0 } },
      1920,
      1080
    );
    expect(posUp.y).toBeLessThan(540);
  });

  it('collects neutral head posture samples and computes neutral pose accurately', () => {
    const calib = new HeadCalibration();
    calib.startRecording(10);
    expect(calib.getIsCollecting()).toBe(true);
    expect(calib.getProgress()).toBe(0);

    for (let i = 0; i < 10; i++) {
      calib.addSample({
        yaw: 0.05,
        pitch: -0.02,
        roll: 0.01,
        translation: { x: 0.48, y: 0.52, z: 0 },
      });
    }

    expect(calib.getIsCollecting()).toBe(false);
    expect(calib.getProgress()).toBe(1.0);

    const neutral = calib.computeNeutralPose();
    expect(neutral).not.toBeNull();
    expect(neutral!.neutralYaw).toBeCloseTo(0.05, 3);
    expect(neutral!.neutralPitch).toBeCloseTo(-0.02, 3);
  });
});

describe('Calibration & Validation Engine Unit Tests', () => {
  it('generates 9-point grid and 5 distinct held-out validation points with safe margins', () => {
    const grid = CalibrationPoints.get9PointGrid(1920, 1080);
    expect(grid.trainTargets.length).toBe(9);
    expect(grid.validationTargets.length).toBe(5);

    // Ensure validation points are never duplicated in training set
    const trainIds = new Set(grid.trainTargets.map(t => t.id));
    for (const val of grid.validationTargets) {
      expect(trainIds.has(val.id)).toBe(false);
      expect(val.isValidationOnly).toBe(true);
    }

    // Verify safe margins (within 0.15 to 0.85)
    for (const t of grid.trainTargets) {
      expect(t.normalizedX).toBeGreaterThanOrEqual(0.14);
      expect(t.normalizedX).toBeLessThanOrEqual(0.86);
      expect(t.normalizedY).toBeGreaterThanOrEqual(0.14);
      expect(t.normalizedY).toBeLessThanOrEqual(0.86);
    }
  });

  it('validates calibration samples without fabricated numbers and selects model via LOOCV', () => {
    const model = new GazeModel(0.01, 1);
    const grid = CalibrationPoints.get9PointGrid(1920, 1080);

    const baseline: CentralBaselineData = {
      neutralYaw: 0.03,
      neutralPitch: -0.02,
      neutralRoll: 0.01,
      neutralLeftIris: { x: 0.54, y: 0.46 },
      neutralRightIris: { x: 0.53, y: 0.47 },
      neutralFaceCenter: { x: 0.5, y: 0.5 },
      collectedAt: 1000,
    };
    model.setCentralBaseline(baseline);

    // Create synthetic training samples
    const trainSamples: CalibrationSample[] = [];
    for (const target of grid.trainTargets) {
      for (let i = 0; i < 15; i++) {
        const rawFv: EyeFeatureVector = {
          leftIrisX: (target.normalizedX - 0.5) * 0.4 + 0.5,
          leftIrisY: (target.normalizedY - 0.5) * 0.4 + 0.5,
          rightIrisX: (target.normalizedX - 0.5) * 0.4 + 0.5,
          rightIrisY: (target.normalizedY - 0.5) * 0.4 + 0.5,
          leftOpenness: 0.35,
          rightOpenness: 0.35,
          headYaw: 0,
          headPitch: 0,
          headRoll: 0,
          faceCenterX: 0.5,
          faceCenterY: 0.5,
          faceScale: 0.3,
          timestamp: 1000 + i * 33,
        };
        trainSamples.push({
          target,
          features: EyeFeatureExtractor.toNumericArray(rawFv, baseline),
          rawFeatureVector: rawFv,
          timestamp: rawFv.timestamp,
        });
      }
    }

    const probeFeatures = trainSamples[0].rawFeatureVector;
    expect(EyeFeatureExtractor.toNumericArray({
      ...probeFeatures,
      leftOpenness: probeFeatures.leftOpenness * 0.7,
      rightOpenness: probeFeatures.rightOpenness * 0.7,
      faceScale: probeFeatures.faceScale * 1.2,
    }, baseline)).toEqual(EyeFeatureExtractor.toNumericArray(probeFeatures, baseline));

    // Held-out validation samples (5 targets)
    const valSamples: CalibrationSample[] = [];
    for (const target of grid.validationTargets) {
      for (let i = 0; i < 10; i++) {
        const rawFv: EyeFeatureVector = {
          leftIrisX: (target.normalizedX - 0.5) * 0.4 + 0.5,
          leftIrisY: (target.normalizedY - 0.5) * 0.4 + 0.5,
          rightIrisX: (target.normalizedX - 0.5) * 0.4 + 0.5,
          rightIrisY: (target.normalizedY - 0.5) * 0.4 + 0.5,
          leftOpenness: 0.35,
          rightOpenness: 0.35,
          headYaw: 0,
          headPitch: 0,
          headRoll: 0,
          faceCenterX: 0.5,
          faceCenterY: 0.5,
          faceScale: 0.3,
          timestamp: 2000 + i * 33,
        };
        valSamples.push({
          target,
          features: EyeFeatureExtractor.toNumericArray(rawFv, baseline),
          rawFeatureVector: rawFv,
          timestamp: rawFv.timestamp,
        });
      }
    }

    const result = model.train(trainSamples, valSamples, 1920, 1080, '9-point');
    expect(result.targetMetrics.length).toBe(5); // 5 held-out targets
    expect(result.overallAccuracyPercentage).toBeGreaterThanOrEqual(80);
    expect(result.passed).toBe(true);
    expect(result.r2X).toBeGreaterThan(0.9);
    expect(result.r2Y).toBeGreaterThan(0.9);
    expect(result.modelType).toBeDefined();
    expect(result.featureVersion).toBe(2);
    const priorChoice = model.selectBestCandidateLOOCV(trainSamples);
    const priorX = new RidgeRegression(priorChoice.lambda, priorChoice.degree);
    priorX.fit(trainSamples.map(sample => sample.features), trainSamples.map(sample => sample.target.normalizedX));
    expect(result.weightsX).toEqual(priorX.getWeights());
    expect(result.verticalModel?.mean.length).toBe(result.weightsY.length);

    const restoredModel = new GazeModel();
    expect(restoredModel.deserialize(result)).toBe(true);
    expect(restoredModel.getCentralBaseline()).toEqual(baseline);

    const probe = trainSamples[0].rawFeatureVector;
    expect(restoredModel.predict(probe).normalized.x).toBeCloseTo(model.predict(probe).normalized.x, 10);
    expect(restoredModel.predict(probe).normalized.y).toBeCloseTo(model.predict(probe).normalized.y, 10);
    const activePrediction = restoredModel.predictRaw(probe);
    expect(restoredModel.activateValidatedCalibration({...result,passed:false})).toBe(false);
    expect(restoredModel.activateValidatedCalibration({...result,weightsY:[NaN]})).toBe(false);
    expect(restoredModel.getLastCalibrationResult()).toBe(result);
    expect(restoredModel.predictRaw(probe)).toEqual(activePrediction);

    const legacyCalibration: CalibrationResult = { ...result };
    delete (legacyCalibration as Partial<CalibrationResult>).centralBaseline;

    const legacyModel = new GazeModel();
    expect(legacyModel.deserialize(legacyCalibration)).toBe(false);
    expect(legacyModel.getIsTrained()).toBe(false);

    const outdatedModel = new GazeModel();
    expect(outdatedModel.deserialize({ ...result, featureVersion: 1 })).toBe(false);
    expect(outdatedModel.getIsTrained()).toBe(false);
  });

  it('selects a quadratic model when gaze features have a nonlinear mapping', () => {
    const model = new GazeModel();
    const grid = CalibrationPoints.get9PointGrid(1920, 1080);
    const samples: CalibrationSample[] = grid.trainTargets.map((target) => {
      const dx = target.normalizedX - 0.5;
      const dy = target.normalizedY - 0.5;
      const rawFeatureVector: EyeFeatureVector = {
        leftIrisX: 0.5 + dx + 1.5 * dx * dx,
        leftIrisY: 0.5 + dy + 1.5 * dy * dy,
        rightIrisX: 0.5 + dx + 1.5 * dx * dx,
        rightIrisY: 0.5 + dy + 1.5 * dy * dy,
        leftOpenness: 0.35,
        rightOpenness: 0.35,
        headYaw: 0,
        headPitch: 0,
        headRoll: 0,
        faceCenterX: 0.5,
        faceCenterY: 0.5,
        faceScale: 0.3,
        timestamp: 1000,
      };

      return {
        target,
        features: EyeFeatureExtractor.toNumericArray(rawFeatureVector),
        rawFeatureVector,
        timestamp: rawFeatureVector.timestamp,
      };
    });

    const result = model.train(samples, [], 1920, 1080);
    expect(result.modelDegree).toBe(2);

    const restoredModel = new GazeModel();
    expect(restoredModel.deserialize(result)).toBe(true);
    expect(restoredModel.predict(samples[0].rawFeatureVector).normalized.x)
      .toBeCloseTo(model.predict(samples[0].rawFeatureVector).normalized.x, 10);
  });
});

describe('CoordinateManager & Out-of-Bounds Rejection Tests', () => {
  it('inverts calibrated gaze directions around screen center when requested', () => {
    expect(applyGazeInversion({ x: 0.2, y: 0.7 }, true, false)).toEqual({ x: 0.8, y: 0.7 });
    const invertedY = applyGazeInversion({ x: 0.2, y: 0.7 }, false, true);
    expect(invertedY.x).toBe(0.2);
    expect(invertedY.y).toBeCloseTo(0.3, 10);
    expect(applyGazeInversion({ x: 0.5, y: 0.5 }, true, true)).toEqual({ x: 0.5, y: 0.5 });
  });

  it('correctly maps normalized [0..1] coordinates for 1366x768 viewport', () => {
    const vp = { width: 1366, height: 768 };
    const centerNorm = { x: 0.5, y: 0.5 };
    const centerPx = CoordinateManager.normalizedToViewportPixels(centerNorm, vp);
    expect(centerPx.x).toBe(683);
    expect(centerPx.y).toBe(384);

    const backNorm = CoordinateManager.viewportPixelsToNormalized(centerPx, vp);
    expect(backNorm.x).toBeCloseTo(0.5, 4);
    expect(backNorm.y).toBeCloseTo(0.5, 4);
  });

  it('correctly maps normalized [0..1] coordinates for 1280x720 viewport', () => {
    const vp = { width: 1280, height: 720 };
    const cornerNorm = { x: 0.85, y: 0.15 };
    const cornerPx = CoordinateManager.normalizedToViewportPixels(cornerNorm, vp);
    expect(cornerPx.x).toBe(1088);
    expect(cornerPx.y).toBe(108);

    const backNorm = CoordinateManager.viewportPixelsToNormalized(cornerPx, vp);
    expect(backNorm.x).toBeCloseTo(0.85, 4);
    expect(backNorm.y).toBeCloseTo(0.15, 4);
  });

  it('strictly rejects negative prediction (-105, 181) as out of bounds', () => {
    const vp = { width: 1366, height: 768 };
    const negativePx = { x: -105, y: 181 };
    const norm = CoordinateManager.viewportPixelsToNormalized(negativePx, vp);

    // norm.x is -0.0768, which is outside the screen margin!
    expect(norm.x).toBeLessThan(0);
    expect(CoordinateManager.isWithinBounds(norm, 0.05)).toBe(false);

    // Evaluate confidence with out-of-bounds prediction
    const confEstimator = new GazeConfidence();
    const confResult = confEstimator.evaluate(
      true,
      {
        leftIrisCenter: { x: 0.3, y: 0.4 },
        leftInnerCorner: { x: 0.35, y: 0.4 },
        leftOuterCorner: { x: 0.25, y: 0.4 },
        leftUpperLid: { x: 0.3, y: 0.38 },
        leftLowerLid: { x: 0.3, y: 0.42 },
        leftEyeWidth: 0.1,
        leftEyeHeight: 0.04,
        leftOpenness: 0.4,
        leftNormalizedIris: { x: 0.5, y: 0.5 },
        rightIrisCenter: { x: 0.7, y: 0.4 },
        rightInnerCorner: { x: 0.65, y: 0.4 },
        rightOuterCorner: { x: 0.75, y: 0.4 },
        rightUpperLid: { x: 0.7, y: 0.38 },
        rightLowerLid: { x: 0.7, y: 0.42 },
        rightEyeWidth: 0.1,
        rightEyeHeight: 0.04,
        rightOpenness: 0.4,
        rightNormalizedIris: { x: 0.5, y: 0.5 },
        normalizedIpd: 0.4,
      },
      { yaw: 0, pitch: 0, roll: 0, translation: { x: 0, y: 0, z: 0 } },
      norm,
      null,
      true // calibrated
    );

    // Coordinate (-105, 181) must NEVER be accepted as reliable!
    expect(confResult.isOutOfBounds).toBe(true);
    expect(confResult.isReliable).toBe(false);
    expect(confResult.confidence).toBeLessThanOrEqual(0.1);
    expect(confResult.systemStatus).toBe('temporarily_unavailable');
  });

  it('accounts for window resizing dynamically', () => {
    const vpSmall = { width: 1024, height: 600 };
    const vpLarge = { width: 2560, height: 1440 };

    const norm = { x: 0.5, y: 0.5 };
    const pxSmall = CoordinateManager.normalizedToViewportPixels(norm, vpSmall);
    const pxLarge = CoordinateManager.normalizedToViewportPixels(norm, vpLarge);

    expect(pxSmall).toEqual({ x: 512, y: 300 });
    expect(pxLarge).toEqual({ x: 1280, y: 720 });
  });
});

describe('AdaptiveEyeRegionTracker Unit Tests', () => {
  // Helper to generate a realistic 478-landmark array
  const createMockLandmarks = (faceWidth: number = 0.35, isTilted: boolean = false): NormalizedLandmark[] => {
    const landmarks: NormalizedLandmark[] = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5, z: 0 }));

    // Face boundary
    const halfW = faceWidth / 2;
    landmarks[EyeFeatureExtractor.FACE_LEFT] = { x: 0.5 - halfW, y: 0.5, z: 0 };
    landmarks[EyeFeatureExtractor.FACE_RIGHT] = { x: 0.5 + halfW, y: 0.5, z: 0 };
    landmarks[EyeFeatureExtractor.FACE_TOP] = { x: 0.5, y: 0.2, z: 0 };
    landmarks[EyeFeatureExtractor.FACE_BOTTOM] = { x: 0.5, y: 0.8, z: 0 };
    landmarks[EyeFeatureExtractor.NOSE_TIP] = { x: 0.5, y: 0.5, z: 0 };

    // LEFT eye constants (person's anatomical left): placed at x ~ 0.35 to 0.45 in this mock
    landmarks[EyeFeatureExtractor.LEFT_OUTER_CORNER] = { x: 0.35, y: 0.4, z: 0 };
    landmarks[EyeFeatureExtractor.LEFT_INNER_CORNER] = { x: 0.45, y: 0.4, z: 0 };
    landmarks[EyeFeatureExtractor.LEFT_UPPER_LID] = { x: 0.40, y: 0.37, z: 0 };
    landmarks[EyeFeatureExtractor.LEFT_LOWER_LID] = { x: 0.40, y: 0.43, z: 0 };
    landmarks[EyeFeatureExtractor.LEFT_IRIS_CENTER] = { x: 0.40, y: 0.40, z: 0 };
    landmarks[474] = { x: 0.39, y: 0.40, z: 0 };
    landmarks[475] = { x: 0.41, y: 0.40, z: 0 };
    landmarks[476] = { x: 0.40, y: 0.39, z: 0 };
    landmarks[477] = { x: 0.40, y: 0.41, z: 0 };

    // RIGHT eye constants (person's anatomical right): placed at x ~ 0.55 to 0.65 in this mock
    landmarks[EyeFeatureExtractor.RIGHT_INNER_CORNER] = { x: 0.55, y: 0.4, z: 0 };
    landmarks[EyeFeatureExtractor.RIGHT_OUTER_CORNER] = { x: 0.65, y: 0.4, z: 0 };
    landmarks[EyeFeatureExtractor.RIGHT_UPPER_LID] = { x: 0.60, y: 0.37, z: 0 };
    landmarks[EyeFeatureExtractor.RIGHT_LOWER_LID] = { x: 0.60, y: 0.43, z: 0 };
    landmarks[EyeFeatureExtractor.RIGHT_IRIS_CENTER] = { x: 0.60, y: 0.40, z: 0 };
    landmarks[469] = { x: 0.59, y: 0.40, z: 0 };
    landmarks[470] = { x: 0.61, y: 0.40, z: 0 };
    landmarks[471] = { x: 0.60, y: 0.39, z: 0 };
    landmarks[472] = { x: 0.60, y: 0.41, z: 0 };

    return landmarks;
  };

  it('extracts separate left and right eye ROIs with appropriate margins', () => {
    const tracker = new AdaptiveEyeRegionTracker('adaptive_dual_view');
    const landmarks = createMockLandmarks(0.35);

    const state = tracker.processFrame(landmarks, { yaw: 0, pitch: 0, roll: 0, translation: { x: 0, y: 0, z: 0 } }, 640, 480);

    expect(state.leftEyeROI).not.toBeNull();
    expect(state.rightEyeROI).not.toBeNull();
    expect(state.leftEyeROI!.isDetected).toBe(true);
    expect(state.rightEyeROI!.isDetected).toBe(true);

    // LEFT eye landmarks placed at x~0.35–0.45 (person's anatomical left = camera right in an
    // unmirrored feed; in this mock we follow constant names so LEFT_* is at camera-left x)
    expect(state.leftEyeROI!.box.x).toBeLessThan(0.45);
    expect(state.leftEyeROI!.box.x + state.leftEyeROI!.box.width).toBeGreaterThan(0.35);

    // RIGHT eye landmarks placed at x~0.55–0.65
    expect(state.rightEyeROI!.box.x).toBeLessThan(0.65);
    expect(state.rightEyeROI!.box.x + state.rightEyeROI!.box.width).toBeGreaterThan(0.55);
  });

  it('uses the iris perimeter centroid when the center landmark is stationary', () => {
    const landmarks = createMockLandmarks();
    landmarks[EyeFeatureExtractor.LEFT_IRIS_CENTER] = { x: 0.40, y: 0.40, z: 0 };
    landmarks[474] = { x: 0.39, y: 0.43, z: 0 };
    landmarks[475] = { x: 0.41, y: 0.43, z: 0 };
    landmarks[476] = { x: 0.40, y: 0.42, z: 0 };
    landmarks[477] = { x: 0.40, y: 0.44, z: 0 };

    const eye = EyeFeatureExtractor.extractEyeLandmarks(landmarks);
    const diagnostic = EyeFeatureExtractor.getDiagnosticOverlayData(landmarks);

    expect(eye?.leftIrisCenter.y).toBeCloseTo(0.43, 5);
    expect(diagnostic?.leftIris.y).toBeCloseTo(0.43, 5);
  });

  it('rejects the near-closed eyelid geometry that amplified the archived iris ratio', () => {
    const landmarks = createMockLandmarks();
    const upper = 0.4;
    const span = 0.000243485;
    landmarks[386] = { x: 0.4, y: upper, z: 0 };
    landmarks[374] = { x: 0.4, y: upper + span, z: 0 };
    const outlierY = upper + 0.42 * span + (-12.0747 - 0.5) * span;
    for (const index of [474, 475, 476, 477]) {
      landmarks[index] = { x: 0.4, y: outlierY, z: 0 };
    }
    const eyes = EyeFeatureExtractor.extractEyeLandmarks(landmarks)!;
    expect(eyes.hasReliableIrisGeometry).toBe(false);
    expect(eyes.leftNormalizedIris.y).toBe(0.5);
    const pose = { yaw: 0, pitch: 0, roll: 0, translation: { x: 0, y: 0, z: 0 } };
    expect(EyeFeatureExtractor.buildFeatureVector(landmarks, pose)).toBeNull();
    const confidence = new GazeConfidence().evaluate(true, eyes, pose, { x: 0.5, y: 0.5 }, null, true);
    expect(confidence.isReliable).toBe(false);
    expect(confidence.isBlinking).toBe(false);
  });

  it('holds the cursor through invalid predictions and seeds recovery with the next valid frame', () => {
    const service = FaceLandmarkerService.getInstance();
    vi.spyOn(service, 'detectVideoFrame').mockReturnValue({
      faceLandmarks: [createMockLandmarks().map(point => ({ ...point, visibility: 1 }))],
      faceBlendshapes: [],
      facialTransformationMatrixes: [],
    });
    vi.spyOn(CoordinateManager, 'getViewport').mockReturnValue({
      width: 1000, height: 600, devicePixelRatio: 1, scrollX: 0, scrollY: 0,
    });
    vi.spyOn(HeadPoseEstimator, 'estimate').mockReturnValue({
      yaw: 0, pitch: 0, roll: 0, translation: { x: 0, y: 0, z: 0 },
    });
    try {
      const model = new GazeModel();
      vi.spyOn(model, 'getIsTrained').mockReturnValue(true);
      vi.spyOn(model, 'getLastCalibrationResult').mockReturnValue({ passed: true } as CalibrationResult);
      const predict = vi.fn((x: number) => ({ normalized: { x, y: 0.5 }, pixel: { x: x * 1000, y: 300 } }));
      const tracker = new EyeTracker(model, 'standard', { predict: () => predict(point) });
      const video = { videoWidth: 640, videoHeight: 480 } as HTMLVideoElement;
      let point = 0.25;
      tracker.start();
      expect(tracker.processFrame(video, 0)?.filteredX).toBe(250);
      point = 120;
      const offScreen = tracker.processFrame(video, 33);
      expect(offScreen?.filteredX).toBe(250);
      expect(offScreen?.confidence.isReliable).toBe(false);
      point = NaN;
      expect(tracker.processFrame(video, 66)?.filteredX).toBe(250);
      point = 0.75;
      expect(tracker.processFrame(video, 100)?.filteredX).toBe(750);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('adaptively expands ROI context margin when user moves further away from camera', () => {
    const tracker = new AdaptiveEyeRegionTracker('adaptive_dual_view');

    // 1. Standard distance (face width 0.35)
    const normalLandmarks = createMockLandmarks(0.35);
    const normalState = tracker.processFrame(normalLandmarks, { yaw: 0, pitch: 0, roll: 0, translation: { x: 0, y: 0, z: 0 } }, 640, 480);
    expect(normalState.adaptiveZoomFactor).toBeCloseTo(1.0, 1);

    // 2. Farther distance (face width drops to 0.20)
    tracker.reset();
    const farLandmarks = createMockLandmarks(0.20);
    const farState = tracker.processFrame(farLandmarks, { yaw: 0, pitch: 0, roll: 0, translation: { x: 0, y: 0, z: 0 } }, 640, 480);
    expect(farState.adaptiveZoomFactor).toBeGreaterThan(1.3);
  });

  it('accurately maps camera-frame coordinates to enlarged cropped canvas pixel space', () => {
    const roiBox = { x: 0.30, y: 0.35, width: 0.20, height: 0.10 };
    const iris = { x: 0.40, y: 0.40 }; // Exactly at center of ROI box

    const canvasW = 200;
    const canvasH = 100;

    const mapped = AdaptiveEyeRegionTracker.mapToCrop(iris, roiBox, canvasW, canvasH);
    expect(mapped.x).toBeCloseTo(100, 1); // 50% across canvas
    expect(mapped.y).toBeCloseTo(50, 1);  // 50% across canvas
  });

  it('detects head tilt and triggers repositioning guidance', () => {
    const tracker = new AdaptiveEyeRegionTracker('adaptive_dual_view');
    const landmarks = createMockLandmarks(0.35);

    // Severe yaw tilt
    const tiltedPose = { yaw: 0.50, pitch: 0, roll: 0, translation: { x: 0, y: 0, z: 0 } };
    const state = tracker.processFrame(landmarks, tiltedPose, 640, 480);

    expect(state.isStabilized).toBe(false);
    expect(state.repositionInstruction).toContain('tilted');
    expect(tracker.isStableForCalibration()).toBe(false);
  });

  it('records performance profiling latencies and benchmark sessions', () => {
    const tracker = new AdaptiveEyeRegionTracker('adaptive_dual_view');
    const landmarks = createMockLandmarks(0.35);

    const state = tracker.processFrame(
      landmarks,
      { yaw: 0, pitch: 0, roll: 0, translation: { x: 0, y: 0, z: 0 } },
      640,
      480,
      { faceDetectionMs: 12.5, featureExtractionMs: 1.2 }
    );

    expect(state.telemetry.faceDetectionMs).toBe(12.5);
    expect(state.telemetry.featureExtractionMs).toBe(1.2);
    expect(state.telemetry.totalInferenceMs).toBeGreaterThanOrEqual(13.7);

    // Record a benchmark session
    tracker.recordBenchmarkSession({
      sessionId: 'sess-test',
      configMode: 'adaptive_dual_view',
      timestamp: Date.now(),
      meanErrorPx: 42.5,
      medianErrorPx: 38.0,
      selectionAccuracy: 95.0,
      fps: 30,
      trackingAvailability: 99.0,
      totalInferenceMs: 14.2,
    });

    const sessions = tracker.getBenchmarkSessions();
    expect(sessions.length).toBe(1);
    expect(sessions[0].configMode).toBe('adaptive_dual_view');
  });
});
