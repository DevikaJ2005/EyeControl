import { EyeLandmarks, HeadPose } from '../types/tracking';

export type AlignmentTone = 'good' | 'adjust' | 'poor';
export interface CameraAlignmentState {
  instruction: string;
  tone: AlignmentTone;
  ready: boolean;
  stableForMs: number;
  faceCenter: { x: number; y: number } | null;
  faceWidth: number;
  eyeLevelDelta: number | null;
  eyeMidpoint: { x: number; y: number } | null;
  pitchDeg: number | null;
  yawDeg: number | null;
  rollDeg: number | null;
  leftEye: AlignmentTone;
  rightEye: AlignmentTone;
  relativeDistance: 'too_far' | 'comfortable' | 'too_close' | 'unknown';
  lighting: 'good' | 'adjust' | 'unknown';
  sharpness: 'good' | 'low' | 'unknown';
  reasons: string[];
}

export interface AlignmentFrame {
  eyes: EyeLandmarks | null;
  pose: HeadPose | null;
  faceBox: { x: number; y: number; width: number; height: number } | null;
  width: number;
  height: number;
  lighting: 'good' | 'low' | 'harsh' | 'unknown';
  sharpness?: 'good' | 'low' | 'unknown';
  timestamp: number;
}

/** Conservative, relative setup guidance. It deliberately does not infer physical camera height. */
export class CameraAlignmentAnalyzer {
  private samples: Array<{ t: number; x: number; y: number; scale: number; pitch: number; yaw: number; roll: number }> = [];
  private acceptableSince: number | null = null;

  reset(): void { this.samples = []; this.acceptableSince = null; }

  evaluate(frame: AlignmentFrame): CameraAlignmentState {
    const box = frame.faceBox;
    const eyes = frame.eyes;
    const faceCenter = box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null;
    const faceWidth = box?.width ?? 0;
    const pitchDeg = frame.pose ? frame.pose.pitch * 180 / Math.PI : null;
    const yawDeg = frame.pose ? frame.pose.yaw * 180 / Math.PI : null;
    const rollDeg = frame.pose ? frame.pose.roll * 180 / Math.PI : null;
    const eyeLevelDelta = eyes ? (eyes.leftIrisCenter.y - eyes.rightIrisCenter.y) : null;
    const eyeMidpoint = eyes ? { x: (eyes.leftIrisCenter.x + eyes.rightIrisCenter.x) / 2, y: (eyes.leftIrisCenter.y + eyes.rightIrisCenter.y) / 2 } : null;
    const eyeTone = (width: number, openness: number, valid: boolean): AlignmentTone => {
      const px = width * frame.width;
      if (!valid || px < 12 || openness < 0.045) return 'poor';
      return px < 20 || openness < 0.075 ? 'adjust' : 'good';
    };
    const leftEye = eyes ? eyeTone(eyes.leftEyeWidth, eyes.leftOpenness, eyes.leftIrisReliable ?? !!eyes.hasReliableIrisGeometry) : 'poor';
    const rightEye = eyes ? eyeTone(eyes.rightEyeWidth, eyes.rightOpenness, eyes.rightIrisReliable ?? !!eyes.hasReliableIrisGeometry) : 'poor';
    const relativeDistance = !box ? 'unknown' : faceWidth < 0.20 ? 'too_far' : faceWidth > 0.58 ? 'too_close' : 'comfortable';
    const lighting = frame.lighting === 'good' ? 'good' : frame.lighting === 'unknown' ? 'unknown' : 'adjust';
    const sharpness = frame.sharpness ?? 'unknown';
    const reasons: string[] = [];
    if (!box || !eyes || !frame.pose) reasons.push('Keep your face and both eyes in view.');
    if (relativeDistance === 'too_far') reasons.push('Move a little closer so the eye regions have more pixels.');
    if (relativeDistance === 'too_close') reasons.push('Move slightly farther away.');
    if (faceCenter && Math.abs(faceCenter.x - 0.5) > 0.13) reasons.push('Move your face towards the centre of the camera view.');
    if (faceCenter && (faceCenter.y < 0.23 || faceCenter.y > 0.78)) reasons.push('Adjust the screen or your comfortable resting position so your face is more central.');
    if (leftEye !== 'good' || rightEye !== 'good') reasons.push('Improve the view of both eyes; a caregiver can gently adjust the screen or lighting.');
    if (lighting === 'adjust') reasons.push(frame.lighting === 'low' ? 'Add light from in front of you.' : 'Reduce strong glare or backlighting.');
    if (sharpness === 'low') reasons.push('The face image looks soft at this resolution; improve light or camera focus if possible.');
    if (pitchDeg !== null && Math.abs(pitchDeg) > 22) reasons.push('The face angle is tilted. Adjust the screen or head support to your comfortable resting position.');
    if (yawDeg !== null && Math.abs(yawDeg) > 28) reasons.push('The face is turned away; adjust the screen or seating to your comfortable position.');
    if (rollDeg !== null && Math.abs(rollDeg) > 25) reasons.push('The face appears tilted; a caregiver may adjust the screen to match your natural posture.');

    const geometryOk = !!box && !!eyes && !!frame.pose && eyes.hasReliableIrisGeometry === true && leftEye !== 'poor' && rightEye !== 'poor';
    const positionOk = !!faceCenter && Math.abs(faceCenter.x - 0.5) <= 0.20 && faceCenter.y >= 0.15 && faceCenter.y <= 0.85 && relativeDistance === 'comfortable';
    const poseOk = pitchDeg !== null && yawDeg !== null && rollDeg !== null && Math.abs(pitchDeg) <= 30 && Math.abs(yawDeg) <= 35 && Math.abs(rollDeg) <= 30;
    const acceptable = geometryOk && positionOk && poseOk && lighting === 'good' && sharpness !== 'low';
    if (acceptable && faceCenter && frame.pose) {
      this.samples.push({ t: frame.timestamp, x: faceCenter.x, y: faceCenter.y, scale: faceWidth, pitch: pitchDeg!, yaw: yawDeg!, roll: rollDeg! });
      this.samples = this.samples.filter(sample => frame.timestamp - sample.t <= 2200);
      if (this.acceptableSince === null) this.acceptableSince = frame.timestamp;
    } else {
      this.samples = [];
      this.acceptableSince = null;
    }
    const stableForMs = acceptable && this.acceptableSince !== null ? Math.max(0, frame.timestamp - this.acceptableSince) : 0;
    const spread = (key: 'x' | 'y' | 'scale' | 'pitch' | 'yaw' | 'roll') => {
      if (this.samples.length < 2) return Infinity;
      const values = this.samples.map(sample => sample[key]);
      return Math.max(...values) - Math.min(...values);
    };
    const stable = stableForMs >= 2000 && this.samples.length >= 8 && spread('x') <= 0.06 && spread('y') <= 0.07 && spread('scale') <= 0.08 && spread('pitch') <= 10 && spread('yaw') <= 10 && spread('roll') <= 10;
    if (acceptable && !stable) reasons.push('Hold a comfortable position briefly while tracking settles.');
    if (acceptable && stable) reasons.push('Ready for calibration.');
    const instruction = reasons[0] ?? 'Positioning guidance is unavailable.';
    return {
      instruction, tone: !geometryOk ? 'poor' : stable ? 'good' : 'adjust', ready: stable,
      stableForMs, faceCenter, faceWidth, eyeLevelDelta, eyeMidpoint, pitchDeg, yawDeg, rollDeg,
      leftEye, rightEye, relativeDistance, lighting, reasons,
      sharpness,
    };
  }
}
