/**
 * Acceptance tests (planner) for the state-machine undo history.
 * Every edit calls pushSnapshot with the model as it was BEFORE the change. Undo restores the last such snapshot;
 * the first undo from the tip also stores the current model so redo can return to it.
 * Invariant: when index < entries.length - 1, the current model equals entries[index + 1].
 */
import { describe, it, expect } from 'vitest';
import { emptyHistory, pushSnapshot, undoSnapshot, redoSnapshot } from './undoHistory';

describe('state-machine undo history (pre-change snapshots)', () => {
  it('one edit, one undo restores the state before that edit; redo returns to after it', () => {
    let h = pushSnapshot(emptyHistory(), 'A'); // model A, then edited to B
    const u = undoSnapshot(h, 'B');
    expect(u?.restore).toBe('A');
    h = u!.history;
    expect(undoSnapshot(h, 'A')).toBeNull();
    const r = redoSnapshot(h);
    expect(r?.restore).toBe('B');
    expect(redoSnapshot(r!.history)).toBeNull();
  });

  it('two edits are undone one at a time, then redone one at a time', () => {
    let h = pushSnapshot(emptyHistory(), 'A'); // A -> B
    h = pushSnapshot(h, 'B'); // B -> C
    const u1 = undoSnapshot(h, 'C');
    expect(u1?.restore).toBe('B');
    const u2 = undoSnapshot(u1!.history, 'B');
    expect(u2?.restore).toBe('A');
    expect(undoSnapshot(u2!.history, 'A')).toBeNull();
    const r1 = redoSnapshot(u2!.history);
    expect(r1?.restore).toBe('B');
    const r2 = redoSnapshot(r1!.history);
    expect(r2?.restore).toBe('C');
    expect(redoSnapshot(r2!.history)).toBeNull();
    // Undo after redoing to the tip does not store C twice.
    const u3 = undoSnapshot(r2!.history, 'C');
    expect(u3?.restore).toBe('B');
    expect(u3!.history.entries).toEqual(['A', 'B', 'C']);
  });

  it('a new edit after undo discards the redo branch', () => {
    let h = pushSnapshot(emptyHistory(), 'A'); // A -> B
    h = pushSnapshot(h, 'B'); // B -> C
    h = undoSnapshot(h, 'C')!.history; // back at B
    h = pushSnapshot(h, 'B'); // B -> D
    expect(redoSnapshot(h)).toBeNull();
    const u = undoSnapshot(h, 'D');
    expect(u?.restore).toBe('B');
    expect(undoSnapshot(u!.history, 'B')?.restore).toBe('A');
  });

  it('nothing to undo or redo on an empty history', () => {
    expect(undoSnapshot(emptyHistory(), 'X')).toBeNull();
    expect(redoSnapshot(emptyHistory())).toBeNull();
  });

  it('keeps at most `limit` snapshots, dropping the oldest', () => {
    let h = emptyHistory();
    for (let i = 0; i < 60; i++) h = pushSnapshot(h, `S${i}`, 50);
    expect(h.entries.length).toBe(50);
    expect(h.entries[0]).toBe('S10');
    expect(h.index).toBe(49);
    expect(undoSnapshot(h, 'S60')?.restore).toBe('S59');
  });
});
