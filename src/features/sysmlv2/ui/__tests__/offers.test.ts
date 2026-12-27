import { describe, expect, it } from 'vitest';
import type { KindInfo } from '../../client/types';
import { commonFor, creatableKinds, offeredKinds, rankKinds, sectionsFor } from '../offers';
import { element } from './fakeKernel';

const kind = (kindName: string, label: string, keyword: string, extra: Partial<KindInfo> = {}): KindInfo => ({
    kind: kindName, label, keyword, metaclass: label.replace(/ /g, ''), group: 'structure', language: 'sysml',
    isDefinition: label.endsWith('Definition'), needsEnds: false, symbol: 'box', ...extra,
});
const KINDS = [
    kind('part', 'Part Usage', 'part'), kind('part-def', 'Part Definition', 'part def'),
    kind('port', 'Port Usage', 'port'), kind('port-def', 'Port Definition', 'port def'),
    kind('entry-action', 'Entry action', 'entry action', { ownerKinds: ['StateDefinition'], group: 'state' }),
    kind('kerml-class', 'Class', 'class', { language: 'kerml', group: 'kerml' }),
];
const names = (list: KindInfo[]) => list.map(item => item.kind);

describe('offered kinds', () => {
    it('keeps what the owner may own, and KerML only in .kerml files', () => {
        const part = element('p', 'PartDefinition', 'P');
        expect(names(offeredKinds(part, KINDS, 'model.sysml'))).toEqual(['part', 'part-def', 'port', 'port-def']);
        expect(names(offeredKinds(element('s', 'StateDefinition', 'S'), KINDS, 'model.sysml'))).toContain('entry-action');
        expect(names(offeredKinds(null, KINDS, 'core.kerml'))).toContain('kerml-class');
    });

    it('creates only kinds that have somewhere to go', () => {
        const files = [{ path: 'model.sysml', text: '' }];
        expect(names(creatableKinds(KINDS, [element('p', 'PartDefinition', 'P')], files))).not.toContain('entry-action');
        expect(names(creatableKinds(KINDS, [element('s', 'StateDefinition', 'S')], files))).toContain('entry-action');
        expect(names(creatableKinds(KINDS, [], [...files, { path: 'core.kerml', text: '' }]))).toContain('kerml-class');
    });

    it('ranks exact names, then prefixes, definitions before usages', () => {
        expect(names(rankKinds(KINDS, 'part def'))[0]).toBe('part-def');
        expect(names(rankKinds(KINDS, 'port us'))[0]).toBe('port');
        expect(names(rankKinds(KINDS, 'p'))).toEqual(['part-def', 'port-def', 'part', 'port']);
        expect(rankKinds(KINDS, 'zzzz')).toEqual([]);
    });

    it('lists the usual kinds of an owner first and each kind once', () => {
        expect(commonFor(element('s', 'StateDefinition', 'S'))).toContain('transition');
        expect(commonFor(element('c', 'VerificationCaseDefinition', 'V'))).toContain('verify');
        expect(commonFor(element('c', 'AnalysisCaseDefinition', 'A'))).not.toContain('verify');
        const sections = sectionsFor(element('p', 'PartDefinition', 'P'), KINDS.slice(0, 4));
        expect(sections[0]).toMatchObject({ title: 'Common' });
        expect(names(sections.flatMap(section => section.kinds))).toEqual(['part', 'port', 'part-def', 'port-def']);
    });
});
