/**
 * CameraDiagnostics
 * Analyzes video stream frames for lighting quality (low light vs harsh backlighting),
 * frame consistency, and camera stream diagnostics.
 */

export class CameraDiagnostics {
  private static canvas: HTMLCanvasElement | null = null;
  private static ctx: CanvasRenderingContext2D | null = null;
  private static lastCheckTime: number = 0;
  private static lastResult: 'good' | 'low' | 'harsh' = 'good';
  private static lastSharpness: 'good' | 'low' | 'unknown' = 'unknown';
  private static faceRegion: { x: number; y: number; width: number; height: number } | null = null;
  private static readonly THROTTLE_MS = 1500; // Only sample lighting every 1.5 seconds to avoid GPU-CPU readback stalls

  public static setFaceRegion(region: { x: number; y: number; width: number; height: number } | null): void {
    this.faceRegion = region;
  }

  /** Rough low-resolution face-detail indicator; not a calibrated sharpness measurement. */
  public static getSharpness(): 'good' | 'low' | 'unknown' { return this.lastSharpness; }

  public static analyzeLighting(video: HTMLVideoElement, force: boolean = false): 'good' | 'low' | 'harsh' {
    try {
      if (video.videoWidth === 0 || video.videoHeight === 0) return 'good';

      const now = performance.now();
      if (!force && now - this.lastCheckTime < this.THROTTLE_MS) {
        return this.lastResult;
      }
      this.lastCheckTime = now;

      if (!this.canvas) {
        this.canvas = document.createElement('canvas');
        this.canvas.width = 32; // Ultra-compact for instant check
        this.canvas.height = 24;
        this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
      }

      if (!this.ctx) return 'good';

      this.ctx.drawImage(video, 0, 0, 32, 24);
      const imgData = this.ctx.getImageData(0, 0, 32, 24).data;
      let totalLuminance = 0;
      const count = imgData.length / 4;

      for (let i = 0; i < imgData.length; i += 4) {
        const r = imgData[i];
        const g = imgData[i + 1];
        const b = imgData[i + 2];
        totalLuminance += 0.2126 * r + 0.7152 * g + 0.0722 * b;
      }

      const avgLuminance = totalLuminance / count;

      if (avgLuminance < 40) {
        this.lastResult = 'low';
      } else if (avgLuminance > 225) {
        this.lastResult = 'harsh';
      } else {
        this.lastResult = 'good';
      }

      const region = this.faceRegion;
      if (region && region.width > 0 && region.height > 0) {
        const sx = Math.max(0, Math.floor(region.x * video.videoWidth));
        const sy = Math.max(0, Math.floor(region.y * video.videoHeight));
        const sw = Math.min(video.videoWidth - sx, Math.max(1, Math.ceil(region.width * video.videoWidth)));
        const sh = Math.min(video.videoHeight - sy, Math.max(1, Math.ceil(region.height * video.videoHeight)));
        this.ctx.drawImage(video, sx, sy, sw, sh, 0, 0, 32, 24);
        const facePixels = this.ctx.getImageData(0, 0, 32, 24).data;
        const gray = new Float32Array(32 * 24);
        for (let i = 0, p = 0; i < facePixels.length; i += 4, p++) gray[p] = .2126 * facePixels[i] + .7152 * facePixels[i + 1] + .0722 * facePixels[i + 2];
        let sum = 0, sumSq = 0, n = 0;
        for (let y = 1; y < 23; y++) for (let x = 1; x < 31; x++) {
          const i = y * 32 + x;
          const lap = gray[i - 32] + gray[i + 32] + gray[i - 1] + gray[i + 1] - 4 * gray[i];
          sum += lap; sumSq += lap * lap; n++;
        }
        const variance = n ? sumSq / n - (sum / n) ** 2 : 0;
        this.lastSharpness = variance < 45 ? 'low' : 'good';
      } else {
        this.lastSharpness = 'unknown';
      }
      return this.lastResult;
    } catch {
      return 'good';
    }
  }
}
