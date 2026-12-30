/** Choosing what the report of a SysML v2 project holds, and making it. */
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { SysmlV2HostProps } from '../project/host';
import { useSysmlV2Model, type ModelStore } from '../ui/store';
import { useJudgement } from '../ui/panels/useJudgement';
import { displayName } from '../ui/model';
import { buildSysmlV2Report, type ReportScope } from './buildReport';
import { viewpointsOf } from './viewpoints';

export interface SysmlV2ReportDialogProps {
    host: SysmlV2HostProps;
    store?: ModelStore;
    projectName: string;
    onClose(): void;
    onReport(html: string, projectName: string): void;
    /** Opens on "By viewpoint" with exactly these views chosen. */
    initialViewIds?: string[];
}

const SCOPES: { kind: ReportScope['kind']; title: string; text: string }[] = [
    { kind: 'full', title: 'Full model', text: 'Views and viewpoints, requirements, structure, behavior, analysis and verification.' },
    { kind: 'views', title: 'By viewpoint', text: 'The chosen views and only what they expose.' },
    { kind: 'requirements', title: 'Requirements', text: 'Requirements, their verification and open points.' },
];
const field = 'ui-focus-ring w-full rounded-md border border-[var(--border-default)] bg-[var(--surface-raised)] px-2 py-1 text-sm';
const button = 'ui-focus-ring rounded-md border border-[var(--border-default)] px-4 py-1.5 text-sm font-bold disabled:opacity-50';
const help = { 'data-help-topic': 'sysml-v2-report' };

export function SysmlV2ReportDialog({ host, store: injected, projectName, onClose, onReport, initialViewIds }: SysmlV2ReportDialogProps) {
    const { elements, byId, files, diagnostics, status, analyzed, analyzedFiles, busy, drafts, store } = useSysmlV2Model(host, injected);
    const judgement = useJudgement(host, store);
    const [scope, setScope] = useState<ReportScope['kind']>(initialViewIds ? 'views' : 'full');
    const [throughViews, setThroughViews] = useState(false);
    const [name, setName] = useState(projectName);
    const [author, setAuthor] = useState('');
    /** The boxes the user set; the others are as the dialog opened. */
    const [checks, setChecks] = useState<Record<string, boolean>>({});
    const [making, setMaking] = useState(false);
    const [error, setError] = useState('');
    const title = useId();
    const card = useRef<HTMLDivElement>(null);
    const close = useRef(onClose);
    close.current = onClose;
    const closed = useRef(false);

    useEffect(() => {
        closed.current = false;
        const previous = document.activeElement as HTMLElement | null;
        card.current?.querySelector('input')?.focus();
        const escape = (event: KeyboardEvent) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            close.current();
        };
        window.addEventListener('keydown', escape, true);
        return () => {
            closed.current = true;
            window.removeEventListener('keydown', escape, true);
            previous?.focus?.();
        };
    }, []);

    const { viewpoints, views, framing } = useMemo(() => viewpointsOf(elements, byId), [elements, byId]);
    const groups = [
        ...viewpoints.filter(item => item.views.length).map(item => ({ id: item.viewpoint.id, title: displayName(item.viewpoint, byId), views: item.views })),
        { id: 'none', title: 'Views without a viewpoint', views: views.filter(view => !framing.get(view.id)!.length) },
    ].filter(group => group.views.length);
    const checked = (id: string) => checks[id] ?? initialViewIds?.includes(id) ?? true;
    const chosen = views.filter(view => checked(view.id)).map(view => view.id);
    const picking = scope === 'views' || scope === 'requirements' && throughViews;

    const unapplied = Object.keys(drafts);
    const blocked = status.state !== 'ready' ? 'The SysML v2 kernel is not ready.'
        : !analyzed || analyzedFiles !== files || busy ? 'The model is being checked.'
            : judgement.pending && !judgement.failed ? 'The verdicts are being computed.'
                : picking && !views.length ? 'The model has no views.'
                    : picking && !chosen.length ? 'Choose at least one view.' : '';

    const generate = async () => {
        setMaking(true);
        setError('');
        try {
            const html = await buildSysmlV2Report({
                projectName: name.trim() || projectName, author, generatedAt: new Date(), files, elements, diagnostics, layouts: host.project.layouts,
                judgement, drafts: unapplied,
                scope: scope === 'views' ? { kind: scope, viewIds: chosen } : picking ? { kind: 'requirements', viewIds: chosen } : { kind: scope },
            });
            if (!closed.current) onReport(html, name.trim() || projectName);
        } catch (failure) {
            console.error('The report could not be made', failure);
            if (!closed.current) {
                setError(`The report could not be made: ${(failure as Error).message}`);
                setMaking(false);
            }
        }
    };

    return createPortal(
        <div data-help-topic="sysml-v2-report" className="fixed inset-0 z-[60] flex items-center justify-center">
            <div aria-hidden="true" className="absolute inset-0 bg-[var(--surface-canvas)] opacity-70" />
            <div ref={card} role="dialog" aria-modal="true" aria-labelledby={title} data-testid="v2-report-dialog" onKeyDown={event => event.stopPropagation()}
                className="relative flex max-h-[90vh] w-[480px] max-w-[92vw] flex-col gap-3 overflow-auto rounded-lg border border-[var(--border-default)] bg-[var(--surface-panel)] p-5 text-[var(--text-primary)] shadow-2xl">
                <h2 id={title} className="text-base font-bold">SysML v2 report</h2>
                <label className="text-xs text-[var(--text-muted)]">Project name
                    <input {...help} className={field} value={name} onChange={event => setName(event.target.value)} />
                </label>
                <label className="text-xs text-[var(--text-muted)]">Author
                    <input {...help} className={field} value={author} onChange={event => setAuthor(event.target.value)} />
                </label>
                <div role="radiogroup" aria-label="Contents" className="flex flex-col gap-1">
                    {SCOPES.map(item => (
                        <label key={item.kind} className="flex cursor-pointer items-start gap-2 text-sm">
                            <input {...help} type="radio" name="v2-report-scope" className="mt-1" data-testid={`v2-report-scope-${item.kind}`}
                                checked={scope === item.kind} onChange={() => setScope(item.kind)} />
                            <span><span className="font-bold">{item.title}</span><span className="block text-xs text-[var(--text-muted)]">{item.text}</span></span>
                        </label>
                    ))}
                </div>
                {scope === 'requirements' && (
                    <div role="radiogroup" aria-label="Which requirements" className="flex flex-col gap-1 pl-6">
                        {([['All requirements', false], ['Requirements of chosen views', true]] as const).map(([label, through]) => (
                            <label key={label} className="flex cursor-pointer items-center gap-2 text-sm">
                                <input {...help} type="radio" name="v2-report-requirements" checked={throughViews === through} onChange={() => setThroughViews(through)} />
                                {label}
                            </label>
                        ))}
                    </div>
                )}
                {picking && groups.map(group => (
                    <fieldset key={group.id} className="rounded-md border border-[var(--border-default)] px-3 py-2">
                        <legend className="px-1 text-xs font-bold text-[var(--text-muted)]">{group.title}</legend>
                        {group.views.map(view => (
                            <label key={view.id} className="flex cursor-pointer items-center gap-2 text-sm">
                                <input {...help} type="checkbox" checked={checked(view.id)}
                                    onChange={event => { const on = event.target.checked; setChecks(now => ({ ...now, [view.id]: on })); }} />
                                {displayName(view, byId)}
                            </label>
                        ))}
                    </fieldset>
                ))}
                {!!unapplied.length && <p className="text-xs text-[var(--status-warning)]">Text in {unapplied.join(', ')} is not applied. It will not be in the report.</p>}
                {blocked && <p role="status" className="text-xs text-[var(--text-muted)]">{blocked}</p>}
                {error && <p role="alert" className="text-xs text-[var(--status-danger)]">{error}</p>}
                <div className="flex justify-end gap-2">
                    <button type="button" {...help} className={button} onClick={onClose}>Cancel</button>
                    <button type="button" {...help} className={`${button} bg-[var(--surface-raised)]`} data-testid="v2-report-generate"
                        disabled={!!blocked || making} onClick={() => { void generate(); }}>{making ? 'Generating…' : 'Generate'}</button>
                </div>
            </div>
        </div>,
        document.body,
    );
}
