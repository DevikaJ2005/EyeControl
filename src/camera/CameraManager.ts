/**
 * CameraManager
 * Handles camera permissions, device enumeration, 640x480 native stream initialization,
 * FPS tracking, and safe start/stop lifecycles.
 */

import { CameraDiagnosticInfo } from '../types/tracking';

export interface CameraManagerCallbacks {
  onFrame?: (video: HTMLVideoElement, timestamp: number) => void;
  onError?: (error: Error) => void;
  onStatusChange?: (info: CameraDiagnosticInfo) => void;
}

export class CameraManager {
  private videoElement: HTMLVideoElement | null = null;
  private stream: MediaStream | null = null;
  private isRunning: boolean = false;
  private animationFrameId: number | null = null;
  private videoCallbackId: number | null = null;
  private lastMediaTime = -1;
  private startPending = false;
  private generation = 0;
  private fpsTimer: number | null = null;
  private frameCount: number = 0;
  private lastFpsUpdateTime: number = 0;
  private currentFps: number = 0;
  private isProcessingFrame: boolean = false;
  private backgroundIntervalId: any = null;
  private visibilityHandler: (() => void) | null = null;

  private diagnosticInfo: CameraDiagnosticInfo = {
    deviceId: '',
    label: '',
    width: 640,
    height: 480,
    actualFps: 0,
    faceDetected: false,
    eyeRegionsClear: false,
    trackingLost: false,
    lightingQuality: 'unknown',
    systemStatus: 'camera_unavailable',
  };

  private callbacks: CameraManagerCallbacks = {};

  constructor(callbacks?: CameraManagerCallbacks) {
    if (callbacks) this.callbacks = callbacks;
  }

  public setCallbacks(callbacks: CameraManagerCallbacks): void {
    this.callbacks = { ...this.callbacks, ...callbacks };
  }

  /**
   * Get available video input devices
   */
  public async getAvailableCameras(): Promise<MediaDeviceInfo[]> {
    if (!navigator.mediaDevices?.enumerateDevices) {
      return [];
    }
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter(d => d.kind === 'videoinput');
  }

  /**
   * Start camera stream with 640x480 native 480p constraint
   */
  public async startCamera(videoElement: HTMLVideoElement, preferredDeviceId?: string): Promise<boolean> {
    if (this.startPending) return false;
    this.stopCamera();
    const generation = this.generation;
    this.startPending = true;
    try {
      this.videoElement = videoElement;

      const constraints: MediaStreamConstraints = {
        video: {
          width: { ideal: 640, min: 320 },
          height: { ideal: 480, min: 240 },
          frameRate: { ideal: 30, min: 15 },
          facingMode: 'user',
          deviceId: preferredDeviceId ? { exact: preferredDeviceId } : undefined,
        },
        audio: false,
      };

      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      if (generation !== this.generation) {
        stream.getTracks().forEach(track=>track.stop());
        return false;
      }
      this.stream = stream;
      this.videoElement.srcObject = this.stream;
      this.videoElement.playsInline = true;
      this.videoElement.muted = true;

      await videoElement.play();
      if (generation !== this.generation) return false;

      const videoTrack = this.stream.getVideoTracks()[0];
      const settings = videoTrack.getSettings();

      this.diagnosticInfo = {
        ...this.diagnosticInfo,
        deviceId: settings.deviceId || preferredDeviceId || 'default',
        label: videoTrack.label || 'Webcam',
        width: settings.width || this.videoElement.videoWidth || 640,
        height: settings.height || this.videoElement.videoHeight || 480,
        actualFps: 0,
        configuredFrameRate: settings.frameRate,
        trackingLost: false,
      };

      this.isRunning = true;
      this.lastFpsUpdateTime = performance.now();
      this.startFrameLoop();
      this.notifyStatus();

      return true;
    } catch (err) {
      if (generation !== this.generation) return false;
      this.stopCamera();
      const error = err instanceof Error ? err : new Error(String(err));
      this.callbacks.onError?.(error);
      return false;
    } finally {
      if (generation === this.generation) this.startPending = false;
    }
  }

  /**
   * Stop camera stream and release hardware
   */
  public stopCamera(): void {
    this.generation++;
    this.startPending = false;
    this.lastMediaTime = -1;
    this.frameCount = 0;
    if (this.fpsTimer !== null) window.clearInterval(this.fpsTimer);
    this.fpsTimer = null;
    this.isRunning = false;
    this.isProcessingFrame = false;
    if (this.backgroundIntervalId) {
      clearInterval(this.backgroundIntervalId);
      this.backgroundIntervalId = null;
    }
    if (this.visibilityHandler) {
      document.removeEventListener('visibilitychange', this.visibilityHandler);
      this.visibilityHandler = null;
    }
    if (this.animationFrameId !== null) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = null;
    }
    if (this.videoCallbackId !== null && this.videoElement && 'cancelVideoFrameCallback' in this.videoElement) {
      (this.videoElement as any).cancelVideoFrameCallback(this.videoCallbackId);
      this.videoCallbackId = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach(track => track.stop());
      this.stream = null;
    }
    if (this.videoElement) {
      this.videoElement.srcObject = null;
      this.videoElement = null;
    }
    this.diagnosticInfo.actualFps = 0;
    this.diagnosticInfo.systemStatus = 'camera_unavailable';
    this.notifyStatus();
  }

  private startFrameLoop(): void {
    const processFrame = (now: number, mediaTime: number) => {
      const video = this.videoElement;
      if (!this.isRunning || !video || this.isProcessingFrame || !this.callbacks.onFrame ||
          video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || mediaTime === this.lastMediaTime) return;
      this.lastMediaTime = mediaTime;
      this.isProcessingFrame = true;
      try {
        this.callbacks.onFrame(video, now);
        this.frameCount++;
      } finally {
        this.isProcessingFrame = false;
      }
    };

    const scheduleForeground = () => {
      const video = this.videoElement;
      if (!this.isRunning || !video || document.hidden) return;
      if (typeof video.requestVideoFrameCallback === 'function') {
        this.videoCallbackId = video.requestVideoFrameCallback((now, metadata) => {
          this.videoCallbackId = null;
          if (document.hidden) return;
          processFrame(now, metadata.mediaTime);
          scheduleForeground();
        });
      } else {
        this.animationFrameId = requestAnimationFrame(now => {
          this.animationFrameId = null;
          if (document.hidden) return;
          processFrame(now, video.currentTime);
          scheduleForeground();
        });
      }
    };

    this.visibilityHandler = () => {
      if (this.videoCallbackId !== null) this.videoElement?.cancelVideoFrameCallback(this.videoCallbackId);
      if (this.animationFrameId !== null) cancelAnimationFrame(this.animationFrameId);
      if (this.backgroundIntervalId !== null) clearInterval(this.backgroundIntervalId);
      this.videoCallbackId = this.animationFrameId = this.backgroundIntervalId = null;
      if (document.hidden) {
        this.backgroundIntervalId = window.setInterval(() => {
          const video = this.videoElement;
          if (video) processFrame(performance.now(), video.currentTime);
        }, 33);
      } else scheduleForeground();
    };

    this.fpsTimer = window.setInterval(() => {
      const now = performance.now();
      this.currentFps = Math.round(this.frameCount * 1000 / (now - this.lastFpsUpdateTime));
      this.frameCount = 0;
      this.lastFpsUpdateTime = now;
      this.diagnosticInfo.actualFps = this.currentFps;
      this.notifyStatus();
    }, 1000);
    document.addEventListener('visibilitychange', this.visibilityHandler);
    this.visibilityHandler();
  }

  public updateVisionDiagnostics(
    faceDetected: boolean,
    eyeRegionsClear: boolean,
    lighting: 'good' | 'low' | 'harsh',
    faceBox?: { x: number; y: number; width: number; height: number },
    status?: any,
    reason?: string
  ): void {
    const trackingLost = !faceDetected || !eyeRegionsClear;
    let changed = false;

    if (
      this.diagnosticInfo.faceDetected !== faceDetected ||
      this.diagnosticInfo.eyeRegionsClear !== eyeRegionsClear ||
      this.diagnosticInfo.trackingLost !== trackingLost ||
      this.diagnosticInfo.lightingQuality !== lighting ||
      this.diagnosticInfo.systemStatus !== status ||
      this.diagnosticInfo.diagnosticReason !== reason
    ) {
      changed = true;
    }

    this.diagnosticInfo.faceDetected = faceDetected;
    this.diagnosticInfo.eyeRegionsClear = eyeRegionsClear;
    this.diagnosticInfo.trackingLost = trackingLost;
    this.diagnosticInfo.lightingQuality = lighting;
    if (faceBox) this.diagnosticInfo.faceBox = faceBox;
    if (status) this.diagnosticInfo.systemStatus = status;
    if (reason !== undefined) this.diagnosticInfo.diagnosticReason = reason;

    if (changed) {
      this.notifyStatus();
    }
  }

  public getDiagnosticInfo(): CameraDiagnosticInfo {
    return { ...this.diagnosticInfo };
  }

  public getIsRunning(): boolean {
    return this.isRunning;
  }

  public getVideoElement(): HTMLVideoElement | null {
    return this.videoElement;
  }

  private notifyStatus(): void {
    this.callbacks.onStatusChange?.(this.getDiagnosticInfo());
  }
}
