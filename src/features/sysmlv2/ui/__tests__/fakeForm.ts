/** Property forms of the contract (docs/superpowers/plans/2026-12-30-sysmlv2-model-without-text.md) for tests without a kernel. Planner-owned. */
import type { Field, Form } from '../../kernel/formTestKit';
import type { KernelElement } from '../../client/types';

export const item = (name: string, kind: string, value: unknown, extra: Partial<Field> = {}): Field =>
    ({ name, label: name, kind, value, enabled: true, help: `What ${name} means here.`, ...extra });
export const formOf = (id: string, sections: Form['sections'], extra: Partial<Form> = {}): Form => ({
    id, metaclass: 'PartUsage', kind: 'part', label: 'Part', summary: 'Something the system is made of.', readOnly: false, partOf: null, sections, add: [], ...extra,
});
const refs = { refers: { metaclasses: ['PartDefinition'] }, max: null };

/** The fields the panel had before, for the tests that use the panel in passing. */
export function basicForm(element: KernelElement): Form {
    const usage = !element['@type'].endsWith('Definition');
    return formOf(element.id, [
        { id: 'general', title: 'General', open: true, fields: [
            item('name', 'text', element.declaredName ?? ''), item('shortName', 'text', element.declaredShortName ?? ''), item('doc', 'multiline', element.doc ?? ''),
            ...(usage ? [item('typedBy', 'references', element.types, refs), item('multiplicity', 'multiplicity', element.multiplicity ?? '')] : [item('specializes', 'references', element.specializes, refs)]),
        ] },
        { id: 'characteristics', title: 'Characteristics', open: false, fields: [item('abstract', 'bool', element.isAbstract)] },
    ], { metaclass: element['@type'], add: ['part', 'part-def', 'state-def', 'requirement', 'view', 'connection'].map(kind => ({ kind, reason: null })) });
}

export interface Choice { label: string; insert: string; targetId: string | null; detail: string; more: boolean; priority?: number; operands?: 1 | 2 }
const choice = (label: string, insert = label, extra: Partial<Choice> = {}): Choice => ({ label, insert, targetId: null, detail: '', more: false, ...extra });
export const OPERATORS: Choice[] = [
    choice('or', 'or', { priority: 1, operands: 2 }), choice('and', 'and', { priority: 2, operands: 2 }), choice('is', '==', { priority: 3, operands: 2 }),
    choice('is less than', '<', { priority: 4, operands: 2 }), choice('is at most', '<=', { priority: 4, operands: 2 }), choice('plus', '+', { priority: 5, operands: 2 }),
    choice('minus', '-', { priority: 5, operands: 2 }), choice('times', '*', { priority: 6, operands: 2 }), choice('not', 'not', { priority: 7, operands: 1 }),
];
/** The choices of an expression and of the ends of a connection inside a car with an engine that has a shaft. */
export function fakeChoices(field: string, path: string[]) {
    const features = path.length ? [choice(`${path.join('.')}.shaft`.split('.').pop()!, `${path.join('.')}.shaft`)] : [choice('engine', 'engine', { more: true, targetId: 'e' }), choice('mass'), choice('tank', 'tank', { targetId: 't' })];
    const groups = [{ id: 'features', title: 'In this model', items: features }];
    if (!/value|expression|guard|condition/.test(field) || path.length) return { groups };
    return { groups: [...groups, { id: 'values', title: 'Values', items: [choice('true'), choice('false'), choice('high', 'Level::high')] }, { id: 'functions', title: 'Functions', items: [choice('sum', 'NumericalFunctions::sum')] },
        { id: 'units', title: 'Units', items: [choice('kg', 'SI::kg'), choice('m', 'SI::m')] }, { id: 'operators', title: 'Signs', items: OPERATORS }] };
}
