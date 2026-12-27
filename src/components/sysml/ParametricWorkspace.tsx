import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import type { SysmlRepository } from '../../engine/sysml/model';
import type { DiagramPresentation } from '../../engine/sysml/presentationState';
import { impactSeverity } from '../../engine/sysml/mutations';
import { computeImpactHash, type SysmlCommandResult, type SysmlEditorCommand, type SysmlMutationCommand } from '../../services/sysmlCommandGateway';
import {
  CONSTRAINT_WIDTH,
  PARAMETER_SIZE,
  VALUE_HEIGHT,
  VALUE_WIDTH,
  bindingsShownWith,
  buildParametricDiagramView,
  nextConstraintPosition,
  nextValuePosition,
  parametricContextOf,
  parametricValueOptions,
  planParametricBindingBetween,
  suggestConstraintPropertyName,
  withBoundsOverrides,
  type ParametricBindingView,
  type ParametricConstraintView,
  type ParametricParameterView,
  type ParametricPickedEnd,
  type ParametricValueView,
  type Point,
  type Rect,
} from '../../features/sysml/parametricDiagramView';
import { diagramFrameLabel } from '../../features/sysml/diagramFrame';
import { sysmlObjectLabel } from '../../features/sysml/sysmlDisplayLabel';
import { handleHorizontalToolbarWheel } from '../../utils/toolbarScroll';
import { useCadNavigation } from '../../utils/useCadNavigation';

export interface ParametricWorkspaceProps {
  repository: SysmlRepository;
  diagramId: string;
  diagramPresentations: Record<string, DiagramPresentation>;
  /** Runs one gateway command; every user action is exactly one command (one undo step). */
  onExecute: (command: SysmlEditorCommand) => SysmlCommandResult;
  onSelect?: (ids: string[]) => void;
  authorizedBaselineIds?: readonly string[];
}

type Tool = 'select' | 'binding';
interface Viewport { x: number; y: number; k: number }

const GRID = 10;
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 3;
const snap = (value: number) => Math.round(value / GRID) * GRID;
const HELP_SOURCE = 'src/components/sysml/ParametricWorkspace.tsx';

interface DragState {
  mode: 'move' | 'pan';
  startClient: Point;
  startWorld: Point;
  viewportStart: Viewport;
  origins: Record<string, Rect>;
  moved: boolean;
  delta: Point;
}

function fit(text: string, widthPx: number, fontSize: number): string {
  const maxChars = Math.max(3, Math.floor(widthPx / (fontSize * 0.56)));
  return text.length <= maxChars ? text : `${text.slice(0, Math.max(1, maxChars - 1))}…`;
}

function dragOverrides(drag: DragState, snapToGrid: boolean): Record<string, Rect> {
  if (drag.mode === 'pan') return {};
  return Object.fromEntries(Object.entries(drag.origins).map(([id, origin]) => [id, {
    ...origin,
    x: snapToGrid ? snap(origin.x + drag.delta.x) : origin.x + drag.delta.x,
    y: snapToGrid ? snap(origin.y + drag.delta.y) : origin.y + drag.delta.y,
  }]));
}

const STROKE = 'var(--sysml-block-stroke)';
const FILL = 'var(--sysml-block-fill)';
const TEXT = 'var(--sysml-block-text)';
const SUBTEXT = 'var(--sysml-block-subtext)';
const SELECTED = 'var(--sysml-sem-selection)';

function ConstraintShape({ constraint, selected }: { constraint: ParametricConstraintView; selected: boolean }) {
  const { x, y, width, height } = constraint.bounds;
  const stroke = selected ? SELECTED : STROKE;
  return (
    <g>
      <rect x={x} y={y} width={width} height={height} rx={16} fill={FILL} stroke={stroke} strokeWidth={selected ? 2 : 1.5} />
      <text x={x + width / 2} y={y + 15} textAnchor="middle" fontSize={10} fill={SUBTEXT}>«constraint»</text>
      <text x={x + width / 2} y={y + 31} textAnchor="middle" fontSize={13} fontWeight={600} fill={TEXT}>{fit(constraint.label, width - 40, 13)}</text>
      {constraint.expressions.map((expression, index) => (
        <text key={index} x={x + width / 2} y={y + 52 + index * 16} textAnchor="middle" fontSize={12} fill={TEXT}>{fit(expression, width - 40, 12)}</text>
      ))}
    </g>
  );
}

function ParameterShape({ parameter, selected, pending }: { parameter: ParametricParameterView; selected: boolean; pending: boolean }) {
  const { x, y, width, height } = parameter.bounds;
  const stroke = selected || pending ? SELECTED : STROKE;
  const inside = parameter.side === 'left' ? { x: x + width + 4, anchor: 'start' as const }
    : parameter.side === 'right' ? { x: x - 4, anchor: 'end' as const }
      : { x: x + width / 2, anchor: 'middle' as const };
  const labelY = parameter.side === 'top' ? y + height + 12 : parameter.side === 'bottom' ? y - 4 : y + height - 2;
  return (
    <g>
      <rect x={x} y={y} width={width} height={height} fill={pending ? SELECTED : FILL} stroke={stroke} strokeWidth={selected || pending ? 2 : 1.5} />
      <text x={inside.x} y={labelY} textAnchor={inside.anchor} fontSize={11} fill={TEXT}>{parameter.name}</text>
    </g>
  );
}

function ValueShape({ value, selected, pending }: { value: ParametricValueView; selected: boolean; pending: boolean }) {
  const { x, y, width, height } = value.bounds;
  return (
    <g>
      <rect x={x} y={y} width={width} height={height} fill={FILL} stroke={selected || pending ? SELECTED : STROKE} strokeWidth={selected || pending ? 2 : 1.5} />
      <text x={x + width / 2} y={y + height / 2 + 4} textAnchor="middle" fontSize={12} fill={TEXT}>{fit(value.label, width - 12, 12)}</text>
    </g>
  );
}

function BindingShape({ binding, selected }: { binding: ParametricBindingView; selected: boolean }) {
  return (
    <g>
      <line x1={binding.start.x} y1={binding.start.y} x2={binding.end.x} y2={binding.end.y} stroke="transparent" strokeWidth={14} />
      <line x1={binding.start.x} y1={binding.start.y} x2={binding.end.x} y2={binding.end.y} stroke={selected ? SELECTED : STROKE} strokeWidth={selected ? 2.5 : 1.5} />
    </g>
  );
}

interface PendingDeletion { command: SysmlEditorCommand; impact: NonNullable<SysmlCommandResult['impact']> }

export function ParametricWorkspace({
  repository, diagramId, diagramPresentations, onExecute, onSelect, authorizedBaselineIds = [],
}: ParametricWorkspaceProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const [tool, setTool] = useState<Tool>('select');
  const [selected, setSelected] = useState<string[]>([]);
  const [viewport, setViewport] = useState<Viewport>({ x: 20, y: 20, k: 1 });
  const [drag, setDrag] = useState<DragState | null>(null);
  const [pendingEnd, setPendingEnd] = useState<(ParametricPickedEnd & { endId: string }) | null>(null);
  const [message, setMessage] = useState('');
  const [snapEnabled, setSnapEnabled] = useState(false);
  const [pendingDeletion, setPendingDeletion] = useState<PendingDeletion | null>(null);

  const presentation = diagramPresentations[diagramId];
  const contextId = parametricContextOf(repository, diagramId);
  const context = contextId ? repository.definitions[contextId] : undefined;

  const baseView = useMemo(() => buildParametricDiagramView(repository, diagramId, presentation), [repository, diagramId, presentation]);
  const overrides = useMemo(() => (drag && drag.moved ? dragOverrides(drag, snapEnabled) : {}), [drag, snapEnabled]);
  const view = useMemo(
    () => (Object.keys(overrides).length > 0 ? buildParametricDiagramView(repository, diagramId, withBoundsOverrides(presentation, overrides, diagramId)) : baseView),
    [repository, diagramId, presentation, overrides, baseView],
  );

  const selectableIds = useMemo(() => new Set([
    ...view.constraints.map(c => c.id), ...view.values.map(v => v.id), ...view.bindings.map(b => b.id),
  ]), [view]);
  const liveSelection = useMemo(() => selected.filter(id => selectableIds.has(id)), [selected, selectableIds]);
  const frameLabel = diagramFrameLabel(repository, diagramId);

  // The properties panel shows the semantic element: the constraint property, the value property or the binding.
  useEffect(() => {
    onSelect?.(liveSelection.map(id => view.values.find(v => v.id === id)?.propertyId ?? id));
  }, [liveSelection.join('|')]); // eslint-disable-line react-hooks/exhaustive-deps

  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const fitRef = useRef<() => void>(() => undefined);
  const [navigating, setNavigating] = useState(false);
  useCadNavigation({
    targetRef: canvasRef,
    getView: () => ({ scale: viewportRef.current.k, offsetX: viewportRef.current.x, offsetY: viewportRef.current.y }),
    setView: next => {
      const vp = { k: next.scale, x: next.offsetX, y: next.offsetY };
      viewportRef.current = vp;
      setViewport(vp);
    },
    minScale: MIN_ZOOM,
    maxScale: MAX_ZOOM,
    onFit: () => fitRef.current(),
    wheel: true,
    spacePan: true,
    onActiveChange: setNavigating,
  });

  const toWorld = useCallback((clientX: number, clientY: number, vp: Viewport = viewport): Point => {
    const rect = svgRef.current?.getBoundingClientRect();
    return { x: (clientX - (rect?.left ?? 0) - vp.x) / vp.k, y: (clientY - (rect?.top ?? 0) - vp.y) / vp.k };
  }, [viewport]);

  const report = useCallback((result: SysmlCommandResult, fallback: string) => {
    setMessage(result.diagnostics.filter(d => d.severity === 'error').map(d => d.message).join(' ') || fallback);
  }, []);

  const execute = useCallback((command: SysmlEditorCommand, failure: string): SysmlCommandResult => {
    const result = onExecute(command);
    if (!result.committed) report(result, failure);
    else setMessage('');
    return result;
  }, [onExecute, report]);

  // -------------------------------------------------------------------------
  // Creation
  // -------------------------------------------------------------------------
  const constraintBlockOptions = useMemo(() => Object.values(repository.definitions)
    .filter(def => def.kind === 'constraintBlock')
    .map(def => ({ id: def.id, label: sysmlObjectLabel(def, 'Constraint Block') }))
    .sort((a, b) => a.label.localeCompare(b.label)), [repository.definitions]);
  const shownIds = useMemo(() => new Set(presentation?.elementIds ?? []), [presentation]);
  const valueOptions = useMemo(
    () => (contextId ? parametricValueOptions(repository, contextId, shownIds) : []),
    [repository, contextId, shownIds],
  );
  const hiddenConstraints = useMemo(() => view.hiddenConstraintIds.map(id => ({
    id, label: `${(context?.kind === 'block' ? context.properties.find(p => p.id === id)?.name : undefined) ?? id}`,
  })), [view.hiddenConstraintIds, context]);

  const addConstraintProperty = (constraintBlockId: string) => {
    if (!contextId || !constraintBlockId) return;
    const block = repository.definitions[constraintBlockId];
    if (block?.kind !== 'constraintBlock') return;
    const featureId = `cprop-${uuidv4().slice(0, 8)}`;
    const position = nextConstraintPosition(view);
    const commands: SysmlMutationCommand[] = [
      { type: 'createOwnedFeature', intent: { featureKind: 'property', ownerBlockId: contextId, propertyKind: 'constraint', typeId: block.id, name: suggestConstraintPropertyName(repository, contextId, block.name), featureId } },
      { type: 'addToDiagram', diagramId, elementIds: [featureId], coordinates: { [featureId]: { x: position.x, y: position.y, width: CONSTRAINT_WIDTH, height: 80 } } },
    ];
    const result = execute({ type: 'batch', commands }, 'The constraint property could not be created.');
    if (result.committed) { setSelected([featureId]); setTool('select'); }
  };

  const showConstraintProperty = (propertyId: string) => {
    if (!propertyId) return;
    const position = nextConstraintPosition(view);
    const rect: Rect = { x: position.x, y: position.y, width: CONSTRAINT_WIDTH, height: 80 };
    const bindings = bindingsShownWith(repository, diagramId, presentation, { [propertyId]: rect });
    const result = execute({ type: 'addToDiagram', diagramId, elementIds: [propertyId, ...bindings], coordinates: { [propertyId]: rect } }, 'The constraint property could not be shown.');
    if (result.committed) setSelected([propertyId]);
  };

  const showValueProperty = (symbolId: string) => {
    if (!symbolId) return;
    const position = nextValuePosition(view);
    const rect: Rect = { x: position.x, y: position.y, width: VALUE_WIDTH, height: VALUE_HEIGHT };
    const bindings = bindingsShownWith(repository, diagramId, presentation, { [symbolId]: rect });
    const result = execute({ type: 'addToDiagram', diagramId, elementIds: [symbolId, ...bindings], coordinates: { [symbolId]: rect } }, 'The value property could not be shown.');
    if (result.committed) setSelected([symbolId]);
  };

  // -------------------------------------------------------------------------
  // Binding connector
  // -------------------------------------------------------------------------
  const pickEnd = (picked: ParametricPickedEnd, endId: string) => {
    if (!pendingEnd) {
      setPendingEnd({ ...picked, endId });
      setMessage('Choose the other end of the binding.');
      return;
    }
    if (pendingEnd.endId === endId) { setPendingEnd(null); setMessage(''); return; }
    const plan = planParametricBindingBetween(repository, diagramId, pendingEnd, picked);
    if (!plan.ok || !plan.presented) {
      setMessage(plan.diagnostics.map(d => d.message).join(' ') || 'The binding was rejected.');
      setPendingEnd(null);
      return;
    }
    const result = execute(plan.presented, 'The binding was rejected.');
    setPendingEnd(null);
    if (result.committed && plan.connector) { setSelected([plan.connector.id]); setTool('select'); setMessage(''); }
  };

  // -------------------------------------------------------------------------
  // Pointer handling
  // -------------------------------------------------------------------------
  const startMove = (event: React.PointerEvent, id: string, bounds: Rect) => {
    const additive = event.shiftKey || event.ctrlKey || event.metaKey;
    const nextSelection = additive
      ? (liveSelection.includes(id) ? liveSelection.filter(candidate => candidate !== id) : [...liveSelection, id])
      : (liveSelection.includes(id) ? liveSelection : [id]);
    setSelected(nextSelection);
    if (additive) return;
    const origins: Record<string, Rect> = {};
    for (const symbol of [...view.constraints, ...view.values]) if (nextSelection.includes(symbol.id)) origins[symbol.id] = { ...symbol.bounds };
    origins[id] = origins[id] ?? { ...bounds };
    setDrag({ mode: 'move', startClient: { x: event.clientX, y: event.clientY }, startWorld: toWorld(event.clientX, event.clientY), viewportStart: viewport, origins, moved: false, delta: { x: 0, y: 0 } });
  };

  const onConstraintPointerDown = (event: React.PointerEvent, constraint: ParametricConstraintView) => {
    event.stopPropagation();
    if (event.button !== 0) return;
    if (tool === 'binding') { setMessage('Click a parameter (the small square) or a value property to bind.'); return; }
    startMove(event, constraint.id, constraint.bounds);
  };

  const onValuePointerDown = (event: React.PointerEvent, value: ParametricValueView) => {
    event.stopPropagation();
    if (event.button !== 0) return;
    if (tool === 'binding') { pickEnd({ symbolId: value.id }, value.id); return; }
    startMove(event, value.id, value.bounds);
  };

  const onParameterPointerDown = (event: React.PointerEvent, constraint: ParametricConstraintView, parameter: ParametricParameterView) => {
    event.stopPropagation();
    if (event.button !== 0) return;
    if (tool === 'binding') { pickEnd({ symbolId: constraint.id, parameterId: parameter.parameterId }, parameter.endId); return; }
    setSelected([constraint.id]);
  };

  const onBindingPointerDown = (event: React.PointerEvent, binding: ParametricBindingView) => {
    event.stopPropagation();
    if (event.button !== 0 || tool !== 'select') return;
    setSelected([binding.id]);
  };

  const onBackgroundPointerDown = (event: React.PointerEvent) => {
    if (event.button !== 0) return;
    if (tool === 'binding') { setPendingEnd(null); setMessage(''); return; }
    setSelected([]);
    setDrag({ mode: 'pan', startClient: { x: event.clientX, y: event.clientY }, startWorld: { x: 0, y: 0 }, viewportStart: viewport, origins: {}, moved: false, delta: { x: 0, y: 0 } });
  };

  const onPointerMove = (event: { clientX: number; clientY: number }) => {
    if (!drag) return;
    const dxClient = event.clientX - drag.startClient.x;
    const dyClient = event.clientY - drag.startClient.y;
    if (!drag.moved && Math.hypot(dxClient, dyClient) < 3) return;
    if (drag.mode === 'pan') {
      setViewport({ ...drag.viewportStart, x: drag.viewportStart.x + dxClient, y: drag.viewportStart.y + dyClient });
      setDrag({ ...drag, moved: true });
      return;
    }
    const world = toWorld(event.clientX, event.clientY, drag.viewportStart);
    setDrag({ ...drag, moved: true, delta: { x: world.x - drag.startWorld.x, y: world.y - drag.startWorld.y } });
  };

  const onPointerUp = () => {
    if (!drag) return;
    const finished = drag;
    setDrag(null);
    if (finished.mode === 'pan' || !finished.moved) return;
    const finalOverrides = dragOverrides(finished, snapEnabled);
    const commands: SysmlMutationCommand[] = Object.entries(finalOverrides).map(([elementId, rect]) => ({
      type: 'updatePresentation', diagramId, elementId, presentation: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
    }));
    if (commands.length === 0) return;
    execute(commands.length === 1 ? commands[0] : { type: 'batch', commands }, 'The layout change was rejected.');
  };

  // Drag tracking lives on the window instead of using pointer capture, so the click that follows a gesture still reaches the symbol.
  const dragHandlers = useRef({ move: onPointerMove, up: onPointerUp });
  dragHandlers.current = { move: onPointerMove, up: onPointerUp };
  const dragActive = drag !== null;
  useEffect(() => {
    if (!dragActive) return undefined;
    const move = (event: PointerEvent) => dragHandlers.current.move(event);
    const up = () => dragHandlers.current.up();
    const cancel = () => setDrag(null);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
    };
  }, [dragActive]);

  // -------------------------------------------------------------------------
  // Selection actions
  // -------------------------------------------------------------------------
  const removeFromDiagram = () => {
    if (liveSelection.length === 0) return;
    const result = execute({ type: 'removeFromDiagram', diagramId, elementIds: liveSelection }, 'The selection could not be removed.');
    if (result.committed) setSelected([]);
  };

  /** Semantic ids of the selection: a nested value symbol stands for its property, which only the owning part's type declares. */
  const deletableIds = useMemo(() => [...new Set(liveSelection.map(id => view.values.find(v => v.id === id)?.propertyId ?? id))], [liveSelection, view.values]);
  const deleteFromModel = () => {
    if (deletableIds.length === 0) return;
    const command: SysmlEditorCommand = { type: 'deleteElements', elementIds: deletableIds, authorizedBaselineIds: [...authorizedBaselineIds] };
    const result = onExecute(command);
    if (result.committed) { setSelected([]); setMessage(''); }
    else if (result.impact) setPendingDeletion({ command, impact: result.impact });
    else report(result, 'The selection could not be deleted.');
  };
  const confirmDeletion = () => {
    if (!pendingDeletion) return;
    const result = onExecute({ ...pendingDeletion.command, confirmedImpactHash: computeImpactHash(pendingDeletion.impact) } as SysmlEditorCommand);
    if (result.committed) { setSelected([]); setMessage(''); }
    else report(result, 'The selection could not be deleted.');
    setPendingDeletion(null);
  };
  const blocked = pendingDeletion ? impactSeverity(pendingDeletion.impact, authorizedBaselineIds) === 'blocked' : false;

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      removeFromDiagram();
    } else if (event.key === 'Escape') {
      setTool('select');
      setPendingEnd(null);
      setMessage('');
    }
  };

  const fitToContent = () => {
    const rect = canvasRef.current?.getBoundingClientRect();
    const boxes = [...view.constraints.map(c => c.bounds), ...view.values.map(v => v.bounds)];
    if (!rect || boxes.length === 0) { setViewport({ x: 20, y: 20, k: 1 }); return; }
    const frame = view.frame;
    const k = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.min((rect.width - 40) / frame.width, (rect.height - 40) / frame.height)));
    setViewport({ k, x: 20 - frame.x * k + (rect.width - 40 - frame.width * k) / 2, y: 20 - frame.y * k + (rect.height - 40 - frame.height * k) / 2 });
  };
  fitRef.current = fitToContent;
  const zoomBy = (factor: number) => setViewport(current => ({ ...current, k: Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, current.k * factor)) }));

  const toolButton = (id: Tool, label: string, hint: string) => (
    <button data-help-feature="ui:sysml/ParametricWorkspace:tool" data-help-source={HELP_SOURCE}
      key={id} type="button" aria-pressed={tool === id} title={hint} data-testid={`parametric-tool-${id}`}
      onClick={() => { setTool(id); setPendingEnd(null); setMessage(''); }}
      className={`rounded border px-2 py-1 text-xs ${tool === id ? 'border-orange-600 bg-orange-950/50 text-orange-200' : 'border-neutral-700 text-neutral-300 hover:border-neutral-500'}`}
    >{label}</button>
  );
  const selectClass = 'max-w-[200px] rounded border border-neutral-700 bg-neutral-950 px-1 py-0.5 text-xs';
  const buttonClass = 'rounded border border-neutral-600 px-2 py-0.5';
  const cursor = navigating ? 'grabbing' : tool === 'binding' ? 'crosshair' : drag?.mode === 'pan' ? 'grabbing' : 'grab';
  const isBlockContext = context?.kind === 'block';
  const empty = view.constraints.length === 0 && view.values.length === 0;
  const endLabel = (end: ParametricPickedEnd & { endId: string }) => end.parameterId
    ? `${view.constraints.find(c => c.id === end.symbolId)?.parameters.find(p => p.parameterId === end.parameterId)?.name ?? end.parameterId}`
    : (view.values.find(v => v.id === end.symbolId)?.displayName ?? end.symbolId);

  return (
    <section className="flex h-full min-h-0 w-full flex-col bg-[var(--surface-canvas)] text-[var(--text-primary)]" aria-label="Parametric Diagram workspace" data-testid="parametric-workspace">
      <header data-help-feature="ui:sysml/ParametricWorkspace:toolbar"
        onWheel={handleHorizontalToolbarWheel}
        className="flex items-center gap-2 overflow-x-auto overflow-y-hidden adia-toolbar-scrollbar border-b border-[var(--border-default)] bg-[var(--surface-panel)] p-2 shrink-0 [&>*]:shrink-0"
      >
        <h2 className="mr-2 text-xs font-semibold" data-testid="parametric-frame-label">{frameLabel ?? 'Parametric Diagram'}</h2>
        <div className="flex flex-wrap items-center gap-1" role="toolbar" aria-label="Parametric palette">
          {toolButton('select', 'Select', 'Select, move; drag the background to pan')}
          {toolButton('binding', 'Binding Connector', 'Click a value property or a constraint parameter, then the other end')}
        </div>
        <label className="flex items-center gap-1 text-[11px] text-neutral-400">
          Constraint Property
          <select data-help-feature="ui:sysml/ParametricWorkspace:addConstraintProperty" data-help-source={HELP_SOURCE}
            aria-label="Add a constraint property typed by" value="" disabled={!isBlockContext}
            onChange={event => addConstraintProperty(event.target.value)} className={selectClass}
          >
            <option value="">{constraintBlockOptions.length ? 'Add typed by…' : 'No Constraint Block'}</option>
            {constraintBlockOptions.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-1 text-[11px] text-neutral-400">
          Value properties
          <select data-help-feature="ui:sysml/ParametricWorkspace:showValueProperty" data-help-source={HELP_SOURCE}
            aria-label="Show a value property" value="" disabled={!isBlockContext}
            onChange={event => showValueProperty(event.target.value)} className={selectClass}
          >
            <option value="">{valueOptions.length ? 'Show…' : 'Nothing to show'}</option>
            {valueOptions.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-1 text-[11px] text-neutral-400">
          Existing
          <select data-help-feature="ui:sysml/ParametricWorkspace:showConstraintProperty" data-help-source={HELP_SOURCE}
            aria-label="Show an existing constraint property" value="" disabled={!isBlockContext}
            onChange={event => showConstraintProperty(event.target.value)} className={selectClass}
          >
            <option value="">{hiddenConstraints.length ? 'Constraint property…' : 'Nothing to show'}</option>
            {hiddenConstraints.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
          </select>
        </label>
        <div className="ml-auto flex items-center gap-1" role="toolbar" aria-label="Zoom">
          <button data-help-feature="ui:sysml/ParametricWorkspace:zoom" data-help-source={HELP_SOURCE} type="button" aria-label="Zoom out" className="rounded border border-neutral-700 px-2 py-1 text-xs" onClick={() => zoomBy(1 / 1.2)}>−</button>
          <span className="w-10 text-center text-[11px] text-neutral-400">{Math.round(viewport.k * 100)}%</span>
          <button data-help-feature="ui:sysml/ParametricWorkspace:zoom" data-help-source={HELP_SOURCE} type="button" aria-label="Zoom in" className="rounded border border-neutral-700 px-2 py-1 text-xs" onClick={() => zoomBy(1.2)}>+</button>
          <button data-help-feature="ui:sysml/ParametricWorkspace:zoom" data-help-source={HELP_SOURCE} type="button" className="rounded border border-neutral-700 px-2 py-1 text-xs" onClick={fitToContent}>Fit</button>
        </div>
        <div className="flex items-center gap-1" role="toolbar" aria-label="Snap">
          <button data-help-feature="ui:sysml/ParametricWorkspace:snapToggle" data-help-source={HELP_SOURCE}
            type="button" aria-label="Toggle snap to grid" onClick={() => setSnapEnabled(!snapEnabled)}
            className={`rounded border px-2 py-1 text-xs transition-colors ${snapEnabled ? 'border-orange-500 bg-orange-500/20 text-orange-400 font-semibold' : 'border-neutral-700 text-neutral-300 hover:border-neutral-500'}`}
            title="Toggle Grid Snapping" data-testid="parametric-snap-toggle"
          >
            Snap: {snapEnabled ? 'On' : 'Off'}
          </button>
        </div>
      </header>

      <div data-help-feature="ui:sysml/ParametricWorkspace:canvas"
        ref={canvasRef} tabIndex={0} onKeyDown={onKeyDown}
        className="relative min-h-0 flex-1 overflow-hidden outline-none"
        aria-label="Parametric canvas" role="application" data-testid="parametric-canvas"
      >
        <svg data-help-feature="ui:sysml/ParametricWorkspace:canvasGesture" ref={svgRef} width="100%" height="100%" style={{ cursor, touchAction: 'none', display: 'block' }} onPointerDown={onBackgroundPointerDown}>
          <rect width="100%" height="100%" fill="transparent" />
          <g transform={`translate(${viewport.x} ${viewport.y}) scale(${viewport.k})`}>
            {isBlockContext && (
              <g data-testid="parametric-frame">
                <rect x={view.frame.x} y={view.frame.y} width={view.frame.width} height={view.frame.height} fill="none" stroke={STROKE} strokeWidth={1.5} pointerEvents="none" />
                <text x={view.frame.x + 8} y={view.frame.y + 16} fontSize={12} fill={TEXT} pointerEvents="none">{frameLabel ?? `par ${view.contextLabel}`}</text>
              </g>
            )}
            {view.bindings.map(binding => (
              <g data-help-feature="ui:sysml/ParametricWorkspace:bindingLine" key={binding.id} data-testid="parametric-binding"
                data-source-end={binding.sourceEndId} data-target-end={binding.targetEndId}
                onPointerDown={event => onBindingPointerDown(event, binding)}
              >
                <BindingShape binding={binding} selected={liveSelection.includes(binding.id)} />
              </g>
            ))}
            {view.constraints.map(constraint => (
              <g key={constraint.id} data-testid="parametric-constraint" data-label={constraint.name} data-constraint-block={constraint.constraintBlockLabel}>
                <g data-help-feature="ui:sysml/ParametricWorkspace:constraintSymbol" onPointerDown={event => onConstraintPointerDown(event, constraint)}>
                  <ConstraintShape constraint={constraint} selected={liveSelection.includes(constraint.id)} />
                </g>
                {constraint.parameters.map(parameter => (
                  <g data-help-feature="ui:sysml/ParametricWorkspace:parameterEnd" key={parameter.endId} data-testid="parametric-parameter" data-label={parameter.name}
                    data-end-id={parameter.endId} data-pending-source={pendingEnd?.endId === parameter.endId || undefined}
                    onPointerDown={event => onParameterPointerDown(event, constraint, parameter)}
                  >
                    <rect x={parameter.bounds.x - 4} y={parameter.bounds.y - 4} width={PARAMETER_SIZE + 8} height={PARAMETER_SIZE + 8} fill="transparent" />
                    <ParameterShape parameter={parameter} selected={false} pending={pendingEnd?.endId === parameter.endId} />
                  </g>
                ))}
              </g>
            ))}
            {view.values.map(value => (
              <g data-help-feature="ui:sysml/ParametricWorkspace:valueSymbol" key={value.id} data-testid="parametric-value" data-label={value.displayName} data-symbol-id={value.id}
                data-pending-source={pendingEnd?.endId === value.id || undefined}
                onPointerDown={event => onValuePointerDown(event, value)}
              >
                <ValueShape value={value} selected={liveSelection.includes(value.id)} pending={pendingEnd?.endId === value.id} />
              </g>
            ))}
          </g>
        </svg>
        {empty && isBlockContext && (
          <p className="pointer-events-none absolute inset-0 flex items-center justify-center text-center text-xs text-neutral-500" data-testid="parametric-empty">
            This Parametric Diagram is empty. Add a constraint property typed by a Constraint Block, show value properties of the context,<br />then use the Binding Connector tool to bind a value property to a parameter.
          </p>
        )}
      </div>

      <footer className="border-t border-[var(--border-default)] bg-[var(--surface-panel)] p-2 text-xs" aria-live="polite">
        {!isBlockContext && (
          <p className="mb-1 text-amber-300" data-testid="parametric-no-context">
            {context?.kind === 'constraintBlock'
              ? 'This Parametric Diagram has a Constraint Block as its context. ADIA stores no constraint properties or bindings inside a Constraint Block, so there is nothing to draw here; build the parametric structure on a Block.'
              : 'No Parametric Diagram is open. Create one on a Block in the Model Explorer.'}
          </p>
        )}
        {view.missingElementIds.length > 0 && (
          <div className="mb-1 flex items-center gap-2 text-amber-300">
            <span>{view.missingElementIds.length} shown element(s) no longer exist in the context.</span>
            <button data-help-feature="ui:sysml/ParametricWorkspace:removeStale" data-help-source={HELP_SOURCE} type="button" className="rounded border border-amber-700 px-2 py-0.5"
              onClick={() => execute({ type: 'removeFromDiagram', diagramId, elementIds: view.missingElementIds }, 'The stale symbols could not be removed.')}>Remove stale symbols</button>
          </div>
        )}
        {pendingEnd && <p className="mb-1 text-sky-300" data-testid="parametric-pending">Binding from {endLabel(pendingEnd)}: click the other end (value property or parameter), Escape cancels.</p>}

        {pendingDeletion && (
          <div role="alertdialog" aria-label="Confirm deletion from model" className="mb-1 rounded border border-amber-700 bg-amber-950/40 p-2" data-testid="delete-confirm">
            <p>
              Delete from the model? This removes {pendingDeletion.impact.deletedElementIds.length} element(s)
              {pendingDeletion.impact.removedRelationshipIds.length ? ` and ${pendingDeletion.impact.removedRelationshipIds.length} relationship(s)` : ''}
              {pendingDeletion.impact.affectedPresentationIds?.length ? `, and ${pendingDeletion.impact.affectedPresentationIds.length} diagram presentation(s)` : ''}.
              {blocked ? ' This affects a protected baseline that has not been authorized.' : ''}
            </p>
            <div className="mt-1 flex gap-2">
              <button data-help-feature="ui:sysml/ParametricWorkspace:confirmDelete" data-help-source={HELP_SOURCE} type="button" disabled={blocked} className="rounded border border-red-700 px-2 py-0.5 text-red-200 disabled:opacity-40" onClick={confirmDeletion}>Confirm delete</button>
              <button data-help-feature="ui:sysml/ParametricWorkspace:cancelDelete" data-help-source={HELP_SOURCE} type="button" className={buttonClass} onClick={() => setPendingDeletion(null)}>Cancel</button>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2" data-testid="parametric-inspector">
          {liveSelection.length === 0 && <span className="text-neutral-500">Nothing selected. Delete removes the selection from this diagram only; use “Delete from model” to remove it from the model.</span>}
          {liveSelection.length === 1 && (() => {
            const id = liveSelection[0];
            const constraint = view.constraints.find(c => c.id === id);
            const value = view.values.find(v => v.id === id);
            const binding = view.bindings.find(b => b.id === id);
            if (constraint) return <span className="text-neutral-400">Constraint property <strong>{constraint.label}</strong></span>;
            if (value) return <span className="text-neutral-400">Value property <strong>{value.label}</strong></span>;
            if (binding) return <span className="text-neutral-400">Binding connector <strong>{binding.sourceEndId.split('::').pop()} = {binding.targetEndId.split('::').pop()}</strong></span>;
            return null;
          })()}
          {liveSelection.length > 1 && <span>{liveSelection.length} items selected</span>}
          {liveSelection.length > 0 && (
            <button data-help-feature="ui:sysml/ParametricWorkspace:removeFromDiagram" data-help-source={HELP_SOURCE} type="button" className={buttonClass} onClick={removeFromDiagram}>Remove from diagram</button>
          )}
          {liveSelection.length > 0 && (
            <button data-help-feature="ui:sysml/ParametricWorkspace:deleteFromModel" data-help-source={HELP_SOURCE} type="button" className="rounded border border-red-800 px-2 py-0.5 text-red-300 hover:bg-red-950" onClick={deleteFromModel}>Delete from model</button>
          )}
        </div>
        {message && <p data-testid="parametric-message" className="mt-1 text-neutral-300">{message}</p>}
      </footer>
    </section>
  );
}
