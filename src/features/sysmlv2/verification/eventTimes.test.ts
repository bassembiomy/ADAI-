import { describe, expect, it } from 'vitest';
import { closestEvents, scheduledEvents } from './eventTimes';

const node = (id: string, type: string, params: object = {}) => ({ id, type: 'xblock', data: { id, type, params } });
const wire = (source: string, target: string, sourceHandle = 'out', targetHandle = 'u') => ({ source, target, sourceHandle, targetHandle });

describe('scheduled switching times', () => {
    it('shifts the times that reach a delay, through the blocks in between', () => {
        const nodes = [node('s', 'ps_step', { time: 2 }), node('g', 'ps_gain'), node('d', 'ps_delay', { delay: 0.01 }), node('o', 'ps_step', { time: 6 })];
        const events = scheduledEvents('vlab', { nodes, edges: [wire('s', 'g', 'y_s', 'u_t'), wire('g', 'd', 'y_s', 'u_t')] }, 10);
        expect(events.times).toEqual([0.01, 2, 2.01, 6]);
    });

    it('lists a stair by its level changes and a discrete impulse by its two edges', () => {
        expect(scheduledEvents('vlab', { nodes: [node('a', 'ps_stair_gen', { ts: 4 })] }, 10)).toEqual({ times: [4, 8], dwells: [4] });
        const impulse = scheduledEvents('xb', { nodes: [node('i', 'DISCRETE_IMPULSE', { sampleTime: 0.2, delay: 5 })] }, 10).times;
        expect(impulse.map(t => Number(t.toFixed(9)))).toEqual([0.9, 1.1]);
    });

    it('plays a table fed by a clock or a ramp against time', () => {
        const xb = [node('c', 'Clock'), node('l', 'LOOKUP_1D', { BreakpointsForDimension1: [0, 3, 3.5], Table: [0, 1, 0] })];
        expect(scheduledEvents('xb', { nodes: xb, edges: [wire('c', 'l')] }, 10).times).toEqual([3, 3.5]);
        const vlab = [node('r', 'ps_ramp', { start: 1, slope: 2 }), node('l', 'ps_lookup_1d', { table_x: [0, 1, 2], table_y: [0, 1, 0] })];
        expect(scheduledEvents('vlab', { nodes: vlab, edges: [wire('r', 'l', 'y_s', 'u_t')] }, 10).times).toEqual([1, 1.5, 2]);
    });

    it('takes the smallest gap between events, window edges and the start', () => {
        expect(closestEvents({ times: [3.05], dwells: [] }, [3.046, 10], 10)).toEqual({ at: 3.046, gap: expect.closeTo(0.004, 9) });
        expect(closestEvents({ times: [3, 3], dwells: [] }, [0, 10], 10)).toEqual({ at: 3, gap: 3 });
        expect(closestEvents({ times: [], dwells: [] }, [0, 10], 10)).toBeNull();
    });
});
