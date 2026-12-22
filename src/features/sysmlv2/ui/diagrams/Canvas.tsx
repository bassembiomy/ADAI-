/** React Flow canvas for the node-and-edge views. Positions are presentation only and live in project.layouts. */
import React, { useEffect, useMemo, useState } from 'react';
import { Background, ConnectionMode, Controls, ReactFlow, ReactFlowProvider, applyNodeChanges, type Connection, type Edge, type Node, type NodeChange } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { Layout } from '../../project/types';
import { NotationMarkers, markerId } from '../notation/Markers';
import { NotationNode } from '../notation/NotationNode';
import { EDGE_STYLES } from '../notation/notation';
import { autoLayout, sizeOf } from './layout';
import type { Projection } from './projection';

const nodeTypes = { sysml: NotationNode };

export function Canvas({ projection, layout, selectionId, onSelect, onOpen, onMove, onConnect, readOnly }: {
    projection: Projection;
    layout: Record<string, Layout>;
    selectionId: string | null;
    onSelect: (id: string | null) => void;
    onOpen: (id: string) => void;
    onMove: (id: string, position: Layout) => void;
    onConnect: (source: string, target: string, sourceHandle: string | null, targetHandle: string | null) => void;
    readOnly?: boolean;
}) {
    const automatic = useMemo(() => autoLayout(projection), [projection]);
    const computed: Node[] = useMemo(() => projection.nodes.map(node => {
        const size = sizeOf(node);
        return {
            id: node.id, type: 'sysml', data: node as unknown as Record<string, unknown>,
            position: layout[node.id] ?? automatic[node.id] ?? { x: 0, y: 0 },
            initialWidth: size.width, initialHeight: size.height, style: { width: size.width, minHeight: size.height },
            selected: node.id === selectionId,
        };
    }), [projection, layout, automatic, selectionId]);
    const [nodes, setNodes] = useState<Node[]>(computed);
    useEffect(() => setNodes(computed), [computed]);

    const edges: Edge[] = useMemo(() => projection.edges.map(edge => {
        const style = EDGE_STYLES[edge.kind];
        return {
            id: edge.id, source: edge.source, target: edge.target,
            sourceHandle: edge.sourceHandle ?? undefined, targetHandle: edge.targetHandle ?? undefined,
            type: 'smoothstep', className: `v2-edge v2-edge-${edge.kind}${style.dashed ? ' v2-edge-dashed' : ''}`,
            label: [style.label, edge.label].filter(Boolean).join(' ') || undefined,
            markerStart: style.markerStart ? markerId(style.markerStart) : undefined,
            markerEnd: style.markerEnd ? markerId(style.markerEnd) : undefined,
        };
    }), [projection]);

    return (
        <ReactFlowProvider>
            <NotationMarkers />
            <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} minZoom={0.1} fitView onlyRenderVisibleElements={nodes.length > 150} connectionMode={ConnectionMode.Loose}
                nodesConnectable={!readOnly} nodesDraggable deleteKeyCode={null}
                onNodesChange={(changes: NodeChange[]) => setNodes(current => applyNodeChanges(changes, current))}
                onNodeClick={(_, node) => onSelect(node.id)}
                onPaneClick={() => onSelect(null)}
                onNodeDoubleClick={(_, node) => onOpen(node.id)}
                onNodeDragStop={(_, node) => onMove(node.id, { x: Math.round(node.position.x), y: Math.round(node.position.y) })}
                onConnect={(connection: Connection) => onConnect(connection.source, connection.target, connection.sourceHandle, connection.targetHandle)}>
                <Background />
                <Controls showInteractive={false} />
            </ReactFlow>
        </ReactFlowProvider>
    );
}
