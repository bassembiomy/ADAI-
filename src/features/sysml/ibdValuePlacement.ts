/**
 * Where "Show value properties" puts new value property boxes on an IBD. Boxes without a stored position are laid out
 * at the bottom of their owner symbol, which on a large IBD at 100 % is off-screen; this places them inside the part of
 * the owner (frame or part symbol) that is currently visible, never outside the owner. Positions are relative to the
 * owner symbol, as the presentation stores them.
 */
export interface PlacementRect { x: number; y: number; width: number; height: number }

export const VALUE_BOX_HEIGHT = 24;
const GAP = 8;
const INSET = 8;

export function valueBoxWidth(ownerIsFrame: boolean, ownerWidth: number): number {
  return ownerIsFrame ? 150 : Math.max(60, Math.min(150, ownerWidth - 16));
}

const intersect = (a: PlacementRect, b: PlacementRect): PlacementRect | null => {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
};
const overlaps = (a: PlacementRect, b: PlacementRect) => intersect(a, b) !== null;

/**
 * `owner` and `visible` are in world coordinates; `occupied` are the world rectangles of boxes already shown.
 * Returns one owner-relative rectangle per box, or null when none of the owner is visible or the visible part is too
 * small for a box (the caller then keeps the default layout at the owner's bottom).
 */
export function placeValuePropertyBoxes(input: {
  count: number;
  owner: PlacementRect;
  ownerIsFrame: boolean;
  visible: PlacementRect;
  occupied?: readonly PlacementRect[];
}): PlacementRect[] | null {
  const { count, owner, ownerIsFrame, visible } = input;
  if (count <= 0) return [];
  const width = valueBoxWidth(ownerIsFrame, owner.width);
  const height = VALUE_BOX_HEIGHT;
  const shown = intersect(owner, visible);
  if (!shown) return null;
  const area: PlacementRect = {
    x: shown.x + INSET, y: shown.y + INSET, width: shown.width - 2 * INSET, height: shown.height - 2 * INSET,
  };
  if (area.width < Math.min(width, 60) || area.height < height) return null;
  const boxW = Math.min(width, area.width);
  const columns = Math.max(1, Math.floor((area.width + GAP) / (boxW + GAP)));
  const placed: PlacementRect[] = [];
  const taken = [...(input.occupied ?? [])];
  const maxY = area.y + area.height - height;
  // Row-major from the top-left of the visible part of the owner; slots already taken by a box are skipped, and the
  // last row is held inside the owner's visible area (boxes may then stack closer rather than leave it).
  for (let slot = 0, produced = 0; produced < count && slot < count + taken.length + columns * 50; slot += 1) {
    const row = Math.floor(slot / columns);
    const col = slot % columns;
    const rect: PlacementRect = {
      x: area.x + col * (boxW + GAP),
      y: Math.min(area.y + row * (height + 6), maxY),
      width: boxW, height,
    };
    if (taken.some(other => overlaps(rect, other)) && rect.y < maxY) continue;
    taken.push(rect);
    placed.push({ x: rect.x - owner.x, y: rect.y - owner.y, width: rect.width, height: rect.height });
    produced += 1;
  }
  return placed.length === count ? placed : null;
}
