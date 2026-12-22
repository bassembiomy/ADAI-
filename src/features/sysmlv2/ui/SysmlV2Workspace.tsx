/** Main area of a SysML v2 project: palette, diagram / text / matrix / thread / CM tabs and the inspector. */
import React, { useEffect, useState } from 'react';
import { Redo2, Undo2 } from 'lucide-react';
import type { KindGroup, KindInfo } from '../client/types';
import type { SysmlV2HostProps } from '../project/host';
import { useSysmlV2Model, type ModelStore, type WorkspaceTab } from './store';
import { MetaclassIcon } from './icons';
import { KernelNotice } from './KernelNotice';
import { kindTestId } from './model';
import { CreateDialog } from './CreateDialog';
import { DiagramView } from './diagrams/DiagramView';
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
    SequenceView: ['behavior', 'structure'],
    GeometryView: ['structure'],
};

const TABS: { id: WorkspaceTab; label: string }[] = [
    { id: 'diagram', label: 'Diagrams' },
    { id: 'text', label: 'Text' },
    { id: 'matrix', label: 'Verification Matrix' },
    { id: 'thread', label: 'Digital Thread' },
    { id: 'cm', label: 'Configuration' },
];

/** `externalInspector`: the app shows the inspector in its own Properties panel. */
export function SysmlV2Workspace({ store: injected, externalInspector, ...host }: SysmlV2HostProps & { store?: ModelStore; externalInspector?: boolean }) {
    const { byId, viewId, kinds, status, busy, analyzed, diagnostics, notice, tab, canUndo, canRedo, store } = useSysmlV2Model(host, injected);
    const [creating, setCreating] = useState<KindInfo | null>(null);
    /** The group chosen by hand, for the view it was chosen on. */
    const [chosen, setChosen] = useState<{ viewId: string | null; group: string } | null>(null);
    const view = viewId ? byId.get(viewId) : undefined;
    const suited = view ? VIEW_GROUPS[viewKindOf(view)] : undefined;
    const paletteGroup = chosen && chosen.viewId === viewId ? chosen.group : suited ? '' : 'all';
    const ready = status.state === 'ready';
    const errors = diagnostics.filter(item => item.severity === 'error').length;
    const warnings = diagnostics.filter(item => item.severity === 'warning').length;
    const groups = new Map<KindGroup, KindInfo[]>();
    kinds.forEach(kind => groups.set(kind.group, [...(groups.get(kind.group) ?? []), kind]));
    const Panel = tab === 'matrix' || tab === 'thread' || tab === 'cm' ? panels[tab] : null;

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
        <div className="v2-workspace ui-surface">
            <div className="v2-header">
                <div role="tablist" className="v2-tabs">
                    {TABS.map(item => (
                        <button key={item.id} type="button" role="tab" data-testid={`v2-tab-${item.id}`} aria-selected={tab === item.id}
                            className="v2-tab" onClick={() => store.setTab(item.id)}>{item.label}</button>
                    ))}
                </div>
                <button type="button" className="ui-control v2-button" aria-label="Undo model change" data-testid="v2-undo" disabled={!canUndo || busy} onClick={store.undo}><Undo2 size={13} /></button>
                <button type="button" className="ui-control v2-button" aria-label="Redo model change" data-testid="v2-redo" disabled={!canRedo || busy} onClick={store.redo}><Redo2 size={13} /></button>
                <span className="v2-muted" data-testid="v2-problems">{analyzed ? `${errors} errors, ${warnings} warnings` : ready ? 'analyzing…' : ''}</span>
                <span className={`v2-status v2-status-${status.state}`} data-testid="v2-kernel-status">
                    {status.state === 'ready' ? `Kernel ready${status.version ? ` ${status.version}` : ''}${status.restarts ? ' (restarted)' : ''}` : status.state === 'starting' ? 'Kernel starting' : 'Kernel unavailable'}
                </span>
            </div>
            {notice && (
                <div className="v2-message" role="alert" data-testid="v2-refusal">
                    <span>{notice.text}{notice.diagnostics.slice(0, 3).map((item, index) => <em key={index}> {item.file}:{item.line} {item.message}</em>)}</span>
                    <button type="button" onClick={store.dismissNotice}>Dismiss</button>
                </div>
            )}
            {!ready ? <KernelNotice status={status} store={store} /> : (
                <div className="v2-body">
                    {(tab === 'diagram' || tab === 'text') && (
                        <nav className="v2-palette ui-card" aria-label="Palette">
                            <select aria-label="Palette group" data-testid="v2-palette-group" value={paletteGroup} onChange={event => setChosen({ viewId, group: event.target.value })}>
                                {suited && <option value="">Suited to this view</option>}
                                <option value="all">All elements</option>
                                {[...groups.keys()].map(group => <option key={group} value={group}>{group}</option>)}
                            </select>
                            {[...groups].filter(([group]) => paletteGroup === 'all' || (paletteGroup ? group === paletteGroup : suited!.includes(group))).map(([group, list]) => (
                                <div key={group} className="v2-palette-group" role="group" aria-label={group}>
                                    <span className="v2-palette-title">{group}</span>
                                    {list.map(kind => (
                                        <button key={kind.kind} type="button" className="v2-palette-item" data-testid={`v2-create-${kindTestId(kind.kind)}`}
                                            title={`«${kind.keyword}»`} disabled={busy} onClick={() => setCreating(kind)}>
                                            <MetaclassIcon metaclass={kind.metaclass} /> {kind.label}
                                        </button>
                                    ))}
                                </div>
                            ))}
                        </nav>
                    )}
                    <div className="v2-main">
                        {tab === 'diagram' && <DiagramView host={host} store={store} />}
                        {tab === 'text' && <TextEditor host={host} store={store} />}
                        {Panel && <Panel host={host} store={store} />}
                    </div>
                    {!externalInspector && (tab === 'diagram' || tab === 'text') && <Inspector {...host} store={store} />}
                </div>
            )}
            {creating && <CreateDialog kind={creating} store={store} onClose={() => setCreating(null)} />}
        </div>
    );
}
