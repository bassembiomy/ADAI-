/** A type named from another package is written so that it resolves there. */
import { existsSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { kernelJar, startKernel, type KernelHandle } from '../../kernel/kernelTestClient';
import { resolveTypeName } from '../model';

const source = `package M {
	private import ScalarValues::*;
	package Parts { part def Motor; part def Pump; part def 'Big Fan'; }
	package Other { part def Pump; }
	package Near { part def Valve; requirement def Here; }
	package Imports { private import Parts::*; requirement def Seen; }
	package Far { requirement def R; }
}
`;

describe.skipIf(!existsSync(kernelJar))('type names written from another package', () => {
    let kernel: KernelHandle;
    let elements: any[];
    let byId: Map<string, any>;
    beforeAll(async () => {
        kernel = await startKernel();
        const reply: any = await kernel.call('POST', '/adia/v1/analyze', { files: [{ path: 'm.sysml', text: source }] });
        elements = reply.body.elements;
        byId = new Map(elements.map(element => [element.id, element]));
    }, 90_000);
    afterAll(async () => { await kernel?.stop(); });

    const from = (name: string) => elements.find(element => !element.isLibrary && element.name === name);
    const resolve = (written: string, scope: string) => resolveTypeName(written, from(scope), elements, byId);

    it('qualifies an unambiguous name that is not visible there', () => {
        expect(resolve('Motor', 'R')).toMatchObject({ kind: 'qualified', name: 'M::Parts::Motor' });
        expect(resolve("'Big Fan'", 'R')).toMatchObject({ kind: 'qualified', name: "M::Parts::'Big Fan'" });
    });

    it('lists the candidates of an ambiguous name', () => {
        expect(resolve('Pump', 'R')).toEqual({ kind: 'ambiguous', candidates: ['M::Parts::Pump', 'M::Other::Pump'] });
    });

    it('keeps a name that is visible, imported, already qualified or not in the model', () => {
        expect(resolve('Valve', 'Here')).toEqual({ kind: 'keep' });
        expect(resolve('Motor', 'Seen')).toEqual({ kind: 'keep' });
        expect(resolve('M::Parts::Motor', 'R')).toEqual({ kind: 'keep' });
        expect(resolve('Real', 'R')).toEqual({ kind: 'keep' });
    });
});
