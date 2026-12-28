/** The menu of a model element, the same in the tree and on a diagram: what it can own, then what can be done with it. */
import React, { useState } from 'react';
import type { KernelElement, KindInfo } from '../client/types';
import type { ModelStore } from './store';
import { displayName } from './model';
import { elementKeyword } from './notation/notation';
import { ElementPicker, Popup } from './ElementPicker';
import type { KindSection } from './offers';
import { Advice } from './Problems';
import type { DiagramActions } from './diagrams/useDiagrams';

export interface MenuAction { label: string; testId?: string; run: () => void; id?: string }

export function ElementMenu({ x, y, element, byId, sections, actions, diagrams, testId, onPick, onClose }: {
    x: number; y: number;
    /** null: the top level of the model. */
    element: KernelElement | null;
    byId: Map<string, KernelElement>;
    sections: KindSection[];
    actions: MenuAction[];
    /** New diagrams of the element, and the ones it has. */
    diagrams: DiagramActions;
    testId: string;
    onPick: (kind: KindInfo) => void;
    onClose: () => void;
}) {
    return (
        <Popup x={x} y={y} onClose={onClose} className="v2-popup v2-element-menu ui-card" role="menu" aria-label="Model element menu" data-testid={testId}>
            <div className="v2-popup-head">
                <strong>{element ? displayName(element, byId) : 'Model'}</strong>
                <span className="v2-keyword">{element ? `«${elementKeyword(element)}»` : 'top level'}</span>
            </div>
            <ElementPicker sections={sections} itemRole="menuitem" itemTestId="v2-menu-create-" searchTestId="v2-menu-search"
                onPick={kind => { onClose(); onPick(kind); }} />
            {diagrams.create.length > 0 && (
                <>
                    <div className="v2-picker-title">New diagram</div>
                    <Actions actions={diagrams.create.map(item => ({ ...item, testId: `v2-menu-diagram-${item.id}` }))} onClose={onClose} />
                </>
            )}
            <Actions actions={[...diagrams.open, ...actions]} onClose={onClose} />
        </Popup>
    );
}

export function Actions({ actions, onClose }: { actions: MenuAction[]; onClose: () => void }) {
    if (!actions.length) return null;
    return (
        <div className="v2-popup-actions">
            {actions.map(action => (
                <button key={action.label} role="menuitem" type="button" data-help-topic="sysml-v2-diagrams" data-testid={action.testId}
                    onClick={() => { onClose(); action.run(); }}>{action.label}</button>
            ))}
        </div>
    );
}

/** Deletes an element; one that is still referenced is deleted only after the user has seen by what. */
export function useRemoval(store: ModelStore) {
    const [refused, setRefused] = useState<{ element: KernelElement; message: string; reason?: string; fix?: string; references: string[] } | null>(null);
    const remove = async (element: KernelElement, force = false) => {
        setRefused(null);
        const { byId } = store.getState();
        const result = await store.edit({ type: 'delete', id: element.id, ...(force ? { force: true } : {}) });
        const failed = !result && store.getState().notice;
        if (failed && !force && failed.code === 'HAS_REFERENCES') {
            const listed = (failed.references ?? []).map(item => {
                const entry = item as { id?: string; qualifiedName?: string; name?: string };
                return typeof item === 'string' ? byId.get(item)?.qualifiedName ?? item : entry.qualifiedName ?? entry.name ?? byId.get(entry.id ?? '')?.qualifiedName ?? JSON.stringify(item);
            });
            setRefused({ element, message: failed.text, reason: failed.reason, fix: failed.fix, references: [...listed, ...failed.diagnostics.map(d => `${d.file}:${d.line} ${d.message}`)] });
        }
    };
    const dialog = refused && (
        <div data-help-topic="sysml-v2-diagrams" className="v2-modal" role="alertdialog" aria-label="Element is referenced">
            <div className="v2-modal-card ui-card">
                <strong>“{displayName(refused.element, store.getState().byId)}” is still referenced</strong>
                <p>{refused.message}</p>
                <Advice reason={refused.reason} fix={refused.fix} />
                <ul>{refused.references.map((line, index) => <li key={index}>{line}</li>)}</ul>
                <p>Deleting anyway leaves unresolved names in the model.</p>
                <div className="v2-actions">
                    <button type="button" className="ui-control v2-button" onClick={() => { setRefused(null); store.dismissNotice(); }}>Cancel</button>
                    <button type="button" className="ui-control v2-button v2-danger" data-testid="v2-delete-force"
                        onClick={() => { void remove(refused.element, true); }}>Delete anyway</button>
                </div>
            </div>
        </div>
    );
    return { remove, dialog };
}
