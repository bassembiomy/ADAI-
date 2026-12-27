/** The types and units the Parameters tab writes are real ones of the library, and a design with nothing chosen is listed. */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { PARAMETER_TYPES, valueText } from '../design/quantities';
import { startKernel, type KernelHandle } from './kernelTestClient';

let k: KernelHandle;
beforeAll(async () => { k = await startKernel(); }, 90_000);
afterAll(async () => { await k?.stop(); });

const cases = PARAMETER_TYPES.flatMap(type => (type.units.length ? type.units : [undefined]).map(unit => ({ type: type.type, unit })));

it('accepts every type with every unit offered for it, without an import', async () => {
  const lines = cases.map((item, i) => `\tattribute p${i} : ${item.type} = ${valueText('2', item.unit)};`);
  const files = [{ path: 'm.sysml', text: `package M {\n${lines.join('\n')}\n}` }];
  const reply = (await k.call('POST', '/adia/v1/analyze', { files })).body;
  expect(reply.diagnostics).toEqual([]);
  const context = reply.elements.find((e: any) => e.name === 'M').id;
  for (let i = 0; i < cases.length; i++) {
    const value = (await k.call('POST', '/adia/v1/expression', { files, contextId: context, expression: `p${i}` })).body;
    expect(value.undetermined, `${cases[i].type} ${cases[i].unit}: ${value.message}`).toBe(false);
  }
}, 120_000);

it('lists a design whose file is named although nothing is chosen from it yet', async () => {
  const files = [{ path: 'm.sysml', text: `package M {
    part def Car;
    part car : Car { @ADIA::DesignSource { toolName = "T"; uri = "file:///c.json"; } }
    part half : Car { @ADIA::DesignSource { toolName = "T"; } }
}` }];
  const reply = (await k.call('POST', '/adia/v1/matrix', { files })).body;
  expect(reply.designs).toEqual([expect.objectContaining({ name: 'car', uri: 'file:///c.json', values: [] })]);
});
