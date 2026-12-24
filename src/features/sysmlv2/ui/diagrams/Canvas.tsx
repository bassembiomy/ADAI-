/** React Flow canvas for the node-and-edge views. Positions are presentation only and live in project.layouts. */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Background, ConnectionMode, Controls, ReactFlow, ReactFlowProvider, applyNodeChanges, useReactFlow, useUpdateNodeInternals, type Connection, type Edge, type Node, type NodeChange, type ReactFlowInstance } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { Layout } from '../../project/types';
import { NotationMarkers, markerId } from '../notation/Markers';
import { NotationNode } from '../notation/NotationNode';
import { EDGE_STYLES } from '../notation/notation';
import { autoLayout } from './layout';
import { layoutDiagram, nodeBoxes, type Routed } from './elkLayout';
import { RoutedEdge } from './RoutedEdge';
import { showReadably } from './readable';
import type { Mark } from '../problemList';
import type { DiagramEdge, DiagramNode, Projection } from './projection';

const nodeTypes = { sysml: NotationNode };
const edgeTypes = { routed: RoutedEdge };
const elementOf = (node: Node) => (node.data as unknown as DiagramNode).element?.id ?? null;

/**
 * Keeps the places lines start and end at up to date. Ports move along the edge of a symbol without changing its size,
 * which React Flow does not notice; and a symbol replaced while it is being measured is left without any place, and its
 * lines undrawn, for good.
 */
function LineEnds({ ids, computed, nodes }: { ids: string[]; computed: Node[]; nodes: Node[] }) {
    const update = useUpdateNodeInternals();
    const flow = useReactFlow();
    useEffect(() => { if (ids.length) update(ids); }, [ids, computed, update]);
    useEffect(() => {
        const frame = requestAnimationFrame(() => {
            const missing = nodes.filter(node => !flow.getInternalNode(node.id)?.internals.handleBounds).map(node => node.id);
            if (missing.length) update(missing);
        });
        return () => cancelAnimationFrame(frame);
    }, [nodes, flow, update]);
    return null;
}

export function Canvas({ projection, layout, selectionId, onSelect, onOpen, onMove, onConnect, onNodeMenu, onEdgeMenu, readOnly, onFlow, marks, show, onShown }: {
    projection: Projection;
    layout: Record<string, Layout>;
    selectionId: string | null;
    onSelect: (id: string | null) => void;
    onOpen: (id: string, at: { x: number; y: number }) => void;
    onMove: (id: string, position: Layout) => void;
    onConnect: (source: string, target: string, sourceHandle: string | null, targetHandle: string | null) => void;
    /** Right-click on a symbol or a line; `at` is the pointer in the window. */
    onNodeMenu?: (elementId: string, at: { x: number; y: number }) => void;
    onEdgeMenu?: (edge: DiagramEdge, at: { x: number; y: number }) => void;
    readOnly?: boolean;
    /** The flow, for turning a screen position into a diagram position; null once it is gone. */
    onFlow?: (instance: ReactFlowInstance | null) => void;
    /** Problems by element, its contents included. */
    marks?: Map<string, Mark>;
    /** Bring the first of these that is drawn into sight, once. */
    show?: { ids: string[]; seq: number } | null;
    onShown?: () => void;
}) {
    const automatic = useMemo(() => autoLayout(projection), [projection]);
    // The layered layout arrives a moment later (it runs in a worker); until then the simple placement is shown.
    const [routed, setRouted] = useState<{ projection: Projection; layout: Record<string, Layout>; result: Routed } | null>(null);
    useEffect(() => {
        let stale = false;
        layoutDiagram(projection, layout).then(result => { if (!stale) setRouted({ projection, layout, result }); }).catch(error => { console.error('Diagram layout failed', error); if (!stale) setFailed(true); });
        return () => { stale = true; };
    }, [projection, layout]);
    const placed = routed?.result;
    const current = routed?.projection === projection && routed?.layout === layout;
    const [dragging, setDragging] = useState(false);
    const flow = useRef<ReactFlowInstance | null>(null);
    const [ready, setReady] = useState(false);
    useEffect(() => () => onFlow?.(null), []); // eslint-disable-line react-hooks/exhaustive-deps
    const [failed, setFailed] = useState(false);
    const opened = useRef(false);
    // Once, when the placement is known. Its boxes are used directly: the flow may not have taken them over yet.
    useEffect(() => {
        if (opened.current || !ready || !flow.current || (!placed && !failed)) return;
        opened.current = true;
        const at = placed ?? automatic;
        const boxes = [...nodeBoxes(projection.nodes, { ...at.positions, ...layout }, at.sizes).values()];
        void showReadably(flow.current, '.v2-canvas', boxes);
    }, [placed, failed, ready, automatic, projection, layout]);
    // After the opening view is set, so that it is not overridden.
    useEffect(() => {
        if (!show || !ready || !flow.current || (!placed && !failed)) return;
        const id = show.ids.find(item => projection.nodes.some(node => node.id === item));
        if (id) void flow.current.fitView({ nodes: [{ id }], maxZoom: 1, minZoom: 0.6 });
        onShown?.();
    }, [show?.seq, placed, failed, ready]); // eslint-disable-line react-hooks/exhaustive-deps

    // React Flow needs a container before what it contains; the projections list them in that order.
    const computed: Node[] = useMemo(() => projection.nodes.map(node => {
        const size = placed?.sizes.get(node.id) ?? automatic.sizes.get(node.id)!;
        return {
            id: node.id, type: 'sysml', data: { ...node, portAt: placed?.ports[node.id], mark: node.element ? marks?.get(node.element.id) : undefined } as unknown as Record<string, unknown>,
            position: layout[node.id] ?? placed?.positions[node.id] ?? automatic.positions[node.id] ?? { x: 0, y: 0 },
            initialWidth: size.width, initialHeight: size.height, style: { width: size.width, minHeight: size.height },
            ...(node.parentId ? { parentId: node.parentId, extent: 'parent' as const } : {}),
            selected: !!node.element && node.element.id === selectionId,
        };
    }), [projection, layout, automatic, placed, selectionId, marks]);
    const [nodes, setNodes] = useState<Node[]>(computed);
    // The measured size goes along: without it React Flow measures anew, and when two changes follow each other quickly
    // it can miss the second one and leave out every line of the symbol.
    useEffect(() => setNodes(before => {
        const measured = new Map(before.map(node => [node.id, node.measured]));
        return computed.map(node => measured.get(node.id) ? { ...node, measured: measured.get(node.id) } : node);
    }), [computed]);
    const withPorts = useMemo(() => projection.nodes.filter(node => node.ports.length).map(node => node.id), [projection]);

    // A symbol that was added outside the visible part brings the diagram back into sight.
    const known = useRef<Set<string> | null>(null);
    useEffect(() => {
        if (!current || !flow.current) return;
        const added = known.current && projection.nodes.filter(node => !known.current!.has(node.id));
        known.current = new Set(projection.nodes.map(node => node.id));
        const pane = document.querySelector('.v2-canvas')?.getBoundingClientRect();
        if (!added?.length || !pane) return;
        const boxes = nodeBoxes(projection.nodes, { ...placed!.positions, ...layout }, placed!.sizes);
        const { x, y, zoom } = flow.current.getViewport();
        const hidden = added.some(node => {
            const box = boxes.get(node.id);
            return box && (box.x * zoom + x < 0 || box.y * zoom + y < 0 || (box.x + box.width) * zoom + x > pane.width || (box.y + box.height) * zoom + y > pane.height);
        });
        if (hidden) void showReadably(flow.current, '.v2-canvas', [...boxes.values()]);
    }, [current, projection, placed, layout]);

    const edges: Edge[] = useMemo(() => projection.edges.map(edge => {
        const style = EDGE_STYLES[edge.kind];
        const points = current && !dragging ? placed!.routes[edge.id] : undefined;
        return {
            id: edge.id, source: edge.source, target: edge.target,
            sourceHandle: edge.sourceHandle ?? undefined, targetHandle: edge.targetHandle ?? undefined,
            ...(points ? { type: 'routed', data: { points, labelAt: placed!.labels[edge.id] } } : { type: 'smoothstep' }),
            className: `v2-edge v2-edge-${edge.kind}${style.dashed ? ' v2-edge-dashed' : ''}${edge.elementId && edge.elementId === selectionId ? ' v2-edge-selected' : ''}`,
            interactionWidth: 14,
            label: [style.label, edge.label].filter(Boolean).join(' ') || undefined,
            markerStart: style.markerStart ? markerId(style.markerStart) : undefined,
            markerEnd: style.markerEnd ? markerId(style.markerEnd) : undefined,
        };
    }), [projection, placed, current, dragging, selectionId]);

    const edgeOf = (id: string) => projection.edges.find(edge => edge.id === id);
    return (
        <ReactFlowProvider>
            <NotationMarkers />
            <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} minZoom={0.1} onlyRenderVisibleElements={nodes.length > 150} connectionMode={ConnectionMode.Loose}
                nodesConnectable={!readOnly} nodesDraggable deleteKeyCode={null} zoomOnDoubleClick={false}
                onNodesChange={(changes: NodeChange[]) => setNodes(current => applyNodeChanges(changes, current))}
                onInit={instance => { flow.current = instance as unknown as ReactFlowInstance; onFlow?.(flow.current); setReady(true); }}
                onNodeDragStart={() => setDragging(true)}
                onNodeClick={(_, node) => onSelect(elementOf(node))}
                onEdgeClick={(_, edge) => { const id = edgeOf(edge.id)?.elementId; if (id) onSelect(id); }}
                onNodeContextMenu={(event, node) => {
                    const id = elementOf(node);
                    if (!id || !onNodeMenu) return;
                    event.preventDefault();
                    onNodeMenu(id, { x: event.clientX, y: event.clientY });
                }}
                onEdgeContextMenu={(event, edge) => {
                    const drawn = edgeOf(edge.id);
                    if (!drawn || !onEdgeMenu) return;
                    event.preventDefault();
                    onEdgeMenu(drawn, { x: event.clientX, y: event.clientY });
                }}
                onPaneClick={() => onSelect(null)}
                onNodeDoubleClick={(event, node) => { const id = elementOf(node); if (id) onOpen(id, { x: event.clientX, y: event.clientY }); }}
                onNodeDragStop={(_, node) => { setDragging(false); onMove(node.id, { x: Math.round(node.position.x), y: Math.round(node.position.y) }); }}
                onConnect={(connection: Connection) => onConnect(connection.source, connection.target, connection.sourceHandle, connection.targetHandle)}>
                <LineEnds ids={withPorts} computed={computed} nodes={nodes} />
                <Background />
                <Controls showInteractive={false} />
            </ReactFlow>
        </ReactFlowProvider>
    );
}
