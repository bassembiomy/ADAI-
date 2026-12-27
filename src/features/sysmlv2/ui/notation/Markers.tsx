import React from 'react';
import type { MarkerName } from './notation';

const HEAD: Record<MarkerName, { width: number; refX: number; shape: React.ReactNode }> = {
    'hollow-triangle': { width: 16, refX: 14, shape: <path className="v2-marker-hollow" d="M1,1 L15,7 L1,13 Z" /> },
    'typing-triangle': { width: 24, refX: 22, shape: <><circle className="v2-marker-fill" cx="3" cy="3.5" r="2" /><circle className="v2-marker-fill" cx="3" cy="10.5" r="2" /><path className="v2-marker-hollow" d="M8,1 L23,7 L8,13 Z" /></> },
    'redefinition-triangle': { width: 22, refX: 20, shape: <><path className="v2-marker-line" d="M3,1 L3,13" /><path className="v2-marker-hollow" d="M7,1 L21,7 L7,13 Z" /></> },
    'filled-diamond': { width: 22, refX: 1, shape: <path className="v2-marker-fill" d="M1,7 L11,2 L21,7 L11,12 Z" /> },
    'hollow-diamond': { width: 22, refX: 1, shape: <path className="v2-marker-hollow" d="M1,7 L11,2 L21,7 L11,12 Z" /> },
    'open-arrow': { width: 14, refX: 12, shape: <path className="v2-marker-line" d="M2,2 L12,7 L2,12" /> },
    'filled-arrow': { width: 14, refX: 12, shape: <path className="v2-marker-fill" d="M1,1 L13,7 L1,13 Z" /> },
    'reference-arrow': { width: 20, refX: 18, shape: <><circle className="v2-marker-fill" cx="3" cy="3.5" r="2" /><path className="v2-marker-line" d="M8,2 L18,7 L8,12" /></> },
};

export const markerId = (name: MarkerName) => `v2-marker-${name}`;

/** SVG definitions of every edge end symbol. */
export function NotationMarkers() {
    return (
        <svg className="v2-markers" aria-hidden="true">
            <defs>
                {(Object.keys(HEAD) as MarkerName[]).map(name => (
                    <marker key={name} id={markerId(name)} markerWidth={HEAD[name].width} markerHeight={14} refX={HEAD[name].refX} refY={7}
                        markerUnits="userSpaceOnUse" orient="auto">
                        {HEAD[name].shape}
                    </marker>
                ))}
            </defs>
        </svg>
    );
}
