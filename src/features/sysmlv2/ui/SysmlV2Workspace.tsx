/** Main area of a SysML v2 project: palette, diagram / text / problems / matrix / thread / CM tabs and the inspector. */
import React, { useEffect, useState } from 'react';
import { Redo2, Undo2 } from 'lucide-react';
import type { KindGroup, KindInfo } from '../client/types';
import type { SysmlV2HostProps } from '../project/host';
import { useSysmlV2Model, type ModelStore, type WorkspaceTab } from './store';
import { Palette } from './Palette';
import { kermlFile } from './offers';
import { offerOf, useOffer } from './useElementCommands';
import { causeFirst } from './problemList';
import { ProblemAlert, Refusal, useNoticeSlot } from './Problems';
import { KernelNotice } from './KernelNotice';
import { CreateDialog } from './CreateDialog';
import { DiagramView } from './diagrams/DiagramView';
import { showCreated, viewHome } from './diagrams/onView';
import { ancestors, canOwn, isReadOnly } from './model';
import { viewKindOf, type ViewKind } from './diagrams/projection';
import { Inspector } from './Inspector';
import { TextEditor } from './TextEditor';
import { panels } from './panels';
import './sysmlv2.css';

/** The element groups that suit a view; a view that is not listed suits them all. */
const VIEW_GROUPS: Partial<Record<ViewKind, KindGroup[]>> = {
    InterconnectionView: ['structure', 'connection'],
    ActionFlowView: ['behavior', 'connection'],
    StateTransitionView: ['state'],
    SequenceView: ['behavior', 'structure', 'connection'],
    GeometryView: ['structure'],
};

const TABS: { id: WorkspaceTab; label: string }[] = [
    { id: 'diagram', label: 'Diagrams' },
    { id: 'text', label: 'Text' },
    { id: 'problems', label: 'Problems' },
    { id: 'parameters', label: 'Parameters' },
    { id: 'libraries', label: 'Libraries' },
    { id: 'matrix', label: 'Verification Matrix' },
    { id: 'thread', label: 'Digital Thread' },
    { id: 'cm', label: 'Configuration' },
];

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** `externalInspector`: the app shows the inspector in its own Properties panel. */
export function SysmlV2Workspace({ store: injected, externalInspector, ...host }: SysmlV2HostProps & { store?: ModelStore; externalInspector?: boolean }) {
    const { byId, files, viewId, selectionId, selectionAuto, kinds, status, busy, analyzed, diagnostics, notice, tab, canUndo, canRedo, alert, store } = useSysmlV2Model(host, injected);
    const [creating, setCreating] = useState<KindInfo | null>(null);
    /** The group chosen by hand, for the view it was chosen on. */
    const [chosen, setChosen] = useState<{ viewId: string | null; group: string } | null>(null);
    const view = viewId ? byId.get(viewId) : undefined;
    const saysNotice = useNoticeSlot(store, 2);
    const suited = view ? VIEW_GROUPS[viewKindOf(view)] : undefined;
    const paletteGroup = chosen && chosen.viewId === viewId ? chosen.group : suited ? '' : 'all';
    const ready = status.state === 'ready';
    /** From the palette, a new element goes into what the open diagram shows, unless something inside that is picked. */
    const paletteOwner = (kind: KindInfo) => {
        const home = tab === 'diagram' && view && kind.language !== 'kerml' ? viewHome(view, byId) : null;
        const picked = selectionAuto ? undefined : byId.get(selectionId ?? '');
        const inside = !!home && !!picked && [picked, ...ancestors(picked, byId)].some(item => item.id === home.id);
        return home && !inside && canOwn(kind, home, kinds) ? home.id : undefined;
    };
    // What the element the palette would fill says is missing first.
    const home = tab === 'diagram' && view ? viewHome(view, byId) : null;
    const target = (selectionAuto ? undefined : byId.get(selectionId ?? '')) ?? home;
    const offer = useOffer(store, ready && target && !isReadOnly(target) ? target.id : undefined);
    const closed = new Map([...offerOf(offer, kinds).reasons].filter(([kind]) => {
        const info = kinds.find(item => item.kind === kind)!;
        return canOwn(info, target ?? null, kinds) && (paletteOwner(info) ?? target?.id) === target?.id;
    }));
    const errors = diagnostics.filter(item => item.severity === 'error').length;
    const warnings = diagnostics.filter(item => item.severity === 'warning').length;
    const Panel = tab === 'problems' || tab === 'parameters' || tab === 'libraries' || tab === 'matrix' || tab === 'thread' || tab === 'cm' ? panels[tab] : null;

    // On the window: the keys also count after a delete in the model tree or a click that leaves nothing focused.
    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if (!(event.ctrlKey || event.metaKey) || event.altKey || event.defaultPrevented) return;
            const key = event.key.toLowerCase();
            if (key !== 'z' && key !== 'y') return;
            // A text field keeps its own undo.
            const target = event.target as HTMLElement;
            if (target.isContentEditable || target.tagName === 'TEXTAREA'
                || (target.tagName === 'INPUT' && !/^(button|checkbox|radio|range|color|file|submit|reset)$/.test((target as HTMLInputElement).type))) return;
            event.preventDefault();
            if (event.repeat) return;
            if (key === 'y' || event.shiftKey) store.redo(); else store.undo();
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [store]);

    return (
        <div data-help-topic="sysml-v2-get-started" className="v2-workspace ui-surface">
            <div className="v2-header">
                <div role="tablist" className="v2-tabs">
                    {TABS.map(item => (
                        <button key={item.id} type="button" role="tab" data-testid={`v2-tab-${item.id}`} aria-selected={tab === item.id}
                            className="v2-tab" onClick={() => store.setTab(item.id)}>{item.label}</button>
                    ))}
                </div>
                <button type="button" className="ui-control v2-button" aria-label="Undo model change" data-testid="v2-undo" disabled={!canUndo} onClick={store.undo}><Undo2 size={13} /></button>
                <button type="button" className="ui-control v2-button" aria-label="Redo model change" data-testid="v2-redo" disabled={!canRedo} onClick={store.redo}><Redo2 size={13} /></button>
                <button type="button" className="v2-problem-count v2-muted" data-help-topic="sysml-v2-get-started" data-testid="v2-problems" title="Open the list of problems"
                    disabled={!analyzed} onClick={() => store.setTab('problems')}>
                    {analyzed ? `${count(errors, 'error')}, ${count(warnings, 'warning')}` : ready ? 'analyzing…' : ''}
                </button>
                <span className={`v2-status v2-status-${status.state}`} data-testid="v2-kernel-status">
                    {status.state === 'ready' ? `Kernel ready${status.version ? ` ${status.version}` : ''}${status.restarts ? ' (restarted)' : ''}` : status.state === 'starting' ? 'Kernel starting' : 'Kernel unavailable'}
                </span>
            </div>
            {notice && saysNotice && (
                <div className="v2-message" role="alert" data-testid="v2-refusal">
                    <Refusal notice={notice} />
                    <button type="button" onClick={store.dismissNotice}>Dismiss</button>
                </div>
            )}
            {!ready ? <KernelNotice status={status} store={store} /> : (
                <div className="v2-body">
                    {(tab === 'diagram' || tab === 'text') && (
                        <Palette kinds={kinds} group={paletteGroup} suited={suited} hasKermlFile={!!kermlFile(files)} busy={busy} reasons={closed}
                            onGroup={group => setChosen({ viewId, group })} onPick={setCreating} />
                    )}
                    <div className="v2-center">
                        <div className="v2-main">
                            {tab === 'diagram' && <DiagramView host={host} store={store} />}
                            {tab === 'text' && <TextEditor host={host} store={store} />}
                            {Panel && <Panel host={host} store={store} />}
                        </div>
                        {!externalInspector && (tab === 'diagram' || tab === 'text') && <Inspector {...host} store={store} />}
                    </div>
                </div>
            )}
            {alert && <ProblemAlert keys={causeFirst(alert, diagnostics, byId)} diagnostics={diagnostics} store={store} />}
            {creating && <CreateDialog kind={creating} ownerId={paletteOwner(creating)} store={store} onClose={() => setCreating(null)}
                onCreated={id => { void showCreated(store, id); }} />}
        </div>
    );
}
