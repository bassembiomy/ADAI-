import { describe, expect, it } from 'vitest';
import { placeValuePropertyBoxes, VALUE_BOX_HEIGHT, type PlacementRect } from './ibdValuePlacement';

const inside = (inner: PlacementRect, outer: PlacementRect) =>
  inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;
const world = (rel: PlacementRect, owner: PlacementRect): PlacementRect => ({ ...rel, x: rel.x + owner.x, y: rel.y + owner.y });

describe('placeValuePropertyBoxes', () => {
  const frame: PlacementRect = { x: 50, y: 50, width: 3000, height: 2400 };

  it('on a frame much larger than the window, the boxes land inside the visible area and inside the frame', () => {
    const visible: PlacementRect = { x: 0, y: 0, width: 1200, height: 700 };
    const boxes = placeValuePropertyBoxes({ count: 6, owner: frame, ownerIsFrame: true, visible })!;
    expect(boxes).toHaveLength(6);
    for (const box of boxes) {
      const w = world(box, frame);
      expect(inside(w, visible)).toBe(true);
      expect(inside(w, frame)).toBe(true);
      expect(box.height).toBe(VALUE_BOX_HEIGHT);
    }
  });

  it('follows the visible area when the view is scrolled to another part of the frame', () => {
    const visible: PlacementRect = { x: 1500, y: 1200, width: 1000, height: 600 };
    const boxes = placeValuePropertyBoxes({ count: 3, owner: frame, ownerIsFrame: true, visible })!;
    for (const box of boxes) expect(inside(world(box, frame), visible)).toBe(true);
  });

  it('does not overlap boxes that are already shown and never overlaps each other', () => {
    const visible: PlacementRect = { x: 0, y: 0, width: 1200, height: 700 };
    const occupied: PlacementRect[] = [{ x: 58, y: 58, width: 150, height: 24 }];
    const boxes = placeValuePropertyBoxes({ count: 4, owner: frame, ownerIsFrame: true, visible, occupied })!.map(b => world(b, frame));
    const all = [...occupied, ...boxes];
    for (let i = 0; i < all.length; i += 1) for (let j = i + 1; j < all.length; j += 1) {
      const a = all[i]; const b = all[j];
      expect(a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height).toBe(false);
    }
  });

  it('a small part symbol that is visible gets its boxes inside the part', () => {
    const part: PlacementRect = { x: 300, y: 200, width: 200, height: 160 };
    const boxes = placeValuePropertyBoxes({ count: 2, owner: part, ownerIsFrame: false, visible: { x: 0, y: 0, width: 1200, height: 700 } })!;
    expect(boxes).toHaveLength(2);
    for (const box of boxes) expect(inside(world(box, part), part)).toBe(true);
  });

  it('returns null when the owner is not visible, so the default layout is kept', () => {
    expect(placeValuePropertyBoxes({ count: 2, owner: frame, ownerIsFrame: true, visible: { x: 5000, y: 5000, width: 800, height: 600 } })).toBeNull();
  });
});
