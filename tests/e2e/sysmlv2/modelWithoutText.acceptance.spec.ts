// Planner-owned acceptance of a user request (docs/superpowers/plans/2026-12-30-sysmlv2-model-without-text.md): an engineer who does not know
// the notation builds the model an expert would type, with the tree menu, the dialogs and the Properties panel only.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { meaning } from '../../../src/features/sysmlv2/kernel/formTestKit';
import { closeWelcome } from '../welcome';

test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1600, height: 900 }, actionTimeout: 10_000 });
test.setTimeout(300_000);

const EXPERT = `package Cooling {
	private import ScalarValues::*;
	private import ISQ::*;
	private import SI::*;
	item def Water;
	item def StartCommand;
	item def StopCommand;
	port def FluidPort {
		out item fluid : Water;
	}
	part def Pump {
		attribute mass : MassValue = 12 [kg];
		port outlet : FluidPort;
	}
	part def Radiator {
		attribute mass : MassValue = 20 [kg];
		port inlet : ~FluidPort;
	}
	part def CoolingSystem {
		part pump : Pump;
		part radiator : Radiator;
		connection pipe connect pump.outlet to radiator.inlet;
		attribute totalMass : MassValue = pump.mass + radiator.mass;
	}
	state def PumpStates {
		attribute temperature : Real := 20;
		entry; then off;
		state off;
		state running;
		transition begin first off accept StartCommand if temperature > 60 do assign temperature := 50 then running;
		transition finish first running accept after 10 [s] then off;
	}
	action def Regulate {
		attribute level : Real := 0;
		action hear accept command : StartCommand;
		action check if level > 3 {
			action report;
		}
		action fill while level < 5 {
			action pour assign level := level + 1;
		}
		action tell send new StopCommand();
		succession first start then hear;
		succession first hear then check;
		succession first check then fill;
		succession first fill then tell;
		succession first tell then done;
	}
	part coolingSystem : CoolingSystem;
	requirement <'R-1'> massLimit {
		doc /* The cooling system shall weigh at most 40 kg. */
		subject system : CoolingSystem;
		require constraint {
			system.totalMass <= 40 [kg]
		}
	}
	satisfy massLimit by coolingSystem;
	verification def WeighTest {
		subject tested : CoolingSystem;
		objective {
			verify massLimit;
		}
	}
}
`;

const kernel = (page: Page, route: string, body: object) => page.evaluate(async ([path, payload]) => (await (await fetch(`/sysmlv2-kernel/adia/v1/${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
})).json()).body, [route, body] as const);
const id = (page: Page, name: string) => page.getByTestId(name);

async function start(page: Page) {
  await page.goto('/');
  await closeWelcome(page);
  await id(page, 'choose-sysml-v2').click();
  await expect(id(page, 'v2-kernel-status')).toHaveText(/ready/i, { timeout: 60_000 });
}
/** The row of an element, found by its exact name; the owner is given where several have it. */
async function select(page: Page, name: string, button: 'left' | 'right' = 'left') {
  await page.getByPlaceholder('Search model').fill(name);
  await id(page, 'v2-explorer').locator('.v2-row-name').filter({ hasText: new RegExp(`^${name}$`) }).first().click({ button });
}
/** Right-click, choose the kind, name it, create. `null`: the top level of the model. */
async function add(page: Page, owner: string | null, kind: string, name = '', more: (dialog: Locator) => Promise<void> = async () => {}) {
  if (owner) await select(page, owner, 'right');
  else {
    await page.getByPlaceholder('Search model').fill('zzz-nothing');
    await page.getByRole('tree', { name: 'Model' }).click({ button: 'right', position: { x: 30, y: 200 } });
  }
  await id(page, 'v2-menu-search').fill('');
  await id(page, `v2-menu-create-${kind}`).click();
  const dialog = page.getByRole('dialog');
  if (name) await id(page, 'v2-create-name').fill(name);
  await more(dialog);
  await id(page, 'v2-create-confirm').click();
  // What is still open is said once; the user may decide it later in the panel.
  const later = dialog.getByText(/press create again/i);
  await expect.poll(async () => await later.count() > 0 || await id(page, 'v2-create-confirm').count() === 0).toBe(true);
  if (await later.count()) await id(page, 'v2-create-confirm').click();
  await expect(id(page, 'v2-create-confirm')).toHaveCount(0);
}
/** Choose a definition by looking for it; the list writes its name. */
async function choose(page: Page, field: string, query: string, option: RegExp, list = 'v2-types') {
  await id(page, field).fill('');
  await id(page, field).pressSequentially(query);
  await id(page, list).getByRole('option', { name: option }).first().click();
  await expect(id(page, list)).toHaveCount(0);
}
const defined = (page: Page, name: string) => () => choose(page, 'v2-create-type', name, new RegExp(`^${name}`));
/** The builder of an expression field: features and signs by their names, numbers with their unit. */
async function build(page: Page, field: string, ...steps: (string | { number: string; unit?: string } | { inside: string[] })[]) {
  await id(page, `${field}-build`).click();
  const box = id(page, 'v2-builder');
  for (const step of steps) {
    if (typeof step === 'string') await box.getByRole('option', { name: new RegExp(`^${step}\\b`) }).first().click();
    else if ('number' in step) {
      await box.getByTestId('v2-builder-number').fill(step.number);
      await box.getByTestId('v2-builder-unit').selectOption(step.unit ? { label: step.unit } : '');
      await box.getByTestId('v2-builder-number-add').click();
    } else {
      for (const part of step.inside.slice(0, -1)) await box.getByRole('button', { name: new RegExp(`inside ${part}$`) }).click();
      await box.getByRole('option', { name: new RegExp(`^${step.inside.at(-1)}\\b`) }).first().click();
      // Back to the first level for the next choice.
      await box.getByTestId('v2-builder-home').click();
    }
  }
  await expect(box.getByTestId('v2-builder-done')).toBeEnabled();
  await box.getByTestId('v2-builder-done').click();
  await expect(box).toHaveCount(0);
}
const unfold = async (page: Page, field: string) => {
  await expect(page.getByTestId('v2-form-section').first()).toBeVisible();
  const heads = page.locator('[data-testid="v2-form-section"][aria-expanded="false"]');
  while (await id(page, `v2-row-${field}`).count() === 0 && await heads.count() > 0) await heads.first().click();
};

test('the model of an expert is built without typing any notation', async ({ page }, info) => {
  await start(page);
  await add(page, null, 'package', 'Cooling');
  for (const library of ['ScalarValues', 'ISQ', 'SI']) {
    await add(page, 'Cooling', 'import', '', async () => { await choose(page, 'v2-new-target', library, new RegExp(`^${library}\\b`), 'v2-choices'); });
  }
  for (const name of ['Water', 'StartCommand', 'StopCommand']) await add(page, 'Cooling', 'itemDef', name);
  await add(page, 'Cooling', 'portDef', 'FluidPort');
  await add(page, 'FluidPort', 'refItem', 'fluid', defined(page, 'Water'));
  await id(page, 'v2-field-direction').selectOption('out');
  // With a direction it is a reference anyway; the word can go, as an expert would leave it out.
  await unfold(page, 'reference');
  await id(page, 'v2-field-ref').uncheck();

  // Structure, quantities with units, a connection between ports inside the parts.
  for (const [part, port, mass] of [['Pump', 'outlet', '12'], ['Radiator', 'inlet', '20']]) {
    await add(page, 'Cooling', 'partDef', part);
    await add(page, part, 'attribute', 'mass', () => choose(page, 'v2-create-type', 'massval', /^MassValue/));
    await build(page, 'v2-field-value', { number: mass, unit: 'kg' });
    await add(page, part, 'port', port, defined(page, 'FluidPort'));
    if (port === 'inlet') await id(page, 'v2-field-type-conjugated').check();
  }
  await add(page, 'Cooling', 'partDef', 'CoolingSystem');
  await add(page, 'CoolingSystem', 'part', 'pump', defined(page, 'Pump'));
  await add(page, 'CoolingSystem', 'part', 'radiator', defined(page, 'Radiator'));
  await add(page, 'CoolingSystem', 'connection', 'pipe', async () => {
    await id(page, 'v2-create-source').selectOption('pump.outlet');
    await id(page, 'v2-create-target').selectOption('radiator.inlet');
  });
  await expect(id(page, 'v2-end-0-feature')).toHaveValue('pump.outlet');
  await add(page, 'CoolingSystem', 'attribute', 'totalMass', () => choose(page, 'v2-create-type', 'massval', /^MassValue/));
  await build(page, 'v2-field-value', { inside: ['pump', 'mass'] }, 'plus', { inside: ['radiator', 'mass'] });
  await expect(id(page, 'v2-field-value')).toHaveValue('pump.mass + radiator.mass');

  // A state machine with a start, triggers, a guard and an effect.
  await add(page, 'Cooling', 'stateDef', 'PumpStates');
  await select(page, 'PumpStates', 'right');
  await expect(id(page, 'v2-menu-create-transition')).toHaveAttribute('aria-disabled', 'true');
  await expect(id(page, 'v2-menu-create-transition')).toContainText(/two states/i);
  await page.keyboard.press('Escape');
  await add(page, 'PumpStates', 'attribute', 'temperature', defined(page, 'Real'));
  await build(page, 'v2-field-value', { number: '20' });
  await id(page, 'v2-field-valueKind').selectOption(':=');
  await add(page, 'PumpStates', 'state', 'off');
  await add(page, 'PumpStates', 'state', 'running');
  await select(page, 'PumpStates');
  await choose(page, 'v2-field-initialState', 'off', /^off/, 'v2-choices');
  const transition = (name: string, from: string, to: string) => add(page, 'PumpStates', 'transition', name, async () => {
    await id(page, 'v2-create-source').selectOption(from);
    await id(page, 'v2-create-target').selectOption(to);
  });
  await transition('begin', 'off', 'running');
  await id(page, 'v2-field-trigger-on').selectOption('receive');
  await choose(page, 'v2-field-trigger-type', 'StartC', /^StartCommand/);
  await build(page, 'v2-field-guard', 'temperature', 'is greater than', { number: '60' });
  await id(page, 'v2-field-effect-do').selectOption('assign');
  await choose(page, 'v2-field-effect-target', 'temp', /^temperature/, 'v2-choices');
  await build(page, 'v2-field-effect-value', { number: '50' });
  await transition('finish', 'running', 'off');
  await id(page, 'v2-field-trigger-on').selectOption('after');
  await build(page, 'v2-field-trigger-expression', { number: '10', unit: 's' });
  await page.screenshot({ path: info.outputPath('transition.png') });

  // An action flow: receive, decide, repeat, send.
  await add(page, 'Cooling', 'actionDef', 'Regulate');
  await add(page, 'Regulate', 'attribute', 'level', defined(page, 'Real'));
  await build(page, 'v2-field-value', { number: '0' });
  await id(page, 'v2-field-valueKind').selectOption(':=');
  await add(page, 'Regulate', 'accept', 'hear');
  await expect(id(page, 'v2-row-trigger')).toContainText(/anything|nothing|choose/i);
  await choose(page, 'v2-field-trigger-type', 'StartC', /^StartCommand/);
  await id(page, 'v2-field-trigger-name').fill('command');
  await id(page, 'v2-field-trigger-name').press('Enter');
  await add(page, 'Regulate', 'if', 'check');
  await build(page, 'v2-field-condition', 'level', 'is greater than', { number: '3' });
  await add(page, 'check', 'action', 'report');
  await add(page, 'Regulate', 'while', 'fill');
  await build(page, 'v2-field-condition', 'level', 'is less than', { number: '5' });
  await add(page, 'fill', 'assign', 'pour', async () => {
    await choose(page, 'v2-new-assigned', 'lev', /^level/, 'v2-choices');
    await build(page, 'v2-new-newValue', 'level', 'plus', { number: '1' });
  });
  await add(page, 'Regulate', 'send', 'tell');
  await build(page, 'v2-field-sends', 'new StopCommand');
  for (const [from, to] of [['start', 'hear'], ['hear', 'check'], ['check', 'fill'], ['fill', 'tell'], ['tell', 'done']]) {
    await add(page, 'Regulate', 'succession', '', async () => {
      await id(page, 'v2-create-source').selectOption(from);
      await id(page, 'v2-create-target').selectOption(to);
    });
  }

  // A requirement with its constraint, what satisfies it and what verifies it.
  await add(page, 'Cooling', 'part', 'coolingSystem', defined(page, 'CoolingSystem'));
  await add(page, 'Cooling', 'requirement', 'massLimit', async () => {
    await id(page, 'v2-create-reqid').fill('R-1');
    await id(page, 'v2-create-statement').fill('The cooling system shall weigh at most 40 kg.');
  });
  await add(page, 'massLimit', 'subject', 'system', defined(page, 'CoolingSystem'));
  await add(page, 'massLimit', 'requireConstraint');
  await build(page, 'v2-field-expression', { inside: ['system', 'totalMass'] }, 'is at most', { number: '40', unit: 'kg' });
  await add(page, 'Cooling', 'satisfy', '', async () => {
    for (const [side, name] of [['source', /(^|::)massLimit$/], ['target', /(^|::)coolingSystem$/]] as const) {
      // The kernel fills the list a moment after the dialog opens.
      const option = id(page, `v2-create-${side}`).locator('option').filter({ hasText: name });
      await expect(option).toHaveCount(1);
      await id(page, `v2-create-${side}`).selectOption({ label: (await option.textContent())! });
    }
  });
  await add(page, 'Cooling', 'verificationDef', 'WeighTest');
  await add(page, 'WeighTest', 'subject', 'tested', defined(page, 'CoolingSystem'));
  await add(page, 'WeighTest', 'verify', '', () => choose(page, 'v2-new-references', 'massL', /^massLimit/, 'v2-choices'));

  // The same model as the expert's, without an error, and the requirement holds.
  await expect(id(page, 'v2-problems')).toHaveText(/^0 errors/);
  await id(page, 'v2-tab-text').click();
  const text = await id(page, 'v2-text-editor').inputValue();
  const made = await kernel(page, 'analyze', { files: [{ path: 'm.sysml', text }] });
  const typed = await kernel(page, 'analyze', { files: [{ path: 'm.sysml', text: EXPERT }] });
  expect(typed.diagnostics.filter((item: { severity: string }) => item.severity === 'error')).toEqual([]);
  const cooling = (model: { elements: { qualifiedName: string }[] }) => meaning(model.elements, model.elements.find(item => item.qualifiedName === 'Cooling'));
  expect(cooling(made)).toEqual(cooling(typed));
  expect(text).not.toMatch(/Base::Anything|\bnull\b|StatusInfo/);
  const matrix = await kernel(page, 'matrix', { files: [{ path: 'm.sysml', text }] });
  expect(matrix.rows.find((item: { reqId: string }) => item.reqId === 'R-1')).toMatchObject({ verdict: 'true', cells: [{ verdict: 'true' }] });
  await id(page, 'v2-tab-matrix').click();
  await expect(page.getByText('massLimit').first()).toBeVisible();
});

test('every step can be taken back, and a refused value says why where it was entered', async ({ page }) => {
  await start(page);
  const text = async () => { await id(page, 'v2-tab-text').click(); return id(page, 'v2-text-editor').inputValue(); };
  await add(page, null, 'package', 'P');
  await add(page, 'P', 'part', 'motor');
  const before = await text();
  await select(page, 'motor');
  await unfold(page, 'constant');
  for (const field of ['abstract', 'constant', 'ref']) await id(page, `v2-field-${field}`).check();
  await id(page, 'v2-field-multiplicity').fill('2..4');
  await id(page, 'v2-field-multiplicity').press('Enter');
  await expect(id(page, 'v2-text-editor')).toHaveValue(/abstract constant ref part motor ?\[2\.\.4\];/);
  await id(page, 'v2-field-multiplicity').fill('4..2');
  await id(page, 'v2-field-multiplicity').press('Enter');
  await expect(id(page, 'v2-row-multiplicity').getByRole('alert')).toContainText(/\w+ \w+ \w+/);
  await expect(id(page, 'v2-text-editor')).toHaveValue(/\[2\.\.4\]/);
  for (let i = 0; i < 4; i++) await id(page, 'v2-undo').click();
  await expect(id(page, 'v2-text-editor')).toHaveValue(before);
});

test('copy, paste, order, and a definition made from a usage, all from the tree', async ({ page }) => {
  await start(page);
  await add(page, null, 'package', 'P');
  await add(page, 'P', 'part', 'pump');
  await add(page, 'pump', 'attribute', 'power');
  await add(page, 'P', 'part', 'tank');
  await select(page, 'tank', 'right');
  await id(page, 'v2-menu-up').click();
  await select(page, 'pump', 'right');
  await id(page, 'v2-menu-definition').click();
  await id(page, 'v2-definition-name').fill('Pump');
  await id(page, 'v2-definition-confirm').click();
  await select(page, 'pump', 'right');
  await id(page, 'v2-menu-copy').click();
  await select(page, 'tank', 'right');
  await id(page, 'v2-menu-paste').click();
  await id(page, 'v2-tab-text').click();
  await expect(id(page, 'v2-text-editor')).toHaveValue(/package P \{[\s\S]*part tank \{\s*part pump : (P::)?Pump;\s*\}[\s\S]*part pump : Pump;[\s\S]*\}/);
  await expect(id(page, 'v2-text-editor')).toHaveValue(/part def Pump \{\s*attribute power;\s*\}/);
  await expect(id(page, 'v2-problems')).toHaveText(/^0 errors/);
});

test('the panel stays readable: common fields without scrolling sideways, rare ones folded, nothing under the agent tabs', async ({ page }, info) => {
  await start(page);
  await add(page, null, 'package', 'P');
  await add(page, 'P', 'part', 'motor');
  await select(page, 'motor');
  const panel = id(page, 'v2-inspector');
  await expect(id(page, 'v2-field-name')).toBeVisible();
  expect(await panel.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await expect(id(page, 'v2-field-constant')).toHaveCount(0);
  await unfold(page, 'constant');
  await expect(id(page, 'v2-field-constant')).toBeVisible();
  const agent = page.getByRole('button', { name: /ADIA Agent/i }).first();
  const free = (await agent.count()) ? (await agent.boundingBox())?.x ?? 1600 : 1600;
  for (const button of await panel.locator('[data-testid$="-open"], [data-testid$="-build"]').all()) {
    if (!(await button.isVisible())) continue;
    const box = (await button.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(free + 1);
  }
  await page.screenshot({ path: info.outputPath('panel.png') });
});
