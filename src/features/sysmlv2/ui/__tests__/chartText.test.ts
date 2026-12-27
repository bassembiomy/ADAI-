/** Native chart written as SysML v2 and parsed by the real kernel. */
import { existsSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { kernelJar, startKernel, type KernelHandle } from '../../kernel/kernelTestClient';
import { chartClauses, chartFileText, chartLines } from '../chartText';

const state = (id: string, extra: object = {}) => ({ id, name: id, parentId: 'root', entry: '', during: '', exit: '', isParallel: false, autostart: false, ...extra });
const transition = (id: string, sourceId: string, targetId: string, extra: object = {}) =>
    ({ id, sourceId, targetId, condition: 'true', action: '', afterTicks: null, type: 'condition', order: 1, ...extra });

describe.skipIf(!existsSync(kernelJar))('chart text (needs npm run kernel:build)', () => {
    let kernel: KernelHandle;
    beforeAll(async () => { kernel = await startKernel(); }, 90_000);
    afterAll(async () => { await kernel.stop(); });

    const analyze = async (text: string) => (await kernel.call('POST', '/adia/v1/analyze', { files: [{ path: 'm.sysml', text }] })).body;

    it('writes parallel regions, nested states, `after` and final states that parse without errors', async () => {
        const source = 'package P {\n\tstate def M {\n\t}\n}\n';
        const definition = (await analyze(source)).elements.find((element: any) => element['@type'] === 'StateDefinition');
        const chart: any = {
            states: [state('left', { isParallel: true }), state('right', { isParallel: true }),
                state('a', { parentId: 'left', autostart: true }), state('b', { parentId: 'left' })],
            junctions: [{ id: 'end', name: 'end', parentId: 'left', type: 'final' }],
            transitions: [transition('t1', 'a', 'b', { type: 'after', afterTicks: 500 }), transition('t2', 'b', 'end'), transition('t3', 'left', 'right')],
        };
        const clauses = chartClauses(chart, 10);
        const text = chartFileText(definition, [{ path: 'm.sysml', text: source }], chart, clauses)!;
        expect(text).toContain('state def M parallel {');
        expect(text).toContain('accept after 5 [SI::s]');
        expect(text).toMatch(/first b then done;/);
        const result = await analyze(text);
        expect(result.diagnostics.filter((item: any) => item.severity === 'error')).toEqual([]);
    });

    it('keeps an unresolved guard as documentation when no clause is passed', () => {
        const chart: any = { states: [state('a'), state('b')], transitions: [transition('t', 'a', 'b', { condition: 'x > 1 && y' })] };
        expect(chartClauses(chart).map(clause => clause.text)).toEqual(['if x > 1 and y']);
        expect(chartLines(chart).join('\n')).toContain('doc /* if x > 1 && y */');
        expect(chartLines(chart).join('\n')).toContain('state a;');
    });
});
