/** What the chapters of the report share: the model in scope, anchors, links, tables and badges. */
import type { Diagnostic, KernelElement, KernelFile, MatrixRow, Ref } from '../client/types';
import type { Layout } from '../project/types';
import type { Judgement } from '../verification/judgement';
import { ReportNumbering, type TableSpec } from '../../reporting/systemReport/numbering';
import { escapeHtml } from '../../reporting/reportDiagramModel';
import { ancestors, areaOf, childrenOf, displayName, isDefinition, isPackage, isReadOnly } from '../ui/model';
import { exposedElements, relationshipsOf } from '../ui/diagrams/projection';
import { viewContent } from '../ui/diagrams/viewContent';
import { lineage, viewpointsOf } from './viewpoints';

export type ReportScope = { kind: 'full' } | { kind: 'requirements'; viewIds?: string[] } | { kind: 'views'; viewIds: string[] };

export interface SysmlV2ReportInput {
    projectName: string;
    author: string;
    generatedAt: Date;
    files: KernelFile[];
    elements: KernelElement[];
    diagnostics: Diagnostic[];
    layouts: Record<string, Record<string, Layout>>;
    judgement: Judgement | null;
    scope: ReportScope;
    /** Files with text that is typed and not applied. */
    drafts?: string[];
}

export type Verdict = 'pass' | 'fail' | 'undetermined' | 'stale' | 'not-verified';
export const VERDICT_WORDS: Record<Verdict, string> = { pass: 'PASS', fail: 'FAIL', undetermined: 'UNDETERMINED', stale: 'STALE', 'not-verified': 'NOT VERIFIED' };
export const badge = (verdict: Verdict) => `<span class="verdict v-${verdict}" data-verdict="${verdict}">${VERDICT_WORDS[verdict]}</span>`;
export const verdictOf = (shown: string): Verdict => shown === 'true' ? 'pass' : shown === 'false' ? 'fail' : shown === 'stale' ? 'stale' : 'undetermined';

export const esc = (text: unknown) => escapeHtml(String(text ?? ''));
/** A date the same on every machine. */
export const utc = (date: Date | string) => {
    const at = new Date(date);
    return Number.isNaN(at.getTime()) ? '' : `${at.toISOString().slice(0, 10)} ${at.toISOString().slice(11, 16)} UTC`;
};
/** Comparisons as a reader writes them. */
export const readable = (expression: string) => expression.replace(/\s+/g, ' ').trim()
    .replace(/<=/g, '≤').replace(/>=/g, '≥').replace(/!=/g, '≠').replace(/==/g, '=');
export const valueText = (value: unknown, unit?: string | null) =>
    value === null || value === undefined ? 'no value' : `${typeof value === 'object' ? JSON.stringify(value) : String(value)}${unit ? ` ${unit}` : ''}`;

export interface Requirement {
    element: KernelElement;
    row: MatrixRow | undefined;
    /** "R-1 massReq" without what is missing. */
    title: string;
    depth: number;
    verdict: Verdict;
    /** Why it is undetermined or stale. */
    why: string;
}

/** Elements that only join or annotate others; they get no card and no row of their own. */
export const isAnnotation = (element: KernelElement) =>
    /^(Documentation|Comment|TextualRepresentation|Membership|ElementFilterMembership|SatisfyRequirementUsage)$|Import$|Expose$/.test(element['@type']);

export type Area = 'structure' | 'behavior' | 'analysis';

/** The chapter of an element that gets a card, or null. */
export function cardArea(element: KernelElement): Area | null {
    if (isPackage(element) || isAnnotation(element) || /^(View|Viewpoint|Concern|Requirement|VerificationCase|Rendering)(Definition|Usage)$|^Dependency$/.test(element['@type'])) return null;
    const area = areaOf(element);
    return area === 'Behavior' ? 'behavior' : area === 'Analysis' ? 'analysis' : 'structure';
}

/** Long lists of links are cut here. */
const MOST_LINKS = 12;

/** Why a requirement is in a report made through views: a word and the element it names. */
export interface Why { word: 'Exposed by' | 'Satisfied by' | 'Verified by' | 'Part of'; id: string }

export function createContext(input: SysmlV2ReportInput) {
    const { elements, judgement, scope } = input;
    const byId = new Map(elements.map(element => [element.id, element]));
    const own = elements.filter(element => !isReadOnly(element));
    // As written: every element before what follows it, what it contains right after it.
    const ordered: KernelElement[] = [];
    const walk = (element: KernelElement) => {
        if (isReadOnly(element)) return;
        ordered.push(element);
        childrenOf(element, byId).forEach(walk);
    };
    own.filter(element => !element.ownerId || !byId.has(element.ownerId)).forEach(walk);

    const { viewpoints, views: allViews, framing } = viewpointsOf(elements, byId);
    const chosenIds = scope.kind === 'views' || scope.kind === 'requirements' ? scope.viewIds : undefined;
    const chosen = chosenIds && allViews.filter(view => chosenIds.includes(view.id));
    /** Null: the whole model. */
    const exposed = scope.kind === 'views' ? new Set(chosen!.flatMap(view => exposedElements(view, byId).map(item => item.id))) : null;
    const inScope = (element: KernelElement) => !exposed || exposed.has(element.id);

    const rows = new Map((judgement?.matrix?.rows ?? []).map(row => [row.requirementId, row]));
    const isRequirement = (element: KernelElement) => {
        if (!/^(Satisfy)?RequirementUsage$/.test(element['@type']) || /^(verify|frame|objective)$/.test(element.role ?? '')) return false;
        if (element.types.some(ref => /^(Viewpoint|Concern)/.test(byId.get(ref.targetId ?? '')?.['@type'] ?? ''))) return false;
        if (element['@type'] === 'SatisfyRequirementUsage') return !!element.declaredName && !element.ends.length && rows.has(element.id);
        if (ancestors(element, byId).some(item => item.role === 'objective')) return false;
        return !element.role || rows.has(element.id);
    };

    /**
     * What the views expose with the requirements contained in it, and what an exposed element, or a part inside it,
     * satisfies or verifies.
     */
    function requirementsBehind(through: KernelElement[], every: KernelElement[]) {
        const found = new Map<string, Why[]>();
        const add = (id: string, why: Why) => {
            const list = found.get(id) ?? [];
            if (!list.some(item => item.word === why.word && item.id === why.id)) found.set(id, [...list, why]);
        };
        const isOne = new Set(every.map(item => item.id));
        const behind = new Set<string>();
        const walk = (element: KernelElement | undefined) => {
            if (!element || isReadOnly(element) || isPackage(element) || behind.has(element.id)) return;
            behind.add(element.id);
            if (/Requirement/.test(element['@type'])) return;
            childrenOf(element, byId).filter(child => !child.role && !isDefinition(child)).forEach(walk);
            [...element.types, ...element.specializes].forEach(ref => walk(byId.get(ref.targetId ?? '')));
        };
        for (const view of through) {
            const shown = exposedElements(view, byId);
            const ids = new Set(shown.map(item => item.id));
            for (const element of every) {
                // One that comes along with the requirement around it is "Part of" that one, below.
                const nested = isOne.has(element.ownerId ?? '');
                if (ids.has(element.id) || (!nested && ancestors(element, byId).some(item => ids.has(item.id)))) add(element.id, { word: 'Exposed by', id: view.id });
            }
            shown.forEach(walk);
        }
        // Containing requirements come first, so their contained ones see them.
        for (const element of every) {
            for (const [kind, word] of [['satisfy', 'Satisfied by'], ['verify', 'Verified by']] as const) {
                stated(element, kind).filter(id => behind.has(id)).forEach(id => add(element.id, { word, id }));
            }
            const parent = ancestors(element, byId).find(item => isOne.has(item.id));
            if (!found.has(element.id) && parent && found.has(parent.id)) add(element.id, { word: 'Part of', id: parent.id });
        }
        return found;
    }

    const every = ordered.filter(isRequirement);
    const relations = relationshipsOf(elements, byId);
    /** The elements that satisfy, or verify, a requirement. */
    const stated = (requirement: KernelElement, kind: 'satisfy' | 'verify') => [...new Set([
        ...(kind === 'satisfy' ? rows.get(requirement.id)?.satisfiedBy : rows.get(requirement.id)?.verifiedBy) ?? [],
        ...relations.filter(item => item.kind === kind && item.target === requirement.id).map(item => item.source),
    ])].filter(id => byId.has(id));

    /** Null unless the requirements are taken through chosen views. */
    const reasons = scope.kind === 'requirements' && chosen ? requirementsBehind(chosen, every) : null;
    const included = every.filter(element => reasons ? reasons.has(element.id) : inScope(element));
    const includedIds = new Set(included.map(element => element.id));

    const requirements: Requirement[] = included.map(element => {
        const row = rows.get(element.id);
        const depth = ancestors(element, byId).filter(item => includedIds.has(item.id)).length;
        const title = [element.shortName ?? row?.reqId, displayName(element, byId)].filter(Boolean).join(' ');
        const verified = row ? row.cells.length > 0 || !!row.design
            : elements.some(item => item.role === 'verify' && item.references.some(ref => ref.targetId === element.id));
        let verdict: Verdict = 'not-verified';
        let why = '';
        if (row && judgement?.failed) [verdict, why] = ['undetermined', judgement.failed];
        else if (verified) {
            verdict = row && judgement ? verdictOf(judgement.shown(row)) : 'undetermined';
            if (verdict === 'undetermined') why = (row && judgement?.reason(row)) || 'The kernel gave no result for it.';
            if (verdict === 'stale') why = `The result is from the run of ${utc(judgement!.record!.at)}, made before the model changed. Run the verification again.`;
        }
        return { element, row, title, depth, verdict, why };
    });
    const requirementIds = new Set(requirements.map(item => item.element.id));
    const behindViews = reasons && new Set(chosen!.flatMap(view => exposedElements(view, byId).map(item => item.id)));
    const requirementDefinitions = ordered.filter(element => element['@type'] === 'RequirementDefinition' && !!element.name
        && inScope(element) && (!behindViews || behindViews.has(element.id)));
    /** The views the report describes. */
    const views = scope.kind === 'full' ? allViews : scope.kind === 'views' ? chosen!
        : !requirements.length ? [] : chosen ?? allViews.filter(view => exposedElements(view, byId).some(item => requirementIds.has(item.id)));

    /** Cards of Structure, Behavior and Analysis: definitions and usages of a package (or what a view exposes). */
    const cards = ordered.filter(element => {
        if (scope.kind === 'requirements' || !cardArea(element) || (!element.declaredName && !element.name) || !inScope(element)) return false;
        const owner = byId.get(element.ownerId ?? '');
        if (!owner || isPackage(owner) || isDefinition(element)) return true;
        return !!exposed && !ancestors(element, byId).some(item => exposed.has(item.id) && !isPackage(item));
    });

    const verifies = (caseId: string) => requirements.filter(item => item.row?.cells.some(cell => cell.caseId === caseId));
    const cases = ordered.filter(element => /^VerificationCase(Definition|Usage)$/.test(element['@type']) && !!element.name
        && (verifies(element.id).length > 0 || !reasons && inScope(element)));

    const anchors = new Map<string, string>();
    const position = new Map(elements.map((element, index) => [element.id, index]));
    for (const element of [...requirements.map(item => item.element), ...requirementDefinitions, ...cards, ...cases.filter(element => reasons || inScope(element))]) {
        anchors.set(element.id, `el-${position.get(element.id)}`);
    }
    for (const view of views) anchors.set(view.id, `view-${position.get(view.id)}`);
    for (const { viewpoint, views: answering } of viewpoints) {
        if (scope.kind !== 'requirements' && answering.some(view => anchors.has(view.id))) anchors.set(viewpoint.id, `vp-${position.get(viewpoint.id)}`);
    }

    /** The anchor of an element, or of the card that lists it as a feature. */
    const anchorOf = (element: KernelElement): string | undefined => {
        if (anchors.has(element.id)) return anchors.get(element.id);
        if (isDefinition(element) || isPackage(element) || /Requirement|Case|View/.test(element['@type']) || isReadOnly(element)) return undefined;
        const owner = byId.get(element.ownerId ?? '');
        return owner && !isPackage(owner) && !/Requirement|Case|View/.test(owner['@type']) ? anchorOf(owner) : undefined;
    };
    /** The name of an element, linked to where the report specifies it. */
    const link = (id: string | null | undefined, text?: string): string => {
        const element = byId.get(id ?? '');
        const name = esc(text ?? (element ? displayName(element, byId) : ''));
        const anchor = element && anchorOf(element);
        return anchor && name ? `<a href="#${anchor}">${name}</a>` : name;
    };
    const links = (ids: string[]) => [...new Set(ids)].map(id => link(id)).filter(Boolean).join(', ');
    const refs = (list: Ref[]) => list.map(ref => `${ref.conjugated ? '~' : ''}${link(ref.targetId, ref.name)}`).join(', ');
    const packagePath = (element: KernelElement) => ancestors(element, byId).filter(isPackage).reverse().map(item => displayName(item, byId)).join('::');

    /** A symbol of a figure leads to its own specification, else to that of its definition. */
    const symbolAnchor = (id: string) => anchors.get(id) ?? anchors.get(byId.get(id)?.types[0]?.targetId ?? '');

    const shownIn = new Map<string, string[]>();
    for (const view of views) {
        const content = viewContent(view, { elements, byId, files: input.files });
        const ids = new Set([...content.shown.map(item => item.id), ...content.projection.nodes.flatMap(node => node.element?.id ?? [])]);
        ids.forEach(id => shownIn.set(id, [...(shownIn.get(id) ?? []), view.id]));
    }
    /** Definitions and usages with a feature typed by the key. */
    const usedIn = new Map<string, Set<string>>();
    for (const element of own) {
        const owner = byId.get(element.ownerId ?? '');
        if (element.role || !owner || isPackage(owner) || isReadOnly(owner) || /^View/.test(owner['@type'])) continue;
        element.types.forEach(ref => ref.targetId && usedIn.set(ref.targetId, (usedIn.get(ref.targetId) ?? new Set()).add(owner.id)));
    }
    const longList = (ids: string[]) => {
        const names = [...new Set(ids)].map(id => link(id)).filter(Boolean);
        return names.length > MOST_LINKS ? `${names.slice(0, MOST_LINKS).join(', ')} and ${names.length - MOST_LINKS} more` : names.join(', ');
    };
    /** Where a specified element stands, and what leads on from it. */
    const trail = (element: KernelElement) => ({
        path: ancestors(element, byId).reverse().map(item => link(item.id)).filter(Boolean).join(' &#8250; '),
        shown: longList(shownIn.get(element.id) ?? []),
        used: longList([...(usedIn.get(element.id) ?? [])]),
    });
    const pathLine = (element: KernelElement) => {
        const { path, shown, used } = trail(element);
        const requirement = requirementIds.has(element.id);
        const parent = requirement ? ancestors(element, byId).find(item => requirementIds.has(item.id)) : undefined;
        const children = requirement ? requirements.filter(item => ancestors(item.element, byId).find(a => requirementIds.has(a.id))?.id === element.id) : [];
        const parts = [
            path,
            shown && `Shown in: ${shown}`,
            used && `Used in: ${used}`,
            parent && `Parent: ${link(parent.id)}`,
            children.length && `Children: ${longList(children.map(item => item.element.id))}`,
        ].filter(Boolean);
        return parts.length ? `<p class="path-line">${parts.join(' &#183; ')}</p>` : '';
    };

    const numbering = new ReportNumbering();
    /** A table without the columns nothing fills; empty without rows. */
    const table = (caption: string, head: string[], cells: string[][], className?: string, rowClasses?: string[]): string => {
        if (!cells.length) return '';
        const used = head.map((_, column) => cells.some(row => row[column]));
        const rows: TableSpec['rows'] = cells.map((row, index) => ({ cells: row.filter((_, column) => used[column]), className: rowClasses?.[index] }));
        // A short table is not split over two pages.
        const classes = [className, rows.length <= 8 ? 'short' : ''].filter(Boolean).join(' ');
        return numbering.table({ caption, head: head.filter((_, column) => used[column]).map(esc), rows, className: classes });
    };
    let chapters = 0;
    let sections = 0;
    /** A numbered chapter; `body` is rendered after its heading, so that numbers follow the document. */
    const open = (key: string, title: string, id: string) => {
        sections = 0;
        return `<section data-chapter="${key}" id="${id}">${numbering.heading(2, String(++chapters), title)}`;
    };
    const chapter = (key: string, title: string, body: () => string, id = `ch-${key}`) => `${open(key, title, id)}${body()}</section>`;
    /** The same for a body that takes time (the layout of a figure). */
    const laterChapter = async (key: string, title: string, body: () => Promise<string>, id = `ch-${key}`) =>
        `${open(key, title, id)}${await body()}</section>`;
    let subsections = 0;
    const section = (title: string) => {
        subsections = 0;
        return numbering.heading(3, `${chapters}.${++sections}`, title);
    };
    const subsection = (title: string) => numbering.heading(4, `${chapters}.${sections}.${++subsections}`, title);

    return {
        input, model: { elements, byId, files: input.files }, byId, own, ordered, views, viewpoints, framing, exposed, inScope, requirements, requirementIds, requirementDefinitions,
        cards, cases, verifies, anchors, symbolAnchor, pathLine, trail, stated, reasons, subsection, link, links, refs, packagePath, lineage: (element: KernelElement) => lineage(element, byId),
        numbering, table, chapter, laterChapter, section,
    };
}

export type Context = ReturnType<typeof createContext>;
