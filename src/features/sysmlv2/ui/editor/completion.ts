/** What is predicted at the caret. Everything offered has to be accepted by the kernel at that place. */
import type { KernelElement, KindInfo } from '../../client/types';
import { childrenOf, isDefinition, isPackage } from '../model';
import { commonFor, offeredKinds } from '../offers';
import { ATTRIBUTES, ITEMS, SCALARS, TYPES } from '../typeRules';
import { conforms, generals, importsAll, indexOf, isFeature, members, nameAt, scopeAt, written, type Scope } from './completionScope';
import { enumOf, expectedEnum, valuesOf, type EnumValue } from './enumValues';
import { placeAt, plainName, STEMS, type Place, type Token } from './completionText';
import { languageOf } from './syntax';

export interface CompletionModel { path: string; kinds: KindInfo[]; elements: KernelElement[] /* of all files, incl. used libraries */ }
export interface Completion {
    label: string; detail: string; kind: 'element' | 'keyword' | 'type' | 'feature' | 'package' | 'unit' | 'value';
    /** A value of the enumeration that belongs here. */
    expected?: boolean;
    /** Replaces text[start, end). */
    insert: string; start: number; end: number;
    /** Selection inside `insert` afterwards; absent: the caret goes behind it. */
    select?: [number, number];
}
export interface CompletionList {
    items: Completion[];
    /** Search the library for this and ask again. */
    libraryQuery: string | null;
    /** Open without Ctrl+Space. */
    auto: boolean;
}

const LIMIT = 50;

/** An item before ranking; `name` is what the typed word is matched against. */
interface Candidate {
    name: string;
    order: number;
    item: () => (Omit<Completion, 'start' | 'end'> | null);
}
interface Found { candidates: Candidate[]; libraryQuery?: string; fromLibrary?: (element: KernelElement) => string | null;
    /** Open without a typed word. */
    open?: boolean }

/** 0: starts the name; 1: starts a word inside it or its initials; 2: letters in order; null: no match. */
export function match(word: string, name: string): number | null {
    const typed = word.toLowerCase();
    const lower = name.toLowerCase();
    if (lower.startsWith(typed)) return 0;
    const words = name.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+/g) ?? [];
    if (words.some((_, i) => words.slice(i).join('').toLowerCase().startsWith(typed))
        || words.map(part => part[0]).join('').toLowerCase().startsWith(typed)) return 1;
    let at = 0;
    for (const letter of lower) if (letter === typed[at]) at++;
    return at === typed.length ? 2 : null;
}

/* ---- named elements ---- */

const detailOf = (element: KernelElement) => element['@type'].replace(/(?<=[a-z])(?=[A-Z])/g, ' ');

function named(element: KernelElement, scope: Scope, order: number, kind: Completion['kind'], write = () => nameAt(element, scope)): Candidate {
    return {
        name: element.name ?? element.shortName ?? '', order,
        item: () => {
            const text = write();
            return text ? { label: text, detail: detailOf(element), kind, insert: text } : null;
        },
    };
}
const fixed = (name: string, insert: string, kind: Completion['kind'], detail: string, order: number, label = insert): Candidate =>
    ({ name, order, item: () => ({ label, detail, kind, insert }) });

/** Nearer scopes first; what has to be qualified comes after what is visible. */
const nearness = (element: KernelElement, scope: Scope) => scope.distance.get(element) ?? 1000;

/* ---- typing ---- */

const UNITS: Record<string, string> = {
    mm: 'millimetre', cm: 'centimetre', m: 'metre', km: 'kilometre', g: 'gram', kg: 'kilogram', s: 'second', min: 'minute',
    h: 'hour', A: 'ampere', V: 'volt', W: 'watt', kW: 'kilowatt', N: 'newton', Pa: 'pascal', K: 'kelvin', '°C': 'degree Celsius',
    Hz: 'hertz', rad: 'radian', J: 'joule', kJ: 'kilojoule', 'Ω': 'ohm', F: 'farad', H: 'henry', L: 'litre', C: 'coulomb', 'm/s': 'metre per second',
};

/** The keyword of the statement that says what is declared. */
const statementKeyword = (statement: Token[]) =>
    statement.find(token => token.text in TYPES || token.text === 'ref')?.text;

/** A package of the library that the word could name, a library element in the form it is written here. */
const libraryName = (element: KernelElement, scope: Scope): string | null => {
    const qualified = element.qualifiedName;
    if (!qualified || !element.name) return null;
    const owner = qualified.slice(0, qualified.lastIndexOf('::'));
    const clash = scope.visible.has(element.name);
    return !clash && importsAll(scope, owner) ? written(element.name) : qualified;
};

/** Definitions of the given metaclasses (all without), and the scalar types for attributes. */
function types(scope: Scope, allowed: string[] | undefined, word: string, except?: KernelElement): Found {
    const fits = (type: string) => !allowed || allowed.includes(type);
    const candidates = scope.index.all
        .filter(element => isDefinition(element) && fits(element['@type']) && !(except && conforms(element, except, scope.index)))
        // A definition used inside itself is rarely meant.
        .map(element => named(element, scope, scope.owners.includes(element) ? 2000 : nearness(element, scope), 'type'));
    if (!fits('DataType')) return { candidates };
    const simple = importsAll(scope, 'ScalarValues');
    candidates.push(...SCALARS.map((name, i) => fixed(name, simple && !scope.visible.has(name) ? name : `ScalarValues::${name}`, 'type', 'Data Type', -100 + i)));
    return {
        candidates, libraryQuery: word,
        fromLibrary: element => (ATTRIBUTES.includes(element['@type']) ? libraryName(element, scope) : null),
    };
}

/* ---- features ---- */

const PERFORMED = /^(Action|PerformAction|Calculation|AcceptAction|SendAction|AssignmentAction|IfAction|WhileLoopAction|ForLoopAction|TerminateAction)Usage$|Node$/;
/** What a reference behind this keyword may point at. */
const REFERENCED: Record<string, RegExp> = {
    satisfy: /^(Requirement|Concern|Viewpoint)Usage$/, verify: /^RequirementUsage$/, frame: /^ConcernUsage$/,
    perform: PERFORMED, exhibit: /^(State|ExhibitState)Usage$/, include: /UseCaseUsage$/, render: /^RenderingUsage$/,
    then: /^(Action|State|PerformAction|ExhibitState)Usage$|ActionUsage$|Node$/,
    first: /^(Action|State|PerformAction|ExhibitState)Usage$|ActionUsage$|Node$/,
};
/** What happens has no value to calculate with. */
const NO_VALUE = /^(State|ExhibitState|Transition|Succession)Usage$/;
const CONNECTABLE = /^(Part|Port|Item|Occurrence)Usage$/;
const CONNECTING = /^(connect|to|from|bind|allocate)$/;
const REQUIREMENT_LIKE = /(Requirement|Concern|Viewpoint|Constraint)Usage$/;

/** Features visible at the caret, inner ones first. */
function features(scope: Scope, clause: string | undefined, declared: string | null, calculating = false): Found {
    const only = clause ? REFERENCED[clause] : undefined;
    const itself = (element: KernelElement) => !!declared && element.ownerId === scope.owner?.id && element.name === declared;
    // Requirements and the like are also reached across packages, by their qualified name.
    const reachable = clause && /^(satisfy|verify|frame)$/.test(clause)
        ? scope.index.all.filter(element => element.ownerId && isPackage(scope.index.byId.get(element.ownerId) ?? element)) : [];
    const candidates = [...new Set([...scope.visible.values(), ...reachable])]
        .filter(element => !element.isLibrary && isFeature(element) && !itself(element) && !scope.owners.includes(element)
            && (!only || only.test(element['@type'])) && !(calculating && NO_VALUE.test(element['@type'])))
        .map(element => {
            const second = (clause === 'by' || CONNECTING.test(clause ?? '')) && !CONNECTABLE.test(element['@type']);
            return named(element, scope, nearness(element, scope) + (second ? 500 : 0) + (REQUIREMENT_LIKE.test(element['@type']) && !only ? 700 : 0), 'feature');
        });
    return { candidates };
}

/** Signs whose operands are values, whatever the statement refers to before them. */
const CALCULATING = /^(:=|[=!]==?|[<>]=?|[-+*/])$/;
/** Behind these an expression is written, in which any value can be meant. */
const VALUED = new Set(['=', ':=', '==', '!=', '===', '!==', 'default', '?', 'else', '(', ',', 'if', 'while', 'until', 'and', 'or', 'not', 'xor', 'implies']);

/** The values of the enumerations: those that belong here first, all others once a word asks for them. */
function enumValues(scope: Scope, place: Place, expected: KernelElement | null): Found {
    const offered = (values: EnumValue[], order: number, fits: boolean): Candidate[] => values.map(({ insert, list }, i) => ({
        name: insert, order: order + i,
        item: () => ({ label: insert, detail: `Value of ${list}`, kind: 'value', insert, ...(fits ? { expected: true } : {}) }),
    }));
    const fitting = expected ? offered(valuesOf(expected, scope), -5000, true) : [];
    const others = place.word ? scope.index.all.filter(element => element['@type'] === 'EnumerationDefinition' && element !== expected)
        .flatMap(list => offered(valuesOf(list, scope), 3000, false)) : [];
    return { candidates: [...fitting, ...others], open: fitting.length > 0 };
}

/** `a.`, `A::`: the members of what the chain before names. */
function memberList(scope: Scope, statement: Token[], word: string, clause: string | undefined, asType: string[] | undefined | null): Found {
    const chain: Token[] = [];
    let at = statement.length - 1;
    while (at >= 0 && (statement[at].text === '.' || statement[at].text === '::')) {
        let name = at - 1;
        // `a[1].b`
        for (let open = 0; name >= 0 && (statement[name].text === ']' || open > 0); name--) open += statement[name].text === ']' ? 1 : statement[name].text === '[' ? -1 : 0;
        if (name < 0 || !/^(name|quoted)$/.test(statement[name].kind)) return { candidates: [] };
        chain.unshift(statement[name], statement[at]);
        at = name - 1;
    }
    let element = scope.visible.get(plainName(chain[0]));
    for (let i = 2; element && i < chain.length; i += 2) element = members(element, scope.index, scope.owners.includes(element)).get(plainName(chain[i]));
    const separator = chain[chain.length - 1].text;
    if (!element) {
        if (separator !== '::') return { candidates: [] };
        const path = chain.filter((_, i) => i % 2 === 0).map(plainName).join('::');
        if (path === 'ScalarValues' && asType !== null) return { candidates: SCALARS.map((name, i) => fixed(name, name, 'type', 'Data Type', i)) };
        // ISQ passes on the members of its parts (ISQBase, ISQMechanics, …).
        const within = path === 'ISQ' ? /^ISQ\w*::/ : null;
        const writes = (found: KernelElement) => (found.name && (found.qualifiedName?.startsWith(`${path}::`) || within?.test(found.qualifiedName ?? ''))
            && (asType === null || ATTRIBUTES.includes(found['@type'])) ? written(found.name) : null);
        return { candidates: [], libraryQuery: word || chain[chain.length - 2].text, fromLibrary: writes };
    }
    const inside = separator === '::' && scope.owners.includes(element);
    const imported = statement.some(token => token.text === 'import');
    const candidates = [...new Set(members(element, scope.index, inside).values())]
        .filter(item => {
            if (imported) return true;
            if (asType !== null) return isPackage(item) || isDefinition(item) && (!asType || asType.includes(item['@type']));
            if (separator === '.') return isFeature(item);
            return clause && REFERENCED[clause] ? isPackage(item) || REFERENCED[clause].test(item['@type']) : isFeature(item) || isPackage(item);
        })
        // A package where a type is written is only a step on the way; offered when it holds a fitting one.
        .filter(item => asType === null || imported || !isPackage(item)
            || [...members(item, scope.index).values()].some(inner => isDefinition(inner) && (!asType || asType.includes(inner['@type']))))
        .map((item, i) => {
            const name = item.name ?? item.shortName!;
            // The ends of a connection are mostly ports and parts.
            const later = clause && CONNECTING.test(clause) && !CONNECTABLE.test(item['@type']) ? 1000 : 0;
            const list = item['@type'] === 'EnumerationUsage' ? enumOf(item, scope.index) : null;
            if (list && list.id === item.ownerId) return fixed(name, written(name), 'value', `Value of ${list.name}`, later + i);
            return named(item, scope, later + i, isPackage(item) ? 'package' : isDefinition(item) ? 'type' : 'feature', () => written(name));
        });
    return { candidates };
}

/** Inherited features the owner has not redefined yet. */
function redefinitions(scope: Scope, keyword: string | undefined): Found {
    const { owner, index } = scope;
    if (!owner) return { candidates: [] };
    const own = childrenOf(owner, index.byId);
    const taken = new Set(own.flatMap(child => [child.declaredName, ...child.redefines.map(ref => ref.name.split(/::|\./).pop())]));
    const inherited = new Map(generals(owner, index).flatMap(general => [...members(general, index)]));
    const stem = keyword && keyword !== 'ref' ? STEMS[keyword] : undefined;
    const candidates = [...new Set(inherited.values())]
        .filter(element => isFeature(element) && element.name && !taken.has(element.name)
            && (!stem || element['@type'] === `${stem}Usage`))
        .map((element, i) => named(element, scope, i, 'feature', () => written(element.name!)));
    return { candidates };
}

/** `:>`, `specializes`, `subsets`. */
function specializations(scope: Scope, place: Place, declared: string | null): Found {
    const keyword = statementKeyword(place.statement);
    const definition = place.statement.findIndex(token => token.text === 'def');
    const itself = childrenOf(scope.owner ?? ({ childIds: scope.index.roots.map(item => item.id) } as KernelElement), scope.index.byId)
        .find(child => child.name === declared);
    if (definition >= 0) {
        const stem = keyword === 'case' && place.statement[definition - 2]?.text === 'use' ? 'UseCase' : STEMS[keyword ?? ''];
        return types(scope, [`${stem ?? 'Occurrence'}Definition`], place.word, itself);
    }
    const stem = keyword ? STEMS[keyword] : undefined;
    const inherited = scope.owner ? generals(scope.owner, scope.index).flatMap(general => [...members(general, scope.index).values()]) : [];
    const candidates = [...new Set([...scope.visible.values(), ...inherited])]
        .filter(element => isFeature(element) && element !== itself && !scope.owners.includes(element) && (!stem || element['@type'] === `${stem}Usage`))
        .map(element => named(element, scope, nearness(element, scope), 'feature'));
    return { candidates };
}

/** Packages to import or expose. */
function packages(scope: Scope, word: string, before: string): Found {
    const imported = scope.imports.map(item => item.path.join('::'));
    const recursive = before.startsWith('::') ? '' : '::*';
    const candidates = scope.index.all
        .filter(element => isPackage(element) && element.name && !scope.owners.includes(element))
        .map(element => {
            const candidate = named(element, scope, nearness(element, scope), 'package');
            const item = candidate.item;
            return { ...candidate, item: () => { const found = item(); return found && { ...found, insert: found.insert + recursive }; } };
        });
    candidates.push(...['ScalarValues', 'ISQ', 'SI'].filter(name => !imported.includes(name))
        .map((name, i) => fixed(name, name + recursive, 'package', 'Library Package', 5000 + i, name)));
    return { candidates, libraryQuery: word, fromLibrary: element => (/Package$/.test(element['@type']) && element.name ? written(element.name) : null) };
}

function units(scope: Scope): Found {
    const simple = importsAll(scope, 'SI');
    return {
        candidates: Object.entries(UNITS).map(([unit, detail], i) =>
            fixed(unit, simple && !scope.visible.has(unit) ? written(unit) : `SI::${written(unit)}`, 'unit', detail, i, unit)),
    };
}

/* ---- kinds at the start of a statement ---- */

const PLACEHOLDER = /\{(name|source|target)\}/g;

function kindItem(kind: KindInfo, indent: string, modified: boolean): Omit<Completion, 'start' | 'end'> {
    const block = kind.isDefinition || /Package$/.test(kind.metaclass);
    let template = kind.template!;
    if (modified) template = template.replace(/^private /, '');
    const first = template.includes('{name}') ? 'name' : /\{(source|target)\}/.exec(template)?.[1];
    let select: [number, number] | undefined;
    let insert = template.replace(PLACEHOLDER, (placeholder: string, what: string, at: number) => {
        const text = what === 'name' && block ? 'Name' : what;
        if (what === first && !select) {
            // Placeholders before this one are shorter once filled.
            const shift = (template.slice(0, at).match(PLACEHOLDER)?.length ?? 0) * 2;
            select = [at - shift, at - shift + text.length];
        }
        return text;
    });
    if (block) insert = `${insert.replace(/;$| \{ \}$/, '')} {\n${indent}\t\n${indent}}`;
    return { label: kind.keyword, detail: kind.label, kind: 'element', insert, select };
}

/** Kinds the kernel only understands inside certain owners although the catalogue does not say so. */
const ONLY_IN: Record<string, RegExp> = {
    verify: /^(Requirement|VerificationCase)/, expose: /^View/,
};

/** Constraint and calculation bodies take a result expression as well as members. */
const inExpression = (owner: KernelElement | null) => /^(Constraint|AssertConstraint|Calculation)/.test(owner?.['@type'] ?? '');
const PLAIN = /^[a-z ]+ \{name\};$/;
const NOT_PLAIN = /^(fork|join|decide|merge|entry|exit|do|return|subject|actor|objective|stakeholder|frame|render)\b/;

/** Words that may stand before the kind keyword. */
const MODIFIERS = new Set(['abstract', 'in', 'out', 'inout', 'private', 'public', 'protected', 'derived', 'constant', 'variation', 'variant', 'individual', 'end', 'ref', 'then']);

function statementStart(scope: Scope, place: Place, model: CompletionModel, text: string): Candidate[] {
    const { owner } = scope;
    const modifiers = place.statement.map(token => token.text);
    const indent = /^[\t ]*/.exec(text.slice(text.lastIndexOf('\n', place.start - 1) + 1))![0];
    const common = commonFor(owner);
    const visibility = modifiers.every(word => /^(private|public|protected)$/.test(word));
    const usagesOnly = modifiers.some(word => /^(in|out|inout|ref|end)$/.test(word));
    const offered = offeredKinds(owner, model.kinds, model.path).filter(kind => kind.template
        && !(kind.kind in ONLY_IN && !ONLY_IN[kind.kind].test(owner?.['@type'] ?? '')));
    // Behind a modifier only plain declarations are safe; behind a visibility also packages and imports.
    const kinds = !modifiers.length ? offered.filter(kind => !inExpression(owner) || common.includes(kind.kind))
        : offered.filter(kind => (PLAIN.test(kind.template!) && !NOT_PLAIN.test(kind.keyword) && !(usagesOnly && kind.isDefinition))
            || visibility && /^(private import|package) /.test(kind.template!));
    const candidates: Candidate[] = kinds.map((kind, i) => {
        const at = common.indexOf(kind.kind);
        return { name: kind.keyword, order: at >= 0 ? at : common.length + i, item: () => kindItem(kind, indent, modifiers.length > 0) };
    });
    if (modifiers.length || inExpression(owner)) return candidates;
    const keywords = ['abstract', ...(owner && /^(Action|Calculation|Constraint|Port)(Definition|Usage)$/.test(owner['@type']) ? ['in', 'out', 'inout'] : [])];
    if (owner && redefinitions(scope, undefined).candidates.length) keywords.push(':>>');
    candidates.push(...keywords.map((word, i) => fixed(word, `${word} `, 'keyword', 'Keyword', 900 + i, word)));
    return candidates;
}

/* ---- what the place asks for ---- */

/** Behind these a new name is written, so nothing is predicted. */
const DECLARING = new Set([...Object.keys(STEMS), 'def', 'package', 'subject', 'actor', 'stakeholder', 'objective', 'return', 'alias',
    'comment', 'doc', 'rep', 'message', 'succession', 'transition', 'fork', 'join', 'decide', 'merge', 'snapshot', 'timeslice']);
const REFERENCING = new Set(['by', 'connect', 'to', 'from', 'first', 'then', 'satisfy', 'verify', 'frame', 'perform', 'exhibit', 'include',
    'bind', 'allocate', 'render', 'entry', 'do', 'exit', 'send', 'assign', 'via', 'if', 'while', 'until', 'and', 'or', 'not', 'xor', 'implies',
    'default', '?', 'else', '=', ':=', '===', '!==', '==', '!=', '<', '>', '<=', '>=', '+', '-', '*', '/', '(', ',']);
/** With nothing typed, the list opens by itself behind these. */
const OPENING = new Set([':', '~', ':>', ':>>', '.', '::', '[', 'specializes', 'subsets', 'redefines', 'import', 'expose', 'by', 'satisfy', 'verify', 'connect', 'to', 'first', 'then']);
const OPERATORS = [':', ':>', ':>>', 'specializes', 'subsets', 'redefines', '=', ':=', '(', 'connect', 'to', 'from'];

/** What stands before a comma decides what follows it. */
function beforeComma(statement: Token[]): string {
    let depth = 0;
    for (let i = statement.length - 1; i >= 0; i--) {
        const { text } = statement[i];
        if (text === ')') depth++;
        else if (text === '(') { if (depth-- === 0) return text; }
        else if (depth === 0 && OPERATORS.includes(text)) return text;
    }
    return ',';
}

function declaredName(statement: Token[]): string | null {
    const at = statement.findIndex(token => token.text in STEMS || token.text === 'def');
    let next = at + 1;
    if (statement[next]?.text === 'def') next++;
    if (statement[next]?.text === '<') next += 3;
    return at >= 0 && /^(name|quoted)$/.test(statement[next]?.kind ?? '') ? plainName(statement[next]) : null;
}

/** The candidates for the place; null where a new name is written or nothing can be said. */
function offers(scope: Scope, place: Place, model: CompletionModel, text: string): Found | null {
    const { statement, word } = place;
    const last = statement.at(-1)?.text;
    if (statement.every(token => MODIFIERS.has(token.text))) {
        const kinds = statementStart(scope, place, model, text);
        if (last === 'then') return { candidates: [...features(scope, 'then', null).candidates, ...kinds] };
        if (!statement.length && inExpression(scope.owner)) {
            const first = [...features(scope, undefined, null).candidates, ...enumValues(scope, place, null).candidates].map(candidate => ({ ...candidate, order: candidate.order - 2000 }));
            return { candidates: [...first, ...kinds] };
        }
        return { candidates: kinds };
    }
    if (last === undefined) return null;
    const keyword = statementKeyword(statement);
    const declared = declaredName(statement);
    /** The last word that says what a reference here is. */
    const clause = [...statement].reverse().find(token => token.text in REFERENCED || token.text === 'by' || CONNECTING.test(token.text))?.text;
    const operator = last === ',' ? beforeComma(statement) : last;
    const typing = operator === ':' || operator === '~' && statement.at(-2)?.text === ':'
        || (operator === 'by' && /^(defined|typed)$/.test(statement.at(-2)?.text ?? ''));
    const allowed = operator === '~' || statement.at(-2)?.text === '~' ? ['PortDefinition'] : TYPES[keyword ?? ''];
    if (operator === '.' || operator === '::') {
        const chainStart = statement.map(token => token.text).lastIndexOf(':');
        const isType = chainStart >= 0 && statement.slice(chainStart + 1).every(token => /^(~|::|,)$/.test(token.text) || /^(name|quoted)$/.test(token.kind));
        const specialized = statement.some(token => token.text === 'def') && statement.some(token => token.text === ':>' || token.text === 'specializes');
        return memberList(scope, statement, word, clause, isType ? allowed : specialized ? undefined : null);
    }
    if (typing) return types(scope, allowed, word);
    if (operator === ':>' || operator === 'specializes' || operator === 'subsets') return specializations(scope, place, declared);
    if (operator === ':>>' || operator === 'redefines') return redefinitions(scope, keyword);
    if (operator === '[') {
        const value = statement.at(-2);
        return value && (value.kind === 'number' || value.text === ')') ? units(scope) : null;
    }
    if (operator === 'import' || operator === 'expose' || operator === 'all' && statement.at(-2)?.text === 'import') {
        return packages(scope, word, text.slice(place.end));
    }
    if (operator === 'of') return types(scope, ITEMS.concat(ATTRIBUTES), word);
    if (operator === 'accept') return types(scope, ITEMS.concat(ATTRIBUTES), word);
    // `requirement <'R-9'> m`: the brackets of a short name are no comparison.
    if ((last === '<' || last === '>') && statement.some(token => token.text === '<')
        && DECLARING.has(statement[statement.findIndex(token => token.text === '<') - 1]?.text)) return null;
    if (!REFERENCING.has(operator) || DECLARING.has(operator)) return null;
    // `else` also begins the other way of an action.
    if (operator === 'else' && !statement.some(token => token.text === '?')) return null;
    const calculating = CALCULATING.test(operator);
    const named = features(scope, /^[a-z]+$/.test(operator) ? operator : calculating ? undefined : clause, declared, calculating);
    if (!VALUED.has(operator)) return named;
    const values = enumValues(scope, place, expectedEnum(statement, scope, declared ? scope.visible.get(declared) : undefined));
    return { candidates: [...values.candidates, ...named.candidates], open: values.open };
}

export function completionsAt(text: string, caret: number, model: CompletionModel, library?: KernelElement[]): CompletionList {
    const none: CompletionList = { items: [], libraryQuery: null, auto: false };
    const place = placeAt(text, caret, languageOf(model.path));
    if (!place) return none;
    const scope = scopeAt(model.path, place.frames, place.imports, indexOf(model.elements));
    const found = offers(scope, place, model, text);
    if (!found) return none;
    const { word, start, end, statement } = place;
    const atStart = statement.every(token => MODIFIERS.has(token.text));
    const candidates = [...found.candidates];
    if (found.fromLibrary) {
        for (const element of library ?? []) {
            const insert = found.fromLibrary(element);
            if (insert) candidates.push(fixed(element.name!, insert, /Package$/.test(element['@type']) ? 'package' : 'type', element.qualifiedName ?? '', 6000));
        }
    }
    // Keywords match by their words only; after a modifier only by their start, as a name may be meant.
    const limit = atStart ? (statement.length && statement.at(-1)!.text !== 'then' ? 0 : 1) : 2;
    const ranked = candidates
        .map((candidate, i) => ({ candidate, i, score: word ? match(word, candidate.name) : 0 }))
        .filter(entry => entry.score !== null && entry.score <= limit)
        .sort((a, b) => a.score! - b.score! || a.candidate.order - b.candidate.order || a.i - b.i);
    const items: Completion[] = [];
    const seen = new Set<string>();
    for (const { candidate } of ranked) {
        const item = candidate.item();
        if (!item || seen.has(item.insert)) continue;
        seen.add(item.insert);
        // Of an enumeration that belongs here no value is left out.
        if (items.length >= LIMIT && !item.expected) break;
        items.push({ ...item, start, end });
    }
    if (items.length === 1 && word && items[0].label === word && items[0].kind !== 'element') items.pop();
    const last = statement.at(-1)?.text ?? '';
    return {
        items,
        libraryQuery: !library && found.libraryQuery ? found.libraryQuery : null,
        auto: word !== '' || place.sameLine && (!!found.open || OPENING.has(last === ',' ? beforeComma(statement) : last)),
    };
}
