import React, { useEffect, useRef, useState } from 'react';
import { AdaptiveEyeTrackingState, CameraDiagnosticInfo } from '../types/tracking';
import { EyeDiagnosticData } from '../vision/EyeFeatureExtractor';
import { CameraPreviewOverlay } from './CameraPreviewOverlay';
import { CameraAlignmentState } from '../camera/CameraAlignmentAnalyzer';
import { SpeechEngine } from '../speech/SpeechEngine';
import { CheckCircle2, CircleAlert, Volume2 } from 'lucide-react';

interface Props {
  video: HTMLVideoElement | null;
  diagnosticInfo: CameraDiagnosticInfo;
  overlay: EyeDiagnosticData | null;
  adaptiveState: AdaptiveEyeTrackingState | null;
  alignment: CameraAlignmentState | null;
  onClose: () => void;
  onStartCamera: () => Promise<boolean>;
  onContinue: () => void;
}

const color = (tone: string) => tone === 'good' ? '#2d795c' : tone === 'poor' ? '#b5463f' : '#a26a16';

export const CameraAlignmentAssistant: React.FC<Props> = ({ video, diagnosticInfo, overlay, adaptiveState, alignment, onClose, onStartCamera, onContinue }) => {
  const [voice, setVoice] = useState(false);
  const [override, setOverride] = useState(false);
  const [starting, setStarting] = useState(false);
  const spoken = useRef({ text: '', at: 0 });
  useEffect(() => {
    if (!voice || !alignment || alignment.instruction === 'Ready for calibration.') return;
    const now = Date.now();
    if (spoken.current.text !== alignment.instruction && now - spoken.current.at > 3500) {
      spoken.current = { text: alignment.instruction, at: now };
      SpeechEngine.getInstance().speak(alignment.instruction);
    }
  }, [voice, alignment?.instruction]);
  useEffect(() => () => SpeechEngine.getInstance().stop(), []);

  const metric = (label: string, value: string, tone = 'adjust') => (
    <div style={{ padding: '10px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--surface)' }}>
      <div style={{ color: 'var(--text-secondary)', fontSize: 12 }}>{label}</div>
      <strong style={{ color: color(tone), fontSize: 14 }}>{value}</strong>
    </div>
  );
  const distance = alignment?.relativeDistance === 'too_far' ? 'A little far' : alignment?.relativeDistance === 'too_close' ? 'A little close' : alignment?.relativeDistance === 'comfortable' ? 'Comfortable range' : 'Not available';
  const angle = (value: number | null) => value === null ? 'Not available' : `${value > 0 ? '+' : ''}${value.toFixed(0)}°`;

  return <div role="dialog" aria-modal="true" aria-labelledby="alignment-title" style={{ position: 'fixed', inset: 0, zIndex: 1500, background: 'rgba(19,34,39,.55)', display: 'grid', placeItems: 'center', padding: 16 }}>
    <section style={{ width: 'min(1040px, 100%)', maxHeight: '94vh', overflow: 'auto', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 18, padding: 22, boxShadow: '0 20px 70px #001e2b55' }}>
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'start', gap: 16 }}>
        <div><h2 id="alignment-title" style={{ margin: 0, color: 'var(--text-primary)' }}>Camera positioning check</h2><p style={{ margin: '6px 0 16px', color: 'var(--text-secondary)' }}>Find a comfortable natural resting position. Perfect posture is not required.</p></div>
        <button onClick={onClose} aria-label="Close camera positioning check">Close</button>
      </header>
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(300px, 1.25fr) minmax(260px, 1fr)', gap: 18 }}>
        <div>
          <CameraPreviewOverlay videoElement={video} diagnosticInfo={diagnosticInfo} overlayData={overlay} adaptiveState={adaptiveState} mode="full" alignmentGuide verticalDiagnostic />
          <p style={{fontSize:12,color:'var(--text-secondary)'}}><span style={{color:'#E76F51'}}>● Amber</span> direct MediaPipe iris-centre landmark · <span style={{color:'#2A9D8F'}}>● Cyan</span> four-point iris-boundary centre. Diagnostic crops are anchored to eye corners so eyelid movement does not move the preview frame.</p>
          {!video && <div style={{ minHeight: 200, display: 'grid', placeItems: 'center' }}>Camera preview unavailable</div>}
          {!diagnosticInfo.actualFps && <button disabled={starting} onClick={async () => { setStarting(true); await onStartCamera(); setStarting(false); }}>{starting ? 'Starting camera…' : 'Start camera'}</button>}
          <p style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Eye level cannot be determined reliably from one webcam image alone: camera height and natural head pitch can look similar. Face detail is a rough low-resolution indicator, not a measured sharpness score. A caregiver can adjust the screen to match your comfortable resting position.</p>
        </div>
        <div style={{ display: 'grid', alignContent: 'start', gap: 10 }}>
          <div aria-live="polite" style={{ borderRadius: 12, padding: 14, background: 'var(--surface-sage)', border: `1px solid ${color(alignment?.tone ?? 'poor')}` }}>
            <strong style={{ display: 'flex', gap: 8, alignItems: 'center', color: color(alignment?.tone ?? 'poor') }}>{alignment?.ready ? <CheckCircle2 size={20} /> : <CircleAlert size={20} />}{alignment?.ready ? 'Ready for calibration' : 'Positioning guidance'}</strong>
            <p style={{ margin: '8px 0 0', color: 'var(--text-primary)' }}>{alignment?.instruction ?? (diagnosticInfo.faceDetected ? 'Checking landmarks…' : 'Keep your face in view, or start the camera.')}</p>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            {metric('Face position', alignment?.faceCenter ? `${Math.round(alignment.faceCenter.x * 100)}% across · ${Math.round(alignment.faceCenter.y * 100)}% down` : 'Not detected', alignment?.faceCenter ? 'good' : 'poor')}
            {metric('Eye midpoint', alignment?.eyeMidpoint ? `${Math.round(alignment.eyeMidpoint.x * 100)}% across · ${Math.round(alignment.eyeMidpoint.y * 100)}% down` : 'Not detected', alignment?.eyeMidpoint ? 'good' : 'poor')}
            {metric('Relative distance', distance, alignment?.relativeDistance === 'comfortable' ? 'good' : 'adjust')}
            {metric('Head pitch · yaw · roll', `${angle(alignment?.pitchDeg ?? null)} · ${angle(alignment?.yawDeg ?? null)} · ${angle(alignment?.rollDeg ?? null)}`)}
            {metric('Eye line', alignment?.eyeLevelDelta == null ? 'Not detected' : Math.abs(alignment.eyeLevelDelta) < .035 ? 'Nearly level' : 'Tilted in frame', alignment?.eyeLevelDelta != null && Math.abs(alignment.eyeLevelDelta) < .035 ? 'good' : 'adjust')}
            {metric('Left eye', alignment?.leftEye === 'good' ? 'Clear' : alignment?.leftEye === 'adjust' ? 'Marginal' : 'Poor', alignment?.leftEye ?? 'poor')}
            {metric('Right eye', alignment?.rightEye === 'good' ? 'Clear' : alignment?.rightEye === 'adjust' ? 'Marginal' : 'Poor', alignment?.rightEye ?? 'poor')}
            {metric('Lighting', alignment?.lighting === 'good' ? 'Suitable' : alignment?.lighting === 'adjust' ? 'Needs adjustment' : 'Checking', alignment?.lighting ?? 'adjust')}
            {metric('Face image detail', alignment?.sharpness === 'good' ? 'Looks clear' : alignment?.sharpness === 'low' ? 'Looks soft' : 'Checking', alignment?.sharpness === 'good' ? 'good' : alignment?.sharpness === 'low' ? 'adjust' : 'adjust')}
            {metric('Tracking stability', alignment?.ready ? 'Stable' : `${Math.min(2, (alignment?.stableForMs ?? 0) / 1000).toFixed(1)} / 2 seconds`, alignment?.ready ? 'good' : 'adjust')}
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}><input type="checkbox" checked={voice} onChange={e => setVoice(e.currentTarget.checked)} /><Volume2 size={17} /> Spoken guidance</label>
          <label style={{ display: 'flex', alignItems: 'start', gap: 8, fontSize: 13 }}><input type="checkbox" checked={override} onChange={e => setOverride(e.currentTarget.checked)} /><span>Continue anyway (manual accessibility override). If eye tracking cannot see both eyes, calibration may still fail its existing checks.</span></label>
          {import.meta.env.DEV && <a href="/?gazeLab&raw&vertical=1" style={{fontWeight:700,color:'var(--primary)'}}>Open isolated five-target vertical iris diagnostic</a>}
          <button type="button" onClick={onContinue} disabled={!alignment?.ready && !override} style={{ minHeight: 48, borderRadius: 10, border: 0, color: 'white', background: 'var(--primary)', fontWeight: 700, opacity: alignment?.ready || override ? 1 : .55 }}>Continue to calibration</button>
        </div>
      </div>
    </section>
  </div>;
};
