import * as math from 'mathjs';
import type {
  DOEModelResult,
  DOEDeploymentModel,
  DOEDiagnostic,
  XBridgesDOENode,
  VLabDOENode,
  BlockExportResult,
  DOEModelType
} from './types';

/**
 * Validates a DOEModelResult or DOEDeploymentModel to ensure it conforms to canonical standards.
 */
export function validateDOEModelResult(
  result: Partial<DOEModelResult> | Partial<DOEDeploymentModel>
): DOEDiagnostic[] {
  const diagnostics: DOEDiagnostic[] = [];

  if (!result || typeof result !== 'object') {
    return [{
      code: 'MISSING_MODEL_PAYLOAD',
      severity: 'error',
      message: 'DOE model payload is missing or not an object.'
    }];
  }

  const modelType = ((result as any).modelType || (result as any).type) as DOEModelType;
  if (!modelType || !['RSM', 'GMDH', 'Taguchi'].includes(modelType)) {
    diagnostics.push({
      code: 'UNSUPPORTED_MODEL_TYPE',
      severity: 'error',
      message: `Model type "${modelType}" is not supported. Supported types: RSM, GMDH, Taguchi.`
    });
  }

  const factorNames = (result as any).factorNames
    || (result as any).factorOrder
    || ((result as any).deployment && (result as any).deployment.factorOrder)
    || (Array.isArray((result as any).headers) ? (result as any).headers.slice(0, -1) : undefined);
  if (!factorNames || !Array.isArray(factorNames) || factorNames.length === 0) {
    diagnostics.push({
      code: 'MISSING_FACTORS',
      severity: 'error',
      message: 'Model is missing input factor definitions.'
    });
  } else {
    // Check for duplicate factors
    const seen = new Set<string>();
    for (const factor of factorNames) {
      if (seen.has(factor)) {
        diagnostics.push({
          code: 'DUPLICATE_FACTORS',
          severity: 'error',
          factor,
          message: `Duplicate factor name detected: "${factor}".`
        });
      }
      seen.add(factor);
    }
  }

  const responseName = (result as any).responseName
    || ((result as any).deployment && (result as any).deployment.responseName)
    || (Array.isArray((result as any).headers) ? (result as any).headers[(result as any).headers.length - 1] : undefined);
  if (!responseName || typeof responseName !== 'string' || responseName.trim() === '') {
    diagnostics.push({
      code: 'MISSING_RESPONSE',
      severity: 'error',
      message: 'Model is missing a valid response output name.'
    });
  }

  // Validate deployment payload if present
  const deployment: Partial<DOEDeploymentModel> | undefined =
    (result as any).deployment || (('schemaVersion' in result) ? (result as any) : undefined);

  if (deployment) {
    if (deployment.schemaVersion !== 1) {
      diagnostics.push({
        code: 'INVALID_SCHEMA_VERSION',
        severity: 'error',
        message: `Expected deployment schemaVersion 1, received ${deployment.schemaVersion}.`
      });
    }

    const factorCount = factorNames ? factorNames.length : (deployment.factorOrder?.length || 0);

    if (modelType === 'RSM') {
      if (!deployment.rsm) {
        diagnostics.push({
          code: 'MISSING_RSM_PAYLOAD',
          severity: 'error',
          message: 'RSM model is missing rsm deployment coefficients payload.'
        });
      } else {
        if (!Number.isFinite(deployment.rsm.intercept)) {
          diagnostics.push({
            code: 'NON_FINITE_COEFFICIENT',
            severity: 'error',
            message: 'RSM intercept is not a finite number.'
          });
        }
        if (!Array.isArray(deployment.rsm.terms)) {
          diagnostics.push({
            code: 'MISSING_RSM_PAYLOAD',
            severity: 'error',
            message: 'RSM model is missing the rsm.terms array.'
          });
        }
        for (const term of Array.isArray(deployment.rsm.terms) ? deployment.rsm.terms : []) {
          if (!term || typeof term !== 'object') {
            diagnostics.push({
              code: 'MALFORMED_TERM_PAYLOAD',
              severity: 'error',
              message: 'RSM term is not an object.'
            });
            continue;
          }
          if (!Number.isFinite(term.coeff)) {
            diagnostics.push({
              code: 'NON_FINITE_COEFFICIENT',
              severity: 'error',
              message: `RSM term coefficient for "${term.name}" is not a finite number.`
            });
          }
          if (!Array.isArray(term.factors) || !Array.isArray(term.powers)) {
            diagnostics.push({
              code: 'MALFORMED_TERM_PAYLOAD',
              severity: 'error',
              message: `RSM term "${term.name}" has invalid factors or powers array.`
            });
          } else {
            if (term.factors.length !== term.powers.length) {
              diagnostics.push({
                code: 'TERM_LENGTH_MISMATCH',
                severity: 'error',
                message: `RSM term "${term.name}" has factors length ${term.factors.length} != powers length ${term.powers.length}.`
              });
            }
            for (const fIdx of term.factors) {
              if (!Number.isInteger(fIdx) || fIdx < 0 || fIdx >= factorCount) {
                diagnostics.push({
                  code: 'INVALID_FACTOR_INDEX',
                  severity: 'error',
                  message: `RSM term "${term.name}" references invalid factor index ${fIdx} (valid: 0 to ${factorCount - 1}).`
                });
              }
            }
            for (const pwr of term.powers) {
              if (!Number.isInteger(pwr) || pwr < 1) {
                diagnostics.push({
                  code: 'INVALID_TERM_POWER',
                  severity: 'error',
                  message: `RSM term "${term.name}" references non-positive integer power ${pwr}.`
                });
              }
            }
          }
        }
      }
    } else if (modelType === 'GMDH') {
      if (!deployment.gmdh || !Array.isArray(deployment.gmdh.layers) || deployment.gmdh.layers.length === 0) {
        diagnostics.push({
          code: 'MISSING_GMDH_PAYLOAD',
          severity: 'error',
          message: 'GMDH model is missing layers payload.'
        });
      } else {
        const polyOrder = deployment.gmdh.polyOrder as unknown;
        const orderOk = polyOrder === 2 || polyOrder === 3;
        if (!orderOk) {
          diagnostics.push({
            code: 'INVALID_POLY_ORDER',
            severity: 'error',
            message: `GMDH polyOrder must be the number 2 or 3, received ${String(polyOrder)}.`
          });
        }
        let prevWidth = factorCount;
        for (let l = 0; l < deployment.gmdh.layers.length; l++) {
          const layer = deployment.gmdh.layers[l];
          if (!Array.isArray(layer) || layer.length === 0) {
            diagnostics.push({
              code: 'EMPTY_GMDH_LAYER',
              severity: 'error',
              message: `GMDH layer ${l} has no neurons.`
            });
            continue;
          }
          for (let n = 0; n < layer.length; n++) {
            const neuron = layer[n];
            if (!neuron || !Array.isArray(neuron.inputs) || neuron.inputs.length !== 2) {
              diagnostics.push({
                code: 'INVALID_NEURON_STRUCTURE',
                severity: 'error',
                message: `GMDH layer ${l} neuron ${n} must have exactly 2 input indices.`
              });
            } else {
              for (const inp of neuron.inputs) {
                if (!Number.isInteger(inp) || inp < 0 || inp >= prevWidth) {
                  diagnostics.push({
                    code: 'INVALID_NEURON_INPUT',
                    severity: 'error',
                    message: `GMDH layer ${l} neuron ${n} input index ${inp} out of range (0 to ${prevWidth - 1}).`
                  });
                }
              }
            }
            const coeffs = neuron ? neuron.coeffs : undefined;
            if (orderOk) {
              const expected = polyOrder === 3 ? 10 : 6;
              if (!Array.isArray(coeffs) || coeffs.length !== expected) {
                diagnostics.push({
                  code: 'INVALID_COEFFICIENT_COUNT',
                  severity: 'error',
                  message: `GMDH layer ${l} neuron ${n} must have exactly ${expected} coefficients for polyOrder ${polyOrder}.`
                });
              }
            }
            for (const c of Array.isArray(coeffs) ? coeffs : []) {
              if (typeof c !== 'number' || !Number.isFinite(c)) {
                diagnostics.push({
                  code: 'NON_FINITE_COEFFICIENT',
                  severity: 'error',
                  message: `GMDH layer ${l} neuron ${n} has non-finite coefficient: ${c}.`
                });
              }
            }
          }
          prevWidth = layer.length;
        }
      }
    } else if (modelType === 'Taguchi') {
      if (!deployment.taguchi) {
        diagnostics.push({
          code: 'MISSING_TAGUCHI_PAYLOAD',
          severity: 'error',
          message: 'Taguchi model is missing taguchi deployment payload.'
        });
      } else {
        if (!Number.isFinite(deployment.taguchi.grandMean)) {
          diagnostics.push({
            code: 'NON_FINITE_COEFFICIENT',
            severity: 'error',
            message: 'Taguchi grand mean is not a finite number.'
          });
        }
        if (!Array.isArray(deployment.taguchi.factorLevels) || deployment.taguchi.factorLevels.length !== factorCount) {
          diagnostics.push({
            code: 'FACTOR_LEVEL_COUNT_MISMATCH',
            severity: 'error',
            message: `Taguchi factor level count (${deployment.taguchi.factorLevels?.length ?? 0}) does not match factor count (${factorCount}).`
          });
        } else {
          const order: unknown[] = Array.isArray(deployment.factorOrder) ? deployment.factorOrder : factorNames;
          deployment.taguchi.factorLevels.forEach((fl, idx) => {
            if (!fl || fl.factorName !== order[idx]) {
              diagnostics.push({
                code: 'FACTOR_NAME_MISMATCH',
                severity: 'error',
                factor: fl?.factorName,
                message: `Taguchi factorLevels[${idx}] is named "${fl?.factorName}" but the factor at that position is "${String(order[idx])}".`
              });
            }
          });
          for (const fl of deployment.taguchi.factorLevels) {
            if (!fl) continue;
            if (!fl.levels || !Array.isArray(fl.levels) || fl.levels.length === 0) {
              diagnostics.push({
                code: 'EMPTY_FACTOR_LEVELS',
                severity: 'error',
                factor: fl.factorName,
                message: `Taguchi factor "${fl.factorName}" has no level response data.`
              });
            } else {
              const seenLevels = new Set<number>();
              for (const lvl of fl.levels) {
                if (lvl && Number.isFinite(lvl.level)) {
                  if (seenLevels.has(lvl.level)) {
                    diagnostics.push({
                      code: 'DUPLICATE_FACTOR_LEVEL',
                      severity: 'error',
                      factor: fl.factorName,
                      message: `Taguchi factor "${fl.factorName}" has duplicate level value ${lvl.level}.`
                    });
                  }
                  seenLevels.add(lvl.level);
                }
                const snr = lvl ? (lvl as any).snr : undefined;
                if (snr !== undefined && snr !== null && (typeof snr !== 'number' || !Number.isFinite(snr))) {
                  diagnostics.push({
                    code: 'NON_FINITE_LEVEL_STATISTIC',
                    severity: 'error',
                    factor: fl.factorName,
                    message: `Taguchi factor "${fl.factorName}" level has a non-finite snr (${snr}).`
                  });
                }
                if (!lvl || !Number.isFinite(lvl.level) || !Number.isFinite(lvl.meanY)) {
                  diagnostics.push({
                    code: 'NON_FINITE_LEVEL_STATISTIC',
                    severity: 'error',
                    factor: fl.factorName,
                    message: `Taguchi factor "${fl.factorName}" level has non-finite values (level=${lvl?.level}, meanY=${lvl?.meanY}).`
                  });
                }
              }
            }
          }
        }
      }
    }
  }

  return diagnostics;
}

/**
 * Extracts or builds a DOEDeploymentModel from DOEModelResult or DOEDeploymentModel.
 */
export function resolveDOEDeploymentModel(
  input: DOEModelResult | DOEDeploymentModel
): { deployment: DOEDeploymentModel } | { diagnostics: DOEDiagnostic[] } {
  const built = buildDeploymentModel(input);
  if (!built) {
    return {
      diagnostics: [
        {
          code: 'MISSING_DEPLOYMENT_MODEL',
          severity: 'error',
          message: 'DOE result does not have a structured DOEDeploymentModel.'
        }
      ]
    };
  }
  if ('diagnostics' in built) return built;
  const diagnostics = validateDOEModelResult(built.deployment);
  if (diagnostics.some(d => d.severity === 'error')) return { diagnostics };
  return built;
}

function buildDeploymentModel(
  input: DOEModelResult | DOEDeploymentModel
): { deployment: DOEDeploymentModel } | { diagnostics: DOEDiagnostic[] } | null {
  if (!input || typeof input !== 'object') return null;
  if ('schemaVersion' in input && input.schemaVersion === 1) {
    return { deployment: input };
  }
  if ('deployment' in input && input.deployment) {
    return { deployment: input.deployment };
  }
  if ('canonicalResult' in (input as any) && (input as any).canonicalResult?.deployment) {
    return { deployment: (input as any).canonicalResult.deployment };
  }
  // Synthesize deployment from legacy result if possible
  const raw = input as any;
  const mType = (raw.modelType || raw.type) as DOEModelType;
  const factorOrder: string[] = raw.factorNames || (Array.isArray(raw.headers) ? raw.headers.slice(0, -1) : []);
  const responseName: string = raw.responseName || (Array.isArray(raw.headers) ? raw.headers[raw.headers.length - 1] : 'Y');

  // Real training row count from whichever per-row array the legacy result carries; 0 = unknown.
  const rowSource = [raw.actuals, raw.predictions, raw.residuals, raw.details?.actuals, raw.details?.predictions, raw.details?.residuals, raw.data, raw.rows]
    .find(a => Array.isArray(a) && a.length > 0);
  const trainingRowCount: number = rowSource ? rowSource.length : 0;
  // Only carry metrics that actually exist; never fabricate R² = 0.
  const finiteOrUndef = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  const rSq = finiteOrUndef(raw.rSquared) ?? finiteOrUndef(raw.R2) ?? finiteOrUndef(raw.details?.rSquared) ?? finiteOrUndef(raw.details?.R2);
  const adjRSq = finiteOrUndef(raw.adjustedRSquared) ?? finiteOrUndef(raw.R2Adj) ?? finiteOrUndef(raw.details?.adjustedRSquared) ?? finiteOrUndef(raw.details?.R2Adj);
  const legacyMetrics: { rSquared?: number; adjustedRSquared?: number } = {};
  if (rSq !== undefined) legacyMetrics.rSquared = rSq;
  if (adjRSq !== undefined) legacyMetrics.adjustedRSquared = adjRSq;

  if (mType === 'RSM') {
    const beta = raw.Beta || raw.details?.Beta || raw.details?.physicalCoefficients;
    if (Array.isArray(beta) && beta.length > 0) {
      const k = factorOrder.length || 1;
      const expected = 1 + 2 * k + (k * (k - 1)) / 2;
      if (beta.length !== expected) {
        return {
          diagnostics: [{
            code: 'INVALID_COEFFICIENT_COUNT',
            severity: 'error',
            message: `Legacy RSM Beta has ${beta.length} entries; ${expected} expected for ${k} factors (1 + 2k + k(k-1)/2).`
          }]
        };
      }
      const nm = (i: number) => factorOrder[i] || `X${i + 1}`;
      const terms: any[] = [];
      for (let i = 0; i < k; i++) {
        terms.push({ name: nm(i), factors: [i], powers: [1], coeff: beta[i + 1] });
      }
      for (let i = 0; i < k; i++) {
        terms.push({ name: `${nm(i)}²`, factors: [i], powers: [2], coeff: beta[k + 1 + i] });
      }
      let cIdx = 2 * k + 1;
      for (let i = 0; i < k; i++) {
        for (let j = i + 1; j < k; j++) {
          terms.push({ name: `${nm(i)}·${nm(j)}`, factors: [i, j], powers: [1, 1], coeff: beta[cIdx] });
          cIdx++;
        }
      }
      return { deployment: {
        schemaVersion: 1,
        modelType: 'RSM',
        factorOrder,
        responseName,
        trainingRowCount,
        metrics: legacyMetrics,
        rsm: { intercept: beta[0], terms }
      } };
    }
  } else if (mType === 'GMDH') {
    const gmdhModel = raw.model || raw.details?.model;
    if (gmdhModel && Array.isArray(gmdhModel.layers)) {
      const layers = gmdhModel.layers.map((layer: any) =>
        Array.isArray(layer) ? layer.map((n: any) => ({ inputs: n?.inputs, coeffs: n?.coeffs })) : layer
      );
      let polyOrder: unknown = gmdhModel.config?.polynomialOrder ?? gmdhModel.polynomialOrder ?? gmdhModel.polyOrder;
      if (polyOrder === undefined || polyOrder === null) {
        const lens = new Set<number>();
        for (const layer of layers) {
          if (Array.isArray(layer)) for (const n of layer) lens.add(Array.isArray(n?.coeffs) ? n.coeffs.length : -1);
        }
        polyOrder = lens.size === 1 && lens.has(6) ? 2 : lens.size === 1 && lens.has(10) ? 3 : undefined;
      }
      if (polyOrder !== 2 && polyOrder !== 3) {
        return {
          diagnostics: [{
            code: 'INVALID_POLY_ORDER',
            severity: 'error',
            message: `Legacy GMDH model has no usable polynomial order (${String(polyOrder)}).`
          }]
        };
      }
      return { deployment: {
        schemaVersion: 1,
        modelType: 'GMDH',
        factorOrder,
        responseName,
        trainingRowCount,
        metrics: legacyMetrics,
        gmdh: { polyOrder, layers }
      } };
    }
  } else if (mType === 'Taguchi') {
    const factorLevels = raw.factorLevels || raw.details?.factorLevels;
    if (Array.isArray(factorLevels)) {
      return { deployment: {
        schemaVersion: 1,
        modelType: 'Taguchi',
        factorOrder,
        responseName,
        trainingRowCount,
        metrics: legacyMetrics,
        taguchi: {
          grandMean: raw.grandMean ?? raw.details?.grandMeanY,
          factorLevels: factorLevels.map((fl: any) => ({
            factorName: fl?.factor ?? fl?.factorName,
            levels: (Array.isArray(fl?.means) ? fl.means : []).map((m: any) => ({
              level: m?.level,
              meanY: m?.meanY,
              snr: m?.meanSN ?? m?.snr
            }))
          }))
        }
      } };
    }
  }
  return null;
}


// ---- Stored deployment payload on a block parameter (DOE-R04 / R05) ----------------------------------------------------

export type DeploymentParamResolution =
  | { status: 'absent' }
  | { status: 'ok'; deployment: any }
  | { status: 'invalid'; diagnostic: DOEDiagnostic };

/**
 * Classifies a block's `deploymentModel` parameter (raw value, `{ value }` wrapper, or JSON string).
 * `absent`: nothing stored (the legacy equation path may be used). `ok`: an object (any schemaVersion; the evaluator
 * decides). `invalid`: something is stored but is not an object or JSON of one (never fall back to the equation).
 */
export function resolveDeploymentParam(raw: unknown): DeploymentParamResolution {
  let v: unknown = raw;
  while (v && typeof v === 'object' && !Array.isArray(v) && 'value' in (v as object)) v = (v as { value: unknown }).value;
  if (v === undefined || v === null || v === '') return { status: 'absent' };
  const invalid = (why: string): DeploymentParamResolution => ({
    status: 'invalid',
    diagnostic: { code: 'INVALID_DEPLOYMENT_PAYLOAD', severity: 'error', message: `Stored DOE deployment payload cannot be used: ${why}.` }
  });
  if (typeof v === 'string') {
    let parsed: unknown;
    try { parsed = JSON.parse(v); } catch { return invalid('it is not valid JSON'); }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return { status: 'ok', deployment: parsed };
    return invalid('it is not a JSON object');
  }
  if (typeof v === 'object' && !Array.isArray(v)) return { status: 'ok', deployment: v };
  return invalid('it is not an object');
}

export type DOELaplaceResult =
  | { ok: true; coefficients: number[] }
  | { ok: false; noSource?: boolean; diagnostic: DOEDiagnostic };

const unwrapValue = (raw: any): any => {
  let v = raw;
  while (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v) v = v.value;
  return v;
};

/**
 * Ascending polynomial c0..c_maxDegree of an RSM DOE block in its first factor, every other factor at 0.
 * With a deployment the coefficients are exact; without one the legacy equation is evaluated (strictly).
 * `doeParams` is the DOE_MODEL parameter object (wrapped or plain values).
 */
export function deriveDOELaplacePolynomial(doeParams: any, maxDegree: number): DOELaplaceResult {
  const fail = (message: string, noSource = false): DOELaplaceResult => ({
    ok: false, ...(noSource ? { noSource: true } : {}),
    diagnostic: { code: 'DOE_LAPLACE_SYNC_FAILED', severity: 'error', message: `LAPLACE_TRANSFORM could not take the polynomial from the DOE model: ${message}` }
  });
  if (!Number.isInteger(maxDegree) || maxDegree < 0) return fail(`maxDegree ${String(maxDegree)} is not an integer >= 0.`);
  const params = doeParams || {};

  let dep = resolveDeploymentParam(params.deploymentModel);
  if (dep.status === 'absent' && params.params) dep = resolveDeploymentParam(params.params.deploymentModel);
  if (dep.status === 'invalid') return fail(dep.diagnostic.message);
  if (dep.status === 'ok') {
    const d = dep.deployment;
    if (d.schemaVersion !== 1 || d.modelType !== 'RSM') return fail('the deployment is not a schemaVersion 1 RSM model.');
    const errs = validateDOEModelResult(d).filter(x => x.severity === 'error');
    if (errs.length > 0) return fail(errs.map(e => e.message).join('; '));
    const coefficients = new Array(maxDegree + 1).fill(0);
    coefficients[0] = d.rsm.intercept;
    for (const t of d.rsm.terms) {
      if (!t.factors.every((f: number) => f === 0)) continue;
      const p = t.powers.reduce((a: number, b: number) => a + b, 0);
      if (p > maxDegree) return fail(`term "${t.name}" has degree ${p}, above maxDegree ${maxDegree}.`);
      coefficients[p] += t.coeff;
    }
    return { ok: true, coefficients };
  }

  // Legacy block without a deployment: evaluate the equation text.
  const equationStr = unwrapValue(params.equation);
  if (typeof equationStr !== 'string' || equationStr.trim() === '') return fail('the block has no model payload and no equation.', true);
  const inputNamesRaw = unwrapValue(params.inputNames);
  const inputNames: string[] = Array.isArray(inputNamesRaw) && inputNamesRaw.length > 0 ? inputNamesRaw : ['X1'];
  const factorName = inputNames[0] || 'X1';
  let normalized = equationStr.replace(/·/g, '*').replace(/²/g, '^2').replace(/³/g, '^3').replace(/⁴/g, '^4');
  if (normalized.includes('=')) normalized = normalized.split('=')[1].trim();
  const values: number[] = [];
  for (let i = 0; i <= maxDegree; i++) {
    const scope: Record<string, number> = {};
    inputNames.forEach(f => { scope[f] = 0; });
    scope[factorName] = i;
    let val: unknown;
    try { val = math.evaluate(normalized, scope); } catch (e: any) { return fail(`the equation cannot be evaluated (${e?.message || e}).`); }
    if (typeof val !== 'number' || !Number.isFinite(val)) return fail(`the equation gives a non-finite value at ${factorName} = ${i}.`);
    values.push(val);
  }
  const V: number[][] = [];
  for (let i = 0; i <= maxDegree; i++) V.push(Array.from({ length: maxDegree + 1 }, (_, j) => Math.pow(i, j)));
  let coefficients: number[];
  try {
    const sol = math.lusolve(V, values) as any;
    coefficients = sol.map((row: any) => Array.isArray(row) ? row[0] : row).map((c: number) => Math.abs(c) < 1e-9 ? 0 : c);
  } catch (e: any) { return fail(`the polynomial fit failed (${e?.message || e}).`); }
  if (!coefficients.every(Number.isFinite)) return fail('the polynomial fit gave non-finite coefficients.');
  return { ok: true, coefficients };
}

let xbExportSeq = 0;
let vlabExportSeq = 0;

/**
 * Creates an X-Bridges block from a canonical DOE result.
 */
export function createXBridgesDOEBlock(
  result: DOEModelResult | DOEDeploymentModel,
  nodeId?: string
): BlockExportResult<XBridgesDOENode> {
  const diagnostics = validateDOEModelResult(result);
  const errors = diagnostics.filter(d => d.severity === 'error');
  if (errors.length > 0) {
    return { success: false, diagnostics };
  }

  const resolved = resolveDOEDeploymentModel(result);
  if ('diagnostics' in resolved) {
    return { success: false, diagnostics: resolved.diagnostics };
  }
  // The block owns a copy: later changes to the DOE result never reach it (DOE-R18).
  const deployment = structuredClone(resolved.deployment);

  const factorOrder = deployment.factorOrder;
  const responseName = deployment.responseName;
  // Unique id + staggered position so repeated exports in the same millisecond never collide or stack.
  const seq = ++xbExportSeq;
  const id = nodeId || `doe_xb_${Date.now()}_${seq}`;
  const modelType = deployment.modelType;
  const equation = ('equation' in result && result.equation) ? result.equation : `${responseName} = f_${modelType}(${factorOrder.join(', ')})`;

  const inputs = factorOrder.map((name, i) => ({
    id: `in${i + 1}`,
    name,
    type: 'auto',
    direction: 'input',
    position: 'left',
    value: 0
  }));

  const outputs = [
    {
      id: 'out',
      name: responseName,
      type: 'auto',
      direction: 'output',
      position: 'right',
      value: 0
    }
  ];

  return {
    id,
    type: 'xblock',
    position: { x: 400 + ((seq - 1) % 8) * 40, y: 300 + ((seq - 1) % 8) * 40 },
    data: {
      id,
      name: `${modelType} Model`,
      label: `${modelType} Model`,
      type: 'DOE_MODEL',
      modelType,
      equation,
      inputNames: [...factorOrder],
      outputName: responseName,
      deploymentModel: deployment,
      metrics: { R2: deployment.metrics?.rSquared, R2Adj: deployment.metrics?.adjustedRSquared },
      inputs,
      outputs,
      params: {
        equation: { label: 'Equation', value: equation },
        inputNames: { label: 'Inputs', value: [...factorOrder] },
        outputName: { label: 'Output', value: responseName },
        modelType: { label: 'Model', value: modelType },
        deploymentModel: { label: 'Deployment', value: serializeDOEDeploymentModel(deployment) }
      },
      selected: false
    }
  };
}

/**
 * Creates a V-Lab block from a canonical DOE result.
 */
export function createVLabDOEBlock(
  result: DOEModelResult | DOEDeploymentModel,
  nodeId?: string
): BlockExportResult<VLabDOENode> {
  const diagnostics = validateDOEModelResult(result);
  const errors = diagnostics.filter(d => d.severity === 'error');
  if (errors.length > 0) {
    return { success: false, diagnostics };
  }

  const resolved = resolveDOEDeploymentModel(result);
  if ('diagnostics' in resolved) {
    return { success: false, diagnostics: resolved.diagnostics };
  }
  // The block owns a copy: later changes to the DOE result never reach it (DOE-R18).
  const deployment = structuredClone(resolved.deployment);

  const factorOrder = deployment.factorOrder;
  const responseName = deployment.responseName;
  const seq = ++vlabExportSeq;
  const id = nodeId || `doe_vlab_${Date.now()}_${seq}`;
  const modelType = deployment.modelType;
  const equation = ('equation' in result && result.equation) ? result.equation : `${responseName} = f_${modelType}(${factorOrder.join(', ')})`;

  // V-Lab port contract (F-040): every factor/response is a scalar physical signal with an explicit direction. The
  // quantity is the factor/response name; the deployment model carries no units, so no unit is claimed.
  const ports = [
    ...factorOrder.map((name, i) => ({
      id: `in${i + 1}`,
      label: name,
      type: 'input' as const,
      pos: 'left',
      position: 'left',
      domain: 'Physical',
      direction: 'in' as const,
      quantity: name
    })),
    {
      id: 'out',
      label: responseName,
      type: 'output' as const,
      pos: 'right',
      position: 'right',
      domain: 'Physical',
      direction: 'out' as const,
      quantity: responseName
    }
  ];

  return {
    id,
    type: 'doe_custom',
    position: { x: 400 + ((seq - 1) % 8) * 40, y: 300 + ((seq - 1) % 8) * 40 },
    data: {
      id,
      name: `${modelType} Model`,
      label: `${modelType} Model`,
      type: 'doe_custom',
      color: '#c9a86c', // Gold color for DOE
      deploymentModel: deployment,
      params: {
        equation: { label: 'Model Equation', value: equation, unit: '' },
        modelType: { label: 'Algorithm', value: modelType, unit: '' },
        deploymentModel: { label: 'Deployment', value: serializeDOEDeploymentModel(deployment), unit: '' }
      },
      ports
    }
  };
}

/**
 * Serializes DOEDeploymentModel cleanly to JSON.
 */
export function serializeDOEDeploymentModel(model: DOEDeploymentModel): string {
  return JSON.stringify(model);
}

/**
 * Deserializes JSON string into validated DOEDeploymentModel.
 */
export function deserializeDOEDeploymentModel(json: string): DOEDeploymentModel {
  const parsed = JSON.parse(json);
  const diagnostics = validateDOEModelResult(parsed);
  const errors = diagnostics.filter(d => d.severity === 'error');
  if (errors.length > 0) {
    throw new Error(`Deserialization error: ${errors.map(e => e.message).join('; ')}`);
  }
  return parsed as DOEDeploymentModel;
}
