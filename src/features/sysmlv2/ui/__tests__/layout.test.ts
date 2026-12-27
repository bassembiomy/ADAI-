/** No edge of any view runs through a symbol that is not one of its ends or around them, nor through a port name. */
import { existsSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { demoText as demoModel } from '../../kernel/demoModel';
import { kernelJar, startKernel, type KernelHandle } from '../../kernel/kernelTestClient';
import { layoutDiagram, nodeBoxes, obstaclesOf } from '../diagrams/elkLayout';
import { actionFlowProjection, generalProjection, interconnectionProjection, stateProjection, type Projection } from '../diagrams/projection';
import { crosses, route } from '../diagrams/router';
import { isPackage } from '../model';

const fixtures = `package Plant {
	private import ScalarValues::*;
	port def Power;
	part def Pack { port out1 : Power; port spare : Power; }
	part def Engine { port inp : Power; port shaft : Power; }
	part def Wheel { port hub : Power; }
	part vehicle {
		part pack : Pack;
		part engine : Engine;
		part wheel : Wheel;
		part logger { port inp : ~Power; }
		connect pack.out1 to engine.inp;
		connect engine.shaft to wheel.hub;
		connect pack.out1 to logger.inp;
		connect pack.spare to wheel.hub;
	}
	action def Drive {
		action start1; action check; action go; action stop1;
		first start1 then check; first check then go; first go then stop1; first stop1 then check; first start1 then stop1;
	}
	state def Modes {
		entry; then off;
		state off; state on { entry; then low; state low; state high; transition first low then high; } state fault;
		transition first off then on; transition first on then fault; transition first fault then off; transition first on then off;
	}
}
`;

describe('orthogonal router', () => {
    it('goes around a box between the ends', () => {
        const wall = { x: 100, y: -50, width: 40, height: 100 };
        const points = route({ x: 0, y: 0, side: 'right' }, { x: 300, y: 0, side: 'left' }, [wall]);
        points.forEach((point, i) => {
            if (i) {
                expect(crosses(points[i - 1], point, wall)).toBe(false);
                expect(point.x === points[i - 1].x || point.y === points[i - 1].y).toBe(true);
            }
        });
    });
});

describe('symbols without edges', () => {
    const symbol = (id: string, extra: object = {}) => ({ id, name: id, shape: 'rect', compartments: [], ports: [], ...extra }) as any;

    it('form a screen-shaped grid instead of one long row, inside and outside containers', async () => {
        const inside = Array.from({ length: 30 }, (_, i) => symbol(`in${i}`, { parentId: 'box' }));
        const nodes = [...Array.from({ length: 300 }, (_, i) => symbol(`n${i}`)), symbol('a'), symbol('b'), symbol('box'), ...inside];
        const projection = { nodes, edges: [{ id: 'e', source: 'a', target: 'b', kind: 'dependency', label: '' }] } as any as Projection;
        const placed = await layoutDiagram(projection);
        const boxes = [...nodeBoxes(nodes, placed.positions, placed.sizes).values()];
        const width = Math.max(...boxes.map(b => b.x + b.width)) - Math.min(...boxes.map(b => b.x));
        const height = Math.max(...boxes.map(b => b.y + b.height)) - Math.min(...boxes.map(b => b.y));
        expect(width / height).toBeGreaterThan(0.6);
        expect(width / height).toBeLessThan(3.5);
        const loose = nodeBoxes(nodes, placed.positions, placed.sizes);
        const list = [...loose].filter(([id]) => id !== 'box' && !id.startsWith('in')).map(([, b]) => b);
        for (const [i, one] of list.entries()) {
            for (const other of list.slice(i + 1)) {
                expect(one.x < other.x + other.width && other.x < one.x + one.width && one.y < other.y + other.height && other.y < one.y + one.height).toBe(false);
            }
        }
    }, 60_000);
});

describe.skipIf(!existsSync(kernelJar))('diagram layout with the real kernel', () => {
    let kernel: KernelHandle;
    beforeAll(async () => { kernel = await startKernel(); }, 90_000);
    afterAll(async () => { await kernel?.stop(); });

    async function views(text: string) {
        const reply: any = await kernel.call('POST', '/adia/v1/analyze', { files: [{ path: 'm.sysml', text }] });
        const elements: any[] = reply.body.elements.filter((e: any) => !e.isLibrary);
        const byId = new Map<string, any>(reply.body.elements.map((e: any) => [e.id, e]));
        const out: [string, Projection][] = [];
        out.push(['overview', generalProjection(elements.filter(e => !isPackage(e) && (!byId.get(e.ownerId) || isPackage(byId.get(e.ownerId)))), elements, byId)]);
        for (const element of elements) {
            const type: string = element['@type'];
            if (type === 'PartUsage' && element.childIds.some((id: string) => byId.get(id)?.['@type'] === 'ConnectionUsage')) out.push([`interconnection ${element.name}`, interconnectionProjection(element, byId)]);
            if (type === 'ActionDefinition') out.push([`action ${element.name}`, actionFlowProjection(element, byId, elements)]);
            if (type === 'StateDefinition') out.push([`state ${element.name}`, stateProjection(element, byId, () => false)]);
        }
        return out;
    }

    async function crossings(projection: Projection, moved: Record<string, { x: number; y: number }> = {}) {
        const placed = await layoutDiagram(projection, moved);
        const obstacles = obstaclesOf(projection, placed);
        const found: string[] = [];
        for (const edge of projection.edges) {
            const points = placed.routes[edge.id];
            expect(points, edge.id).toBeTruthy();
            const { others, labels } = obstacles(edge);
            points.forEach((point, i) => {
                if (i) for (const box of [...others, ...labels]) if (crosses(points[i - 1], point, box)) found.push(JSON.stringify({ edge: [projection.nodes.find(n => n.id === edge.source)?.title, edge.sourceHandle && edge.sourceHandle.slice(0, 4), projection.nodes.find(n => n.id === edge.target)?.title], points, box, labels: labels.includes(box) }));
            });
        }
        return { found, placed };
    }

    it.each([['fixtures', fixtures], ['demo', demoModel]])('keeps edges off other symbols in every view of the %s model', async (_name, text) => {
        const all = await views(text as string);
        expect(all.some(([, projection]) => projection.edges.length > 2)).toBe(true);
        for (const [name, projection] of all) expect({ name, found: (await crossings(projection)).found }).toEqual({ name, found: [] });
    }, 60_000);

    it('keeps a moved symbol where the user put it and reroutes the edges around it', async () => {
        const [, projection] = (await views(fixtures)).find(([name]) => name === 'interconnection vehicle')!;
        const auto = await layoutDiagram(projection);
        const engine = projection.nodes.find(node => node.title === 'engine')!;
        const wheel = projection.nodes.find(node => node.title === 'wheel')!;
        const moved = { [engine.id]: { x: auto.positions[wheel.id].x, y: auto.positions[wheel.id].y + 260 } };
        const { found, placed } = await crossings(projection, moved);
        expect(found).toEqual([]);
        expect(placed.positions[engine.id]).toEqual(moved[engine.id]);
        expect(placed.positions[wheel.id]).toEqual(auto.positions[wheel.id]);
    }, 60_000);
});
