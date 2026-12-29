/** The coloured text and the zigzag lines behind the textarea, and the line numbers; only visible lines are drawn. */
import React, { useMemo } from 'react';
import type { SyntaxToken } from './syntax';
import { tokenize, languageOf } from './syntax';
import type { TextMark } from './marks';

export const LINE_HEIGHT = 18;
export const PADDING = 6;
const RESERVE = 10;
/** Lines drawn while the size is not known. */
const UNSIZED_LINES = 60;

interface Piece { start: number; end: number; className: string }
export interface TextLines { starts: number[]; pieces: Piece[][] }

export function lineOf(starts: number[], offset: number): number {
    let low = 0, high = starts.length - 1;
    while (low < high) {
        const middle = (low + high + 1) >> 1;
        if (starts[middle] <= offset) low = middle;
        else high = middle - 1;
    }
    return low;
}

/** A name written where a type belongs. */
const NAMES_TYPE = new Set([':', ':>', '~', 'def', 'specializes']);

/** The text split into lines, each with its coloured pieces; computed once per text. */
export function useTextLines(value: string, path: string): TextLines {
    return useMemo(() => {
        const starts = [0];
        for (let at = value.indexOf('\n'); at >= 0; at = value.indexOf('\n', at + 1)) starts.push(at + 1);
        const pieces: Piece[][] = starts.map(() => []);
        let previous = '';
        let inType = false;
        for (const token of tokenize(value, languageOf(path)) as SyntaxToken[]) {
            let className = `v2-tok-${token.kind}`;
            if (token.kind !== 'comment') {
                const word = value.slice(token.start, token.end);
                const named = token.kind === 'name' || token.kind === 'quoted';
                inType = named ? NAMES_TYPE.has(previous) || (inType && previous === '::') : inType && word === '::';
                if (named && inType) className += ' v2-tok-type';
                previous = word;
            }
            for (let line = lineOf(starts, token.start); line < starts.length && starts[line] < token.end; line++) {
                const end = line + 1 < starts.length ? starts[line + 1] - 1 : value.length;
                const piece = { start: Math.max(token.start, starts[line]), end: Math.min(token.end, end), className };
                if (piece.end > piece.start) pieces[line].push(piece);
            }
        }
        return { starts, pieces };
    }, [value, path]);
}

/** Marks that do not overlap, errors first, so that no text is drawn twice. */
export function drawnMarks(marks: TextMark[]): TextMark[] {
    const drawn: TextMark[] = [];
    const rank = (mark: TextMark) => mark.severity === 'error' ? 0 : 1;
    for (const mark of [...marks].sort((a, b) => rank(a) - rank(b) || a.start - b.start)) {
        let { start, end } = mark;
        for (const other of drawn) {
            if (other.end <= start || other.start >= end) continue;
            if (other.start <= start) start = other.end;
            else end = other.start;
        }
        if (end > start || mark.end === mark.start) drawn.push({ ...mark, start, end: Math.max(start, end) });
    }
    return drawn.sort((a, b) => a.start - b.start);
}

export const visibleLines = (count: number, scrollTop: number, height: number) => {
    const first = Math.max(0, Math.min(count - 1, Math.floor((scrollTop - PADDING) / LINE_HEIGHT) - RESERVE));
    const shown = height ? Math.ceil(height / LINE_HEIGHT) + 2 * RESERVE : UNSIZED_LINES;
    return Array.from({ length: Math.min(count - first, shown) }, (_, i) => first + i);
};

function coloured(value: string, pieces: Piece[], from: number, to: number) {
    const parts: React.ReactNode[] = [];
    let at = from;
    for (const piece of pieces) {
        const start = Math.max(piece.start, from), end = Math.min(piece.end, to);
        if (end <= start) continue;
        if (start > at) parts.push(value.slice(at, start));
        parts.push(<span key={start} className={piece.className}>{value.slice(start, end)}</span>);
        at = end;
    }
    if (to > at) parts.push(value.slice(at, to));
    return parts;
}

export function TextLayer({ value, lines, shown, marks }: { value: string; lines: TextLines; shown: number[]; marks: TextMark[] }) {
    return (
        <>
            {shown.map(line => {
                const start = lines.starts[line];
                const end = line + 1 < lines.starts.length ? lines.starts[line + 1] - 1 : value.length;
                const parts: React.ReactNode[] = [];
                let at = start;
                marks.forEach((mark, index) => {
                    if (mark.start < start || mark.start > end) return;
                    const stop = Math.min(mark.end, end);
                    parts.push(...coloured(value, lines.pieces[line], at, mark.start));
                    parts.push(
                        <span key={`mark-${index}`} data-testid="v2-squiggle" data-mark={index} className={`v2-squiggle v2-squiggle-${mark.severity}`}>
                            {stop > mark.start ? coloured(value, lines.pieces[line], mark.start, stop) : ' '}
                        </span>,
                    );
                    at = stop;
                });
                parts.push(...coloured(value, lines.pieces[line], at, end));
                return <div key={line} data-line={line} className="v2-line" style={{ top: PADDING + line * LINE_HEIGHT }}>{parts}</div>;
            })}
        </>
    );
}

export function LineNumbers({ shown, errors }: { shown: number[]; errors: Set<number> }) {
    return (
        <>
            {shown.map(line => (
                <div key={line} className="v2-line-number" style={{ top: PADDING + line * LINE_HEIGHT }}>
                    <span className={errors.has(line) ? 'v2-line-error' : undefined}>{line + 1}</span>
                </div>
            ))}
        </>
    );
}
