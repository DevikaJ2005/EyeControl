import type { EyeFeatureVector, NormalizedLandmark } from '../types/tracking';
import { HeadPoseEstimator } from './HeadPoseEstimator';

const mean = [.485, .456, .406];
const std = [.229, .224, .225];
const left = [362, 263, 386, 374];
const right = [133, 33, 159, 145];

function roundToEven(value: number) {
  const lower = Math.floor(value), fraction = value - lower;
  if (fraction < 0.5) return lower;
  if (fraction > 0.5) return lower + 1;
  return lower % 2 === 0 ? lower : lower + 1;
}

export function resizeResearchRgb(source: Uint8Array, width: number, height: number, outWidth: number, outHeight: number) {
  const output = new Uint8Array(outWidth * outHeight * 3);
  for (let y = 0; y < outHeight; y++) {
    const sy = Math.min(height - 1, Math.max(0, (y + .5) * height / outHeight - .5));
    const lowY = Math.floor(sy), highY = Math.min(lowY + 1, height - 1), dy = sy - lowY;
    for (let x = 0; x < outWidth; x++) {
      const sx = Math.min(width - 1, Math.max(0, (x + .5) * width / outWidth - .5));
      const lowX = Math.floor(sx), highX = Math.min(lowX + 1, width - 1), dx = sx - lowX;
      for (let c = 0; c < 3; c++) {
        const top = source[(lowY * width + lowX) * 3 + c] * (1 - dx) + source[(lowY * width + highX) * 3 + c] * dx;
        const bottom = source[(highY * width + lowX) * 3 + c] * (1 - dx) + source[(highY * width + highX) * 3 + c] * dx;
      // Match OpenCV's 8-bit round-to-nearest behavior used by the research exporter.
      output[(y * outWidth + x) * 3 + c] = roundToEven(top * (1 - dy) + bottom * dy);
      }
    }
  }
  return output;
}

export function researchEyeTensor(leftRgb: Uint8Array, rightRgb: Uint8Array) {
  if (leftRgb.length !== 64 * 40 * 3 || rightRgb.length !== leftRgb.length) {
    throw new Error('Expected two 64 × 40 RGB eye crops.');
  }
  const row = 64 * 3;
  const merged = new Uint8Array(leftRgb.length + rightRgb.length);
  for (let y = 0; y < 40; y++) {
    merged.set(leftRgb.subarray(y * row, (y + 1) * row), y * row * 2);
    merged.set(rightRgb.subarray(y * row, (y + 1) * row), y * row * 2 + row);
  }
  const rgb = resizeResearchRgb(merged, 128, 40, 64, 64);
  const result = new Float32Array(3 * 64 * 64);
  for (let i = 0; i < 64 * 64; i++) {
    for (let c = 0; c < 3; c++) result[c * 64 * 64 + i] = (rgb[i * 3 + c] / 255 - mean[c]) / std[c];
  }
  return result;
}

const distance = (a: {x: number; y: number}, b: {x: number; y: number}) => Math.hypot(a.x - b.x, a.y - b.y);

export class ResearchBlink extends Error {}

export function readResearchFrame(video: HTMLVideoElement, canvas: HTMLCanvasElement, landmarks: NormalizedLandmark[],
  matrix: number[] | Float32Array | undefined, now: number) {
  if (landmarks.length < 478 || !matrix || matrix.length !== 16 ||
      !Array.from(matrix).every(Number.isFinite) ||
      !landmarks.every(p => Number.isFinite(p.x) && Number.isFinite(p.y))) throw new Error('Missing or invalid landmarks');
  const faceScale = distance(landmarks[454], landmarks[234]);
  if (faceScale < .10 || faceScale > .85) throw new Error('Face scale outside research range');
  const pose = HeadPoseEstimator.estimate(landmarks, matrix);
  const eye = (indices: number[], iris: number) => {
    const [inner, outer, upper, lower] = indices.map(i => landmarks[i]);
    const width = Math.abs(inner.x - outer.x), height = Math.abs(upper.y - lower.y);
    const openness = distance(upper, lower) / Math.max(1e-5, distance(inner, outer));
    if (openness < .085) throw new ResearchBlink('Eye opening below research cutoff (possible blink or eyelid occlusion)');
    if (Math.min(width, height) <= Math.max(1e-5, .003 * faceScale)) throw new Error('Small eye span');
    const ring = landmarks.slice(iris + 1, iris + 5);
    const center = {
      x: ring.reduce((n, p) => n + p.x, 0) / 4,
      y: ring.reduce((n, p) => n + p.y, 0) / 4,
    };
    const radius = Math.max(...ring.map(p => distance(p, center)));
    if (radius <= 1e-5 || radius > .65 * width || distance(landmarks[iris], center) > radius)
      throw new Error('Unreliable iris geometry');
    const x = (center.x - (inner.x + outer.x) / 2) / width;
    const y = (center.y - (.58 * upper.y + .42 * lower.y)) / height;
    if (Math.max(Math.abs(x), Math.abs(y)) > .8) throw new Error('Iris outside research range');
    return { x: x + .5, y: y + .5, openness, center, rawCenter: landmarks[iris],
      cornerRelativeY: (center.y - (inner.y + outer.y) / 2) / width };
  };
  const l = eye(left, 473), r = eye(right, 468);
  const features: EyeFeatureVector = {
    leftIrisX:l.x, leftIrisY:l.y, rightIrisX:r.x, rightIrisY:r.y,
    leftOpenness:l.openness, rightOpenness:r.openness,
    headYaw:pose.yaw, headPitch:pose.pitch, headRoll:pose.roll, faceScale,
    faceCenterX: (landmarks[234].x + landmarks[454].x) / 2,
    faceCenterY: (landmarks[234].y + landmarks[454].y) / 2, timestamp:now,
  };
  const w = video.videoWidth, h = video.videoHeight;
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas unavailable');
  ctx.drawImage(video, 0, 0);
  const crop = (indices: number[], estimate: typeof l) => {
    const xs = indices.map(i => landmarks[i].x * w), ys = indices.map(i => landmarks[i].y * h);
    const dx = .30 * (Math.max(...xs) - Math.min(...xs)), dy = .30 * (Math.max(...ys) - Math.min(...ys));
    const x = Math.max(0, Math.floor(Math.min(...xs) - dx)), y = Math.max(0, Math.floor(Math.min(...ys) - dy));
    const width = Math.min(w, Math.ceil(Math.max(...xs) + dx)) - x;
    const height = Math.min(h, Math.ceil(Math.max(...ys) + dy)) - y;
    if (width <= 0 || height <= 0) throw new Error('Empty eye crop');
    const rgba = ctx.getImageData(x, y, width, height).data;
    const rgb = new Uint8Array(width * height * 3);
    for (let i = 0; i < width * height; i++) {
      rgb[i * 3] = rgba[i * 4];
      rgb[i * 3 + 1] = rgba[i * 4 + 1];
      rgb[i * 3 + 2] = rgba[i * 4 + 2];
    }
    const cropPoint = (point: { x: number; y: number }) => ({
      x: (point.x * w - x) * 64 / width,
      y: (point.y * h - y) * 40 / height,
    });
    return { pixels: resizeResearchRgb(rgb, width, height, 64, 40),
      raw: cropPoint(estimate.rawCenter), used: cropPoint(estimate.center) };
  };
  const a = crop(left, l), b = crop(right, r);
  return { features, eyes: [a.pixels, b.pixels] as const, iris: [a, b] as const,
    vertical: {
      cameraY: (l.rawCenter.y + r.rawCenter.y) / 2,
      ringY: (l.center.y + r.center.y) / 2,
      lidY: (l.y + r.y) / 2,
      cornerY: .5 + (l.cornerRelativeY + r.cornerRelativeY) / 2,
      openness: (l.openness + r.openness) / 2,
      pitchDeg: pose.pitch * 180 / Math.PI,
    } };
}
