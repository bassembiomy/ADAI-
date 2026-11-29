import { fitRSM, fitGMDH, fitTaguchi } from './statistics';
import { evaluateDOEModelDetailed } from './modelEvaluator';
import { resolveDOEDeploymentModel } from './integration';
import type {
  DOEWorkerRequest,
  DOEWorkerResponse,
  SurfaceComputeRequest,
  SurfaceComputeResult,
} from './doeWorkerProtocol';

const cancelledRequestIds = new Set<number>();

/**
 * Shared surface evaluator (worker and PlotlyPlots main-thread fallback). Evaluates the canonical deployment with
 * evaluateDOEModelDetailed; NaN on any failure. An unplotted factor without a finite hold value is held at the
 * midpoint of its data column (spec section 5).
 */
export function createSurfaceZEvaluator(
  results: any,
  data: number[][],
  headers: string[],
  factors: { x: number; y: number },
  holdValues: number[],
): (x: number, y: number) => number {
  const k = headers.length - 1;
  let deployment: any = results?.deployment ?? results?.canonicalResult?.deployment ?? null;
  // The live predict is allowed only when there is no payload at all (resolver gives exactly MISSING_DEPLOYMENT_MODEL).
  let noPayload = false;
  if (!deployment && results && typeof results === 'object') {
    const resolved = resolveDOEDeploymentModel(results);
    if ('deployment' in resolved) deployment = resolved.deployment;
    else noPayload = resolved.diagnostics.length === 1 && resolved.diagnostics[0].code === 'MISSING_DEPLOYMENT_MODEL';
  }
  // A live GMDH model with a callable predict (main-thread results only) is used when no payload exists.
  const livePredict: ((x: number[]) => number) | null =
    !deployment && noPayload && typeof (results?.details?.model ?? results?.model)?.predict === 'function'
      ? (results.details?.model ?? results.model).predict.bind(results.details?.model ?? results.model)
      : null;
  if (!deployment && !livePredict) return () => NaN;

  const base: number[] = [];
  for (let f = 0; f < k; f++) {
    const hv = holdValues?.[f];
    if (typeof hv === 'number' && Number.isFinite(hv)) {
      base.push(hv);
      continue;
    }
    let lo = Infinity;
    let hi = -Infinity;
    for (const row of data) {
      const v = row?.[f];
      if (typeof v === 'number' && Number.isFinite(v)) {
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    }
    base.push(Number.isFinite(lo) ? (lo + hi) / 2 : NaN);
  }

  return (x: number, y: number) => {
    const cur = base.slice();
    cur[factors.x] = x;
    cur[factors.y] = y;
    if (livePredict) {
      try {
        const p = livePredict(cur);
        return Number.isFinite(p) ? p : NaN;
      } catch {
        return NaN;
      }
    }
    const r = evaluateDOEModelDetailed(deployment, cur);
    return r.success && Number.isFinite(r.value) ? r.value : NaN;
  };
}

export function evaluateSurfaceGrid(
  req: SurfaceComputeRequest,
  onProgress?: (progress: number) => void,
  checkCancelled?: () => boolean,
): SurfaceComputeResult {
  const {
    data,
    results,
    factors,
    headers,
    holdValues,
    gridRes = 40,
  } = req;

  const idxX = factors.x;
  const idxY = factors.y;

  const xVals = data.map((r) => r[idxX] ?? 0);
  const yVals = data.map((r) => r[idxY] ?? 0);
  let minX = Math.min(...xVals);
  let maxX = Math.max(...xVals);
  let minY = Math.min(...yVals);
  let maxY = Math.max(...yVals);

  if (minX === maxX) {
    minX -= 1;
    maxX += 1;
  }
  if (minY === maxY) {
    minY -= 1;
    maxY += 1;
  }

  const stepX = (maxX - minX) / gridRes;
  const stepY = (maxY - minY) / gridRes;
  const xRange = Array.from({ length: gridRes + 1 }, (_, i) => minX + i * stepX);
  const yRange = Array.from({ length: gridRes + 1 }, (_, i) => minY + i * stepY);

  const zGrid: number[][] = [];
  const evalZ = createSurfaceZEvaluator(results, data, headers, factors, holdValues);

  for (let j = 0; j < yRange.length; j++) {
    if (checkCancelled && checkCancelled()) {
      throw new Error('Surface computation cancelled');
    }

    const rowZ: number[] = [];
    for (let i = 0; i < xRange.length; i++) {
      rowZ.push(evalZ(xRange[i], yRange[j]));
    }
    zGrid.push(rowZ);

    if (onProgress && j % 5 === 0) {
      onProgress((j + 1) / yRange.length);
    }
  }

  if (onProgress) {
    onProgress(1.0);
  }

  return { xRange, yRange, zGrid };
}

function sanitizeGmdhModel(result: any) {
  if (result?.modelType === 'GMDH' && result.details?.model) {
    const rawModel = result.details.model;
    result.details.model = {
      layers: rawModel.layers ? JSON.parse(JSON.stringify(rawModel.layers)) : [],
      config: rawModel.config ? JSON.parse(JSON.stringify(rawModel.config)) : {},
      inputNames: rawModel.inputNames ? [...rawModel.inputNames] : [],
    };
  }
  return result;
}

export async function handleDOEWorkerMessage(
  request: DOEWorkerRequest,
  postProgress?: (progress: number) => void,
): Promise<DOEWorkerResponse> {
  const { requestId, taskType, payload } = request;

  if (taskType === 'cancel') {
    const targetId = payload?.targetRequestId ?? requestId;
    cancelledRequestIds.add(targetId);
    return {
      requestId,
      taskType: 'cancel',
      ok: true,
      result: { cancelledId: targetId },
    };
  }

  if (cancelledRequestIds.has(requestId)) {
    cancelledRequestIds.delete(requestId);
    throw new Error(`Request ${requestId} was cancelled`);
  }

  try {
    let result: any;
    switch (taskType) {
      case 'fitRSM':
        result = fitRSM(payload.input);
        break;
      case 'fitGMDH':
        result = sanitizeGmdhModel(fitGMDH(payload.input, payload.options));
        break;
      case 'fitTaguchi':
        result = fitTaguchi(payload.input, payload.options);
        break;
      case 'computeSurface':
        result = evaluateSurfaceGrid(
          payload,
          postProgress,
          () => cancelledRequestIds.has(requestId),
        );
        break;
      default:
        throw new Error(`Unknown task type: ${taskType}`);
    }

    if (cancelledRequestIds.has(requestId)) {
      cancelledRequestIds.delete(requestId);
      throw new Error(`Request ${requestId} was cancelled`);
    }

    return {
      requestId,
      taskType,
      ok: true,
      result,
    };
  } catch (error: any) {
    if (cancelledRequestIds.has(requestId)) {
      cancelledRequestIds.delete(requestId);
    }
    throw error;
  }
}

// In Worker runtime, register message listener
if (typeof self !== 'undefined' && typeof (self as any).postMessage === 'function' && typeof window === 'undefined') {
  self.onmessage = async (event: MessageEvent<DOEWorkerRequest>) => {
    const request = event.data;
    if (!request || typeof request.requestId !== 'number') return;

    try {
      const response = await handleDOEWorkerMessage(request, (progress) => {
        (self as any).postMessage({
          requestId: request.requestId,
          taskType: request.taskType,
          ok: true,
          progress,
        });
      });
      (self as any).postMessage(response);
    } catch (err: any) {
      (self as any).postMessage({
        requestId: request.requestId,
        taskType: request.taskType,
        ok: false,
        error: {
          message: err?.message || 'DOE Worker computation error',
          stack: err?.stack,
        },
      });
    }
  };
}
