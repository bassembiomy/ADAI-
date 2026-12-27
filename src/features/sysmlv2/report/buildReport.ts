/** The report of a SysML v2 project as one HTML document (docs/sysmlv2/REPORT.md). The same input gives the same text. */
import type { Diagnostic } from '../client/types';
import { REPORT_NAV_BAR, REPORT_NAV_SCRIPT } from '../../reporting/systemReport/reportNavigation';
import { SYSTEM_REPORT_CSS } from '../../reporting/systemReport/reportStyles';
import { ancestors, displayName, userFiles } from '../ui/model';
import { badge, createContext, esc, utc, type Context, type SysmlV2ReportInput, type Verdict } from './context';
import { elementChapters, kindOf } from './elements';
import { requirementChapter, summaryReason, verificationChapter } from './requirements';
import { V2_REPORT_CSS } from './styles';
import { viewChapters } from './views';

export type { ReportScope, SysmlV2ReportInput } from './context';

const COUNTS: [string, string][] = [['total', 'Requirements'], ['pass', 'Passed'], ['fail', 'Failed'], ['undetermined', 'Undetermined'], ['stale', 'Stale'], ['not-verified', 'Not verified']];
const PER_GROUP = 15;
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
const SEVERITIES = [['error', 'Errors'], ['warning', 'Warnings'], ['info', 'Information']] as const;

const countOf = (context: Context, verdict: string) => context.requirements.filter(item => verdict === 'total' || item.verdict === verdict).length;

/** The messages of the scope. Errors of the model always count: they put every result in doubt. */
function diagnosticsOf(context: Context): Diagnostic[] {
    const { input, byId, exposed, requirementIds } = context;
    if (input.scope.kind === 'full') return input.diagnostics;
    return input.diagnostics.filter(item => {
        if (item.severity === 'error') return true;
        const element = byId.get(item.elementId ?? '');
        if (!element) return false;
        if (!exposed) return [element, ...ancestors(element, byId)].some(owner => requirementIds.has(owner.id));
        // What a requirement contains is a requirement of its own.
        for (const owner of [element, ...ancestors(element, byId)]) {
            if (exposed.has(owner.id)) return true;
            if (/Requirement/.test(owner['@type'])) return false;
        }
        return false;
    });
}

function attention(context: Context, diagnostics: Diagnostic[]): string {
    const group = (items: string[], chapter: string) => [
        ...items.slice(0, PER_GROUP).map(item => `<li>${item}</li>`),
        ...(items.length > PER_GROUP ? [`<li><a href="#ch-${chapter}">and ${items.length - PER_GROUP} more</a></li>`] : []),
    ].join('');
    const errors = diagnostics.filter(item => item.severity === 'error').map(item =>
        `<strong>Error</strong> <a href="#ch-issues">${esc(item.message)}</a> (${esc(item.file)}:${item.line})`);
    const of = (verdict: Verdict) => context.requirements.filter(item => item.verdict === verdict)
        .map(item => `${badge(verdict)} ${context.link(item.element.id, item.title)}: ${esc(summaryReason(context, item))}`);
    const list = group(errors, 'issues') + (['fail', 'stale', 'undetermined', 'not-verified'] as const).map(verdict => group(of(verdict), 'requirements')).join('');
    return list ? `<ul class="attention">${list}</ul>` : '<p class="attention">Nothing needs attention.</p>';
}

function stateOfResults(context: Context): string {
    const total = context.requirements.length;
    if (!total) return 'No requirements in this report.';
    const parts = (['pass', 'fail', 'undetermined', 'stale', 'not-verified'] as const).filter(verdict => countOf(context, verdict))
        .map(verdict => `${countOf(context, verdict)} ${COUNTS.find(([key]) => key === verdict)![1].toLowerCase()}`);
    return `${plural(total, 'requirement')}: ${parts.join(', ')}.`;
}

function summary(context: Context, diagnostics: Diagnostic[]): string {
    const { input } = context;
    const judgement = input.judgement;
    const errors = diagnostics.filter(item => item.severity === 'error').length;
    const alerts: [string, string][] = [];
    if (input.scope.kind === 'requirements' && !context.requirements.length) {
        alerts.push(['', input.scope.viewIds
            ? 'There is no requirement behind the chosen views: they expose none, and nothing they expose satisfies or verifies one.'
            : 'There is no requirement in the model.']);
    }
    if (errors) alerts.push(['error', `The model has ${plural(errors, 'error')}. Parts of it are not understood, so results may be wrong or missing.`]);
    if (input.drafts?.length) alerts.push(['', `Text in ${input.drafts.join(', ')} is typed but not applied. It is not in this report.`]);
    if (!judgement) alerts.push(['', 'The verification matrix was not available. No requirement is judged.']);
    else if (judgement.failed) alerts.push(['error', judgement.failed]);
    else if (judgement.stale) alerts.push(['', `The last verification run${judgement.record ? ` (${utc(judgement.record.at)})` : ''} is older than the model. Its results are not counted as passed.`]);
    return context.chapter('summary', 'Summary', () =>
        alerts.map(([kind, text]) => `<p class="alert ${kind}">${esc(text)}</p>`).join('')
        + `<div class="counts">${COUNTS.map(([key, label]) => `<div class="count ${key}"><b data-count="${key}">${countOf(context, key)}</b><span>${label}</span></div>`).join('')}</div>`
        + '<h4>Needs attention</h4>' + attention(context, diagnostics)
        + '<h4>How to read this report</h4>'
        + '<p>PASS: the checks hold. FAIL: a check does not hold. UNDETERMINED: it cannot be decided, and the reason is given.<br/>'
        + 'STALE: the result is older than the model. NOT VERIFIED: no verification case checks the requirement.<br/>'
        + 'Each element is described once. Its name elsewhere links there.</p>');
}

const UNSATISFIED = 'REQUIREMENT_UNSATISFIED';
const UNVERIFIED = 'REQUIREMENT_UNVERIFIED';

/** One card for all messages of a kind: what they share once, then their places. */
function messageCard(context: Context, list: Diagnostic[]): string {
    const [first] = list;
    const common = (key: 'reason' | 'fix') => list.every(item => item[key] === first[key]);
    const element = (item: Diagnostic) => {
        const found = context.byId.get(item.elementId ?? '');
        return found && (found.name || found.declaredName) ? `${context.link(found.id)}, ` : '';
    };
    const facts = (item: Diagnostic, shared: boolean) => ([['reason', 'Why it matters'], ['fix', 'Fix']] as const)
        .filter(([key]) => item[key] && common(key) === shared)
        .map(([key, term]) => `<dt>${term}</dt><dd>${esc(item[key])}</dd>`).join('');
    const shared = facts(first, true);
    return `<div class="card issue"><h4>${esc(first.title ?? first.message)}</h4>`
        + (shared ? `<dl class="facts">${shared}</dl>` : '')
        + `<ul class="places">${list.map(item => `<li>${item.title ? `${esc(item.message)} ` : ''}<span class="place">(${element(item)}${esc(item.file)}:${item.line})</span>`
            + `${facts(item, false) ? `<dl class="facts">${facts(item, false)}</dl>` : ''}</li>`).join('')}</ul></div>`;
}

function issues(context: Context, diagnostics: Diagnostic[]): string {
    const open = (list: Context['requirements']) => context.links(list.map(item => item.element.id));
    const said = (code: string, id: string) => diagnostics.some(item => item.code === code && item.elementId === id);
    const unsatisfied = context.requirements.filter(item => item.row && !item.row.satisfiedBy.length && !item.row.allocatedTo.length && !said(UNSATISFIED, item.element.id));
    const unverified = context.requirements.filter(item => item.verdict === 'not-verified' && !said(UNVERIFIED, item.element.id));
    if (!diagnostics.length && !unsatisfied.length && !unverified.length) return '';
    return context.chapter('issues', 'Open points', () => SEVERITIES.map(([severity, title]) => {
        const list = diagnostics.filter(item => item.severity === severity);
        if (!list.length) return '';
        const kinds = new Map<string, Diagnostic[]>();
        for (const item of list) {
            const key = `${item.code}\n${item.title ?? item.message}`;
            kinds.set(key, [...(kinds.get(key) ?? []), item]);
        }
        return context.section(`${title} (${list.length})`) + [...kinds.values()].map(group => messageCard(context, group)).join('');
    }).join('')
        + (unsatisfied.length || unverified.length ? context.section('Gaps in the model')
            + (unsatisfied.length ? `<p>Not satisfied by any element: ${open(unsatisfied)}.</p>` : '')
            + (unverified.length ? `<p>Not verified by any case: ${open(unverified)}.</p>` : '') : ''));
}

function appendix(context: Context): string {
    const { numbering, anchors, byId } = context;
    const heading = numbering.heading(2, 'A', 'Appendix');
    const index = [...anchors.keys()].map(id => byId.get(id)!).map(element => ({ element, name: displayName(element, byId) }))
        .sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0));
    let count = 0;
    const part = (title: string, body: () => string) => numbering.heading(3, `A.${++count}`, title) + body();
    const figures = numbering.figures.length ? part('Figures', () => numbering.listOfFigures()) : '';
    const elements = index.length ? part('Elements', () => context.table('Index of elements', ['Name', 'Kind', 'In'],
        index.map(({ element }) => [context.link(element.id), esc(kindOf(element)), esc(context.packagePath(element))]))) : '';
    const tables = numbering.tables.length ? part('Tables', () => numbering.listOfTables()) : '';
    return `<section data-chapter="appendix" id="ch-appendix">${heading}${figures}${elements}${tables}${figures || elements || tables ? '' : '<p>Nothing to list.</p>'}</section>`;
}

export async function buildSysmlV2Report(input: SysmlV2ReportInput): Promise<string> {
    const context = createContext(input);
    const diagnostics = diagnosticsOf(context);
    const { numbering } = context;
    let body = summary(context, diagnostics);
    body += await viewChapters(context);
    body += await requirementChapter(context);
    body += elementChapters(context);
    body += verificationChapter(context);
    body += issues(context, diagnostics);
    body = numbering.numberFigures(body);
    body += appendix(context);

    const scope = input.scope.kind === 'full' ? 'Full model'
        : input.scope.kind === 'requirements' ? input.scope.viewIds ? `Requirements of views: ${context.views.map(view => displayName(view, context.byId)).join(', ') || 'none found'}` : 'Requirements'
        : `By viewpoint: ${context.views.map(view => displayName(view, context.byId)).join(', ')}`;
    const run = input.judgement?.record ? utc(input.judgement.record.at) : '';
    const meta = ([
        ['Author', input.author.trim()], ['Date', utc(input.generatedAt)], ['Model files', userFiles(input.files).map(file => file.path).join(', ')],
        ['Scope', scope], ['State of results', stateOfResults(context)], ['Last verification run', run],
    ] as const).filter(([, value]) => value);
    const cover = `<header class="cover"><div class="kicker">SysML v2 report</div><h1>${esc(input.projectName)}</h1><table class="meta">`
        + `${meta.map(([term, value]) => `<tr><th>${term}</th><td>${esc(value)}</td></tr>`).join('')}</table></header>`;
    return `<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/>`
        + `<title>${esc(input.projectName)} - SysML v2 report</title><style>${SYSTEM_REPORT_CSS}${V2_REPORT_CSS}</style>${REPORT_NAV_SCRIPT}</head>`
        + `<body>${REPORT_NAV_BAR}<main class="report">${cover}<nav class="front"><h2 class="first" id="contents">Contents</h2>${numbering.tableOfContents()}</nav>${body}</main></body></html>`;
}
