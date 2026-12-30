/** Planner-owned acceptance (docs/superpowers/plans/2026-12-29-sysmlv2-live-text-editor.md, E1): text without a kernel. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Diagnostic } from '../../client/types';
import { KERML_KEYWORDS, languageOf, SYSML_KEYWORDS, tokenize } from './syntax';
import { marksOf, moveMarks, moveOffset, repairedText } from './marks';

const kinds = (text: string) => tokenize(text).map(token => `${token.kind}:${text.slice(token.start, token.end)}`);

describe('syntax', () => {
    it('has the keywords of the kernel', () => {
        const java = readFileSync('sysmlv2-kernel/src/main/java/com/adia/sysmlv2/syntax/Keywords.java', 'utf8');
        const set = (name: string) => new Set([...java.split(`${name} = Set.of((`)[1].split(').split')[0].matchAll(/"([^"]*)"/g)].map(match => match[1]).join('').split(' '));
        expect(new Set(SYSML_KEYWORDS)).toEqual(set('SYSML'));
        expect(new Set(KERML_KEYWORDS)).toEqual(set('KERML'));
        expect([languageOf('a/b.kerml'), languageOf('a.sysml')]).toEqual(['kerml', 'sysml']);
        expect(tokenize('part struct', 'kerml').map(token => token.kind)).toEqual(['name', 'keyword']);
    });
    it('reads names, quoted names, strings, numbers, comments and symbols like the lexer of the kernel', () => {
        expect(kinds(`part 'my part' : Real = 2.5e3; // note\n/* c */ "a\\"b" 1..4 :>> x`)).toEqual([
            'keyword:part', `quoted:'my part'`, 'symbol::', 'name:Real', 'symbol:=', 'number:2.5e3', 'symbol:;', 'comment:// note',
            'comment:/* c */', 'string:"a\\"b"', 'number:1', 'symbol:..', 'number:4', 'symbol::>>', 'name:x']);
        expect(kinds('//* many\nlines */ part')).toEqual(['comment://* many\nlines */', 'keyword:part']);
        expect(kinds('a § "open')).toEqual(['name:a', 'invalid:§', 'invalid:"open']);
        expect(kinds('/* open')).toEqual(['invalid:/* open']);
    });
    it('tokens never overlap and cover all but white space, also for nonsense', () => {
        for (const text of ['', "'", '\\', '"\\', '//*', '1.', '.5 .. ..5', 'é part', '}}{{', 'x'.repeat(5000)]) {
            let at = 0;
            for (const token of tokenize(text)) {
                expect(text.slice(at, token.start).trim()).toBe('');
                expect(token.end).toBeGreaterThan(token.start);
                at = token.end;
            }
            expect(text.slice(at).trim()).toBe('');
        }
    });
});

const problem = (text: string, start: number, end: number, extra: Partial<Diagnostic> = {}): Diagnostic => {
    const before = text.slice(0, start).split('\n');
    return { severity: 'error', code: 'SYNTAX', message: 'm', file: 'a.sysml', range: { start, end }, line: before.length, column: before.at(-1)!.length + 1, elementId: null, ...extra };
};
const under = (text: string, diagnostics: Diagnostic[]) => marksOf(text, diagnostics).map(mark => text.slice(mark.start, mark.end));

describe('marks', () => {
    it('go under the word that is wrong', () => {
        const typo = '\tprat wheel : Engine;';
        const repair = { label: "Replace 'prat' with 'part'", edits: [{ file: 'a.sysml', start: 1, end: 5, text: 'part' }] };
        expect(under(typo, [problem(typo, 6, 11, { repairs: [repair] })])).toEqual(['prat']);
        expect(repairedText(typo, repair)).toBe('\tpart wheel : Engine;');
        const open = 'part wheel : Engine\n}';
        expect(under(open, [problem(open, 20, 21, { message: "expected ';' or '{' but found '}'", repairs: [{ label: 'x', edits: [{ file: 'a.sysml', start: 19, end: 19, text: ';' }] }] })])).toEqual(['Engine']);
        const type = 'part wheel : // later\n}';
        expect(under(type, [problem(type, 22, 23, { message: "expected a name but found '}'" })])).toEqual([':']);
        const end = 'part w {\n\n';
        expect(under(end, [problem(end, 10, 10, { message: "expected '}' but found end of file" })])).toEqual(['{']);
        const same = 'part a # b;';
        expect(under(same, [problem(same, 7, 8, { message: "expected ';' or '{' but found '#'" })])).toEqual(['#']);
    });
    it('stay on one line, are not empty, not doubled, and leave information out', () => {
        const text = 'a = "abc;  \n\t}\n}';
        expect(under(text, [problem(text, 4, 16), problem(text, 4, 16)])).toEqual(['"abc;']);
        expect(under(text, [problem(text, 0, 1, { severity: 'info' }), problem(text, 0, 1, { severity: 'warning' })])).toEqual(['a']);
        expect(marksOf('', [problem('', 0, 0)])).toHaveLength(1);
        expect(() => marksOf('ab', [problem('ab', 50, 60)])).not.toThrow();
    });
    it('move with their text until the next check', () => {
        const from = 'part a : Engin;\npart b : Nope;';
        const marks = marksOf(from, [problem(from, 9, 14), problem(from, 25, 29)]);
        const text = (to: string) => moveMarks(marks, from, to).map(mark => to.slice(mark.start, mark.end));
        expect(text(`// x\n${from}`)).toEqual(['Engin', 'Nope']);
        expect(text(from.replace('Engin', 'Engine'))).toEqual(['Nope']);
        expect(text(from.replace('b :', 'bb :'))).toEqual(['Engin', 'Nope']);
        expect(moveOffset('abcdef', 'abXdef', 5)).toBe(5);
        expect(moveOffset('abcdef', 'ab12345def', 4)).toBe(8);
        expect(moveOffset('abcdef', 'aXf', 3)).toBeNull();
    });
});
