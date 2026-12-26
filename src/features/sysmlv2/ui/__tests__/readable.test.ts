import { describe, expect, it } from 'vitest';
import { openingViewport } from '../diagrams/readable';

const view = { width: 800, height: 500 };
const box = (x: number, y: number) => ({ x, y, width: 100, height: 60 });
const visible = (boxes: ReturnType<typeof box>[], at: { x: number; y: number; zoom: number }) => boxes.filter(b =>
    (b.x + b.width) * at.zoom + at.x > 0 && b.x * at.zoom + at.x < view.width && (b.y + b.height) * at.zoom + at.y > 0 && b.y * at.zoom + at.y < view.height);

describe('opening viewport', () => {
    it('centres a diagram that fits at a readable zoom', () => {
        expect(openingViewport([box(100, 100), box(300, 200)], view)).toEqual({ zoom: 1, x: 150, y: 70 });
    });

    it('starts a large grid on its top-left corner', () => {
        const boxes = Array.from({ length: 900 }, (_, i) => box(20 + (i % 30) * 150, 20 + Math.floor(i / 30) * 110));
        expect(openingViewport(boxes, view)).toEqual({ zoom: 0.6, x: 4, y: 4 });
    });

    it('skips the empty corner of a wide tree', () => {
        const root = box(30_000, 0);
        const leaves = Array.from({ length: 400 }, (_, i) => box(i * 150, 1200));
        const boxes = [root, ...leaves];
        const at = openingViewport(boxes, view)!;
        expect(at.zoom).toBe(0.6);
        expect(at.x).toBe(16);
        expect(visible(boxes, at).length).toBeGreaterThanOrEqual(8);
    });

    it('says nothing without boxes or room', () => {
        expect(openingViewport([], view)).toBeNull();
        expect(openingViewport([box(0, 0)], { width: 0, height: 0 })).toBeNull();
    });
});
