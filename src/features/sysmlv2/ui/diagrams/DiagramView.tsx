/** The diagram tab: the eight OMG standard views plus an unsaved overview of the model. */
import React, { useMemo, useRef, useState } from 'react';
import type { ReactFlowInstance } from '@xyflow/react';
import type { KernelElement, KindInfo } from '../../client/types';
import type { Layout } from '../../project/types';
import type { SysmlV2HostProps } from '../../project/host';
import { OVERVIEW, useSysmlV2Model, type ModelStore } from '../store';
import { ancestors, appendedBody, childrenOf, defaultOwner, displayName, isDefinition, isPackage, quoteName, referenceName, isReadOnly, userFiles } from '../model';
import { openNativeStateMachine } from '../stateMachine';
import { diagramOffers, familyOf, linkedChart } from './ownedDiagrams';
import { endOp, freeMemberName, initialStateOp, lifelineOp, startOp } from './behaviourEdits';
import { useDiagrams } from './useDiagrams';
import { COMPOSABLE, notationFor } from '../notation/notation';
import { CreateDialog } from '../CreateDialog';
import { ElementPicker, Popup } from '../ElementPicker';
import { Actions, ElementMenu, useRemoval, type MenuAction } from '../ElementMenu';
import { useElementCommands } from '../useElementCommands';
import { RenameDialog } from '../DefinitionDialog';
import { AskUsage, RelateDialog, relate } from '../RelateDialog';
import { marksOf } from '../problemList';
import { creatableKinds, offeredKinds, sectionsFor } from '../offers';
import { Canvas, type DrawnLine } from './Canvas';
import { restyle } from './lineShape';
import { BrowserView, GeometryView, GridView, SequenceView } from './TextualViews';
import { relationOptions, removalOf, type RelationOption } from './relations';
import { exposeOnView, showCreated, viewHome } from './onView';
import { viewContent } from './viewContent';
import { entryLabel, newViewOp, otherEntries, viewShowing } from './viewsList';
import { VIEW_KINDS, exposedElements, relatedTo, viewKindOf, type DiagramEdge, type Projection, type ViewKind } from './projection';

const PARTS_KEY = 'adia.sysmlv2.overview.parts';
const partsAsSymbols = () => { try { return localStorage.getItem(PARTS_KEY) !== 'off'; } catch { return true; } };
const LINE_STYLES = [{ style: 'rectilinear', text: 'rectilinear' }, { style: 'oblique', text: 'oblique (straight)' }, { style: 'curved', text: 'curved' }] as const;
const DRAGGED = 'application/x-adia-sysmlv2';
/** A double-click on any of these is about that thing, not about empty space. */
const NOT_EMPTY = '.react-flow__node, .react-flow__edge, .react-flow__controls, .react-flow__attribution, button, input, select, textarea, label, a, table, li, .v2-lifeline, .v2-message-line';

export function DiagramView({ host, store: injected }: { host: SysmlV2HostProps; store?: ModelStore }) {
    const { elements, byId, files, kinds, diagnostics, show: asked, viewId, selectionId, store, edit } = useSysmlV2Model(host, injected);
    const [options, setOptions] = useState<{ list: RelationOption[]; joined: KernelElement[] } | null>(null);
    const [asking, setAsking] = useState<RelationOption | null>(null);
    const [relating, setRelating] = useState<string | null>(null);
    const [menu, setMenu] = useState<{ x: number; y: number; elementId?: string; edge?: DiagramEdge; line?: DrawnLine | null } | null>(null);
    /** The overview draws parts and items as symbols joined to their owner, or lists them inside it. */
    const [partSymbols, setPartSymbols] = useState(partsAsSymbols);
    const { remove, dialog: removalDialog } = useRemoval(store);
    /** Double-click on empty space: where the search opened, and the element being created from it. `at` is in diagram coordinates. */
    const [quick, setQuick] = useState<{ x: number; y: number; at: Layout | null } | null>(null);
    const [creating, setCreating] = useState<{ kind: KindInfo; ownerId: string | null; at: Layout | null } | null>(null);
    const flow = useRef<ReactFlowInstance | null>(null);
    const diagrams = useDiagrams(store, host);
    /** The list of the toolbar's "New diagram…". */
    const [adding, setAdding] = useState<{ x: number; y: number; ownerId: string | null } | null>(null);

    const views = elements.filter(element => !isReadOnly(element) && element['@type'] === 'ViewUsage');
    /** A diagram of an element is told apart from the others by its owner. */
    const viewName = (item: KernelElement) => {
        const owner = byId.get(item.ownerId ?? '');
        return `${owner && !isPackage(owner) ? `${displayName(owner, byId)} › ` : ''}${displayName(item, byId)}`;
    };
    const view = viewId ? byId.get(viewId) ?? null : null;
    const [renaming, setRenaming] = useState<KernelElement | null>(null);
    const menuElement = menu?.elementId ? byId.get(menu.elementId) : undefined;
    /** The same offering and commands as in the model tree; what they make is shown on the open view. */
    const commands = useElementCommands(store, menuElement ? { element: menuElement } : null, {
        follow: id => { void show(id, null); },
        onCreated: id => { void show(id, null); },
    });
    const content = useMemo(() => viewContent(view, { elements, byId, files }, partSymbols), [view, elements, byId, files, partSymbols]);
    const { kind, shown, needsContext, context, projection } = content;
    const home = view ? viewHome(view, byId) : null;
    /** The chart of the state machine module whose text this view shows; it is edited there. */
    const chart = kind === 'StateTransitionView' && context ? linkedChart(context, byId) : null;

    // A large overview shows names only; the selected element keeps its compartments.
    const drawn: Projection = useMemo(() => view || projection.nodes.length <= 12 ? projection : {
        ...projection,
        nodes: projection.nodes.map(node => node.element?.id === selectionId || !node.compartments.length ? node : {
            ...node, compartments: [], hidden: node.compartments.reduce((sum, compartment) => sum + compartment.lines.length, 0),
        }),
    }, [projection, view, selectionId]);

    const layoutKey = view?.id ?? OVERVIEW;
    const stored = host.project.layouts[layoutKey];
    const layout = useMemo(() => stored ?? {}, [stored]);
    const relayout = (change: (now: Record<string, Layout>) => Record<string, Layout>) => store.arrange(layoutKey, change);
    const move = (id: string, position: Layout) => relayout(now => ({ ...now, [id]: position }));

    const apply = (op: ReturnType<typeof startOp>) => { if (op) void edit(op); else store.notify('This is stated already.'); };

    /** A drag that states something by itself: a transition, or where a behaviour starts or ends. */
    const connectBehaviour = (source: string, target: string): boolean => {
        const from = byId.get(source);
        const to = byId.get(target);
        const files = store.getState().files;
        if (kind === 'ActionFlowView') {
            if (to && source.endsWith(':start')) apply(startOp(to, files, byId));
            else if (from && target.endsWith(':done')) apply(endOp(from, files, byId));
            else return false;
            return true;
        }
        if (kind !== 'StateTransitionView') return false;
        if (to && source.endsWith(':start')) apply(initialStateOp(to, files, byId));
        else if (from && (target.endsWith(':done') || to?.ownerId === from.ownerId)) {
            void edit({
                type: 'create', ownerId: from.ownerId, kind: 'transition',
                source: quoteName(from.name ?? ''), target: to ? quoteName(to.name ?? '') : 'done',
            });
        } else store.notify('A transition joins two states of the same owner.');
        return true;
    };

    const sendMessage = (from: string, to: string) => {
        if (!context) return;
        const end = (id: string) => quoteName(byId.get(id)?.name ?? '');
        void edit({ type: 'create', ownerId: context.id, kind: 'message', name: freeMemberName('message1', context, byId), source: end(from), target: end(to) });
    };

    const connect = (source: string, target: string, sourceHandle: string | null, targetHandle: string | null) => {
        if (connectBehaviour(source, target)) return;
        const resolve = (node: string, handle: string | null) => {
            const found = projection.nodes.find(item => item.id === node);
            const port = found?.ports.find(item => item.id === handle);
            return byId.get(port ? port.elementId : found?.element?.id ?? node);
        };
        const from = resolve(source, sourceHandle);
        const to = resolve(target, targetHandle);
        if (!from || !to) return;
        let list = relationOptions(from, to, kinds, byId, kind === 'InterconnectionView' ? context : null, files);
        if (kind === 'InterconnectionView' && context) {
            // A port belongs to its part's definition, so the end is written as part.port.
            const end = (node: string, handle: string | null) => {
                // The path from the context boundary to the part, then the port.
                const path = handle ? [handle] : [];
                for (let at = projection.nodes.find(item => item.id === node); at && at.shape !== 'frame'; at = projection.nodes.find(item => item.id === at!.parentId)) {
                    path.unshift(at.title);
                }
                return path.join('.');
            };
            list = list.filter(option => option.op.type === 'create').map(option => ({
                ...option,
                op: { ...option.op, ownerId: context.id, source: end(source, sourceHandle), target: end(target, targetHandle) } as RelationOption['op'],
            }));
        }
        if (!list.length) return store.notify(`No relationship is allowed from ${displayName(from, byId)} to ${displayName(to, byId)}.`);
        setOptions({ list, joined: [from, to] });
    };

    const open = (id: string, at: { x: number; y: number }) => {
        const element = byId.get(id);
        if (element && !diagrams.open(element, at, view?.id)) store.select(id);
    };

    /** An element dropped on a symbol is joined to it; one dropped beside the symbols is shown. */
    const drop = (id: string, on: Element | null) => {
        const element = byId.get(id);
        if (element && kind === 'SequenceView' && context) {
            const op = lifelineOp(element, context, store.getState().files, byId);
            if (op) void edit(op);
            else store.notify(`${displayName(element, byId)} cannot be a lifeline here.`);
            return;
        }
        const node = on && projection.nodes.find(item => item.id === on.getAttribute('data-id'));
        if (!element) return;
        if (!node?.element || node.element.id === id) return view ? void exposeOnView(store, [id]) : store.showInDiagram(id);
        const list = relationOptions(node.element, element, kinds, byId, null, files);
        if (!list.length) return store.notify(`No relationship is allowed from ${displayName(node.element, byId)} to ${displayName(element, byId)}.`);
        setOptions({ list, joined: [node.element, element] });
    };

    const askCreate = (event: React.MouseEvent) => {
        if ((event.target as Element).closest(NOT_EMPTY)) return;
        if (chart) return store.notify('States of this view are edited with "Open in state machine".');
        const at = flow.current?.screenToFlowPosition({ x: event.clientX, y: event.clientY });
        setQuick({ x: event.clientX, y: event.clientY, at: at ? { x: Math.round(at.x), y: Math.round(at.y) } : null });
    };

    const pick = (chosen: KindInfo) => {
        const atHome = !!home && offeredKinds(home, kinds, home.file).includes(chosen);
        const owners = chosen.language === 'kerml' ? elements.filter(element => element.file.endsWith('.kerml')) : elements;
        const owner = atHome ? home : defaultOwner(chosen, null, owners, kinds);
        setCreating({ kind: chosen, ownerId: owner?.id ?? null, at: quick!.at });
        setQuick(null);
    };

    /** The new element appears on the open diagram, where it was asked for. */
    const show = async (id: string, at: Layout | null) => {
        const now = store.getState();
        const element = now.byId.get(id);
        // A new view is opened by the dialog; it is not shown on itself.
        if (!element || element['@type'] === 'ViewUsage') return;
        const current = now.viewId ? now.byId.get(now.viewId) : undefined;
        const general = viewKindOf(current ?? null) === 'GeneralView';
        // The general view and the overview keep the place; the other views arrange themselves.
        if (general && at) host.onProjectChange(project => {
            const key = current?.id ?? OVERVIEW;
            return { ...project, layouts: { ...project.layouts, [key]: { ...project.layouts[key], [id]: at } } };
        });
        if (!current) return;
        if (general) return showCreated(store, id);
        const exposed = new Set(exposedElements(current, now.byId).map(item => item.id));
        const inContext = !!context && ancestors(element, now.byId).some(item => item.id === context.id);
        if (!exposed.has(id) && !inContext) await exposeOnView(store, [id]);
    };

    const behaviourActions = (element: KernelElement): MenuAction[] => {
        const owner = byId.get(element.ownerId ?? '');
        if (!owner || element.role || !element.name) return [];
        const files = () => store.getState().files;
        if (familyOf(owner) === 'State' && familyOf(element) === 'State') {
            return [{ label: 'Make initial state', testId: 'v2-menu-initial', run: () => apply(initialStateOp(element, files(), byId)) }];
        }
        if (familyOf(owner) !== 'Action' || !/Action(Usage)$|Node$/.test(element['@type'])) return [];
        return [
            { label: 'Start here', testId: 'v2-menu-start', run: () => apply(startOp(element, files(), byId)) },
            { label: 'End after this', testId: 'v2-menu-end', run: () => apply(endOp(element, files(), byId)) },
        ];
    };

    const elementActions = (element: KernelElement): MenuAction[] => isReadOnly(element) ? [
        commands.copy(element),
        { label: 'Go to text', run: () => store.goToText(element) },
        { label: 'Impact', run: () => store.showImpact(element.id) },
    ] : [
        ...behaviourActions(element),
        { label: 'New relationship…', testId: 'v2-menu-relate', run: () => setRelating(element.id) },
        ...commands.actions(element),
        ...(view && kind === 'GeneralView' ? [{ label: 'Show related elements', testId: 'v2-menu-related', run: () => { void exposeOnView(store, relatedTo(element, byId).map(item => item.id)); } }] : []),
        { label: 'Rename', testId: 'v2-menu-rename', run: () => setRenaming(element) },
        { label: 'Delete', run: () => { void remove(element); } },
        { label: 'Go to text', run: () => store.goToText(element) },
        { label: 'Impact', run: () => store.showImpact(element.id) },
    ];
    const edgeActions = (edge: DiagramEdge): MenuAction[] => {
        const element = byId.get(edge.elementId ?? '');
        const removal = removalOf(edge, byId);
        if (!element) return [];
        if (isReadOnly(element)) return [{ label: 'Go to text', run: () => store.goToText(element) }];
        const owned = edge.kind === 'composite' || edge.kind === 'noncomposite';
        return [
            ...(owned && COMPOSABLE.test(element['@type']) ? [{
                label: element.isReference ? 'Make it composite (part of its owner)' : 'Make it a reference (ref)', testId: 'v2-edge-ref',
                run: () => { void edit({ type: 'set', id: element.id, field: 'reference', value: !element.isReference }); },
            }] : []),
            { label: 'Go to text', run: () => store.goToText(element) },
            ...(removal ? [{ label: removal.label, testId: 'v2-edge-delete', run: () => { void (removal.op.type === 'delete' ? remove(element) : edit(removal.op)); } }] : []),
        ];
    };

    /** How the line is drawn: not part of the model, so also for what is read only. */
    const lineActions = (line: DrawnLine | null): MenuAction[] => {
        if (!line) return [];
        const { ends, points, entry, save } = line;
        const now = entry?.line?.style ?? 'rectilinear';
        const label = { x: entry?.x ?? 0, y: entry?.y ?? 0 };
        return [
            ...LINE_STYLES.filter(item => item.style !== now).map(({ style, text }) => ({
                label: `Line style: ${text}`, testId: `v2-line-${style}`, run: () => save({ ...label, line: restyle(ends, points, entry?.line, style) }),
            })),
            ...(entry?.line?.points.length && now !== 'rectilinear' ? [{ label: 'Remove all bends', testId: 'v2-line-straighten', run: () => save({ ...label, line: { ...entry.line!, points: [] } }) }] : []),
            ...(label.x || label.y ? [{ label: 'Reset label position', testId: 'v2-line-label-reset', run: () => save({ ...entry, x: 0, y: 0 }) }] : []),
            ...(entry?.line ? [{ label: 'Reset line to automatic route', testId: 'v2-line-reset', run: () => save(null) }] : []),
        ];
    };

    const createView = async (newViewKind: ViewKind) => {
        const viewKind = kinds.find(item => item.metaclass === 'ViewUsage');
        if (!viewKind) return store.notify('The kernel catalogue has no view usage.');
        const owner = defaultOwner(viewKind, null, elements, kinds);
        const stem = `${newViewKind.charAt(0).toLowerCase()}${newViewKind.slice(1)}`;
        const names = new Set(views.map(item => item.name));
        let name = stem;
        for (let i = 2; names.has(name); i++) name = `${stem}${i}`;
        const result = await edit({
            type: 'create', ownerId: owner?.id ?? null, ...(owner ? {} : { file: userFiles(files)[0]?.path }), kind: viewKind.kind,
            name: quoteName(name) === name ? name : stem, typedBy: `StandardViewDefinitions::${newViewKind}`,
        });
        if (result?.createdId) store.openView(result.createdId);
    };

    const others = otherEntries(elements);
    /** Opens the view of a viewpoint or view definition; makes it first when there is none. */
    const openEntry = async (entry: KernelElement) => {
        const found = viewShowing(entry, views, elements, byId);
        if (found) return store.openView(found.id);
        const op = newViewOp(entry, views, files, byId);
        const result = op && await edit(op);
        if (!result) return;
        const before = new Set(elements.map(item => result.idMap?.[item.id] ?? item.id));
        const made = store.getState().elements.find(item => !before.has(item.id) && item['@type'] === 'ViewUsage');
        if (made) store.openView(made.id);
    };
    const chooseView = (id: string) => {
        const entry = others.find(item => item.id === id);
        if (entry) void openEntry(entry);
        else store.openView(id || null);
    };

    // The element asked for, then its owners: a feature has no box of its own.
    const sought = asked && byId.get(asked.id);
    const reveal = useMemo(() => asked && sought ? { ids: [sought, ...ancestors(sought, byId)].map(item => item.id), seq: asked.seq } : null, [asked, sought, byId]);
    const select = (id: string | null) => store.select(id && byId.has(id) ? id : null);
    const textual = { shown, elements, byId, selectionId, onSelect: select };
    const quickSections = quick ? sectionsFor(home, creatableKinds(kinds, elements, files)) : [];
    const selected = selectionId ? byId.get(selectionId) : undefined;

    /** The selected element, or its nearest owner that can have a diagram; null: the model. */
    const diagramOwner = () => {
        let at = selected ?? null;
        while (at && !diagramOffers(at, byId).length) at = byId.get(at.ownerId ?? '') ?? null;
        return at;
    };
    const addingTo = adding?.ownerId ? byId.get(adding.ownerId) ?? null : null;

    let body: React.ReactNode;
    if (needsContext && !context) body = <p className="v2-empty">Nothing on this view can be shown as a {VIEW_KINDS.find(item => item.id === kind)!.label}. Expose a suitable element.</p>;
    else if (kind === 'SequenceView') body = <SequenceView {...textual} context={context!} onMessage={sendMessage} onMenu={(id, at) => setMenu({ ...at, elementId: id })} />;
    else if (kind === 'GeometryView') body = <GeometryView {...textual} />;
    else if (kind === 'GridView') body = <GridView {...textual} />;
    else if (kind === 'BrowserView') body = <BrowserView {...textual} />;
    else if (!projection.nodes.length) body = <p className="v2-empty">{context && (kind === 'StateTransitionView' || kind === 'ActionFlowView')
        ? `“${displayName(context, byId)}” is empty. Double-click here or use the palette to add ${kind === 'ActionFlowView' ? 'actions' : 'states'}.`
        : view ? 'This view exposes nothing yet. Drag an element here from the model tree, or double-click to create one.' : 'The model has no elements to draw yet. Double-click here or use the palette to create one.'}</p>;
    else {
        body = <Canvas key={layoutKey} projection={drawn} layout={layout} selectionId={selectionId} onSelect={select} onOpen={open} onMove={move} onLayout={relayout} onConnect={connect}
            onNodeMenu={chart ? undefined : (id, at) => { store.select(id); setMenu({ ...at, elementId: id }); }}
            onEdgeMenu={(edge, at, line) => { if (edge.elementId) store.select(edge.elementId); setMenu({ ...at, edge, line }); }}
            readOnly={!!chart} onFlow={instance => { flow.current = instance; }}
            marks={marksOf(diagnostics, byId).inside} show={reveal} onShown={store.shown} />;
    }

    const undecided = view ? [...new Set(childrenOf(view, byId).flatMap(child => child.undecidedFilters ?? []))] : [];

    return (
        <div data-help-topic="sysml-v2-diagrams" className="v2-diagram" data-testid="v2-diagram"
            onDragOver={event => { if (event.dataTransfer.types.includes(DRAGGED)) event.preventDefault(); }}
            onDrop={event => {
                const id = event.dataTransfer.getData(DRAGGED);
                if (!id) return;
                event.preventDefault();
                drop(id, kind === 'GeneralView' ? (event.target as Element).closest('.react-flow__node') : null);
            }}>
            <div className="v2-toolbar">
                <select aria-label="View" data-testid="v2-view-select" value={view?.id ?? ''} onChange={event => chooseView(event.target.value)}>
                    <option value="">Model overview (not saved)</option>
                    {views.length > 0 && (
                        <optgroup label="Views">
                            {views.map(item => <option key={item.id} value={item.id}>{viewName(item)} : {VIEW_KINDS.find(v => v.id === viewKindOf(item))!.label}</option>)}
                        </optgroup>
                    )}
                    {others.length > 0 && (
                        <optgroup label="Viewpoints and view definitions">
                            {others.map(item => <option key={item.id} value={item.id}>{entryLabel(item, viewName(item), !!viewShowing(item, views, elements, byId))}</option>)}
                        </optgroup>
                    )}
                </select>
                {view && <span className="v2-view-type" data-testid="v2-view-type">View type: {VIEW_KINDS.find(item => item.id === kind)!.label}</span>}
                <select aria-label="New view" data-testid="v2-new-view" value="" onChange={event => { if (event.target.value) void createView(event.target.value as ViewKind); }}>
                    <option value="">New view…</option>
                    {VIEW_KINDS.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
                </select>
                <button type="button" className="ui-control v2-button" data-help-topic="sysml-v2-diagrams" data-testid="v2-new-diagram"
                    title="Add a use case, activity, sequence, state machine or internal structure diagram to the selected element"
                    onClick={event => {
                        const box = event.currentTarget.getBoundingClientRect();
                        setAdding({ x: box.left, y: box.bottom, ownerId: diagramOwner()?.id ?? null });
                    }}>New diagram…</button>
                <button type="button" className="ui-control v2-button" data-testid="v2-expose" disabled={!view || !selected || selected.id === view.id}
                    onClick={() => { void exposeOnView(store, [selected!.id]); }}>Show selection on view</button>
                <button type="button" className="ui-control v2-button" data-help-topic="sysml-v2-diagrams" data-testid="v2-relate" disabled={!selected || isReadOnly(selected)}
                    title="Join the selected element to another one: own it as a part, ref part or item, define, specialize, connect, allocate, satisfy…"
                    onClick={() => setRelating(selected!.id)}>New relationship…</button>
                <button type="button" className="ui-control v2-button" data-help-topic="sysml-v2-diagrams" data-testid="v2-overview-parts" aria-pressed={partSymbols} disabled={!!view}
                    title="In the model overview, draw parts, references and items as symbols joined to their owner and definition. Off: list them inside their owner."
                    onClick={() => {
                        setPartSymbols(!partSymbols);
                        try { localStorage.setItem(PARTS_KEY, partSymbols ? 'off' : 'on'); } catch { /* not remembered */ }
                    }}>Parts as symbols</button>
                {chart && (
                    <button type="button" className="ui-control v2-button v2-primary" data-testid="v2-open-statemachine"
                        onClick={() => openNativeStateMachine(chart, store, host)}>Open in state machine</button>
                )}
                {context && <span className="v2-muted">{notationFor(context['@type']).keyword} {displayName(context, byId)}</span>}
                {chart && <span className="v2-muted">read only</span>}
            </div>
            {view ? (
                <div className="v2-view-frame" data-testid="v2-view-frame">
                    <div className="v2-view-title">
                        «view» {displayName(view, byId)} : {VIEW_KINDS.find(item => item.id === kind)!.label}
                    </div>
                    {undecided.length > 0 && (
                        <div className="v2-muted" data-testid="v2-view-undecided">
                            Not evaluated: filter {undecided.join('; ')}. Elements it would leave out may be shown.
                        </div>
                    )}
                    <div className="v2-canvas engineering-canvas" onDoubleClick={askCreate}>{body}</div>
                </div>
            ) : <div className="v2-canvas engineering-canvas" onDoubleClick={askCreate}>{body}</div>}
            {quick && (
                <Popup key={`${quick.x}:${quick.y}`} x={quick.x} y={quick.y} onClose={() => setQuick(null)}
                    className="v2-popup ui-card" role="dialog" aria-label="Create element" data-testid="v2-quick-create">
                    <div className="v2-popup-head"><strong>New element</strong></div>
                    <ElementPicker sections={quickSections} itemRole="option" itemTestId="v2-quick-item-" searchTestId="v2-quick-search" onPick={pick} />
                </Popup>
            )}
            {creating && <CreateDialog kind={creating.kind} ownerId={creating.ownerId} store={store} onClose={() => setCreating(null)}
                onCreated={id => { void show(id, creating.at); }} />}
            {commands.dialogs}
            {renaming && <RenameDialog data-help-topic="sysml-v2-diagrams" store={store} element={renaming} onClose={() => setRenaming(null)} />}
            {asking && <AskUsage option={asking} store={store} onClose={() => setAsking(null)} />}
            {relating && <RelateDialog store={store} sourceId={relating} onClose={() => setRelating(null)} />}
            {menuElement && isReadOnly(menuElement) && (
                <Popup key={`${menu!.x}:${menu!.y}`} x={menu!.x} y={menu!.y} onClose={() => setMenu(null)} className="v2-popup ui-card" role="menu" aria-label="Library element menu" data-testid="v2-node-menu">
                    <div className="v2-popup-head"><strong>{displayName(menuElement, byId)}</strong><span className="v2-keyword">read only</span></div>
                    <Actions actions={elementActions(menuElement)} onClose={() => setMenu(null)} />
                </Popup>
            )}
            {menuElement && !isReadOnly(menuElement) && (
                <ElementMenu key={`${menu!.x}:${menu!.y}`} x={menu!.x} y={menu!.y} element={menuElement} byId={byId} testId="v2-node-menu"
                    sections={commands.sections} reasons={commands.reasons} actions={elementActions(menuElement)}
                    diagrams={diagrams.actions(menuElement, byId)}
                    onPick={chosen => commands.create(chosen, menuElement.id)} onClose={() => setMenu(null)} />
            )}
            {menu?.edge && (
                <Popup key={`${menu.x}:${menu.y}`} x={menu.x} y={menu.y} onClose={() => setMenu(null)} className="v2-popup ui-card" role="menu" aria-label="Relationship menu" data-testid="v2-edge-menu">
                    <Actions actions={[...(chart ? [] : edgeActions(menu.edge)), ...lineActions(menu.line ?? null)]} onClose={() => setMenu(null)} />
                </Popup>
            )}
            {removalDialog}
            {diagrams.chooser}
            {adding && (
                <Popup key={`${adding.x}:${adding.y}`} x={adding.x} y={adding.y} onClose={() => setAdding(null)} className="v2-popup ui-card" role="menu" aria-label="New diagram" data-testid="v2-new-diagram-menu">
                    <div className="v2-popup-head"><strong>{addingTo ? displayName(addingTo, byId) : 'Model'}</strong><span className="v2-keyword">new diagram</span></div>
                    <Actions onClose={() => setAdding(null)} actions={diagramOffers(addingTo, byId).map(offer => ({
                        label: offer.label, testId: `v2-new-diagram-${offer.id}`, run: () => { void diagrams.make(offer.id, addingTo); },
                    }))} />
                </Popup>
            )}
            {options && (
                <div className="v2-modal" role="dialog" aria-label="Choose relationship" onClick={() => setOptions(null)}>
                    <div className="v2-modal-card ui-card" onClick={event => event.stopPropagation()}>
                        <strong>Create relationship</strong>
                        {options.list.map(option => (
                            <button type="button" key={option.id} className="ui-control v2-button" onClick={() => { setOptions(null); void relate(store, option, options.joined, setAsking); }}>{option.label}</button>
                        ))}
                        <button type="button" className="ui-control v2-button" onClick={() => setOptions(null)}>Cancel</button>
                    </div>
                </div>
            )}
        </div>
    );
}
