/**
 * State-machine undo history. Every edit pushes the model as it was BEFORE the change.
 * Invariant: when index < entries.length - 1, the current model equals entries[index + 1].
 */
export interface SnapshotHistory {
  entries: string[];
  index: number;
}

export const emptyHistory = (): SnapshotHistory => ({ entries: [], index: -1 });

export function pushSnapshot(h: SnapshotHistory, pre: string, limit = 50): SnapshotHistory {
  const entries = [...h.entries.slice(0, h.index + 1), pre];
  while (entries.length > limit) entries.shift();
  return { entries, index: entries.length - 1 };
}

export function undoSnapshot(h: SnapshotHistory, current: string): { history: SnapshotHistory; restore: string } | null {
  if (h.index < 0) return null;
  const entries = h.index === h.entries.length - 1 ? [...h.entries, current] : h.entries;
  return { history: { entries, index: h.index - 1 }, restore: entries[h.index] };
}

export function redoSnapshot(h: SnapshotHistory): { history: SnapshotHistory; restore: string } | null {
  if (h.index + 2 > h.entries.length - 1) return null;
  return { history: { entries: h.entries, index: h.index + 1 }, restore: h.entries[h.index + 2] };
}

export const canUndoHistory = (h: SnapshotHistory): boolean => h.index >= 0;
export const canRedoHistory = (h: SnapshotHistory): boolean => h.index + 2 <= h.entries.length - 1;
