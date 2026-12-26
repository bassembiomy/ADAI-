import { describe, expect, it } from 'vitest';
import {
  createEmptyRepository,
  type BlockDefinition, type ConstraintBlockDefinition, type SysmlRepository,
} from '../../engine/sysml/model';
import type { DiagramPresentation } from '../../engine/sysml/presentationState';
import {
  PARAMETER_SIZE,
  bindingEndIds,
  buildParametricDiagramView,
  parametricContextOf,
  parametricValueOptions,
  parameterEndId,
  planParametricBindingBetween,
  suggestConstraintPropertyName,
} from './parametricDiagramView';

const one = { lower: 1, upper: 1 as const, ordered: false, unique: true };

function model(): SysmlRepository {
  const repo = createEmptyRepository();
  repo.definitions.real = { id: 'real', kind: 'valueType', name: 'Real', namespace: [], ownerId: 'model' };
  repo.definitions.text = { id: 'text', kind: 'valueType', name: 'Text', namespace: [], ownerId: 'model' };
  const newton: ConstraintBlockDefinition = {
    id: 'newton', kind: 'constraintBlock', name: 'Newton', namespace: [], ownerId: 'model',
    constraints: ['F = m * a'],
    parameters: [{ id: 'newton.F', name: 'F', typeId: 'real' }, { id: 'newton.m', name: 'm', typeId: 'real' }, { id: 'newton.a', name: 'a', typeId: 'real' }],
  };
  repo.definitions.newton = newton;
  const engine: BlockDefinition = {
    id: 'engine', kind: 'block', name: 'Engine', namespace: [], ownerId: 'model', isAbstract: false, isLeaf: false,
    properties: [{ id: 'engine.engineMass', name: 'engineMass', kind: 'value', typeId: 'real', multiplicity: one }],
    ports: [], operations: [], constraints: [],
  };
  const car: BlockDefinition = {
    id: 'car', kind: 'block', name: 'Car', namespace: [], ownerId: 'model', isAbstract: false, isLeaf: false,
    properties: [
      { id: 'car.law', name: 'law', kind: 'constraint', typeId: 'newton', multiplicity: one },
      { id: 'car.mass', name: 'mass', kind: 'value', typeId: 'real', multiplicity: one },
      { id: 'car.label', name: 'label', kind: 'value', typeId: 'text', multiplicity: one },
      { id: 'car.engine', name: 'engine', kind: 'part', typeId: 'engine', multiplicity: one },
    ],
    ports: [], operations: [], constraints: [],
  };
  repo.definitions.engine = engine;
  repo.definitions.car = car;
  repo.diagrams.par = { id: 'par', name: 'Car dynamics', kind: 'diagram', diagramKind: 'parametric', ownerId: 'car', namespace: [] } as unknown as SysmlRepository['diagrams'][string];
  return repo;
}

const presentation = (entries: Record<string, { x: number; y: number; width: number; height: number }>): DiagramPresentation => ({
  elementIds: Object.keys(entries),
  presentations: Object.fromEntries(Object.entries(entries).map(([id, bounds]) => [id, { id: `p:${id}`, diagramId: 'par', semanticElementId: id, bounds }])),
});

describe('parametricDiagramView', () => {
  it('takes the context from the diagram and ignores other diagram kinds', () => {
    const repo = model();
    expect(parametricContextOf(repo, 'par')).toBe('car');
    expect(parametricContextOf(repo, 'missing')).toBeUndefined();
    expect(buildParametricDiagramView(repo, 'missing', undefined).constraints).toEqual([]);
  });

  it('draws a constraint property as «constraint» name : ConstraintBlock with its expression and one square per parameter', () => {
    const repo = model();
    const view = buildParametricDiagramView(repo, 'par', presentation({ 'car.law': { x: 300, y: 100, width: 240, height: 120 } }));
    expect(view.contextLabel).toBe('Car');
    expect(view.constraints).toHaveLength(1);
    const law = view.constraints[0];
    expect(law).toMatchObject({ id: 'car.law', label: 'law : Newton', expressions: ['{ F = m * a }'], constraintBlockLabel: 'Newton' });
    expect(law.parameters.map(p => p.name)).toEqual(['F', 'm', 'a']);
    expect(view.hiddenConstraintIds).toEqual([]);
  });

  it('puts every parameter square on the border of its constraint symbol, inside the symbol height', () => {
    const repo = model();
    const view = buildParametricDiagramView(repo, 'par', presentation({ 'car.law': { x: 300, y: 100, width: 240, height: 120 } }));
    const { bounds, parameters } = view.constraints[0];
    for (const parameter of parameters) {
      expect(parameter.bounds.width).toBe(PARAMETER_SIZE);
      const cx = parameter.center.x;
      expect([bounds.x, bounds.x + bounds.width]).toContain(cx);
      expect(parameter.center.y).toBeGreaterThan(bounds.y);
      expect(parameter.center.y).toBeLessThan(bounds.y + bounds.height);
    }
    // squares on the same side do not overlap
    const left = parameters.filter(p => p.side === 'left');
    for (let i = 1; i < left.length; i += 1) expect(left[i].center.y - left[i - 1].center.y).toBeGreaterThanOrEqual(PARAMETER_SIZE);
  });

  it('puts a bound parameter on the side that faces its value property and honours a stored side', () => {
    const repo = model();
    const withRightValue = presentation({
      'car.law': { x: 300, y: 100, width: 240, height: 120 },
      'car.mass': { x: 700, y: 100, width: 170, height: 32 },
    });
    repo.connectors.b1 = { id: 'b1', kind: 'binding', ownerId: 'car', sourcePortId: 'car.mass', targetPortId: 'newton.m', sourceEnd: { propertyId: 'car.mass' }, targetEnd: { propertyId: 'car.law', parameterId: 'newton.m' } };
    let view = buildParametricDiagramView(repo, 'par', withRightValue);
    expect(view.constraints[0].parameters.find(p => p.name === 'm')?.side).toBe('right');
    expect(view.constraints[0].parameters.find(p => p.name === 'F')?.side).toBe('left');
    const stored = { ...withRightValue, presentations: { ...withRightValue.presentations, 'car.law': { ...withRightValue.presentations['car.law'], portLayouts: { 'newton.m': { side: 'top' as const, offset: 0.5 } } } } };
    view = buildParametricDiagramView(repo, 'par', stored);
    const m = view.constraints[0].parameters.find(p => p.name === 'm')!;
    expect(m.side).toBe('top');
    expect(m.center).toEqual({ x: 420, y: 100 });
  });

  it('draws a nested value property with its dotted path and the type', () => {
    const repo = model();
    const view = buildParametricDiagramView(repo, 'par', presentation({
      'car.mass': { x: 20, y: 100, width: 170, height: 32 },
      'car.engine/engine.engineMass': { x: 20, y: 160, width: 170, height: 32 },
    }));
    expect(view.values.map(v => v.label)).toEqual(['mass : Real', 'engine.engineMass : Real']);
    expect(view.values[1]).toMatchObject({ propertyId: 'engine.engineMass', propertyPath: ['car.engine'], displayName: 'engine.engineMass' });
  });

  it('lays out symbols without a stored position in free columns and reports stale ids', () => {
    const repo = model();
    const view = buildParametricDiagramView(repo, 'par', { elementIds: ['car.law', 'car.mass', 'car.label', 'ghost'], presentations: {} });
    expect(view.values.map(v => v.bounds.y)).toEqual([...new Set(view.values.map(v => v.bounds.y))]);
    expect(view.values[0].bounds.x).toBeLessThan(view.constraints[0].bounds.x);
    expect(view.missingElementIds).toEqual(['ghost']);
  });

  it('draws a binding from the value symbol edge to the parameter square, and only when both ends are shown', () => {
    const repo = model();
    repo.connectors.b1 = { id: 'b1', kind: 'binding', ownerId: 'car', sourcePortId: 'car.mass', targetPortId: 'newton.m', sourceEnd: { propertyId: 'car.mass' }, targetEnd: { propertyId: 'car.law', parameterId: 'newton.m' } };
    const entries = {
      'car.law': { x: 300, y: 100, width: 240, height: 120 },
      'car.mass': { x: 20, y: 100, width: 170, height: 32 },
    };
    let view = buildParametricDiagramView(repo, 'par', presentation(entries));
    // both ends shown but the connector is not presented yet
    expect(view.bindings).toEqual([]);
    expect(view.pendingBindingIds).toEqual(['b1']);
    view = buildParametricDiagramView(repo, 'par', presentation({ ...entries, b1: { x: 0, y: 0, width: 0, height: 0 } }));
    expect(view.bindings).toHaveLength(1);
    const binding = view.bindings[0];
    const m = view.constraints[0].parameters.find(p => p.name === 'm')!;
    expect(binding.sourceEndId).toBe('car.mass');
    expect(binding.targetEndId).toBe(parameterEndId('car.law', 'newton.m'));
    expect(binding.start).toEqual({ x: 190, y: 116 });
    expect(binding.end).toEqual(m.center);
    // an end that is not shown leaves the binding out
    view = buildParametricDiagramView(repo, 'par', presentation({ 'car.law': entries['car.law'], b1: { x: 0, y: 0, width: 0, height: 0 } }));
    expect(view.bindings).toEqual([]);
    expect(view.missingElementIds).toContain('b1');
  });

  it('identifies the ends of nested bindings by the part path', () => {
    const connector = { id: 'b2', kind: 'binding' as const, ownerId: 'car', sourcePortId: 'x', targetPortId: 'y',
      sourceEnd: { propertyId: 'engine.engineMass', propertyPath: ['car.engine'] }, targetEnd: { propertyId: 'car.law', parameterId: 'newton.m' } };
    expect(bindingEndIds(connector)).toEqual(['car.engine/engine.engineMass', 'car.law::newton.m']);
  });

  it('plans a binding between picked ends as one create-and-present command and refuses incompatible ends', () => {
    const repo = model();
    const plan = planParametricBindingBetween(repo, 'par', { symbolId: 'car.mass' }, { symbolId: 'car.law', parameterId: 'newton.m' }, 'b1');
    expect(plan.ok).toBe(true);
    expect(plan.presented).toMatchObject({ type: 'createAndPresent', diagramId: 'par', element: { id: 'b1', kind: 'binding', ownerId: 'car' } });
    const nested = planParametricBindingBetween(repo, 'par', { symbolId: 'car.engine/engine.engineMass' }, { symbolId: 'car.law', parameterId: 'newton.m' }, 'b2');
    expect(nested.connector?.sourceEnd).toEqual({ propertyId: 'engine.engineMass', propertyPath: ['car.engine'] });
    const refused = planParametricBindingBetween(repo, 'par', { symbolId: 'car.label' }, { symbolId: 'car.law', parameterId: 'newton.m' });
    expect(refused.ok).toBe(false);
    expect(refused.diagnostics.map(d => d.code)).toContain('INCOMPATIBLE_BINDING_TYPE');
    expect(planParametricBindingBetween(repo, 'par', { symbolId: 'car.mass' }, { symbolId: 'car.law' }).diagnostics.map(d => d.code)).toContain('PARAMETRIC_END_REQUIRES_PARAMETER');
  });

  it('offers own and nested value properties not yet shown, and names a new constraint property after its block', () => {
    const repo = model();
    expect(parametricValueOptions(repo, 'car', new Set()).map(o => o.label)).toEqual(['mass : Real', 'label : Text', 'engine.engineMass : Real']);
    expect(parametricValueOptions(repo, 'car', new Set(['car.mass'])).map(o => o.id)).toEqual(['car.label', 'car.engine/engine.engineMass']);
    expect(suggestConstraintPropertyName(repo, 'car', 'Newton')).toBe('newton');
    expect(suggestConstraintPropertyName(repo, 'car', 'Law')).toBe('law2');
  });
});
