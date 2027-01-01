/**
 * Planner-owned acceptance. Two mistakes that left a verification UNDETERMINED without a word: a name in a condition that
 * means a quantity of the library (ISQ::power) instead of a value of the model, and a number type for a value with a unit.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { startKernel, type KernelHandle } from './kernelTestClient';

let kernel: KernelHandle;
beforeAll(async () => { kernel = await startKernel(); }, 90_000);
afterAll(() => kernel?.stop());

const CODES = ['LIBRARY_QUANTITY_AS_VALUE', 'NUMBER_FOR_QUANTITY'];
const post = async (path: string, text: string, extra = {}) => (await kernel.call('POST', path, { files: [{ path: 'm.sysml', text }], ...extra })).body as any;
const diagnostics = async (text: string) => (await post('/adia/v1/analyze', text)).diagnostics as any[];
const ours = async (text: string) => (await diagnostics(text)).filter(item => CODES.includes(item.code));
const errors = async (text: string) => (await diagnostics(text)).filter(item => item.severity === 'error').map(item => item.message);
const apply = (text: string, repair: any) => [...repair.edits].sort((a: any, b: any) => b.start - a.start).reduce((now: string, edit: any) => now.slice(0, edit.start) + edit.text + now.slice(edit.end), text);
const marked = (text: string, item: any) => text.slice(item.range.start, item.range.end);

/* The model of the user, shortened: X-Bridges measures 1800, the matrix said UNDETERMINED. */
const USER = `package Model {
	private import ScalarValues::*;
	private import ISQ::*;
	private import SI::*;
	package Requirements {
		requirement <r> power_check {
			attribute req : Integer = 1800[SI::W];
			require constraint powerr {
				req==power
			}
		}
		satisfy Model::Requirements::power_check by Model::Structure::Heater;
	}
	package Structure {
		part Heater {
			attribute power : Integer = 1800[SI::W];
		}
	}
	package Verification {
		verification def ss {
			metadata AnalysisTooling::ToolExecution { toolName = "X-Bridges"; uri = "adia://xbridges/main"; }
			attribute measured_req : ScalarValues::Integer {
				metadata AnalysisTooling::ToolVariable { name = "c.out"; }
			}
			objective {
				verify Model::Requirements::power_check {
					attribute :>> req = measured_req;
				}
			}
		}
	}
}
`;
const verdict = async (text: string, measured: number) => {
    const { cases } = await post('/adia/v1/matrix', text);
    const id = cases.find((item: any) => item.name === 'ss').id;
    return (await post('/adia/v1/matrix', text, { results: { [id]: { overrides: { measured_req: measured } } } })).rows[0];
};

describe('the model of the user', () => {
    it('says what is wrong, at the place where it is written', async () => {
        const found = await ours(USER);
        expect(found.every(item => item.severity === 'warning' && item.category === 'correctness' && item.fix && item.reason)).toBe(true);
        const name = found.filter(item => item.code === 'LIBRARY_QUANTITY_AS_VALUE');
        expect(name.map(item => marked(USER, item))).toEqual(['power']);
        expect(name[0].message).toMatch(/'power'.*ISQ/);
        const numbers = found.filter(item => item.code === 'NUMBER_FOR_QUANTITY').map(item => item.message);
        expect(numbers.some(message => /'req'.*Integer.*W/.test(message))).toBe(true);
        expect(numbers.some(message => /'power'.*Integer.*W/.test(message))).toBe(true);
    });
    it('the best repair of each, one after the other, leads to a verdict', async () => {
        let text = USER;
        for (let step = 0; step < 8; step++) {
            const open = await ours(text);
            if (!open.length) break;
            expect(open[0].repairs.length, `${open[0].message} has a repair`).toBeGreaterThan(0);
            text = apply(text, open[0].repairs[0]);
            expect(await errors(text), text).toEqual([]);
        }
        expect(await ours(text)).toEqual([]);
        expect(text).not.toContain('Integer');
        expect((await verdict(text, 1800)).verdict).toBe('true');
        expect((await verdict(text, 1700)).verdict).toBe('false');
    });
    it('the matrix says it in words too', async () => {
        const message = (await verdict(USER, 1800)).cells[0].constraints[0].message;
        expect(message).toMatch(/'power'.*library/);
        expect(message).toMatch(/ISQ/);
        const unit = (await verdict(USER.replace('req==power', 'req==Structure::Heater.power'), 1800)).cells[0].constraints[0].message;
        expect(unit).toMatch(/unit/);
        expect(unit).toMatch(/number/);
    });
});

const model = (body: string, head = '') => `package M { private import ScalarValues::*; private import ISQ::*; private import SI::*; ${head}
	part def Heater { attribute power : PowerValue = 1800 [W]; }
	part heater : Heater;
	${body}
}`;

describe('LIBRARY_QUANTITY_AS_VALUE', () => {
    it('offers the feature of the subject first', async () => {
        const text = model('requirement def R { doc /* It shall. */ subject h : Heater; require constraint { power <= 2000 [W] } }');
        const [found] = await ours(text);
        expect(found.code).toBe('LIBRARY_QUANTITY_AS_VALUE');
        const fixed = apply(text, found.repairs[0]);
        expect(fixed).toContain('{ h.power <= 2000 [W] }');
        expect(await errors(fixed)).toEqual([]);
        expect(await ours(fixed)).toEqual([]);
    });
    it('without a subject offers the usage of the model that has such a feature', async () => {
        const text = model('requirement r { doc /* It shall. */ require constraint { power <= 2000 [W] } }');
        const [found] = await ours(text);
        const fixed = apply(text, found.repairs[0]);
        expect(fixed).toContain('heater.power <= 2000 [W]');
        expect(await errors(fixed)).toEqual([]);
        expect(await ours(fixed)).toEqual([]);
    });
    it('offers nothing that does not exist, but still warns', async () => {
        const [found] = await ours(model('requirement r { doc /* It shall. */ require constraint { luminousFlux <= 1 } }'));
        expect(found.code).toBe('LIBRARY_QUANTITY_AS_VALUE');
        expect(found.repairs ?? []).toEqual([]);
    });
    it('also in values, asserted constraints and arguments', async () => {
        expect((await ours(model('attribute double : PowerValue = 2 * power;'))).map(item => item.code)).toEqual(['LIBRARY_QUANTITY_AS_VALUE']);
        expect((await ours(model('part x { assert constraint { power > 1 [W] } }'))).map(item => item.code)).toEqual(['LIBRARY_QUANTITY_AS_VALUE']);
    });
    it('is silent where the name is right', async () => {
        for (const body of [
            'attribute mine :> ISQ::power = 5 [W]; requirement r { doc /* It shall. */ require constraint { mine <= 9 [W] } }',
            'part def B { attribute power : PowerValue; assert constraint { power > 1 [W] } }',
            'part def B2 { attribute :>> ISQ::power; }',
            'attribute e : Real = TrigFunctions::pi * 2.0;',
            'attribute t : CelsiusTemperatureValue = 80 [\'°C_abs\'];',
            'part def C :> Heater { assert constraint { power > 1 [W] } }',
            'attribute a : LengthValue = 5 [mm]; attribute b : SpeedValue = 5 [m/s];',
        ]) expect((await ours(model(body))).filter(item => item.code === 'LIBRARY_QUANTITY_AS_VALUE'), body).toEqual([]);
    });
});

describe('NUMBER_FOR_QUANTITY', () => {
    it('offers the quantity that fits the unit, and marks the type', async () => {
        for (const [declared, unit, type] of [['Integer', 'W', 'PowerValue'], ['Real', 'kg', 'MassValue'], ['Real', 'mm', 'LengthValue'], ['Natural', 's', 'DurationValue'], ['Real', 'V', 'ElectricPotentialValue']]) {
            const text = model(`attribute x : ${declared} = 5 [SI::${unit}];`);
            const found = await ours(text);
            expect(found.map(item => item.code), text).toEqual(['NUMBER_FOR_QUANTITY']);
            expect(marked(text, found[0])).toBe(declared);
            const fixed = apply(text, found[0].repairs[0]);
            expect(fixed).toMatch(new RegExp(`attribute x : (ISQ\\w*::)?${type} = 5`));
            expect(await errors(fixed)).toEqual([]);
            expect((await diagnostics(fixed)).filter(item => ['UNIT', ...CODES].includes(item.code))).toEqual([]);
        }
    });
    it('the repair resolves where ISQ is not imported', async () => {
        const text = 'package P { attribute x : ScalarValues::Real = 5 [SI::W]; }';
        const [found] = await ours(text);
        const fixed = apply(text, found.repairs[0]);
        expect(await errors(fixed)).toEqual([]);
        expect(await ours(fixed)).toEqual([]);
    });
    it('a measured number that is given to a quantity', async () => {
        const text = USER.replace(/: Integer =/g, ': PowerValue =').replace('req==power', 'req==Structure::Heater.power');
        const found = await ours(text);
        expect(found.map(item => item.code)).toEqual(['NUMBER_FOR_QUANTITY']);
        expect(marked(text, found[0])).toBe('ScalarValues::Integer');
        expect(found[0].message).toMatch(/'measured_req'.*'req'/);
        const fixed = apply(text, found[0].repairs[0]);
        expect((await verdict(fixed, 1800)).verdict).toBe('true');
        expect((await verdict(fixed, 1700)).verdict).toBe('false');
    });
    it('is silent for plain numbers, ratios and quantities', async () => {
        for (const body of [
            'attribute n : Integer = 5;', 'attribute r : Real = heater.power / (1 [W]);', 'attribute q : PowerValue = 5 [W];',
            'attribute u = 5 [W];', 'attribute b : Boolean = heater.power > 1 [W];', 'attribute e : Real = 5 [one];', 'attribute k : Real; attribute j : Real = k;',
        ]) expect(await ours(model(body)), body).toEqual([]);
    });
});

it('the reference models have neither of them', async () => {
    for (const [folder, names] of [['air_fryer', ['AirFryerLibrary.sysml', 'AirFryer.sysml']], ['sysmlv2_full_test', ['DroneLibrary.sysml', 'DeliveryDrone.sysml', 'KernelForms.kerml']]] as const) {
        const files = names.map(path => ({ path, text: readFileSync(`models/${folder}/${path}`, 'utf8') }));
        const body = (await kernel.call('POST', '/adia/v1/analyze', { files })).body as any;
        expect(body.diagnostics.filter((item: any) => CODES.includes(item.code)), folder).toEqual([]);
    }
});
