/** Helpers of the property form tests: find an element, read a form plainly, compare and rebuild models. Planner-owned. */
import type { KernelHandle } from './kernelTestClient';

export interface File { path: string; text: string }
export interface Model { files: File[]; elements: any[]; diagnostics: any[] }
export interface Field {
    name: string; label: string; kind: string; value: any; enabled: boolean; reason?: string; help?: string; open?: string; required?: boolean;
    choices?: { value: string; label: string; help?: string }[]; min?: number; max?: number | null; expects?: string;
    refers?: { metaclasses: string[]; conjugable?: boolean }; place?: { file: string; start: number; end: number; prefix: string; suffix: string };
    add?: string[];
}
export interface Section { id: string; title: string; open: boolean; fields: Field[] }
export interface Form {
    id: string | null; metaclass: string; kind: string | null; label: string; summary: string; readOnly: boolean;
    partOf: { id: string; field: string } | null; sections: Section[]; add: { kind: string; reason: string | null }[];
}

export function kit(kernel: () => KernelHandle) {
    const post = (route: string, body: unknown) => kernel().call('POST', `/adia/v1/${route}`, body);
    const analyze = async (text: string): Promise<Model> => {
        const files = [{ path: 'm.sysml', text }];
        return { files, ...(await post('analyze', { files })).body };
    };
    const form = async (model: { files: File[] }, id: string | null): Promise<Form> => {
        const reply = await post('form', { files: model.files, id });
        if (reply.status !== 200) throw new Error(`form ${reply.status}: ${JSON.stringify(reply.body).slice(0, 300)}`);
        return reply.body;
    };
    const edit = (model: { files: File[] }, op: object) => post('edit', { files: model.files, op });
    const must = async (model: { files: File[] }, op: object): Promise<Model & { createdId?: string; elementId?: string }> => {
        const reply = await edit(model, op);
        if (reply.status !== 200) throw new Error(`${JSON.stringify(op)} -> ${reply.status} ${JSON.stringify(reply.body.error ?? reply.body).slice(0, 400)}`);
        return reply.body;
    };
    const choices = async (model: { files: File[] }, id: string, field: string, path: string[] = []) => {
        const reply = await post('choices', { files: model.files, id, field, path });
        if (reply.status !== 200) throw new Error(`choices ${field} ${reply.status}: ${JSON.stringify(reply.body).slice(0, 300)}`);
        return reply.body.groups as { id: string; title: string; items: { label: string; insert: string; targetId: string | null; detail: string; more: boolean }[] }[];
    };
    return { post, analyze, form, edit, must, choices };
}
export type Kit = ReturnType<typeof kit>;

export const fields = (form: Form): Field[] => form.sections.flatMap(section => section.fields);
export function field(form: Form, name: string): Field {
    const hits = fields(form).filter(item => item.name === name);
    if (hits.length !== 1) throw new Error(`${form.metaclass} ${form.id}: ${hits.length} fields "${name}" in [${fields(form).map(item => item.name)}]`);
    return hits[0];
}

/** `Car::engine`, `Car#ConnectionUsage/1` (the second one), `Car#A#B`: members by name or by metaclass, below `root`. */
export function find(elements: any[], root: string, path: string): any {
    let at = elements.find(item => item.qualifiedName === root);
    const steps = path.match(/(?:^|::|#)(?:'[^']*'|[^:#]+)/g) ?? [];
    for (const step of steps) {
        const members = elements.filter(item => item.ownerId === at?.id);
        if (step.startsWith('#')) {
            const [metaclass, index] = step.slice(1).split('/');
            // Those that carry a name of their own are asked for by it.
            at = members.filter(item => item['@type'] === metaclass)[Number(index ?? 0)];
        } else {
            const name = step.replace(/^::/, '').replace(/^'(.*)'$/, '$1');
            at = members.find(item => item.name === name);
        }
        if (!at) throw new Error(`no ${step} in ${root} :: ${path}`);
    }
    return at;
}

/** A value as the corpus writes it: a reference is its text, what is not stated is left out. */
export function plain(value: any): any {
    if (Array.isArray(value)) return value.map(plain);
    if (value === null || typeof value !== 'object') return value;
    if ('targetId' in value) return `${value.conjugated ? '~' : ''}${value.name}`;
    return Object.fromEntries(Object.entries(value)
        .filter(([key, item]) => !['role', 'implicit'].includes(key) && item !== null && item !== '' && item !== false && item !== undefined && !(Array.isArray(item) && !item.length))
        .map(([key, item]) => [key, plain(item)]));
}

/** What an element means, without its text, place and ids. Members have no order, as most of them have none. */
export function meaning(elements: any[], element: any): unknown {
    const byId = new Map(elements.map(item => [item.id, item]));
    const target = (ref: any) => {
        const hit = byId.get(ref.targetId);
        return `${ref.conjugated ? '~' : ''}${hit?.qualifiedName ?? hit?.name ?? ref.targetId ?? ref.name}`;
    };
    /** `Level::high` and `S::Level::high` are one value. */
    const simple = (text: string | null) => text?.replace(/(\w+|'[^']*')::/g, '').replace(/\s+/g, ' ') ?? null;
    const flags = Object.fromEntries(Object.entries(element).filter(([key, value]) => key.startsWith('is') && key !== 'isLibrary' && value));
    return JSON.parse(JSON.stringify({
        type: element['@type'], role: element.role, name: element.declaredName, short: element.declaredShortName, flags, portion: element.portionKind, direction: element.direction,
        visibility: element.visibility, multiplicity: element.multiplicity?.replace(/\s/g, ''), types: element.types.map(target), specializes: element.specializes.map(target),
        redefines: element.redefines.map(target), references: element.references.map(target), value: element.value && { ...element.value, text: simple(element.value.text) }, expression: simple(element.expression), doc: element.doc, body: element.body,
        ends: element.ends.map((end: any) => [end.role, end.targetId ? target(end) : simple(end.text ?? end.name)]),
        members: element.childIds.map((id: string) => meaning(elements, byId.get(id))).sort((a: unknown, b: unknown) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)),
    }));
}

/** Makes `source` again inside `owner` of another model, with nothing but `create` and `set`. */
export async function rebuild(k: Kit, from: Model, source: any, to: Model, ownerId: string): Promise<Model> {
    const wanted = await k.form(from, source.id);
    if (!wanted.kind) throw new Error(`no kind makes a ${source['@type']} (${source.name})`);
    const required = Object.fromEntries(fields(wanted).filter(item => item.required).map(item => [item.name, input(item.value)]));
    const made = await k.must(to, { type: 'create', ownerId, kind: wanted.kind, fields: { name: source.declaredName ?? '', ...required } });
    return complete(k, from, source, made, made.createdId!);
}

/** Gives the element `id` of `to` the values and members `source` has. */
async function complete(k: Kit, from: Model, source: any, to: Model, id: string): Promise<Model> {
    const wanted = await k.form(from, source.id);
    let model = to;
    let at = id;
    for (const want of fields(wanted)) {
        if (want.kind === 'members' || !want.enabled) continue;
        const have = fields(await k.form(model, at)).find(item => item.name === want.name);
        if (JSON.stringify(plain(have?.value)) === JSON.stringify(plain(want.value))) continue;
        const next = await k.must(model, { type: 'set', id: at, field: want.name, value: input(want.value) });
        at = next.elementId ?? at;
        model = next;
    }
    const taken = new Set<string>();
    for (const childId of source.childIds) {
        const child = from.elements.find(item => item.id === childId);
        const childForm = await k.form(from, childId);
        if (!childForm.partOf) {
            model = await rebuild(k, from, child, model, at);
            continue;
        }
        // Written by a field of its owner: it is there already.
        const holder = model.elements.find(item => item.id === at);
        let twin: any;
        for (const candidate of holder.childIds as string[]) {
            if (taken.has(candidate)) continue;
            const { partOf } = await k.form(model, candidate);
            if (partOf?.field === childForm.partOf.field) { twin = model.elements.find(item => item.id === candidate); break; }
        }
        if (!twin) throw new Error(`"${childForm.partOf.field}" of ${source.name} made no ${child['@type']}`);
        taken.add(twin.id);
        model = await complete(k, from, child, model, twin.id);
    }
    return model;
}

/** A value of a form as `set` takes it back: by name, so that it also means something in another model. */
export function input(value: any): any {
    if (Array.isArray(value)) return value.map(input);
    if (value === null || typeof value !== 'object') return value;
    if ('targetId' in value) return { name: value.name, ...(value.conjugated ? { conjugated: true } : {}) };
    return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'implicit').map(([key, item]) => [key, input(item)]));
}

/** Written shorter than the kind's own form: naming it needs the long form, which is never shortened again. */
export const isShort = (text: string) =>
    /^(public |private |protected )?((#\w+ )*)(connect|bind|allocate|first|then|if|else|accept|succession (?!\w+ first)|(perform|exhibit|include|event|assert( not)?|(not )?satisfy|assume|require|frame|verify|render|variant|entry|do|exit) (?!action|state|use case|occurrence|constraint|requirement|concern|rendering|send|accept|assign|part|item|enum)|(flow|interface) \S+ to )/.test(text)
    || /^(entry|do|exit);/.test(text);

export interface Sample { value: any; /** What the form has to say afterwards, when it is not the value itself. */ reads?: any }

/** Representative values for a field, other than the one it has. */
export async function samples(k: Kit, model: Model, id: string, item: Field): Promise<Sample[]> {
    const flat = async (path: string[] = []) => (await k.choices(model, id, item.name, path)).filter(group => !['operators', 'functions', 'units'].includes(group.id)).flatMap(group => group.items);
    const type = (name: string) => ({ name });
    const now = JSON.stringify(plain(item.value));
    const differing = (list: Sample[]) => list.filter(sample => JSON.stringify(plain(sample.reads ?? sample.value)) !== now);
    const names = (list: { insert: string }[]) => list.map(entry => ({ name: entry.insert }));
    const read = (refs: { name: string }[]) => refs.map(ref => ref.name);
    switch (item.kind) {
        case 'members': return [];
        case 'bool': return [{ value: !item.value }];
        case 'choice': return differing(item.choices!.map(choice => ({ value: choice.value })));
        case 'multiplicity': return differing([{ value: '1..*' }, { value: '0..1' }, { value: '7' }]);
        case 'text': return differing([{ value: 'other' }, { value: 'two words' }]);
        case 'multiline': return differing([{ value: 'New words.' }, { value: 'Two\nlines.' }]);
        case 'expressions': return differing([{ value: ['@S::Reviewed'] }, { value: ['@S::Reviewed', '@S::Safety'] }]);
        case 'expression': {
            if (item.expects === 'boolean') return differing([{ value: 'true' }, { value: '1 < 2' }]);
            if (item.expects === 'feature') return differing((await flat()).slice(0, 2).map(entry => ({ value: entry.insert })));
            return differing([{ value: '1' }, { value: '(2 + 3) * 4' }]);
        }
        case 'references': {
            const offered = await flat();
            const first = names(offered.slice(0, 2));
            const list = first.map(ref => [ref]);
            if (item.max !== 1 && first.length === 2) list.push(first);
            return differing(list.map(value => ({ value, reads: read(value) })));
        }
        case 'ends': {
            const offered = names((await flat()).slice(0, 3));
            const ends = input(item.value) as any[];
            if (!offered.length) return [];
            const list = ends.length ? offered.slice(0, 2).map(ref => [...ends.slice(0, -1), { ...ends.at(-1), feature: ref }]) : offered.length > 1 ? [[{ feature: offered[0] }, { feature: offered[1] }]] : [];
            if (item.max === null && ends.length === 2) list.push([...ends, { feature: offered[0] }]);
            return differing(list.map(value => ({ value, reads: plain(value).map((end: any) => ({ ...end, feature: end.feature.name ?? end.feature })) })));
        }
        case 'payload': return differing([{ value: { type: type('S::Fuel') }, reads: { type: 'S::Fuel' } }, { value: { name: 'sent', type: type('S::On'), multiplicity: '2' }, reads: { name: 'sent', type: 'S::On', multiplicity: '2' } }]);
        case 'trigger': return differing([
            { value: { on: 'receive', type: type('S::On') }, reads: { on: 'receive', type: 'S::On' } }, { value: { on: 'receive', name: 'got', type: type('S::Off') }, reads: { on: 'receive', name: 'got', type: 'S::Off' } },
            { value: { on: 'after', expression: '7' } }, { value: { on: 'at', expression: '9' } }, { value: { on: 'when', expression: '1 < 2' } }]);
        case 'action': return differing([
            { value: { do: 'perform', action: type('S::move') }, reads: { do: 'perform', action: 'S::move' } }, { value: { do: 'send', sends: 'S::On()' } },
            { value: { do: 'action', name: 'step1', type: type('S::Move') }, reads: { do: 'action', name: 'step1', type: 'S::Move' } }]);
        default: throw new Error(`unknown field kind ${item.kind}`);
    }
}
