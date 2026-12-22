/** An edge drawn along the points the layout computed. */
import React from 'react';
import { BaseEdge, type EdgeProps } from '@xyflow/react';
import type { Point } from './router';

export function RoutedEdge({ data, label, markerStart, markerEnd, id }: EdgeProps) {
    const { points, labelAt } = data as unknown as { points: Point[]; labelAt: Point };
    const path = points.map((point, index) => `${index ? 'L' : 'M'}${point.x},${point.y}`).join(' ');
    return <BaseEdge id={id} path={path} label={label} labelX={labelAt.x} labelY={labelAt.y} markerStart={markerStart} markerEnd={markerEnd} />;
}
