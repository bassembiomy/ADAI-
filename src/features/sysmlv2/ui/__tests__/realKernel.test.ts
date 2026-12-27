/** Projections against the real Java kernel; skipped until its jar is built. */
import { existsSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { demoFiles } from '../../kernel/demoModel';
import { kernelJar, startKernel, type KernelHandle } from '../../kernel/kernelTestClient';
import type { KernelElement, KindInfo } from '../../client/types';
import { actionFlowProjection, exposedElements, generalProjection, interconnectionProjection, stateProjection } from '../diagrams/projection';
import { hasNotation } from '../notation/notation';
import { kindTestId } from '../model';

describe.skipIf(!existsSync(kernelJar))('with the real kernel', () => {
    let kernel: KernelHandle;
    let elements: KernelElement[];
    let byId: Map<string, KernelElement>;
    let kinds: KindInfo[];
    const at = (name: string) => elements.find(element => element.qualifiedName === name)!;
    const titles = (nodes: { title: string }[]) => nodes.map(node => node.title);

    beforeAll(async () => {
        kernel = await startKernel();
        elements = (await kernel.call('POST', '/adia/v1/analyze', { files: demoFiles })).body.elements;
        byId = new Map(elements.map(element => [element.id, element]));
        kinds = (await kernel.call('GET', '/adia/v1/kinds')).body;
    }, 90_000);
    afterAll(async () => { await kernel?.stop(); });

    it('has a symbol for every catalogue kind and the test ids the acceptance spec uses', () => {
        expect(kinds.filter(kind => !hasNotation(kind.metaclass)).map(kind => kind.metaclass)).toEqual([]);
        expect(kinds.map(kind => kindTestId(kind.kind))).toEqual(expect.arrayContaining(['partDef', 'stateDef']));
    });
    it('draws the interconnection of a definition with its ports', () => {
        const view = interconnectionProjection(at('Demo::Vehicle'), byId);
        expect(view.nodes[0]).toMatchObject({ shape: 'frame', title: 'Vehicle' });
        expect(titles(view.nodes.slice(1))).toEqual(['battery', 'motor']);
        expect(view.edges.map(edge => [edge.kind, edge.sourceHandle, edge.targetHandle])).toEqual([['connection', 'out1', 'in1'], ['flow', 'out1', 'in1']]);
        expect(view.nodes[2].ports[0]).toMatchObject({ name: 'in1', conjugated: true, direction: 'in' });
    });
    it('draws an action flow from start to done', () => {
        const view = actionFlowProjection(at('Demo::Drive'), byId);
        expect(titles(view.nodes)).toEqual(expect.arrayContaining(['f1', 'j1', 'accelerate', 'steer', 'start', 'done']));
        expect(view.edges).toHaveLength(6);
    });
    it('draws states with the entry succession and the transition label', () => {
        const view = stateProjection(at('Demo::Controller'), byId);
        expect(titles(view.nodes)).toEqual(['off', 'on', 'start']);
        expect(view.edges.map(edge => edge.label)).toContain('Mode [true]');
    });
    it('follows the expose of a view and draws the relationships', () => {
        const shown = exposedElements(at('Demo::structure'), byId);
        expect(shown.map(element => element.name)).toEqual(expect.arrayContaining(['Vehicle', 'battery', 'massReq']));
        const view = generalProjection(shown, elements, byId);
        const has = (kind: string, from: string, to: string) =>
            view.edges.some(edge => edge.kind === kind && edge.source === at(from).id && edge.target === at(to).id);
        expect(has('satisfy', 'Demo::car', 'Demo::massReq')).toBe(true);
        expect(has('typing', 'Demo::car', 'Demo::Vehicle')).toBe(true);
        expect(has('dependency', 'Demo::Vehicle', 'Demo::Battery')).toBe(true);
        expect(has('allocate', 'Demo::Drive', 'Demo::Vehicle')).toBe(true);
        expect(view.edges.some(edge => edge.kind === 'verify' && edge.source === at('Demo::MassTest').id)).toBe(true);
    });
});
