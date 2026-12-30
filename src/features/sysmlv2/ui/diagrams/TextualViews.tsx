/** Sequence, Geometry, Grid and Browser views. */
import React, { useRef, useState } from 'react';
import type { KernelElement } from '../../client/types';
import { childrenOf, displayName, featureLine, typingSuffix } from '../model';
import { EDGE_STYLES, keywordLabel } from '../notation/notation';
import { NotationMarkers, markerId } from '../notation/Markers';
import { relationshipsOf, sequenceModel } from './projection';

interface ViewProps {
    shown: KernelElement[];
    elements: KernelElement[];
    byId: Map<string, KernelElement>;
    selectionId: string | null;
    onSelect: (id: string) => void;
}

export function SequenceView({ context, byId, selectionId, onSelect, onMessage, onMenu }: ViewProps & {
    context: KernelElement;
    /** A drag from one lifeline to another. */
    onMessage: (from: string, to: string) => void;
    onMenu: (id: string, at: { x: number; y: number }) => void;
}) {
    const { lifelines, messages } = sequenceModel(context, byId);
    const dragged = useRef<string | null>(null);
    const menu = (id: string) => (event: React.MouseEvent) => { event.preventDefault(); onSelect(id); onMenu(id, { x: event.clientX, y: event.clientY }); };
    const x = (id: string) => 100 + lifelines.findIndex(line => line.id === id) * 200;
    // Tall enough to draw the next message.
    const height = Math.max(320, 90 + (messages.length + 1) * 48);
    if (!lifelines.length) return <p className="v2-empty">“{displayName(context, byId)}” has no parts or occurrences to show as lifelines.</p>;
    return (
        <div data-help-topic="sysml-v2-diagrams" className="v2-scroll">
            <NotationMarkers />
            <svg width={lifelines.length * 200 + 40} height={height} role="img" aria-label={`Sequence of ${displayName(context, byId)}`}
                onMouseUp={() => { dragged.current = null; }} onMouseLeave={() => { dragged.current = null; }}>
                {lifelines.map(line => (
                    <g key={line.id} className={line.id === selectionId ? 'v2-lifeline v2-node-selected' : 'v2-lifeline'} onClick={() => onSelect(line.id)} onContextMenu={menu(line.id)}
                        onMouseDown={event => { if (event.button === 0) { event.preventDefault(); dragged.current = line.id; } }}
                        onMouseUp={() => { if (dragged.current && dragged.current !== line.id) onMessage(dragged.current, line.id); }}>
                        {/* A wider place to press than the line itself. */}
                        <rect className="v2-lifeline-hit" x={x(line.id) - 20} y={48} width={40} height={height - 56} />
                        <rect x={x(line.id) - 80} y={8} width={160} height={40} rx={8} />
                        <text x={x(line.id)} y={25} textAnchor="middle">{keywordLabel(line['@type'])}</text>
                        <text x={x(line.id)} y={41} textAnchor="middle">{displayName(line, byId)} {typingSuffix(line)}</text>
                        <line x1={x(line.id)} y1={48} x2={x(line.id)} y2={height - 8} />
                    </g>
                ))}
                {messages.map((message, index) => (
                    <g key={message.id} className="v2-message-line" onClick={() => onSelect(message.id)} onContextMenu={menu(message.id)}>
                        <line x1={x(message.from)} y1={80 + index * 48} x2={x(message.to)} y2={80 + index * 48} markerEnd={`url(#${markerId('filled-arrow')})`} />
                        <text x={(x(message.from) + x(message.to)) / 2} y={74 + index * 48} textAnchor="middle">{message.label}</text>
                    </g>
                ))}
            </svg>
        </div>
    );
}

export function GeometryView({ shown, byId, selectionId, onSelect }: ViewProps) {
    const items = shown.filter(element => /^(Part|Item)(Usage|Definition)$/.test(element['@type']));
    return (
        <div data-help-topic="sysml-v2-diagrams" className="v2-scroll">
            <p className="v2-empty">Spatial items are listed with their shape attributes. This view does not draw 3D geometry.</p>
            <div className="v2-geometry">
                {items.map(item => {
                    const definition = item.types.map(ref => byId.get(ref.targetId ?? '')).find(Boolean);
                    const attributes = [...childrenOf(item, byId), ...(definition ? childrenOf(definition, byId) : [])]
                        .filter(child => /Attribute|Item|Part/.test(child['@type']));
                    return (
                        <button type="button" key={item.id} className={`v2-geometry-box${item.id === selectionId ? ' v2-node-selected' : ''}`} onClick={() => onSelect(item.id)}>
                            <span>{keywordLabel(item['@type'])}</span>
                            <strong>{displayName(item, byId)} {typingSuffix(item)}</strong>
                            {attributes.map(attribute => <span key={attribute.id}>{featureLine(attribute, byId)}</span>)}
                        </button>
                    );
                })}
            </div>
        </div>
    );
}

export function GridView({ shown, elements, byId, selectionId, onSelect }: ViewProps) {
    const [mode, setMode] = useState<'table' | 'matrix'>('table');
    const rows = shown.filter(element => !!element.name && !element.isLibrary);
    const ids = new Set(shown.map(element => element.id));
    const relations = relationshipsOf(elements, byId).filter(relation => ids.has(relation.source) || ids.has(relation.target));
    const sources = [...new Set(relations.map(relation => relation.source))].map(id => byId.get(id)).filter((e): e is KernelElement => !!e);
    const targets = [...new Set(relations.map(relation => relation.target))].map(id => byId.get(id)).filter((e): e is KernelElement => !!e);
    return (
        <div data-help-topic="sysml-v2-diagrams" className="v2-scroll">
            <div className="v2-toolbar">
                <button type="button" className="ui-control v2-button" aria-pressed={mode === 'table'} onClick={() => setMode('table')}>Table</button>
                <button type="button" className="ui-control v2-button" aria-pressed={mode === 'matrix'} onClick={() => setMode('matrix')}>Relationship matrix</button>
            </div>
            {mode === 'table' ? (
                <table className="v2-table">
                    <thead><tr><th>Name</th><th>Kind</th><th>Defined by</th><th>Id</th><th>Documentation</th></tr></thead>
                    <tbody>{rows.map(element => (
                        <tr key={element.id} className={element.id === selectionId ? 'v2-row-selected' : ''} onClick={() => onSelect(element.id)}>
                            <td>{displayName(element, byId)}</td><td>{keywordLabel(element['@type'])}</td><td>{typingSuffix(element)}</td><td>{element.shortName}</td><td>{element.doc}</td>
                        </tr>
                    ))}</tbody>
                </table>
            ) : relations.length === 0 ? <p className="v2-empty">No relationships between the shown elements.</p> : (
                <table className="v2-table">
                    <thead><tr><th />{targets.map(target => <th key={target.id}>{displayName(target, byId)}</th>)}</tr></thead>
                    <tbody>{sources.map(source => (
                        <tr key={source.id}>
                            <th>{displayName(source, byId)}</th>
                            {targets.map(target => (
                                <td key={target.id}>{relations.filter(r => r.source === source.id && r.target === target.id).map(r => EDGE_STYLES[r.kind].label ?? r.kind).join(', ')}</td>
                            ))}
                        </tr>
                    ))}</tbody>
                </table>
            )}
        </div>
    );
}

export function BrowserView({ shown, byId, selectionId, onSelect }: ViewProps) {
    const ids = new Set(shown.map(element => element.id));
    const roots = shown.filter(element => !ids.has(element.ownerId ?? ''));
    const node = (element: KernelElement): React.ReactNode => {
        const children = childrenOf(element, byId).filter(child => ids.has(child.id));
        return (
            <li data-help-topic="sysml-v2-diagrams" key={element.id}>
                <button type="button" className={element.id === selectionId ? 'v2-row-selected' : ''} onClick={() => onSelect(element.id)}>
                    <span className="v2-keyword">{keywordLabel(element['@type'])}</span> {displayName(element, byId)} {typingSuffix(element)}
                </button>
                {children.length > 0 && <ul>{children.map(node)}</ul>}
            </li>
        );
    };
    return <div className="v2-scroll"><ul className="v2-browser">{roots.map(node)}</ul></div>;
}
