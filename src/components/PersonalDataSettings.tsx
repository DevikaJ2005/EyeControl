import { useEffect, useState } from 'react';
import { CalibrationStorage, eyeCalibrationContext, eyeCalibrationKey, personalDeviceKey } from '../storage/CalibrationStorage';
import type { EyeCalibrationRecord, LabelledSession } from '../storage/CalibrationStorage';
import { backupPersonalSessions, deletePersonalBackup, personalCloud } from '../storage/PersonalCloud';
import { comparePersonalModels } from '../eyeTracking/PersonalTraining';
import type { CalibrationResult } from '../types/tracking';

export function PersonalDataSettings({ cameraId, captureWidth, captureHeight, retain, setRetain }: {
  cameraId: string; captureWidth?: number; captureHeight?: number; retain: boolean; setRetain: (value: boolean)=>void;
}) {
  const [sessions,setSessions] = useState<LabelledSession[]>([]);
  const [history,setHistory] = useState<EyeCalibrationRecord[]>([]);
  const [email,setEmail] = useState('');
  const [signedIn,setSignedIn] = useState(false);
  const [consent,setConsent] = useState(false);
  const [message,setMessage] = useState('');
  const [busy,setBusy] = useState(false);
  const [report,setReport] = useState<ReturnType<typeof comparePersonalModels>>();
  const context = {...eyeCalibrationContext(cameraId),captureWidth,captureHeight};
  const profileKey = eyeCalibrationKey(context);
  const trainingKey = personalDeviceKey(context);
  const compatible = sessions.filter(session=>personalDeviceKey(session.context)===trainingKey);
  const compatibleHistory = history.filter(record=>record.result.passed && eyeCalibrationKey(record.context)===profileKey);
  const [current,setCurrent] = useState<CalibrationResult | null>(null);
  const prior = compatibleHistory.find(record=>current && record.result.calibratedAt < current.calibratedAt);

  useEffect(()=>{
    let live = true;
    void CalibrationStorage.loadEyeCalibration(context).then(result=>{if(live) setCurrent(result);});
    void CalibrationStorage.loadPersonalComparison(trainingKey).then(value=>{
      if(live) setReport(value as ReturnType<typeof comparePersonalModels> | undefined);
    }).catch(()=>{});
    return ()=>{live=false;};
  },[profileKey,trainingKey]);

  useEffect(()=>{
    void CalibrationStorage.loadLabelledSessions().then(setSessions,()=>setMessage('Could not read retained samples.'));
    void CalibrationStorage.loadEyeCalibrationHistory().then(setHistory,()=>setMessage('Could not read calibration history.'));
    const subscription = personalCloud?.auth.onAuthStateChange((_, session)=>{
      setSignedIn(!!session);
      setConsent(false);
    }).data.subscription;
    return ()=>subscription?.unsubscribe();
  },[]);

  async function run(operation: ()=>Promise<string>) {
    setBusy(true);
    try { setMessage(await operation()); }
    catch (error) { setMessage(error instanceof Error ? error.message : 'The operation failed.'); }
    finally { setBusy(false); }
  }

  function exportLocal() {
    const url = URL.createObjectURL(new Blob([JSON.stringify({sessions,history,report},null,2)],{type:'application/json'}));
    const link = Object.assign(document.createElement('a'),{href:url,download:'eyecontrol-personal-data.json'});
    link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }

  return <section style={{display:'grid',gap:8}}>
    <h3>Personal calibration data</h3>
    <label><input type="checkbox" checked={retain} onChange={event=>setRetain(event.target.checked)}/> Retain numerical samples from future successful calibrations</label>
    <p>Includes labelled iris and head-pose features. Webcam images and video are excluded.</p>
    <p>Current profile {cameraId ? 'camera identified' : 'camera unavailable'} · {window.innerWidth} × {window.innerHeight} viewport
      {cameraId && captureWidth && captureHeight ? ` · ${captureWidth} × ${captureHeight} capture` : ''}
      <br/>Active calibration version {current?.calibratedAt ?? 'unavailable'}
      <br/>Compatible retained sessions {compatible.length} · training samples {compatible.reduce((sum,item)=>sum+item.training.length,0)}
      <br/>Current validation {current ? `${current.overallAccuracyPercentage}% targets hit, ${current.meanValidationPixelError} px mean error` : 'unavailable'}</p>
    <button type="button" disabled title="Paused during gaze regression recovery" onClick={()=>void run(async()=>{
      await new Promise(resolve=>setTimeout(resolve,0));
      const next = comparePersonalModels(compatible);
      await CalibrationStorage.savePersonalComparison(trainingKey,next);
      setReport(next);
      return next.eligibleForReview ? 'Candidate met the offline review criteria. Current calibration is still active.'
        : 'Candidate did not meet the offline review criteria.';
    })}>Personal model training paused</button>
    {report && <p>Compared {new Date(report.createdAt).toLocaleString()} · {report.candidate}<br/>
      Held-out median {Math.round(report.current.median)} → {Math.round(report.proposed.median)} px ·
      P90 {Math.round(report.current.p90)} → {Math.round(report.proposed.p90)} px</p>}
    <button type="button" onClick={exportLocal}>Export personal data</button>
    <button type="button" disabled={busy || !prior} onClick={()=>void run(async()=>{
      if (!prior) return 'Previous calibration unavailable.';
      if (!window.confirm('Restore the previous compatible calibration and reload EyeControl?')) return 'Restore cancelled.';
      await CalibrationStorage.saveEyeCalibration(prior.result,prior.context);
      window.location.reload();
      return 'Calibration restored.';
    })}>Restore previous calibration</button>
    {personalCloud ? signedIn ? <>
      <label><input type="checkbox" checked={consent} onChange={event=>setConsent(event.target.checked)}/>
        Back up retained numerical calibration data to this signed-in account</label>
      <button type="button" disabled={!consent||busy} onClick={()=>void run(async()=>`Backed up ${await backupPersonalSessions(sessions)} sessions.`)}>Back up calibration history</button>
      <button type="button" disabled={busy} onClick={()=>void run(async()=>{
        if (!window.confirm('Permanently delete the signed-in account’s EyeControl backup?')) return 'Cloud deletion cancelled.';
        await deletePersonalBackup();
        return 'Cloud backup deleted.';
      })}>Delete cloud backup</button>
      <button type="button" onClick={()=>void run(async()=>{
        const response=await personalCloud?.auth.signOut();
        if (!response || response.error) throw new Error('Could not sign out.');
        return 'Signed out.';
      })}>Sign out</button>
    </> : <>
      <label>Email <input value={email} type="email" onChange={event=>setEmail(event.target.value)} /></label>
      <button type="button" disabled={busy||!email.trim()} onClick={()=>void run(async()=>{
        const response=await personalCloud?.auth.signInWithOtp({email:email.trim(),
          options:{emailRedirectTo:window.location.origin}});
        if (!response || response.error) throw new Error('Could not start sign-in. Check the email address and Supabase settings.');
        return 'Check your email for the EyeControl sign-in link.';
      })}>Send sign-in link</button>
    </> : <p>Cloud backup is unavailable until Supabase is configured. Local storage is active.</p>}
    {message && <p role="status">{message}</p>}
  </section>;
}
