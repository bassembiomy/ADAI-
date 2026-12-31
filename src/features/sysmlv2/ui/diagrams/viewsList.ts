/** The entries of the views list that are not views themselves: which view shows one, and how one is made. Pure. */
import type { EditOp, KernelElement, KernelFile } from '../../client/types';
import { lineage, satisfiedBy } from '../../report/viewpoints';
import { appendedBody, childrenOf, isReadOnly, quoteName } from '../model';

type Index = Map<string, KernelElement>;

const WHAT: Record<string, string> = { ViewpointUsage: 'viewpoint', ViewpointDefinition: 'viewpoint definition', ViewDefinition: 'view definition' };

export const otherEntries = (elements: KernelElement[]) =>
    elements.filter(element => !isReadOnly(element) && element['@type'] in WHAT && !!(element.name ?? element.shortName));

/** The view that satisfies the viewpoint, or is defined by the view definition. */
export const viewShowing = (entry: KernelElement, views: KernelElement[], elements: KernelElement[], byId: Index) =>
    views.find(view => (entry['@type'] === 'ViewDefinition' ? lineage(view, byId)
        : satisfiedBy(view, elements, byId).flatMap(target => lineage(target, byId))).some(item => item.id === entry.id));

export const entryLabel = (entry: KernelElement, name: string, shown: boolean) => `${name} (${WHAT[entry['@type']]})${shown ? '' : ': make a view'}`;

/** A view of the entry written beside it, as one edit. */
export function newViewOp(entry: KernelElement, views: KernelElement[], files: KernelFile[], byId: Index): EditOp | null {
    const home = byId.get(entry.ownerId ?? '');
    const own = (entry.name ?? entry.shortName)!;
    const taken = new Set([...views, ...(home ? childrenOf(home, byId) : [])].map(item => item.name));
    const stem = `${own.charAt(0).toLowerCase()}${own.slice(1)}View`;
    let name = stem;
    for (let i = 2; taken.has(name); i++) name = `${stem}${i}`;
    const general = `view ${quoteName(name)} : StandardViewDefinitions::GeneralView`;
    const line = entry['@type'] === 'ViewDefinition' ? `view ${quoteName(name)} : ${quoteName(own)};`
        : `${general} { satisfy ${entry['@type'] === 'ViewpointDefinition' ? 'requirement : ' : ''}${quoteName(own)}; }`;
    if (home) return { type: 'replaceBody', id: home.id, text: appendedBody(home, files, line) };
    const file = files.find(item => item.path === entry.file);
    return file ? { type: 'replaceText', file: file.path, text: `${file.text}${/(^|\n)$/.test(file.text) ? '' : '\n'}${line}\n` } : null;
}
