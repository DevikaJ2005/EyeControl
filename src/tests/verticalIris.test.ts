import { describe, expect, it } from 'vitest';
import { EyeFeatureExtractor } from '../vision/EyeFeatureExtractor';
import { AdaptiveEyeRegionTracker } from '../vision/AdaptiveEyeRegionTracker';
import type { EyeRegionROI, NormalizedLandmark } from '../types/tracking';

function landmarks(irisY: number, upperY: number, lowerY: number): NormalizedLandmark[] {
  const points = Array.from({ length: 478 }, () => ({ x: .5, y: .5, z: 0 }));
  points[234] = { x: .2, y: .5, z: 0 }; points[454] = { x: .8, y: .5, z: 0 };
  const eye = (inner: number, outer: number, upper: number, lower: number, iris: number, midX: number) => {
    points[inner] = { x: midX + .05, y: .5, z: 0 };
    points[outer] = { x: midX - .05, y: .5, z: 0 };
    points[upper] = { x: midX, y: upperY, z: 0 };
    points[lower] = { x: midX, y: lowerY, z: 0 };
    points[iris] = { x: midX, y: irisY, z: 0 };
    for (let j = 1; j <= 4; j++) points[iris + j] = { x: midX + Math.cos(j * Math.PI / 2) * .008, y: irisY + Math.sin(j * Math.PI / 2) * .008, z: 0 };
  };
  eye(362, 263, 386, 374, 473, .65);
  eye(133, 33, 159, 145, 468, .35);
  return points;
}

describe('vertical iris diagnostics', () => {
  it('shows how a moving eyelid denominator and range guard can flatten a downward feature', () => {
    const center = EyeFeatureExtractor.extractEyeLandmarks(landmarks(.5, .45, .55))!;
    const down = EyeFeatureExtractor.extractEyeLandmarks(landmarks(.58, .48, .56))!;
    expect(down.leftIrisCenter.y).toBeGreaterThan(center.leftIrisCenter.y);
    // At the extreme, the live lid-normalized extractor rejects the value and fills 0.5.
    expect(down.leftNormalizedIris.y).toBe(.5);
    // The new diagnostic alternative uses stable eye corners, not moving eyelid height.
    expect(down.leftCornerRelativeVertical).toBeGreaterThan(center.leftCornerRelativeVertical!);
  });

  it('keeps the diagnostic eye-crop frame anchored to eye corners as eyelids move', () => {
    const base: EyeRegionROI = {
      box: { x: .4, y: .44, width: .2, height: .12 }, isDetected: true, isReliable: true, openness: .5,
      irisCenter: { x: .5, y: .5 }, innerCorner: { x: .56, y: .5 }, outerCorner: { x: .44, y: .5 },
      upperLid: { x: .5, y: .46 }, lowerLid: { x: .5, y: .54 },
    };
    const closing = { ...base, box: { x: .4, y: .47, width: .2, height: .07 }, upperLid: { x: .5, y: .49 }, lowerLid: { x: .5, y: .53 } };
    expect(AdaptiveEyeRegionTracker.getCornerAnchoredDiagnosticBox(base)).toEqual(
      AdaptiveEyeRegionTracker.getCornerAnchoredDiagnosticBox(closing));
  });
});
