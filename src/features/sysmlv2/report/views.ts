/** Views and viewpoints: the overview, a chapter for each viewpoint and the views with their figures. */
import type { KernelElement } from '../client/types';
import { childrenOf, displayName, featureLine, typingSuffix } from '../ui/model';
import { viewContent } from '../ui/diagrams/viewContent';
import { relationshipsOf, sequenceModel, VIEW_KINDS } from '../ui/diagrams/projection';
import { EDGE_STYLES } from '../ui/notation/notation';
import { esc, isAnnotation, readable, type Context } from './context';
import { diagramSvg, sequenceSvg, type Figure } from './diagramSvg';
import { kindOf } from './elements';
import { interested, unframedConcerns, type Framing } from './viewpoints';

/** Wider than this, the text of a figure on a portrait page prints below 6 pt. */
const WIDE = 900;

type Answering = Framing & { views: KernelElement[] };

const stakeholders = (context: Context, list: Framing['stakeholders']) => context.refs(list);
/** What a view shows: `first` stays with the heading in print. */
export interface Drawn { first: string; rest: string; wide?: boolean }

const block = (svg: string, wide: boolean, caption: string) =>
    `<figure class="report-figure${wide ? ' figure-wide' : ''}">${svg}<figcaption class="report-figure-caption">${esc(caption)}</figcaption></figure>`;

/** `printed`: texts that a table of the view gives in full. */
export function figure(drawn: Figure, caption: string, printed: Set<string>): Drawn {
    // A tall diagram prints larger on an upright page.
    const wide = drawn.width > WIDE && drawn.width > drawn.height;
    const missing = drawn.shortened.filter(text => !printed.has(text));
    return {
        wide,
        first: block(drawn.svg, wide, caption),
        rest: drawn.details.map((part, index) => block(part.svg, part.wide, `${caption}, part ${index + 1} of ${drawn.details.length}`)).join('')
            + (missing.length ? `<div class="full-text">Shortened in the figure:<ul>${missing.map(text => `<li>${esc(text)}</li>`).join('')}</ul></div>` : ''),
    };
}

const listable = (element: KernelElement) => !element.isLibrary && !isAnnotation(element) && !!(element.declaredName || element.name);

/** The drawing or the tables of one view. */
async function drawing(context: Context, view: KernelElement, prefix: string): Promise<Drawn> {
    const { byId, input, table, link } = context;
    const { kind, shown, needsContext, context: of, projection } = viewContent(view, context.model);
    const name = displayName(view, byId);
    const label = VIEW_KINDS.find(item => item.id === kind)!.label;
    const listed = shown.filter(listable);
    const exposedTable = () => table(`Elements exposed by ${name}`, ['Name', 'Kind', 'Description'],
        listed.map(item => [link(item.id), esc(kindOf(item)), esc(item.doc)]));
    const note = (text: string): Drawn => ({ first: `<p class="note">${esc(text)}</p>`, rest: '' });
    const tables = (...list: string[]): Drawn => ({ first: list[0], rest: list.slice(1).join('') });
    if (!shown.length) return note('This view exposes nothing.');
    if (kind === 'GridView') {
        const ids = new Set(shown.map(item => item.id));
        return tables(table(`${name}: elements`, ['Name', 'Kind', 'Defined by', 'Id', 'Description'],
            listed.map(item => [link(item.id), esc(kindOf(item)), context.refs(item.types), esc(item.shortName), esc(item.doc)])),
            table(`${name}: relationships`, ['From', 'Relationship', 'To'], relationshipsOf(input.elements, byId)
                .filter(relation => ids.has(relation.source) || ids.has(relation.target))
                .map(relation => [link(relation.source), esc(EDGE_STYLES[relation.kind].label ?? relation.kind), link(relation.target)])));
    }
    if (kind === 'BrowserView') {
        const ids = new Set(listed.map(item => item.id));
        const rows: string[][] = [];
        const add = (item: KernelElement, depth: number) => {
            rows.push([`<span class="ind-${Math.min(depth, 4)}">${link(item.id)}</span>`, esc(kindOf(item)), esc(typingSuffix(item))]);
            childrenOf(item, byId).filter(child => ids.has(child.id)).forEach(child => add(child, depth + 1));
        };
        listed.filter(item => !ids.has(item.ownerId ?? '')).forEach(item => add(item, 0));
        return tables(table(`${name}: model tree`, ['Name', 'Kind', 'Type'], rows));
    }
    if (kind === 'GeometryView') {
        const items = shown.filter(item => /^(Part|Item)(Usage|Definition)$/.test(item['@type']));
        return tables(table(`${name}: spatial items`, ['Name', 'Type', 'Attributes'], items.map(item => {
            const definition = item.types.map(ref => byId.get(ref.targetId ?? '')).find(Boolean);
            const attributes = [...childrenOf(item, byId), ...(definition ? childrenOf(definition, byId) : [])].filter(child => /Attribute|Item|Part/.test(child['@type']));
            return [link(item.id), context.refs(item.types), attributes.map(child => esc(featureLine(child, byId))).join('<br/>')];
        })), exposedTable());
    }
    let body: Drawn;
    const printed = new Set(listed.map(item => (item.doc ?? '').replace(/\s+/g, ' ').trim()));
    if (needsContext && !of) body = note(`Nothing this view exposes can be shown as a ${label}.`);
    else if (kind === 'SequenceView') {
        const { lifelines, messages } = sequenceModel(of!, byId);
        body = lifelines.length ? figure(sequenceSvg(lifelines, messages, byId, prefix, `${name}, ${label}`, context.symbolAnchor), `${name} (${label})`, printed)
            : note(`${displayName(of!, byId)} has no parts to show as lifelines.`);
    } else if (!projection.nodes.length) body = note('There is nothing to draw.');
    else body = figure(await diagramSvg(projection, input.layouts[view.id] ?? {}, prefix, `${name}, ${label}`, context.symbolAnchor), `${name} (${label})`, printed);
    return { ...body, rest: body.rest + exposedTable() };
}

export async function viewBlock(context: Context, view: KernelElement, headed = context.section): Promise<string> {
    const { byId, framing } = context;
    const heading = headed(displayName(view, byId));
    const anchor = context.anchors.get(view.id)!;
    const chain = context.lineage(view);
    const stated = chain.flatMap(item => childrenOf(item, byId));
    const filters = [...new Set(stated.filter(child => child.role === 'filter').map(child => child.expression ?? child.body ?? '').filter(Boolean))];
    // Conditions left open, those in the brackets of an expose included.
    const undecided = new Set(childrenOf(view, byId).flatMap(child => child.undecidedFilters ?? []));
    const renders = [...new Set(stated.filter(child => child.role === 'render').map(child => child.types[0]?.name ?? child.references[0]?.name ?? child.name ?? '').filter(Boolean))];
    const answered = framing.get(view.id)!.map(item => context.link(item.viewpoint.id)).join(', ');
    const label = VIEW_KINDS.find(item => item.id === viewContent(view, context.model).kind)!.label;
    const purpose = chain.map(item => item.doc).find(Boolean);
    const drawn = await drawing(context, view, anchor);
    return `<div class="view" data-view="${esc(view.qualifiedName ?? displayName(view, byId))}" id="${anchor}">`
        + `<div class="keep${drawn.wide ? ' wide' : ''}">${heading}<p class="path-line">${esc(label)}${answered ? `. Answers ${answered}` : ''}</p>`
        + (purpose ? `<p>${esc(purpose)}</p>` : '')
        + `${drawn.first}</div>${drawn.rest}`
        + [...new Set([...filters, ...undecided])].map(text => `<p class="note">Filter of this view: <code>${esc(readable(text))}</code>. ${undecided.has(text)
            ? 'ADIA cannot evaluate it, so elements it would leave out may be shown.' : 'Only exposed elements that meet it are shown.'}</p>`).join('')
        + renders.map(text => `<p class="note">Rendering named by the model: ${esc(text)}. The report uses ADIA's notation.</p>`).join('')
        + '</div>';
}

/** The table of all viewpoints and what is missing between viewpoints and views. */
function overview(context: Context): string {
    const { viewpoints, views, framing, byId, table, link } = context;
    const loose = unframedConcerns(context.input.elements, byId);
    if (!viewpoints.length && !views.length && !loose.length) return '';
    return context.chapter('viewpoints', 'Views and viewpoints', () => {
        const unframed = views.filter(view => !framing.get(view.id)!.length);
        const empty = views.filter(view => !viewContent(view, context.model).shown.length);
        const gaps = [
            ...viewpoints.filter(item => !item.views.length).map(item => `Viewpoint ${link(item.viewpoint.id)} has no view.`),
            ...loose.map(({ element, text }) => `Concern ${esc(displayName(element, byId))} is framed by no viewpoint.${text ? ` ${esc(text)}` : ''}`),
            ...(unframed.length ? [`Views without a viewpoint: ${context.links(unframed.map(view => view.id))}.`] : []),
            ...(empty.length ? [`Views without content: ${context.links(empty.map(view => view.id))}.`] : []),
        ];
        return (viewpoints.length ? table('Viewpoints', ['Viewpoint', 'Purpose', 'Stakeholders', 'Concerns', 'Views'], viewpoints.map(item => [
            link(item.viewpoint.id, displayName(item.viewpoint, byId)), esc(item.purpose), stakeholders(context, interested(item)),
            item.concerns.map(concern => esc(concern.name)).join(', '),
            item.views.length ? context.links(item.views.map(view => view.id)) : 'No view',
        ])) : '<p>The model states no viewpoint.</p>')
            + (gaps.length ? `<h4>Gaps</h4><ul>${gaps.map(gap => `<li>${gap}</li>`).join('')}</ul>` : '')
            + (views.length ? `<p>${views.length} ${views.length === 1 ? 'view' : 'views'} in the model.</p>` : '');
    });
}

export async function viewChapters(context: Context): Promise<string> {
    const { views, viewpoints, framing, byId, table, input } = context;
    // The requirements report draws its views in its requirements chapter.
    if (input.scope.kind === 'requirements') return '';
    let html = input.scope.kind === 'full' ? overview(context) : '';
    const described = new Set<string>();
    const blocks = async (list: KernelElement[]) => {
        const out: string[] = [];
        for (const view of list) {
            if (described.has(view.id)) out.push(`<p>View ${context.link(view.id)} is described above.</p>`);
            else {
                described.add(view.id);
                out.push(await viewBlock(context, view));
            }
        }
        return out.join('');
    };
    for (const item of viewpoints as Answering[]) {
        const answering = views.filter(view => item.views.includes(view));
        if (!answering.length) continue;
        const name = displayName(item.viewpoint, byId);
        const facts = [['Purpose', esc(item.purpose)], ['Stakeholders', stakeholders(context, interested(item))]].filter(([, value]) => value);
        html += await context.laterChapter('viewpoint', `Viewpoint: ${name}`, async () =>
            (facts.length ? `<dl class="facts">${facts.map(([term, value]) => `<dt>${term}</dt><dd>${value}</dd>`).join('')}</dl>` : '')
            + table(`Concerns of ${name}`, ['Concern', 'Question', 'Stakeholders'],
                item.concerns.map(concern => [esc(concern.name), esc(concern.text), stakeholders(context, concern.stakeholders)]))
            + await blocks(answering), context.anchors.get(item.viewpoint.id)!);
    }
    const unframed = views.filter(view => !framing.get(view.id)!.length);
    if (unframed.length) html += await context.laterChapter('views-unframed', 'Views without a viewpoint', () => blocks(unframed));
    return html;
}
