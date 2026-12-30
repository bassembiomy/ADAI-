/** Digital thread graph and impact analysis, including simulation models, state machines and run evidence. */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Background, Controls, ReactFlow, ReactFlowProvider } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { ExternalLink, KernelElement, MatrixResult, ThreadResult } from '../../client/types';
import type { SysmlV2Project } from '../../project/types';
import { recordsOf } from '../../verification/evidence';
import { orderRows } from '../diagrams/layout';
import { READABLE, showReadably } from '../diagrams/readable';
import { hasNotation, keywordLabel } from '../notation/notation';
import { displayName, referenceName } from '../model';
import { nativeId } from '../stateMachine';
import { useSysmlV2Model } from '../store';
import type { PanelProps } from './types';
import type { ReactFlowInstance } from '@xyflow/react';
import { layoutDiagram, type Routed } from '../diagrams/elkLayout';
import type { Projection } from '../diagrams/projection';
import { RoutedEdge } from '../diagrams/RoutedEdge';

const edgeTypes = { routed: RoutedEdge };

/** Artefacts outside the text that the thread must show. */
export function externalLinks(elements: KernelElement[], matrix: MatrixResult | null, project: SysmlV2Project): ExternalLink[] {
    const known = new Set(elements.map(element => element.id));
    const links: ExternalLink[] = [];
    for (const element of elements) {
        const chart = element['@type'] === 'StateDefinition' && !element.isLibrary ? nativeId(element) : null;
        if (chart) links.push({ id: `statemachine:${chart}`, kind: 'ADIA state machine', name: element.name ?? chart, elementId: element.id, relation: 'realizedBy' });
    }
    for (const testCase of matrix?.cases ?? []) {
        if (testCase.tool && known.has(testCase.id)) {
            links.push({ id: testCase.tool.uri, kind: testCase.tool.toolName, name: testCase.tool.uri.replace('adia://', ''), elementId: testCase.id, relation: 'executes' });
        }
    }
    const latest = recordsOf(project).at(-1);
    for (const run of latest?.runs ?? []) {
        if (known.has(run.caseId)) {
            links.push({ id: `run:${latest!.id}:${run.caseId}`, kind: 'Run evidence', name: `${run.status} ${new Date(latest!.at).toLocaleString()}`, elementId: run.caseId, relation: 'evidence' });
        }
    }
    return links;
}

const relationOf = (edge: { kind?: unknown; relation?: unknown }) => String(edge.kind ?? edge.relation ?? '');
/** Structural links that would bury the trace; off until asked for. */
const QUIET = ['typedBy', 'contains'];

/** Left to right: requirements, definitions, usages, behaviour, verification, external artefacts. */
const columnOf = (kind: string) => {
    if (/X-Bridges|V-Lab|state machine|Run evidence/i.test(kind)) return 5;
    if (/Requirement|Concern/.test(kind)) return 0;
    if (/(VerificationCase|AnalysisCase)/.test(kind)) return 4;
    if (/Action|State|Calculation|Constraint|UseCase|Transition/.test(kind)) return 3;
    return /Definition|Package/.test(kind) ? 1 : 2;
};

export function ThreadPanel({ host, store }: PanelProps) {
    const { files, elements, byId, impactId, selectionId } = useSysmlV2Model(host, store);
    const [thread, setThread] = useState<ThreadResult | null>(null);
    const [links, setLinks] = useState<ExternalLink[]>([]);
    const [target, setTarget] = useState(impactId ?? selectionId ?? '');
    const [direction, setDirection] = useState<'downstream' | 'upstream' | 'both'>('both');
    const [impact, setImpact] = useState<ThreadResult | null>(null);
    const [shownRelations, setShownRelations] = useState<Record<string, boolean>>({});
    const relations = useMemo(() => [...new Set((thread?.edges ?? []).map(relationOf))].sort(), [thread]);
    const isShown = (relation: string) => shownRelations[relation] ?? !QUIET.includes(relation);

    useEffect(() => { if (impactId) setTarget(impactId); }, [impactId]);
    useEffect(() => {
        let stale = false;
        (async () => {
            const { link } = store.getState();
            const matrix = await store.client.matrix(files, undefined, link.files === files ? link.values : undefined);
            const external = externalLinks(elements, matrix, host.project);
            const result = await store.client.thread(files, external);
            if (!stale) { setLinks(external); setThread(result); setImpact(null); }
        })().catch(error => { if (!stale) store.report(error); });
        return () => { stale = true; };
    }, [files, elements, store, host.project.runs]);

    const analyze = async (id: string) => {
        setTarget(id);
        if (!id) return setImpact(null);
        try {
            setImpact(await store.client.impact(files, id, direction, undefined, links));
        } catch (error) {
            store.report(error);
        }
    };
    useEffect(() => {
        if (!thread || !target) return;
        // An element that has since been deleted or renamed has no impact to show.
        if (!thread.nodes.some(node => node.id === target)) { setTarget(''); setImpact(null); }
        else void analyze(target);
    }, [thread, direction]); // eslint-disable-line react-hooks/exhaustive-deps

    const graph = useMemo(() => {
        const links = (thread?.edges ?? []).filter(edge => isShown(relationOf(edge)));
        const connected = new Set(links.flatMap(edge => [edge.source, edge.target]));
        const affected = new Set((impact?.nodes ?? []).map(node => node.id));
        const linked = (thread?.nodes ?? []).filter(node => connected.has(node.id));
        const columns: string[][] = Array.from({ length: 6 }, () => []);
        linked.forEach(node => columns[columnOf(String(node.kind ?? ''))].push(node.id));
        const rows = orderRows(columns, links);
        const used = columns.map((column, index) => column.length ? index : -1).filter(index => index >= 0);
        // What the layered layout needs: the boxes, their column and the links.
        const projection: Projection = {
            nodes: linked.map(node => ({ id: node.id, element: null, shape: 'usage', keyword: '', title: '', suffix: '', compartments: [], ports: [] })),
            edges: links.map((edge, index) => ({ id: `${index}`, source: edge.source, target: edge.target, kind: 'connection' })),
        };
        const partition = new Map(linked.map(node => [node.id, used.indexOf(columnOf(String(node.kind ?? '')))]));
        const nodes = linked.map(node => ({
            id: node.id, position: { x: used.indexOf(columnOf(String(node.kind ?? ''))) * 290, y: rows.get(node.id)! * 72 },
            initialWidth: 200, initialHeight: 48, sourcePosition: 'right' as any, targetPosition: 'left' as any,
            data: { label: <><div className="v2-keyword">{hasNotation(String(node.kind)) ? keywordLabel(String(node.kind)) : String(node.kind ?? '')}</div><div>{node.name ?? byId.get(node.id)?.name ?? node.id}</div></> },
            className: `v2-thread-node${affected.has(node.id) ? ' v2-thread-affected' : ''}${node.id === target ? ' v2-node-selected' : ''}`,
        }));
        const edges = links.map((edge, index) => ({
            id: `${index}`, source: edge.source, target: edge.target, label: relationOf(edge),
            className: affected.has(edge.source) && affected.has(edge.target) ? 'v2-edge v2-edge-affected' : 'v2-edge',
        }));
        return { nodes, edges, projection, partition };
    }, [thread, impact, target, shownRelations, byId]); // eslint-disable-line react-hooks/exhaustive-deps

    const [routed, setRouted] = useState<{ projection: Projection; result: Routed } | null>(null);
    const flow = useRef<ReactFlowInstance<any, any> | null>(null);
    useEffect(() => {
        let stale = false;
        const { projection, partition } = graph;
        const sizes = new Map(projection.nodes.map(node => [node.id, { width: 200, height: 48 }]));
        layoutDiagram(projection, {}, { sizes, partition, sideways: true })
            .then(result => { if (!stale) setRouted({ projection, result }); })
            .catch(error => console.error('Thread layout failed', error));
        return () => { stale = true; };
    }, [graph.projection]); // eslint-disable-line react-hooks/exhaustive-deps
    const placed = routed?.projection === graph.projection ? routed.result : null;
    useEffect(() => {
        if (placed) requestAnimationFrame(() => { if (flow.current) void showReadably(flow.current, '.v2-thread .v2-canvas'); });
    }, [!!placed]); // eslint-disable-line react-hooks/exhaustive-deps
    const nodes = placed ? graph.nodes.map(node => ({ ...node, position: placed.positions[node.id] ?? node.position })) : graph.nodes;
    const edges = placed ? graph.edges.map(edge => placed.routes[edge.id]
        ? { ...edge, type: 'routed', data: { points: placed.routes[edge.id], labelAt: placed.labels[edge.id] } } : edge) : graph.edges;

    const choices = elements.filter(element => !element.isLibrary && element.name);
    const nameOf = (id: string) => {
        const element = byId.get(id);
        return element ? displayName(element, byId) : thread?.nodes.find(node => node.id === id)?.name ?? id;
    };

    return (
        <div data-help-topic="sysml-v2" className="v2-thread" data-testid="v2-thread">
            <div className="v2-toolbar">
                <label>Impact of{' '}
                    <select data-testid="v2-impact-element" value={target} onChange={event => { void analyze(event.target.value); }}>
                        <option value="">Choose an element…</option>
                        {choices.map(element => <option key={element.id} value={element.id}>{referenceName(element, byId)}</option>)}
                    </select>
                </label>
                <select aria-label="Impact direction" value={direction} onChange={event => setDirection(event.target.value as typeof direction)}>
                    <option value="downstream">What it affects</option><option value="upstream">What it depends on</option><option value="both">Both</option>
                </select>
                {thread && <span className="v2-muted">{graph.nodes.length} linked items, {graph.edges.length} links</span>}
            </div>
            {relations.length > 0 && (
                <fieldset className="v2-toolbar v2-relations" data-testid="v2-thread-relations">
                    <legend className="v2-muted">Relations</legend>
                    {relations.map(relation => (
                        <label key={relation}>
                            <input type="checkbox" checked={isShown(relation)} onChange={event => setShownRelations(current => ({ ...current, [relation]: event.target.checked }))} /> {relation}
                        </label>
                    ))}
                </fieldset>
            )}
            <div className="v2-thread-body">
                <div className="v2-canvas engineering-canvas">
                    {!thread ? <p className="v2-empty">Building the digital thread…</p> : !graph.nodes.length ? <p className="v2-empty">No traceability links yet.</p> : (
                        <ReactFlowProvider>
                            <ReactFlow key={`${graph.nodes.length}:${graph.edges.length}`} nodes={nodes} edges={edges} edgeTypes={edgeTypes} fitView fitViewOptions={READABLE} onInit={instance => { flow.current = instance; void showReadably(instance, '.v2-thread .v2-canvas'); }} minZoom={0.1} nodesConnectable={false} deleteKeyCode={null}
                                onlyRenderVisibleElements={graph.nodes.length > 150}
                                onNodeClick={(_, node) => { if (byId.has(node.id)) { store.select(node.id); void analyze(node.id); } }}>
                                <Background /><Controls showInteractive={false} />
                            </ReactFlow>
                        </ReactFlowProvider>
                    )}
                </div>
                {impact && (
                    <aside className="v2-matrix-detail ui-card" data-testid="v2-impact-list">
                        <strong>{impact.nodes.length} items in the impact of {nameOf(target)}</strong>
                        <ul>{impact.nodes.map(node => <li key={node.id}><span className="v2-keyword">{String(node.kind ?? '')}</span> {node.name ?? nameOf(node.id)}</li>)}</ul>
                    </aside>
                )}
            </div>
        </div>
    );
}
