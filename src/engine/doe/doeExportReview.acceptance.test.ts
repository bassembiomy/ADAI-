/**
 * DOE review acceptance tests, WP-C (X-Bridges / V-Lab export, LAPLACE pre-sync, runtime handling of the stored
 * deployment) and WP-D (App export handlers). Findings: docs/doe-review/FINDINGS.md (DOE-R01, R04, R05, R12, R17,
 * R18, R19) plus the parity regressions that hold today and must keep holding.
 *
 * Expected values are hand-written closed forms or the fit's own predictions (parity: the exported block must
 * reproduce the fitted model at 1e-9 after a JSON round trip, spec section 2.2).
 *
 * Run: npx vitest run src/engine/doe/doeExportReview.acceptance.test.ts            (all)
 *      npx vitest run src/engine/doe/doeExportReview.acceptance.test.ts -t "WP-C"  (export / runtime / LAPLACE)
 *      npx vitest run src/engine/doe/doeExportReview.acceptance.test.ts -t "WP-D"  (App export handlers)
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Edge, Node } from '@xyflow/react';
import { fitRSM, fitGMDH, fitTaguchi } from './statistics';
import * as integration from './integration';
import { createXBridgesDOEBlock, createVLabDOEBlock } from './integration';
import { BLOCK_LIBRARY } from '../xbridges/BlockDefinitions';
import { XbridgesEngine } from '../xbridges/XbridgesEngine';
import { Solvers } from '../xbridges/Solvers';
import { VLabPhysicsEngine } from '../vlab/vlabPhysics';
import { blockEquations } from '../vlab/vlabEquations';
import { NonFiniteResidualError, BlockEquationError } from '../vlab/vlabResidualDiagnostics';

// ---- shared fixtures ------------------------------------------------------------------------------------------------
const rows: number[][] = [];
for (const a of [1, 2, 3]) for (const b of [10, 20, 30]) for (const c of [0.1, 0.5, 0.9, 1.3]) {
  rows.push([a, b, c, 4 + 2 * a - 0.1 * b + 3 * c + 0.3 * a * a + 0.001 * b * b - 0.05 * a * b + 0.7 * a * c]);
}
const headers = ['A', 'B', 'C', 'Y'];
const fits: Record<string, () => any> = {
  RSM: () => fitRSM({ headers, data: rows }),
  'GMDH order 2': () => fitGMDH({ headers, data: rows, polynomialOrder: 2 }),
  'GMDH order 3': () => fitGMDH({ headers, data: rows, polynomialOrder: 3 }),
  Taguchi: () => fitTaguchi({ headers, data: rows, objective: 'larger' }),
};

function runXB(nodeData: any, inputs: number[]) {
  const fresh = BLOCK_LIBRARY[nodeData.type](nodeData.id, { ...nodeData.params });
  const doe = { ...fresh, id: nodeData.id, params: { ...nodeData.params, ...fresh.params } };
  const consts = inputs.map((v, i) => ({ id: `c${i + 1}`, type: 'CONSTANT', params: { value: v }, inputs: [], outputs: [{ id: 'out', name: 'out', type: 'auto', direction: 'output', value: v }] }));
  const sink = { id: 'scope1', type: 'Scope', params: { numSignals: 1, bufferSize: 100 }, inputs: [{ id: 'in1', name: 'In 1', type: 'auto', direction: 'input' }], outputs: [] };
  const conns: any[] = inputs.map((_, i) => ({ sourceBlock: `c${i + 1}`, sourcePort: 'out', targetBlock: nodeData.id, targetPort: `in${i + 1}` }));
  conns.push({ sourceBlock: nodeData.id, sourcePort: 'out', targetBlock: 'scope1', targetPort: 'in1' });
  const engine = new XbridgesEngine({ blocks: [sink, doe, ...consts], connections: conns } as any);
  Solvers.runFixedStep(engine, { solver: 'ode4', startTime: 0, stopTime: 0.02, fixedStep: 0.01 } as any);
  const y = engine.getSignalValue(nodeData.id, 'out');
  return Array.isArray(y) ? y[0] : y;
}

const vnode = (id: string, type: string, params: Record<string, unknown> = {}): Node => ({ id, type: 'default', position: { x: 0, y: 0 }, data: { type, params } } as any);
const vedge = (id: string, s: string, sh: string, t: string, th: string): Edge => ({ id, source: s, target: t, sourceHandle: sh, targetHandle: th });
function runVLab(doeNode: any, inputs: number[]) {
  const nodes: Node[] = [...inputs.map((v, i) => vnode(`c${i + 1}`, 'ps_constant', { value: v })), doeNode, vnode('scope', 'scope')];
  const edges: Edge[] = [...inputs.map((_, i) => vedge(`e${i + 1}`, `c${i + 1}`, 'y_s', doeNode.id, `in${i + 1}_t`)), vedge('eo', doeNode.id, 'out_s', 'scope', 'in1_t')];
  const engine = new VLabPhysicsEngine();
  let state: any = null;
  for (let i = 0; i < 2; i++) state = engine.simulateStep(nodes, edges, state, 0.01);
  const raw = state.scopeValues;
  return typeof raw === 'number' ? raw : Number(raw?.value ?? raw);
}

const rel = (a: number, b: number) => Math.abs(a - b) / Math.max(1, Math.abs(b));

// ---- WP-C regressions: parity of fitted models ----------------------------------------------------------------------
describe('WP-C regression: exported block == fit predictions at 1e-9 after a JSON round trip', () => {
  for (const [name, fit] of Object.entries(fits)) {
    it(`parity X-Bridges ${name}: every training row`, () => {
      const res = fit();
      expect(res.deployment).toBeDefined();
      const node: any = JSON.parse(JSON.stringify(createXBridgesDOEBlock(res, 'doe_t')));
      let worst = 0;
      for (let i = 0; i < rows.length; i++) worst = Math.max(worst, rel(runXB(node.data, rows[i].slice(0, 3)), res.predictions[i]));
      expect(worst).toBeLessThan(1e-9);
    });
    it(`parity V-Lab ${name}: sampled rows`, () => {
      const res = fit();
      const node: any = JSON.parse(JSON.stringify(createVLabDOEBlock(res, 'doe_t')));
      let worst = 0;
      for (const i of [0, 5, 11, 17, 30, 35]) worst = Math.max(worst, rel(runVLab(node, rows[i].slice(0, 3)), res.predictions[i]));
      expect(worst).toBeLessThan(1e-9);
    });
  }
});

// ---- WP-C DOE-R04: a present but unusable deployment never falls back to the rounded equation ----------------------
describe('WP-C DOE-R04 stored deployment that cannot be used gives NaN and a diagnostic, never the toFixed(4) equation', () => {
  const data1 = Array.from({ length: 9 }, (_, i) => { const x = 0.37 + i * 1.234567; return [x, 0.123456789 + 3.3333333 * x - 0.0123456 * x * x]; });
  const fit1 = () => fitRSM({ headers: ['x', 'y'], data: data1 }) as any;
  const xbExec = (params: any, ins: number[]) => {
    const blk = BLOCK_LIBRARY['DOE_MODEL']('d', params);
    return blk.execute!(ins, blk.params, blk.state, 0) as any;
  };
  const vlCall = (params: any, x: number) => {
    const ctx: any = { parameters: {} };
    const out = blockEquations['doe_custom']({ across: [x, 0], dAcross: [0, 0], branch: [0], dBranch: [0], state: [], dState: [], ctx, params, ports: ['in1', 'out'], portLabels: { in1: 'x' }, nodeId: 'd' } as any);
    return { residual: out[0], fault: ctx.parameters.d_fault };
  };

  it('DOE-R04 X-Bridges: unparsable deploymentModel -> NaN, typed diagnostic INVALID_DEPLOYMENT_PAYLOAD', () => {
    const node: any = JSON.parse(JSON.stringify(createXBridgesDOEBlock(fit1(), 'd')));
    node.data.params.deploymentModel.value = '{corrupt';
    const r = xbExec(node.data.params, [2.5]);
    expect(Number.isNaN(r.outputs[0])).toBe(true);
    expect(r.error).toBeTruthy();
    expect(r.diagnostic?.code).toBe('INVALID_DEPLOYMENT_PAYLOAD');
    expect(r.diagnostic?.severity).toBe('error');
  });

  it('DOE-R04 X-Bridges: schemaVersion 2 -> NaN with lastFault UNSUPPORTED_SCHEMA_VERSION (no fallback)', () => {
    const node: any = JSON.parse(JSON.stringify(createXBridgesDOEBlock(fit1(), 'd')));
    const dep = JSON.parse(node.data.params.deploymentModel.value);
    dep.schemaVersion = 2;
    node.data.params.deploymentModel.value = JSON.stringify(dep);
    const r = xbExec(node.data.params, [2.5]);
    expect(Number.isNaN(r.outputs[0])).toBe(true);
    expect(r.nextState?.lastFault?.code).toBe('UNSUPPORTED_SCHEMA_VERSION');
  });

  it('DOE-R04 X-Bridges end to end: the corrupt node does not output the rounded-equation value', () => {
    const node: any = JSON.parse(JSON.stringify(createXBridgesDOEBlock(fit1(), 'd')));
    node.data.params.deploymentModel.value = '{corrupt';
    expect(Number.isFinite(runXB(node.data, [2.5]))).toBe(false);
  });

  it('DOE-R04 X-Bridges regression: a legacy block WITHOUT any deploymentModel still evaluates its equation (1 + 2x at 3 = 7)', () => {
    const r = xbExec({ modelType: 'RSM', equation: 'Y = 1 + 2*x', inputNames: ['x'] }, [3]);
    expect(r.outputs[0]).toBe(7);
  });

  it('DOE-R04 V-Lab: unparsable deploymentModel -> residual NaN and fault INVALID_DEPLOYMENT_PAYLOAD', () => {
    const node: any = JSON.parse(JSON.stringify(createVLabDOEBlock(fit1(), 'd')));
    node.data.params.deploymentModel.value = '{corrupt';
    const { residual, fault } = vlCall(node.data.params, 2.5);
    expect(Number.isNaN(residual)).toBe(true);
    expect(fault?.code).toBe('INVALID_DEPLOYMENT_PAYLOAD');
  });

  it('DOE-R04 V-Lab: schemaVersion 2 -> residual NaN and fault UNSUPPORTED_SCHEMA_VERSION', () => {
    const node: any = JSON.parse(JSON.stringify(createVLabDOEBlock(fit1(), 'd')));
    const dep = JSON.parse(node.data.params.deploymentModel.value);
    dep.schemaVersion = 2;
    node.data.params.deploymentModel.value = JSON.stringify(dep);
    const { residual, fault } = vlCall(node.data.params, 2.5);
    expect(Number.isNaN(residual)).toBe(true);
    expect(fault?.code).toBe('UNSUPPORTED_SCHEMA_VERSION');
  });

  it('DOE-R04 V-Lab regression: no deploymentModel at all -> legacy equation still used (residual 0 - (1 + 2*3) = -7)', () => {
    const { residual } = vlCall({ equation: { label: 'Model Equation', value: 'Y = 1 + 2*x', unit: '' } }, 3);
    expect(residual).toBe(-7);
  });
});

// ---- WP-C DOE-R12: stored (loaded) payloads are checked when they run ---------------------------------------------
describe('WP-C DOE-R12 a stored node with a malformed payload does not simulate to a number', () => {
  const corrupted = (coeffs: any[]) => ({ schemaVersion: 1, modelType: 'GMDH', factorOrder: ['a', 'b'], responseName: 'y', trainingRowCount: 3, metrics: {}, gmdh: { polyOrder: 2, layers: [[{ inputs: [0, 1], coeffs }]] } });

  // V-Lab invariant (ruling, Opus tester 2026-11-29): the run never yields a fabricated number. A doe_custom block that
  // cannot evaluate returns NaN and publishes its fault; the solver then raises its typed, recoverable
  // NonFiniteResidualError (F-045), never a BlockEquationError (an equation that threw) and never a value.
  const expectVLabFault = (node: any, inputs: number[], code: string) => {
    let y: number | undefined;
    let err: unknown;
    try { y = runVLab(node, inputs); } catch (e) { err = e; }
    expect(y).toBeUndefined();
    expect(err).toBeInstanceOf(NonFiniteResidualError);
    expect(err).not.toBeInstanceOf(BlockEquationError);
    const d = (err as NonFiniteResidualError).diagnostics.find(x => x.blockId === node.id);
    expect(d).toBeDefined();
    expect(d!.blockType).toBe('doe_custom');
    expect(d!.faultCode).toBe(code);
    expect((err as Error).message).toContain(`Block "${node.id}"`);
    expect((err as Error).message).toContain(code);
  };

  it('DOE-R12 V-Lab: a reopened node whose GMDH neuron has 2 coefficients never simulates to a number (was 7 = 1 + 2*3): typed NonFiniteResidualError naming block d and INVALID_COEFFICIENT_COUNT', () => {
    const stored: any = JSON.parse(JSON.stringify(createVLabDOEBlock(corrupted([1, 2, 3, 4, 5, 6]) as any, 'd')));
    stored.data.deploymentModel = corrupted([1, 2]);
    stored.data.params.deploymentModel.value = JSON.stringify(corrupted([1, 2]));
    expectVLabFault(stored, [3, 4], 'INVALID_COEFFICIENT_COUNT');
  });

  it('DOE-R12 X-Bridges: the same stored payload gives a non-finite output', () => {
    const stored: any = JSON.parse(JSON.stringify(createXBridgesDOEBlock(corrupted([1, 2, 3, 4, 5, 6]) as any, 'd')));
    stored.data.params.deploymentModel.value = JSON.stringify(corrupted([1, 2]));
    expect(Number.isFinite(runXB(stored.data, [3, 4]))).toBe(false);
  });

  it('DOE-R14/R12 V-Lab: a stored RSM term without factors is not an equation crash (no BlockEquationError / TypeError) and never a number: typed NonFiniteResidualError with MALFORMED_TERM_PAYLOAD', () => {
    const good = { schemaVersion: 1, modelType: 'RSM', factorOrder: ['a'], responseName: 'y', trainingRowCount: 1, metrics: {}, rsm: { intercept: 0, terms: [{ name: 't', factors: [0], powers: [1], coeff: 1 }] } };
    const node: any = createVLabDOEBlock(good as any, 'd');
    node.data.params.deploymentModel.value = JSON.stringify({ ...good, rsm: { intercept: 0, terms: [{ name: 't', coeff: 1 }] } });
    expectVLabFault(node, [1], 'MALFORMED_TERM_PAYLOAD');
  });
});

// ---- WP-C DOE-R05: LAPLACE pre-sync uses the structured deployment --------------------------------------------------
describe('WP-C DOE-R05 LAPLACE_TRANSFORM pre-sync takes the exact polynomial from the deployment', () => {
  const dep1: any = { schemaVersion: 1, modelType: 'RSM', factorOrder: ['x'], responseName: 'y', trainingRowCount: 9, metrics: {},
    rsm: { intercept: 0.123456789, terms: [{ name: 'x', factors: [0], powers: [1], coeff: 3.3333333 }, { name: 'x²', factors: [0], powers: [2], coeff: -0.0123456 }] } };
  const depSpeed: any = { schemaVersion: 1, modelType: 'RSM', factorOrder: ['Speed (rpm)', 'Load'], responseName: 'y', trainingRowCount: 9, metrics: {},
    rsm: { intercept: 4.2, terms: [
      { name: 'Speed (rpm)', factors: [0], powers: [1], coeff: 2.5 },
      { name: 'Load', factors: [1], powers: [1], coeff: 7 },
      { name: 'Speed (rpm)²', factors: [0], powers: [2], coeff: -0.75 },
      { name: 'Load²', factors: [1], powers: [2], coeff: 1.5 },
      { name: 'Speed (rpm)·Load', factors: [0, 1], powers: [1, 1], coeff: 0.25 },
    ] } };
  const asResult = (d: any, equation: string) => ({ modelType: 'RSM', factorNames: d.factorOrder, responseName: 'y', equation, diagnostics: [], deployment: d });
  const lapParams = (maxDegree = 3) => ({ mappingType: 'denominator', maxDegree, denominator: [1, 2, 3], numerator: [1] });
  const build = (doeParams: any, maxDegree = 3) => {
    const doe = BLOCK_LIBRARY['DOE_MODEL']('doe1', doeParams);
    const lap = BLOCK_LIBRARY['LAPLACE_TRANSFORM']('lap', lapParams(maxDegree));
    return new XbridgesEngine({ blocks: [{ ...doe, id: 'doe1' }, { ...lap, id: 'lap' }], connections: [{ sourceBlock: 'doe1', sourcePort: 'out', targetBlock: 'lap', targetPort: 'doe' }] } as any);
  };
  const expectPoly = (got: number[], want: number[]) => {
    expect(got.length).toBe(want.length);
    want.forEach((w, i) => expect(Math.abs(got[i] - w)).toBeLessThan(1e-12));
  };

  it('DOE-R05 one factor: denominator == [-0.0123456, 3.3333333, 0.123456789] exactly although the display equation is rounded to 4 decimals', () => {
    const node: any = createXBridgesDOEBlock(asResult(dep1, 'Y = 0.1235 + 3.3333·x - 0.0123·x²') as any, 'doe1');
    expectPoly(build(node.data.params).getBlock('lap')!.params.denominator, [-0.0123456, 3.3333333, 0.123456789]);
  });

  it('DOE-R05 factor name "Speed (rpm)" (not a mathjs identifier), other factors at 0: denominator == [-0.75, 2.5, 4.2], not [1]', () => {
    const eq = 'Y = 4.2000 + 2.5000·Speed (rpm) + 7.0000·Load - 0.7500·Speed (rpm)² + 1.5000·Load² + 0.2500·Speed (rpm)·Load';
    const node: any = createXBridgesDOEBlock(asResult(depSpeed, eq) as any, 'doe1');
    expectPoly(build(node.data.params).getBlock('lap')!.params.denominator, [-0.75, 2.5, 4.2]);
  });

  it('DOE-R05 the shared helper deriveDOELaplacePolynomial returns the ascending coefficients [c0..c3] = [4.2, 2.5, -0.75, 0]', () => {
    const derive = (integration as any).deriveDOELaplacePolynomial;
    expect(typeof derive).toBe('function');
    const node: any = createXBridgesDOEBlock(asResult(depSpeed, 'Y = f') as any, 'doe1');
    const r = derive(node.data.params, 3);
    expect(r.ok).toBe(true);
    expectPoly(r.coefficients, [4.2, 2.5, -0.75, 0]);
  });

  const syncFailed = (engine: XbridgesEngine) => engine.compile().filter(d => d.code === 'DOE_LAPLACE_SYNC_FAILED');

  it('DOE-R05 legacy block (no deployment) whose equation cannot be parsed: compile reports DOE_LAPLACE_SYNC_FAILED on the LAPLACE block and leaves its polynomial unchanged', () => {
    const engine = build({ modelType: { value: 'RSM' }, equation: { value: 'Y = 1 + 2·Speed (rpm)' }, inputNames: { value: ['Speed (rpm)'] } });
    expect(engine.getBlock('lap')!.params.denominator).toEqual([1, 2, 3]);
    const d = syncFailed(engine);
    expect(d.length).toBeGreaterThan(0);
    expect(d[0].severity).toBe('error');
    expect(d[0].blockIds).toContain('lap');
  });

  it('DOE-R05 a model of degree 2 with maxDegree 1 cannot be represented: DOE_LAPLACE_SYNC_FAILED (no silent straight line through x = 0, 1)', () => {
    const node: any = createXBridgesDOEBlock(asResult(dep1, 'Y = 0.1235 + 3.3333·x - 0.0123·x²') as any, 'doe1');
    const engine = build(node.data.params, 1);
    expect(engine.getBlock('lap')!.params.denominator).toEqual([1, 2, 3]);
    expect(syncFailed(engine).length).toBeGreaterThan(0);
  });

  it('DOE-R05 an unparsable deploymentModel does not fall back to the rounded equation: DOE_LAPLACE_SYNC_FAILED', () => {
    const node: any = JSON.parse(JSON.stringify(createXBridgesDOEBlock(asResult(dep1, 'Y = 0.1235 + 3.3333·x - 0.0123·x²') as any, 'doe1')));
    node.data.params.deploymentModel.value = '{corrupt';
    const engine = build(node.data.params);
    expect(engine.getBlock('lap')!.params.denominator).toEqual([1, 2, 3]);
    expect(syncFailed(engine).length).toBeGreaterThan(0);
  });

  it('DOE-R05 regression: a legacy parsable equation still syncs (Y = 2*X1^2 + 3*X1 + 5 -> [2, 3, 5]) and gives no sync diagnostic', () => {
    const engine = build({ modelType: { value: 'RSM' }, equation: { value: 'Y = 2*X1^2 + 3*X1 + 5' }, inputNames: { value: ['X1'] } });
    expectPoly(engine.getBlock('lap')!.params.denominator, [2, 3, 5]);
    expect(syncFailed(engine)).toEqual([]);
  });

  it('DOE-R05 XbridgesEngine and XbridgesWorkspace both use deriveDOELaplacePolynomial (one rule for engine and canvas)', () => {
    const root = join(__dirname, '..', '..');
    for (const f of ['engine/xbridges/XbridgesEngine.ts', 'components/xbridges/XbridgesWorkspace.tsx']) {
      const src = readFileSync(join(root, f), 'utf8');
      expect(src, f).toContain('deriveDOELaplacePolynomial(');
      expect(src, f).not.toContain('getPolynomialCoefficients(equationStr');
    }
  });
});

// ---- WP-C DOE-R17 / R18: ids, positions, ownership of the payload --------------------------------------------------
describe('WP-C DOE-R17 / R18 export identity and ownership', () => {
  it('DOE-R17 20 V-Lab exports in a row get 20 distinct ids and consecutive exports get different positions', () => {
    const res: any = fitRSM({ headers, data: rows });
    const nodes: any[] = Array.from({ length: 20 }, () => createVLabDOEBlock(res));
    expect(new Set(nodes.map(n => n.id)).size).toBe(20);
    expect(nodes[0].position).not.toEqual(nodes[1].position);
  });

  it('DOE-R18 the exported block owns a copy of the deployment: mutating the DOE result afterwards does not change the block', () => {
    const res: any = fitRSM({ headers, data: rows });
    const xb: any = createXBridgesDOEBlock(res, 'x');
    const vl: any = createVLabDOEBlock(res, 'v');
    expect(xb.data.deploymentModel).not.toBe(res.deployment);
    expect(vl.data.deploymentModel).not.toBe(res.deployment);
    const before = xb.data.deploymentModel.rsm.intercept;
    res.deployment.rsm.intercept += 100;
    expect(xb.data.deploymentModel.rsm.intercept).toBe(before);
    expect(vl.data.deploymentModel.rsm.intercept).toBe(before);
  });
});

// ---- WP-D DOE-R01 / R19: App export into the workspace --------------------------------------------------------------
describe('WP-D DOE-R01 / R19 planDOEExportIntoWorkspace (pure) and the App handlers that use it', () => {
  const modPath = './workspaceExport';
  const load = async () => (await import(/* @vite-ignore */ modPath)) as { planDOEExportIntoWorkspace: (a: any) => any };
  const xbNode = () => createXBridgesDOEBlock(fitRSM({ headers, data: rows }) as any, 'doe_xb_1') as any;
  const vlNode = () => createVLabDOEBlock(fitRSM({ headers, data: rows }) as any, 'doe_vl_1') as any;
  const ids = (f: any, key: string) => f.data[key].map((n: any) => n.id);

  it('DOE-R01 existing X-Bridges file that is NOT active: the plan appends the node to it and returns that file as the one to load', async () => {
    const { planDOEExportIntoWorkspace } = await load();
    const files = [
      { id: 'doe1', name: 'DOE', type: 'doe', data: { headers: ['a'] } },
      { id: 'xb1', name: 'X', type: 'xbridges', data: { globalXBridgesNodes: [{ id: 'old', data: { type: 'Gain' } }], globalXBridgesEdges: [] } },
    ];
    const snapshot = JSON.parse(JSON.stringify(files));
    const node = xbNode();
    const plan = planDOEExportIntoWorkspace({ files, activeFileId: 'doe1', openTabIds: ['doe1'], mode: 'xbridges', node, newFileId: 'file_new' });
    expect(plan.isNew).toBe(false);
    expect(plan.targetFile.id).toBe('xb1');
    expect(ids(plan.targetFile, 'globalXBridgesNodes')).toEqual(['old', 'doe_xb_1']);
    expect(plan.files.find((f: any) => f.id === 'xb1')).toEqual(plan.targetFile);
    expect(plan.files.find((f: any) => f.id === 'doe1')).toEqual(snapshot[0]);
    expect(plan.openTabIds).toEqual(expect.arrayContaining(['doe1', 'xb1']));
    expect(files).toEqual(snapshot); // inputs are not mutated
  });

  it('DOE-R01 the active V-Lab file is the target when active; else an open tab of the mode; else the first file of the mode', async () => {
    const { planDOEExportIntoWorkspace } = await load();
    const mk = (id: string) => ({ id, name: id, type: 'vlab', data: { vlabNodes: [], vlabEdges: [] } });
    const files = [mk('vA'), mk('vB'), { id: 'doe1', name: 'D', type: 'doe', data: {} }];
    expect(planDOEExportIntoWorkspace({ files, activeFileId: 'vB', openTabIds: [], mode: 'vlab', node: vlNode(), newFileId: 'n' }).targetFile.id).toBe('vB');
    expect(planDOEExportIntoWorkspace({ files, activeFileId: 'doe1', openTabIds: ['vB'], mode: 'vlab', node: vlNode(), newFileId: 'n' }).targetFile.id).toBe('vB');
    expect(planDOEExportIntoWorkspace({ files, activeFileId: 'doe1', openTabIds: [], mode: 'vlab', node: vlNode(), newFileId: 'n' }).targetFile.id).toBe('vA');
  });

  it('DOE-R19 no file of the mode: a new file holding exactly the exported node (no global X-Bridges nodes copied in)', async () => {
    const { planDOEExportIntoWorkspace } = await load();
    const files = [{ id: 'doe1', name: 'D', type: 'doe', data: {} }];
    const node = xbNode();
    const plan = planDOEExportIntoWorkspace({ files, activeFileId: 'doe1', openTabIds: ['doe1'], mode: 'xbridges', node, newFileId: 'file_new' });
    expect(plan.isNew).toBe(true);
    expect(plan.targetFile).toEqual({ id: 'file_new', name: 'Main X-Bridges', type: 'xbridges', data: { globalXBridgesNodes: [node], globalXBridgesEdges: [] } });
    expect(plan.files.map((f: any) => f.id)).toEqual(['doe1', 'file_new']);
    expect(plan.openTabIds).toEqual(['doe1', 'file_new']);
    const v = planDOEExportIntoWorkspace({ files, activeFileId: 'doe1', openTabIds: [], mode: 'vlab', node: vlNode(), newFileId: 'f2' });
    expect(v.targetFile.name).toBe('Main V-Lab');
    expect(Object.keys(v.targetFile.data).sort()).toEqual(['vlabEdges', 'vlabNodes']);
    expect(v.targetFile.data.vlabNodes).toHaveLength(1);
  });

  it('DOE-R17 repeated export into one file: id de-duplicated (_2, _3) and position offset by 40 per DOE block already there', async () => {
    const { planDOEExportIntoWorkspace } = await load();
    const node = xbNode();
    let files: any[] = [{ id: 'xb1', name: 'X', type: 'xbridges', data: { globalXBridgesNodes: [], globalXBridgesEdges: [] } }];
    const placed: any[] = [];
    for (let k = 0; k < 3; k++) {
      const plan = planDOEExportIntoWorkspace({ files, activeFileId: 'xb1', openTabIds: ['xb1'], mode: 'xbridges', node, newFileId: 'n' });
      files = plan.files;
      placed.push(plan.targetFile.data.globalXBridgesNodes.at(-1));
    }
    expect(placed.map(n => n.id)).toEqual(['doe_xb_1', 'doe_xb_1_2', 'doe_xb_1_3']);
    expect(placed.map(n => n.data.id)).toEqual(['doe_xb_1', 'doe_xb_1_2', 'doe_xb_1_3']);
    expect(placed.map(n => n.position.x - node.position.x)).toEqual([0, 40, 80]);
    expect(placed.map(n => n.position.y - node.position.y)).toEqual([0, 40, 80]);
  });

  it('DOE-R01 App.tsx export handlers use the plan and activate the target from it, not via openFileInTab / switchActiveFile', () => {
    const app = readFileSync(join(__dirname, '..', '..', 'App.tsx'), 'utf8');
    const start = app.indexOf('const handleExportToVLab = ');
    const end = app.indexOf('const onExportToVLab');
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const body = app.slice(start, end);
    expect((body.match(/planDOEExportIntoWorkspace\(/g) || []).length).toBeGreaterThanOrEqual(2);
    expect(body).not.toContain('openFileInTab(');
    expect(body).not.toContain('switchActiveFile(');
    expect(body).toContain('loadStateForFile(');
    expect(body).not.toContain('...(globalXBridgesNodes');
  });
});
