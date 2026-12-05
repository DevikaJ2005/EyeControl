import { createClient } from '@supabase/supabase-js';
import { CalibrationStorage, personalDeviceKey } from './CalibrationStorage';
import type { LabelledSession } from './CalibrationStorage';

const url = import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
function createPersonalCloud() {
  try {
    return url && key?.startsWith('sb_publishable_') ? createClient(url, key) : null;
  } catch {
    return null;
  }
}
export const personalCloud = createPersonalCloud();

async function digest(text: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), byte=>byte.toString(16).padStart(2,'0')).join('');
}

export async function backupPersonalSessions(sessions: readonly LabelledSession[]): Promise<number> {
  const cloud = personalCloud;
  if (!cloud) throw new Error('Supabase is not configured.');
  const {data, error} = await cloud.auth.getUser();
  if (error || !data.user) throw new Error('Sign in before backing up calibration data.');
  const user_id = data.user.id;
  const boundAccount = localStorage.getItem('eyecontrol_calibration_backup_account');
  if (boundAccount && boundAccount !== user_id) throw new Error('This browser’s calibration history is linked to a different account.');
  localStorage.setItem('eyecontrol_calibration_backup_account', user_id);
  const check = (response: {error: unknown}) => {
    if (response.error) throw new Error('Backup stopped. Local data is safe. Retry to continue.');
  };
  check(await cloud.from('profiles').upsert({user_id}, {onConflict:'user_id'}));
  for (const session of sessions) {
    const id = await digest(session.id);
    const device_id = await digest(personalDeviceKey(session.context));
    const {cameraId: _, ...device} = session.context;
    check(await cloud.from('devices').upsert({user_id,id:device_id,configuration:device},{onConflict:'user_id,id'}));
    check(await cloud.from('calibration_sessions').upsert({user_id,id,device_id,feature_version:session.result.featureVersion,
      calibrated_at:session.result.calibratedAt,passed:session.result.passed,calibration:session.result,rejections:session.rejections},
    {onConflict:'user_id,id',ignoreDuplicates:true}));
    const training = session.training.map((sample,ordinal)=>({user_id,session_id:id,ordinal,partition:'training',sample}));
    const validation = session.validation.map((sample,ordinal)=>({user_id,session_id:id,ordinal,partition:'validation',sample}));
    check(await cloud.from('calibration_samples').upsert([...training,...validation],
      {onConflict:'user_id,session_id,partition,ordinal'}));
    check(await cloud.from('validation_results').upsert({user_id,session_id:id,metrics:session.result.targetMetrics},
      {onConflict:'user_id,session_id'}));
    check(await cloud.from('calibration_sessions').update({ready:true}).eq('user_id',user_id).eq('id',id));
  }
  const prefs = await CalibrationStorage.loadSettings();
  if (prefs) {
    const {dwellDurationMs,blinkDurationMs,selectionMethod,textSize} = prefs;
    check(await cloud.from('user_preferences').upsert({user_id,preferences:{dwellDurationMs,blinkDurationMs,selectionMethod,textSize}},
      {onConflict:'user_id'}));
  }
  return sessions.length;
}

export async function deletePersonalBackup(): Promise<void> {
  if (!personalCloud) throw new Error('Supabase is not configured.');
  const {data} = await personalCloud.auth.getUser();
  if (!data.user) throw new Error('Sign in before deleting this account’s backup.');
  const {error} = await personalCloud.from('profiles').delete().eq('user_id',data.user.id);
  if (error) throw new Error('Cloud deletion failed.');
}
