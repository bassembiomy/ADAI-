import type { DOEModelResult } from './types';

/**
 * Maps a canonical DOE fit result to the shape the App's result panels read. The per-row arrays come from the
 * canonical result (`predictions`, `residuals`), never from `details` fields that do not exist.
 */
export function toLegacyCompatibleResult(
  res: DOEModelResult,
  actuals: number[],
  extras?: { objective?: string; targetValue?: number },
): any {
  const details: any = (res as any).details ?? {};
  const out: any = {
    ...res,
    canonicalResult: res,
    type: res.modelType,
    R2: res.rSquared,
    R2Adj: res.adjustedRSquared,
    F: res.fStatistic,
    P: res.pValue,
    fits: res.predictions,
    residuals: res.residuals,
    actuals,
  };
  if (res.modelType === 'RSM') {
    out.Beta = details.physicalCoefficients;
    out.Beta_coded = details.codedCoefficients;
  } else if (res.modelType === 'GMDH') {
    out.model = details.model;
  } else if (res.modelType === 'Taguchi') {
    out.snRatios = details.snRatios;
    out.factorLevels = details.factorLevels;
    out.grandMean = details.grandMeanY;
    out.objective = extras?.objective;
    out.targetValue = extras?.targetValue;
  }
  return out;
}
