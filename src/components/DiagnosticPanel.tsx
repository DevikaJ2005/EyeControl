/**
 * DiagnosticPanel
 * Read-only Clinician / Tester technical diagnostics overlay.
 * Displays: Camera status, Face detection, Eye tracking, Calibration status,
 * Tracking confidence, Raw Gaze X/Y, Cursor position, FPS, and Selection state
 * without altering production interaction behavior.
 */

import React, { useEffect, useState } from 'react';
import { CameraDiagnosticInfo, GazePrediction, CalibrationResult } from '../types/tracking';
import { SelectionManager } from '../interaction/SelectionManager';
import { DwellProgressUpdate } from '../interaction/DwellEngine';
import { Activity, ChevronDown, ChevronUp } from 'lucide-react';

interface DiagnosticPanelProps {
  diagnosticInfo: CameraDiagnosticInfo;
  prediction: GazePrediction | null;
  calibrationResult: CalibrationResult | null;
  mode: 'eye' | 'head';
}

export const DiagnosticPanel: React.FC<DiagnosticPanelProps> = ({
  diagnosticInfo,
  prediction,
  calibrationResult,
  mode,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [dwellUpdate, setDwellUpdate] = useState<DwellProgressUpdate>({
    targetId: null,
    progress: 0,
    state: 'idle',
  });

  // Passive read-only subscription when panel is open
  useEffect(() => {
    if (!isOpen) return;
    const unsub = SelectionManager.getInstance()
      .getDwellEngine()
      .subscribe((update) => {
        setDwellUpdate(update);
      });
    return () => unsub();
  }, [isOpen]);

  const selectionManager = SelectionManager.getInstance();
  const snappedPoint = isOpen ? selectionManager.getSnappedGazePoint() : null;
  const cursorX = snappedPoint ? snappedPoint.x : prediction?.filteredX ?? 0;
  const cursorY = snappedPoint ? snappedPoint.y : prediction?.filteredY ?? 0;

  const cameraActive = diagnosticInfo.systemStatus !== 'camera_unavailable';
  const calibStatusLabel =
    mode === 'eye'
      ? calibrationResult?.passed
        ? `Passed (${calibrationResult.targetMetrics.filter(target=>target.isHit).length}/${calibrationResult.targetMetrics.length} validation targets hit)`
        : 'NOT CALIBRATED'
      : diagnosticInfo.systemStatus === 'validated_tracking'
      ? 'HEAD NEUTRAL SET'
      : 'NEUTRAL NEEDED';

  return (
    <div
      style={{
        position: 'fixed',
        bottom: '12px',
        left: '12px',
        zIndex: 500,
        fontFamily: 'monospace',
        fontSize: '12px',
      }}
    >
      <button
        id="btn-toggle-diagnostics"
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '6px',
          padding: '6px 12px',
          backgroundColor: 'rgba(40, 56, 49, 0.9)',
          color: '#F7F6F0',
          borderRadius: 'var(--radius-sm)',
          fontSize: '11px',
          letterSpacing: '0.5px',
          border: '1px solid rgba(255,255,255,0.2)',
          cursor: 'pointer',
        }}
        aria-expanded={isOpen}
      >
        <Activity size={14} />
        <span>DIAGNOSTICS</span>
        {isOpen ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
      </button>

      {isOpen && (
        <div
          id="diagnostic-panel-body"
          style={{
            marginTop: '8px',
            padding: '14px',
            backgroundColor: 'rgba(20, 30, 26, 0.96)',
            color: '#E0E7E3',
            borderRadius: 'var(--radius-md)',
            boxShadow: 'var(--shadow-active)',
            border: '1px solid rgba(255,255,255,0.16)',
            width: '350px',
            lineHeight: 1.55,
          }}
        >
          <div style={{ fontWeight: 'bold', color: '#97CAB5', borderBottom: '1px solid rgba(255,255,255,0.15)', paddingBottom: '4px', marginBottom: '8px' }}>
            DIAGNOSTIC MODE ({mode.toUpperCase()})
          </div>

          <div>
            <strong>Camera Status:</strong> {cameraActive ? 'ACTIVE' : 'UNAVAILABLE'} ({diagnosticInfo.width}×{diagnosticInfo.height})
          </div>
          <div>
            <strong>FPS:</strong> {diagnosticInfo.actualFps} FPS {diagnosticInfo.actualFps > 0 && diagnosticInfo.actualFps < 18 ? '(LOW)' : ''}
          </div>
          <div>
            <strong>Face Detection:</strong> {diagnosticInfo.faceDetected ? 'DETECTED' : 'LOST'}
          </div>
          <div>
            <strong>Eye Tracking Status:</strong> {diagnosticInfo.eyeRegionsClear ? 'CLEAR' : 'OBSCURED/BLINK'} ({diagnosticInfo.systemStatus || 'ready'})
          </div>
          <div>
            <strong>Calibration Status:</strong> {calibStatusLabel}
          </div>
          <div>
            <strong>Lighting:</strong> {diagnosticInfo.lightingQuality.toUpperCase()}
          </div>

          <div style={{ marginTop: '6px', paddingTop: '6px', borderTop: '1px dashed rgba(255,255,255,0.12)' }}>
            <strong>Tracking Confidence:</strong>{' '}
            {prediction ? `${(prediction.confidence.confidence * 100).toFixed(0)}% ` : 'N/A '}
            {prediction && (
              <span style={{ color: prediction.confidence.isReliable ? '#97CAB5' : '#E89D93', fontWeight: 'bold' }}>
                [{prediction.confidence.isReliable ? 'RELIABLE' : 'UNRELIABLE'}]
              </span>
            )}
          </div>
          {prediction?.confidence.reason && (
            <div style={{ color: '#E89D93' }}>
              <strong>Gate Reason:</strong> {prediction.confidence.reason}
            </div>
          )}

          <div>
            <strong>Gaze Raw (X, Y):</strong>{' '}
            {prediction ? `(${Math.round(prediction.rawX)}, ${Math.round(prediction.rawY)}) px` : 'N/A'}
          </div>
          <div>
            <strong>Cursor Pos (X, Y):</strong>{' '}
            {prediction ? `(${Math.round(cursorX)}, ${Math.round(cursorY)}) px${snappedPoint ? ' [SNAPPED]' : ''}` : 'N/A'}
          </div>
          <div>
            <strong>Normalized:</strong>{' '}
            {prediction ? `(${prediction.normalizedX.toFixed(3)}, ${prediction.normalizedY.toFixed(3)})` : 'N/A'}
          </div>

          <div style={{ marginTop: '6px', paddingTop: '6px', borderTop: '1px dashed rgba(255,255,255,0.12)' }}>
            <strong>Selection State:</strong> {dwellUpdate.state.toUpperCase()} ({Math.round(dwellUpdate.progress * 100)}%)
          </div>
          <div>
            <strong>Hovered Target:</strong> {dwellUpdate.targetId || 'none'}
          </div>
          <div>
            <strong>Selection Mode:</strong> {selectionManager.getSelectionMethod()} | Rest: {selectionManager.getRestMode() ? 'ON' : 'OFF'}
          </div>

          {calibrationResult && (
            <div style={{ marginTop: '6px', paddingTop: '6px', borderTop: '1px dashed rgba(255,255,255,0.12)' }}>
              <div><strong>Model:</strong> {calibrationResult.modelType || 'Ridge'} (v{calibrationResult.featureVersion})</div>
              <div><strong>Mean / Median / Max Error:</strong> {calibrationResult.meanValidationPixelError} / {calibrationResult.medianValidationPixelError} / {calibrationResult.maxValidationPixelError} px</div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
