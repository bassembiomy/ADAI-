/** Conditions of a view: `filter`, inherited from its definition too, and the brackets of an `expose` (SysML v2, views). */
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { KernelElement } from '../client/types';
import { exposedElements } from '../ui/diagrams/projection';
import { startKernel } from './kernelTestClient';

const text = `package M {
	metadata def Safety { attribute isMandatory : ScalarValues::Boolean; }
	metadata def Critical :> Safety;
	part def A { @Safety; }
	part def B;
	part a : A { @Critical; }
	part b : B { part inner : B { @Safety; } }
	connection link connect a to b;
	attribute mass : ScalarValues::Real;
}
package Marks { metadata far : M::Safety about N::one, N::two; }
package N { part one; part two; part three; }
package V {
	private import M::Safety;
	view def SafetyOnly { filter @Safety; }
	view plain { expose M::*; }
	view parts { expose M::*; filter @SysML::PartUsage; }
	view inherited : SafetyOnly { expose M::**; }
	view bracket { expose M::B; expose M::**[@Safety]; }
	view negated { expose M::*; filter @SysML::PartUsage and not (@Safety); }
	view distant { expose N::*; filter @Safety; }
	view hidden { expose M::b; filter @Safety; }
	view partly { expose M::*; filter @Safety and Safety::isMandatory; }
}`;
let kernel: Awaited<ReturnType<typeof startKernel>>;
let elements: KernelElement[];
let byId: Map<string, KernelElement>;
beforeAll(async () => {
    kernel = await startKernel();
    const body = (await kernel.call('POST', '/adia/v1/analyze', { files: [{ path: 'm.sysml', text }] })).body as any;
    expect(body.diagnostics.filter((item: any) => item.severity === 'error')).toEqual([]);
    elements = body.elements;
    byId = new Map(elements.map(item => [item.id, item]));
}, 90_000);
afterAll(() => kernel?.stop());

const view = (name: string) => elements.find(item => item.qualifiedName === `V::${name}`)!;
const shown = (name: string) => exposedElements(view(name), byId).map(item => item.name).filter(Boolean).sort();
const undecided = (name: string) => [...new Set(view(name).childIds.flatMap(id => (byId.get(id) as any).undecidedFilters ?? []))];

test('without a condition everything exposed is shown', () => {
    expect(shown('plain')).toEqual(['A', 'B', 'Critical', 'Safety', 'a', 'b', 'link', 'mass']);
    expect(undecided('plain')).toEqual([]);
});
test('a metaclass keeps its special kinds: a connection is a part', () => expect(shown('parts')).toEqual(['a', 'b', 'link']));
test('the filter of the view definition holds for the view, and a special mark counts as the general one', () => expect(shown('inherited')).toEqual(['A', 'a', 'inner']));
test('the brackets of one expose do not touch the others', () => expect(shown('bracket')).toEqual(['A', 'B', 'a', 'inner']));
test('and, not', () => expect(shown('negated')).toEqual(['b', 'link']));
test('a mark given from elsewhere with about counts', () => expect(shown('distant')).toEqual(['one', 'two']));
test('a single exposed element is filtered too', () => expect(shown('hidden')).toEqual([]));
test('what cannot be decided hides nothing and is said', () => {
    expect(shown('partly')).toEqual(['A', 'a']);
    expect(undecided('partly')).toEqual(['@Safety and Safety::isMandatory']);
    expect(undecided('parts')).toEqual([]);
});
