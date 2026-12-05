import type { EyeFeatureVector } from '../types/tracking';
import { RidgeRegression } from './RidgeRegression';

export type VerticalFeatures = 'legacy' | 'binocular' | 'eye-width' | 'left' | 'right';

export function verticalInput(kind: VerticalFeatures, v2: number[], raw: EyeFeatureVector): number[] {
  switch (kind) {
    case 'legacy': return v2;
    case 'binocular': return [v2[3], v2[5], v2[7]];
    case 'left': return [v2[3], v2[7]];
    case 'right': return [v2[5], v2[7]];
    case 'eye-width': return [
      (raw.leftIrisY - 0.5) * raw.leftOpenness,
      (raw.rightIrisY - 0.5) * raw.rightOpenness,
      v2[7],
    ];
  }
}

export function fitVertical(
  samples: { group: string; y: number; v2: number[]; raw: EyeFeatureVector }[],
  legacy: { lambda: number; degree: number },
) {
  const groups = new Map<string, typeof samples>();
  for (const sample of samples) {
    const group = groups.get(sample.group) ?? [];
    group.push(sample);
    groups.set(sample.group, group);
  }
  const candidates = [{ kind: 'legacy' as VerticalFeatures, ...legacy }];
  if (groups.size >= 4) for (const kind of ['eye-width', 'binocular', 'left', 'right'] as const) {
    for (const lambda of [0.01, 0.1, 0.5, 2]) candidates.push({ kind, lambda, degree: 1 });
  }

  let best = candidates[0], score = Infinity;
  if (groups.size >= 4) for (const candidate of candidates) {
    const input = (sample: typeof samples[number]) => verticalInput(candidate.kind, sample.v2, sample.raw);
    let error = 0;
    try {
      for (const [id, test] of groups) {
        const train = samples.filter(sample => sample.group !== id);
        const model = new RidgeRegression(candidate.lambda, candidate.degree);
        model.fit(train.map(input), train.map(sample => sample.y));
        const bias = test.reduce((sum, sample) => sum + model.predict(input(sample)) - sample.y, 0) / test.length;
        error += Math.abs(bias);
      }
    } catch {
      continue;
    }
    if (error / groups.size < score - 1e-8) {
      best = candidate;
      score = error / groups.size;
    }
  }
  const model = new RidgeRegression(best.lambda, best.degree);
  const result = model.fit(samples.map(sample => verticalInput(best.kind, sample.v2, sample.raw)), samples.map(sample => sample.y));
  return { model, result, ...best, score: Number.isFinite(score) ? score : undefined };
}
