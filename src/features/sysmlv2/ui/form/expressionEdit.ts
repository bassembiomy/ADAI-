/** Putting an expression together. Stub: the builder work package fills it. */
export const SLOT = '…';
export interface Draft { text: string; start: number; end: number }
export function place(draft: Draft, _item: { kind: 'value' | 'operator' | 'function'; insert: string }, _operators: { insert: string; priority?: number; operands?: number }[]): Draft {
    return draft;
}
