/**
 * DOE review acceptance tests, WP-B: worker client, surface evaluation (worker and PlotlyPlots main-thread fallback),
 * App result mapping. Findings: docs/doe-review/FINDINGS.md (DOE-R06, R07, R08, R10 plot part, R11).
 *
 * Expected values are closed forms of hand-written deployment models (never read back from the code under test).
 *
 * Run: npx vitest run src/services/doeWorkerClient.review.acceptance.test.ts
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

vi.mock('react-plotly.js', () => ({ default: () => null }));

import { DOEWorkerClient } from './doeWorkerClient';
import { evaluateSurfaceGrid, handleDOEWorkerMessage } from '../engine/doe/doeWorker';
import { fitRSM, fitGMDH, fitTaguchi } from '../engine/doe/statistics';
import { evaluateDOEModel } from '../engine/doe/modelEvaluator';
import { preparePlotlyDataAndLayout } from '../components/doe/PlotlyPlots';

/** Behaves like the browser worker of doeWorker.ts: structured-clones the request, posts progress, then the result. */
class FakeWorker {
  onmessage: any = null;
  onerror: any = null;
  postMessage(req: any) {
    const cloned = structuredClone(req); // throws DataCloneError like the real postMessage
    queueMicrotask(async () => {
      if (cloned.taskType === 'cancel') return;
      this.onmessage?.({ data: { requestId: cloned.requestId, taskType: cloned.taskType, ok: true, progress: 0.5 } });
      const res = await handleDOEWorkerMessage(cloned, (p) => this.onmessage?.({ data: { requestId: cloned.requestId, taskType: cloned.taskType, ok: true, progress: p } }));
      this.onmessage?.({ data: structuredClone(res) });
    });
  }
  terminate() {}
}

const base = { schemaVersion: 1 as const, trainingRowCount: 10, metrics: {} };
// y = 1 + 2a + 3b + 0.5 c^2
const rsm3: any = {
  ...base, modelType: 'RSM', factorOrder: ['a', 'b', 'c'], responseName: 'y',
  rsm: { intercept: 1, terms: [
    { name: 'a', factors: [0], powers: [1], coeff: 2 },
    { name: 'b', factors: [1], powers: [1], coeff: 3 },
    { name: 'c²', factors: [2], powers: [2], coeff: 0.5 },
  ] },
};
const rsm3Closed = (a: number, b: number, c: number) => 1 + 2 * a + 3 * b + 0.5 * c * c;
// c spans [50, 62] -> midpoint 56
const data3 = Array.from({ length: 30 }, (_, i) => {
  const a = (i % 5) + 1, b = ((i * 3) % 7) + 1, c = 50 + ((i * 11) % 13);
  return [a, b, c, rsm3Closed(a, b, c)];
});
const headers3 = ['a', 'b', 'c', 'y'];
const asResult = (deployment: any) => ({ modelType: deployment.modelType, factorNames: deployment.factorOrder, responseName: deployment.responseName, diagnostics: [], deployment });
const surface = (results: any, holdValues: number[], modelType: any = 'RSM', data = data3, headers = headers3) =>
  evaluateSurfaceGrid({ type: 'surface', data, results, factors: { x: 0, y: 1 }, headers, holdValues, modelType, gridRes: 4 });

const rows2: number[][] = [];
for (const a of [10, 15, 20, 25, 30]) for (const b of [100, 150, 200]) rows2.push([a, b, 3 + 0.5 * a - 0.02 * b + 0.01 * a * a + 0.0003 * b * b - 0.004 * a * b]);
const headers2 = ['a', 'b', 'y'];

describe('WP-B DOE-R06 worker client: progress messages never settle the request', () => {
  it('DOE-R06 computeSurface WITHOUT onProgress resolves with the grid, not with undefined on the first progress message', async () => {
    const client = new DOEWorkerClient(() => new FakeWorker() as any);
    const res: any = fitRSM({ headers: headers2, data: rows2 });
    const out: any = await client.runTaskWithId('computeSurface', { type: 'surface', data: rows2, results: res, factors: { x: 0, y: 1 }, headers: headers2, holdValues: [], modelType: 'RSM', gridRes: 4 }).promise;
    expect(out?.zGrid?.length).toBe(5);
    expect(out.zGrid.every((r: number[]) => r.length === 5)).toBe(true);
  });

  it('DOE-R06 regression: WITH onProgress the callback is called and the promise resolves with the grid', async () => {
    const client = new DOEWorkerClient(() => new FakeWorker() as any);
    const res: any = fitRSM({ headers: headers2, data: rows2 });
    const seen: number[] = [];
    const out: any = await client.computeSurface({ type: 'surface', data: rows2, results: res, factors: { x: 0, y: 1 }, headers: headers2, holdValues: [], modelType: 'RSM', gridRes: 4 }, (p) => seen.push(p));
    expect(seen.length).toBeGreaterThan(0);
    expect(out.zGrid.length).toBe(5);
  });
});

describe('WP-B DOE-R07 GMDH results stay structured-cloneable', () => {
  const gmdhRows: number[][] = [];
  for (const a of [1, 2, 3, 4]) for (const b of [1, 2, 3, 4]) gmdhRows.push([a, b, a * b + a]);

  it('DOE-R07 a GMDH result from the client can be structured-cloned and still offers a callable predict', async () => {
    const res: any = await new DOEWorkerClient(null).fitGMDH({ headers: headers2, data: gmdhRows });
    expect(() => structuredClone(res)).not.toThrow();
    expect(typeof res.details.model.predict).toBe('function');
    const x = [2, 3];
    expect(Math.abs(res.details.model.predict(x) - evaluateDOEModel(res.deployment, x))).toBeLessThan(1e-9);
  });

  it('DOE-R07 computeSurface with that GMDH result is posted to the worker and resolves (no swallowed DataCloneError); grid == evaluator (1e-9)', async () => {
    const res: any = await new DOEWorkerClient(null).fitGMDH({ headers: headers2, data: gmdhRows });
    const client = new DOEWorkerClient(() => new FakeWorker() as any);
    const g: any = await client.computeSurface({ type: 'surface', data: gmdhRows, results: res, factors: { x: 0, y: 1 }, headers: headers2, holdValues: [], modelType: 'GMDH', gridRes: 4 }, () => {});
    let worst = 0;
    g.yRange.forEach((yv: number, j: number) => g.xRange.forEach((xv: number, i: number) => {
      worst = Math.max(worst, Math.abs(g.zGrid[j][i] - evaluateDOEModel(res.deployment, [xv, yv])));
    }));
    expect(worst).toBeLessThan(1e-9);
  });
});

describe('WP-B DOE-R11 surface worker evaluates the canonical deployment, holds unplotted factors at their midpoint, never substitutes 0', () => {
  it('DOE-R11 3-factor RSM with no hold value for c: c is held at the data midpoint 56 (spec section 5), z = 1 + 2a + 3b + 0.5*56^2', () => {
    const g = surface(asResult(rsm3), []);
    g.yRange.forEach((yv, j) => g.xRange.forEach((xv, i) => expect(Math.abs(g.zGrid[j][i] - rsm3Closed(xv, yv, 56))).toBeLessThan(1e-9)));
  });

  it('DOE-R11 an explicit hold value is used: c = 60 gives z = 1 + 2a + 3b + 1800', () => {
    const g = surface(asResult(rsm3), [0, 0, 60]);
    g.yRange.forEach((yv, j) => g.xRange.forEach((xv, i) => expect(Math.abs(g.zGrid[j][i] - rsm3Closed(xv, yv, 60))).toBeLessThan(1e-9)));
  });

  it('DOE-R11 a deployment with a NaN coefficient gives an all-NaN grid (not a finite surface with the term dropped)', () => {
    const bad = JSON.parse(JSON.stringify(rsm3));
    bad.rsm.terms[1].coeff = NaN;
    expect(surface(asResult(bad), []).zGrid.flat().every(Number.isNaN)).toBe(true);
  });

  it('DOE-R11 a legacy result whose Beta holds NaN (no deployment) gives an all-NaN grid (no beta || 0)', () => {
    const legacy = { modelType: 'RSM', factorNames: ['a', 'b'], responseName: 'y', Beta: [1, 2, NaN, 4, 5, 6] };
    const data = [[0, 0, 1], [2, 3, 2], [1, 1, 3], [2, 0, 4], [0, 3, 5], [1, 2, 6]];
    expect(surface(legacy, [], 'RSM', data, ['a', 'b', 'y']).zGrid.flat().every(Number.isNaN)).toBe(true);
  });

  it('DOE-R11 regression: a valid legacy Beta (no deployment) still plots z = 1 + 2x + 3y + 4x^2 + 5y^2 + 6xy', () => {
    const legacy = { modelType: 'RSM', factorNames: ['a', 'b'], responseName: 'y', Beta: [1, 2, 3, 4, 5, 6] };
    const data = [[0, 0, 1], [2, 3, 2], [1, 1, 3], [2, 0, 4], [0, 3, 5], [1, 2, 6]];
    const g = surface(legacy, [], 'RSM', data, ['a', 'b', 'y']);
    g.yRange.forEach((y, j) => g.xRange.forEach((x, i) => expect(Math.abs(g.zGrid[j][i] - (1 + 2 * x + 3 * y + 4 * x * x + 5 * y * y + 6 * x * y))).toBeLessThan(1e-9)));
  });

  it('DOE-R11 a refused GMDH payload (10-coefficient neuron under polynomialOrder 2) with a callable predict gives an all-NaN grid, not the live predict value', () => {
    const legacy = {
      modelType: 'GMDH', factorNames: ['a', 'b'], responseName: 'y',
      model: { config: { polynomialOrder: 2 }, layers: [[{ inputs: [0, 1], coeffs: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] }]], predict: () => 42 },
    };
    const data = [[0, 0, 1], [2, 3, 2], [1, 1, 3], [2, 0, 4], [0, 3, 5], [1, 2, 6]];
    expect(surface(legacy, [], 'GMDH', data, ['a', 'b', 'y']).zGrid.flat().every(Number.isNaN)).toBe(true);
  });

  it('DOE-R11 Taguchi without factor levels or deployment gives an all-NaN grid (not grandMean 0)', () => {
    expect(surface({ modelType: 'Taguchi' }, [0, 0], 'Taguchi', rows2.map(r => [r[0], r[1], r[2]]), headers2).zGrid.flat().every(Number.isNaN)).toBe(true);
  });

  it('DOE-R11 a Taguchi result carrying only its deployment uses nearest levels: (1,1) -> 11 - 1 - 2 = 8 and (2,2) -> 11 + 1 + 2 = 14', () => {
    const tag: any = { ...base, modelType: 'Taguchi', factorOrder: ['a', 'b'], responseName: 'y', taguchi: { grandMean: 11, factorLevels: [
      { factorName: 'a', levels: [{ level: 1, meanY: 10 }, { level: 2, meanY: 12 }] },
      { factorName: 'b', levels: [{ level: 1, meanY: 9 }, { level: 2, meanY: 13 }] },
    ] } };
    const data = [[1, 1, 8], [1, 2, 12], [2, 1, 10], [2, 2, 14]];
    const g = surface(asResult(tag), [], 'Taguchi', data, ['a', 'b', 'y']);
    expect(g.zGrid[0][0]).toBe(8);
    expect(g.zGrid[4][4]).toBe(14);
  });
});

describe('WP-B DOE-R11 / R10 PlotlyPlots main-thread fallback follows the same rules', () => {
  const plot = (results: any, holdValues: number[]) => preparePlotlyDataAndLayout({ type: 'surface', data: data3, results, factors: { x: 0, y: 1 }, headers: headers3, holdValues, modelType: 'RSM' } as any);

  it('DOE-R11 the synchronous surface evaluates the deployment with c held at its midpoint 56', () => {
    const out = plot(asResult(rsm3), []);
    expect(out.diagnosticState).toBeUndefined();
    const tr = out.plotData[0];
    for (const [j, i] of [[0, 0], [20, 13], [40, 40]]) expect(Math.abs(tr.z[j][i] - rsm3Closed(tr.x[i], tr.y[j], 56))).toBeLessThan(1e-9);
  });

  it('DOE-R11 the synchronous surface of a deployment with a NaN coefficient is refused (diagnosticState), not drawn with the term dropped', () => {
    const bad = JSON.parse(JSON.stringify(rsm3));
    bad.rsm.terms[0].coeff = null;
    expect(plot(asResult(bad), []).diagnosticState).toBeDefined();
  });

  it('DOE-R10 Taguchi S/N main-effects plot shows an undefined level SNR as a gap (null), not as 0 dB', () => {
    const results = { modelType: 'Taguchi', details: { factorLevels: [{ factorName: 'a', means: [{ level: 1, meanY: 10 }, { level: 2, meanY: 12, snr: 3 }] }], grandMeanSN: 3 } };
    const out = preparePlotlyDataAndLayout({ type: 'taguchi_main_sn', data: [[1, 10], [2, 12]], results, factors: { x: 0, y: 1 }, headers: ['a', 'y'], holdValues: [], modelType: 'Taguchi' } as any);
    expect(out.plotData[0].y).toEqual([null, 3]);
  });
});

describe('WP-B DOE-R08 App result mapping keeps the canonical per-row arrays', () => {
  const modPath = '../engine/doe/legacyCompatible';
  const load = async () => (await import(/* @vite-ignore */ modPath)) as { toLegacyCompatibleResult: (res: any, actuals: number[], extras?: any) => any };

  it('DOE-R08 RSM: residuals, fits, Beta and Beta_coded come from the fit (not undefined); residual_i = actual_i - fit_i', async () => {
    const { toLegacyCompatibleResult } = await load();
    const res: any = fitRSM({ headers: headers2, data: rows2 });
    const actuals = rows2.map(r => r[2]);
    const out = toLegacyCompatibleResult(res, actuals);
    expect(out.canonicalResult).toBe(res);
    expect(out.type).toBe('RSM');
    expect(out.residuals).toEqual(res.residuals);
    expect(out.fits).toEqual(res.predictions);
    expect(out.Beta).toEqual(res.details.physicalCoefficients);
    expect(out.Beta_coded).toEqual(res.details.codedCoefficients);
    expect(out.R2).toBe(res.rSquared);
    expect(out.actuals).toEqual(actuals);
    out.residuals.forEach((r: number, i: number) => expect(Math.abs(r - (actuals[i] - out.fits[i]))).toBeLessThan(1e-12));
    const plotOut = preparePlotlyDataAndLayout({ type: 'residuals', data: rows2, results: out, factors: { x: 0, y: 1 }, headers: headers2, holdValues: [], modelType: 'RSM' } as any);
    expect(plotOut.diagnosticState).toBeUndefined();
  });

  it('DOE-R08 GMDH and Taguchi: residuals and fits present; GMDH model, Taguchi snRatios / factorLevels / grandMean / objective carried', async () => {
    const { toLegacyCompatibleResult } = await load();
    const g: any = fitGMDH({ headers: ['A', 'B', 'C', 'Y'], data: Array.from({ length: 36 }, (_, i) => { const a = 1 + (i % 3), b = 10 + 10 * (i % 4), c = 0.1 + 0.4 * (i % 5); return [a, b, c, 2 * a - 0.1 * b + 3 * c + 0.3 * a * a]; }) });
    const go = toLegacyCompatibleResult(g, g.predictions.map((p: number, i: number) => p + g.residuals[i]));
    expect(go.type).toBe('GMDH');
    expect(go.model).toBe(g.details.model);
    expect(go.residuals).toEqual(g.residuals);
    expect(go.fits).toEqual(g.predictions);
    const t: any = fitTaguchi({ headers: ['a', 'y'], data: [[1, 2], [1, 4], [2, 3], [2, 3]], objective: 'larger' });
    const to = toLegacyCompatibleResult(t, [2, 4, 3, 3], { objective: 'larger', targetValue: 10 });
    expect(to.type).toBe('Taguchi');
    expect(to.residuals).toEqual(t.residuals);
    expect(to.fits).toEqual(t.predictions);
    expect(to.snRatios).toEqual(t.details.snRatios);
    expect(to.factorLevels).toEqual(t.details.factorLevels);
    expect(to.grandMean).toBe(3); // (mean(2,4) + mean(3,3)) / 2
    expect(to.objective).toBe('larger');
    expect(to.targetValue).toBe(10);
  });

  it('DOE-R08 App.tsx calculateRSM / calculateGMDH / calculateTaguchi use toLegacyCompatibleResult and read no non-existent detail fields', () => {
    const app = readFileSync(join(__dirname, '..', 'App.tsx'), 'utf8');
    expect((app.match(/toLegacyCompatibleResult\(/g) || []).length).toBeGreaterThanOrEqual(3);
    for (const stale of ['res.details?.residuals', 'res.details?.predicted', 'res.details?.Beta,', 'res.details?.Beta_coded']) expect(app).not.toContain(stale);
  });
});
