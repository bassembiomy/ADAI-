// Planner-owned acceptance: requirements judged on values that only the design tool can give (docs/sysmlv2/DESIGN-LINK.md).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startKernel, type KernelHandle } from './kernelTestClient';

let k: KernelHandle;
beforeAll(async () => { k = await startKernel(); }, 90_000);
afterAll(async () => { await k?.stop(); });

const HEAD = `package P {
	private import ScalarValues::*; private import ISQ::*; private import SI::*; private import ADIA::*;
	part def Wheel { attribute mass : MassValue; }
	part def Car { attribute mass : MassValue; attribute width : LengthValue; attribute wheel : LengthValue; attribute count : Real; }
`;
const LINK = '@DesignSource { toolName = "SolidWorks"; uri = "file:///C:/cad/car.SLDASM"; configuration = "Default"; }';
const CAR = `	part car : Car { ${LINK}
		:>> mass { @DesignValue { name = "Mass"; } }
		:>> count { @DesignValue { name = "count"; } }
		:>> wheel = 0.3 [m] { @DesignValue { name = "wheel"; direction = DesignDirection::toDesign; } }
		:>> width = 1.8 [m];
	}
`;
const REQ = (body: string, id = 'R-1', name = 'r') => `	requirement <'${id}'> ${name} { doc /* It shall hold. */ subject c : Car; require constraint { ${body} } }\n	satisfy ${name} by car;\n`;
const file = (text: string) => [{ path: 'm.sysml', text: `${HEAD}${text}}\n` }];
const matrix = async (text: string, design?: any, results?: any) => {
  const reply = await k.call('POST', '/adia/v1/matrix', { files: file(text), design, results });
  expect(reply.status, JSON.stringify(reply.body)).toBe(200);
  return reply.body;
};
const codes = async (text: string) => (await k.call('POST', '/adia/v1/analyze', { files: file(text) })).body.diagnostics.map((d: any) => d.code);
const idOf = (m: any, feature: string, at = 0) => m.designs[at].values.find((v: any) => v.feature === feature).featureId;
const verdict = (m: any, id = 'R-1') => String(m.rows.find((r: any) => r.reqId === id).verdict);
const judge = async (text: string, feature: string, value: any, id = 'R-1') => {
  const first = await matrix(text);
  return matrix(text, { [idOf(first, feature)]: value }).then(m => ({ m, verdict: verdict(m, id), row: m.rows.find((r: any) => r.reqId === id) }));
};

describe('design link', () => {
  it('lists the designs with their values, units and directions', async () => {
    const m = await matrix(CAR + REQ('c.mass <= 200 [kg]'));
    expect(m.designs).toHaveLength(1);
    expect(m.designs[0]).toMatchObject({ name: 'car', toolName: 'SolidWorks', uri: 'file:///C:/cad/car.SLDASM', configuration: 'Default' });
    const by = Object.fromEntries(m.designs[0].values.map((v: any) => [v.feature, v]));
    expect(by.mass).toMatchObject({ name: 'Mass', direction: 'fromDesign', unit: 'kg', value: null });
    expect(by.count).toMatchObject({ direction: 'fromDesign', unit: null });
    expect(by.wheel).toMatchObject({ name: 'wheel', direction: 'toDesign', unit: 'm', value: 0.3 });
    expect(Object.keys(by)).not.toContain('width');
    expect(m.cases).toEqual([]);
  });

  it('decides a requirement without a verification case, and shows the value used', async () => {
    const text = CAR + REQ('c.mass <= 200 [kg]');
    expect(verdict(await matrix(text))).toBe('undetermined');
    const good = await judge(text, 'mass', { value: 180, unit: 'kg' });
    expect(good.verdict).toBe('true');
    expect(good.row.design.verdict).toBe(true);
    expect(JSON.stringify(good.row.design.constraints)).toContain('180');
    expect((await judge(text, 'mass', { value: 200, unit: 'kg' })).verdict).toBe('true');
    expect((await judge(text, 'mass', { value: 215, unit: 'kg' })).verdict).toBe('false');
    expect((await judge(text, 'mass', { value: 215000, unit: 'g' })).verdict).toBe('false');
    expect((await judge(text, 'mass', { value: 180000, unit: 'g' })).verdict).toBe('true');
    expect((await judge(text, 'mass', { value: 180 })).verdict).toBe('true');
  });

  it('gives no verdict without a sound value, and says why', async () => {
    const text = CAR + REQ('c.mass <= 200 [kg]');
    const none = await matrix(text);
    expect(none.rows[0].design.message).toMatch(/not been read/i);
    const failed = await judge(text, 'mass', { error: 'SolidWorks is not installed' });
    expect(failed.verdict).toBe('undetermined');
    expect(failed.row.design.message).toContain('SolidWorks is not installed');
    const wrong = await judge(text, 'mass', { value: 0.1, unit: 'm' });
    expect(wrong.verdict).toBe('undetermined');
    expect(wrong.row.design.message).toMatch(/unit/i);
    expect((await judge(text, 'mass', { value: 1, unit: 'nonsense' })).verdict).toBe('undetermined');
  });

  it('a number without a unit counts only when the model states the unit', async () => {
    const text = CAR + REQ('c.mass <= 200 [kg]') + REQ('c.count <= 5', 'R-2', 's');
    const open = await judge(text, 'mass', { value: 180, unit: '' });
    expect(open.verdict).toBe('undetermined');
    expect(open.row.design.message).toMatch(/unit/i);
    const stated = text.replace('name = "Mass";', 'name = "Mass"; unit = "g";');
    expect((await matrix(stated)).designs[0].values.find((v: any) => v.feature === 'mass').unit).toBe('g');
    expect((await judge(stated, 'mass', { value: 180000, unit: '' })).verdict).toBe('true');
    expect((await judge(stated, 'mass', { value: 215000, unit: '' })).verdict).toBe('false');
    expect((await judge(stated, 'mass', { value: 215, unit: 'kg' })).verdict).toBe('false');
    expect((await judge(text, 'count', { value: 4, unit: '' }, 'R-2')).verdict).toBe('true');
    expect((await judge(text, 'count', { value: 6 }, 'R-2')).verdict).toBe('false');
  });

  it('knows the units the adapters write', async () => {
    const make = (type: string) => `\tpart def Q { attribute q : ${type}; }\n\tpart car : Q { ${LINK} :>> q { @DesignValue { name = "q"; } } }\n\trequirement <'R-1'> r { doc /* It shall hold. */ subject c : Q = car; require constraint { c.q <= LIMIT } }\n`;
    for (const [type, limit, unit, good, bad] of [['LengthValue', '1 [m]', 'mm', 900, 1100], ['AreaValue', '1 [m^2]', 'm²', 0.9, 1.1], ['VolumeValue', '1 [m^3]', 'm³', 0.9, 1.1],
      ['MassValue', '1 [kg]', 'g', 900, 1100], ['LengthValue', '1 [m]', 'in', 39, 40], ['MassDensityValue', '1000 [kg/m^3]', 'kg/m³', 900, 1100]] as const) {
      const text = make(type).replace('LIMIT', limit);
      expect([(await judge(text, 'q', { value: good, unit })).verdict, (await judge(text, 'q', { value: bad, unit })).verdict], `${type} ${unit}`).toEqual(['true', 'false']);
    }
  });

  it('never uses a value typed in the model for what the design gives', async () => {
    const text = CAR.replace(':>> mass {', ':>> mass = 100 [kg] {') + REQ('c.mass <= 200 [kg]');
    expect(verdict(await matrix(text))).toBe('undetermined');
    expect((await judge(text, 'mass', { value: 215, unit: 'kg' })).verdict).toBe('false');
    expect(await codes(text)).toContain('DESIGN_VALUE_TYPED');
    const inType = CAR.replace('attribute mass', 'attribute mass') + REQ('c.mass <= 200 [kg]');
    const typed = file(inType)[0].text.replace('part def Car { attribute mass : MassValue;', 'part def Car { attribute mass : MassValue = 100 [kg];');
    const reply = await k.call('POST', '/adia/v1/matrix', { files: [{ path: 'm.sysml', text: typed }] });
    expect(verdict(reply.body)).toBe('undetermined');
  });

  it('follows the value through other attributes and sums of parts', async () => {
    const wheel = (n: string) => `	part ${n} : Wheel { @DesignSource { toolName = "MATLAB"; uri = "file:///C:/w/${n}.m"; } :>> mass { @DesignValue { name = "m"; } } }\n`;
    const text = `${wheel('a')}${wheel('b')}	part car : Car { :>> mass = a.mass + b.mass; }\n${REQ('c.mass <= 20 [kg]')}`;
    const m = await matrix(text);
    expect(m.designs).toHaveLength(2);
    const ids = [idOf(m, 'mass', 0), idOf(m, 'mass', 1)];
    expect(verdict(await matrix(text, { [ids[0]]: { value: 9, unit: 'kg' }, [ids[1]]: { value: 10, unit: 'kg' } }))).toBe('true');
    expect(verdict(await matrix(text, { [ids[0]]: { value: 9, unit: 'kg' }, [ids[1]]: { value: 12, unit: 'kg' } }))).toBe('false');
    expect(verdict(await matrix(text, { [ids[0]]: { value: 9, unit: 'kg' } }))).toBe('undetermined');
  });

  it('keeps two linked parts of one type apart, and judges the subject a requirement names', async () => {
    const part = (n: string) => `	part ${n} : Car { @DesignSource { toolName = "SolidWorks"; uri = "file:///C:/${n}.SLDPRT"; } :>> mass { @DesignValue { name = "Mass"; } } }\n`;
    const req = (n: string) => `	requirement <'R-${n}'> r${n} { doc /* It shall hold. */ subject c : Car = ${n}; require constraint { c.mass <= 200 [kg] } }\n`;
    const text = part('x') + part('y') + req('x') + req('y');
    const m = await matrix(text);
    const design = { [idOf(m, 'mass', 0)]: { value: 100, unit: 'kg' }, [idOf(m, 'mass', 1)]: { value: 300, unit: 'kg' } };
    const done = await matrix(text, design);
    expect([m.designs[0].name, m.designs[1].name]).toEqual(['x', 'y']);
    expect([verdict(done, 'R-x'), verdict(done, 'R-y')]).toEqual(['true', 'false']);
  });

  it('a link on the definition holds for its usages', async () => {
    const text = `	part def Truck :> Car { ${LINK} :>> mass { @DesignValue { name = "Mass"; } } }\n	part car : Truck;\n${REQ('c.mass <= 200 [kg]')}`;
    expect((await judge(text, 'mass', { value: 215, unit: 'kg' })).verdict).toBe('false');
    expect((await judge(text, 'mass', { value: 115, unit: 'kg' })).verdict).toBe('true');
  });

  it('two satisfiers: false if one fails, open if one is open', async () => {
    const other = CAR.replace('part car', 'part van').replace('car.SLDASM', 'van.SLDASM');
    const text = `${CAR}${other}${REQ('c.mass <= 200 [kg]')}	satisfy r by van;\n`;
    const m = await matrix(text);
    const ids = m.designs.map((d: any) => d.values.find((v: any) => v.feature === 'mass').featureId);
    const at = async (a: number, b?: number) => verdict(await matrix(text, { [ids[0]]: { value: a }, ...(b === undefined ? {} : { [ids[1]]: { value: b } }) }));
    expect([await at(100, 100), await at(100, 300), await at(100), await at(300)]).toEqual(['true', 'false', 'undetermined', 'false']);
  });

  it('typed values stay what they were: no verdict for a requirement the design does not reach', async () => {
    const text = CAR + REQ('c.width <= 2 [m]') + REQ('c.wheel <= 0.4 [m]', 'R-2', 's');
    const m = await matrix(text);
    expect([verdict(m), verdict(m, 'R-2')]).toEqual(['undetermined', 'undetermined']);
    expect(m.rows.map((r: any) => r.design)).toEqual([null, null]);
  });

  it('joins with verification cases, and cases read the design too', async () => {
    const text = `${CAR}${REQ('c.mass <= 200 [kg]')}	verification def V { subject c : Car = car; objective { verify r { subject c = V::c; } } }\n`;
    const m = await matrix(text);
    const id = idOf(m, 'mass');
    expect(String((await matrix(text, { [id]: { value: 215 } })).rows[0].verdict)).toBe('false');
    expect(String((await matrix(text, { [id]: { value: 115 } })).rows[0].verdict)).toBe('true');
    expect(String(m.rows[0].verdict)).toBe('undetermined');
  });

  it('keeps to the standard: a subject gets no type from its value', async () => {
    expect(await codes(`	part car : Car;\n	requirement <'R-1'> r { doc /* It shall hold. */ subject c = car; require constraint { c.mass <= 200 [kg] } }\n`)).toContain('UNRESOLVED');
    expect(await codes('	part car : Car;\n	part p { ref c = car; attribute m = c.mass; }\n')).not.toContain('UNRESOLVED');
  });

  it('works in /evaluate and /expression and refuses bad input', async () => {
    const m = await matrix(CAR + REQ('c.mass <= 200 [kg]'));
    const id = idOf(m, 'mass');
    const files = file(CAR + REQ('c.mass <= 200 [kg]'));
    const value = await k.call('POST', '/adia/v1/expression', { files, contextId: m.designs[0].elementId, expression: 'mass', design: { [id]: { value: 5000, unit: 'g' } } });
    expect(value.body.undetermined).toBeFalsy();
    expect(`${value.body.value} ${value.body.unit}`).toMatch(/^(5 kg|5\.0 kg|5000 g)$/);
    for (const bad of [[], { [id]: 5 }, { [id]: { value: 'x' } }, { [id]: { value: null } }, { 'no-such-id': { value: 1 } }]) {
      expect((await k.call('POST', '/adia/v1/matrix', { files, design: bad })).status, JSON.stringify(bad)).toBe(400);
    }
  });

  it('explains a link that is not complete', async () => {
    expect(await codes('	part car : Car { @DesignSource { toolName = "SolidWorks"; } :>> mass { @DesignValue { name = "Mass"; } } }\n')).toContain('DESIGN_SOURCE');
    expect(await codes('	part car : Car { :>> mass { @DesignValue { name = "Mass"; } } }\n')).toContain('DESIGN_VALUE');
    expect(await codes(`	part car : Car { ${LINK} :>> mass { @DesignValue; } }\n`)).toContain('DESIGN_VALUE');
    const good = await codes(CAR + REQ('c.mass <= 200 [kg]'));
    expect(good.filter((c: string) => /^DESIGN|UNVERIFIED/.test(c))).toEqual([]);
  });
});
