/** The menu of a model element, the same in the tree and on a diagram: what it can own, then what can be done with it. */
import React, { useEffect, useRef, useState } from 'react';
import type { EditOp, KernelElement, KindInfo } from '../client/types';
import type { ModelStore } from './store';
import { canOwn, childrenOf, displayName, isReadOnly } from './model';
import { elementKeyword } from './notation/notation';
import { ElementPicker, Popup } from './ElementPicker';
import type { KindSection } from './offers';
import { Advice } from './Problems';
import type { DiagramActions } from './diagrams/useDiagrams';

export interface MenuAction { label: string; testId?: string; run: () => void; id?: string; /** Why it cannot be done now. */ disabled?: string }

/** The arrow keys walk the entries of a menu. */
function walkItems(event: React.KeyboardEvent<HTMLElement>) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    const at = items.indexOf(event.target as HTMLElement);
    if (at < 0) return;
    event.preventDefault();
    items[(at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
}

export function ElementMenu({ x, y, element, byId, sections, actions, diagrams, testId, reasons, onPick, onClose }: {
    x: number; y: number;
    /** null: the top level of the model. */
    element: KernelElement | null;
    byId: Map<string, KernelElement>;
    sections: KindSection[];
    actions: MenuAction[];
    /** New diagrams of the element, and the ones it has. */
    diagrams: DiagramActions;
    testId: string;
    /** Why a kind cannot be added yet. */
    reasons?: Map<string, string>;
    onPick: (kind: KindInfo) => void;
    onClose: () => void;
}) {
    return (
        <Popup x={x} y={y} onClose={onClose} className="v2-popup v2-element-menu ui-card" role="menu" aria-label="Model element menu" data-testid={testId}>
            <div className="v2-menu-body" data-help-topic="sysml-v2-diagrams" onKeyDown={walkItems}>
            <div className="v2-popup-head">
                <strong>{element ? displayName(element, byId) : 'Model'}</strong>
                <span className="v2-keyword">{element ? `«${elementKeyword(element)}»` : 'top level'}</span>
            </div>
            <ElementPicker sections={sections} itemRole="menuitem" itemTestId="v2-menu-create-" searchTestId="v2-menu-search"
                reasons={reasons} onPick={kind => { onClose(); onPick(kind); }} />
            {diagrams.create.length > 0 && (
                <>
                    <div className="v2-picker-title">New diagram</div>
                    <Actions actions={diagrams.create.map(item => ({ ...item, testId: `v2-menu-diagram-${item.id}` }))} onClose={onClose} />
                </>
            )}
            <Actions actions={[...diagrams.open, ...actions]} onClose={onClose} />
            </div>
        </Popup>
    );
}

export function Actions({ actions, onClose }: { actions: MenuAction[]; onClose: () => void }) {
    if (!actions.length) return null;
    return (
        <div className="v2-popup-actions">
            {actions.map(action => (
                <button key={action.label} role="menuitem" type="button" data-help-topic="sysml-v2-diagrams" data-testid={action.testId}
                    title={action.disabled} aria-disabled={action.disabled ? true : undefined}
                    onClick={() => { if (action.disabled) return; onClose(); action.run(); }}>
                    {action.label}{action.disabled && <small className="v2-muted v2-picker-reason">{action.disabled}</small>}
                </button>
            ))}
        </div>
    );
}

/** Deletes an element; one that is still referenced is deleted only after the user has seen by what. */
export function useRemoval(store: ModelStore) {
    const [refused, setRefused] = useState<{ element: KernelElement; message: string; reason?: string; fix?: string; references: string[] } | null>(null);
    const asking = !!refused;
    useEffect(() => (asking ? store.holdNotice(3) : undefined), [store, asking]);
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

/** What was copied, one for the tree and the diagrams. */
const clipboards = new WeakMap<ModelStore, KernelElement>();

/**
 * Copy, paste, duplicate and order, from the menu and from the keys of the tree. An edit under way is not sent again,
 * the selection goes to what was made or moved, and what cannot be done says why.
 */
export function useStructure(store: ModelStore, follow: (id: string) => void) {
    const [, redraw] = useState(0);
    const copied = clipboards.get(store) ?? null;
    const flying = useRef(new Set<string>());
    const { byId, elements } = store.getState();
    const clipboard = copied && (copied.isLibrary || byId.has(copied.id)) ? copied : null;

    const send = async (op: EditOp & { id: string }) => {
        const key = JSON.stringify(op);
        if (flying.current.has(key)) return;
        flying.current.add(key);
        const result = await store.edit(op);
        flying.current.delete(key);
        if (!result) return;
        const id = result.createdId ?? result.idMap?.[op.id] ?? op.id;
        store.select(id);
        follow(id);
    };
    const siblings = (element: KernelElement) => {
        const owner = byId.get(element.ownerId ?? '');
        return owner ? childrenOf(owner, byId) : elements.filter(item => !item.ownerId && item.file === element.file && !isReadOnly(item));
    };
    const shiftReason = (element: KernelElement, step: -1 | 1) => {
        const list = siblings(element);
        const at = list.findIndex(item => item.id === element.id) + step;
        return at >= 0 && at < list.length ? undefined : step < 0 ? 'It is the first already.' : 'It is the last already.';
    };
    /** `add`: what the kernel offers inside the target, once it is known. */
    const pasteReason = (target: KernelElement | null, add?: { kind: string; reason: string | null }[] | null) => {
        if (!clipboard) return 'Copy an element first.';
        if (target && isReadOnly(target)) return 'This is read only.';
        const { kinds } = store.getState();
        const own = kinds.filter(kind => kind.metaclass === clipboard['@type']);
        if (!own.length) return undefined;
        const offered = add?.filter(entry => own.some(kind => kind.kind === entry.kind));
        if (offered?.some(entry => !entry.reason)) return undefined;
        if (offered?.length) return offered[0].reason!;
        return add || !own.some(kind => canOwn(kind, target, kinds)) ? `A ${own[0].title ?? own[0].label} cannot be inside this.` : undefined;
    };
    const shift = (element: KernelElement, step: -1 | 1) => {
        const reason = shiftReason(element, step);
        if (reason) return store.notify(reason);
        const list = siblings(element);
        const at = list.findIndex(item => item.id === element.id);
        void send({ type: 'reorder', id: element.id, before: (step < 0 ? list[at - 1] : list[at + 2])?.id ?? null });
    };
    return {
        clipboard,
        copy: (element: KernelElement) => { clipboards.set(store, element); redraw(count => count + 1); },
        duplicate: (element: KernelElement) => { void send({ type: 'copy', id: element.id, ownerId: element.ownerId }); },
        paste(target: KernelElement | null) {
            const reason = pasteReason(target);
            if (reason) return store.notify(reason);
            void send({ type: 'copy', id: clipboard!.id, ownerId: target?.id ?? null });
        },
        shift, shiftReason, pasteReason,
    };
}
