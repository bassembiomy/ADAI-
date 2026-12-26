// @vitest-environment jsdom
/** The SysML v2 report (docs/sysmlv2/REPORT.md) on a model judged by the real kernel. Planner-owned. */
import { existsSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { kernelJar, startKernel, type KernelHandle } from '../kernel/kernelTestClient';
import type { AnalyzeResult, MatrixResult } from '../client/types';
import { judgeMatrix, type Judgement } from '../verification/judgement';
import { buildSysmlV2Report, type SysmlV2ReportInput } from './buildReport';
import { framingOf } from './viewpoints';

const MODEL = `package Pump {
	private import ScalarValues::*;
	private import StandardViewDefinitions::*;
	package Needs {
		part def SafetyEngineer;
		part def Buyer;
		concern def Leakage { doc /* Can the pump leak & hurt <someone>? */ stakeholder se : SafetyEngineer; }
		concern def Noise { doc /* Is it loud? */ }
		viewpoint def SafetyViewpoint { doc /* Shows that the pump is safe. */ frame concern leak : Leakage; }
		viewpoint safety : SafetyViewpoint;
		viewpoint def CostViewpoint { doc /* Shows what it costs. */ stakeholder b : Buyer; }
	}
	package Requirements {
		requirement <'R-1'> massReq { doc /* The pump shall not weigh more than 5 kg. */
			subject p : Structure::Pump; require constraint { p.mass <= 5.0 }
			requirement <'R-1.1'> sealMass { doc /* The seal shall be light. */ require constraint { p.mass <= 5.0 } }
		}
		requirement <'R-2'> flowReq { doc /* The pump shall deliver 10 l/s. */ subject p : Structure::Pump; require constraint { p.rate >= 10.0 } }
		requirement <'R-3'> lifeReq { doc /* The pump shall live long. */ subject p : Structure::Pump; require constraint { p.life >= 9.0 } }
	}
	package Structure {
		part def Seal { doc /* Keeps the water in. */ }
		part def Motor;
		part def Pump {
			attribute mass : Real = 4.0;
			attribute rate : Real = 8.0;
			attribute life : Real;
			part seal : Seal;
			part motor : Motor;
			port inlet { in item water; }
			connect motor to seal;
		}
		part pump : Pump;
		satisfy Requirements::massReq by pump;
		satisfy Requirements::flowReq by pump;
		satisfy Requirements::lifeReq by pump;
	}
	package Behavior {
		action def Start { action prime; action spin; first start then prime; first prime then spin; first spin then done; }
		state def Modes { entry; then off; state off; state on; transition go first off then on; }
	}
	package Verification {
		verification def MassTest { subject p : Structure::Pump; objective { verify Requirements::massReq; } }
		verification def FlowTest { subject p : Structure::Pump; objective { verify Requirements::flowReq; } }
		verification def LifeTest { subject p : Structure::Pump; objective { verify Requirements::lifeReq; } }
	}
	package Views {
		view def SafetyBase { satisfy Needs::safety; }
		view def SafetyDef :> SafetyBase, GeneralView;
		view sealing : SafetyDef { doc /* The parts that hold the pressure. */ expose Structure::Seal; expose Requirements::massReq; }
		view wiring : InterconnectionView { satisfy requirement s : Needs::SafetyViewpoint; expose Structure::Pump; }
		view modes : StateTransitionView { expose Behavior::Modes; }
		view starting : ActionFlowView { expose Behavior::Start; }
		view nothing : GeneralView;
		view filtered : GeneralView { expose Structure::*; filter @SysML::PartUsage; }
		satisfy Needs::safety by filtered;
	}
}
`;

describe.skipIf(!existsSync(kernelJar))('SysML v2 report', () => {
	let kernel: KernelHandle;
	let base: SysmlV2ReportInput;
	let matrix: MatrixResult;
	const files = [{ path: 'model.sysml', text: MODEL }];
	const html = new Map<string, Document>();
	const build = async (more: Partial<SysmlV2ReportInput> = {}) => new DOMParser().parseFromString(await buildSysmlV2Report({ ...base, ...more }), 'text/html');
	const doc = async (scope: SysmlV2ReportInput['scope'], key: string) => { if (!html.has(key)) html.set(key, await build({ scope })); return html.get(key)!; };
	const full = () => doc({ kind: 'full' }, 'full');
	const id = (name: string) => base.elements.find(e => e.qualifiedName === `Pump::${name}`)!.id;
	const text = (node: Element | null) => (node?.textContent ?? '').replace(/\s+/g, ' ').trim();
	const chapters = (d: Document) => [...d.querySelectorAll('[data-chapter]')].map(e => e.getAttribute('data-chapter'));
	const judged = (more = {}): Judgement => judgeMatrix({ matrix, record: null, stale: false, pending: false, failed: '', link: null, ...more });

	beforeAll(async () => {
		kernel = await startKernel();
		const analysis = (await kernel.call('POST', '/adia/v1/analyze', { files })).body as AnalyzeResult;
		expect(analysis.diagnostics.filter(d => d.severity === 'error')).toEqual([]);
		matrix = (await kernel.call('POST', '/adia/v1/matrix', { files })).body as MatrixResult;
		base = {
			projectName: 'Pump <A&B>', author: 'N. N.', generatedAt: new Date(Date.UTC(2026, 11, 25, 10, 0)), files, elements: analysis.elements,
			diagnostics: analysis.diagnostics, layouts: {}, judgement: judged(), scope: { kind: 'full' },
		};
	}, 90_000);
	afterAll(() => kernel?.stop());

	it('orders the chapters around views and viewpoints, without gaps in the numbers', async () => {
		const d = await full();
		// The cost viewpoint has no view: it is reported in the overview, not as an empty chapter.
		expect(chapters(d)).toEqual(['summary', 'viewpoints', 'viewpoint', 'views-unframed', 'requirements', 'structure', 'behavior', 'verification', 'issues', 'appendix']);
		const numbers = [...d.querySelectorAll('[data-chapter]:not([data-chapter="appendix"]) > h2 .sec-no')].map(e => text(e));
		expect(numbers).toEqual(numbers.map((_, i) => String(i + 1)));
	});

	it('finds the viewpoint of a view through its definitions, a typed satisfy and a satisfy by', () => {
		const byId = new Map(base.elements.map(e => [e.id, e]));
		const names = (view: string) => framingOf(byId.get(id(`Views::${view}`))!, base.elements, byId).map(f => f.viewpoint.qualifiedName);
		for (const view of ['sealing', 'wiring', 'filtered']) expect(names(view), view).toEqual(['Pump::Needs::SafetyViewpoint']);
		for (const view of ['modes', 'nothing']) expect(names(view), view).toEqual([]);
	});

	it('frames a viewpoint: purpose, stakeholder, concern, and its views', async () => {
		const chapter = (await full()).querySelector('[data-chapter="viewpoint"]')!;
		for (const part of ['Shows that the pump is safe.', 'SafetyEngineer', 'Can the pump leak & hurt <someone>?']) expect(text(chapter)).toContain(part);
		expect([...chapter.querySelectorAll('[data-view]')].map(e => e.getAttribute('data-view'))).toEqual(['Pump::Views::sealing', 'Pump::Views::wiring', 'Pump::Views::filtered']);
		expect(text(chapter.querySelector('[data-view="Pump::Views::sealing"]'))).toContain('The parts that hold the pressure.');
	});

	it('says what is missing in the views', async () => {
		const d = await full();
		const overview = text(d.querySelector('[data-chapter="viewpoints"]'));
		expect(overview).toMatch(/CostViewpoint.*no view/i);
		expect(overview).toContain('Buyer');
		expect(text(d.querySelector('[data-view="Pump::Views::nothing"]'))).toMatch(/exposes nothing/i);
		expect(text(d.querySelector('[data-view="Pump::Views::filtered"]'))).toMatch(/filter.*@SysML::PartUsage/i);
	});

	it('names a concern that no viewpoint frames', async () => {
		expect(text((await full()).querySelector('[data-chapter="viewpoints"]'))).toMatch(/Noise.*Is it loud\?|no viewpoint.*Noise/i);
	});

	it('says a repeated message once, with all its places', async () => {
		const one = (line: number): any => ({ severity: 'warning', code: 'PORT_UNTYPED', title: 'A port has no type', reason: 'It cannot be checked.', fix: 'Give it a type.', message: `the port 'p${line}' has no type`, file: 'model.sysml', range: { start: 0, end: 1 }, line, column: 1, elementId: null });
		const issues = text((await build({ diagnostics: [one(3), one(4), one(5)] })).querySelector('[data-chapter="issues"]'));
		expect(issues.split('It cannot be checked.').length).toBe(2);
		for (const line of [3, 4, 5]) expect(issues).toContain(`model.sysml:${line}`);
	});

	it('draws every kind of view, with styling that survives alone and no text outside its symbol', async () => {
		const d = await full();
		for (const [view, words] of Object.entries({ sealing: ['Seal', 'massReq'], wiring: ['motor', 'seal'], modes: ['off', 'on'], starting: ['prime', 'spin'] })) {
			const svg = d.querySelector(`[data-view="Pump::Views::${view}"] figure.report-figure svg`)!;
			expect(svg, view).toBeTruthy();
			for (const word of words) expect(text(svg), view).toContain(word);
			expect(svg.outerHTML).not.toMatch(/var\(--|\sclass=|foreignObject|NaN|undefined/);
			expect(Number(svg.getAttribute('width'))).toBeGreaterThan(0);
			expect(svg.getAttribute('viewBox')).toMatch(/^-?[\d.]+ -?[\d.]+ [\d.]+ [\d.]+$/);
			expect(svg.querySelectorAll('[marker-end], [marker-start], path, line').length, view).toBeGreaterThan(0);
			for (const line of svg.querySelectorAll('text[data-max]')) expect(text(line).length * 5.2, `${view}: ${text(line)}`).toBeLessThanOrEqual(Number(line.getAttribute('data-max')));
			expect(svg.querySelectorAll('text[data-max]').length, view).toBeGreaterThan(0);
		}
	});

	it('uses the arrangement the user saved', async () => {
		const place = (x: number) => ({ [id('Views::sealing')]: { [id('Structure::Seal')]: { x: 0, y: 0 }, [id('Requirements::massReq')]: { x, y: 0 } } });
		const width = async (x: number) => Number((await build({ layouts: place(x) })).querySelector('[data-view="Pump::Views::sealing"] svg')!.getAttribute('viewBox')!.split(' ')[2]);
		expect(await width(1400) - await width(700)).toBeCloseTo(700, 0);
		const wide = (await build({ layouts: place(3000) })).querySelector('[data-view="Pump::Views::sealing"] figure')!;
		expect(wide.className).toContain('figure-wide');
	});

	it('prints a text in full below the figure when the symbol is too small for it', async () => {
		const long = 'The parts that hold the pressure over the whole life of the pump and that must be exchanged every two years.';
		const elements = base.elements.map(e => e.id === id('Structure::Seal') ? { ...e, doc: long } : e);
		const view = (await build({ elements })).querySelector('[data-view="Pump::Views::sealing"]')!;
		expect(text(view.querySelector('svg'))).toContain('…');
		expect(text(view)).toContain(long);
	});

	it('counts each requirement once, with the verdict of the matrix', async () => {
		const d = await full();
		const count = Object.fromEntries([...d.querySelectorAll('[data-count]')].map(e => [e.getAttribute('data-count'), Number(text(e))]));
		expect(count).toEqual({ total: 4, pass: 1, fail: 1, undetermined: 1, stale: 0, 'not-verified': 1 });
		for (const [name, verdict, word] of [['massReq', 'pass', 'PASS'], ['flowReq', 'fail', 'FAIL'], ['lifeReq', 'undetermined', 'UNDETERMINED'], ['massReq::sealMass', 'not-verified', 'NOT VERIFIED']]) {
			const spec = d.querySelector(`[data-element="Pump::Requirements::${name}"]`)!;
			const badge = spec.querySelector('.verdict')!;
			expect([name, badge.getAttribute('data-verdict'), text(badge)]).toEqual([name, verdict, word]);
		}
		const flow = text(d.querySelector('[data-element="Pump::Requirements::flowReq"]'));
		for (const part of ['R-2', 'The pump shall deliver 10 l/s.', 'pump', 'FlowTest', '8']) expect(flow).toContain(part);
		const life = d.querySelector('[data-element="Pump::Requirements::lifeReq"]')!;
		const row = matrix.rows.find(r => r.reqId === 'R-3')!;
		expect(text(life)).toContain(base.judgement!.reason(row).replace(/\s+/g, ' ').trim());
	});

	it('leads with what needs attention', async () => {
		const summary = (await full()).querySelector('[data-chapter="summary"]')!;
		const attention = text(summary.querySelector('.attention'));
		expect(attention.indexOf('R-2')).toBeGreaterThanOrEqual(0);
		expect(attention.indexOf('R-2')).toBeLessThan(attention.indexOf('R-3'));
		expect(attention).not.toMatch(/R-1(?!\.)/);
	});

	it('marks results that are older than the model, and never shows them as passed', async () => {
		const cases = matrix.cases.map(c => ({ ...c, tool: { toolName: 'X-Bridges', uri: 'adia://xbridges/main' } }));
		const old: any = { id: 'r', at: '2026-12-01T08:00:00.000Z', signature: 'x', runs: [], matrix: { ...matrix, cases } };
		const judgement = judgeMatrix({ matrix: { ...matrix, cases }, record: old, stale: true, pending: false, failed: '', link: null });
		const d = await build({ judgement });
		expect(text(d.querySelector('[data-element="Pump::Requirements::massReq"] .verdict'))).toBe('STALE');
		expect(text(d.querySelector('[data-count="pass"]'))).toBe('0');
		expect(text(d.querySelector('[data-count="stale"]'))).toBe('3');
		expect(text(d.querySelector('[data-chapter="summary"]'))).toMatch(/older than the model/i);
		// A run result with no run at all is undetermined, not the nominal verdict of the kernel.
		const none = judgeMatrix({ matrix: { ...matrix, cases }, record: null, stale: false, pending: false, failed: '', link: null });
		expect(none.shown(matrix.rows.find(r => r.reqId === 'R-1')!)).toBe('undetermined');
	});

	it('starts the summary with the errors of the model and the text that is not applied', async () => {
		const error: any = { severity: 'error', code: 'UNRESOLVED', message: "cannot resolve 'Sael'", file: 'model.sysml', range: { start: 0, end: 1 }, line: 7, column: 3, elementId: null };
		const d = await build({ diagnostics: [error], drafts: ['model.sysml'] });
		const summary = text(d.querySelector('[data-chapter="summary"]'));
		expect(summary).toMatch(/1 error/);
		expect(summary).toMatch(/not applied/i);
		expect(text(d.querySelector('[data-chapter="issues"]'))).toContain("cannot resolve 'Sael'");
	});

	it('specifies each element once and links every other mention', async () => {
		const d = await full();
		const specified = [...d.querySelectorAll('[data-element]')].map(e => e.getAttribute('data-element'));
		expect(new Set(specified).size).toBe(specified.length);
		for (const name of ['Structure::Pump', 'Structure::Seal', 'Behavior::Start', 'Behavior::Modes', 'Requirements::massReq::sealMass']) expect(specified).toContain(`Pump::${name}`);
		const pump = text(d.querySelector('[data-element="Pump::Structure::Pump"]'));
		for (const part of ['mass', '4.0', 'seal', 'Seal', 'inlet']) expect(pump).toContain(part);
		const target = d.querySelector('[data-element="Pump::Structure::Seal"]')!.id;
		expect(d.querySelectorAll(`[data-view="Pump::Views::sealing"] a[href="#${target}"]`).length).toBeGreaterThan(0);
	});

	it.each([['full', { kind: 'full' }], ['requirements', { kind: 'requirements' }], ['views', null]] as const)('is well formed and readable: %s', async (key, scope) => {
		const d = await doc(scope ?? { kind: 'views', viewIds: [id('Views::sealing')] }, key);
		const ids = [...d.querySelectorAll('[id]')].map(e => e.id);
		expect(ids.filter((x, i) => ids.indexOf(x) !== i)).toEqual([]);
		const known = new Set(ids);
		expect([...d.querySelectorAll('a[href^="#"]')].map(a => a.getAttribute('href')!.slice(1)).filter(x => !known.has(x))).toEqual([]);
		d.querySelectorAll('style').forEach(e => e.remove());
		const all = text(d.body);
		expect(all).not.toMatch(/undefined|\bnull\b|NaN|\[object|[0-9a-f]{8}-[0-9a-f]{4}-/);
		expect(all).toContain('Pump <A&B>');
		// Every chapter is reachable from the contents, and none is empty.
		const toc = new Set([...d.querySelectorAll('.toc a')].map(a => a.getAttribute('href')));
		for (const chapter of d.querySelectorAll('[data-chapter]')) {
			const title = chapter.querySelector('h2')!;
			expect(toc.has(`#${title.id}`), text(title)).toBe(true);
			expect(text(chapter).length, text(title)).toBeGreaterThan(text(title).length + 10);
		}
	});

	it('by viewpoint: only what the chosen views expose', async () => {
		const d = await doc({ kind: 'views', viewIds: [id('Views::sealing')] }, 'views');
		expect([...d.querySelectorAll('[data-view]')].map(e => e.getAttribute('data-view'))).toEqual(['Pump::Views::sealing']);
		expect([...d.querySelectorAll('[data-element]')].map(e => e.getAttribute('data-element')).sort()).toEqual(['Pump::Requirements::massReq', 'Pump::Structure::Seal']);
		expect(text(d.querySelector('[data-count="total"]'))).toBe('1');
		d.querySelectorAll('style').forEach(e => e.remove());
		expect(text(d.body)).not.toMatch(/Modes|flowReq|FlowTest|CostViewpoint/);
	});

	it('requirements only: no views and no structure', async () => {
		const d = await doc({ kind: 'requirements' }, 'requirements');
		expect(chapters(d).filter(c => c !== 'issues')).toEqual(['summary', 'requirements', 'verification', 'appendix']);
		expect(text(d.querySelector('[data-count="total"]'))).toBe('4');
	});

	it('is the same for the same model', async () => {
		expect(await buildSysmlV2Report(base)).toBe(await buildSysmlV2Report(base));
	});
});
