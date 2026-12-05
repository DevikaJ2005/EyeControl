import { GazeModel } from './GazeModel';
import type { LabelledSession } from '../storage/CalibrationStorage';
import type { CalibrationSample } from '../types/tracking';
import { GAZE_FEATURE_VERSION } from '../vision/FeatureSchema';

function percentile(values: number[], p: number) {
  return values.slice().sort((a,b)=>a-b)[Math.ceil(values.length*p)-1];
}

function balancedRows(session: LabelledSession, budget: number) {
  const groups = new Map<string, CalibrationSample[]>();
  for (const sample of session.training) {
    const group = groups.get(sample.target.id) ?? [];
    group.push(sample);
    groups.set(sample.target.id, group);
  }
  if (groups.size < 4) throw new Error('A training session is missing labelled targets.');
  return [...groups.values()].flatMap(group => {
    const count = Math.min(group.length,Math.max(1,Math.floor(budget/groups.size)));
    return Array.from({length:count},(_, i)=>group[Math.floor(i*group.length/count)]);
  });
}

function measure(model: GazeModel, session: LabelledSession) {
  const samples = session.validation;
  const predicted = samples.map(row=>model.predictRaw(row.rawFeatureVector).pixel);
  const errors = samples.map((row,i)=>({
    x:Math.abs(predicted[i].x-row.target.x),
    y:Math.abs(predicted[i].y-row.target.y),
  }));
  const inBounds = predicted.filter(point => point.x >= 0 && point.y >= 0 &&
    point.x <= session.context.viewportWidth && point.y <= session.context.viewportHeight).length;
  const steps = predicted.flatMap((point,i)=>i>0 && samples[i].target.id === samples[i-1].target.id
    ? [Math.hypot(point.x-predicted[i-1].x,point.y-predicted[i-1].y)] : []);
  const pairs = samples.map((row,i)=>({row,point:predicted[i]}));
  const axisOrder = (axis: 'x'|'y') => {
    const midpoint = (axis === 'x' ? session.context.viewportWidth : session.context.viewportHeight)/2;
    const low = pairs.filter(item=>item.row.target[axis]<midpoint);
    const high = pairs.filter(item=>item.row.target[axis]>midpoint);
    if (!low.length || !high.length) return null;
    return percentile(low.map(item=>item.point[axis]),.5) < percentile(high.map(item=>item.point[axis]),.5);
  };
  const radius = Math.min(session.context.viewportWidth,session.context.viewportHeight)*0.18;
  const targets = [...new Set(samples.map(sample=>sample.target.id))];
  const hits = targets.filter(id=>{
    const rows = pairs.filter(item=>item.row.target.id === id);
    const dx = rows.reduce((sum,item)=>sum+item.point.x-item.row.target.x,0)/rows.length;
    const dy = rows.reduce((sum,item)=>sum+item.point.y-item.row.target.y,0)/rows.length;
    return Math.hypot(dx,dy) <= radius;
  }).length;
  const distances = errors.map(error=>Math.hypot(error.x,error.y));
  return { median:percentile(distances,.5), p90:percentile(distances,.9),
    x:percentile(errors.map(error=>error.x),.5), y:percentile(errors.map(error=>error.y),.5),
    directionalX:axisOrder('x'),directionalY:axisOrder('y'), inBoundsRate:inBounds/samples.length,
    targetsHit:hits, targets:targets.length, jitter:steps.length ? percentile(steps,.5) : null };
}

export function comparePersonalModels(sessions: readonly LabelledSession[]) {
  const eligible = sessions.filter(session=>session.result.passed && session.result.featureVersion === GAZE_FEATURE_VERSION &&
    session.validation.length >= 8 && session.training.length >= 9)
    .sort((a,b)=>a.result.calibratedAt.localeCompare(b.result.calibratedAt));
  if (eligible.length < 4) throw new Error('Collect four compatible successful sessions with numerical sample retention enabled.');
  const training = eligible.slice(0,-2);
  const latest = training[training.length-1];
  const development = eligible[eligible.length-2];
  const test = eligible[eligible.length-1];
  const context = JSON.stringify(test.context);
  if (eligible.some(session=>JSON.stringify(session.context) !== context)) {
    throw new Error('The comparison requires one compatible camera and display configuration.');
  }
  function fit(label: string, rows: CalibrationSample[]) {
    const model = new GazeModel();
    model.setCentralBaseline(latest.result.centralBaseline ?? null);
    const result = model.train(rows, development.validation, test.context.viewportWidth, test.context.viewportHeight);
    return {label, model, result, development:measure(model,development)};
  }
  const baseline = new GazeModel();
  if (!baseline.deserialize(latest.result)) throw new Error('The most recent training calibration is incompatible.');
  const candidates = [
    fit('Balanced sessions',training.flatMap(session=>balancedRows(session,72))),
    fit('Validation-quality weighted',training.flatMap(session=>balancedRows(session,
      Math.round(72*(0.5+session.result.overallAccuracyPercentage/200))))),
    fit('Recency weighted',training.flatMap((session,i)=>balancedRows(session,Math.round(36+36*i/(training.length-1))))),
  ];
  const candidate = [...candidates].sort((a,b)=>a.development.median-b.development.median)[0];
  const current = measure(baseline,test);
  const proposed = measure(candidate.model,test);
  const eligibleForReview = candidate.result.passed && proposed.median < current.median && proposed.p90 <= current.p90 &&
    proposed.x <= current.x+3 && proposed.y <= current.y+3 &&
    proposed.directionalX === true && proposed.directionalY === true &&
    proposed.targetsHit >= current.targetsHit && proposed.inBoundsRate >= current.inBoundsRate &&
    (current.jitter === null || (proposed.jitter !== null && proposed.jitter <= current.jitter+3));
  return {createdAt:new Date().toISOString(), trainedThrough:latest.result.calibratedAt,
    testSession:test.id, candidate:candidate.label, current, proposed, eligibleForReview, parameters:candidate.result,
    development:candidates.map(({label,development})=>({label,...development})),
  };
}
