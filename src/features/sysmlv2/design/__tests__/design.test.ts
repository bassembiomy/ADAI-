/** The design link service and its helpers, against a fake kernel and a fake tool host. */
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Design, DesignValues, KernelFile, MatrixResult } from '../../client/types';
import type { ToolReply, ToolRequest } from '../../client/toolClient';
import { createDesignLink, type LinkState } from '../link';
import { createDefaultSysmlV2Project, modelingLanguageErrors, type SysmlV2Project } from '../../project/types';
import { filePath, fileUri, isQuantity, valuesFor } from '../model';
import type { KernelElement } from '../../client/types';

const design = (configuration: string | null = null): Design => ({
    elementId: 'car', name: 'car', toolName: 'CAD', uri: 'file:///d/car.json', configuration,
    values: [{ featureId: 'mass', feature: 'mass', name: 'Mass', direction: 'fromDesign', unit: 'kg', value: null }],
});
const file = (text: string): KernelFile[] => [{ path: 'm.sysml', text: `DesignSource ${text}` }];

function world() {
    const host = { hash: 'h1', mass: 180, approved: true, change: false, fails: '', code: 'TOOL_ERROR', busyFeedback: false, writing: Promise.resolve(), names: ['Mass', 'Width'], unchosen: false, listing: Promise.resolve() };
    const calls: ToolRequest[] = [];
    let limit = 200;
    const maps: DesignValues[] = [];
    let state!: LinkState;
    let project: SysmlV2Project = createDefaultSysmlV2Project();
    const link = createDesignLink({
        kernel: {
            async matrix(_files, _results, map): Promise<MatrixResult> {
                const unchosen = host.unchosen;
                if (map) maps.push(map);
                else await host.listing;
                const value = map?.mass && 'value' in map.mass ? map.mass.value : null;
                const verdict = value === null ? 'undetermined' : value <= limit ? 'true' : 'false';
                return { cases: [], designs: [unchosen ? { ...design(), values: [] } : design()], rows: [{ requirementId: 'r', reqId: 'R-1', name: 'massReq', statement: 'Mass limit.', satisfiedBy: [], verifiedBy: [], derivedFrom: [], refinedBy: [], allocatedTo: [], verdict: verdict as any, cells: [], design: { verdict: verdict as any, constraints: [], elementIds: ['car'] } }] };
            },
        },
        tools: {
            async request(payload): Promise<ToolReply> {
                calls.push(payload);
                if (payload.action === 'state') return { ok: true, exists: true, approved: host.approved, change: host.change, hash: host.hash };
                if (payload.action === 'run') return host.fails ? { ok: false, code: host.code, message: host.fails } : { ok: true, values: [{ name: 'Mass', value: host.mass, unit: 'kg' }], hash: host.hash, files: ['car.json'], toolVersion: '7' };
                // The file has changed before the reply is there.
                if (payload.action === 'feedback' && host.busyFeedback) return { ok: false, code: 'TOOL_BUSY', message: 'closing' };
                if (payload.action === 'feedback') { host.hash += '+note'; await host.writing; return { ok: true, hash: host.hash, changed: true }; }
                if (payload.action === 'names') {
                    return host.fails ? { ok: false, code: host.code, message: host.fails }
                        : { ok: true, names: host.names.map(name => ({ name, label: name, value: host.mass, unit: 'kg', canSet: true })) };
                }
                return { ok: true };
            },
        },
        publish: next => { state = next; },
        persist: update => { project = update(project); },
        report: error => { throw error; },
    });
    const count = (action: string) => calls.filter(call => call.action === action).length;
    const pass = () => vi.advanceTimersByTimeAsync(3100);
    return { host, link, calls, maps, count, pass, state: () => state, project: () => project, setLimit: (next: number) => { limit = next; } };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('design link service', () => {
    it('reads once, again only after a change of the file, and judges on the values read', async () => {
        const w = world();
        await w.link.modelChanged(file('a'));
        await w.pass();
        expect(w.count('run')).toBe(1);
        expect(w.state().matrix!.rows[0].design!.verdict).toBe('true');
        expect(w.project().designs!.car.values[0].value).toBe(180);
        await w.pass();
        w.setLimit(100);
        await w.link.modelChanged(file('b'));
        await w.pass();
        expect(w.count('run')).toBe(1);
        expect(w.state().matrix!.rows[0].design!.verdict).toBe('false');
        w.host.hash = 'h2';
        w.host.mass = 90;
        await w.pass();
        expect(w.count('run')).toBe(2);
        expect(w.state().matrix!.rows[0].design!.verdict).toBe('true');
    });

    it('gives the kernel the reason instead of a value, and does not repeat a failed run', async () => {
        const w = world();
        w.host.fails = 'The licence is in use.';
        await w.link.modelChanged(file('a'));
        await w.pass();
        await w.pass();
        expect(w.count('run')).toBe(1);
        expect(w.maps.at(-1)!.mass).toEqual({ error: expect.stringContaining('licence') });
        expect(w.state().status.car.state).toBe('error');
        w.host.fails = '';
        await w.link.checkAgain();
        expect(w.state().status.car.state).toBe('current');
    });

    it('asks a tool that is opening or closing again by itself, with growing pauses, and gives up in the end', async () => {
        const w = world();
        Object.assign(w.host, { fails: 'SOLIDWORKS is closing.', code: 'TOOL_BUSY' });
        await w.link.modelChanged(file('a'));
        await w.pass();
        expect(w.state().status.car).toMatchObject({ state: 'waiting', message: expect.stringContaining('by itself') });
        expect(w.maps.at(-1)!.mass).toHaveProperty('error');
        await vi.advanceTimersByTimeAsync(15_000);
        expect(w.count('run')).toBeGreaterThan(1);
        w.host.fails = '';
        await vi.advanceTimersByTimeAsync(33_000);
        expect(w.state().status.car.state).toBe('current');
        expect(w.state().matrix!.rows[0].design!.verdict).toBe('true');

        w.host.fails = 'SOLIDWORKS cannot be reached.';
        w.host.hash = 'h2';
        const before = w.count('run');
        await vi.advanceTimersByTimeAsync(3 * 3600_000);
        expect(w.count('run') - before).toBe(31);
        expect(w.state().status.car).toMatchObject({ state: 'error', message: expect.stringContaining('Check again') });
        w.host.fails = '';
        await w.link.checkAgain();
        expect(w.state().status.car.state).toBe('current');
    });

    it('writes the results later when the tool is busy at that moment', async () => {
        const w = world();
        Object.assign(w.host, { change: true, busyFeedback: true });
        await w.link.modelChanged(file('a'));
        await w.pass();
        expect(w.count('feedback')).toBe(1);
        expect(w.state().feedbackError).toBe('');
        w.host.busyFeedback = false;
        await vi.advanceTimersByTimeAsync(12_000);
        expect(w.count('feedback')).toBe(2);
        expect(w.project().designs!.car.told![0].text).toMatch(/^TRUE/);
    });

    it('starts nothing that is not allowed, and uses saved values only for the same file', async () => {
        const w = world();
        w.host.approved = false;
        await w.link.modelChanged(file('a'));
        await w.pass();
        expect(w.count('run')).toBe(0);
        expect(w.state().status.car.state).toBe('not-allowed');
        expect(w.maps.at(-1)!.mass).toHaveProperty('error');
    });

    it('writes the result into an allowed design only when it changed, without reading again', async () => {
        const w = world();
        w.host.change = true;
        await w.link.modelChanged(file('a'));
        await w.pass();
        await w.pass();
        await w.pass();
        expect(w.count('feedback')).toBe(1);
        expect(w.count('run')).toBe(1);
        const written = w.calls.find(call => call.action === 'feedback') as Extract<ToolRequest, { action: 'feedback' }>;
        expect(written.items).toEqual([{ name: 'R-1', text: 'TRUE: Mass limit. (Mass = 180 kg)' }]);
    });

    it('does not take its own write of the results for a change of the design', async () => {
        const w = world();
        w.host.change = true;
        let release = () => {};
        w.host.writing = new Promise<void>(done => { release = done; });
        await w.link.modelChanged(file('a'));
        await w.pass();
        await w.pass();
        await w.pass();
        release();
        await w.pass();
        expect(w.count('run')).toBe(1);
    });

    it('keeps nothing of a project that was replaced', async () => {
        const w = world();
        await w.link.modelChanged(file('a'));
        await w.pass();
        const calls = w.calls.length;
        w.link.reset();
        await w.pass();
        expect(w.calls.length).toBe(calls);
        expect(w.state().matrix).toBeNull();
    });
});

describe('the list of what a design offers', () => {
    it('is asked for only while shown, and once for each content of the file', async () => {
        const w = world();
        await w.link.modelChanged(file('a'));
        await w.pass();
        w.host.hash = 'h2';
        await w.pass();
        expect(w.count('names')).toBe(0);
        w.link.watch(true);
        await w.pass();
        await w.pass();
        expect(w.count('names')).toBe(1);
        expect(w.state().lists.car).toMatchObject({ current: true, added: [] });
        w.host.names = ['Mass', 'Width', 'Total'];
        w.host.hash = 'h3';
        await w.pass();
        expect(w.count('names')).toBe(2);
        expect(w.state().lists.car.added).toEqual(['Total']);
        w.link.watch(false);
        w.host.hash = 'h4';
        await w.pass();
        expect(w.count('names')).toBe(2);
    });

    it('is not asked for again after ADIA wrote the results or the value itself', async () => {
        const w = world();
        w.host.change = true;
        w.link.watch(true);
        await w.link.modelChanged(file('a'));
        await w.pass();
        await w.pass();
        await w.pass();
        expect(w.count('feedback')).toBe(1);
        expect(w.count('names')).toBe(1);
        expect(w.state().lists.car.current).toBe(true);
    });

    it('of a design with nothing chosen: no tool run, no error, the file still watched', async () => {
        const w = world();
        w.host.unchosen = true;
        w.link.watch(true);
        await w.link.modelChanged(file('a'));
        await w.pass();
        await w.pass();
        expect(w.state().status.car).toMatchObject({ state: 'idle', message: '' });
        expect(w.count('run')).toBe(0);
        expect(w.count('names')).toBe(1);
        w.host.hash = 'h2';
        await w.pass();
        expect(w.count('names')).toBe(2);
    });

    it('writes nothing into an allowed design from which nothing was ever chosen', async () => {
        const w = world();
        Object.assign(w.host, { unchosen: true, change: true });
        await w.link.modelChanged(file('a'));
        await w.pass();
        await w.pass();
        expect(w.count('feedback')).toBe(0);
        expect(w.state().failed).toBe('');
    });

    it('takes the newly chosen value although a verdict was asked for while the kernel listed it', async () => {
        const w = world();
        w.host.unchosen = true;
        await w.link.modelChanged(file('a'));
        let release = () => {};
        w.host.listing = new Promise<void>(done => { release = done; });
        w.host.unchosen = false;
        const listed = w.link.modelChanged(file('b'));
        // A poll of the unchosen design sets its state, which asks for a verdict.
        await w.pass();
        release();
        await listed;
        await w.pass();
        expect(w.state().status.car.state).toBe('current');
        expect(w.state().matrix!.rows[0].design!.verdict).toBe('true');
    });

    it('asks a busy tool again, shows any other reason, and keeps nothing of a replaced project', async () => {
        const w = world();
        w.host.unchosen = true;
        Object.assign(w.host, { fails: 'SOLIDWORKS is closing.', code: 'TOOL_BUSY' });
        w.link.watch(true);
        await w.link.modelChanged(file('a'));
        await w.pass();
        expect(w.state().lists.car).toMatchObject({ current: false, error: expect.stringContaining('closing') });
        w.host.fails = '';
        await vi.advanceTimersByTimeAsync(12_000);
        expect(w.state().lists.car).toMatchObject({ current: true, error: '' });
        Object.assign(w.host, { fails: 'The licence is in use.', code: 'TOOL_ERROR', hash: 'h2' });
        await w.pass();
        const asked = w.count('names');
        await vi.advanceTimersByTimeAsync(60_000);
        expect(w.count('names')).toBe(asked);
        expect(w.state().lists.car).toMatchObject({ current: false, error: expect.stringContaining('licence') });
        w.link.reset();
        await w.pass();
        expect(w.state().lists).toEqual({});
        expect(w.count('names')).toBe(asked);
    });
});

describe('design files and saved values', () => {
    it('passes a missing unit on as missing, and knows which attributes need one', () => {
        const read = { key: '', hash: '', files: [], at: '', toolVersion: '', tool: 'CAD', uri: '', values: [{ name: 'Mass', value: 5, unit: '' }] };
        expect(valuesFor(design(), read, '')).toEqual({ mass: { value: 5, unit: '' } });
        const attribute = (type: string) => ({ id: type, types: [{ name: type, targetId: null }], specializes: [], redefines: [], value: null }) as unknown as KernelElement;
        expect(isQuantity(attribute('ISQ::MassValue'), new Map())).toBe(true);
        for (const plain of ['Real', 'ScalarValue', 'Boolean']) expect(isQuantity(attribute(plain), new Map())).toBe(false);
    });

    it('turns typed paths into the file: URI of the platform', () => {
        for (const path of ['/home/me/My Car/Gehäuse #2 50%.FCStd', '/a/b?.json']) expect(fileUri(path)).toBe(pathToFileURL(path).href);
        expect(fileUri('C:\\CAD data\\Wagen #1.SLDASM')).toBe('file:///C:/CAD%20data/Wagen%20%231.SLDASM');
        expect(fileUri('\\\\server\\share\\a b.slx')).toBe('file://server/share/a%20b.slx');
        expect(filePath(fileUri('C:\\CAD data\\Wagen #1.SLDASM')!)).toBe('C:\\CAD data\\Wagen #1.SLDASM');
        expect(fileUri('car.json')).toBeNull();
    });

    it('refuses a saved value that is not a number', () => {
        const project = createDefaultSysmlV2Project();
        const read = { key: 'k', hash: 'h', files: [], at: 'now', toolVersion: '', tool: 'CAD', uri: 'u', values: [{ name: 'Mass', value: '180' }] };
        const errors = modelingLanguageErrors({ modelingLanguage: 'sysml-v2', sysmlV2: { ...project, designs: { car: read } } } as any);
        expect(errors.join(' ')).toContain('designs');
    });
});
