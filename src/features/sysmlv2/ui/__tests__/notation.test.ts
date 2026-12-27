import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { EDGE_STYLES, NOTATION, hasNotation, notationFor } from '../notation/notation';

/** The metaclass list is read from the planner's catalogue test so the two cannot drift apart. */
function catalogueMetaclasses(): string[] {
    const source = readFileSync(path.resolve(__dirname, '../../kernel/kernelLanguage.acceptance.test.ts'), 'utf8');
    const block = source.slice(source.indexOf("it('publishes a catalogue"));
    const [first, second] = [...block.matchAll(/for \(const (?:base|m) of \[([\s\S]*?)\]\)/g)].map(match => [...match[1].matchAll(/'(\w+)'/g)].map(m => m[1]));
    return [...first.flatMap(base => [`${base}Definition`, `${base}Usage`]), ...second];
}

describe('notation table', () => {
    it('has an explicit entry for every catalogue metaclass', () => {
        const metaclasses = catalogueMetaclasses();
        expect(metaclasses.length).toBeGreaterThan(90);
        expect(metaclasses.filter(metaclass => !hasNotation(metaclass))).toEqual([]);
    });
    it('draws definitions and usages with their own keyword and outline', () => {
        expect(NOTATION.PartDefinition).toMatchObject({ keyword: 'part def', shape: 'definition' });
        expect(NOTATION.PartUsage).toMatchObject({ keyword: 'part', shape: 'usage' });
    });
    it('does not disguise an unknown metaclass', () => {
        expect(notationFor('SomethingNewUsage')).toMatchObject({ keyword: 'SomethingNewUsage' });
    });
    it('gives every edge entry a line style', () => {
        for (const entry of Object.values(NOTATION)) if (entry.edge) expect(EDGE_STYLES[entry.edge]).toBeDefined();
        expect(EDGE_STYLES.composite.markerStart).toBe('filled-diamond');
        expect(EDGE_STYLES.noncomposite.markerStart).toBe('hollow-diamond');
    });
});
