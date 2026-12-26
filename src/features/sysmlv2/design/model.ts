/** Pure helpers of the design link: the metadata in the model, file places and the text written back into a design. */
import { isReadOnly } from '../ui/model';
import type { DesignQuantity, ToolRequest } from '../client/toolClient';
import type { Design, DesignValues, KernelElement, MatrixResult } from '../client/types';
import type { DesignEvidence } from '../project/types';
import type { MappedValue } from './edits';

export const SOURCE_TYPE = 'DesignSource';
export const VALUE_TYPE = 'DesignValue';

export const metadataOf = (element: KernelElement, type: string) =>
    element.metadata.find(item => item.type?.split('::').pop() === type);

export interface SourceLink { toolName: string; uri: string; configuration: string }
export const sourceOf = (element: KernelElement): SourceLink | null => {
    const values = metadataOf(element, SOURCE_TYPE)?.values;
    return values ? { toolName: String(values.toolName ?? ''), uri: String(values.uri ?? ''), configuration: String(values.configuration ?? '') } : null;
};

export const canLink = (element: KernelElement) => /^(Part|Item)(Usage|Definition)$/.test(element['@type']) && !isReadOnly(element);

export interface PartAttribute { name: string; element: KernelElement; own: boolean }

/** The attributes a part has: its own, then those of its types and generals that it does not redefine. */
export function attributesOfPart(part: KernelElement, byId: Map<string, KernelElement>): PartAttribute[] {
    const found = new Map<string, PartAttribute>();
    const seen = new Set<string>();
    const queue = [part];
    for (let at = queue.shift(); at; at = queue.shift()) {
        if (seen.has(at.id)) continue;
        seen.add(at.id);
        for (const id of at.childIds) {
            const child = byId.get(id);
            if (child?.['@type'] !== 'AttributeUsage') continue;
            const name = child.name ?? child.redefines[0]?.name.split('::').pop();
            if (name && !found.has(name)) found.set(name, { name, element: child, own: at.id === part.id });
        }
        for (const ref of [...at.types, ...at.specializes]) {
            const next = byId.get(ref.targetId ?? '');
            if (next && !next.isLibrary) queue.push(next);
        }
    }
    return [...found.values()];
}

/** Value types of the libraries that carry no quantity. */
const PLAIN = /^(Scalar|Numerical|Data|Boolean|Vector|Tensor|NumericalVector)?Value$/;

/** Whether an attribute is a quantity (its number means something only with a unit), by its type or a typed value. */
export function isQuantity(attribute: KernelElement, byId: Map<string, KernelElement>): boolean {
    const seen = new Set<string>();
    const queue = [attribute];
    for (let at = queue.shift(); at; at = queue.shift()) {
        if (seen.has(at.id)) continue;
        seen.add(at.id);
        if (/\[[^\]]*[A-Za-z°µΩ][^\]]*\]/.test(at.value?.text ?? '')) return true;
        for (const ref of [...at.types, ...at.specializes, ...at.redefines]) {
            const name = ref.name.split('::').pop()!;
            const next = byId.get(ref.targetId ?? '');
            if (next && !next.isLibrary) queue.push(next);
            else if (/Value$/.test(name) && !PLAIN.test(name)) return true;
        }
    }
    return false;
}

/** The values chosen for a part's own attributes, as the model text says them. */
export function pairsOf(part: KernelElement, byId: Map<string, KernelElement>): MappedValue[] {
    return attributesOfPart(part, byId).flatMap(({ name, element, own }) => {
        const values = own ? metadataOf(element, VALUE_TYPE)?.values : undefined;
        if (!values) return [];
        return [{
            attribute: name, name: String(values.name ?? ''),
            direction: String(values.direction ?? '').endsWith('toDesign') ? 'toDesign' as const : 'fromDesign' as const,
            ...(values.unit ? { unit: String(values.unit) } : {}),
        }];
    });
}

/** Whether the part's attribute has a value in the model, its own or one it inherits. */
export function hasValue(part: KernelElement, attribute: string, byId: Map<string, KernelElement>): boolean {
    const seen = new Set<string>();
    const queue = [part];
    for (let at = queue.shift(); at; at = queue.shift()) {
        if (seen.has(at.id)) continue;
        seen.add(at.id);
        for (const id of at.childIds) {
            const child = byId.get(id);
            if (child?.['@type'] === 'AttributeUsage' && (child.name ?? child.redefines[0]?.name.split('::').pop()) === attribute && child.value) return true;
        }
        for (const ref of [...at.types, ...at.specializes]) {
            const next = byId.get(ref.targetId ?? '');
            if (next && !next.isLibrary) queue.push(next);
        }
    }
    return false;
}

/** A path of Windows or Linux as a file: URI; a file: URI is kept. Null when it is not a full path. */
export function fileUri(typed: string): string | null {
    const text = typed.trim().replace(/^"(.*)"$/, '$1');
    if (/^file:\/\//i.test(text)) return text.length > 'file:///'.length ? text : null;
    const windows = /^[A-Za-z]:[\\/]/.test(text) || text.startsWith('\\\\');
    if (!windows && !text.startsWith('/')) return null;
    const slashed = windows ? text.replace(/\\/g, '/') : text;
    const encoded = encodeURI(slashed).replace(/#/g, '%23').replace(/\?/g, '%3F');
    if (slashed.startsWith('//') && windows) return `file:${encoded}`;
    return `file://${windows ? '/' : ''}${encoded}`;
}

/** The URI as the person knows the file. */
export function filePath(uri: string): string {
    const match = /^file:\/\/([^/]*)(\/.*)$/i.exec(uri);
    if (!match) return uri;
    let path = match[2];
    try { path = decodeURIComponent(path); } catch { /* shown as written */ }
    if (match[1]) return `\\\\${match[1]}${path.replace(/\//g, '\\')}`;
    return /^\/[A-Za-z]:/.test(path) ? path.slice(1).replace(/\//g, '\\') : path;
}

export const fileName = (uri: string) => filePath(uri).split(/[\\/]/).pop() ?? uri;

/** A tool may list a value it computes only when it is asked for: null. */
export const quantityText = (value: unknown, unit?: string | null) => value == null ? `computed when checked${unit ? `, in ${unit}` : ''}`
    : `${typeof value === 'number' ? Number(value.toPrecision(10)) : String(value)}${unit ? ` ${unit}` : ''}`;

export const inputsOf = (design: Design): DesignQuantity[] => design.values
    .filter(item => item.direction === 'toDesign' && typeof item.value === 'number')
    .map(item => ({ name: item.name, value: item.value as number, ...(item.unit != null ? { unit: item.unit } : {}) }));

export const outputsOf = (design: Design) => design.values.filter(item => item.direction === 'fromDesign')
    .map(item => ({ name: item.name, ...(item.unit != null ? { unit: item.unit } : {}) }));

/** Changes when what a run is asked for changes; a changed limit of a requirement does not. */
export const runKey = (design: Design) =>
    JSON.stringify([design.toolName, design.uri, design.configuration ?? '', outputsOf(design), inputsOf(design)]);

export const runRequest = (design: Design): ToolRequest => ({
    action: 'run', tool: design.toolName, uri: design.uri, ...(design.configuration ? { configuration: design.configuration } : {}),
    inputs: inputsOf(design), outputs: outputsOf(design),
});

/** What the kernel gets for one design: the values of the evidence, or why there are none. */
export function valuesFor(design: Design, evidence: DesignEvidence | undefined, problem: string): DesignValues {
    const out: DesignValues = {};
    for (const item of design.values) {
        if (item.direction !== 'fromDesign') continue;
        const read = evidence?.values.find(value => value.name === item.name);
        out[item.featureId] = read && !problem ? { value: read.value, ...(read.unit != null ? { unit: read.unit } : {}) }
            : { error: problem || `${design.toolName} did not report "${item.name}".` };
    }
    return out;
}

/** Requirement id, verdict, text and measured values, for each requirement judged on one of these parts. */
export function feedbackItems(matrix: MatrixResult, designs: Design[], evidence: (id: string) => DesignEvidence | undefined) {
    const items: { name: string; text: string }[] = [];
    for (const row of matrix.rows) {
        const judged = row.design && designs.filter(design => row.design!.elementIds.includes(design.elementId));
        if (!judged?.length) continue;
        const measured = judged.flatMap(design => (evidence(design.elementId)?.values ?? [])
            .map(value => `${value.name} = ${quantityText(value.value, value.unit)}`));
        items.push({
            name: row.reqId ?? row.name,
            text: `${String(row.design!.verdict).toUpperCase()}: ${row.statement ?? row.name}${measured.length ? ` (${measured.join(', ')})` : ''}`,
        });
    }
    return items;
}
