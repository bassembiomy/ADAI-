/** Where an expression will stand, or stands, when the kernel's form does not say: predictions are made there. */
import type { ChoiceTarget, FormField, KernelElement, KernelFile, KindInfo } from '../../client/types';

export type Place = NonNullable<FormField['place']>;

export interface StandIn {
    target: ChoiceTarget;
    /** The form field, or with a dot the part of one. */
    field: string;
    expects?: string;
    /** The definition chosen for a value still to be made. */
    type?: string;
    /** What a step sets. */
    assigned?: string;
    elements: KernelElement[];
    files: KernelFile[];
    kinds: KindInfo[];
}

/** A name no model is expected to have. */
const NEW = 'adia_new';
const REQUIREMENT = /^(requirement|concern|viewpoint)/;

/** What the statement says before and behind the expression. */
function statement({ target, field, expects, type, assigned, kinds }: StandIn): [string, string] {
    const [name, part] = field.split('.');
    const keyword = 'kind' in target ? kinds.find(kind => kind.kind === target.kind)?.keyword ?? '' : '';
    if (name === 'value' && !part) return [`attribute ${NEW}${type ? ` : ${type}` : ''} = `, ';'];
    if (part === 'value' && assigned) return [`assign ${assigned} := `, ';'];
    if (field === 'expression' && keyword) {
        // The requirement still to be made gets its condition with it.
        if (REQUIREMENT.test(keyword)) return [`${keyword} ${NEW} { require constraint { `, ' } }'];
        return [/^(require|assume|assert)\b|^filter$/.test(keyword) ? (keyword === 'filter' ? 'filter if ' : `${keyword} { `) : `${keyword} ${NEW} { `,
            keyword === 'filter' ? ';' : ' }'];
    }
    // Only an `if` is told apart as a condition: its signs are offered.
    if (expects === 'boolean' || /^(guard|condition|until|expression|filters?)$/.test(name) && !part) return ['if ', ';'];
    return [`attribute ${NEW} = `, ';'];
}

/** At the end of the body of the owner; a part of a step or trigger of a transition is written beside it. */
export function standInPlace(from: StandIn): Place | undefined {
    const { target, field, elements, files } = from;
    const found = (id: string | null) => elements.find(element => element.id === id);
    let owner: KernelElement | undefined;
    if ('id' in target) {
        owner = found(target.id);
        if (owner?.['@type'] === 'TransitionUsage' && field.includes('.')) owner = found(owner.ownerId) ?? owner;
    } else if (target.ownerId) owner = found(target.ownerId);
    const file = files.find(item => (owner ? item.path === owner.file : true));
    if (!file) return undefined;
    const [head, tail] = statement(from);
    const { path, text } = file;
    const at = (start: number, end: number, prefix: string, suffix: string): Place => ({ file: path, start, end, prefix, suffix, text });
    if (!owner) return at(text.length, text.length, `\n${head}`, tail);
    const last = owner.range.end - 1;
    if (text[last] === '}') return at(last, last, ` ${head}`, `${tail} `);
    return at(text[last] === ';' ? last : owner.range.end, owner.range.end, ` { ${head}`, `${tail} }`);
}

/** The place of an expression where it is written in its element. */
export function writtenPlace(element: KernelElement | undefined, value: string, files: KernelFile[]): Place | undefined {
    const file = files.find(item => item.path === element?.file);
    if (!element || !file || !value) return undefined;
    const at = file.text.slice(element.range.start, element.range.end).lastIndexOf(value);
    if (at < 0) return undefined;
    const start = element.range.start + at;
    return { file: file.path, start, end: start + value.length, prefix: '', suffix: '', text: file.text };
}
