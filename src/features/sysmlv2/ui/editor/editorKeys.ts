/** Typing help as pure changes of the text: indentation, brackets and Tab. */
export interface TextChange {
    /** `text` replaces [start, end); an empty change only moves the caret. */
    start: number; end: number; text: string;
    /** The selection afterwards, in offsets of the new text. */
    select: [number, number];
}

const PAIRS: Record<string, string> = { '{': '}', '(': ')', '[': ']' };
const CLOSING = new Set(Object.values(PAIRS));
const lineStart = (value: string, offset: number) => value.lastIndexOf('\n', offset - 1) + 1;
const insert = (start: number, end: number, text: string, caret = text.length): TextChange =>
    ({ start, end, text, select: [start + caret, start + caret] });

/** Indents or unindents every line the selection touches; null when there is nothing to take away. */
function shiftLines(value: string, from: number, to: number, back: boolean): TextChange | null {
    const start = from === 0 ? 0 : lineStart(value, from);
    const last = to > from && value[to - 1] === '\n' ? to - 1 : to;
    const next = value.indexOf('\n', last);
    const end = next < 0 ? value.length : next;
    const before = value.slice(start, end);
    const lines = before.split('\n');
    const text = lines.map(line => back ? line.replace(/^(\t| {1,4})/, '') : `\t${line}`).join('\n');
    if (text === before) return null;
    if (from !== to) return { start, end, text, select: [start, start + text.length] };
    const caret = Math.max(start, from + text.length - before.length);
    return { start, end, text, select: [caret, caret] };
}

/** What a key does besides typing itself; null leaves it to the browser. */
export function typingHelp(key: string, shift: boolean, value: string, from: number, to: number): TextChange | null {
    const next = value[to] ?? '';
    if (key === 'Tab') {
        if (shift || value.slice(from, to).includes('\n')) return shiftLines(value, from, to, shift);
        return insert(from, to, '\t');
    }
    if (key === 'Enter') {
        const before = value.slice(from === 0 ? 0 : lineStart(value, from), from);
        const indent = /^[\t ]*/.exec(before)![0];
        if (!before.trimEnd().endsWith('{')) return insert(from, to, `\n${indent}`);
        const inner = `\n${indent}\t`;
        return insert(from, to, next === '}' ? `${inner}\n${indent}` : inner, inner.length);
    }
    if (from !== to) return null;
    if (CLOSING.has(key) && next === key) return { start: from, end: from, text: '', select: [from + 1, from + 1] };
    if (PAIRS[key] && (next === '' || /[\s)\]}]/.test(next))) return insert(from, to, key + PAIRS[key], 1);
    return null;
}

/** True when `next` is `prev` after one insertion or deletion that ends at the caret, as typing makes it. */
export function typedAt(prev: string, next: string, caret: number): boolean {
    const grown = next.length - prev.length;
    const start = grown > 0 ? caret - grown : caret;
    return start >= 0 && next.slice(0, start) === prev.slice(0, start) && next.slice(caret) === prev.slice(caret - grown);
}
