/**
 * QUARANTINED SYNTHETIC DEVELOPMENT-ONLY ARTIFACT
 *
 * WARNING:
 * - These weights were generated from synthetic linear CSV data in EyeControl_ML_Lab
 *   (scripts/download_dataset.py) under a legacy 12-feature schema (v1).
 * - They DO NOT represent real human gaze estimation performance and MUST NOT be used
 *   in production inference or compared against v2 9-feature calibration models.
 * - Retained solely in quarantine for historical auditability.
 */

export interface NormalizerParams {
  mean: number[];
  std: number[];
}

export interface QuarantinedSyntheticPriorConfig {
  readonly isSyntheticDevOnly: true;
  readonly quarantineReason: string;
  readonly schemaVersion: 1;
  weightsX: number[];
  interceptX: number;
  weightsY: number[];
  interceptY: number;
  featureNames: string[];
  normalizer: NormalizerParams;
}

export const SYNTHETIC_DEV_ONLY_PRIOR: QuarantinedSyntheticPriorConfig = {
  isSyntheticDevOnly: true,
  quarantineReason: 'Trained on synthetic linear CSV fixture (v1 12-feature schema); incompatible with v2 9-feature runtime and not valid for real gaze inference.',
  schemaVersion: 1,
  featureNames: [
    'dAvgX', 'dAvgY', 'dLeftX', 'dLeftY', 'dRightX', 'dRightY',
    'dYaw', 'dPitch', 'dRoll', 'leftOpenness', 'rightOpenness', 'faceScale',
  ],
  weightsX: [
    2.531721698412964,
    0.0775947986432769,
    2.4696963114758437,
    0.0564256287417284,
    2.4959377121096513,
    0.03374141108059008,
    0.8554260218085747,
    -0.05056349382862869,
    -0.013515585168216989,
    -0.05136602403659003,
    -0.048028629391557616,
    0.044489257710292406,
  ],
  interceptX: 0.5117590609859265,
  weightsY: [
    0.04047808538118518,
    2.90274449088721,
    0.03133612245823567,
    2.786707218880097,
    0.05669589201792991,
    2.828658907844013,
    -0.020610962545983623,
    1.0337344662687915,
    0.0563893513418314,
    -0.021578219325562743,
    -0.023786985934467448,
    0.16588289120735616,
  ],
  interceptY: 0.46448394790130687,
  normalizer: {
    mean: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    std: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
  },
};

/** @deprecated Quarantined synthetic dev-only prior. Do not use in production. */
export const PRETRAINED_GAZE_PRIOR = SYNTHETIC_DEV_ONLY_PRIOR;
