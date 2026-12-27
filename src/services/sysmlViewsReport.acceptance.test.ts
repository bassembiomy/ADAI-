/**
 * Acceptance (Opus, 2026-12-17) — round 2 of docs/superpowers/plans/2026-12-16-sysml-editor-cameo-alignment.md.
 *  - WP-F sequence diagrams (UML 2.5.1 §17.6 CombinedFragment / InteractionOperand, §17.12.10 ExecutionSpecification):
 *    an `alt` is an if/else with two operands; a message can be put into any operand, the `else` one included, and an
 *    empty operand has room on the canvas; an execution specification can be put on any lifeline at any height.
 *  - WP-G ports (SysML 1.6 §9.3.2.12, Cameo): any Block may own a ProxyPort; only its TYPE must be an InterfaceBlock.
 *    Cameo creates the port untyped (a validation warning until it is typed), so creation asks nothing.
 *  - WP-H Views (SysML 1.6 §7.3.2, Cameo / MagicGrid): a View can expose any model element (diagrams, nested ports
 *    and properties included), picked from the whole model tree, and a View or a Stakeholder generates its report.
 */
import { describe, expect, it } from 'vitest';
import { createEmptyRepository, type BlockDefinition, type SysmlRepository } from '../engine/sysml/model';
import { validateSysmlRepository } from '../engine/sysml/validation';
import { createSysmlGatewayState, executeSysmlCommand, type SysmlEditorCommand, type SysmlGatewayState } from './sysmlCommandGateway';
import { buildExposeTree, buildViewContent, viewsForStakeholder, type ExposeNode } from '../engine/sysml/views';
import { buildViewReport } from '../features/reporting/viewReport/buildViewReport';

const one = { lower: 1, upper: 1 as const, ordered: false, unique: true };
const block = (id: string, extra: Partial<BlockDefinition> = {}): BlockDefinition => ({
  id, name: id, namespace: ['model'], ownerId: 'model', kind: 'block', isAbstract: false, isLeaf: false,
  supertypeIds: [], properties: [], ports: [], operations: [], constraints: [], ...extra,
});
interface Ctx { state: SysmlGatewayState }
function run(ctx: Ctx, command: SysmlEditorCommand) {
  const result = executeSysmlCommand(ctx.state, command);
  if (result.committed) ctx.state = { ...ctx.state, ...result } as SysmlGatewayState;
  return result;
}

// ---------------------------------------------------------------------------------------------------------------------
// WP-H Views, Viewpoints, Stakeholders and their reports
// ---------------------------------------------------------------------------------------------------------------------
function viewRepo(): SysmlRepository {
  const repo = createEmptyRepository();
  repo.packages.arch = { id: 'arch', kind: 'package', name: 'Architecture', namespace: ['model'], ownerId: 'model' };
  repo.definitions.Engine = block('Engine', { ports: [{ id: 'eng-p', name: 'shaft', kind: 'full', portKind: 'fullPort', typeId: 'Pump', direction: 'inout', isConjugated: false, multiplicity: one }] });
  repo.definitions.Pump = block('Pump', { ownerId: 'arch', namespace: ['model', 'Architecture'], properties: [{ id: 'pump-rate', name: 'rate', kind: 'value', multiplicity: one } as any] });
  repo.requirements.r1 = { id: 'r1', kind: 'requirement', name: 'Flow', namespace: ['model'], ownerId: 'model', text: 'The pump delivers 5 l/min', reqId: 'R1' } as any;
  repo.diagrams.archBdd = { id: 'archBdd', kind: 'diagram', name: 'Architecture BDD', namespace: ['model', 'Architecture'], ownerId: 'arch', diagramKind: 'bdd' } as any;
  repo.definitions.mech = { id: 'mech', kind: 'stakeholder', name: 'Mechanical engineer', namespace: ['model'], ownerId: 'model', concerns: ['Is the flow enough?'] } as any;
  repo.definitions.vp = {
    id: 'vp', kind: 'viewpoint', name: 'Hydraulics viewpoint', namespace: ['model'], ownerId: 'model',
    stakeholderIds: ['mech'], concernIds: ['r1'], purpose: 'Show the hydraulic design', languages: ['SysML'], presentation: ['bdd'], methodText: 'Expose the pump',
  } as any;
  repo.definitions.view = { id: 'view', kind: 'view', name: 'Hydraulics view', namespace: ['model'], ownerId: 'model' } as any;
  repo.relationships.c1 = { id: 'c1', kind: 'conform', sourceId: 'view', targetId: 'vp' } as any;
  return repo;
}
const expose = (repo: SysmlRepository, ...ids: string[]) => {
  ids.forEach((id, index) => { repo.relationships[`e${index}`] = { id: `e${index}`, kind: 'expose', sourceId: 'view', targetId: id } as any; });
  return repo;
};
function findNode(nodes: ExposeNode[], id: string, path: string[] = []): string[] | undefined {
  for (const node of nodes) {
    if (node.id === id) return [...path, node.id];
    const found = findNode(node.children ?? [], id, [...path, node.id]);
    if (found) return found;
  }
  return undefined;
}

describe('WP-H1 a View can expose any element of the model', () => {
  it('the expose picker is the whole model tree: packages, blocks, nested ports and properties, requirements, diagrams, stakeholders', () => {
    const tree = buildExposeTree(viewRepo());
    expect(findNode(tree, 'Pump')).toEqual(expect.arrayContaining(['arch', 'Pump']));
    expect(findNode(tree, 'pump-rate')).toEqual(expect.arrayContaining(['Pump', 'pump-rate']));
    expect(findNode(tree, 'eng-p')).toEqual(expect.arrayContaining(['Engine', 'eng-p']));
    expect(findNode(tree, 'archBdd')).toEqual(expect.arrayContaining(['arch', 'archBdd']));
    expect(findNode(tree, 'r1')).toBeTruthy();
    expect(findNode(tree, 'mech')).toBeTruthy();
    // A View does not expose itself.
    expect(findNode(tree, 'view')).toBeUndefined();
  });

  it('exposing a port and a property is valid (no dangling-expose diagnostic) and the panel command commits', () => {
    const ctx: Ctx = { state: createSysmlGatewayState(viewRepo()) };
    const result = run(ctx, { type: 'setViewExposes', viewId: 'view', elementIds: ['eng-p', 'pump-rate', 'archBdd'] } as any);
    expect(result.committed, JSON.stringify(result.diagnostics)).toBe(true);
    const errors = validateSysmlRepository(ctx.state.repository).diagnostics.filter(d => d.severity === 'error');
    expect(errors, JSON.stringify(errors)).toEqual([]);
  });

  it('an exposed diagram is in the View content even when it is the only thing exposed', () => {
    const content = buildViewContent(expose(viewRepo(), 'archBdd'), 'view');
    expect(content.diagramIds).toEqual(['archBdd']);
  });
});

describe('WP-H2 a View (or a Stakeholder) generates its report', () => {
  const generatedAt = new Date('2026-12-17T10:00:00Z');

  it('the View report frames the Viewpoint (stakeholders, concerns, purpose, method) and holds only what the View exposes', () => {
    const html = buildViewReport({ repository: expose(viewRepo(), 'Pump', 'r1'), viewIds: ['view'], projectName: 'Demo', generatedAt });
    expect(html).toMatch(/^<!DOCTYPE html>/i);
    for (const text of ['Hydraulics view', 'Hydraulics viewpoint', 'Mechanical engineer', 'Is the flow enough?', 'Show the hydraulic design', 'Expose the pump', 'Pump', 'rate', 'The pump delivers 5 l/min']) {
      expect(html).toContain(text);
    }
    // Engine is not exposed and is not reached from what is exposed.
    expect(html).not.toContain('Engine');
  });

  it('a diagram of the View content is drawn in the report', () => {
    const repo = expose(viewRepo(), 'arch');
    const html = buildViewReport({ repository: repo, viewIds: ['view'], projectName: 'Demo', generatedAt });
    expect(html).toContain('Architecture BDD');
    expect(html).toMatch(/<svg[\s>]/);
  });

  it('a Stakeholder report holds every View whose Viewpoint frames that Stakeholder', () => {
    const repo = expose(viewRepo(), 'Pump');
    repo.definitions.view2 = { id: 'view2', kind: 'view', name: 'Other view', namespace: ['model'], ownerId: 'model' } as any;
    repo.definitions.vp2 = { id: 'vp2', kind: 'viewpoint', name: 'Other viewpoint', namespace: ['model'], ownerId: 'model', stakeholderIds: [], concernIds: [], purpose: '', languages: [], presentation: [] } as any;
    repo.relationships.c2 = { id: 'c2', kind: 'conform', sourceId: 'view2', targetId: 'vp2' } as any;
    expect(viewsForStakeholder(repo, 'mech').map(view => view.id)).toEqual(['view']);
    const html = buildViewReport({ repository: repo, viewIds: viewsForStakeholder(repo, 'mech').map(view => view.id), projectName: 'Demo', generatedAt, stakeholderId: 'mech' });
    expect(html).toContain('Mechanical engineer');
    expect(html).toContain('Hydraulics view');
    expect(html).not.toContain('Other view');
  });
});
