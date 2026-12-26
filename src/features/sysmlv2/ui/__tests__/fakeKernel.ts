/** Contract-shaped fake transport: it answers the routes the UI uses and records every edit op. */
import { createKernelClient, type KernelTransport } from '../../client/kernelClient';
import type { EditOp, KernelElement, KernelFile, KindInfo } from '../../client/types';

export function element(id: string, type: string, name: string, extra: Partial<KernelElement> = {}): KernelElement {
    return {
        id, '@type': type, declaredName: name, declaredShortName: null, name, shortName: null, qualifiedName: `Model::${name}`,
        ownerId: null, childIds: [], file: 'model.sysml', range: { start: 0, end: 0 }, nameRange: null, bodyRange: null,
        isAbstract: false, isVariation: false, isReference: false, isComposite: true, isEnd: false, isDerived: false,
        isConstant: false, isIndividual: false, isOrdered: false, isNonunique: false, portionKind: null, direction: null,
        visibility: 'public', multiplicity: null, role: null, types: [], specializes: [], redefines: [], references: [],
        value: null, expression: null, doc: null, body: null, ends: [], metadata: [], isLibrary: false, ...extra,
    };
}

const kind = (kindName: string, metaclass: string, group: KindInfo['group'], extra: Partial<KindInfo> = {}): KindInfo => ({
    kind: kindName, keyword: kindName, metaclass, label: kindName, group, language: 'sysml',
    isDefinition: metaclass.endsWith('Definition'), needsEnds: false, symbol: 'box', ...extra,
});
export const KINDS: KindInfo[] = [
    kind('part-def', 'PartDefinition', 'structure'), kind('part', 'PartUsage', 'structure'),
    kind('state-def', 'StateDefinition', 'state'), kind('requirement', 'RequirementUsage', 'requirement'),
    kind('view', 'ViewUsage', 'view'), kind('connection', 'ConnectionUsage', 'connection', { needsEnds: true }),
];

export function fakeKernel(options: { unavailable?: boolean; refuse?: string } = {}) {
    let elements: KernelElement[] = [element('p', 'Package', 'Model')];
    const ops: EditOp[] = [];
    let next = 1;
    const reply = (status: number, body: unknown) => Promise.resolve({ status, body });
    const transport: KernelTransport = {
        status: () => Promise.resolve(options.unavailable
            ? { state: 'unavailable', reason: 'java-missing', message: 'Java was not found.' }
            : { state: 'ready', version: '1.0' }),
        request(_method, route, body: any) {
            if (route === '/adia/v1/kinds') return reply(200, KINDS);
            if (route === '/adia/v1/analyze') return reply(200, { elements, diagnostics: [] });
            if (route.startsWith('/adia/v1/library')) return reply(200, { elements: [] });
            if (route === '/adia/v1/edit') {
                const op = body.op as EditOp;
                ops.push(op);
                if (op.type === 'delete' && !op.force) return reply(422, { error: { code: 'HAS_REFERENCES', message: 'Referenced elsewhere' }, references: ['Model::user'], diagnostics: [] });
                if (options.refuse) return reply(422, { error: { code: 'SYNTAX', message: options.refuse }, diagnostics: [] });
                const files: KernelFile[] = body.files;
                let text = files[0].text;
                let createdId: string | undefined;
                if (op.type === 'create') {
                    createdId = `n${next++}`;
                    const metaclass = KINDS.find(item => item.kind === op.kind)!.metaclass;
                    const made = element(createdId, metaclass, op.name ?? '', { ownerId: op.ownerId, shortName: op.shortName ?? null, declaredShortName: op.shortName ?? null, doc: op.doc ?? null });
                    elements = [...elements.map(item => item.id === op.ownerId ? { ...item, childIds: [...item.childIds, createdId!] } : item), made];
                    text += `\n${op.kind} ${op.name}`;
                } else if (op.type === 'setMetadata') {
                    elements = elements.map(item => item.id === op.id ? { ...item, metadata: [{ type: 'NativeStateMachine', targetId: null, values: { id: op.values.id } }] } : item);
                    text += '\nmetadata';
                } else if (op.type === 'replaceText') text = op.text;
                return reply(200, { files: [{ ...files[0], text }], elements, diagnostics: [], createdId });
            }
            return reply(404, { error: { code: 'NOT_FOUND', message: route } });
        },
    };
    return { client: createKernelClient(transport), ops, setElements: (list: KernelElement[]) => { elements = list; } };
}
