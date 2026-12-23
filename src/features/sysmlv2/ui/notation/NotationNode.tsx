import React, { memo } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import type { DiagramNode } from '../diagrams/projection';
import { ProblemMark } from '../Problems';
import type { Mark } from '../problemList';

// Inputs sit on the left and outputs on the right, so a one-way port's arrow points right.
const arrow = { in: '→', out: '→', inout: '↔' } as const;

/** One SysML v2 graphical symbol: the shape class carries the outline, the content carries the text. */
export const NotationNode = memo(function NotationNode({ data, selected }: NodeProps) {
    const node = data as unknown as DiagramNode & { portAt?: Record<string, number>; mark?: Mark };
    const symbolOnly = ['bar', 'diamond', 'start', 'done', 'terminate', 'port', 'dot'].includes(node.shape);
    return (
        <div className={`v2-node v2-shape-${node.shape}${node.region ? ' v2-region' : ''}${selected ? ' v2-node-selected' : ''}`} data-shape={node.shape} data-element={node.id}
            aria-label={`${node.keyword} ${node.title}`.trim()}>
            <Handle type="target" position={Position.Top} />
            {node.mark && <span className="v2-node-mark"><ProblemMark mark={node.mark} /></span>}
            {node.shape === 'actor' ? (
                <>
                    <svg width="30" height="56" viewBox="0 0 30 56" aria-hidden="true" className="v2-stick">
                        <circle cx="15" cy="9" r="7" /><path d="M15,16 V36 M2,24 H28 M15,36 L4,54 M15,36 L26,54" />
                    </svg>
                    <div className="v2-node-title">{node.title}</div>
                </>
            ) : node.shape === 'note' ? (
                <><div className="v2-node-keyword">{node.keyword}</div><div className="v2-node-note">{node.title}</div></>
            ) : symbolOnly ? (
                node.shape === 'port' ? <div className="v2-node-title">{node.title} {node.suffix}</div>
                    : <span className="v2-symbol-label">{node.shape === 'terminate' ? '✕' : ''}</span>
            ) : (
                <>
                    <div className="v2-node-head">
                        <div className="v2-node-keyword">{node.keyword}</div>
                        <div className="v2-node-title">{node.title}{node.suffix ? ` ${node.suffix}` : ''}</div>
                    </div>
                    {!!node.hidden && <div className="v2-node-keyword">+ {node.hidden} more</div>}
                    {node.compartments.map(compartment => (
                        <div className="v2-compartment" key={compartment.title}>
                            <div className="v2-compartment-title">{compartment.title}</div>
                            {compartment.lines.map(line => <div className="v2-compartment-line" key={line.id}>{line.text}</div>)}
                        </div>
                    ))}
                </>
            )}
            {node.shape !== 'port' && node.ports.map((port, index) => {
                const left = port.direction !== 'out';
                return (
                    <div key={port.id} className={`v2-port ${left ? 'v2-port-left' : 'v2-port-right'}`} style={{ top: node.portAt?.[port.id] !== undefined ? node.portAt[port.id] - 8.5 : 30 + index * 24 }}
                        title={`port ${port.conjugated ? '~' : ''}${port.name}${port.direction ? ` (${port.direction})` : ''}`}>
                        <Handle id={port.id} type="source" position={left ? Position.Left : Position.Right} />
                        <span aria-hidden="true">{port.direction ? arrow[port.direction] : ''}</span>
                        <em>{port.conjugated ? '~' : ''}{port.name}</em>
                    </div>
                );
            })}
            {node.shape === 'port' && node.ports[0] && <Handle id={node.ports[0].id} type="source" position={Position.Right} />}
            <Handle type="source" position={Position.Bottom} />
        </div>
    );
});
