/** Text edits of behaviours: initial state, transition clauses, start and end of an action, lifelines. Pure. */
import type { EditOp, KernelElement, KernelFile } from '../../client/types';
import { appendedBody, childrenOf, quoteName, referenceName } from '../model';
import { familyOf } from './ownedDiagrams';

type Index = Map<string, KernelElement>;
export type ClauseName = 'accept' | 'guard' | 'effect';

interface Token { text: string; start: number; end: number; depth: number }
/** Words, quoted names, strings and signs; comments are left out, and what is inside brackets has a depth. */
function tokens(text: string): Token[] {
    const out: Token[] = [];
    const pattern = /\/\/\*[\s\S]*?\*\/|\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|[A-Za-z_]\w*|\s+|[\s\S]/g;
    let depth = 0;
    for (const match of text.matchAll(pattern)) {
        const word = match[0];
        if (/^(\s|\/\/|\/\*)/.test(word)) continue;
        if (/^[)\]}]$/.test(word)) depth--;
        out.push({ text: word, start: match.index, end: match.index + word.length, depth });
        if (/^[([{]$/.test(word)) depth++;
    }
    return out;
}

const textOf = (element: KernelElement, files: KernelFile[]) => files.find(file => file.path === element.file)?.text ?? '';

const KEYWORDS = ['accept', 'if', 'do', 'then'];
const KEYWORD: Record<ClauseName, string> = { accept: 'accept', guard: 'if', effect: 'do' };

/** Where the clauses of a transition are; they are written in this order, each at most once. */
function clausesOf(source: string) {
    const all = tokens(source);
    const starts = new Map<string, number>();
    let stage = 0;
    all.forEach((token, index) => {
        const at = KEYWORDS.indexOf(token.text);
        if (token.depth !== 0 || at < stage) return;
        starts.set(token.text, index);
        // `then` is looked for to the end: the last one names the target.
        stage = Math.min(at + 1, 3);
    });
    /** The keyword, and the first and last token of what follows it. */
    const clause = (keyword: string) => {
        const from = starts.get(keyword);
        if (from === undefined) return null;
        const next = Math.min(...[...starts.values()].filter(index => index > from), all.length);
        return { keyword: all[from], first: all[from + 1], last: all[next - 1] };
    };
    return { clause, starts, all };
}

export function transitionClauses(transition: KernelElement, files: KernelFile[]): Record<ClauseName, string> {
    const source = textOf(transition, files).slice(transition.range.start, transition.range.end);
    const { clause } = clausesOf(source);
    const read = (name: ClauseName) => {
        const hit = clause(KEYWORD[name]);
        return hit ? source.slice(hit.first.start, hit.last.end) : '';
    };
    return { accept: read('accept'), guard: read('guard'), effect: read('effect') };
}

export function transitionOp(transition: KernelElement, files: KernelFile[], name: ClauseName, value: string): EditOp {
    const text = textOf(transition, files);
    const source = text.slice(transition.range.start, transition.range.end);
    const { clause, starts, all } = clausesOf(source);
    const keyword = KEYWORD[name];
    const hit = clause(keyword);
    const written = value.trim();
    let next = source;
    if (hit && written) next = source.slice(0, hit.first.start) + written + source.slice(hit.last.end);
    else if (hit) next = source.slice(0, hit.keyword.start) + source.slice(hit.last.end).replace(/^\s+/, '');
    else if (written) {
        const later = KEYWORDS.slice(KEYWORDS.indexOf(keyword) + 1).find(word => starts.has(word));
        const at = later ? all[starts.get(later)!].start : source.length;
        next = `${source.slice(0, at)}${keyword} ${written} ${source.slice(at)}`;
    }
    return { type: 'replaceText', file: transition.file, text: text.slice(0, transition.range.start) + next + text.slice(transition.range.end) };
}

const endNamed = (relation: KernelElement, role: 'source' | 'target') => relation.ends.find(end => end.role === role);

/** `entry; then <state>;` in the owner of the state; an existing one is pointed at this state instead. */
export function initialStateOp(state: KernelElement, files: KernelFile[], byId: Index): EditOp | null {
    const owner = byId.get(state.ownerId ?? '');
    if (!owner?.name || familyOf(owner) !== 'State' || !state.name) return null;
    const name = quoteName(state.name);
    const members = childrenOf(owner, byId);
    const entry = members.find(member => member.role === 'entry');
    if (!entry) return { type: 'replaceBody', id: owner.id, text: appendedBody(owner, files, `entry; then ${name};`) };
    const first = members.find(member => /^(SuccessionAsUsage|TransitionUsage)$/.test(member['@type']) && endNamed(member, 'source')?.targetId === entry.id);
    if (first && endNamed(first, 'target')?.targetId === state.id) return null;
    if (!owner.bodyRange) return null;
    const text = textOf(owner, files);
    const { start, end } = owner.bodyRange;
    let from = entry.range.end;
    let to = from;
    let added = ` then ${name};`;
    if (first) {
        const source = text.slice(first.range.start, first.range.end);
        const all = tokens(source);
        const then = all.map(token => token.depth === 0 && token.text === 'then').lastIndexOf(true);
        const target = all.slice(then + 1).filter(token => token.depth === 0 && token.text !== ';' && token.text !== '{');
        if (then < 0 || !target.length) return null;
        // A target is a name or a chain of names; it ends where the statement does.
        const stop = all.slice(then + 1).find(token => token.text === ';' || token.text === '{');
        const last = [...target].reverse().find(token => !stop || token.end <= stop.start)!;
        from = first.range.start + target[0].start;
        to = first.range.start + last.end;
        added = name;
    }
    return { type: 'replaceBody', id: owner.id, text: text.slice(start, from) + added + text.slice(to, end) };
}

/** `first start then a;` or `first a then done;` in the action that owns the step, unless it is stated. */
function boundaryOp(action: KernelElement, files: KernelFile[], byId: Index, at: 'start' | 'done'): EditOp | null {
    const owner = byId.get(action.ownerId ?? '');
    if (!owner || familyOf(owner) !== 'Action' || !action.name) return null;
    const [mine, other] = at === 'start' ? ['target', 'source'] as const : ['source', 'target'] as const;
    const stated = childrenOf(owner, byId).some(member => member['@type'] === 'SuccessionAsUsage'
        && endNamed(member, mine)?.targetId === action.id && endNamed(member, other)?.name === at);
    if (stated) return null;
    const name = quoteName(action.name);
    const line = at === 'start' ? `first start then ${name};` : `first ${name} then done;`;
    return { type: 'replaceBody', id: owner.id, text: appendedBody(owner, files, line) };
}

export const startOp = (action: KernelElement, files: KernelFile[], byId: Index) => boundaryOp(action, files, byId, 'start');
export const endOp = (action: KernelElement, files: KernelFile[], byId: Index) => boundaryOp(action, files, byId, 'done');

/** A free name among the members of `owner`. */
export function freeMemberName(stem: string, owner: KernelElement, byId: Index): string {
    const taken = new Set(childrenOf(owner, byId).map(child => child.name));
    let name = stem;
    for (let i = 2; taken.has(name); i++) name = `${stem}${i}`;
    return name;
}

/** A part, item, actor or definition dropped on a sequence diagram becomes a lifeline of its context. */
export function lifelineOp(dropped: KernelElement, context: KernelElement, files: KernelFile[], byId: Index): EditOp | null {
    const hit = /^(Part|Item|Occurrence)(Usage|Definition)$/.exec(dropped['@type']);
    if (!hit || dropped.isLibrary || !dropped.name || dropped.id === context.id || dropped.ownerId === context.id) return null;
    const definition = hit[2] === 'Definition';
    const lead = /^[A-Z]+(?![a-z])/.exec(dropped.name)?.[0] ?? dropped.name.slice(0, 1);
    const name = freeMemberName(definition ? lead.toLowerCase() + dropped.name.slice(lead.length) : dropped.name, context, byId);
    const line = `ref ${hit[1].toLowerCase()} ${quoteName(name)} ${definition ? ':' : ':>'} ${referenceName(dropped, byId)};`;
    return { type: 'replaceBody', id: context.id, text: appendedBody(context, files, line) };
}
