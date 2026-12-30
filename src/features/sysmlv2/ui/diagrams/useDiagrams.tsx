/** Opening and making the diagrams of an element, the same from the tree and from a diagram. */
import React, { useState } from 'react';
import { v4 as uuid } from 'uuid';
import type { KernelElement } from '../../client/types';
import type { SysmlV2HostProps } from '../../project/host';
import type { ModelStore } from '../store';
import { ancestors, displayName, isReadOnly } from '../model';
import { nativeId, openNativeStateMachine } from '../stateMachine';
import { Popup } from '../ElementPicker';
import type { MenuAction } from '../ElementMenu';
import { DIAGRAM_LABELS, diagramOffers, diagramsOf, familyOf, linkedChart, newDiagram, type DiagramId } from './ownedDiagrams';
import { VIEW_KINDS, viewKindOf } from './projection';

export interface At { x: number; y: number }
export interface DiagramActions { create: MenuAction[]; open: MenuAction[] }

const VIEW_LABELS: Record<string, string> = {
    InterconnectionView: DIAGRAM_LABELS.interconnection, ActionFlowView: DIAGRAM_LABELS.activity,
    SequenceView: DIAGRAM_LABELS.sequence, StateTransitionView: DIAGRAM_LABELS.stateMachine,
};

/** `CarControl: State machine for simulation and code`, `stateMachine: State machine diagram`. */
function diagramName(item: KernelElement, byId: Map<string, KernelElement>): string {
    if (item['@type'] !== 'ViewUsage') return `${displayName(item, byId)}: ${DIAGRAM_LABELS.chart}`;
    const kind = viewKindOf(item);
    const label = VIEW_LABELS[kind] ?? (kind === 'GeneralView' && /^useCases/.test(item.name ?? '') ? DIAGRAM_LABELS.useCase : VIEW_KINDS.find(entry => entry.id === kind)!.label);
    const owner = byId.get(item.ownerId ?? '');
    const named = /^(diagram|structure|useCases)$/.test(item.name ?? '') ? '' : ` (${displayName(item, byId)})`;
    return `${owner ? `${displayName(owner, byId)}: ` : ''}${label}${named}`;
}

export function useDiagrams(store: ModelStore, host: SysmlV2HostProps) {
    const [choice, setChoice] = useState<(At & { title: string; items: MenuAction[] }) | null>(null);

    const openOne = (item: KernelElement) => item['@type'] === 'ViewUsage' ? store.openView(item.id) : openNativeStateMachine(item, store, host);

    /** Makes the diagram and opens it, with what it shows selected. */
    const make = async (id: DiagramId, owner: KernelElement | null) => {
        const { elements, byId, files, kinds } = store.getState();
        const chartId = uuid();
        const op = newDiagram(id, owner, { elements, byId, files, kinds }, chartId);
        if (!op) return store.notify('This diagram cannot be added here.');
        const result = await store.edit(op);
        if (!result) return;
        const now = store.getState();
        if (id === 'chart') {
            const definition = now.elements.find(item => item['@type'] === 'StateDefinition' && nativeId(item) === chartId);
            return host.openStateMachine(chartId, definition?.name ?? owner?.name ?? 'State machine');
        }
        const before = new Set(elements.map(item => result.idMap?.[item.id] ?? item.id));
        const view = now.elements.find(item => !before.has(item.id) && item['@type'] === 'ViewUsage');
        if (!view) return;
        store.openView(view.id);
        store.select(view.ownerId);
    };

    const offers = (owner: KernelElement | null, byId: Map<string, KernelElement>): MenuAction[] =>
        diagramOffers(owner, byId).map(offer => ({ label: offer.label, id: offer.id, run: () => { void make(offer.id, owner); } }));

    const listed = (element: KernelElement, byId: Map<string, KernelElement>, { except, all }: { except?: string | null; all?: boolean } = {}) =>
        diagramsOf(element, byId, all).filter(item => item.id !== except).map(item => ({ item, label: diagramName(item, byId) }));

    /**
     * What a double-click does with an element. False: it has no diagram to open or to offer.
     * `shownViewId`: the diagram that was double-clicked on, which is never the target.
     */
    const open = (element: KernelElement, at: At, shownViewId?: string | null): boolean => {
        const { byId } = store.getState();
        if (isReadOnly(element)) return false;
        if (element['@type'] === 'ViewUsage' || linkedChart(element, byId)) {
            openOne(element);
            return true;
        }
        const found = listed(element, byId, { except: shownViewId });
        if (found.length === 1) openOne(found[0].item);
        else if (found.length) setChoice({ ...at, title: 'Open diagram', items: found.map(entry => ({ label: entry.label, run: () => openOne(entry.item) })) });
        else {
            const family = familyOf(element);
            const inner = ancestors(element, byId).some(owner => familyOf(owner) === family);
            const items = family && !inner && !diagramsOf(element, byId).length ? offers(element, byId) : [];
            if (!items.length) return false;
            setChoice({ ...at, title: `New diagram of ${displayName(element, byId)}`, items });
        }
        return true;
    };

    /** The entries of an element's menu (null: the model). */
    const actions = (element: KernelElement | null, byId: Map<string, KernelElement>): DiagramActions => ({
        create: offers(element, byId),
        open: element ? listed(element, byId, { all: true }).map(entry => ({ label: `Open ${entry.label}`, testId: 'v2-menu-open-diagram', run: () => openOne(entry.item) })) : [],
    });

    const chooser = choice && (
        <Popup key={`${choice.x}:${choice.y}`} x={choice.x} y={choice.y} onClose={() => setChoice(null)} className="v2-popup ui-card" role="menu" aria-label="Diagrams" data-testid="v2-choose-diagram">
            <div className="v2-popup-head"><strong>{choice.title}</strong></div>
            <div className="v2-popup-actions">
                {choice.items.map((item, index) => (
                    <button key={index} type="button" role="menuitem" data-help-topic="sysml-v2-diagrams" onClick={() => { setChoice(null); item.run(); }}>{item.label}</button>
                ))}
            </div>
        </Popup>
    );

    return { open, actions, make, chooser };
}
