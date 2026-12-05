import { createClient } from '@supabase/supabase-js';
import { comparePersonalModels } from '../src/eyeTracking/PersonalTraining';
import type { EyeCalibrationContext, LabelledSession } from '../src/storage/CalibrationStorage';
import type { CalibrationSample } from '../src/types/tracking';

async function run() {
  const {SUPABASE_URL, SUPABASE_SERVER_KEY, TRAINING_USER_ID: userId, TRAINING_DEVICE_ID: deviceId} = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVER_KEY?.startsWith('sb_secret_') ||
    !userId || !/^[0-9a-f-]{36}$/i.test(userId) || !deviceId || !/^[a-f0-9]{64}$/.test(deviceId)) {
    throw new Error('Missing server credentials or private training scope.');
  }
  const db = createClient(SUPABASE_URL,SUPABASE_SERVER_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
  const ensure = <T>({data,error}: {data:T;error:unknown}) => {
    if (error) throw new Error('Private database request failed.');
    return data;
  };
  const scope = {user_id:userId,device_id:deviceId};
  const device = ensure(await db.from('devices').select('configuration').eq('user_id',userId).eq('id',deviceId).single())!;
  const sessions = ensure(await db.from('calibration_sessions').select('id,calibration,rejections')
    .match({...scope,passed:true,ready:true,feature_version:2}).order('calibrated_at',{ascending:false}).limit(16)) ?? [];
  if (sessions.length < 4) { console.log('Skipped: insufficient accepted sessions.'); return; }
  const recent = ensure(await db.from('training_jobs').select('summary').match({...scope,status:'completed'})
    .order('created_at',{ascending:false}).limit(1))?.[0];
  if (recent?.summary?.latestSession === sessions[0].id) { console.log('Skipped: no new accepted sessions.'); return; }
  const job = ensure(await db.from('training_jobs').insert({...scope,status:'running'}).select('id').single())!;
  try {
    const labelled: LabelledSession[] = [];
    for (const session of sessions) {
      const accepted: { partition: string; sample: CalibrationSample }[] = [];
      for (let from=0;;from+=500) {
        const page = ensure(await db.from('calibration_samples').select('partition,sample')
          .eq('user_id',userId).eq('session_id',session.id).order('partition').order('ordinal').range(from,from+499)) ?? [];
        accepted.push(...page);
        if (page.length < 500) break;
      }
      labelled.push({id:session.id,result:session.calibration,rejections:session.rejections,
        context:{...device.configuration,cameraId:deviceId} as EyeCalibrationContext,
        training:accepted.filter(row=>row.partition==='training').map(row=>row.sample),
        validation:accepted.filter(row=>row.partition==='validation').map(row=>row.sample)});
    }
    const { parameters, ...summary } = comparePersonalModels(labelled);
    ensure(await db.from('personal_models').insert({...scope, status:summary.eligibleForReview ? 'candidate' : 'rejected',
      parameters:summary.eligibleForReview ? parameters : null,metrics:summary}));
    ensure(await db.from('training_jobs').update({status:'completed',summary:{latestSession:sessions[0].id}})
      .match({id:job.id,user_id:userId,device_id:deviceId}));
    console.log('Private comparison recorded. Automatic promotion is disabled.');
  } catch (error) {
    await db.from('training_jobs').update({status:'failed'}).match({id:job.id,user_id:userId,device_id:deviceId});
    throw error;
  }
}

run().catch(()=>{
  console.error('Private training failed. Review configuration and the training job status.');
  process.exitCode=1;
});
