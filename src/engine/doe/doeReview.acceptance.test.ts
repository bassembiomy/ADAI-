/**
 * DOE review acceptance tests, WP-A: engine (modelEvaluator.ts, integration.ts validator and legacy synthesis,
 * statistics.ts fitters). Findings: docs/doe-review/FINDINGS.md (DOE-R02, R03, R09, R10, R13, R14).
 *
 * Every expected value is an independent oracle: a hand-computed number or a closed form, never a value read back
 * from the code under test. Spec rule (docs/DOE_VALIDATION.md section 1): non-finite values are never silently
 * substituted with zero.
 *
 * Run: npx vitest run src/engine/doe/doeReview.acceptance.test.ts
 */
import { describe, it, expect } from 'vitest';
import { fitRSM, fitGMDH, fitTaguchi } from './statistics';
import { evaluateDOEModelDetailed } from './modelEvaluator';
import {
  createXBridgesDOEBlock,
  createVLabDOEBlock,
  validateDOEModelResult,
  deserializeDOEDeploymentModel,
} from './integration';
import { GMDHEngine } from '../gmdh/gmdh_core/combi';

const base = { schemaVersion: 1 as const, trainingRowCount: 10, metrics: {} };
const errCodes = (diags: { code: string; severity: string }[]) => diags.filter(d => d.severity === 'error').map(d => d.code);
const evalCode = (m: unknown, ins: unknown[]) => {
  const r = evaluateDOEModelDetailed(m, ins as number[]);
  expect(r.success).toBe(false);
  expect(Number.isNaN(r.value)).toBe(true);
  return r.diagnostic?.code;
};
const gmdhModel = (layers: unknown, polyOrder: unknown = 2): any => ({
  ...base, modelType: 'GMDH', factorOrder: ['a', 'b'], responseName: 'y', gmdh: { polyOrder, layers },
});
const rsmModel = (terms: unknown, intercept: unknown = 0, factorOrder = ['a']): any => ({
  ...base, modelType: 'RSM', factorOrder, responseName: 'y', rsm: { intercept, terms },
});
const taguchiModel = (factorLevels: unknown, grandMean = 10, factorOrder = ['a']): any => ({
  ...base, modelType: 'Taguchi', factorOrder, responseName: 'y', taguchi: { grandMean, factorLevels },
});
const exportFails = (input: any, code: string) => {
  for (const make of [createXBridgesDOEBlock, createVLabDOEBlock]) {
    const r: any = make(input, 'n1');
    expect(r.success, `${make.name} must refuse the export`).toBe(false);
    expect(errCodes(r.diagnostics)).toContain(code);
  }
};

describe('WP-A DOE-R02 evaluator: GMDH coefficients and polyOrder are validated, never defaulted', () => {
  it('DOE-R02 a neuron with 2 coefficients for polyOrder 2 is refused (INVALID_COEFFICIENT_COUNT), by evaluator and validator', () => {
    const m = gmdhModel([[{ inputs: [0, 1], coeffs: [1, 2] }]]);
    expect(evalCode(m, [3, 4])).toBe('INVALID_COEFFICIENT_COUNT');
    expect(errCodes(validateDOEModelResult(m))).toContain('INVALID_COEFFICIENT_COUNT');
  });

  it('DOE-R02 a polyOrder 2 neuron with 10 coefficients is refused (INVALID_COEFFICIENT_COUNT)', () => {
    const m = gmdhModel([[{ inputs: [0, 1], coeffs: [1, 0, 0, 0, 0, 0, 5, 5, 5, 5] }]], 2);
    expect(evalCode(m, [2, 2])).toBe('INVALID_COEFFICIENT_COUNT');
    expect(errCodes(validateDOEModelResult(m))).toContain('INVALID_COEFFICIENT_COUNT');
  });

  it('DOE-R02 a NaN or null coefficient is refused (NON_FINITE_COEFFICIENT), not read as 0', () => {
    expect(evalCode(gmdhModel([[{ inputs: [0, 1], coeffs: [1, NaN, 0, 0, 0, 0] }]]), [3, 4])).toBe('NON_FINITE_COEFFICIENT');
    expect(evalCode(gmdhModel([[{ inputs: [0, 1], coeffs: [1, 0, null, 0, 0, 0] }]]), [3, 4])).toBe('NON_FINITE_COEFFICIENT');
    expect(errCodes(validateDOEModelResult(gmdhModel([[{ inputs: [0, 1], coeffs: [1, 0, null, 0, 0, 0] }]])))).toContain('NON_FINITE_COEFFICIENT');
  });

  it.each([['"3" (string)', '3'], ['4', 4], ['missing', undefined], ['0', 0]])(
    'DOE-R02 polyOrder %s is refused (INVALID_POLY_ORDER), not evaluated as order 2',
    (_label, order) => {
      const m = gmdhModel([[{ inputs: [0, 1], coeffs: [1, 0, 0, 0, 0, 0, 5, 5, 5, 5] }]], order);
      // The helper's default (polyOrder = 2) replaces an explicit undefined, so the 'missing' case removes the key.
      if (order === undefined) delete m.gmdh.polyOrder;
      expect('polyOrder' in m.gmdh).toBe(order !== undefined);
      expect(evalCode(m, [2, 2])).toBe('INVALID_POLY_ORDER');
      expect(errCodes(validateDOEModelResult(m))).toContain('INVALID_POLY_ORDER');
    },
  );

  it('DOE-R02 regression: a valid order-3 neuron evaluates exactly (1 + 5(x^3 + y^3 + x^2 y + x y^2) at (2,2) = 161)', () => {
    const r = evaluateDOEModelDetailed(gmdhModel([[{ inputs: [0, 1], coeffs: [1, 0, 0, 0, 0, 0, 5, 5, 5, 5] }]], 3), [2, 2]);
    expect(r).toMatchObject({ success: true, value: 161 });
  });
});

describe('WP-A DOE-R14 evaluator: malformed RSM terms and empty inputs give a diagnostic, never a throw or a 0', () => {
  it('DOE-R14 power 0 is refused (INVALID_TERM_POWER); a^0 is not silently evaluated as a^1', () => {
    expect(evalCode(rsmModel([{ name: 'a^0', factors: [0], powers: [0], coeff: 1 }]), [5])).toBe('INVALID_TERM_POWER');
  });

  it('DOE-R14 a term without powers is refused (MALFORMED_TERM_PAYLOAD), not evaluated with power 1', () => {
    expect(evalCode(rsmModel([{ name: 'a', factors: [0], coeff: 1 }]), [5])).toBe('MALFORMED_TERM_PAYLOAD');
  });

  it('DOE-R14 a term without factors returns MALFORMED_TERM_PAYLOAD instead of throwing a TypeError', () => {
    const m = rsmModel([{ name: 't', coeff: 1 }]);
    expect(() => evaluateDOEModelDetailed(m, [1])).not.toThrow();
    expect(evalCode(m, [1])).toBe('MALFORMED_TERM_PAYLOAD');
  });

  it('DOE-R14 a non-finite term coefficient is NON_FINITE_COEFFICIENT (not reported as NUMERICAL_OVERFLOW)', () => {
    expect(evalCode(rsmModel([{ name: 'a', factors: [0], powers: [1], coeff: NaN }]), [5])).toBe('NON_FINITE_COEFFICIENT');
  });

  it('DOE-R14 a non-integer factor index is INVALID_FACTOR_INDEX', () => {
    expect(evalCode(rsmModel([{ name: 'a', factors: [0.5], powers: [1], coeff: 1 }]), [5])).toBe('INVALID_FACTOR_INDEX');
  });

  it.each([['empty string', ''], ['blanks', '   ']])('DOE-R14 input %s is NON_NUMERIC_INPUT, not coerced to 0', (_l, raw) => {
    expect(evalCode(rsmModel([{ name: 'a', factors: [0], powers: [1], coeff: 2 }], 1), [raw])).toBe('NON_NUMERIC_INPUT');
  });

  it('DOE-R14 regression: a valid RSM model still evaluates exactly (1 + 2a at a=3 is 7)', () => {
    expect(evaluateDOEModelDetailed(rsmModel([{ name: 'a', factors: [0], powers: [1], coeff: 2 }], 1), [3])).toMatchObject({ success: true, value: 7 });
  });
});

describe('WP-A DOE-R13 validator gaps', () => {
  it('DOE-R13 RSM payload without a terms array is refused (MISSING_RSM_PAYLOAD) and cannot be exported', () => {
    const m: any = { ...base, modelType: 'RSM', factorOrder: ['a'], responseName: 'y', rsm: { intercept: 1 } };
    expect(errCodes(validateDOEModelResult(m))).toContain('MISSING_RSM_PAYLOAD');
    exportFails(m, 'MISSING_RSM_PAYLOAD');
  });

  it('DOE-R13 Taguchi level with a non-finite snr is refused (NON_FINITE_LEVEL_STATISTIC); an absent snr is accepted', () => {
    const bad = taguchiModel([{ factorName: 'a', levels: [{ level: 1, meanY: 1, snr: -Infinity }, { level: 2, meanY: 2 }] }]);
    expect(errCodes(validateDOEModelResult(bad))).toContain('NON_FINITE_LEVEL_STATISTIC');
    const ok = taguchiModel([{ factorName: 'a', levels: [{ level: 1, meanY: 1 }, { level: 2, meanY: 2 }] }]);
    expect(errCodes(validateDOEModelResult(ok))).toEqual([]);
  });

  it('DOE-R13 Taguchi duplicate level values within one factor are refused (DUPLICATE_FACTOR_LEVEL), by validator and evaluator', () => {
    const m = taguchiModel([{ factorName: 'a', levels: [{ level: 1, meanY: 1 }, { level: 1, meanY: 2 }] }]);
    expect(errCodes(validateDOEModelResult(m))).toContain('DUPLICATE_FACTOR_LEVEL');
    expect(evalCode(m, [1])).toBe('DUPLICATE_FACTOR_LEVEL');
  });

  it('DOE-R13 Taguchi factorName different from factorOrder[i] is refused (FACTOR_NAME_MISMATCH), by validator and evaluator', () => {
    const m = taguchiModel([{ factorName: 'WRONG', levels: [{ level: 1, meanY: 1 }, { level: 2, meanY: 2 }] }]);
    expect(errCodes(validateDOEModelResult(m))).toContain('FACTOR_NAME_MISMATCH');
    expect(evalCode(m, [1])).toBe('FACTOR_NAME_MISMATCH');
  });

  it('DOE-R13 null input does not throw: MISSING_MODEL_PAYLOAD; deserialize("null") throws the typed deserialization error', () => {
    expect(() => validateDOEModelResult(null as any)).not.toThrow();
    expect(errCodes(validateDOEModelResult(null as any))).toContain('MISSING_MODEL_PAYLOAD');
    expect(() => deserializeDOEDeploymentModel('null')).toThrow(/Deserialization error/);
  });

  it('DOE-R12/R13 every payload the validator refuses for an evaluation-relevant field is also refused by the evaluator', () => {
    const malformed: any[] = [
      gmdhModel([[{ inputs: [0, 1], coeffs: [1, 2] }]]),
      gmdhModel([[{ inputs: [0, 1], coeffs: [1, null, 0, 0, 0, 0] }]]),
      gmdhModel([[{ inputs: [0, 1], coeffs: [1, 0, 0, 0, 0, 0] }]], 5),
      rsmModel([{ name: 't', factors: [0], powers: [0], coeff: 1 }]),
      rsmModel([{ name: 't', factors: [0], powers: [1, 2], coeff: 1 }]),
      rsmModel([{ name: 't', factors: [0], powers: [1], coeff: NaN }]),
      taguchiModel([{ factorName: 'a', levels: [{ level: 1, meanY: 1 }, { level: 1, meanY: 3 }] }]),
      taguchiModel([{ factorName: 'b', levels: [{ level: 1, meanY: 1 }] }]),
      taguchiModel([{ factorName: 'a', levels: [{ level: NaN, meanY: 1 }, { level: 2, meanY: 3 }] }]),
    ];
    for (const m of malformed) {
      expect(errCodes(validateDOEModelResult(m)).length, JSON.stringify(m)).toBeGreaterThan(0);
      expect(evaluateDOEModelDetailed(m, [1, 1]).success, JSON.stringify(m)).toBe(false);
    }
  });
});

describe('WP-A DOE-R03 legacy-result synthesis is strict and validated', () => {
  it('DOE-R03 RSM: a null (JSON-stored NaN) coefficient refuses the export with NON_FINITE_COEFFICIENT; intercept is not replaced by 0', () => {
    const legacy: any = JSON.parse(JSON.stringify({ modelType: 'RSM', factorNames: ['a', 'b'], responseName: 'y', Beta: [NaN, 2, 3, NaN, 0, 1] }));
    exportFails(legacy, 'NON_FINITE_COEFFICIENT');
  });

  it('DOE-R03 RSM: a hole in Beta refuses the export (NON_FINITE_COEFFICIENT) instead of shifting the interaction terms', () => {
    const legacy: any = { modelType: 'RSM', factorNames: ['a', 'b', 'c'], responseName: 'y', Beta: [0, 1, 1, 1, 0, 0, 0, 5, undefined, 7] };
    exportFails(legacy, 'NON_FINITE_COEFFICIENT');
  });

  it('DOE-R03 RSM: a Beta whose length is not 1 + 2k + k(k-1)/2 refuses the export (INVALID_COEFFICIENT_COUNT)', () => {
    const legacy: any = { modelType: 'RSM', factorNames: ['a', 'b', 'c'], responseName: 'y', Beta: [0, 1, 1, 1, 0, 0, 0] };
    exportFails(legacy, 'INVALID_COEFFICIENT_COUNT');
  });

  it('DOE-R03 RSM regression: a complete legacy Beta exports and evaluates exactly (k=2, at (2,3): 1+2*2+3*3+4*4+5*9+6*6 = 111)', () => {
    const legacy: any = { modelType: 'RSM', factorNames: ['a', 'b'], responseName: 'y', Beta: [1, 2, 3, 4, 5, 6] };
    const n: any = createXBridgesDOEBlock(legacy, 'n1');
    expect(n.success).not.toBe(false);
    expect(evaluateDOEModelDetailed(n.data.deploymentModel, [2, 3])).toMatchObject({ success: true, value: 111 });
  });

  const trainOrder3 = () => {
    const data = Array.from({ length: 30 }, (_, i) => {
      const a = (i % 6) / 5, b = ((i * 7) % 5) / 4, c = ((i * 3) % 7) / 6;
      return [a, b, c, 1 + a * a * a + 2 * b + c * c * b];
    });
    const eng = new GMDHEngine({ algorithm: 'MIA', polynomialOrder: 3, maxLayers: 3, externalCriterion: 'RMSE', validationSplit: 0.3 } as any);
    eng.train(data, ['a', 'b', 'c', 'y']);
    return { eng, data };
  };

  it('DOE-R03 GMDH: an order-3 legacy model (GMDHEngine, order in config.polynomialOrder) exports as polyOrder 3 and matches engine.predict to 1e-9', () => {
    const { eng, data } = trainOrder3();
    for (const model of [eng, JSON.parse(JSON.stringify(eng))]) {
      const legacy: any = { modelType: 'GMDH', factorNames: ['a', 'b', 'c'], responseName: 'y', model };
      const n: any = createXBridgesDOEBlock(legacy, 'n1');
      expect(n.success).not.toBe(false);
      expect(n.data.deploymentModel.gmdh.polyOrder).toBe(3);
      for (const row of data.slice(0, 8)) {
        const r = evaluateDOEModelDetailed(n.data.deploymentModel, row.slice(0, 3));
        expect(r.success).toBe(true);
        expect(Math.abs(r.value - eng.predict(row.slice(0, 3)))).toBeLessThan(1e-9);
      }
    }
  });

  it('DOE-R03 GMDH: without any stored order, a model whose neurons all have 10 coefficients is order 3 (inferred, not defaulted to 2)', () => {
    const legacy: any = { modelType: 'GMDH', factorNames: ['a', 'b'], responseName: 'y',
      model: { layers: [[{ inputs: [0, 1], coeffs: [1, 0, 0, 0, 0, 0, 5, 5, 5, 5] }]] } };
    const n: any = createXBridgesDOEBlock(legacy, 'n1');
    expect(n.success).not.toBe(false);
    expect(evaluateDOEModelDetailed(n.data.deploymentModel, [2, 2])).toMatchObject({ success: true, value: 161 });
  });

  it('DOE-R03 GMDH: without a stored order and with mixed coefficient counts the export is refused (INVALID_POLY_ORDER)', () => {
    const legacy: any = { modelType: 'GMDH', factorNames: ['a', 'b'], responseName: 'y',
      model: { layers: [[{ inputs: [0, 1], coeffs: [1, 0, 0, 0, 0, 0] }, { inputs: [0, 1], coeffs: [1, 0, 0, 0, 0, 0, 5, 5, 5, 5] }]] } };
    exportFails(legacy, 'INVALID_POLY_ORDER');
  });

  it('DOE-R03 Taguchi: a legacy result without grandMean refuses the export (NON_FINITE_COEFFICIENT) instead of using 0', () => {
    const legacy: any = { modelType: 'Taguchi', factorNames: ['a'], responseName: 'y',
      factorLevels: [{ factor: 'a', means: [{ level: 1, meanY: 10 }, { level: 2, meanY: 12 }] }] };
    exportFails(legacy, 'NON_FINITE_COEFFICIENT');
  });

  it('DOE-R03 Taguchi regression: with grandMean 11, prediction at (1,1) is 11 + (10-11) + (9-11) = 8 and a missing SNR is not fabricated as 0', () => {
    const legacy: any = { modelType: 'Taguchi', factorNames: ['a', 'b'], responseName: 'y', grandMean: 11,
      factorLevels: [{ factor: 'a', means: [{ level: 1, meanY: 10 }, { level: 2, meanY: 12 }] }, { factor: 'b', means: [{ level: 1, meanY: 9 }, { level: 2, meanY: 13 }] }] };
    const n: any = createXBridgesDOEBlock(legacy, 't');
    expect(n.success).not.toBe(false);
    expect(evaluateDOEModelDetailed(n.data.deploymentModel, [1, 1])).toMatchObject({ success: true, value: 8 });
    for (const fl of n.data.deploymentModel.taguchi.factorLevels) for (const l of fl.levels) expect(l.snr).toBeUndefined();
  });
});

describe('WP-A DOE-R09 GMDH fitter diagnostics', () => {
  it('DOE-R09 one factor: error INSUFFICIENT_FACTORS, no deployment (GMDH needs two inputs per neuron)', () => {
    const r = fitGMDH({ headers: ['a', 'y'], data: Array.from({ length: 10 }, (_, i) => [i, 3 * i + 1]) });
    expect(errCodes(r.diagnostics)).toContain('INSUFFICIENT_FACTORS');
    expect(r.deployment).toBeUndefined();
  });

  it('DOE-R09 n = 4 rows for an order-3 neuron (10 coefficients): error GMDH_INSUFFICIENT_DATA, no deployment', () => {
    const r = fitGMDH({ headers: ['a', 'b', 'c', 'y'], data: [[0, 0, 0, 1], [1, 0, 1, 2], [0, 1, 1, 3], [1, 1, 0, 5]], polynomialOrder: 3 });
    expect(errCodes(r.diagnostics)).toContain('GMDH_INSUFFICIENT_DATA');
    expect(r.deployment).toBeUndefined();
  });

  it('DOE-R09 n = 5 rows for an order-2 neuron (6 coefficients): error GMDH_INSUFFICIENT_DATA, no deployment', () => {
    const r = fitGMDH({ headers: ['a', 'b', 'y'], data: [[0, 0, 1], [1, 0, 2], [0, 1, 3], [1, 1, 5], [2, 1, 4]] });
    expect(errCodes(r.diagnostics)).toContain('GMDH_INSUFFICIENT_DATA');
    expect(r.deployment).toBeUndefined();
  });

  it('DOE-R09 finite data whose squares overflow: no throw, error NON_FINITE_FIT, no deployment (no zero-filled coefficients)', () => {
    const big = Array.from({ length: 12 }, (_, i) => [1e160 * (1 + i), 1e160 * (1 + ((i * 7) % 5)), i]);
    let r: any;
    expect(() => { r = fitGMDH({ headers: ['a', 'b', 'y'], data: big }); }).not.toThrow();
    expect(errCodes(r.diagnostics)).toContain('NON_FINITE_FIT');
    expect(r.deployment).toBeUndefined();
  });

  it('DOE-R09 regression: a well-posed 3-factor fit (36 rows) still deploys with no error and finite predictions', () => {
    const rows: number[][] = [];
    for (const a of [1, 2, 3]) for (const b of [10, 20, 30]) for (const c of [0.1, 0.5, 0.9, 1.3]) rows.push([a, b, c, 4 + 2 * a - 0.1 * b + 3 * c + 0.3 * a * a]);
    const r = fitGMDH({ headers: ['A', 'B', 'C', 'Y'], data: rows });
    expect(errCodes(r.diagnostics)).toEqual([]);
    expect(r.deployment?.modelType).toBe('GMDH');
    expect(r.predictions!.every(Number.isFinite)).toBe(true);
  });
});

describe('WP-A DOE-R10 Taguchi SNR: no epsilon, no 1e-6 variance, undefined SNR is reported and not stored', () => {
  const warn = (r: any) => r.diagnostics.filter((d: any) => d.severity === 'warning').map((d: any) => d.code);
  const levelSnr = (r: any, f = 0) => r.deployment.taguchi.factorLevels[f].levels.map((l: any) => l.snr);

  it('DOE-R10 nominal-is-best without replicates: s^2 is undefined, SNR is undefined, warning SNR_UNDEFINED, predictions unaffected', () => {
    const r: any = fitTaguchi({ headers: ['a', 'b', 'y'], data: [[1, 1, 10], [1, 2, 11], [2, 1, 12], [2, 2, 14]], objective: 'nominal' });
    expect(warn(r)).toContain('SNR_UNDEFINED');
    expect(errCodes(r.diagnostics)).toEqual([]);
    for (const f of [0, 1]) expect(levelSnr(r, f).every((s: any) => s === undefined)).toBe(true);
    // grand mean 11.75; a1 = 10.5, b1 = 11  ->  11.75 + (10.5 - 11.75) + (11 - 11.75) = 9.75
    expect(evaluateDOEModelDetailed(r.deployment, [1, 1])).toMatchObject({ success: true, value: 9.75 });
    expect(Math.abs(r.predictions[0] - 9.75)).toBeLessThan(1e-12);
  });

  it('DOE-R10 nominal-is-best with replicate mean 0: SNR undefined (not -Infinity), the level snr is absent and the payload validates', () => {
    const r: any = fitTaguchi({ headers: ['a', 'y'], data: [[1, 1], [1, -1], [2, 2], [2, 4]], objective: 'nominal' });
    expect(warn(r)).toContain('SNR_UNDEFINED');
    const snrs = levelSnr(r);
    expect(snrs[0]).toBeUndefined();
    // level 2: mean 3, s^2 = 2  ->  10 log10(9 / 2)
    expect(Math.abs(snrs[1] - 10 * Math.log10(4.5))).toBeLessThan(1e-13);
    expect(errCodes(validateDOEModelResult(JSON.parse(JSON.stringify(r.deployment))))).toEqual([]);
  });

  it('DOE-R10 larger-is-better is exact (no +1e-12): trials (2,4) and (3,3) give -10 log10(0.15625) and -10 log10(1/9)', () => {
    const r: any = fitTaguchi({ headers: ['a', 'y'], data: [[1, 2], [1, 4], [2, 3], [2, 3]], objective: 'larger' });
    const snrs = levelSnr(r);
    expect(Math.abs(snrs[0] - -10 * Math.log10(0.15625))).toBeLessThan(1e-13);
    expect(Math.abs(snrs[1] - -10 * Math.log10(1 / 9))).toBeLessThan(1e-13);
  });

  it('DOE-R10 larger-is-better with a response 0: SNR undefined (not -117 dB), warning SNR_UNDEFINED', () => {
    const r: any = fitTaguchi({ headers: ['a', 'y'], data: [[1, 0], [1, 2], [2, 3], [2, 3]], objective: 'larger' });
    expect(warn(r)).toContain('SNR_UNDEFINED');
    expect(levelSnr(r)[0]).toBeUndefined();
    expect(Math.abs(levelSnr(r)[1] - 10 * Math.log10(9))).toBeLessThan(1e-13);
  });

  it('DOE-R10 smaller-is-better with all-zero responses: SNR undefined (not +Infinity)', () => {
    const r: any = fitTaguchi({ headers: ['a', 'y'], data: [[1, 0], [1, 0], [2, 3], [2, 3]], objective: 'smaller' });
    expect(warn(r)).toContain('SNR_UNDEFINED');
    expect(levelSnr(r)[0]).toBeUndefined();
    expect(Math.abs(levelSnr(r)[1] - -10 * Math.log10(9))).toBeLessThan(1e-13);
  });

  it('DOE-R10 target: zero deviation gives SNR undefined (not 120 dB); (3,4) about 5 is exactly -10 log10(2.5)', () => {
    const r: any = fitTaguchi({ headers: ['a', 'y'], data: [[1, 5], [1, 5], [2, 3], [2, 4]], objective: 'target', targetValue: 5 });
    expect(warn(r)).toContain('SNR_UNDEFINED');
    expect(levelSnr(r)[0]).toBeUndefined();
    expect(Math.abs(levelSnr(r)[1] - -10 * Math.log10(2.5))).toBeLessThan(1e-13);
  });

  it('DOE-R10 regression: nominal with replicates (9.8,10.2) gives 10 log10(100 / 0.08) and no SNR warning', () => {
    const r: any = fitTaguchi({ headers: ['a', 'y'], data: [[1, 9.8], [1, 10.2], [2, 19.5], [2, 20.5]], objective: 'nominal' });
    expect(warn(r)).not.toContain('SNR_UNDEFINED');
    expect(Math.abs(levelSnr(r)[0] - 10 * Math.log10(1250))).toBeLessThan(1e-9);
  });
});

describe('WP-A regression: canonical fits keep their exact coefficients', () => {
  it('RSM recovers y = 3 + 0.5a - 0.02b + 0.01a^2 + 0.0003b^2 - 0.004ab from a 5x3 grid (1e-8)', () => {
    const rows: number[][] = [];
    for (const a of [10, 15, 20, 25, 30]) for (const b of [100, 150, 200]) rows.push([a, b, 3 + 0.5 * a - 0.02 * b + 0.01 * a * a + 0.0003 * b * b - 0.004 * a * b]);
    const r: any = fitRSM({ headers: ['a', 'b', 'y'], data: rows });
    const t = r.deployment.rsm;
    expect(Math.abs(t.intercept - 3)).toBeLessThan(1e-8);
    const want = [0.5, -0.02, 0.01, 0.0003, -0.004];
    t.terms.forEach((term: any, i: number) => expect(Math.abs(term.coeff - want[i])).toBeLessThan(1e-8));
  });
});
