/** What the text says around the caret: the word being typed, its statement and the blocks it is in. */
import { tokenize, type SyntaxToken } from './syntax';

/** A block that is open at the caret, described by what stands before its `{`. */
export interface Frame {
    /** Metaclass the header declares. */
    type: string;
    name: string | null;
    /** For a nameless redefinition, the redefined name. */
    redefined: string | null;
    start: number;
    imports: ImportedPath[];
}
export interface ImportedPath { path: string[]; all: boolean }

export interface Token extends SyntaxToken { text: string }

export interface Place {
    /** The word being typed (may be empty) and what an accepted item replaces. */
    word: string;
    start: number;
    end: number;
    /** Tokens of the statement before the word, comments left out. */
    statement: Token[];
    /** Outermost first. */
    frames: Frame[];
    /** Imports written at the top level of the file. */
    imports: ImportedPath[];
    /** Whether the last token and the word are on the same line. */
    sameLine: boolean;
}

/** Keyword stems of `kw def` / `kw` pairs. */
export const STEMS: Record<string, string> = {
    attribute: 'Attribute', enum: 'Enumeration', occurrence: 'Occurrence', item: 'Item', part: 'Part', port: 'Port',
    connection: 'Connection', interface: 'Interface', allocation: 'Allocation', flow: 'Flow', action: 'Action', state: 'State',
    calc: 'Calculation', constraint: 'Constraint', requirement: 'Requirement', concern: 'Concern', case: 'Case',
    analysis: 'AnalysisCase', verification: 'VerificationCase', view: 'View', viewpoint: 'Viewpoint', rendering: 'Rendering',
    metadata: 'Metadata',
};

/** Keywords that decide the metaclass of a usage on their own. */
const LEADING: Record<string, string> = {
    satisfy: 'SatisfyRequirementUsage', assert: 'AssertConstraintUsage', perform: 'PerformActionUsage', exhibit: 'ExhibitStateUsage',
    include: 'IncludeUseCaseUsage', subject: 'ReferenceUsage', actor: 'PartUsage', stakeholder: 'PartUsage',
    objective: 'RequirementUsage', assume: 'ConstraintUsage', require: 'ConstraintUsage', frame: 'ConcernUsage',
    verify: 'RequirementUsage', render: 'RenderingUsage', entry: 'ActionUsage', do: 'ActionUsage', exit: 'ActionUsage',
    transition: 'TransitionUsage', connect: 'ConnectionUsage', if: 'IfActionUsage', while: 'WhileLoopActionUsage',
    loop: 'WhileLoopActionUsage', for: 'ForLoopActionUsage', else: 'ActionUsage',
};

export const plainName = (token: Token) => (token.kind === 'quoted' ? token.text.slice(1, -1).replace(/\\(.)/g, '$1') : token.text);
const isName = (token: Token | undefined) => token?.kind === 'name' || token?.kind === 'quoted';

function frameOf(header: Token[], start: number): Frame {
    let type = 'ReferenceUsage';
    let at = header.findIndex(token => token.text === 'package' || token.text in LEADING || token.text in STEMS);
    const keyword = header[at]?.text;
    if (keyword === 'package') type = header.some(token => token.text === 'library') ? 'LibraryPackage' : 'Package';
    else if (keyword !== undefined && keyword in LEADING) {
        type = LEADING[keyword];
        // `assert constraint c`, `perform action a`: the name follows the second keyword.
        if (header[at + 1]?.text in STEMS) at++;
    } else if (keyword !== undefined) {
        const useCase = keyword === 'case' && header[at - 1]?.text === 'use';
        type = `${useCase ? 'UseCase' : STEMS[keyword]}${header[at + 1]?.text === 'def' ? 'Definition' : 'Usage'}`;
        if (header[at + 1]?.text === 'def') at++;
    }
    let next = at + 1;
    if (header[next]?.text === '<') next += 3;
    const redefines = header.findIndex(token => token.text === ':>>' || token.text === 'redefines');
    const name = isName(header[next]) ? plainName(header[next]) : null;
    return { type, name, redefined: !name && redefines >= 0 && header[redefines + 1] ? plainName(header[redefines + 1]) : null, start, imports: [] };
}

function importOf(header: Token[]): ImportedPath | null {
    const at = header.findIndex(token => token.text === 'import');
    if (at < 0) return null;
    const rest = header.slice(at + 1);
    return { path: rest.filter(isName).map(plainName), all: rest.some(token => token.text === '*' || token.text === '**') };
}

/** Null where nothing is typed by choosing: in a comment, a string or a number. Behind a number a unit may follow. */
export function placeAt(text: string, caret: number, language: 'sysml' | 'kerml'): Place | null {
    const tokens: Token[] = tokenize(text, language).map(token => ({ ...token, text: text.slice(token.start, token.end) }));
    let start = caret;
    let end = caret;
    let word = '';
    const touched = tokens.find(token => token.start < caret && caret <= token.end);
    if (touched) {
        const { kind } = touched;
        const inside = caret < touched.end;
        if (kind === 'number' && inside) return null;
        if (kind === 'comment' && (inside || touched.text.startsWith('//') && !touched.text.startsWith('//*'))) return null;
        if (kind === 'string' && inside) return null;
        if (kind === 'invalid' && /^(\/\*|\/\/\*|")/.test(touched.text)) return null;
        if (kind === 'name' || kind === 'keyword' || kind === 'quoted' && inside) {
            ({ start, end } = touched);
            word = kind === 'quoted' ? text.slice(start + 1, caret) : text.slice(start, caret);
        } else if (kind === 'invalid' && touched.text.startsWith('\'')) {
            start = touched.start;
            word = text.slice(start + 1, caret);
        }
    }
    const root: ImportedPath[] = [];
    const stack: Frame[] = [];
    let header: Token[] = [];
    let place: Omit<Place, 'imports'> | null = null;
    let previous: Token | null = null;
    const snapshot = () => {
        const sameLine = !previous || !text.slice(previous.end, start).includes('\n');
        place = { word, start, end, statement: [...header], frames: [...stack], sameLine };
    };
    const endStatement = () => {
        const imported = importOf(header);
        if (imported) (stack.at(-1)?.imports ?? root).push(imported);
        header = [];
    };
    for (const token of tokens) {
        if (!place && token.start >= start) snapshot();
        if (token.kind === 'comment') {
            // A documentation body ends its member without `;`.
            if (token.text.startsWith('/*') && header.some(item => /^(doc|comment|rep|language|locale)$/.test(item.text))) header = [];
            continue;
        }
        if (token.text === '{') {
            const frame = frameOf(header, header[0]?.start ?? token.start);
            endStatement();
            stack.push(frame);
        } else if (token.text === '}') {
            endStatement();
            stack.pop();
        } else if (token.text === ';') endStatement();
        else header.push(token);
        previous = token;
    }
    if (!place) snapshot();
    endStatement();
    return { ...place!, imports: root };
}
