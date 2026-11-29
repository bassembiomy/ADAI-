import { describe, it, expect } from 'vitest';
import { fitGMDH, fitTaguchi } from './statistics';
import { evaluateDOEModelDetailed } from './modelEvaluator';
import { validateDOEModelResult, resolveDOEDeploymentModel, createXBridgesDOEBlock } from './integration';
const base = { schemaVersion: 1, trainingRowCount: 10, metrics: {}, responseName: 'y' };
const safe = (f: () => any) => { try { return { ok: true, v: f() }; } catch (e: any) { return { ok: false, err: String(e?.message || e) }; } };
const errs = (d: any[]) => d.filter(x => x.severity === 'error').map(x => x.code);
const log = (label: string, x: any) => console.log('ADV', label, JSON.stringify(x, (_k, v) => typeof v === 'number' && !Number.isFinite(v) ? String(v) : (typeof v === 'function' ? 'fn' : v)).slice(0, 300));

describe('adversarial', () => {
  const payloads: [string, any][] = [
    ['null', null], ['undef', undefined], ['number', 5], ['string', 'x'], ['array', []],
    ['gmdh layers number', { ...base, modelType: 'GMDH', factorOrder: ['a','b'], gmdh: { polyOrder: 2, layers: 5 } }],
    ['gmdh layer non-array', { ...base, modelType: 'GMDH', factorOrder: ['a','b'], gmdh: { polyOrder: 2, layers: [5] } }],
    ['gmdh empty layer', { ...base, modelType: 'GMDH', factorOrder: ['a','b'], gmdh: { polyOrder: 2, layers: [[]] } }],
    ['gmdh neuron null', { ...base, modelType: 'GMDH', factorOrder: ['a','b'], gmdh: { polyOrder: 2, layers: [[null]] } }],
    ['gmdh coeffs Infinity', { ...base, modelType: 'GMDH', factorOrder: ['a','b'], gmdh: { polyOrder: 2, layers: [[{inputs:[0,1], coeffs:[Infinity,0,0,0,0,0]}]] } }],
    ['gmdh coeffs string', { ...base, modelType: 'GMDH', factorOrder: ['a','b'], gmdh: { polyOrder: 2, layers: [[{inputs:[0,1], coeffs:['1',0,0,0,0,0]}]] } }],
    ['gmdh coeffs object', { ...base, modelType: 'GMDH', factorOrder: ['a','b'], gmdh: { polyOrder: 2, layers: [[{inputs:[0,1], coeffs:{length:6}}]] } }],
    ['gmdh inputs fractional', { ...base, modelType: 'GMDH', factorOrder: ['a','b'], gmdh: { polyOrder: 2, layers: [[{inputs:[0.5,1], coeffs:[1,0,0,0,0,0]}]] } }],
    ['gmdh inputs string idx', { ...base, modelType: 'GMDH', factorOrder: ['a','b'], gmdh: { polyOrder: 2, layers: [[{inputs:['0','1'], coeffs:[1,1,0,0,0,0]}]] } }],
    ['gmdh polyOrder NaN', { ...base, modelType: 'GMDH', factorOrder: ['a','b'], gmdh: { polyOrder: NaN, layers: [[{inputs:[0,1], coeffs:[1,0,0,0,0,0]}]] } }],
    ['gmdh polyOrder 2.0 ok', { ...base, modelType: 'GMDH', factorOrder: ['a','b'], gmdh: { polyOrder: 2.0, layers: [[{inputs:[0,1], coeffs:[1,0,0,0,0,0]}]] } }],
    ['gmdh huge coeff overflow', { ...base, modelType: 'GMDH', factorOrder: ['a','b'], gmdh: { polyOrder: 2, layers: [[{inputs:[0,1], coeffs:[0,0,0,1e308,1e308,0]}]] } }],
    ['rsm terms object', { ...base, modelType: 'RSM', factorOrder: ['a'], rsm: { intercept: 1, terms: {} } }],
    ['rsm term null', { ...base, modelType: 'RSM', factorOrder: ['a'], rsm: { intercept: 1, terms: [null] } }],
    ['rsm term string', { ...base, modelType: 'RSM', factorOrder: ['a'], rsm: { intercept: 1, terms: ['abc'] } }],
    ['rsm power Infinity', { ...base, modelType: 'RSM', factorOrder: ['a'], rsm: { intercept: 1, terms: [{ name: 't', factors: [0], powers: [Infinity], coeff: 1 }] } }],
    ['rsm power 1.5', { ...base, modelType: 'RSM', factorOrder: ['a'], rsm: { intercept: 1, terms: [{ name: 't', factors: [0], powers: [1.5], coeff: 1 }] } }],
    ['rsm power huge -> overflow', { ...base, modelType: 'RSM', factorOrder: ['a'], rsm: { intercept: 1, terms: [{ name: 't', factors: [0], powers: [5000], coeff: 1 }] } }],
    ['rsm coeff string', { ...base, modelType: 'RSM', factorOrder: ['a'], rsm: { intercept: 1, terms: [{ name: 't', factors: [0], powers: [1], coeff: '2' }] } }],
    ['rsm intercept string', { ...base, modelType: 'RSM', factorOrder: ['a'], rsm: { intercept: '1', terms: [] } }],
    ['rsm factor -0', { ...base, modelType: 'RSM', factorOrder: ['a'], rsm: { intercept: 1, terms: [{ name: 't', factors: [-0], powers: [1], coeff: 1 }] } }],
    ['tag levels number', { ...base, modelType: 'Taguchi', factorOrder: ['a'], taguchi: { grandMean: 1, factorLevels: [{ factorName: 'a', levels: 5 }] } }],
    ['tag levels object', { ...base, modelType: 'Taguchi', factorOrder: ['a'], taguchi: { grandMean: 1, factorLevels: [{ factorName: 'a', levels: {a:1} }] } }],
    ['tag levels string', { ...base, modelType: 'Taguchi', factorOrder: ['a'], taguchi: { grandMean: 1, factorLevels: [{ factorName: 'a', levels: 'xy' }] } }],
    ['tag fl null', { ...base, modelType: 'Taguchi', factorOrder: ['a'], taguchi: { grandMean: 1, factorLevels: [null] } }],
    ['tag level null', { ...base, modelType: 'Taguchi', factorOrder: ['a'], taguchi: { grandMean: 1, factorLevels: [{ factorName: 'a', levels: [null] }] } }],
    ['tag level Infinity', { ...base, modelType: 'Taguchi', factorOrder: ['a'], taguchi: { grandMean: 1, factorLevels: [{ factorName: 'a', levels: [{level: Infinity, meanY: 1}] }] } }],
    ['tag snr string', { ...base, modelType: 'Taguchi', factorOrder: ['a'], taguchi: { grandMean: 1, factorLevels: [{ factorName: 'a', levels: [{level: 1, meanY: 1, snr: 'x'}] }] } }],
    ['tag non-nearest meanY NaN', { ...base, modelType: 'Taguchi', factorOrder: ['a'], taguchi: { grandMean: 1, factorLevels: [{ factorName: 'a', levels: [{level: 1, meanY: 1}, {level: 2, meanY: NaN}] }] } }],
    ['tag grandMean huge', { ...base, modelType: 'Taguchi', factorOrder: ['a'], taguchi: { grandMean: 1.7e308, factorLevels: [{ factorName: 'a', levels: [{level: 1, meanY: 1.7e308}, {level: 2, meanY: -1.7e308}] }] } }],
  ];
  it.each(payloads)('validator + evaluator: %s', (label, p) => {
    const v = safe(() => validateDOEModelResult(p));
    const e = safe(() => evaluateDOEModelDetailed(p, [1, 2]));
    log(label, { v: v.ok ? errs(v.v) : 'THROW ' + v.err, e: e.ok ? { s: e.v.success, val: e.v.value, c: e.v.diagnostic?.code } : 'THROW ' + e.err });
    expect(v.ok, 'validator threw').toBe(true);
    expect(e.ok, 'evaluator threw').toBe(true);
    if (e.ok && !e.v.success) expect(Number.isNaN(e.v.value)).toBe(true);
    // invariant: validator refuses => evaluator refuses (evaluator does not use snr)
    if (v.ok && e.ok && errs(v.v).length > 0 && !label.includes('snr') ) log(label + ' INV', { vRefuses: true, eRefuses: !e.v.success });
    // Invariant (Opus ruling, round 2): the validator is structural. If it accepts, the evaluator succeeds, except for
    // NUMERICAL_OVERFLOW, which depends on the inputs and is reported by the evaluator alone (typed, value NaN, no throw).
    if (v.ok && e.ok && errs(v.v).length === 0 && !e.v.success) expect(e.v.diagnostic?.code, 'validator accepted but evaluator refused').toBe('NUMERICAL_OVERFLOW');
  });
  it('overflow is a runtime diagnostic, not a validator rule: finite GMDH coefficients [0,0,0,1e308,1e308,0]', () => {
    const p: any = { ...base, modelType: 'GMDH', factorOrder: ['a','b'], gmdh: { polyOrder: 2, layers: [[{ inputs: [0, 1], coeffs: [0, 0, 0, 1e308, 1e308, 0] }]] } };
    // The payload is structurally valid: every coefficient is finite and the count is right.
    expect(errs(validateDOEModelResult(p))).toEqual([]);
    // Small inputs evaluate: 0.01e308 * a^2 + 0.01e308 * b^2 = 2e306.
    const small = evaluateDOEModelDetailed(p, [0.1, 0.1]);
    expect(small.success).toBe(true);
    expect(small.value).toBeCloseTo(2e306, -300);
    // Large inputs overflow at runtime: typed diagnostic, NaN, no throw.
    const big = evaluateDOEModelDetailed(p, [1, 2]);
    expect(big.success).toBe(false);
    expect(Number.isNaN(big.value)).toBe(true);
    expect(big.diagnostic?.code).toBe('NUMERICAL_OVERFLOW');
    expect(big.diagnostic?.severity).toBe('error');
    // The export factory must not refuse a valid model.
    expect((createXBridgesDOEBlock(p, 'n') as any).success).not.toBe(false);
  });
  it.each([['NaN', NaN], ['Inf', Infinity], ['-Inf', -Infinity], ['huge', 1e308], ['null', null], ['obj', {}], ['arr', [1]], ['bool', true], ['bigint', 1n], ['symbol', Symbol('s')], ['" 1 "', ' 1 '], ['"0x10"', '0x10']])('input %s', (label, x) => {
    const m = { ...base, modelType: 'RSM', factorOrder: ['a'], rsm: { intercept: 1, terms: [{ name: 't', factors: [0], powers: [2], coeff: 1 }] } };
    const e = safe(() => evaluateDOEModelDetailed(m, [x as any]));
    log('input ' + label, e.ok ? { s: e.v.success, val: e.v.value, c: e.v.diagnostic?.code } : 'THROW ' + e.err);
    expect(e.ok, 'evaluator threw').toBe(true);
  });
  it.each([
    ['null', null], ['undef', undefined], ['number', 5], ['headers string', { headers: 'ab', data: [] }], ['headers number', { headers: 5, data: [[1]] }],
    ['data obj', { headers: ['a','b','y'], data: {} }], ['data rows NaN', { headers: ['a','b','y'], data: Array.from({length: 8}, (_, i) => [i, NaN, i]) }],
    ['data Infinity', { headers: ['a','b','y'], data: Array.from({length: 8}, (_, i) => [i, Infinity, i]) }],
    ['huge 1e200', { headers: ['a','b','y'], data: Array.from({length: 12}, (_, i) => [1e200 * (i+1), 1e200 * ((i*3)%5+1), i]) }],
    ['constant', { headers: ['a','b','y'], data: Array.from({length: 12}, () => [1, 1, 1]) }],
    ['order 3, n=9', { headers: ['a','b','y'], data: Array.from({length: 9}, (_, i) => [i, i*i%7, i]), polynomialOrder: 3 }],
    ['order 4', { headers: ['a','b','y'], data: Array.from({length: 20}, (_, i) => [i, i*i%7, i]), polynomialOrder: 4 }],
    ['order "3" string', { headers: ['a','b','y'], data: Array.from({length: 20}, (_, i) => [i, i*i%7, i]), polynomialOrder: '3' }],
    ['ok', { headers: ['a','b','y'], data: Array.from({length: 20}, (_, i) => [i, (i*7)%5, 2*i + ((i*7)%5)]) }],
  ])('fitGMDH %s', (label, input) => {
    const r = safe(() => fitGMDH(input as any));
    if (!r.ok) { log('gmdh ' + label, 'THROW ' + r.err); }
    else {
      const ec = errs(r.v.diagnostics ?? []);
      log('gmdh ' + label, { ec, dep: !!r.v.deployment, pred: !!r.v.predictions, po: r.v.deployment?.gmdh?.polyOrder, valid: r.v.deployment ? errs(validateDOEModelResult(r.v.deployment)) : null });
      if (ec.length) { expect(r.v.deployment).toBeUndefined(); expect(r.v.predictions).toBeUndefined(); }
      if (r.v.deployment) expect(errs(validateDOEModelResult(r.v.deployment))).toEqual([]);
    }
    expect(r.ok, 'fitGMDH threw').toBe(true);
  });
  it.each([
    ['null', null], ['number', 5], ['headers number', { headers: 5, data: [[1]] }], ['data obj', { headers: ['a','y'], data: {} }],
    ['larger with 0', { headers: ['a','y'], data: [[1,0],[1,2],[2,3],[2,4]], objective: 'larger' }],
    ['smaller all 0', { headers: ['a','y'], data: [[1,0],[1,0],[2,3],[2,4]], objective: 'smaller' }],
    ['target zero dev', { headers: ['a','y'], data: [[1,5],[1,5],[2,3],[2,4]], objective: 'target', targetValue: 5 }],
    ['nominal mean 0', { headers: ['a','y'], data: [[1,-1],[1,1],[2,3],[2,4]], objective: 'nominal' }],
    ['nominal ok', { headers: ['a','y'], data: [[1,1],[1,2],[2,3],[2,5]], objective: 'nominal' }],
    ['huge values', { headers: ['a','y'], data: [[1,1e308],[1,-1e308],[2,1e308],[2,1e308]], objective: 'nominal' }],
    ['tiny larger', { headers: ['a','y'], data: [[1,1e-200],[1,1e-200],[2,3],[2,4]], objective: 'larger' }],
    ['unknown objective', { headers: ['a','y'], data: [[1,1],[1,2],[2,3],[2,5]], objective: 'bogus' }],
  ])('fitTaguchi %s', (label, input) => {
    const r = safe(() => fitTaguchi(input as any));
    if (!r.ok) log('tag ' + label, 'THROW ' + r.err);
    else {
      const d = r.v.diagnostics ?? [];
      log('tag ' + label, { codes: d.map((x: any) => x.code), snrUndefCount: d.filter((x: any) => x.code === 'SNR_UNDEFINED').length, lv: r.v.details?.factorLevels?.map((f: any) => f.means.map((m: any) => m.snr)), gsn: r.v.details?.grandMeanSN, delta: r.v.details?.factorLevels?.map((f: any) => f.deltaSN ?? f.delta), depSnrKeys: r.v.deployment?.taguchi?.factorLevels?.map((f: any) => f.levels.map((l: any) => 'snr' in l)), valid: r.v.deployment ? errs(validateDOEModelResult(r.v.deployment)) : null });
      expect(d.filter((x: any) => x.code === 'SNR_UNDEFINED').length).toBeLessThanOrEqual(1);
    }
    expect(r.ok, 'fitTaguchi threw').toBe(true);
  });
  it('legacy synthesis adversarial', () => {
    const cases: [string, any][] = [
      ['rsm beta NaN', { modelType: 'RSM', factorNames: ['A','B'], responseName: 'Y', Beta: [1, NaN, 0, 0, 0, 0] }],
      ['rsm beta null intercept', { modelType: 'RSM', factorNames: ['A','B'], responseName: 'Y', Beta: [null, 1, 0, 0, 0, 0] }],
      ['rsm beta short', { modelType: 'RSM', factorNames: ['A','B'], responseName: 'Y', Beta: [1, 2, 3] }],
      ['rsm beta strings', { modelType: 'RSM', factorNames: ['A','B'], responseName: 'Y', Beta: ['1', 2, 3, 0, 0, 0] }],
      ['gmdh no order mixed', { modelType: 'GMDH', factorNames: ['A','B'], responseName: 'Y', model: { layers: [[{ inputs: [0,1], coeffs: [1,0,0,0,0,0] }, { inputs: [0,1], coeffs: [1,0,0,0,0,0,0,0,0,0] }]] } }],
      ['gmdh no order 10', { modelType: 'GMDH', factorNames: ['A','B'], responseName: 'Y', model: { layers: [[{ inputs: [0,1], coeffs: [1,0,0,0,0,0,0,0,0,0] }]] } }],
      ['gmdh layers empty', { modelType: 'GMDH', factorNames: ['A','B'], responseName: 'Y', model: { polynomialOrder: 2, layers: [] } }],
      ['gmdh layer non-array', { modelType: 'GMDH', factorNames: ['A','B'], responseName: 'Y', model: { layers: [5] } }],
      ['gmdh extra fields', { modelType: 'GMDH', factorNames: ['A','B'], responseName: 'Y', model: { polynomialOrder: 2, layers: [[{ inputs: [0,1], coeffs: [1,0,0,0,0,0], extra: () => 1 }]] } }],
      ['tag no grandMean', { modelType: 'Taguchi', factorNames: ['A'], responseName: 'Y', factorLevels: [{ factor: 'A', means: [{ level: 1, meanY: 1 }, { level: 2, meanY: 2 }] }] }],
      ['tag fl null', { modelType: 'Taguchi', factorNames: ['A'], responseName: 'Y', grandMean: 1, factorLevels: [null] }],
      ['tag means non-array', { modelType: 'Taguchi', factorNames: ['A'], responseName: 'Y', grandMean: 1, factorLevels: [{ factor: 'A', means: 5 }] }],
    ];
    let threw = 0;
    for (const [label, input] of cases) {
      const r = safe(() => resolveDOEDeploymentModel(input));
      const b = safe(() => createXBridgesDOEBlock(input, 'n'));
      if (!r.ok || !b.ok) threw++;
      log('legacy ' + label, { r: r.ok ? ('diagnostics' in r.v ? errs(r.v.diagnostics) : { dep: Object.keys(r.v.deployment.gmdh?.layers?.[0]?.[0] ?? {}) }) : 'THROW ' + r.err, b: b.ok ? b.v.success : 'THROW ' + b.err });
    }
    expect(threw).toBe(0);
  });
});
