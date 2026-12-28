/** A line of a diagram that the user can form: drag a segment, a bend, an end or the label. Escape gives a drag up. */
import React, { useEffect, useRef, useState } from 'react';
import { BaseEdge, EdgeText, useReactFlow, type EdgeProps } from '@xyflow/react';
import type { Layout } from '../../project/types';
import { longestMiddle } from './elkLayout';
import { dragBend, dragEnd, dragSegment, linePath, linePoints, removeBend, settle, shapeOf, type LineEnds } from './lineShape';
import type { Point } from './router';

export interface LineData {
    /** As drawn: the automatic route, or that of the formed line. */
    points: Point[];
    /** Where the label is without the user's move. */
    labelAt: Point;
    ends: LineEnds;
    entry?: Layout;
    /** Clicked last: its bends and ends are shown. */
    active: boolean;
    onForm: (id: string, entry: Layout) => void;
    onActivate: (id: string) => void;
}

/** Pointer way in pixels from which a press is a drag. */
const START = 4;

export function LineEdge({ data, label, markerStart, markerEnd, id }: EdgeProps) {
    const { points: settled, labelAt, ends, entry, active, onForm, onActivate } = data as unknown as LineData;
    const flow = useReactFlow();
    const [draft, setDraft] = useState<Layout | null>(null);
    const stop = useRef<(() => void) | null>(null);
    useEffect(() => () => stop.current?.(), []);

    const shown = draft ?? entry;
    const formed = shown?.line && linePoints(ends, shown.line);
    const points = formed ? formed.points : settled;
    const style = shown?.line?.style ?? 'rectilinear';
    const base = draft?.line ? longestMiddle(points) : labelAt;
    const at = { x: base.x + (shown?.x ?? 0), y: base.y + (shown?.y ?? 0) };

    /** Follows the pointer; `next` makes the entry of where it is now from what it was when the drag began. */
    const drag = (event: React.PointerEvent, next: (grab: Point, to: Point) => Layout) => {
        if (event.button !== 0) return;
        event.stopPropagation();
        const grab = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
        let latest: Layout | null = null;
        const move = (now: PointerEvent) => {
            if (!latest && Math.hypot(now.clientX - event.clientX, now.clientY - event.clientY) < START) return;
            if (!latest) onActivate(id);
            latest = next(grab, flow.screenToFlowPosition({ x: now.clientX, y: now.clientY }));
            setDraft(latest);
        };
        const finish = () => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            window.removeEventListener('pointercancel', finish);
            window.removeEventListener('keydown', key, true);
            stop.current = null;
            setDraft(null);
        };
        const up = () => {
            finish();
            if (latest) onForm(id, latest.line ? { ...latest, line: settle(ends, latest.line) } : latest);
        };
        const key = (pressed: KeyboardEvent) => {
            if (pressed.key !== 'Escape') return;
            pressed.stopPropagation();
            finish();
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', finish);
        window.addEventListener('keydown', key, true);
        stop.current = finish;
    };
    const moved = { x: entry?.x ?? 0, y: entry?.y ?? 0 };
    const line = entry?.line ?? shapeOf(ends, settled);
    const last = points.length - 1;
    const free = (end: 'source' | 'target') => !ends[end].port;

    return (
        <>
            <BaseEdge id={id} path={linePath(points, style, formed?.from, formed?.to)} markerStart={markerStart} markerEnd={markerEnd} interactionWidth={14} />
            {points.slice(1).map((point, index) => {
                const from = points[index];
                const cursor = style !== 'rectilinear' ? 'move' : Math.abs(from.y - point.y) < 0.5 ? 'ns-resize' : 'ew-resize';
                return <line data-help-topic="sysml-v2-diagrams" key={index} className="nopan v2-line-grip" data-testid="v2-line-segment" x1={from.x} y1={from.y} x2={point.x} y2={point.y} style={{ cursor }}
                    onPointerDown={event => { const split = event.shiftKey; drag(event, (grab, to) => ({ ...moved, line: dragSegment(ends, line, settled, index, grab, to, split) })); }} />;
            })}
            {active && points.map((point, index) => {
                const end = index === 0 ? 'source' : index === last ? 'target' : null;
                if (end ? !free(end) : style === 'rectilinear') return null;
                return <circle data-help-topic="sysml-v2-diagrams" key={index} className={`nopan v2-line-handle${end ? ' v2-line-end' : ''}`} data-testid={end ? `v2-line-${end}` : 'v2-line-bend'} cx={point.x} cy={point.y} r={4.5}
                    onPointerDown={event => drag(event, (_, to) => ({ ...moved, line: end ? dragEnd(ends, line, end === 'source' ? 'from' : 'to', to) : dragBend(ends, line, index - 1, to) }))}
                    onDoubleClick={event => { event.stopPropagation(); if (!end) onForm(id, { ...moved, line: removeBend(line, index - 1) }); }} />;
            })}
            {label && (
                <g data-help-topic="sysml-v2-diagrams" className="nopan v2-line-label" data-testid="v2-line-label"
                    onPointerDown={event => drag(event, (grab, to) => ({ ...(entry?.line ? { line: entry.line } : {}), x: Math.round(moved.x + to.x - grab.x), y: Math.round(moved.y + to.y - grab.y) }))}>
                    <EdgeText x={at.x} y={at.y} label={label} />
                </g>
            )}
        </>
    );
}
