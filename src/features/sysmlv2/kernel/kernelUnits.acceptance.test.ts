// Planner-owned acceptance: unit errors published in the OMG library must not produce wrong verdicts.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startKernel, type KernelHandle } from './kernelTestClient';

let k: KernelHandle; let ctx: string;
const files = [{ path: 'm.sysml', text: 'package A { private import SI::*; private import USCustomaryUnits::*; }' }];
beforeAll(async () => { k = await startKernel(); ctx = (await k.call('POST', '/adia/v1/analyze', { files })).body.elements.find((e: any) => e.name === 'A').id; }, 90_000);
afterAll(async () => { await k?.stop(); });

it.each(['1 [tonne] == 1000 [kg]', "2 ['metric ton'] == 2000 [kg]", '1 [ua] > 1.4959E+11 [m] and 1 [ua] < 1.4960E+11 [m]', "20 ['°C_abs'] == 293.15 [K]", '1 [ft] == 0.3048 [m]',
  '1 [d] == 86400 [s]', '1 [L] == 0.001 [m^3]', "180 ['°'] > 3.1415 [rad] and 180 ['°'] < 3.1416 [rad]"])('%s', async (expression) => {
  const r = (await k.call('POST', '/adia/v1/expression', { files, contextId: ctx, expression })).body;
  expect(r, r.message).toMatchObject({ undetermined: false, value: true });
});
it('publishes the corrections it applies', async () => {
  const h = (await k.call('GET', '/adia/v1/health')).body;
  expect(h.libraryErrata).toEqual(expect.arrayContaining([expect.objectContaining({ element: 'SI::tonne', published: 0.001, corrected: 1000 })]));
});
