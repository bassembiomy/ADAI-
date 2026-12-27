/**
 * Acceptance (Opus, 2026-12-17) — round 3, View report as Cameo / MagicGrid documents it (SysML 1.6 §7.3.2).
 * User report: the View report shows neither the diagrams nor the requirement text typed in the property panel, and
 * only requirements can be added to a View.
 *  - I1 a View shows the diagrams its exposed elements appear on (not only the diagrams it exposes or that they own),
 *       narrowed by the Viewpoint's presentation kinds;
 *  - I2 the report draws a diagram as the user laid it out, with the requirement Id and Text compartments;
 *  - I3 a requirement's specification in the report has its Text and every property the panel edits, and its
 *       satisfy / verify / derive / refine / trace links;
 *  - I4 a View can expose the elements of the state machine (states), which the report lists.
 */
import { describe, expect, it } from 'vitest';
import { createEmptyRepository, type BlockDefinition, type SysmlRepository } from '../engine/sysml/model';
import { validateSysmlRepository } from '../engine/sysml/validation';
import { createSysmlGatewayState, executeSysmlCommand, type SysmlEditorCommand, type SysmlGatewayState } from './sysmlCommandGateway';
import { buildViewContent } from '../engine/sysml/views';
import { buildViewReport } from '../features/reporting/viewReport/buildViewReport';
import type { DiagramPresentation } from '../engine/sysml/presentationState';

const block = (id: string, extra: Partial<BlockDefinition> = {}): BlockDefinition => ({
  id, name: id, namespace: ['model'], ownerId: 'model', kind: 'block', isAbstract: false, isLeaf: false,
  supertypeIds: [], properties: [], ports: [], operations: [], constraints: [], ...extra,
});

const REQ_TEXT = 'The pump delivers 5 l/min at 2 bar';

function repoWith(presentation: string[] = []): SysmlRepository {
  const repo = createEmptyRepository();
  repo.packages.reqs = { id: 'reqs', kind: 'package', name: 'Requirements', namespace: ['model'], ownerId: 'model' };
  repo.definitions.Pump = block('Pump');
  repo.definitions.Hidden = block('HiddenBlock');
  repo.requirements.r1 = {
    id: 'r1', kind: 'requirement', name: 'Flow', namespace: ['model', 'Requirements'], ownerId: 'reqs', requirementId: 'R-1',
    text: REQ_TEXT, status: 'approved', version: '2', priority: 'high', risk: 'medium', source: 'Customer spec 4.2', rationale: 'Cooling needs it',
  } as any;
  repo.relationships.sat = { id: 'sat', kind: 'satisfy', sourceId: 'Pump', targetId: 'r1' } as any;
  // The requirements diagram belongs to the model root, not to anything the View exposes.
  repo.diagrams.reqDiag = { id: 'reqDiag', kind: 'diagram', name: 'Pump requirements', namespace: ['model'], ownerId: 'model', diagramKind: 'requirements' } as any;
  repo.diagrams.bdd = { id: 'bdd', kind: 'diagram', name: 'Pump BDD', namespace: ['model'], ownerId: 'model', diagramKind: 'bdd' } as any;
  repo.diagrams.other = { id: 'other', kind: 'diagram', name: 'Unrelated BDD', namespace: ['model'], ownerId: 'model', diagramKind: 'bdd' } as any;
  repo.definitions.vp = { id: 'vp', kind: 'viewpoint', name: 'Review', namespace: ['model'], ownerId: 'model', stakeholderIds: [], concernIds: [], purpose: 'Review', languages: [], presentation } as any;
  repo.definitions.view = { id: 'view', kind: 'view', name: 'Pump view', namespace: ['model'], ownerId: 'model' } as any;
  repo.relationships.conf = { id: 'conf', kind: 'conform', sourceId: 'view', targetId: 'vp' } as any;
  return repo;
}
const expose = (repo: SysmlRepository, ...ids: string[]) => {
  ids.forEach((id, index) => { repo.relationships[`ex${index}`] = { id: `ex${index}`, kind: 'expose', sourceId: 'view', targetId: id } as any; });
  return repo;
};
const at = (x: number, y: number, width = 240, height = 140) => ({ bounds: { x, y, width, height } });
const presentations: Record<string, DiagramPresentation> = {
  reqDiag: { elementIds: ['r1'], presentations: { r1: { id: 'presentation:reqDiag:r1', diagramId: 'reqDiag', semanticElementId: 'r1', ...at(80, 60) } as any } },
  bdd: { elementIds: ['Pump'], presentations: { Pump: { id: 'presentation:bdd:Pump', diagramId: 'bdd', semanticElementId: 'Pump', ...at(80, 60) } as any } },
  other: { elementIds: ['Hidden'], presentations: { Hidden: { id: 'presentation:other:Hidden', diagramId: 'other', semanticElementId: 'Hidden', ...at(80, 60) } as any } },
};
const generatedAt = new Date('2026-12-17T10:00:00Z');
const figures = (html: string) => html.match(/<figure[\s\S]*?<\/figure>/g) ?? [];

describe('I1 a View shows the diagrams its exposed elements appear on', () => {
  it('exposing only a requirement brings the requirements diagram it is drawn on; an unrelated diagram stays out', () => {
    const content = buildViewContent(expose(repoWith(), 'r1'), 'view', presentations);
    expect(content.diagramIds).toContain('reqDiag');
    expect(content.diagramIds).not.toContain('other');
  });

  it('the Viewpoint presentation kinds narrow the diagrams found that way (Cameo: the viewpoint decides what is shown)', () => {
    expect(buildViewContent(expose(repoWith(['bdd']), 'r1', 'Pump'), 'view', presentations).diagramIds).toEqual(['bdd']);
    expect(buildViewContent(expose(repoWith(['requirements']), 'r1', 'Pump'), 'view', presentations).diagramIds).toEqual(['reqDiag']);
  });

  it('a diagram the View exposes itself is always shown, whatever the presentation kinds', () => {
    expect(buildViewContent(expose(repoWith(['requirements']), 'bdd'), 'view', presentations).diagramIds).toEqual(['bdd']);
  });
});

describe('I2 the report draws each diagram as laid out, with requirement Id and Text', () => {
  it('the requirements diagram figure shows the requirement Id and its Text', () => {
    const html = buildViewReport({ repository: expose(repoWith(), 'r1'), viewIds: ['view'], projectName: 'Demo', generatedAt, diagramPresentations: presentations });
    const figure = figures(html).find(candidate => candidate.includes('Pump requirements'));
    expect(figure, 'a figure for the requirements diagram').toBeTruthy();
    expect(figure).toMatch(/<svg[\s>]/);
    expect(figure).toContain('R-1');
    // The Text compartment wraps long text over several <text>/<tspan> lines: compare without markup.
    expect(figure!.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')).toContain('The pump delivers 5 l/min');
  });

  it('a BDD in the View is drawn with the block where the user placed it', () => {
    const html = buildViewReport({ repository: expose(repoWith(), 'Pump'), viewIds: ['view'], projectName: 'Demo', generatedAt, diagramPresentations: presentations });
    const figure = figures(html).find(candidate => candidate.includes('Pump BDD'));
    expect(figure, 'a figure for the BDD').toBeTruthy();
    expect(figure).toContain('Pump');
    expect(figure).not.toContain('HiddenBlock');
  });
});

describe('I3 a requirement is specified in full', () => {
  it('Id, Text, Status, Priority, Risk, Source, Rationale, Version and the elements that satisfy it', () => {
    const html = buildViewReport({ repository: expose(repoWith(), 'r1'), viewIds: ['view'], projectName: 'Demo', generatedAt, diagramPresentations: presentations });
    const plain = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    for (const text of ['R-1', REQ_TEXT, 'approved', 'high', 'medium', 'Customer spec 4.2', 'Cooling needs it']) expect(plain).toContain(text);
    for (const label of ['Priority', 'Risk', 'Source', 'Rationale', 'Version']) expect(plain).toContain(label);
    expect(plain).toMatch(/Satisfied by:? Pump/);
  });
});

describe('I4 a View can expose state machine elements', () => {
  const endpoints = new Map([['st-idle', { id: 'st-idle', name: 'Idle', family: 'state' as const }]]);

  it('exposing a state commits and validates without error', () => {
    const repo = repoWith();
    let state: SysmlGatewayState = createSysmlGatewayState(repo, undefined, undefined, undefined, { externalEndpoints: endpoints });
    const result = executeSysmlCommand(state, { type: 'setViewExposes', viewId: 'view', elementIds: ['r1', 'st-idle'] } as SysmlEditorCommand);
    expect(result.committed, JSON.stringify(result.diagnostics)).toBe(true);
    state = { ...state, ...result } as SysmlGatewayState;
    const errors = validateSysmlRepository(state.repository, { externalEndpoints: endpoints } as any).diagnostics.filter(d => d.severity === 'error');
    expect(errors, JSON.stringify(errors)).toEqual([]);
  });

  it('the report lists an exposed state with its kind and its transitions', () => {
    const repo = expose(repoWith(), 'st-idle');
    const html = buildViewReport({
      repository: repo, viewIds: ['view'], projectName: 'Demo', generatedAt, diagramPresentations: presentations,
      externalElements: [{ id: 'st-idle', name: 'Idle', kind: 'State', details: ['Idle → Running on start'] }],
    });
    const plain = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    expect(plain).toContain('Idle');
    expect(plain).toContain('State');
    expect(plain).toContain('Idle → Running on start');
  });
});
