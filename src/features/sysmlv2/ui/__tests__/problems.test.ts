import { describe, expect, it } from 'vitest';
import type { Diagnostic } from '../../client/types';
import { marksOf, newErrors, problemsCsv } from '../problemList';
import { element } from './fakeKernel';

const item = (message: string, elementId: string | null, severity: Diagnostic['severity'] = 'error'): Diagnostic => ({
    severity, code: 'X', message, file: 'model.sysml', range: { start: 0, end: 0 }, line: 1, column: 1, elementId,
});

describe('problems', () => {
    it('reports only errors that were not there, following renamed ids', () => {
        const before = [item('a', 'old')];
        expect(newErrors(before, [item('a', 'new'), item('b', 'new', 'warning')], { old: 'new' })).toEqual([]);
        expect(newErrors(before, [item('a', 'old'), item('a', 'old')])).toHaveLength(1);
    });

    it('marks an element and, inside, its owners; information marks nothing', () => {
        const byId = new Map([element('car', 'PartDefinition', 'Car'), element('e', 'PartUsage', 'e', { ownerId: 'car' })].map(x => [x.id, x]));
        const marks = marksOf([item('bad', 'e'), item('note', 'car', 'info')], byId);
        expect(marks.own.has('car')).toBe(false);
        expect(marks.inside.get('car')).toMatchObject({ severity: 'error', title: 'bad' });
    });

    it('quotes CSV cells and disarms formulas', () => {
        expect(problemsCsv([item('=1+"2"', null)], new Map())).toContain('"\'=1+""2"""');
    });
});
