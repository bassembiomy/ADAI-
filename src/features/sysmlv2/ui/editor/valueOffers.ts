/** What can stand in an expression: values and units of what is expected, fitting features, functions and signs. */
import type { KernelElement, Quantity } from '../../client/types';
import { detailOf, fixed, named, nearness, NO_VALUE, visibleFeatures, type Candidate, type Found } from './candidates';
import { importsAll, isFeature, members, nameAt, written, type Scope } from './completionScope';
import { plainName, STEMS, type Place, type Token } from './completionText';
import { valuesOf, type EnumValue } from './enumValues';
import { chain, COMPARING, expectationOf, expectedAt, shownUnit, writtenUnit, type Expected } from './expected';

export interface At {
    scope: Scope;
    place: Place;
    quantities: Quantity[];
    text: string;
}

/* ---- quantities as types ---- */

const COMMON = ['Mass', 'Length', 'Duration', 'Speed', 'Acceleration', 'Force', 'Torque', 'Pressure', 'Energy', 'Power',
    'ThermodynamicTemperature', 'ElectricPotential', 'ElectricCurrent', 'Resistance', 'Frequency', 'Volume', 'Area', 'AngularMeasure']
    .map(name => (name === 'AngularMeasure' ? name : `${name}Value`));

export function quantityTypes({ scope, place, quantities }: At): Candidate[] {
    const short = importsAll(scope, 'ISQ');
    return quantities.flatMap(({ name }) => {
        const common = COMMON.indexOf(name);
        // All others only once a word asks for them.
        if (common < 0 && !place.word) return [];
        const insert = short && !scope.visible.has(name) ? name : `ISQ::${name}`;
        return [fixed(name, insert, 'type', 'Quantity', common < 0 ? 3000 : 1500 + common)];
    });
}

/* ---- units ---- */

/** `0 [kg]` where a value is written, `5 [kg]` behind a number, `kg` inside the brackets. */
function unitItems({ scope, text, place }: At, quantity: Quantity, form: 'value' | 'bracket' | { number: string }): Candidate[] {
    const spaced = /\s/.test(text[place.start - 1] ?? '');
    return quantity.units.map((unit, i) => {
        const unitWritten = writtenUnit(unit.symbol, scope);
        const symbol = shownUnit(unit.symbol);
        const [label, insert] = form === 'value' ? [`0 [${symbol}]`, `0 [${unitWritten}]`]
            : form === 'bracket' ? [symbol, unitWritten] : [`${form.number} [${symbol}]`, `${spaced ? '' : ' '}[${unitWritten}]`];
        return {
            name: symbol, order: -5000 + i,
            item: () => ({ label, insert, detail: unit.name, kind: 'unit', expected: true, of: quantity.name, ...(form === 'value' ? { select: [0, 1] as [number, number] } : {}) }),
        };
    });
}

/** Behind `5 [`: the units of the quantity first, all others once a word asks for them. */
export function bracketUnits(at: At, expected: Expected, others: Candidate[]): Found {
    if (expected.is !== 'quantity') return { candidates: others };
    const rest = at.place.word
        ? [...others, ...at.quantities.flatMap(quantity => unitItems(at, quantity, 'bracket').map(item => ({ ...item, order: 1000 })))] : [];
    return { candidates: [...unitItems(at, expected.quantity, 'bracket'), ...rest] };
}

/* ---- values ---- */

/** The functions of the kernel's ChoicesExpression, with what they give. */
const FUNCTIONS: [string, string][] = [
    ['NumericalFunctions::sum', 'The values added up'], ['RealFunctions::max', 'The largest value'], ['RealFunctions::min', 'The smallest value'],
    ['RealFunctions::abs', 'The value without its sign'], ['RealFunctions::sqrt', 'The square root'], ['RealFunctions::floor', 'Rounded down'],
    ['RealFunctions::round', 'Rounded to the nearest whole number'], ['SequenceFunctions::size', 'How many values there are'],
    ['SequenceFunctions::isEmpty', 'Whether there is no value'], ['SequenceFunctions::notEmpty', 'Whether there is a value'],
    ['ControlFunctions::allTrue', 'Whether all are true'], ['ControlFunctions::anyTrue', 'Whether one is true'], ['TrigFunctions::sin', 'Sine'],
    ['TrigFunctions::cos', 'Cosine'], ['TrigFunctions::tan', 'Tangent'], ['TrigFunctions::arcsin', 'Arc sine'],
    ['TrigFunctions::arccos', 'Arc cosine'], ['TrigFunctions::arctan', 'Arc tangent'],
];

const HOLDS = /^(Part|Item|Reference|Port|Occurrence)Usage$/;

const fits = (found: Expected | null, expected: Expected) => found?.is === expected.is
    && (expected.is !== 'quantity' || (found as typeof expected).quantity.id === expected.quantity.id)
    && (expected.is !== 'enumeration' || (found as typeof expected).list === expected.list);

/** Fitting features, also one level inside parts and subjects; in a condition with nothing expected, all of those inside. */
function fittingFeatures({ scope, quantities }: At, expected: Expected | null, declared: string | null, redefined: string | null, condition: boolean): Candidate[] {
    const of = (element: KernelElement) => expectationOf(element, scope.index, quantities);
    const marked = (candidate: Candidate): Candidate => ({ ...candidate, item: () => { const item = candidate.item(); return item && { ...item, expected: true }; } });
    const direct: Candidate[] = [];
    const inside: Candidate[] = [];
    for (const element of visibleFeatures(scope, undefined, declared, true)) {
        if (element.name === redefined) continue;
        const found = of(element);
        if (expected && fits(found, expected)) direct.push(marked(named(element, scope, -6000 + Math.min(nearness(element, scope), 400), 'feature')));
        if (found || !HOLDS.test(element['@type']) || !(expected || condition)) continue;
        const holder = nameAt(element, scope);
        if (!holder) continue;
        for (const member of new Set(members(element, scope.index).values())) {
            if (!member.name || !isFeature(member) || NO_VALUE.test(member['@type']) || expected && !fits(of(member), expected)) continue;
            const path = `${holder}.${written(member.name)}`;
            const candidate = fixed(member.name, path, 'feature', detailOf(member), expected ? -5500 : 500);
            inside.push(expected ? marked(candidate) : candidate);
        }
    }
    return [...direct, ...inside];
}

/** The values of the enumerations: those that belong here first, all others once a word asks for them. */
function enumerations({ scope, place }: At, expected: KernelElement | null): Candidate[] {
    const offered = (values: EnumValue[], order: number, fitting: boolean): Candidate[] => values.map(({ insert, list }, i) => ({
        name: insert, order: order + i,
        item: () => ({ label: insert, detail: `Value of ${list}`, kind: 'value', insert, of: list, ...(fitting ? { expected: true } : {}) }),
    }));
    const fitting = expected ? offered(valuesOf(expected, scope), -7000, true) : [];
    const others = place.word ? scope.index.all.filter(element => element['@type'] === 'EnumerationDefinition' && element !== expected)
        .flatMap(list => offered(valuesOf(list, scope), 3000, false)) : [];
    return [...fitting, ...others];
}

const truth = (order: number, fitting: boolean): Candidate[] => ['true', 'false'].map((value, i) => ({
    name: value, order: order + i, loose: fitting ? undefined : 1,
    item: () => ({ label: value, insert: value, detail: 'Truth value', kind: 'value', of: 'Boolean', ...(fitting ? { expected: true } : {}) }),
}));

export function valueOffers(at: At, expected: Expected | null, declared: string | null, condition: boolean): Found {
    const statement = at.place.statement;
    const redefines = statement.findIndex(token => token.text === ':>>' || token.text === 'redefines');
    const redefined = redefines >= 0 ? chain(statement, redefines + 1, 1).at(-1) ?? null : null;
    const candidates = enumerations(at, expected?.is === 'enumeration' ? expected.list : null);
    if (expected?.is === 'boolean') candidates.push(...truth(-7000, true));
    if (expected?.is === 'text') candidates.push({ name: '""', order: -7000, item: () => ({ label: '""', insert: '""', detail: 'Text', kind: 'value', expected: true, select: [1, 1] }) });
    if (expected?.is === 'quantity') candidates.push(...unitItems(at, expected.quantity, 'value'));
    candidates.push(...fittingFeatures(at, expected, declared, redefined, condition));
    // A truth value typed in full is finished: Tab and Enter have to keep it.
    if (at.place.word && !/^(true|false)$/.test(at.place.word)) {
        candidates.push(...truth(2500, false), ...FUNCTIONS.map(([path, detail], i): Candidate => ({
            name: path.split('::')[1], order: 2600 + i, loose: 1,
            item: () => ({ label: path, insert: `${path}()`, detail, kind: 'value', select: [path.length + 1, path.length + 1] }),
        })));
    }
    // A bare number is typed, not chosen.
    return { candidates, open: !!expected && expected.is !== 'number' && candidates.some(candidate => candidate.order <= -5000) };
}

/* ---- behind an operand: units and signs ---- */

const SIGNS: Record<string, string> = {
    '<=': 'is at most', '>=': 'is at least', '==': 'is', '!=': 'is not', '<': 'is less than', '>': 'is greater than',
    '+': 'plus', '-': 'minus', '*': 'times', '/': 'divided by', '**': 'to the power of', and: 'and', or: 'or', xor: 'either or', implies: 'implies',
};
const COMPARISONS = ['<=', '>=', '==', '!=', '<', '>'];
const CALCULATIONS = ['+', '-', '*', '/', '**'];
const JOINING = ['and', 'or', 'xor', 'implies'];
const BEFORE_OPERAND = /^([!=]==?|[<>]=?|\*\*|[-+*/&|(,?]|=|:=|default|if|and|or|xor|implies|not|else)$/;

export const isOperand = (token: Token) => ['name', 'quoted', 'number', 'string'].includes(token.kind) || /^([\])]|true|false)$/.test(token.text);
export const isCondition = (owner: KernelElement | null) => /^(Constraint|AssertConstraint)/.test(owner?.['@type'] ?? '');

/** Where the expression of the statement begins, and whether it is a condition; null where there is none. */
function expressionOf({ scope, place }: At): { from: number; condition: boolean } | null {
    const texts = place.statement.map(token => token.text);
    const given = Math.max(...['=', ':=', 'default'].map(sign => texts.lastIndexOf(sign)));
    const guard = texts.lastIndexOf('if');
    if (guard > given && !texts.includes('?')) return { from: guard + 1, condition: true };
    if (given >= 0) return { from: given + 1, condition: false };
    const body = /^(Constraint|AssertConstraint|Calculation)/.test(scope.owner?.['@type'] ?? '');
    return body && !texts.some(text => text in STEMS || text === 'def' || text === ':') ? { from: 0, condition: isCondition(scope.owner) } : null;
}

/** The operand just before the caret is whole. */
function complete(tokens: Token[]): boolean {
    let at = tokens.length - 1;
    if (at < 0 || tokens.filter(token => token.text === '[').length > tokens.filter(token => token.text === ']').length) return false;
    const last = tokens[at];
    if (!isOperand(last)) return false;
    if (last.kind !== 'name' && last.kind !== 'quoted') return true;
    while (/^(\.|::)$/.test(tokens[at - 1]?.text ?? '')) at -= 2;
    return at <= 0 || BEFORE_OPERAND.test(tokens[at - 1].text);
}

function signs(at: At): { candidates: Candidate[]; open: boolean } {
    const { scope, place, quantities, text } = at;
    const none = { candidates: [], open: false };
    // A sign is set apart from its operand, and none is put before another.
    if (!/\s/.test(text[place.start - 1] ?? '') || /^\s*([<>=!+\-*/]|(and|or)\b)/.test(text.slice(place.end))) return none;
    const found = expressionOf(at);
    if (!found) return none;
    const tokens = place.statement.slice(found.from);
    if (!complete(tokens)) return none;
    let start = tokens.length - 1;
    while (start >= 0 && !/^(and|or|xor|implies|\(|,)$/.test(tokens[start].text)) start--;
    const compared = tokens.slice(start + 1).some(token => COMPARING.test(token.text));
    const last = tokens.at(-1)!;
    const names = chain(tokens, tokens.length - 1, -1);
    const element = names.reduce<KernelElement | undefined>((from, name, i) => (i ? from && members(from, scope.index).get(name) : scope.visible.get(name)), undefined);
    const kind = /^(true|false)$/.test(last.text) ? 'boolean' : expectationOf(element, scope.index, quantities)?.is;
    let offered: string[];
    if (!found.condition) offered = place.word ? [] : CALCULATIONS;
    else if (compared) offered = [...JOINING, ...CALCULATIONS];
    else if (kind === 'boolean') offered = ['==', '!=', ...JOINING];
    else if (kind === 'enumeration' || kind === 'text') offered = ['==', '!='];
    else offered = [...COMPARISONS, ...CALCULATIONS, ...(kind ? [] : JOINING)];
    return {
        candidates: offered.map((sign, i) => ({ name: sign, order: i, item: () => ({ label: sign, detail: SIGNS[sign], kind: 'keyword', insert: `${sign} ` }) })),
        open: found.condition && offered.length > 0,
    };
}

export function afterOperand(at: At, declared: KernelElement | undefined): Found {
    const { statement, end } = at.place;
    const last = statement.at(-1)!;
    const expected = last.kind === 'number' && !/^\s*\[/.test(at.text.slice(end))
        ? expectedAt(statement.slice(0, -1), at.scope, declared, at.quantities) : null;
    const units = expected?.is === 'quantity' ? unitItems(at, expected.quantity, { number: plainName(last) }) : [];
    const more = signs(at);
    return { candidates: [...units, ...more.candidates], open: units.length > 0 || more.open };
}

