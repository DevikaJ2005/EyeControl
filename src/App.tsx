/**
 * EyeControl Main Application
 * Coordinates Camera, MediaPipe Vision, Eye/Head Tracking, Selection Engine,
 * and the 6 Main Screens.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CameraManager } from './camera/CameraManager';
import { CameraDiagnostics } from './camera/CameraDiagnostics';
import { CameraAlignmentAnalyzer, CameraAlignmentState } from './camera/CameraAlignmentAnalyzer';
import { FaceLandmarkerService } from './vision/FaceLandmarker';
import { GazeModel } from './eyeTracking/GazeModel';
import { EyeTracker } from './eyeTracking/EyeTracker';
import { HeadTracker } from './headTracking/HeadTracker';
import { CalibrationManager } from './calibration/CalibrationManager';
import { SelectionManager } from './interaction/SelectionManager';
import { HybridInputController, HybridInputSnapshot } from './interaction/HybridInputController';
import { TrackingStateManager } from './interaction/TrackingStateManager';
import { AccessibilityManager, DEFAULT_SETTINGS } from './accessibility/AccessibilitySettings';
import { CalibrationStorage, eyeCalibrationContext, eyeCalibrationKey } from './storage/CalibrationStorage';
import { HeadPoseEstimator } from './vision/HeadPoseEstimator';
import { EyeFeatureExtractor, EyeDiagnosticData } from './vision/EyeFeatureExtractor';
import {
  CameraDiagnosticInfo,
  GazePrediction,
  InputMode,
  UserAccessibilitySettings,
  CalibrationResult,
  AdaptiveEyeTrackingState,
  TrackingConfigMode,
  EyeLandmarks,
  HeadPose,
} from './types/tracking';

// UI Components & Pages
import { CameraStatus } from './components/CameraStatus';
import { EyeCursor } from './components/EyeCursor';
import { SettingsDrawer } from './components/SettingsDrawer';
import { DiagnosticPanel } from './components/DiagnosticPanel';
import { RestModeOverlay } from './components/RestModeOverlay';
import { TrackingRecoveryBanner } from './components/TrackingRecoveryBanner';
import { TrackingAcousticFeedback } from './services/TrackingAcousticFeedback';
import { ExtensionBridge } from './services/ExtensionBridge';
import { SosModal } from './components/SosModal';
import { CameraAlignmentAssistant } from './components/CameraAlignmentAssistant';

import { SetupPage } from './pages/SetupPage';
import { CalibrationPage } from './pages/CalibrationPage';
import { HomePage } from './pages/HomePage';
import { SpeakPage } from './pages/SpeakPage';
import { NewsPage } from './pages/NewsPage';
import { YouTubePage } from './pages/YouTubePage';
import { ExplorePage } from './pages/ExplorePage';
import { HelpPage } from './pages/HelpPage';

export type ActivePage = 'setup' | 'calibration' | 'home' | 'speak' | 'youtube' | 'news' | 'explore' | 'help';

export const App: React.FC = () => {
  // Navigation & Settings State
  const [currentPage, setCurrentPage] = useState<ActivePage>('home');
  const [isSosOpen, setIsSosOpen] = useState(false);
  const [settings, setSettings] = useState<UserAccessibilitySettings>(DEFAULT_SETTINGS);
  const settingsRef = useRef<UserAccessibilitySettings>(DEFAULT_SETTINGS);
  settingsRef.current = settings;

  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isAlignmentOpen, setIsAlignmentOpen] = useState(false);
  const [cameraAlignment, setCameraAlignment] = useState<CameraAlignmentState | null>(null);
  const [alignmentDriftWarning, setAlignmentDriftWarning] = useState(false);
  const alignmentDriftSinceRef = useRef<number | null>(null);
  const alignmentAnalyzerRef = useRef(new CameraAlignmentAnalyzer());
  const [isResting, setIsResting] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const hybridInputRef = useRef(new HybridInputController());
  const lastPhysicalPointerRef = useRef<{x:number;y:number} | null>(null);
  const lastPhysicalPointerAtRef = useRef(-Infinity);
  const currentPredictionRef = useRef<GazePrediction | null>(null);
  const mouseDwellPausedRef = useRef(true);
  const [hybridInput, setHybridInput] = useState<HybridInputSnapshot>(() => hybridInputRef.current.snapshot());

  // Vision & Tracking Diagnostics State
  const [diagnosticInfo, setDiagnosticInfo] = useState<CameraDiagnosticInfo>({
    deviceId: '',
    label: '',
    width: 640,
    height: 480,
    actualFps: 0,
    faceDetected: false,
    eyeRegionsClear: false,
    trackingLost: false,
    lightingQuality: 'unknown',
  });

  const [currentPrediction, setCurrentPrediction] = useState<GazePrediction | null>(null);
  currentPredictionRef.current = currentPrediction;
  const [eyeCalibrationActive, setEyeCalibrationActive] = useState(false);
  const [calibrationResult, setCalibrationResult] = useState<CalibrationResult | null>(null);
  const [overlayData, setOverlayData] = useState<EyeDiagnosticData | null>(null);

  const [adaptiveState, setAdaptiveState] = useState<AdaptiveEyeTrackingState>({
    configMode: 'adaptive_dual_view',
    leftEyeROI: null,
    rightEyeROI: null,
    isDualEyeReliable: false,
    isStabilized: false,
    faceScale: 0.35,
    adaptiveZoomFactor: 1.0,
    repositionInstruction: null,
    telemetry: {
      actualFps: 0,
      faceDetectionMs: 0,
      roiExtractionMs: 0,
      featureExtractionMs: 0,
      totalInferenceMs: 0,
      trackingLossCount: 0,
      trackingAvailability: 0,
    },
  });

  // Engine Singletons & Managers
  const cameraManagerRef = useRef<CameraManager | null>(null);
  const gazeModelRef = useRef<GazeModel | null>(null);
  const eyeTrackerRef = useRef<EyeTracker | null>(null);
  const headTrackerRef = useRef<HeadTracker | null>(null);
  const calibrationManagerRef = useRef<CalibrationManager | null>(null);
  const hiddenVideoRef = useRef<HTMLVideoElement>(null);

  const updateCameraAlignment = (video: HTMLVideoElement, eyes: EyeLandmarks | null, pose: HeadPose | null, overlay: EyeDiagnosticData | null, lighting: 'good' | 'low' | 'harsh' | 'unknown', timestamp: number) => {
    const state = alignmentAnalyzerRef.current.evaluate({
      eyes, pose, faceBox: overlay?.faceBox ?? null,
      width: video.videoWidth || 640, height: video.videoHeight || 480,
      lighting, sharpness: CameraDiagnostics.getSharpness(), timestamp,
    });
    setCameraAlignment(state);
    try {
      const activeCamera = cameraManagerRef.current?.getDiagnosticInfo() ?? diagnosticInfo;
      const saved = localStorage.getItem(`eyecontrol-alignment:${activeCamera.deviceId || 'default'}`) ?? localStorage.getItem('eyecontrol-alignment:last');
      const reference = saved ? JSON.parse(saved) as { cameraId?: string; x: number; y: number; scale: number; pitch: number; yaw: number; roll: number; width: number; height: number } : null;
      const poorTracking = state.leftEye === 'poor' || state.rightEye === 'poor';
      const changed = !!reference && (reference.cameraId !== undefined && reference.cameraId !== activeCamera.deviceId || poorTracking || (!!state.faceCenter && state.pitchDeg !== null && state.yawDeg !== null && state.rollDeg !== null && (
        Math.abs(state.faceCenter.x - reference.x) > .16 || Math.abs(state.faceCenter.y - reference.y) > .16 ||
        Math.abs(state.faceWidth - reference.scale) / Math.max(reference.scale, .01) > .30 ||
        Math.abs(state.pitchDeg - reference.pitch) > 20 || Math.abs(state.yawDeg - reference.yaw) > 20 ||
        Math.abs(state.rollDeg - reference.roll) > 22 || video.videoWidth !== reference.width || video.videoHeight !== reference.height
      )));
      if (changed) {
        alignmentDriftSinceRef.current ??= timestamp;
        if (timestamp - alignmentDriftSinceRef.current >= 10000) setAlignmentDriftWarning(true);
      } else {
        alignmentDriftSinceRef.current = null;
        setAlignmentDriftWarning(false);
      }
    } catch { /* Local reference is optional and never affects tracking. */ }
  };

  useEffect(() => {
    const notePointer = (event: PointerEvent) => {
      if (event.pointerType && event.pointerType !== 'mouse') return;
      const point = {x:event.clientX,y:event.clientY};
      lastPhysicalPointerRef.current = point;
      lastPhysicalPointerAtRef.current = performance.now();
      if (!settingsRef.current.hybridMouseGaze) return;
      const selectionManager = SelectionManager.getInstance();
      if (event.type === 'pointerdown') {
        mouseDwellPausedRef.current = true;
        selectionManager.cancel();
      } else {
        mouseDwellPausedRef.current = false;
        setHybridInput(hybridInputRef.current.noteMouse(point, lastPhysicalPointerAtRef.current));
        selectionManager.updateMouse(point, lastPhysicalPointerAtRef.current);
      }
      ExtensionBridge.getInstance().sendGazePoint(0, 0, 0);
    };
    window.addEventListener('pointermove', notePointer, true);
    window.addEventListener('pointerdown', notePointer, true);
    return () => {
      window.removeEventListener('pointermove', notePointer, true);
      window.removeEventListener('pointerdown', notePointer, true);
    };
  }, []);

  useEffect(() => {
    let frame = 0;
    let lastDwellTick = 0;
    const updateMouseDwell = (now: number) => {
      if (now-lastDwellTick >= 40) {
        lastDwellTick = now;
        const snapshot = hybridInputRef.current.snapshot(now);
        const point = lastPhysicalPointerRef.current;
        if (settingsRef.current.hybridMouseGaze && snapshot.source === 'mouse' &&
            !mouseDwellPausedRef.current && point && document.hasFocus() && !document.hidden) {
          SelectionManager.getInstance().updateMouse(point, now);
        }
      }
      frame = window.requestAnimationFrame(updateMouseDwell);
    };
    frame = window.requestAnimationFrame(updateMouseDwell);
    return () => window.cancelAnimationFrame(frame);
  }, []);

  // Initialize engine once on mount
  useEffect(() => {
    // 1. Gaze Model & Trackers
    const gazeModel = new GazeModel(0.01, 1);
    gazeModelRef.current = gazeModel;

    const eyeTracker = new EyeTracker(gazeModel);
    eyeTrackerRef.current = eyeTracker;

    const headTracker = new HeadTracker();
    headTrackerRef.current = headTracker;

    const calibrationManager = new CalibrationManager(gazeModel);
    calibrationManagerRef.current = calibrationManager;

    const selectionManager = SelectionManager.getInstance();
    let lastLocalFrame = -Infinity;
    const extension = ExtensionBridge.getInstance();
    const cancelLocalInteraction = () => {
      lastLocalFrame = -Infinity;
      selectionManager.cancel();
    };
    const handleLocalPrediction = (prediction: GazePrediction) => {
      const now = performance.now();
      if (!extension.allowsLocalGaze() || document.hidden || !document.hasFocus() || !Number.isFinite(prediction.timestamp) ||
        now-prediction.timestamp > 220 || prediction.timestamp-now > 100) {
        cancelLocalInteraction();
        return;
      }
      if (settingsRef.current.hybridMouseGaze) {
        const hybrid = hybridInputRef.current.noteGaze(
          {x:prediction.filteredX,y:prediction.filteredY},
          prediction.confidence.isReliable || prediction.confidence.canConfirmBlink === true,
          now,
        );
        setHybridInput(hybrid);
        if (!hybrid.allowsGazeActions) {
          if (hybrid.source !== 'mouse') cancelLocalInteraction();
          return;
        }
      }
      if (now-lastLocalFrame > 250) selectionManager.cancel();
      lastLocalFrame = now;
      selectionManager.update({x:prediction.filteredX,y:prediction.filteredY},prediction.confidence,now);
    };
    window.addEventListener('blur', cancelLocalInteraction);
    document.addEventListener('visibilitychange', cancelLocalInteraction);
    const releaseOwnershipListener = extension.onOwnershipChange(cancelLocalInteraction);
    let profileKey = '';
    let disposed = false;
    const fitInProgress = () => ['baseline','calibrating','fitting','validating'].includes(calibrationManager.getState().step);
    let interactionSuspended = false;
    const releaseCalibrationListener = calibrationManager.subscribe(() => {
      const active = fitInProgress();
      if (active === interactionSuspended) return;
      interactionSuspended = active;
      cancelLocalInteraction();
      extension.suspendGaze();
      setCurrentPrediction(null);
      setEyeCalibrationActive(active);
    });
    const restoreEyeProfile = async (cameraId: string) => {
      if (fitInProgress()) return;
      const context = eyeCalibrationContext(cameraId);
      const key = eyeCalibrationKey(context);
      if (profileKey === key) return;
      profileKey = key;
      gazeModel.invalidateCalibration();
      selectionManager.cancel();
      setCalibrationResult(null);
      TrackingStateManager.getInstance().setHasCalibratedEye(false);
      const saved = await CalibrationStorage.loadEyeCalibration(context);
      if (disposed || profileKey !== key || fitInProgress() || !saved || !gazeModel.activateValidatedCalibration(saved)) return;
      eyeTracker.setCentralBaseline(saved.centralBaseline);
      setCalibrationResult(saved);
      TrackingStateManager.getInstance().setHasCalibratedEye(true);
    };

    // 2. Camera Manager with frame dispatch
    const cameraManager = new CameraManager({
      onFrame: (video, timestamp) => {
        // Fast lighting diagnostic (throttled inside analyzeLighting)
        const lighting = CameraDiagnostics.analyzeLighting(video);

        const activeMode = settingsRef.current.inputMode;

        if (activeMode === 'eye' || interactionSuspended) {
          // If currently in calibration page and actively recording baseline, target or validation
          const calibState = calibrationManager.getState();
          if (
            calibState.step === 'baseline' ||
            calibState.step === 'calibrating' ||
            calibState.step === 'validating'
          ) {
            const t0 = performance.now();
            const result = FaceLandmarkerService.getInstance().detectVideoFrame(video, timestamp);
            const faceDetectionMs = Math.round((performance.now() - t0) * 10) / 10;

            if (result && result.faceLandmarks && result.faceLandmarks[0]) {
              const landmarks = result.faceLandmarks[0];
              const diag = EyeFeatureExtractor.getDiagnosticOverlayData(landmarks);
              CameraDiagnostics.setFaceRegion(diag?.faceBox ?? null);
              setOverlayData(diag);

              const matrix = result.facialTransformationMatrixes?.[0]?.data;
              const pose = HeadPoseEstimator.estimate(landmarks, matrix);

              const tFv0 = performance.now();
              const fv = EyeFeatureExtractor.buildFeatureVector(landmarks, pose, timestamp);
              const featureExtractionMs = Math.round((performance.now() - tFv0) * 10) / 10;

              // Process Adaptive Dual-View Eye Region
              const adaptiveTracker = eyeTracker.getAdaptiveTracker();
              const adState = adaptiveTracker.processFrame(
                landmarks,
                pose,
                video.videoWidth || 640,
                video.videoHeight || 480,
                { faceDetectionMs, featureExtractionMs }
              );
              setAdaptiveState(adState);
              const isStable = adaptiveTracker.isStableForCalibration();

              cameraManager.updateVisionDiagnostics(
                true,
                true,
                lighting,
                diag?.faceBox,
                calibState.step === 'validating' ? 'validating' : 'calibrating'
              );

              if (fv) {
                calibrationManager.processFeatureVector(fv, window.innerWidth, window.innerHeight, isStable);
              } else calibrationManager.markUnavailable('invalid eye geometry');
            } else {
              CameraDiagnostics.setFaceRegion(null);
              calibrationManager.markUnavailable('face unavailable');
              setOverlayData(null);
              eyeTracker.getAdaptiveTracker().processFrame(null, null, video.videoWidth || 640, video.videoHeight || 480);
              setAdaptiveState(eyeTracker.getAdaptiveTracker().getState());
              cameraManager.updateVisionDiagnostics(false, false, lighting, undefined, 'face_not_detected');
            }
          } else {
            // Normal eye gaze tracking
            const pred = eyeTracker.processFrame(video, timestamp);
            const frameDiagnostics = eyeTracker.getLatestFrameDiagnostics();
            CameraDiagnostics.setFaceRegion(frameDiagnostics.overlay?.faceBox ?? null);
            setOverlayData(frameDiagnostics.overlay);
            updateCameraAlignment(video, frameDiagnostics.eyes, frameDiagnostics.headPose, frameDiagnostics.overlay, lighting, timestamp);
            if (pred) {
              setCurrentPrediction(pred);
              const adState = eyeTracker.getAdaptiveTracker().getState();
              setAdaptiveState(adState);

              const faceOk = !pred.confidence.isFaceLost;
              TrackingAcousticFeedback.getInstance().update(faceOk, settingsRef.current.soundFeedback ?? true, timestamp);

              cameraManager.updateVisionDiagnostics(
                faceOk,
                !pred.confidence.isBlinking,
                lighting,
                undefined,
                pred.confidence.systemStatus,
                pred.confidence.reason
              );

              // Mandatory safety gate: pass prediction to SelectionManager (which enforces
              // calibration/confidence/recovery checks) and stream to extension ONLY when reliable.
              handleLocalPrediction(pred);

              const hybridAllowsActions = !settingsRef.current.hybridMouseGaze || hybridInputRef.current.snapshot().allowsGazeActions;
              if (pred.confidence.isReliable && !pred.confidence.isBlinking && hybridAllowsActions) {
                ExtensionBridge.getInstance().sendGazePoint(
                  pred.filteredX,
                  pred.filteredY,
                  pred.confidence.confidence
                );
              } else {
                ExtensionBridge.getInstance().sendGazePoint(0, 0, 0,
                  hybridAllowsActions && pred.confidence.canConfirmBlink === true);
              }
            }
          }
        } else {
          // Head tracking mode
          const result = FaceLandmarkerService.getInstance().detectVideoFrame(video, timestamp);
          if (result && result.faceLandmarks && result.faceLandmarks[0]) {
            const landmarks = result.faceLandmarks[0];
            const diag = EyeFeatureExtractor.getDiagnosticOverlayData(landmarks);
            CameraDiagnostics.setFaceRegion(diag?.faceBox ?? null);
            setOverlayData(diag);
            const pose = HeadPoseEstimator.estimate(landmarks, result.facialTransformationMatrixes?.[0]?.data);
            updateCameraAlignment(video, EyeFeatureExtractor.extractEyeLandmarks(landmarks), pose, diag, lighting, timestamp);
          } else {
            CameraDiagnostics.setFaceRegion(null);
            updateCameraAlignment(video, null, null, null, lighting, timestamp);
          }

          const pred = headTracker.processFrame(video, timestamp);
          if (pred) {
            setCurrentPrediction(pred);
            const isCalibrated = !!headTracker.getNeutralPose();
            const faceOk = !pred.confidence.isFaceLost;
            TrackingAcousticFeedback.getInstance().update(faceOk, settingsRef.current.soundFeedback ?? true, timestamp);

            cameraManager.updateVisionDiagnostics(
              faceOk,
              true,
              lighting,
              undefined,
              pred.confidence.systemStatus ?? (isCalibrated ? 'validated_tracking' : 'calibration_required'),
              pred.confidence.reason
            );
            // Update selection engine with head pointer point (safety-gated inside SelectionManager)
            handleLocalPrediction(pred);
            const hybridAllowsActions = !settingsRef.current.hybridMouseGaze || hybridInputRef.current.snapshot().allowsGazeActions;
            if (pred.confidence.isReliable && hybridAllowsActions) {
              ExtensionBridge.getInstance().sendGazePoint(
                pred.filteredX,
                pred.filteredY,
                pred.confidence.confidence
              );
            } else {
              ExtensionBridge.getInstance().sendGazePoint(0, 0, 0);
            }
          }
        }
      },
      onStatusChange: (info) => {
        setDiagnosticInfo({ ...info });
        if (cameraManagerRef.current?.getIsRunning()) void restoreEyeProfile(info.deviceId);
      },
      onError: (err) => {
        console.error('Camera error:', err);
      },
    });
    cameraManagerRef.current = cameraManager;
    const onResize = () => {
      if (cameraManager.getIsRunning()) void restoreEyeProfile(cameraManager.getDiagnosticInfo().deviceId);
    };
    window.addEventListener('resize', onResize);

    // 3. Load saved settings & calibration from IndexedDB
    let pendingCameraStart: (()=>void) | undefined;
    AccessibilityManager.getInstance().initialize().then((loadedSettings) => {
      if (disposed) return;
      setSettings(loadedSettings);
      selectionManager.getDwellEngine().setDwellDuration(loadedSettings.dwellDurationMs);
      selectionManager.setSelectionMethod(loadedSettings.selectionMethod ?? 'hybrid');
      selectionManager.setBlinkDuration(loadedSettings.blinkDurationMs ?? 550);
      selectionManager.setSoundFeedback(loadedSettings.soundFeedback);
      ExtensionBridge.getInstance().syncSettings({
        dwellTimeMs: loadedSettings.dwellDurationMs,
        soundFeedback: loadedSettings.soundFeedback,
        hybridMouseGaze: loadedSettings.hybridMouseGaze === true,
      });
      const now = performance.now();
      const recentMouse = now-lastPhysicalPointerAtRef.current < 2000;
      const prediction = currentPredictionRef.current;
      const reliableGaze = !!prediction?.confidence.isReliable && now-prediction.timestamp <= 300;
      const initialPoint = recentMouse ? lastPhysicalPointerRef.current : reliableGaze && prediction
        ? {x:prediction.filteredX,y:prediction.filteredY} : null;
      setHybridInput(hybridInputRef.current.setEnabled(loadedSettings.hybridMouseGaze === true, now, initialPoint,
        recentMouse ? 'mouse' : reliableGaze ? 'gaze' : 'idle'));
      mouseDwellPausedRef.current = true;
      headTracker.setSensitivity(loadedSettings.headSensitivity);
      eyeTracker.setInvertX(!!loadedSettings.invertGazeX);
      eyeTracker.setInvertY(!!loadedSettings.invertGazeY);

      // Initialize FaceLandmarker
      FaceLandmarkerService.getInstance().initialize();

      // Load saved head neutral
      CalibrationStorage.loadHeadNeutral().then((savedHead) => {
        if (!disposed && savedHead) {
          headTracker.setNeutralPose(savedHead);
          TrackingStateManager.getInstance().setHasCalibratedHead(true);
        }
      });
      // Auto-start camera with persistent video element for immediate hands-free control
      const tryStartCamera = () => {
        if (!disposed && hiddenVideoRef.current && !cameraManager.getIsRunning()) {
          cameraManager.startCamera(hiddenVideoRef.current).then((started) => {
            if (!disposed && started) {
              if (loadedSettings.inputMode === 'head') {
                headTracker.start();
              } else {
                eyeTracker.start();
              }
            }
          }).catch((err) => {
            console.warn('Auto start camera pending user gesture', err);
          });
        }
      };

      tryStartCamera();
      pendingCameraStart = tryStartCamera;

      // Fallback listener for browsers requiring user gesture for camera/video playback
      window.addEventListener('pointerdown', tryStartCamera, { once: true });
      window.addEventListener('keydown', tryStartCamera, { once: true });
    });

    // Global keyboard emergency SOS shortcut (F9 or Alt+E) works even if tracking is unavailable
    const handleGlobalEmergencyKey = (e: KeyboardEvent) => {
      if (e.key === 'F9' || (e.altKey && (e.key === 'e' || e.key === 'E'))) {
        e.preventDefault();
        setIsSosOpen(true);
      }
    };
    window.addEventListener('keydown', handleGlobalEmergencyKey);

    return () => {
      disposed = true;
      window.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', handleGlobalEmergencyKey);
      window.removeEventListener('blur', cancelLocalInteraction);
      document.removeEventListener('visibilitychange', cancelLocalInteraction);
      releaseOwnershipListener();
      releaseCalibrationListener();
      if (pendingCameraStart) {
        window.removeEventListener('pointerdown',pendingCameraStart);
        window.removeEventListener('keydown',pendingCameraStart);
      }
      cameraManager.stopCamera();
    };
  }, []);

  // Update tracking manager whenever mode or rest changes
  const handleSelectMode = (mode: InputMode) => {
    setSettings((prev) => ({ ...prev, inputMode: mode }));
    TrackingStateManager.getInstance().setMode(mode);
    AccessibilityManager.getInstance().updateSettings({ inputMode: mode });
    if (mode === 'head') {
      headTrackerRef.current?.start();
    } else {
      eyeTrackerRef.current?.start();
    }
  };

  const handleToggleRest = () => {
    const nextRest = !isResting;
    setIsResting(nextRest);
    SelectionManager.getInstance().setRestMode(nextRest);
    TrackingStateManager.getInstance().setResting(nextRest);
  };

  const handleUpdateSettings = (updates: Partial<UserAccessibilitySettings>) => {
    if (updates.hybridMouseGaze !== undefined) {
      const enabled = updates.hybridMouseGaze;
      const now = performance.now();
      const recentMouse = now-lastPhysicalPointerAtRef.current < 2000;
      const prediction = currentPredictionRef.current;
      const reliableGaze = !!prediction?.confidence.isReliable && now-prediction.timestamp <= 300;
      const initialPoint = recentMouse ? lastPhysicalPointerRef.current : reliableGaze && prediction
        ? {x:prediction.filteredX,y:prediction.filteredY} : null;
      setHybridInput(hybridInputRef.current.setEnabled(enabled, now, initialPoint,
        enabled ? recentMouse ? 'mouse' : reliableGaze ? 'gaze' : 'idle' : 'idle'));
      mouseDwellPausedRef.current = true;
      SelectionManager.getInstance().cancel();
      ExtensionBridge.getInstance().syncSettings({hybridMouseGaze:enabled});
      if (enabled) ExtensionBridge.getInstance().sendGazePoint(0, 0, 0);
    }
    setSettings((prev) => {
      const next = { ...prev, ...updates };
      AccessibilityManager.getInstance().updateSettings(updates);
      if (updates.dwellDurationMs !== undefined) {
        SelectionManager.getInstance().getDwellEngine().setDwellDuration(updates.dwellDurationMs);
        ExtensionBridge.getInstance().syncSettings({ dwellTimeMs: updates.dwellDurationMs });
      }
      if (updates.selectionMethod) SelectionManager.getInstance().setSelectionMethod(updates.selectionMethod);
      if (updates.blinkDurationMs !== undefined) SelectionManager.getInstance().setBlinkDuration(updates.blinkDurationMs);
      if (updates.soundFeedback !== undefined) {
        SelectionManager.getInstance().setSoundFeedback(updates.soundFeedback);
        ExtensionBridge.getInstance().syncSettings({ soundFeedback: updates.soundFeedback });
      }
      if (updates.headSensitivity && headTrackerRef.current) {
        headTrackerRef.current.setSensitivity(updates.headSensitivity);
      }
      if (updates.invertGazeX !== undefined && eyeTrackerRef.current) {
        eyeTrackerRef.current.setInvertX(updates.invertGazeX);
      }
      if (updates.invertGazeY !== undefined && eyeTrackerRef.current) {
        eyeTrackerRef.current.setInvertY(updates.invertGazeY);
      }
      return next;
    });
  };

  const handleCalibrationComplete = useCallback(() => {
    const inputMode = settingsRef.current.inputMode;
    if (gazeModelRef.current) {
      const calibration = gazeModelRef.current.getLastCalibrationResult();
      setCalibrationResult(calibration);
      if (inputMode === 'eye' && calibration?.passed) {
        eyeTrackerRef.current?.setCentralBaseline(gazeModelRef.current.getCentralBaseline());
        TrackingStateManager.getInstance().setHasCalibratedEye(true);
        const state = cameraAlignment;
        if (state?.faceCenter && state.pitchDeg !== null && state.yawDeg !== null && state.rollDeg !== null) {
          try {
            const alignmentReference = {
            cameraId: diagnosticInfo.deviceId,
            x: state.faceCenter.x, y: state.faceCenter.y, scale: state.faceWidth,
            pitch: state.pitchDeg, yaw: state.yawDeg, roll: state.rollDeg,
            width: diagnosticInfo.width, height: diagnosticInfo.height,
            };
            const serialized = JSON.stringify(alignmentReference);
            localStorage.setItem(`eyecontrol-alignment:${diagnosticInfo.deviceId || 'default'}`, serialized);
            localStorage.setItem('eyecontrol-alignment:last', serialized);
          } catch { /* Reference storage is best-effort only. */ }
          setAlignmentDriftWarning(false);
        }
      }
    }
    // Start tracking in eye or head tracker
    if (inputMode === 'eye') {
      eyeTrackerRef.current?.start();
    } else {
      headTrackerRef.current?.start();
    }
  }, [cameraAlignment, diagnosticInfo.deviceId, diagnosticInfo.height, diagnosticInfo.width]);

  return (
    <div
      className={settings.hybridMouseGaze ? 'hybrid-mouse-gaze-active' : undefined}
      style={{
        display: 'flex',
        flexDirection: 'column',
        minHeight: '100vh',
        backgroundColor: 'var(--background)',
      }}
    >
      {/* Persistent video element for computer vision pipeline (remains active across all pages) */}
      <video
        ref={hiddenVideoRef}
        style={{
          position: 'fixed',
          top: 0,
          left: 0,
          width: '640px',
          height: '480px',
          opacity: 0,
          pointerEvents: 'none',
          zIndex: -1,
        }}
        playsInline
        muted
      />

      {/* Persistent Accessible Header Bar with Live Clock & SOS (shown on child pages) */}
      {currentPage !== 'home' && (
        <CameraStatus
          diagnosticInfo={diagnosticInfo}
          mode={settings.inputMode}
          isResting={isResting}
          isPaused={isPaused}
          onToggleRest={handleToggleRest}
          onOpenSettings={() => setIsSettingsOpen(true)}
          onTriggerSos={() => setIsSosOpen(true)}
          showBackHome={true}
          onNavigateHome={() => setCurrentPage('home')}
          isCalibrated={!!calibrationResult?.passed}
        />
      )}

      {/* Active Screen Rendering */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
        {currentPage === 'setup' && cameraManagerRef.current && (
          <SetupPage
            cameraManager={cameraManagerRef.current}
            persistentVideoElement={hiddenVideoRef.current}
            diagnosticInfo={diagnosticInfo}
            overlayData={overlayData}
            adaptiveState={adaptiveState}
            selectedMode={settings.inputMode}
            onSelectMode={handleSelectMode}
            onCameraStarted={() => {
              if (settings.inputMode === 'eye') {
                eyeTrackerRef.current?.start();
              } else {
                headTrackerRef.current?.start();
              }
            }}
            onCameraStopped={() => {
              eyeTrackerRef.current?.stop();
              headTrackerRef.current?.stop();
            }}
            onProceedToCalibration={() => { setIsAlignmentOpen(true); }}
            onSkipToHome={() => setCurrentPage('home')}
          />
        )}

        {currentPage === 'calibration' && calibrationManagerRef.current && headTrackerRef.current && (
          <CalibrationPage
            calibrationManager={calibrationManagerRef.current}
            headTracker={headTrackerRef.current}
            mode={settings.inputMode}
            videoElement={cameraManagerRef.current?.getVideoElement() ?? null}
            diagnosticInfo={diagnosticInfo}
            overlayData={overlayData}
            adaptiveState={adaptiveState}
            onToggleConfigMode={(m) => {
              eyeTrackerRef.current?.setConfigMode(m);
              setAdaptiveState((prev) => ({ ...prev, configMode: m }));
            }}
            onCalibrationComplete={handleCalibrationComplete}
            onNavigateHome={() => setCurrentPage('home')}
          />
        )}

        {currentPage === 'home' && (
          <HomePage
            onNavigate={(p) => {
              if (p === 'settings') {
                setIsSettingsOpen(true);
              } else if (p === 'calibration') {
                setCurrentPage('calibration');
              } else {
                setCurrentPage(p as ActivePage);
              }
            }}
            onOpenSettings={() => setIsSettingsOpen(true)}
            onToggleRest={handleToggleRest}
            onTriggerSos={() => setIsSosOpen(true)}
            dwellDurationMs={settings.dwellDurationMs}
            selectionMethod={settings.selectionMethod}
            diagnosticInfo={diagnosticInfo}
            isCalibrated={!!calibrationResult?.passed}
          />
        )}

        {currentPage === 'news' && (
          <NewsPage onNavigateHome={() => setCurrentPage('home')} />
        )}

        {currentPage === 'youtube' && (
          <YouTubePage onNavigateHome={() => setCurrentPage('home')} />
        )}

        {currentPage === 'speak' && (
          <SpeakPage onNavigateHome={() => setCurrentPage('home')} />
        )}

        {currentPage === 'explore' && (
          <ExplorePage onNavigateHome={() => setCurrentPage('home')} />
        )}

        {currentPage === 'help' && (
          <HelpPage
            emergencyContactName={settings.emergencyContactName}
            emergencyContactPhone={settings.emergencyContactPhone}
            onNavigateHome={() => setCurrentPage('home')}
          />
        )}
      </div>

      {/* Persistent SOS Emergency Modal Dialog */}
      <SosModal
        isOpen={isSosOpen}
        emergencyContactName={settings.emergencyContactName}
        emergencyContactPhone={settings.emergencyContactPhone}
        onClose={() => setIsSosOpen(false)}
        onNavigateHome={() => {
          setIsSosOpen(false);
          setCurrentPage('home');
        }}
      />

      {/* Visual Tracking Recovery Alert Banner */}
      <TrackingRecoveryBanner
        diagnosticInfo={diagnosticInfo}
        isResting={isResting}
        isPaused={isPaused || eyeCalibrationActive}
      />

      {alignmentDriftWarning && !isAlignmentOpen && <button type="button" onClick={() => setIsAlignmentOpen(true)} style={{ position: 'fixed', top: 72, left: '50%', transform: 'translateX(-50%)', zIndex: 900, maxWidth: 'min(90vw, 620px)', padding: '10px 14px', borderRadius: 12, border: '1px solid #c79543', background: '#fff7e8', color: '#61440e', boxShadow: '0 4px 18px #0002' }}>
        Camera position or tracking conditions have changed for a while. Check positioning if gaze feels inaccurate.
      </button>}

      {/* Rest Mode Fullscreen Overlay with Hands-Free Wake Up Dwell Button & SOS */}
      <RestModeOverlay
        isOpen={isResting}
        onResume={handleToggleRest}
        onTriggerSos={() => setIsSosOpen(true)}
      />

      {/* Calibrated Gaze / Head Tracking Pointer Cursor */}
      <EyeCursor
        prediction={currentPrediction}
        mode={settings.inputMode}
        isResting={isResting}
        isPaused={isPaused || eyeCalibrationActive}
        grid={settings.gazeGrid}
        anchor={settings.gazeGridAnchor}
        debugGrid={settings.gazeGridDebug}
        hybrid={hybridInput}
      />

      {/* Accessible Settings Drawer */}
      <SettingsDrawer
        cameraId={diagnosticInfo.deviceId}
        captureWidth={diagnosticInfo.width}
        captureHeight={diagnosticInfo.height}
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        settings={settings}
        onUpdateSettings={handleUpdateSettings}
        onNavigateRecalibrate={() => setCurrentPage('calibration')}
        onCheckCameraAlignment={() => { setIsSettingsOpen(false); setIsAlignmentOpen(true); }}
        onCalibrationsDeleted={() => {
          gazeModelRef.current?.invalidateCalibration();
          SelectionManager.getInstance().cancel();
          TrackingStateManager.getInstance().setHasCalibratedEye(false);
          setCalibrationResult(null);
          setCurrentPage('setup');
        }}
      />

      {isAlignmentOpen && <CameraAlignmentAssistant
        video={cameraManagerRef.current?.getVideoElement() ?? hiddenVideoRef.current}
        diagnosticInfo={diagnosticInfo}
        overlay={overlayData}
        adaptiveState={adaptiveState}
        alignment={cameraAlignment}
        onClose={() => setIsAlignmentOpen(false)}
        onStartCamera={async () => {
          const manager = cameraManagerRef.current;
          const video = hiddenVideoRef.current;
          if (!manager || !video) return false;
          const started = manager.getIsRunning() || await manager.startCamera(video);
          if (started) {
            if (settingsRef.current.inputMode === 'eye') eyeTrackerRef.current?.start();
            else headTrackerRef.current?.start();
          }
          return started;
        }}
        onContinue={() => { alignmentAnalyzerRef.current.reset(); setIsAlignmentOpen(false); setCurrentPage('calibration'); }}
      />}

      {/* Technical Diagnostics Panel */}
      <DiagnosticPanel
        diagnosticInfo={diagnosticInfo}
        prediction={currentPrediction}
        calibrationResult={calibrationResult}
        mode={settings.inputMode}
      />
    </div>
  );
};
