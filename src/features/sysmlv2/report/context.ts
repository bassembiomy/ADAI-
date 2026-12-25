/** What the chapters of the report share: the model in scope, anchors, links, tables and badges. */
import type { Diagnostic, KernelElement, KernelFile, MatrixRow, Ref } from '../client/types';
import type { Layout } from '../project/types';
import type { Judgement } from '../verification/judgement';
import { ReportNumbering, type TableSpec } from '../../reporting/systemReport/numbering';
import { escapeHtml } from '../../reporting/reportDiagramModel';
import { ancestors, areaOf, childrenOf, displayName, isDefinition, isPackage, isReadOnly } from '../ui/model';
import { exposedElements } from '../ui/diagrams/projection';
import { lineage, viewpointsOf } from './viewpoints';

export type ReportScope = { kind: 'full' } | { kind: 'requirements' } | { kind: 'views'; viewIds: string[] };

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
    const views = scope.kind === 'views' ? allViews.filter(view => scope.viewIds.includes(view.id)) : scope.kind === 'full' ? allViews : [];
    /** Null: the whole model. */
    const exposed = scope.kind === 'views' ? new Set(views.flatMap(view => exposedElements(view, byId).map(item => item.id))) : null;
    const inScope = (element: KernelElement) => !exposed || exposed.has(element.id);

    const rows = new Map((judgement?.matrix?.rows ?? []).map(row => [row.requirementId, row]));
    const isRequirement = (element: KernelElement) => {
        if (!/^(Satisfy)?RequirementUsage$/.test(element['@type']) || /^(verify|frame|objective)$/.test(element.role ?? '')) return false;
        if (element.types.some(ref => /^(Viewpoint|Concern)/.test(byId.get(ref.targetId ?? '')?.['@type'] ?? ''))) return false;
        if (element['@type'] === 'SatisfyRequirementUsage') return !!element.declaredName && !element.ends.length && rows.has(element.id);
        if (ancestors(element, byId).some(item => item.role === 'objective')) return false;
        return !element.role || rows.has(element.id);
    };

    const requirements: Requirement[] = ordered.filter(element => isRequirement(element) && inScope(element)).map(element => {
        const row = rows.get(element.id);
        const depth = ancestors(element, byId).filter(isRequirement).filter(inScope).length;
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

    const requirementDefinitions = ordered.filter(element => element['@type'] === 'RequirementDefinition' && !!element.name && inScope(element));

    /** Cards of Structure, Behavior and Analysis: definitions and usages of a package (or what a view exposes). */
    const cards = ordered.filter(element => {
        if (scope.kind === 'requirements' || !cardArea(element) || (!element.declaredName && !element.name) || !inScope(element)) return false;
        const owner = byId.get(element.ownerId ?? '');
        if (!owner || isPackage(owner) || isDefinition(element)) return true;
        return !!exposed && !ancestors(element, byId).some(item => exposed.has(item.id) && !isPackage(item));
    });

    const verifies = (caseId: string) => requirements.filter(item => item.row?.cells.some(cell => cell.caseId === caseId));
    const cases = ordered.filter(element => /^VerificationCase(Definition|Usage)$/.test(element['@type']) && !!element.name
        && (inScope(element) || verifies(element.id).length > 0));

    const anchors = new Map<string, string>();
    const position = new Map(elements.map((element, index) => [element.id, index]));
    for (const element of [...requirements.map(item => item.element), ...requirementDefinitions, ...cards, ...cases.filter(inScope)]) {
        anchors.set(element.id, `el-${position.get(element.id)}`);
    }
    for (const view of views) anchors.set(view.id, `view-${position.get(view.id)}`);
    for (const { viewpoint, views: answering } of viewpoints) {
        if (answering.some(view => anchors.has(view.id))) anchors.set(viewpoint.id, `vp-${position.get(viewpoint.id)}`);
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
    const section = (title: string) => numbering.heading(3, `${chapters}.${++sections}`, title);

    return {
        input, model: { elements, byId, files: input.files }, byId, own, ordered, views, viewpoints, framing, exposed, inScope, requirements, requirementIds, requirementDefinitions,
        cards, cases, verifies, anchors, link, links, refs, packagePath, lineage: (element: KernelElement) => lineage(element, byId),
        numbering, table, chapter, laterChapter, section,
    };
}

export type Context = ReturnType<typeof createContext>;
