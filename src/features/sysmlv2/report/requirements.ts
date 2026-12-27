/** The requirements with their evidence, and the verification matrix with its cases. */
import type { KernelElement, MatrixCell } from '../client/types';
import { parseToolUri } from '../verification/runVerification';
import { nativeId } from '../ui/stateMachine';
import { childrenOf, displayName, isPackage } from '../ui/model';
import { generalProjection, isStructural } from '../ui/diagrams/projection';
import { diagramSvg } from './diagramSvg';
import { badge, esc, readable, utc, valueText, verdictOf, type Context, type Requirement, type Verdict } from './context';
import { byPackage, kindOf } from './elements';
import { figure, viewBlock } from './views';

/** Parts of an URI that say nothing to a reader. */
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

const facts = (list: [string, string][]) => {
    const used = list.filter(([, value]) => value);
    return used.length ? `<dl class="facts">${used.map(([term, value]) => `<dt>${term}</dt><dd>${value}</dd>`).join('')}</dl>` : '';
};

const constraintsOf = (context: Context, element: KernelElement) => childrenOf(element, context.byId)
    .filter(child => child.role === 'assume' || child.role === 'require')
    .flatMap(child => {
        const reference = child.references[0];
        const text = child.expression ? `<code>${esc(readable(child.expression))}</code>`
            : reference ? context.link(reference.targetId, reference.name) : esc(child.doc ?? child.declaredName ?? (child['@type'] === 'RequirementUsage' ? child.name : ''));
        return text ? [`<li>${child.role === 'assume' ? 'Assume' : 'Require'}: ${text}</li>`] : [];
    });

const measured = (cell: Pick<MatrixCell, 'constraints'>) => [...new Set(cell.constraints.flatMap(constraint =>
    constraint.operands.map(operand => `${operand.name} = ${valueText(operand.value, operand.unit)}`)))];

/** What one case says about a requirement. */
function evidence(context: Context, item: Requirement, cell: MatrixCell): { verdict: Verdict; values: string[]; reason: string } {
    const judgement = context.input.judgement!;
    const row = item.row!;
    const verdict = verdictOf(judgement.shown(row, cell));
    const usable = judgement.current || !judgement.toolCases.has(cell.caseId);
    let reason = verdict === 'undetermined' ? judgement.reason(row, cell) || 'The kernel gave no result for it.' : '';
    if (verdict === 'stale') reason = `Was ${String(judgement.previous(row, cell.caseId)?.verdict).toUpperCase()} in the run of ${utc(judgement.record!.at)}. The model changed since then.`;
    if (verdict === 'fail' && usable && cell.message) reason = cell.message;
    return { verdict, values: usable ? measured(cell) : [], reason };
}

/** In one line why a requirement needs attention. */
export function summaryReason(context: Context, item: Requirement): string {
    if (item.verdict === 'undetermined' || item.verdict === 'stale') return item.why;
    if (item.verdict === 'not-verified') return 'No verification case verifies this requirement.';
    const failing = (item.row?.cells ?? []).map(cell => ({ cell, ...evidence(context, item, cell) })).filter(found => found.verdict === 'fail');
    const text = failing.map(found => {
        const name = context.byId.get(found.cell.caseId)?.name ?? 'a case';
        return `Failed by ${name}${found.values.length ? ` (${found.values.join(', ')})` : ''}.`;
    }).join(' ');
    return text || 'The linked design does not meet it.';
}

function statementOf(item: Requirement) {
    return item.row?.statement ?? item.element.doc ?? '';
}

const satisfiers = (context: Context, item: Requirement) => context.links(item.row?.satisfiedBy ?? []);
const verifiers = (context: Context, item: Requirement) => context.links(item.row?.verifiedBy ?? []);

function card(context: Context, item: Requirement): string {
    const { element, row } = item;
    const subject = childrenOf(element, context.byId).find(child => child.role === 'subject');
    const constraints = constraintsOf(context, element);
    const cells = context.input.judgement ? row?.cells ?? [] : [];
    const design = row?.design;
    return `<div class="card req-card depth-${Math.min(item.depth, 4)}" data-element="${esc(element.qualifiedName ?? item.title)}" id="${context.anchors.get(element.id)}">`
        + `<h4>${esc(item.title)} ${badge(item.verdict)}</h4>`
        + context.pathLine(element)
        + (statementOf(item) ? `<p class="statement">${esc(statementOf(item))}</p>` : '')
        + (item.why ? `<p class="why">${esc(item.why)}</p>` : '')
        + (constraints.length ? `<ul class="constraints">${constraints.join('')}</ul>` : '')
        + facts([
            ['Defined by', context.refs(element.types)],
            ['Subject', subject ? `${esc(displayName(subject, context.byId))}${subject.types.length ? ` : ${context.refs(subject.types)}` : ''}` : ''],
            ['Satisfied by', satisfiers(context, item)],
            ['Verified by', verifiers(context, item)],
            ['Derived from', context.links(row?.derivedFrom ?? [])],
            ['Refined by', context.links(row?.refinedBy ?? [])],
            ['Allocated to', context.links(row?.allocatedTo ?? [])],
        ])
        + (cells.length ? `<ul class="evidence">${cells.map(cell => {
            const found = evidence(context, item, cell);
            return `<li>${context.link(cell.caseId)}: ${badge(found.verdict)}`
                + (found.values.length ? ` <span class="values">${esc(found.values.join(', '))}</span>` : '')
                + (found.reason && found.reason !== item.why ? ` <span class="why">${esc(found.reason)}</span>` : '') + '</li>';
        }).join('')}</ul>` : '')
        + (design ? `<p>Judged on the linked design: ${badge(verdictOf(String(design.verdict)))} ${esc(measured(design).join(', '))} ${esc(design.message)}</p>` : '')
        + '</div>';
}

function definitionCard(context: Context, element: KernelElement): string {
    const constraints = constraintsOf(context, element);
    return `<div class="card" data-element="${esc(element.qualifiedName)}" id="${context.anchors.get(element.id)}">`
        + `<h4>${esc(displayName(element, context.byId))} <span class="kind">${esc(kindOf(element))}</span></h4>`
        + context.pathLine(element)
        + (element.doc ? `<p class="statement">${esc(element.doc)}</p>` : '')
        + (constraints.length ? `<ul class="constraints">${constraints.join('')}</ul>` : '')
        + facts([['Specializes', context.refs(element.specializes)]])
        + '</div>';
}

const specifications = (context: Context, heading = context.section) =>
    byPackage(context, context.requirements, item => item.element, group => group.map(item => card(context, item)).join(''), heading)
    + (context.requirementDefinitions.length
        ? heading('Requirement definitions') + context.requirementDefinitions.map(element => definitionCard(context, element)).join('') : '');

function overviewTable(context: Context): string {
    const { reasons } = context;
    const why = (id: string) => (reasons?.get(id) ?? []).map(item => `${item.word} ${context.link(item.id)}`).join('; ');
    return context.table('Requirements and their verdicts',
        ['Id', 'Name', 'Statement', 'Satisfied by', 'Verified by', 'Verdict', 'Why here'], context.requirements.map(item => [
            esc(item.element.shortName ?? item.row?.reqId), `<span class="ind-${Math.min(item.depth, 4)}">${context.link(item.element.id)}</span>`,
            esc(statementOf(item)), satisfiers(context, item), verifiers(context, item), badge(item.verdict), why(item.element.id),
        ]), 'overview');
}

/** A figure for each package: its requirements and, with `others`, the elements related to them. */
async function packageFigures(context: Context, key: string, others: (item: Requirement) => string[]): Promise<string> {
    const { byId, input, requirements } = context;
    const groups = new Map<string, Requirement[]>();
    for (const item of requirements) {
        const path = context.packagePath(item.element) || 'Model';
        groups.set(path, [...(groups.get(path) ?? []), item]);
    }
    let html = '';
    let index = 0;
    for (const [path, group] of groups) {
        const related = [...new Set(group.flatMap(others))].flatMap(id => byId.get(id) ?? []);
        if (key === 'assigned' && !related.length) continue;
        const projection = generalProjection([...group.map(item => item.element), ...related], input.elements, byId);
        const caption = `${path}: ${key === 'only' ? 'requirements' : 'requirements and assigned elements'}`;
        const drawn = figure(await diagramSvg(projection, {}, `req-${key}-${index++}`, caption, context.symbolAnchor), caption, new Set(group.map(statementOf)));
        html += `<div class="keep${drawn.wide ? ' wide' : ''}">${context.subsection(path)}${drawn.first}</div>${drawn.rest}`;
    }
    return html;
}

/** Elements that satisfy, verify, refine or are allocated to a requirement. */
const assignedTo = (context: Context, item: Requirement) => [
    ...context.stated(item.element, 'satisfy'), ...context.stated(item.element, 'verify'),
    ...item.row?.refinedBy ?? [], ...item.row?.allocatedTo ?? [],
];

/** The requirements under each element that satisfies them, then those nothing satisfies. */
function byElement(context: Context): string {
    const { byId, requirements, link } = context;
    const groups = new Map<string, Requirement[]>();
    const open: Requirement[] = [];
    for (const item of requirements) {
        const by = context.stated(item.element, 'satisfy');
        if (!by.length) open.push(item);
        by.forEach(id => groups.set(id, [...(groups.get(id) ?? []), item]));
    }
    const structural = (owner: KernelElement) => childrenOf(owner, byId).filter(child => isStructural(child) && !!child.declaredName);
    const related = (element: KernelElement) => {
        const owner = byId.get(element.ownerId ?? '');
        const parents = [...(owner && !isPackage(owner) ? [owner.id] : []), ...context.own.filter(item =>
            !isPackage(item) && childrenOf(item, byId).some(child => !child.role && child.types.some(ref => ref.targetId === element.id))).map(item => item.id)];
        const definition = element.types.map(ref => byId.get(ref.targetId ?? '')).find(Boolean);
        const children = [...structural(element), ...(definition ? structural(definition) : [])];
        const names = (ids: string[]) => ids.map(id => link(id)).filter(Boolean).join(', ');
        return [parents.length ? `Parent: ${names(parents)}` : '', children.length ? `Children: ${names(children.map(child => child.id))}` : ''].filter(Boolean).join(' &#183; ');
    };
    const rows: string[][] = [];
    const classes: string[] = [];
    const group = (title: string, about: string, list: Requirement[]) => {
        rows.push([title, about, '']);
        classes.push('req-group');
        for (const item of list) {
            rows.push([esc(item.element.shortName ?? item.row?.reqId), link(item.element.id), badge(item.verdict)]);
            classes.push('');
        }
    };
    for (const [id, list] of groups) {
        const element = byId.get(id)!;
        group(`${link(id)} <span class="kind">${esc(kindOf(element))}</span>`, related(element), list);
    }
    if (open.length) group('Not satisfied', '', open);
    return context.table('Requirements by element', ['Element / Id', 'Requirement', 'Verdict'], rows, 'req-by-block', classes);
}

/** The requirements report: the sections of the SysML v1 one. */
async function requirementSections(context: Context): Promise<string> {
    const part = (key: string, title: string, body: string) => body ? `<section data-section="${key}">${title}${body}</section>` : '';
    const titled = async (key: string, title: string, body: () => string | Promise<string>) => {
        const heading = context.section(title);
        return part(key, heading, await body());
    };
    let html = '';
    if (context.views.length) {
        html += await titled('diagrams', 'Diagrams', async () => {
            let out = '';
            for (const view of context.views) out += await viewBlock(context, view, context.subsection);
            return out;
        });
    }
    if (context.requirements.length) {
        html += await titled('table', 'Requirement table', () => overviewTable(context));
        html += await titled('only', 'Requirements only', () => packageFigures(context, 'only', () => []));
        if (context.requirements.some(item => assignedTo(context, item).length)) {
            html += await titled('assigned', 'Assigned elements', () => packageFigures(context, 'assigned', item => assignedTo(context, item)));
        }
        html += await titled('by-element', 'By element', () => byElement(context));
    }
    return html + await titled('specifications', 'Specifications', () => specifications(context, context.subsection));
}

export async function requirementChapter(context: Context): Promise<string> {
    const { requirements, requirementDefinitions: definitions } = context;
    if (!requirements.length && !definitions.length) return '';
    return context.laterChapter('requirements', 'Requirements', async () => {
        if (context.input.scope.kind === 'requirements') return requirementSections(context);
        return (requirements.length ? context.section('Overview') + overviewTable(context) : '') + specifications(context);
    });
}

const CASES_PER_TABLE = 6;

export function verificationChapter(context: Context): string {
    const { cases, requirements, input, byId } = context;
    if (!cases.length) return '';
    const judgement = input.judgement;
    return context.chapter('verification', 'Verification', () => {
        const groups = Array.from({ length: Math.ceil(cases.length / CASES_PER_TABLE) }, (_, i) => cases.slice(i * CASES_PER_TABLE, (i + 1) * CASES_PER_TABLE));
        const matrix = requirements.length && judgement ? context.section('Matrix') + groups.map((group, index) => context.table(
            `Verification matrix${groups.length > 1 ? `, part ${index + 1} of ${groups.length}` : ''}`,
            ['Requirement', ...group.map(item => displayName(item, byId))],
            requirements.filter(item => group.some(c => item.row?.cells.some(cell => cell.caseId === c.id))).map(item => [
                context.link(item.element.id, item.title),
                ...group.map(c => {
                    const cell = item.row!.cells.find(found => found.caseId === c.id);
                    return cell ? badge(verdictOf(judgement.shown(item.row!, cell))) : '';
                }),
            ]), 'matrix')).join('') : '';
        return matrix + context.section('Verification cases') + cases.map(element => caseCard(context, element)).join('');
    });
}

function caseCard(context: Context, element: KernelElement): string {
    const { input, byId } = context;
    const judgement = input.judgement;
    const found = context.verifies(element.id);
    const listed = judgement?.matrix?.cases.find(item => item.id === element.id);
    const run = judgement?.record?.runs.find(item => item.caseId === element.id);
    const current = judgement?.current ? run : undefined;
    const uri = current?.uri ?? listed?.tool?.uri;
    const parsed = uri ? parseToolUri(uri) : null;
    const chart = parsed?.kind === 'sm' ? context.own.find(item => item['@type'] === 'StateDefinition' && nativeId(item) === parsed.id) : undefined;
    const verdicts = found.map(item => verdictOf(judgement!.shown(item.row!, item.row!.cells.find(cell => cell.caseId === element.id))));
    const result = (['fail', 'stale', 'undetermined', 'pass'] as const).find(verdict => verdicts.includes(verdict));
    const specified = context.anchors.has(element.id);
    return `<div class="card"${specified ? ` data-element="${esc(element.qualifiedName)}" id="${context.anchors.get(element.id)}"` : ''}>`
        + `<h4>${esc(displayName(element, byId))} ${result ? badge(result) : ''}</h4>`
        + (specified ? context.pathLine(element) : '')
        + (element.doc ? `<p>${esc(element.doc)}</p>` : '')
        + facts([
            ['Tool', esc(current?.tool ?? listed?.tool?.toolName)],
            ['Model', chart ? context.link(chart.id) : uri && !UUID.test(uri) ? esc(uri) : ''],
            ['Stop time', current ? `${esc(current.stopTime)} s` : ''],
            ['Step', current ? `${esc(current.step)} s` : ''],
            ['Measured', current ? esc(Object.entries(current.measured).map(([name, value]) => `${name} = ${valueText(value)}`).join(', ')) : ''],
            ['Run', current ? utc(judgement!.record!.at) : run ? `${utc(judgement!.record!.at)}, before the model changed` : ''],
            ['Message', esc(current?.message)],
            ['Verifies', context.links(found.map(item => item.element.id))],
        ])
        + '</div>';
}
