/** What is predicted at the caret. Everything offered has to be accepted by the kernel at that place. */
import type { KernelElement, KindInfo, Quantity } from '../../client/types';
import { childrenOf, isDefinition, isPackage } from '../model';
import { commonFor, offeredKinds } from '../offers';
import { ATTRIBUTES, ITEMS, SCALARS, TYPES } from '../typeRules';
import { conforms, generals, importsAll, indexOf, isFeature, members, scopeAt, written, type Scope } from './completionScope';
import { enumOf, find } from './enumValues';
import { placeAt, plainName, STEMS, type Place, type Token } from './completionText';
import { CONNECTABLE, CONNECTING, features, fixed, named, nearness, REFERENCED, type Candidate, type Found } from './candidates';
import { chain, COMPARING, expectedAt } from './expected';
import { byAfter, conditionHead, definitionsOf, leftOpen, meeting, satisfiers, subjectTypes } from './loop';
import { afterOperand, bracketUnits, isCondition, isOperand, quantityTypes, valueOffers, type At } from './valueOffers';
import { languageOf } from './syntax';

export interface CompletionModel { path: string; kinds: KindInfo[]; elements: KernelElement[] /* of all files, incl. used libraries */; quantities?: Quantity[] }
export interface Completion {
    label: string; detail: string; kind: 'element' | 'keyword' | 'type' | 'feature' | 'package' | 'unit' | 'value';
    /** Fits what belongs here. */
    expected?: boolean;
    /** The enumeration or quantity of a value or unit. */
    of?: string;
    /** Replaces text[start, end). */
    insert: string; start: number; end: number;
    /** Selection inside `insert` afterwards; absent: the caret goes behind it. */
    select?: [number, number];
    /** Placeholders inside `insert` that are chosen one after the other; the first is the selection. */
    places?: [number, number][];
    /** Predictions are wanted again at once. */
    again?: boolean;
}
export interface CompletionList {
    items: Completion[];
    /** Search the library for this and ask again. */
    libraryQuery: string | null;
    /** Open without Ctrl+Space. */
    auto: boolean;
}

const LIMIT = 50;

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
function types(at: At, allowed: string[] | undefined, except?: KernelElement): Found {
    const { scope } = at;
    const { word } = at.place;
    const fits = (type: string) => !allowed || allowed.includes(type);
    const candidates = scope.index.all
        .filter(element => isDefinition(element) && fits(element['@type']) && !(except && conforms(element, except, scope.index)))
        // A definition used inside itself is rarely meant.
        .map(element => named(element, scope, scope.owners.includes(element) ? 2000 : nearness(element, scope), 'type'));
    if (!fits('DataType')) return { candidates };
    const simple = importsAll(scope, 'ScalarValues');
    candidates.push(...SCALARS.map((name, i) => fixed(name, simple && !scope.visible.has(name) ? name : `ScalarValues::${name}`, 'type', 'Data Type', -100 + i)));
    const quantities = allowed?.includes('AttributeDefinition') ? at.quantities : [];
    if (quantities.length) candidates.push(...quantityTypes(at));
    const listed = new Set(quantities.map(item => item.id));
    return {
        candidates, libraryQuery: word,
        fromLibrary: element => (ATTRIBUTES.includes(element['@type']) && !listed.has(element.id) ? libraryName(element, scope) : null),
    };
}

/* ---- features ---- */

/** Signs whose operands are values, whatever the statement refers to before them. */
const CALCULATING = /^(:=|[=!]==?|[<>]=?|[-+*/])$/;
/** Behind these an expression is written, in which any value can be meant. */
const VALUED = new Set(['=', ':=', '==', '!=', '===', '!==', 'default', '?', 'else', '(', ',', 'if', 'while', 'until', 'and', 'or', 'not', 'xor', 'implies']);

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
function specializations(at: At, declared: string | null): Found {
    const { scope, place } = at;
    const keyword = statementKeyword(place.statement);
    const definition = place.statement.findIndex(token => token.text === 'def');
    const itself = childrenOf(scope.owner ?? ({ childIds: scope.index.roots.map(item => item.id) } as KernelElement), scope.index.byId)
        .find(child => child.name === declared);
    if (definition >= 0) {
        const stem = keyword === 'case' && place.statement[definition - 2]?.text === 'use' ? 'UseCase' : STEMS[keyword ?? ''];
        return types(at, [`${stem ?? 'Occurrence'}Definition`], itself);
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

/** The template where the kind's own would have to be typed over: what is chosen or written stands open. */
function templateOf(kind: KindInfo, owner: KernelElement | null): string {
    if (/^(assert|assume|require)-constraint$/.test(kind.kind)) return `${kind.keyword} {  }`;
    if (kind.kind !== 'objective') return kind.template!;
    return /^VerificationCase/.test(owner?.['@type'] ?? '') ? 'objective { verify {target}; }' : 'objective {  }';
}

function kindItem(kind: KindInfo, indent: string, modified: boolean, owner: KernelElement | null): Omit<Completion, 'start' | 'end'> {
    const block = kind.isDefinition || /Package$/.test(kind.metaclass);
    let template = templateOf(kind, owner);
    if (modified) template = template.replace(/^private /, '');
    const named = template.includes('{name}');
    let select: [number, number] | undefined;
    const places: [number, number][] = [];
    let filled = 0;
    let insert = template.replace(PLACEHOLDER, (_placeholder: string, what: string, at: number) => {
        const text = what === 'name' && block ? 'Name' : what;
        // Placeholders before this one are shorter once filled.
        const from = at - 2 * filled++;
        const range: [number, number] = [from, from + text.length];
        // Where there is a name, it is typed first and the ends stay as words to type over.
        if (named ? what === 'name' : what !== 'name') {
            select ??= range;
            if (!named) places.push(range);
        }
        return text;
    });
    const inside = insert.indexOf('{  }');
    if (inside >= 0) select = [inside + 2, inside + 2];
    if (block) insert = `${insert.replace(/;$| \{ \}$/, '')} {\n${indent}\t\n${indent}}`;
    return { label: kind.keyword, detail: kind.label, kind: 'element', insert, select, ...(places.length ? { places } : {}), ...(places.length || inside >= 0 ? { again: true } : {}) };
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
        return { name: kind.keyword, order: at >= 0 ? at : common.length + i, item: () => kindItem(kind, indent, modifiers.length > 0, owner) };
    });
    if (modifiers.length || inExpression(owner)) return candidates;
    candidates.push(...leftOpen(scope));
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

/** Behind a new name of one of these its type is what comes next. */
const TYPED_AFTER_NAME = new Set(['subject', 'actor', 'stakeholder', 'requirement', 'concern', 'verification', 'objective']);

function typeOfNewName(at: At): Found | null {
    const { statement, word, start, end } = at.place;
    const rest = statement.slice(statement.findIndex(token => !MODIFIERS.has(token.text)));
    const [keyword, open] = rest.map(token => token.text);
    const name = rest.length === 2 ? rest[1] : rest.length === 5 && open === '<' ? rest[4] : undefined;
    if (!TYPED_AFTER_NAME.has(keyword) || !name || !/^(name|quoted)$/.test(name.kind)) return null;
    if (word || !/\s/.test(at.text[start - 1] ?? '') || /^\s*(:|=)/.test(at.text.slice(end))) return null;
    const candidates = types(at, TYPES[keyword]).candidates.map(candidate => ({
        ...candidate,
        item: () => { const item = candidate.item(); return item && { ...item, label: `: ${item.label}`, insert: `: ${item.insert}` }; },
    }));
    return { candidates, open: true };
}

/** The candidates for the place; null where a new name is written or nothing can be said. */
function offers(scope: Scope, place: Place, model: CompletionModel, text: string): Found | null {
    const { statement, word } = place;
    const quantities = model.quantities ?? [];
    const at: At = { scope, place, quantities, text };
    const last = statement.at(-1)?.text;
    if (statement.every(token => MODIFIERS.has(token.text))) {
        const kinds = statementStart(scope, place, model, text);
        if (last === 'then') return { candidates: [...features(scope, 'then', null).candidates, ...kinds] };
        if (!statement.length && inExpression(scope.owner)) {
            const condition = isCondition(scope.owner);
            const first = [...features(scope, undefined, null).candidates, ...valueOffers(at, null, null, condition).candidates]
                .map(candidate => ({ ...candidate, order: candidate.order - 2000 }));
            // Opens behind the brace only once a space is there: Enter right behind it stays a line break.
            return { candidates: [...first, ...kinds], open: condition && /\{[ \t]+$/.test(text.slice(0, place.start)) };
        }
        return { candidates: kinds };
    }
    if (last === undefined) return null;
    const loop = conditionHead(scope, statement) ?? byAfter(statement, text.slice(0, place.start), text.slice(place.end)) ?? typeOfNewName(at);
    if (loop) return loop;
    // `subject s =`: who the case is about.
    if (statement[0].text === 'subject' && last === '=') {
        const redefined = find(chain(statement, statement.findIndex(token => token.text === ':>>') + 1, 1), scope);
        const typed = statement.some(token => token.text === ':>>') && redefined ? definitionsOf(redefined, scope.index) : [];
        return meeting(scope, typed.length ? typed : subjectTypes(scope.owner ?? undefined, scope.index));
    }
    const keyword = statementKeyword(statement);
    const declared = declaredName(statement);
    const feature = declared ? scope.visible.get(declared) : undefined;
    if (isOperand(statement.at(-1)!)) return afterOperand(at, feature);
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
    if (typing) return types(at, allowed);
    if (operator === 'by' && statement[0].text === 'satisfy') return satisfiers(scope, statement);
    if (operator === ':>' || operator === 'specializes' || operator === 'subsets') return specializations(at, declared);
    if (operator === ':>>' || operator === 'redefines') return redefinitions(scope, keyword);
    if (operator === '[') {
        const value = statement.at(-2);
        if (!value || value.kind !== 'number' && value.text !== ')') return null;
        const expected = expectedAt(statement.slice(0, -2), scope, feature, quantities);
        return expected ? bracketUnits(at, expected, units(scope).candidates) : units(scope);
    }
    if (operator === 'import' || operator === 'expose' || operator === 'all' && statement.at(-2)?.text === 'import') {
        return packages(scope, word, text.slice(place.end));
    }
    if (operator === 'of') return types(at, ITEMS.concat(ATTRIBUTES));
    if (operator === 'accept') return types(at, ITEMS.concat(ATTRIBUTES));
    // `requirement <'R-9'> m`: the brackets of a short name are no comparison.
    if ((last === '<' || last === '>') && statement.some(token => token.text === '<')
        && DECLARING.has(statement[statement.findIndex(token => token.text === '<') - 1]?.text)) return null;
    if (!REFERENCING.has(operator) || DECLARING.has(operator)) return null;
    // `else` also begins the other way of an action.
    if (operator === 'else' && !statement.some(token => token.text === '?')) return null;
    const calculating = CALCULATING.test(operator);
    const referred = features(scope, /^[a-z]+$/.test(operator) ? operator : calculating ? undefined : clause, declared, calculating);
    if (!VALUED.has(operator) && !calculating) return referred;
    const condition = operator === 'if' || isCondition(scope.owner) && !statement.some(token => /^(=|:=)$/.test(token.text));
    const values = valueOffers(at, expectedAt(statement, scope, feature, quantities), declared, condition);
    // Behind a sign of a condition the next operand is asked for.
    const joined = condition && (COMPARING.test(operator) || /^(and|or)$/.test(operator)) && /\s/.test(text[place.start - 1] ?? '');
    return { candidates: [...values.candidates, ...referred.candidates], open: values.open || joined };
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
        .filter(entry => entry.score !== null && entry.score <= Math.min(limit, entry.candidate.loose ?? limit))
        .sort((a, b) => a.score! - b.score! || a.candidate.order - b.candidate.order || a.i - b.i);
    const items: Completion[] = [];
    const seen = new Set<string>();
    for (const { candidate } of ranked) {
        const item = candidate.item();
        if (!item || seen.has(item.insert)) continue;
        seen.add(item.insert);
        // Of what belongs here nothing is left out.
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
