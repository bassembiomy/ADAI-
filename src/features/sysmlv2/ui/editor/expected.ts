/** What a place expects: a value of an enumeration, a truth value, a number, a text or a quantity, and how its values are written there. */
import type { KernelElement, Quantity, Ref } from '../../client/types';
import { plainName, type Token } from './completionText';
import { importsAll, type Index, type Scope } from './completionScope';
import { find } from './enumValues';

export type Expected =
    | { is: 'enumeration'; list: KernelElement }
    | { is: 'quantity'; quantity: Quantity }
    | { is: 'boolean' | 'number' | 'text' };

/** One entry of Choose; a unit is put behind the number of the field. */
export interface Choice { insert: string; name: string; of: string; detail?: string; unit?: boolean }

const SCALAR: Record<string, 'boolean' | 'number' | 'text'> = {
    Boolean: 'boolean', String: 'text',
    Real: 'number', Integer: 'number', Natural: 'number', Positive: 'number', Rational: 'number', Complex: 'number', NumberValue: 'number', NumericalValue: 'number',
};
const lastSegment = (name: string) => name.split(/::|\./).pop()!.replace(/^'(.*)'$/, '$1');
const quantityAt = (quantities: Quantity[], id: string | null) =>
    (id ? quantities.find(item => item.id === id || item.features.includes(id)) : undefined);

/** What the values of an element are, by itself or by what it is typed by, specializes or redefines. */
export function expectationOf(element: KernelElement | undefined, index: Index, quantities: Quantity[]): Expected | null {
    const pending = element ? [element] : [];
    for (const item of pending) {
        if (item['@type'] === 'EnumerationDefinition') return { is: 'enumeration', list: item };
        const owner = index.byId.get(item.ownerId ?? '');
        if (item['@type'] === 'EnumerationUsage' && owner?.['@type'] === 'EnumerationDefinition') return { is: 'enumeration', list: owner };
        const own = quantityAt(quantities, item.id);
        if (own) return { is: 'quantity', quantity: own };
        for (const ref of [...item.types, ...item.specializes, ...item.redefines, ...item.references] as Ref[]) {
            const target = index.byId.get(ref.targetId ?? '');
            // The library is mostly not among the elements: it is known by id and name.
            if (!target || target.isLibrary) {
                const quantity = quantityAt(quantities, ref.targetId ?? null);
                if (quantity) return { is: 'quantity', quantity };
                const scalar = SCALAR[lastSegment(ref.name)];
                if (scalar) return { is: scalar };
            }
            if (target && !pending.includes(target)) pending.push(target);
        }
    }
    return quantityOfValue(pending, quantities);
}

export const COMMON = ['Mass', 'Length', 'Duration', 'Speed', 'Acceleration', 'Force', 'Torque', 'Pressure', 'Energy', 'Power',
    'ThermodynamicTemperature', 'ElectricPotential', 'ElectricCurrent', 'Resistance', 'Frequency', 'Volume', 'Area', 'AngularMeasure']
    .map(name => (name === 'AngularMeasure' ? name : `${name}Value`));

/** An own type says no quantity, but the unit of a value does: the first common quantity with that unit. */
function quantityOfValue(elements: KernelElement[], quantities: Quantity[]): Expected | null {
    for (const element of elements) {
        const symbol = /^\s*-?[\d.]+(?:[eE][+-]?\d+)?\s*\[\s*(?:SI::)?([^\]]+?)\s*\]\s*$/.exec(element.value?.text ?? '')?.[1];
        if (!symbol) continue;
        for (const name of COMMON) {
            const quantity = quantities.find(item => item.name === name);
            if (quantity?.units.some(unit => shownUnit(unit.symbol) === shownUnit(symbol))) return { is: 'quantity', quantity };
        }
    }
    return null;
}

/** For a name the model does not have: a type or feature of the library, typed just now. */
function byName(names: string[], quantities: Quantity[]): Expected | null {
    const last = names.at(-1) ?? '';
    const feature = names[0] === 'ISQ' ? `${last.charAt(0).toUpperCase()}${last.slice(1)}Value` : '';
    const quantity = quantities.find(item => item.name === last || item.name === feature);
    if (quantity) return { is: 'quantity', quantity };
    return SCALAR[last] ? { is: SCALAR[last] } : null;
}

const isName = (token: Token | undefined) => token?.kind === 'name' || token?.kind === 'quoted';
const isStep = (token: Token | undefined) => token?.text === '.' || token?.text === '::';
/** `a.b` or `A::b` that begins at a token, or (backwards) that ends there. */
export function chain(tokens: Token[], at: number, step: 1 | -1): string[] {
    const names: string[] = [];
    while (isName(tokens[at])) {
        names[step > 0 ? 'push' : 'unshift'](plainName(tokens[at]));
        if (!isStep(tokens[at + step])) break;
        at += 2 * step;
    }
    return names;
}

export const COMPARING = /^([!=]==?|[<>]=?)$/;
const GIVING = /^(=|:=|default)$/;

/** What is compared or given a value just before the caret. `declared`: the feature this statement declares. */
export function expectedAt(statement: Token[], scope: Scope, declared: KernelElement | undefined, quantities: Quantity[]): Expected | null {
    const last = statement.length - 1;
    const operator = statement[last]?.text ?? '';
    const texts = statement.map(token => token.text);
    const of = (element: KernelElement | undefined) => expectationOf(element, scope.index, quantities);
    const named = (names: string[]) => { const element = find(names, scope); return element ? of(element) : byName(names, quantities); };
    // A summand is what the whole side is.
    if (operator === '+' || operator === '-') {
        for (let i = last - 1; i >= 0; i--) {
            if (COMPARING.test(texts[i]) || GIVING.test(texts[i])) return expectedAt(statement.slice(0, i + 1), scope, declared, quantities);
        }
        return null;
    }
    if (COMPARING.test(operator)) return of(find(chain(statement, last - 1, -1), scope));
    // Both branches of `if … ? … else …` are the value.
    const conditional = operator === '?' || operator === 'else';
    if (!conditional && !GIVING.test(operator)) return null;
    const at = conditional ? texts.findIndex(text => GIVING.test(text)) : last;
    if (at < 0) return null;
    // `f(a = …`: the argument of a call, not the value of the feature.
    const before = texts.slice(0, conditional ? last : at);
    if (before.filter(text => text === '(').length > before.filter(text => text === ')').length) return null;
    const assigned = texts.lastIndexOf('assign', at);
    if (assigned >= 0) return of(find(chain(statement, assigned + 1, 1), scope));
    // The type as it is typed now, before what the model knew of the feature.
    const typed = texts.findIndex((text, i) => i < at && (text === ':' || text === 'by' && /^(defined|typed)$/.test(texts[i - 1])));
    if (typed >= 0) return named(chain(statement, typed + 1, 1));
    const redefined = texts.findIndex((text, i) => i < at && /^(:>>|redefines|:>|subsets)$/.test(text));
    if (redefined < 0) return of(declared);
    const names = chain(statement, redefined + 1, 1);
    // An own feature of the same name is the redefinition itself, which leads on to what it redefines.
    const element = find(names, scope);
    return element ? of(element) : of(declared) ?? byName(names, quantities);
}

/** A unit of `SI` as it is written here; `symbol` comes quoted where the notation needs it. */
export function writtenUnit(symbol: string, scope: Scope): string {
    const plain = symbol.replace(/^'(.*)'$/, '$1');
    return importsAll(scope, 'SI') && !scope.visible.has(plain) ? symbol : `SI::${symbol}`;
}
export const shownUnit = (symbol: string) => symbol.replace(/^'(.*)'$/, '$1');
