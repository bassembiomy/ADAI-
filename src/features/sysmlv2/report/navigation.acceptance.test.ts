// @vitest-environment node
/** Navigation of the SysML v2 report and its requirements report (docs/sysmlv2/REPORT.md), in a real browser as the preview shows it. Planner-owned. */
import { existsSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { kernelJar, startKernel, type KernelHandle } from '../kernel/kernelTestClient';
import type { AnalyzeResult, MatrixResult } from '../client/types';
import { judgeMatrix } from '../verification/judgement';
import { buildSysmlV2Report, type SysmlV2ReportInput } from './buildReport';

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

describe.skipIf(!existsSync(kernelJar))('navigation of the SysML v2 report', () => {
	let kernel: KernelHandle;
	let base: SysmlV2ReportInput;
	let browser: Browser;
	let page: Page;
	let frame: Frame;
	const id = (name: string) => base.elements.find(e => e.qualifiedName === `Pump::${name}`)!.id;
	const spec = (name: string) => `[data-element="Pump::${name}"]`;
	const show = async (scope: SysmlV2ReportInput['scope']) => {
		const html = await buildSysmlV2Report({ ...base, scope });
		await page.setContent('<!DOCTYPE html><html><body style="margin:0"><iframe id="preview" sandbox="allow-scripts allow-same-origin allow-popups allow-modals" style="width:1000px;height:760px;border:0"></iframe></body></html>');
		await page.$eval('#preview', (el, doc) => { (el as HTMLIFrameElement).srcdoc = doc as string; }, html);
		await page.waitForFunction(() => {
			const d = (document.getElementById('preview') as HTMLIFrameElement).contentDocument;
			return !!d && d.readyState === 'complete' && !!d.querySelector('.report-nav');
		});
		frame = (await (await page.$('#preview'))!.contentFrame())!;
	};
	const settle = () => page.waitForTimeout(120);
	const scrollY = () => frame.evaluate(() => Math.round(window.scrollY));
	const nav = async (action: string) => { await frame.click(`.report-nav [data-nav="${action}"]`); await settle(); };
	/** Follows a link found by selector as a reader does, checks where it lands, and comes back to the same place. */
	const followAndReturn = async (selector: string, target: string) => {
		const link = await frame.$(selector);
		expect(link, selector).not.toBeNull();
		await frame.evaluate(s => document.querySelector(s)!.scrollIntoView({ block: 'center' }), selector);
		await settle();
		const from = await scrollY();
		await frame.evaluate(s => { const a = document.querySelector(s)!; (a.querySelector('rect,text,path') ?? a).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); }, selector);
		await settle();
		const at = await frame.evaluate(s => ({ top: document.querySelector(s)!.getBoundingClientRect().top, bar: document.querySelector('.report-nav')!.getBoundingClientRect().bottom, end: window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2 }), target);
		expect(at.top, `${selector} lands on ${target}`).toBeGreaterThanOrEqual(at.bar - 2);
		if (!at.end) expect(at.top, `${selector} lands on ${target}`).toBeLessThan(300);
		await nav('back');
		expect(Math.abs(await scrollY() - from)).toBeLessThanOrEqual(2);
	};
	/** The link of `area` that leads to `target`. */
	const linkTo = async (area: string, target: string) => {
		const anchor = await frame.$eval(target, e => e.id);
		return `${area} a[href="#${anchor}"]`;
	};

	beforeAll(async () => {
		kernel = await startKernel();
		const files = [{ path: 'model.sysml', text: MODEL }];
		const analysis = (await kernel.call('POST', '/adia/v1/analyze', { files })).body as AnalyzeResult;
		const matrix = (await kernel.call('POST', '/adia/v1/matrix', { files })).body as MatrixResult;
		base = {
			projectName: 'Pump', author: '', generatedAt: new Date(Date.UTC(2026, 11, 25)), files, elements: analysis.elements, diagnostics: analysis.diagnostics, layouts: {},
			judgement: judgeMatrix({ matrix, record: null, stale: false, pending: false, failed: '', link: null }), scope: { kind: 'full' },
		};
		browser = await chromium.launch();
		page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
	}, 90_000);
	afterAll(async () => { await browser?.close(); kernel?.stop(); });

	it('has the bar of the v1 report: Back, Forward, Contents, Top and the keys', async () => {
		await show({ kind: 'full' });
		const disabled = (a: string) => frame.$eval(`.report-nav [data-nav="${a}"]`, e => (e as HTMLButtonElement).disabled);
		expect([await disabled('back'), await disabled('forward')]).toEqual([true, true]);
		await nav('contents');
		const last = await frame.$$eval('.toc a', all => `.toc a[href="${all[all.length - 4].getAttribute('href')}"]`);
		const target = last.match(/#([^"]+)/)![1];
		await followAndReturn(last, `[id="${target}"]`);
		expect(await disabled('forward')).toBe(false);
		await page.keyboard.press('Alt+ArrowRight');
		await settle();
		expect(await frame.$eval(`[id="${target}"]`, e => e.getBoundingClientRect().top)).toBeLessThan(800);
		await nav('top');
		expect(await scrollY()).toBe(0);
		await page.emulateMedia({ media: 'print' });
		expect(await frame.$eval('.report-nav', e => getComputedStyle(e).display)).toBe('none');
		await page.emulateMedia({ media: 'screen' });
	});

	it('goes from the symbols of a figure to their elements and back', async () => {
		await show({ kind: 'full' });
		const figure = (view: string) => `[data-view="Pump::Views::${view}"] figure svg`;
		await followAndReturn(await linkTo(figure('sealing'), spec('Structure::Seal')), spec('Structure::Seal'));
		await followAndReturn(await linkTo(figure('sealing'), spec('Requirements::massReq')), spec('Requirements::massReq'));
		// A part of the frame has no specification of its own: its definition.
		await followAndReturn(await linkTo(figure('wiring'), spec('Structure::Motor')), spec('Structure::Motor'));
	});

	it('goes from a specification to its views, its users, its parent and child requirements', async () => {
		await show({ kind: 'full' });
		await followAndReturn(await linkTo(spec('Structure::Seal'), '[data-view="Pump::Views::sealing"]'), '[data-view="Pump::Views::sealing"]');
		await followAndReturn(await linkTo(spec('Structure::Seal'), spec('Structure::Pump')), spec('Structure::Pump'));
		await followAndReturn(await linkTo(spec('Requirements::massReq'), spec('Requirements::massReq::sealMass')), spec('Requirements::massReq::sealMass'));
		await followAndReturn(await linkTo(spec('Requirements::massReq::sealMass'), spec('Requirements::massReq')), spec('Requirements::massReq'));
		await followAndReturn(await linkTo(spec('Requirements::flowReq'), spec('Structure::pump')), spec('Structure::pump'));
		await followAndReturn('[data-chapter="summary"] .attention a[href^="#"]', spec('Requirements::flowReq'));
		expect(await frame.$eval(`${spec('Structure::Seal')} .path-line`, e => e.textContent)).toContain('Structure');
	});

	it.each([['all', undefined], ['through a view', ['Views::sealing']]] as const)('has no link without a target and no overlap in the requirements report: %s', async (_name, views) => {
		await show({ kind: 'requirements', viewIds: views?.map(id) });
		expect(await frame.evaluate(() => [...document.querySelectorAll('a')].map(a => a.getAttribute('href') ?? '').filter(h => h.startsWith('#') && !document.getElementById(h.slice(1))))).toEqual([]);
		expect(await frame.evaluate(() => { const ids = [...document.querySelectorAll('[id]')].map(e => e.id); return ids.filter((x, i) => ids.indexOf(x) !== i); })).toEqual([]);
		expect(await frame.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
	});

	it('requirements report of the whole model: the sections of the v1 report', async () => {
		await show({ kind: 'requirements' });
		expect(await frame.$$eval('[data-section]', all => all.map(e => e.getAttribute('data-section')))).toEqual(['diagrams', 'table', 'only', 'assigned', 'by-element', 'specifications']);
		const words = (section: string) => frame.$eval(`[data-section="${section}"] figure svg`, e => e.textContent ?? '');
		expect(await words('only')).toContain('sealMass');
		expect(await words('only')).not.toMatch(/MassTest|pump :/);
		expect(await words('assigned')).toMatch(/pump/);
		expect(await words('assigned')).toMatch(/MassTest/);
		expect(await words('assigned')).toMatch(/verify massReq/);
		expect(await words('assigned')).not.toMatch(/RequirementUsage/);
		const table = (await frame.$$eval('[data-section="table"] tbody tr', all => all.map(e => e.textContent ?? ''))).map(t => /R-[\d.]+/.exec(t)?.[0]);
		expect(table).toEqual(['R-1', 'R-1.1', 'R-2', 'R-3']);
		const groups = await frame.$eval('[data-section="by-element"]', e => (e.textContent ?? '').replace(/\s+/g, ' '));
		expect(groups).toMatch(/pump.*R-1.*R-2.*R-3.*not satisfied.*R-1\.1/i);
		await followAndReturn(await linkTo('[data-section="table"]', spec('Requirements::flowReq')), spec('Requirements::flowReq'));
		await followAndReturn(await linkTo('[data-section="only"] figure svg', spec('Requirements::flowReq')), spec('Requirements::flowReq'));
		await followAndReturn(await linkTo('[data-section="by-element"]', spec('Requirements::lifeReq')), spec('Requirements::lifeReq'));
		expect(await frame.$$eval('[data-chapter="structure"], [data-chapter="behavior"]', all => all.length)).toBe(0);
	});

	it('requirements report through a view: what it exposes and what lies behind it', async () => {
		const ids = async () => (await frame.$$eval('[data-section="specifications"] [data-element]', all => all.map(e => e.getAttribute('data-element')!.split('::').pop()))).sort();
		await show({ kind: 'requirements', viewIds: [id('Views::sealing')] });
		expect(await ids()).toEqual(['massReq', 'sealMass']);
		expect(await frame.$$eval('[data-view]', all => all.map(e => e.getAttribute('data-view')))).toEqual(['Pump::Views::sealing']);
		expect(await frame.$eval('[data-section="table"]', e => e.textContent)).toMatch(/Exposed by sealing[^]*Part of massReq/);
		expect(await frame.$eval('body', e => e.textContent)).not.toMatch(/flowReq|FlowTest/);
		expect(await frame.$eval('[data-count="total"]', e => e.textContent?.trim())).toBe('2');
		// This view exposes no requirement but the pump that satisfies three (sealMass comes with its parent).
		await show({ kind: 'requirements', viewIds: [id('Views::filtered')] });
		expect(await ids()).toEqual(['flowReq', 'lifeReq', 'massReq', 'sealMass']);
		expect(await frame.$eval('[data-section="table"]', e => e.textContent)).toMatch(/Satisfied by pump/);
		// Nothing behind it: said, not an empty report.
		await show({ kind: 'requirements', viewIds: [id('Views::modes')] });
		expect(await frame.$eval('[data-chapter="summary"]', e => e.textContent)).toMatch(/no requirement/i);
	});
});
