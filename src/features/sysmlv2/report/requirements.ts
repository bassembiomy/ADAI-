/** The requirements with their evidence, and the verification matrix with its cases. */
import type { KernelElement, MatrixCell } from '../client/types';
import { parseToolUri } from '../verification/runVerification';
import { nativeId } from '../ui/stateMachine';
import { childrenOf, displayName } from '../ui/model';
import { badge, esc, readable, utc, valueText, verdictOf, type Context, type Requirement, type Verdict } from './context';
import { byPackage, kindOf } from './elements';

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
        + (element.doc ? `<p class="statement">${esc(element.doc)}</p>` : '')
        + (constraints.length ? `<ul class="constraints">${constraints.join('')}</ul>` : '')
        + facts([['Specializes', context.refs(element.specializes)]])
        + '</div>';
}

export function requirementChapter(context: Context): string {
    const { requirements, requirementDefinitions: definitions } = context;
    if (!requirements.length && !definitions.length) return '';
    return context.chapter('requirements', 'Requirements', () => {
        const overview = requirements.length ? context.section('Overview') + context.table('Requirements and their verdicts',
            ['Id', 'Name', 'Statement', 'Satisfied by', 'Verified by', 'Verdict'], requirements.map(item => [
                esc(item.element.shortName ?? item.row?.reqId), `<span class="ind-${Math.min(item.depth, 4)}">${context.link(item.element.id)}</span>`,
                esc(statementOf(item)), satisfiers(context, item), verifiers(context, item), badge(item.verdict),
            ]), 'overview') : '';
        return overview
            + byPackage(context, requirements, item => item.element, group => group.map(item => card(context, item)).join(''))
            + (definitions.length ? context.section('Requirement definitions') + definitions.map(element => definitionCard(context, element)).join('') : '');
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
    const specified = context.inScope(element);
    return `<div class="card"${specified ? ` data-element="${esc(element.qualifiedName)}" id="${context.anchors.get(element.id)}"` : ''}>`
        + `<h4>${esc(displayName(element, byId))} ${result ? badge(result) : ''}</h4>`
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
