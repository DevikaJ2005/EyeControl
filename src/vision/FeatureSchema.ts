/**
 * FeatureSchema
 * Canonical, versioned feature contract shared between EyeControl TypeScript runtime
 * and EyeControl_ML_Lab Python training/evaluation scripts.
 *
 * Schema ID: eyecontrol-gaze-features-v2 (featureVersion = 2)
 *
 * Units & Normalization:
 * - dAvgX, dAvgY:   Unitless binocular mean iris displacement relative to neutral baseline
 *                   (normalized by eye horizontal/vertical span; centered at 0.0 when fixating center).
 * - dLeftX, dLeftY: Unitless left-eye iris offset relative to neutralLeftIris.
 * - dRightX, dRightY: Unitless right-eye iris offset relative to neutralRightIris.
 * - dYaw, dPitch, dRoll: Head rotation deltas in radians relative to neutral baseline pose.
 *
 * Auxiliary gating/ROI metadata (NOT included in v2 regression inputs so natural blinks,
 * squinting, and minor camera-distance shifts do not perturb calibrated gaze predictions):
 * - leftOpenness, rightOpenness (height/width ratio, unitless)
 * - faceScale (normalized inter-cheek width relative to frame width, unitless)
 */

import { CentralBaselineData, EyeFeatureVector } from '../types/tracking';

export const GAZE_FEATURE_SCHEMA_ID = 'eyecontrol-gaze-features-v2' as const;
export const GAZE_FEATURE_VERSION = 2 as const;

export const GAZE_REGRESSION_FEATURE_NAMES = [
  'dAvgX',
  'dAvgY',
  'dLeftX',
  'dLeftY',
  'dRightX',
  'dRightY',
  'dYaw',
  'dPitch',
  'dRoll',
] as const;

export const GAZE_AUXILIARY_FEATURE_NAMES = [
  'leftOpenness',
  'rightOpenness',
  'faceScale',
] as const;

export type GazeRegressionFeatureName = (typeof GAZE_REGRESSION_FEATURE_NAMES)[number];

export const GAZE_REGRESSION_FEATURE_COUNT = GAZE_REGRESSION_FEATURE_NAMES.length; // 9

export function sanitizeFinite(value: number | undefined | null, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function hasNonFiniteValue(values: readonly number[]): boolean {
  for (let i = 0; i < values.length; i++) {
    if (typeof values[i] !== 'number' || !Number.isFinite(values[i])) {
      return true;
    }
  }
  return false;
}

/**
 * Validates and converts an EyeFeatureVector + optional CentralBaselineData into the exact
 * 9-element numeric array matching GAZE_REGRESSION_FEATURE_NAMES.
 * Guarantees zero NaN or Infinity values reach regression inference.
 */
export function extractRegressionFeaturesV2(
  fv: EyeFeatureVector,
  baseline?: CentralBaselineData | null
): number[] {
  const bYaw = sanitizeFinite(baseline?.neutralYaw, 0);
  const bPitch = sanitizeFinite(baseline?.neutralPitch, 0);
  const bRoll = sanitizeFinite(baseline?.neutralRoll, 0);
  const bLeftX = sanitizeFinite(baseline?.neutralLeftIris?.x, 0.5);
  const bLeftY = sanitizeFinite(baseline?.neutralLeftIris?.y, 0.5);
  const bRightX = sanitizeFinite(baseline?.neutralRightIris?.x, 0.5);
  const bRightY = sanitizeFinite(baseline?.neutralRightIris?.y, 0.5);

  const leftIrisX = sanitizeFinite(fv.leftIrisX, bLeftX);
  const leftIrisY = sanitizeFinite(fv.leftIrisY, bLeftY);
  const rightIrisX = sanitizeFinite(fv.rightIrisX, bRightX);
  const rightIrisY = sanitizeFinite(fv.rightIrisY, bRightY);

  const dLeftX = leftIrisX - bLeftX;
  const dLeftY = leftIrisY - bLeftY;
  const dRightX = rightIrisX - bRightX;
  const dRightY = rightIrisY - bRightY;

  const dAvgX = (dLeftX + dRightX) / 2;
  const dAvgY = (dLeftY + dRightY) / 2;

  const dYaw = sanitizeFinite(fv.headYaw, bYaw) - bYaw;
  const dPitch = sanitizeFinite(fv.headPitch, bPitch) - bPitch;
  const dRoll = sanitizeFinite(fv.headRoll, bRoll) - bRoll;

  return [
    dAvgX,
    dAvgY,
    dLeftX,
    dLeftY,
    dRightX,
    dRightY,
    dYaw,
    dPitch,
    dRoll,
  ];
}

export function assertValidRegressionFeatures(values: readonly number[], expectedLength: number = GAZE_REGRESSION_FEATURE_COUNT): void {
  if (!Array.isArray(values) || values.length !== expectedLength) {
    throw new Error(
      `Feature length mismatch for ${GAZE_FEATURE_SCHEMA_ID}: expected ${expectedLength}, received ${Array.isArray(values) ? values.length : typeof values}`
    );
  }
  if (hasNonFiniteValue(values)) {
    throw new Error(`Non-finite feature value (NaN or Infinity) detected for ${GAZE_FEATURE_SCHEMA_ID}`);
  }
}
