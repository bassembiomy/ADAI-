/** Where the zigzag lines go, and how they follow the text until the next check. */
import type { Diagnostic, Repair } from '../../client/types';
import { tokenize, type SyntaxToken } from './syntax';

export interface TextMark { start: number; end: number; severity: 'error' | 'warning'; diagnostic: Diagnostic }

/** `text` is the checked text, `diagnostics` those of this file. */
export function marksOf(text: string, diagnostics: Diagnostic[]): TextMark[] {
    let tokens: SyntaxToken[] | undefined;
    /** The last token, comments aside, that ends at or before `offset`. */
    const tokenBefore = (offset: number) => {
        tokens ??= tokenize(text).filter(token => token.kind !== 'comment');
        let low = 0;
        for (let high = tokens.length; low < high;) {
            const middle = (low + high) >> 1;
            if (tokens[middle].end <= offset) low = middle + 1;
            else high = middle;
        }
        return tokens[low - 1];
    };
    const place = (diagnostic: Diagnostic): [number, number] => {
        const clamp = (offset: number) => Math.max(0, Math.min(offset, text.length));
        const start = clamp(diagnostic.range.start);
        const lineStart = text.lastIndexOf('\n', start - 1) + 1;
        const newline = text.indexOf('\n', start);
        const lineEnd = newline < 0 ? text.length : newline;
        // The word a repair replaces is the wrong one, also when the kernel reports the word after it.
        const replaced = diagnostic.repairs?.flatMap(repair => repair.edits)
            .find(edit => edit.file === diagnostic.file && edit.end > edit.start && edit.start >= (start === 0 ? 0 : lineStart) && edit.end <= lineEnd);
        if (replaced && text.slice(replaced.start, replaced.end).trim()) return [replaced.start, replaced.end];
        // Something is missing at the end of a line: mark what was written last.
        const found = /^expected .* but found (end of file$)?/.exec(diagnostic.message);
        if (found) {
            const last = tokenBefore(start);
            if (last && (found[1] || text.slice(last.end, start).includes('\n'))) return [last.start, last.end];
        }
        const end = Math.min(clamp(diagnostic.range.end), lineEnd);
        const length = text.slice(start, end).trimEnd().length;
        if (length) return [start, start + length];
        if (/\S/.test(text[start] ?? '')) return [start, start + 1];
        const last = tokenBefore(start);
        if (last) return [last.start, Math.min(last.end, last.start + (text.slice(last.start, last.end).split('\n')[0].trimEnd().length || 1))];
        return [0, Math.min(1, text.length)];
    };
    const marks = new Map<string, TextMark>();
    for (const diagnostic of diagnostics) {
        if (diagnostic.severity === 'info') continue;
        const [start, end] = place(diagnostic);
        marks.set(`${start} ${end} ${diagnostic.message}`, { start, end, severity: diagnostic.severity, diagnostic });
    }
    return [...marks.values()].sort((a, b) => a.start - b.start || a.end - b.end);
}

/** The one stretch in which two texts differ: `from[start, end)`. */
function change(from: string, to: string) {
    const shortest = Math.min(from.length, to.length);
    let start = 0;
    while (start < shortest && from[start] === to[start]) start++;
    let tail = 0;
    while (tail < shortest - start && from[from.length - 1 - tail] === to[to.length - 1 - tail]) tail++;
    return { start, end: from.length - tail };
}

/** Where `offset` of `from` is in `to`; null inside the changed part. */
export function moveOffset(from: string, to: string, offset: number): number | null {
    const { start, end } = change(from, to);
    return offset <= start ? offset : offset >= end ? offset + to.length - from.length : null;
}

/** Drops the marks whose own text changed, also by a word that grew. */
export function moveMarks(marks: TextMark[], from: string, to: string): TextMark[] {
    if (from === to) return marks;
    const { start, end } = change(from, to);
    const joined = (offset: number) => /\w/.test(to[offset - 1] ?? '') && /\w/.test(to[offset] ?? '');
    return marks.flatMap(mark => {
        if (mark.end <= start) return mark.end === start && joined(mark.end) ? [] : [mark];
        if (mark.start < end) return [];
        const delta = to.length - from.length;
        const moved = { ...mark, start: mark.start + delta, end: mark.end + delta };
        return mark.start === end && joined(moved.start) ? [] : [moved];
    });
}

export function repairedText(text: string, repair: Repair): string {
    return [...repair.edits].sort((a, b) => b.start - a.start)
        .reduce((result, edit) => result.slice(0, edit.start) + edit.text + result.slice(edit.end), text);
}
