/** Placeholders of an accepted statement that are chosen one after the other, as offsets of the text. */
type Range = [number, number];
/** `at`: the one being chosen; `rest`: those that follow. */
export interface Pending { at: Range; rest: Range[] }

const shifted = ([from, to]: Range, by: number): Range => [from + by, to + by];

export const pendingOf = (places: Range[], offset: number): Pending =>
    ({ at: shifted(places[0], offset), rest: places.slice(1).map(place => shifted(place, offset)) });

/** After the text changed: null once something outside the placeholder was edited. */
export function afterEdit(pending: Pending | null, prev: string, next: string): Pending | null {
    if (!pending) return null;
    const [from, to] = pending.at;
    const by = next.length - prev.length;
    // Everything before and behind the placeholder has to be as it was.
    if (next.slice(0, from) !== prev.slice(0, from) || next.slice(to + by) !== prev.slice(to)) return null;
    return { at: [from, to + by], rest: pending.rest.map(place => shifted(place, by)) };
}

/** After [start, end) inside it was replaced by `length` characters: the next one, if any. */
export function nextPlace(pending: Pending | null, start: number, end: number, length: number): Pending | null {
    if (!pending || start < pending.at[0] || end > pending.at[1] || !pending.rest.length) return null;
    return pendingOf(pending.rest, length - (end - start));
}
