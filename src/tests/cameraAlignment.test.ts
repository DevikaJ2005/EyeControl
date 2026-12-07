import { describe, expect, it } from 'vitest';
import { CameraAlignmentAnalyzer, AlignmentFrame } from '../camera/CameraAlignmentAnalyzer';
import { EyeLandmarks, HeadPose } from '../types/tracking';

const eyes: EyeLandmarks = {
  hasReliableIrisGeometry: true,
  leftIrisCenter: { x: .58, y: .49 }, leftInnerCorner: { x: .55, y: .49 }, leftOuterCorner: { x: .63, y: .49 },
  leftUpperLid: { x: .58, y: .47 }, leftLowerLid: { x: .58, y: .51 }, leftEyeWidth: .08, leftEyeHeight: .04,
  leftOpenness: .5, leftNormalizedIris: { x: .5, y: .5 },
  rightIrisCenter: { x: .42, y: .49 }, rightInnerCorner: { x: .45, y: .49 }, rightOuterCorner: { x: .37, y: .49 },
  rightUpperLid: { x: .42, y: .47 }, rightLowerLid: { x: .42, y: .51 }, rightEyeWidth: .08, rightEyeHeight: .04,
  rightOpenness: .5, rightNormalizedIris: { x: .5, y: .5 }, normalizedIpd: .4,
};
const pose: HeadPose = { yaw: 0, pitch: 0, roll: 0, translation: { x: 0, y: 0, z: 0 } };
const frame = (timestamp: number, changes: Partial<AlignmentFrame> = {}): AlignmentFrame => ({
  eyes, pose, faceBox: { x: .3, y: .25, width: .4, height: .5 }, width: 640, height: 480, lighting: 'good', timestamp, ...changes,
});

describe('CameraAlignmentAnalyzer', () => {
  it('requires a stable two-second window before readiness', () => {
    const analyzer = new CameraAlignmentAnalyzer();
    let state = analyzer.evaluate(frame(0));
    for (let t = 150; t <= 1800; t += 150) state = analyzer.evaluate(frame(t));
    expect(state.ready).toBe(false);
    state = analyzer.evaluate(frame(2100));
    expect(state.ready).toBe(true);
  });

  it('provides relative distance guidance and handles face placement without claiming camera height', () => {
    const analyzer = new CameraAlignmentAnalyzer();
    const tooFar = analyzer.evaluate(frame(0, { faceBox: { x: .44, y: .25, width: .12, height: .25 } }));
    expect(tooFar.relativeDistance).toBe('too_far');
    expect(tooFar.instruction).toMatch(/closer/i);
    const offCenter = analyzer.evaluate(frame(100, { faceBox: { x: .72, y: .25, width: .25, height: .5 } }));
    expect(offCenter.instruction).toMatch(/centre/i);
  });

  it('blocks readiness for poor light, eye visibility or gross head angle', () => {
    const analyzer = new CameraAlignmentAnalyzer();
    expect(analyzer.evaluate(frame(0, { lighting: 'low' })).ready).toBe(false);
    expect(analyzer.evaluate(frame(100, { eyes: null })).rightEye).toBe('poor');
    expect(analyzer.evaluate(frame(200, { pose: { ...pose, pitch: .7 } })).ready).toBe(false);
  });
});
