/** Defects found by the review of the full test model (models/sysmlv2_full_test/README.md). */
import { existsSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Diagnostic, KernelElement } from '../../client/types';
import { kernelJar, startKernel, type KernelHandle } from '../../kernel/kernelTestClient';
import { isSignedBy, verificationSignature } from '../../verification/evidence';
import { autoLayout } from '../diagrams/layout';
import { actionFlowProjection } from '../diagrams/projection';
import { displayName } from '../model';
import { causeFirst, newErrors } from '../problemList';

describe('evidence stays current when nothing that is computed changes', () => {
    const runtime = (nodes: any[] = []) => ({ tickMs: 10, vlabModels: () => [], openWorkspace: () => undefined, xbridgesModels: () => [{ id: 'main', name: 'Main', nodes, edges: [] }] });
    const chart = (layer: object, isActive = false) => ({ c: { states: [{ id: 's', isActive }], layers: [{ id: 'root', stateIds: ['s'], ...layer }] } });
    const sign = (nodes: any[], charts: any = {}) => verificationSignature([], runtime(nodes) as any, charts);
    const scope = (state: object | undefined, params = { numSignals: 1 }) => [{ id: 'n', data: { id: 's', type: 'scope', params, ...(state ? { state } : {}) } }];
    const fresh = { history: [], stepCount: 0, lastSampleTime: 0 };

    it('opening a chart writes the decomposition it had by default', () => {
        expect(sign([], chart({}))).toBe(sign([], chart({ decomposition: 'OR' }, true)));
        expect(sign([], chart({ decomposition: 'AND' }))).not.toBe(sign([], chart({})));
    });
    it('running a canvas records into its blocks', () => {
        expect(sign(scope({ history: [{ t: 0, y1: 1 }], stepCount: 51, lastSampleTime: 0, lastSampleIndex: 50 }))).toBe(sign(scope(fresh)));
        expect(sign(scope(undefined))).toBe(sign(scope(fresh)));
        expect(sign(scope(fresh, { numSignals: 2 }))).not.toBe(sign(scope(fresh)));
    });
    it('verdicts saved by the version before stay current', () => {
        const current = (signature: string, params = { numSignals: 1 }) => {
            const of = [[], runtime(scope(fresh, params)) as any, chart({ decomposition: 'OR' })] as const;
            return isSignedBy({ signature }, verificationSignature([], of[1], of[2]), [], of[1], of[2]);
        };
        expect(current('263aac8d')).toBe(true); // made with the version before
        expect(current('263aac8d', { numSignals: 2 })).toBe(false);
    });
});

describe('activity diagram with lanes', () => {
    const node = (id: string, parentId?: string, shape = 'usage') => ({ id, element: null, shape, keyword: '', title: id, suffix: '', compartments: [], ports: [], parentId }) as any;
    const flow = (source: string, target: string) => ({ id: `${source}-${target}`, source, target, kind: 'succession' }) as any;
    it('puts parallel steps of one lane side by side, inside the lane', () => {
        const nodes = [node('L1', undefined, 'lane'), node('L2', undefined, 'lane'), node('start', undefined, 'start'), node('fork', undefined, 'fork'),
            node('a', 'L1'), node('b', 'L1'), node('c', 'L1'), node('d', 'L2'), node('e', undefined), node('f', undefined)];
        const { positions, sizes } = autoLayout({ nodes, edges: ['a', 'b', 'c', 'd', 'e', 'f'].flatMap(id => [flow('fork', id)]).concat(flow('start', 'fork')) });
        const box = (id: string) => {
            const at = positions[id]; const size = sizes.get(id)!; const lane = nodes.find(item => item.id === id).parentId;
            return { left: at.x + (lane ? positions[lane].x : 0), top: at.y, ...size };
        };
        const drawn = nodes.filter(item => item.shape !== 'lane').map(item => item.id);
        for (const one of drawn) for (const two of drawn) {
            if (one >= two) continue;
            const [p, q] = [box(one), box(two)];
            expect(p.left + p.width <= q.left || q.left + q.width <= p.left || p.top + p.height <= q.top || q.top + q.height <= p.top, `${one} on ${two}`).toBe(true);
        }
        for (const id of ['a', 'b', 'c', 'd']) {
            const lane = nodes.find(item => item.id === id).parentId;
            expect(positions[id].x).toBeGreaterThanOrEqual(0);
            expect(positions[id].x + sizes.get(id)!.width).toBeLessThanOrEqual(sizes.get(lane)!.width);
        }
        expect(positions.L2.x).toBeGreaterThanOrEqual(positions.L1.x + sizes.get('L1')!.width);
    });
});

describe.skipIf(!existsSync(kernelJar))('with the kernel', () => {
    let kernel: KernelHandle;
    beforeAll(async () => { kernel = await startKernel(); }, 90_000);
    afterAll(async () => { await kernel?.stop(); });
    const analyze = async (text: string) => {
        const { elements, diagnostics } = (await kernel.call('POST', '/adia/v1/analyze', { files: [{ path: 'm.sysml', text }] })).body as { elements: KernelElement[]; diagnostics: Diagnostic[] };
        return { elements, diagnostics, byId: new Map(elements.map(item => [item.id, item])), at: (name: string) => elements.find(item => item.qualifiedName === name)! };
    };

    it('draws flows between the parameters of steps, inherited ones too', async () => {
        const { at, byId, diagnostics } = await analyze(`package M {
	item def Picture;
	action def Film { out picture : Picture; }
	action def Store { in picture : Picture; }
	action def Deliver {
		action film : Film;
		action store : Store { in picture : Picture; }
		action show { in picture : Picture; }
		first start then film;
		succession flow keepPicture of Picture from film.picture to store.picture;
		flow from film.picture to show.picture;
		first store then done;
	}
}`);
        expect(diagnostics.filter(item => item.severity === 'error')).toEqual([]);
        const { edges } = actionFlowProjection(at('M::Deliver'), byId);
        const flows = edges.filter(edge => edge.kind === 'flow').map(edge => [edge.source, edge.target]);
        const id = (name: string) => at(`M::Deliver::${name}`).id;
        expect(flows).toEqual([[id('film'), id('store')], [id('film'), id('show')]]);
        // Several relations between two steps stay apart, and the flow says what flows.
        expect(edges.find(edge => edge.elementId === id('keepPicture'))?.label).toMatch(/keepPicture/);
    });

    it('never shows the name of a metaclass as a title', async () => {
        const { elements, byId } = await analyze(`package M {
	action def Work { action { } if true { action { } } else { action { } } while true { action { } } }
	state def Mode { entry; exit; state on { exit; } }
}`);
        const names = elements.map(item => displayName(item, byId));
        expect(names.filter(name => /\(?[A-Z]\w+(Usage|Definition|Node|Membership)\)?/.test(name))).toEqual([]);
        expect(names).toContain('unnamed action');
    });

    it('announces the cause of several new errors first, not what follows from it', async () => {
        const before = `package M {
	part def Motor { attribute mass : ScalarValues::Real = 1.0; }
	part def Drone { attribute total : ScalarValues::Real = motor.mass; part motor : Motor; }
}`;
        for (const [name, wrong] of [['Motr', /Motr/], ['Zebra', /Zebra/]] as const) {
            const now = await analyze(before.replace('motor : Motor', `motor : ${name}`));
            const keys = newErrors((await analyze(before)).diagnostics, now.diagnostics);
            expect(keys.length).toBeGreaterThan(1);
            const ordered = causeFirst(keys, now.diagnostics, now.byId);
            expect(ordered[0]).toMatch(wrong);
            expect([...ordered].sort()).toEqual([...keys].sort());
        }
    });
});
