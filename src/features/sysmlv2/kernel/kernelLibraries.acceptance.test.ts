// Planner-owned acceptance: libraries of the user in the kernel (docs/sysmlv2/LIBRARIES.md).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startKernel, type KernelHandle } from './kernelTestClient';

let k: KernelHandle;
beforeAll(async () => { k = await startKernel(); }, 90_000);
afterAll(async () => { await k?.stop(); });

type F = { path: string; text: string };
const post = async (route: string, body: any, status = 200) => {
  const reply = await k.call('POST', `/adia/v1/${route}`, body);
  expect(reply.status, JSON.stringify(reply.body)).toBe(status);
  return reply.body;
};
const analyze = (files: F[]) => post('analyze', { files });
const errors = (r: any) => r.diagnostics.filter((d: any) => d.severity === 'error').map((d: any) => `${d.file}: ${d.message}`);
const idOf = (r: any, qualified: string) => {
  const found = r.elements.find((e: any) => e.qualifiedName === qualified);
  expect(found, qualified).toBeTruthy();
  return found.id as string;
};

const SOURCE = `package Plant {
	private import ISQ::*;
	private import SI::*;
	private import ScalarValues::*;
	package Common { attribute def Grade :> ScalarValues::Integer; }
	package Drives {
		doc /* Motors we use. */
		// tested on the bench
		part def Motor {
			attribute mass : MassValue = 12 [kg];
			attribute count : Integer = 2;
		}
		part def GearMotor :> Plant::Drives::Motor;
		requirement def LightEnough { subject m : Motor; attribute limit : MassValue; require constraint { m.mass <= limit } }
	}
	package Broken { part def Pump { attribute grade : Common::Grade; } }
}
`;
const files: F[] = [{ path: 'model.sysml', text: SOURCE }];
const LIB = '@libraries/Drives@1.0.0/Drives.sysml';
const extract = async (name: string, from = files, status = 200) => post('library/extract', { files: from, elementId: idOf(await analyze(from), name) }, status);
const USER = `package Robot {
	private import Drives::*;
	private import SI::*;
	part arm { part motor : GearMotor; }
	requirement <'R-1'> light : LightEnough { doc /* The motor shall be light. */ subject m : Motor; :>> limit = 15 [kg]; }
	satisfy light by arm.motor;
}
`;

describe('taking a package out as a library', () => {
  it('gives a library package that stands on its own', async () => {
    const lib = await extract('Plant::Drives');
    expect(lib).toMatchObject({ name: 'Drives', uses: [], missing: [] });
    expect(lib.text).toMatch(/^\s*library package Drives\b/m);
    expect(lib.text).toContain('Motors we use.'); expect(lib.text).toContain('tested on the bench');
    expect(lib.text).not.toContain('Plant');
    const alone = await analyze([{ path: 'x.sysml', text: lib.text }]);
    expect(errors(alone)).toEqual([]);
    expect(alone.elements.find((e: any) => e.qualifiedName === 'Drives')['@type']).toBe('LibraryPackage');
    expect(alone.elements.map((e: any) => e.qualifiedName)).toEqual(expect.arrayContaining(['Drives::Motor::mass', 'Drives::GearMotor', 'Drives::LightEnough']));
  });
  it('says what is missing instead of giving a broken library', async () => {
    const lib = await extract('Plant::Broken');
    expect(lib.missing).toHaveLength(1);
    expect(lib.missing[0]).toMatchObject({ qualifiedName: 'Plant::Common::Grade' });
    expect(lib.missing[0].usedBy).toContain('grade');
  });
  it('takes packages only', async () => {
    const reply = await extract('Plant::Drives::Motor', files, 422);
    expect(reply.error.reason).toBeTruthy(); expect(reply.error.fix).toBeTruthy();
  });
  it('names the libraries it uses', async () => {
    const lib = await extract('Plant::Drives');
    const arms = [{ path: 'm.sysml', text: 'package Mine { package Arms { private import Drives::*; part def Arm { part motor : Motor; } } }\n' }, { path: LIB, text: lib.text }];
    const reply = await extract('Mine::Arms', arms);
    expect(reply).toMatchObject({ name: 'Arms', missing: [], uses: [{ name: 'Drives', version: '1.0.0' }] });
  });
});

describe('a used library', () => {
  let used: F[];
  beforeAll(async () => { used = [{ path: 'model.sysml', text: USER }, { path: LIB, text: (await extract('Plant::Drives')).text }]; });
  it('works in another model, with its values and requirements', async () => {
    expect(errors(await analyze(used))).toEqual([]);
    const row = (await post('matrix', { files: used })).rows.find((r: any) => r.reqId === 'R-1');
    expect(row.satisfiedBy).toHaveLength(1);
    // The value comes from the library: a heavier motor there changes the verdict here.
    const verdict = async (limit: string) => {
      const at = used.map(f => ({ ...f, text: f.text.replace('limit = 15', `limit = ${limit}`) }));
      const r = await analyze(at);
      return String((await post('evaluate', { files: at, targetId: r.elements.find((e: any) => e['@type'] === 'SatisfyRequirementUsage').id })).verdict);
    };
    expect(await verdict('15')).toBe('true');
    expect(await verdict('11')).toBe('false');
  });
  it('is read-only for every edit', async () => {
    const r = await analyze(used);
    const motor = idOf(r, 'Drives::Motor');
    const ops = [
      { type: 'rename', id: motor, name: 'X' }, { type: 'delete', id: motor, force: true }, { type: 'create', ownerId: motor, kind: 'attribute', name: 'a' },
      { type: 'set', id: motor, field: 'doc', value: 'x' }, { type: 'replaceText', file: LIB, text: '' }, { type: 'removeFile', path: LIB },
      { type: 'addFile', path: '@libraries/Other@1.0.0/Other.sysml' }, { type: 'move', id: idOf(r, 'Robot::arm'), ownerId: idOf(r, 'Drives') },
      { type: 'replaceBody', id: motor, text: '' }, { type: 'move', id: motor, ownerId: idOf(r, 'Robot') },
    ];
    for (const op of ops) {
      const reply = await post('edit', { files: used, op }, 422);
      expect(reply.error.code, JSON.stringify(op)).toBe('LIBRARY_READ_ONLY');
      expect(reply.error.fix).toBeTruthy();
    }
    const fine = await post('edit', { files: used, op: { type: 'create', ownerId: idOf(r, 'Robot::arm'), kind: 'part', name: 'second', typedBy: 'Drives::Motor' } });
    expect(fine.files.find((f: F) => f.path === LIB).text).toBe(used[1].text);
    expect(errors(fine)).toEqual([]);
  });
  it('gives no remarks about what is inside it, but errors', async () => {
    const weak = 'library package W { requirement def R; part def P; requirement loose; part x; }\n';
    const own = await analyze([{ path: 'w.sysml', text: weak }]);
    expect(own.diagnostics.length).toBeGreaterThan(0);
    const model = { path: 'm.sysml', text: 'package M { part p : W::P; }\n' };
    const at = '@libraries/W@1.0.0/W.sysml';
    expect((await analyze([model, { path: at, text: weak }])).diagnostics.filter((d: any) => d.file === at)).toEqual([]);
    expect((await post('matrix', { files: [model, { path: at, text: weak }] })).rows).toEqual([]);
    expect(errors(await analyze([model, { path: at, text: 'library package W { part def P :> Nowhere; }\n' }])).length).toBe(1);
  });
});
