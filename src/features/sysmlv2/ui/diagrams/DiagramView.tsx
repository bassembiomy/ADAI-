/** The diagram tab: the eight OMG standard views plus an unsaved overview of the model. */
import React, { useMemo, useRef, useState } from 'react';
import type { ReactFlowInstance } from '@xyflow/react';
import type { KernelElement, KindInfo } from '../../client/types';
import type { Layout } from '../../project/types';
import type { SysmlV2HostProps } from '../../project/host';
import { useSysmlV2Model, type ModelStore } from '../store';
import { ancestors, appendedBody, childrenOf, defaultOwner, displayName, isDefinition, isPackage, quoteName, referenceName } from '../model';
import { openNativeStateMachine, stateDefinitionOf } from '../stateMachine';
import { notationFor } from '../notation/notation';
import { CreateDialog } from '../CreateDialog';
import { ElementPicker, Popup } from '../ElementPicker';
import { marksOf } from '../problemList';
import { creatableKinds, offeredKinds, sectionsFor } from '../offers';
import { Canvas } from './Canvas';
import { BrowserView, GeometryView, GridView, SequenceView } from './TextualViews';
import { relationOptions, type RelationOption } from './relations';
import {
    VIEW_KINDS, actionFlowProjection, contextFor, exposedElements, generalProjection, interconnectionProjection,
    stateProjection, viewKindOf, type Projection, type ViewKind,
} from './projection';

const OVERVIEW = '__overview__';
/** A double-click on any of these is about that thing, not about empty space. */
const NOT_EMPTY = '.react-flow__node, .react-flow__edge, .react-flow__controls, .react-flow__attribution, button, input, select, textarea, label, a, table, li, .v2-lifeline, .v2-message-line';

export function DiagramView({ host, store: injected }: { host: SysmlV2HostProps; store?: ModelStore }) {
    const { elements, byId, files, kinds, diagnostics, show: asked, viewId, selectionId, store, edit } = useSysmlV2Model(host, injected);
    const [options, setOptions] = useState<RelationOption[] | null>(null);
    /** Double-click on empty space: where the search opened, and the element being created from it. `at` is in diagram coordinates. */
    const [quick, setQuick] = useState<{ x: number; y: number; at: Layout | null } | null>(null);
    const [creating, setCreating] = useState<{ kind: KindInfo; ownerId: string | null; at: Layout | null } | null>(null);
    const flow = useRef<ReactFlowInstance | null>(null);

    const views = elements.filter(element => !element.isLibrary && element['@type'] === 'ViewUsage');
    const view = viewId ? byId.get(viewId) ?? null : null;
    const kind = viewKindOf(view);
    const own = useMemo(() => elements.filter(element => !element.isLibrary), [elements]);
    const shown = useMemo(() => view ? exposedElements(view, byId) : own, [view, byId, own]);
    const needsContext = kind === 'InterconnectionView' || kind === 'ActionFlowView' || kind === 'StateTransitionView' || kind === 'SequenceView';
    const context = useMemo(() => needsContext ? contextFor(kind, shown, byId) : null, [needsContext, kind, shown, byId]);

    const projection: Projection = useMemo(() => {
        if (kind === 'InterconnectionView') return context ? interconnectionProjection(context, byId) : { nodes: [], edges: [] };
        if (kind === 'ActionFlowView') return context ? actionFlowProjection(context, byId, elements) : { nodes: [], edges: [] };
        // `parallel` is written between the name and the body.
        const isParallel = (element: KernelElement) => !!element.bodyRange && /\bparallel\s*\{?\s*$/.test(
            files.find(file => file.path === element.file)?.text.slice(element.range.start, element.bodyRange.start) ?? '');
        if (kind === 'StateTransitionView') return context ? stateProjection(context, byId, isParallel) : { nodes: [], edges: [] };
        if (kind !== 'GeneralView') return { nodes: [], edges: [] };
        // The overview leaves features to their owners' compartments.
        // Views are diagrams of their own (listed in the selector), so the overview leaves them out.
        const listed = view ? shown : shown.filter(element => {
            if (element['@type'] === 'ViewUsage') return false;
            const owner = byId.get(element.ownerId ?? '');
            return !isPackage(element) && (!owner || isPackage(owner));
        });
        return generalProjection(listed, elements, byId);
    }, [kind, context, byId, view, shown, elements, files]);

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
    const move = (id: string, position: Layout) => host.onProjectChange(project => ({
        ...project,
        layouts: { ...project.layouts, [layoutKey]: { ...project.layouts[layoutKey], [id]: position } },
    }));

    const connect = (source: string, target: string, sourceHandle: string | null, targetHandle: string | null) => {
        const resolve = (node: string, handle: string | null) => {
            const found = projection.nodes.find(item => item.id === node);
            const port = found?.ports.find(item => item.id === handle);
            return byId.get(port ? port.elementId : found?.element?.id ?? node);
        };
        const from = resolve(source, sourceHandle);
        const to = resolve(target, targetHandle);
        if (!from || !to) return;
        let list = relationOptions(from, to, kinds, byId, kind === 'InterconnectionView' ? context : null);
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
        setOptions(list);
    };

    const open = (id: string) => {
        const element = byId.get(id);
        if (!element) return;
        if (stateDefinitionOf(element, byId)) void openNativeStateMachine(element, store, host);
        else store.select(id);
    };

    /** Reads the store: it is also called right after a creation, before this component has seen the new model. */
    const expose = async (id: string) => {
        const now = store.getState();
        const element = now.byId.get(id);
        const current = now.viewId ? now.byId.get(now.viewId) : undefined;
        if (!current || !element) return;
        const statement = `expose ${referenceName(element, now.byId)}${isPackage(element) ? '::**' : ''};`;
        await edit({ type: 'replaceBody', id: current.id, text: appendedBody(current, now.files, statement) });
    };

    const askCreate = (event: React.MouseEvent) => {
        if ((event.target as Element).closest(NOT_EMPTY)) return;
        if (stateContext) return store.notify('States of this view are edited with "Open in state machine".');
        const at = flow.current?.screenToFlowPosition({ x: event.clientX, y: event.clientY });
        setQuick({ x: event.clientX, y: event.clientY, at: at ? { x: Math.round(at.x), y: Math.round(at.y) } : null });
    };

    const pick = (chosen: KindInfo) => {
        const inContext = !!context && offeredKinds(context, kinds, context.file).includes(chosen);
        const owners = chosen.language === 'kerml' ? elements.filter(element => element.file.endsWith('.kerml')) : elements;
        const owner = inContext ? context : defaultOwner(chosen, null, owners, kinds);
        setCreating({ kind: chosen, ownerId: owner?.id ?? null, at: quick!.at });
        setQuick(null);
    };

    /** The new element appears on the open diagram, where it was asked for. */
    const show = async (id: string, at: Layout | null) => {
        const now = store.getState();
        const element = now.byId.get(id);
        if (!element) return;
        const current = now.viewId ? now.byId.get(now.viewId) : undefined;
        const general = viewKindOf(current ?? null) === 'GeneralView';
        // The general view and the overview keep the place; the other views arrange themselves.
        if (general && at) host.onProjectChange(project => {
            const key = current?.id ?? OVERVIEW;
            return { ...project, layouts: { ...project.layouts, [key]: { ...project.layouts[key], [id]: at } } };
        });
        if (!current) return;
        const exposed = new Set(exposedElements(current, now.byId).map(item => item.id));
        const inContext = !!context && ancestors(element, now.byId).some(item => item.id === context.id);
        // A feature of an exposed element already shows in its compartments.
        const owner = now.byId.get(element.ownerId ?? '');
        const listed = general && !!owner && !isPackage(owner) && !isDefinition(element) && exposed.has(owner.id);
        if (!exposed.has(id) && !inContext && !listed) await expose(id);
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
            type: 'create', ownerId: owner?.id ?? null, ...(owner ? {} : { file: files[0]?.path }), kind: viewKind.kind,
            name: quoteName(name) === name ? name : stem, typedBy: `StandardViewDefinitions::${newViewKind}`,
        });
        if (result?.createdId) store.openView(result.createdId);
    };

    // The element asked for, then its owners: a feature has no box of its own.
    const sought = asked && byId.get(asked.id);
    const reveal = useMemo(() => asked && sought ? { ids: [sought, ...ancestors(sought, byId)].map(item => item.id), seq: asked.seq } : null, [asked, sought, byId]);
    const select = (id: string | null) => store.select(id && byId.has(id) ? id : null);
    const textual = { shown, elements, byId, selectionId, onSelect: select };
    const stateContext = kind === 'StateTransitionView' ? context : null;
    const quickSections = quick ? sectionsFor(context, creatableKinds(kinds, elements, files)) : [];
    const selected = selectionId ? byId.get(selectionId) : undefined;

    let body: React.ReactNode;
    if (needsContext && !context) body = <p className="v2-empty">Nothing on this view can be shown as a {VIEW_KINDS.find(item => item.id === kind)!.label}. Expose a suitable element.</p>;
    else if (kind === 'SequenceView') body = <SequenceView {...textual} context={context!} />;
    else if (kind === 'GeometryView') body = <GeometryView {...textual} />;
    else if (kind === 'GridView') body = <GridView {...textual} />;
    else if (kind === 'BrowserView') body = <BrowserView {...textual} />;
    else if (!projection.nodes.length) body = <p className="v2-empty">{view ? 'This view exposes nothing yet. Drag an element here from the model tree.' : 'The model has no elements to draw yet. Double-click here or use the palette to create one.'}</p>;
    else {
        body = <Canvas key={layoutKey} projection={drawn} layout={layout} selectionId={selectionId} onSelect={select} onOpen={open} onMove={move} onConnect={connect} readOnly={kind === 'StateTransitionView'} onFlow={instance => { flow.current = instance; }}
            marks={marksOf(diagnostics, byId).inside} show={reveal} onShown={store.shown} />;
    }

    return (
        <div className="v2-diagram" data-testid="v2-diagram"
            onDragOver={event => { if (view) event.preventDefault(); }}
            onDrop={event => {
                const id = event.dataTransfer.getData('application/x-adia-sysmlv2');
                if (id) { event.preventDefault(); void expose(id); }
            }}>
            <div className="v2-toolbar">
                <select aria-label="View" data-testid="v2-view-select" value={view?.id ?? ''} onChange={event => store.openView(event.target.value || null)}>
                    <option value="">Model overview (not saved)</option>
                    {views.map(item => <option key={item.id} value={item.id}>{displayName(item, byId)} : {VIEW_KINDS.find(v => v.id === viewKindOf(item))!.label}</option>)}
                </select>
                {view && <span className="v2-view-type" data-testid="v2-view-type">View type: {VIEW_KINDS.find(item => item.id === kind)!.label}</span>}
                <select aria-label="New view" data-testid="v2-new-view" value="" onChange={event => { if (event.target.value) void createView(event.target.value as ViewKind); }}>
                    <option value="">New view…</option>
                    {VIEW_KINDS.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
                </select>
                <button type="button" className="ui-control v2-button" data-testid="v2-expose" disabled={!view || !selected || selected.id === view.id}
                    onClick={() => { void expose(selected!.id); }}>Show selection on view</button>
                {stateContext && (
                    <button type="button" className="ui-control v2-button v2-primary" data-testid="v2-open-statemachine"
                        onClick={() => { void openNativeStateMachine(stateContext, store, host); }}>Open in state machine</button>
                )}
                {context && <span className="v2-muted">{notationFor(context['@type']).keyword} {displayName(context, byId)}</span>}
                {stateContext && childrenOf(stateContext, byId).length > 0 && <span className="v2-muted">read only</span>}
            </div>
            {view ? (
                <div className="v2-view-frame" data-testid="v2-view-frame">
                    <div className="v2-view-title">
                        «view» {displayName(view, byId)} : {VIEW_KINDS.find(item => item.id === kind)!.label}
                    </div>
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
            {options && (
                <div className="v2-modal" role="dialog" aria-label="Choose relationship" onClick={() => setOptions(null)}>
                    <div className="v2-modal-card ui-card" onClick={event => event.stopPropagation()}>
                        <strong>Create relationship</strong>
                        {options.map(option => (
                            <button type="button" key={option.id} className="ui-control v2-button" onClick={() => { setOptions(null); void edit(option.op); }}>{option.label}</button>
                        ))}
                        <button type="button" className="ui-control v2-button" onClick={() => setOptions(null)}>Cancel</button>
                    </div>
                </div>
            )}
        </div>
    );
}
