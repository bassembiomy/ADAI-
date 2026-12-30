/** Edits of behaviours: initial state, start and end of an action, lifelines. Pure. */
import type { EditOp, KernelElement, KernelFile } from '../../client/types';
import { childrenOf, quoteName } from '../model';
import { familyOf } from './ownedDiagrams';

type Index = Map<string, KernelElement>;

const endNamed = (relation: KernelElement, role: 'source' | 'target') => relation.ends.find(end => end.role === role);

/** Makes a state the one its owner starts in; null when it cannot be or already is. */
export function initialStateOp(state: KernelElement, _files: KernelFile[], byId: Index): EditOp | null {
    const owner = byId.get(state.ownerId ?? '');
    if (!owner?.name || familyOf(owner) !== 'State' || !state.name) return null;
    const members = childrenOf(owner, byId);
    const entry = members.find(member => member.role === 'entry');
    const first = entry && members.find(member => /^(SuccessionAsUsage|TransitionUsage)$/.test(member['@type']) && endNamed(member, 'source')?.targetId === entry.id);
    if (first && endNamed(first, 'target')?.targetId === state.id) return null;
    return { type: 'set', id: owner.id, field: 'initialState', value: state.id };
}

/** `first start then a;` or `first a then done;` in the action that owns the step, unless it is stated. */
function boundaryOp(action: KernelElement, byId: Index, at: 'start' | 'done'): EditOp | null {
    const owner = byId.get(action.ownerId ?? '');
    if (!owner || familyOf(owner) !== 'Action' || !action.name) return null;
    const [mine, other] = at === 'start' ? ['target', 'source'] as const : ['source', 'target'] as const;
    const stated = childrenOf(owner, byId).some(member => member['@type'] === 'SuccessionAsUsage'
        && endNamed(member, mine)?.targetId === action.id && endNamed(member, other)?.name === at);
    if (stated) return null;
    const name = quoteName(action.name);
    return { type: 'create', ownerId: owner.id, kind: 'succession', source: at === 'start' ? at : name, target: at === 'start' ? name : at };
}

export const startOp = (action: KernelElement, _files: KernelFile[], byId: Index) => boundaryOp(action, byId, 'start');
export const endOp = (action: KernelElement, _files: KernelFile[], byId: Index) => boundaryOp(action, byId, 'done');

/** A free name among the members of `owner`. */
export function freeMemberName(stem: string, owner: KernelElement, byId: Index): string {
    const taken = new Set(childrenOf(owner, byId).map(child => child.name));
    let name = stem;
    for (let i = 2; taken.has(name); i++) name = `${stem}${i}`;
    return name;
}

/** A part, item, actor or definition dropped on a sequence diagram becomes a lifeline of its context. */
export function lifelineOp(dropped: KernelElement, context: KernelElement, _files: KernelFile[], byId: Index): EditOp | null {
    const hit = /^(Part|Item|Occurrence)(Usage|Definition)$/.exec(dropped['@type']);
    if (!hit || dropped.isLibrary || !dropped.name || dropped.id === context.id || dropped.ownerId === context.id) return null;
    const definition = hit[2] === 'Definition';
    const lead = /^[A-Z]+(?![a-z])/.exec(dropped.name)?.[0] ?? dropped.name.slice(0, 1);
    const name = freeMemberName(definition ? lead.toLowerCase() + dropped.name.slice(lead.length) : dropped.name, context, byId);
    return {
        type: 'create', ownerId: context.id, kind: hit[1].toLowerCase(), name, modifiers: ['ref'],
        ...(definition ? { typedBy: dropped.id } : { specializes: dropped.id }),
    };
}
