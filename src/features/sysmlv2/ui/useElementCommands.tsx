/**
 * What an element's menu offers, the same in the model tree and on a diagram: the kinds the kernel says it can own,
 * with what is missing first, and the commands that arrange what is there.
 */
import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { KernelElement, KindInfo } from '../client/types';
import type { ModelStore } from './store';
import { isDefinition, isPackage, isReadOnly, referenceName, userFiles } from './model';
import { kermlFile, offeredKinds, sectionsFor, type KindSection } from './offers';
import { useStructure, type MenuAction } from './ElementMenu';
import { CreateDialog, type CreatePreset } from './CreateDialog';
import { MoveDialog, newOwners } from './MoveDialog';
import { DefinitionDialog } from './DefinitionDialog';
import { LoopDialog, type LoopStep } from './loop/LoopDialog';
import { loopActions } from './loop/menuSteps';

export type Offer = { kind: string; reason: string | null }[];

/** `form.add` of an element (null: the top level); the last answer is used while the next one loads. */
export function useOffer(store: ModelStore, id: string | null | undefined): Offer | undefined {
    const files = useSyncExternalStore(store.subscribe, () => store.getState().files);
    const offers = useRef(new Map<string, Offer>());
    const [, answered] = useState(0);
    useEffect(() => {
        if (id === undefined) return;
        let stale = false;
        store.client.form(files, id).then(
            form => { if (!stale && Array.isArray(form?.add)) { offers.current.set(id ?? '', form.add); answered(count => count + 1); } },
            () => { /* the catalogue says what is offered */ },
        );
        return () => { stale = true; };
    }, [store, files, id]);
    return id === undefined ? undefined : offers.current.get(id ?? '');
}

/** The offered kinds with the reason of those that stay closed. */
export function offerOf(offer: Offer | undefined, kinds: KindInfo[]): { list: KindInfo[] | undefined; reasons: Map<string, string> } {
    const reasons = new Map<string, string>();
    const list = offer?.flatMap(entry => {
        const kind = kinds.find(item => item.kind === entry.kind);
        if (kind && entry.reason) reasons.set(kind.kind, entry.reason);
        return kind ? [kind] : [];
    });
    return { list, reasons };
}

export function useElementCommands(store: ModelStore, menu: { element: KernelElement | null } | null, { follow, onCreated }: {
    follow: (id: string) => void;
    onCreated: (id: string) => void;
}) {
    const { byId, kinds, files } = store.getState();
    const [creating, setCreating] = useState<{ kind: KindInfo; ownerId: string | null; preset?: CreatePreset } | null>(null);
    const [moving, setMoving] = useState<KernelElement | null>(null);
    const [defining, setDefining] = useState<KernelElement | null>(null);
    const [looping, setLooping] = useState<LoopStep | null>(null);
    const structure = useStructure(store, follow);
    const element = menu?.element ?? null;
    const offer = useOffer(store, menu && !(element && isReadOnly(element)) ? element?.id ?? null : undefined);
    const { sections, reasons } = useMemo((): { sections: KindSection[]; reasons: Map<string, string> } => {
        if (!menu || (element && isReadOnly(element))) return { sections: [], reasons: new Map() };
        const path = element ? element.file : kermlFile(files) ?? userFiles(files)[0]?.path;
        const { list, reasons } = offerOf(offer, kinds);
        return { sections: sectionsFor(element, list ?? offeredKinds(element, kinds, path)), reasons };
    }, [element, !menu, kinds, files, offer]);
    const select = (id: string) => { follow(id); store.select(id); };

    const copy = (target: KernelElement): MenuAction => ({ label: 'Copy', testId: 'v2-menu-copy', run: () => structure.copy(target) });
    const paste = (target: KernelElement | null): MenuAction => ({ label: 'Paste', testId: 'v2-menu-paste', disabled: structure.pasteReason(target, offer), run: () => structure.paste(target) });
    /** Duplicate, clipboard, order, move and the definitions of an element that can be changed. */
    const actions = (target: KernelElement): MenuAction[] => {
        const kind = kinds.find(item => item.metaclass === target['@type']);
        const unnamed = target.name ? undefined : 'Give it a name first.';
        return [
            ...loopActions(target, setLooping),
            { label: 'Duplicate', testId: 'v2-menu-duplicate', run: () => structure.duplicate(target) },
            copy(target),
            paste(target),
            { label: 'Move up', testId: 'v2-menu-up', disabled: structure.shiftReason(target, -1), run: () => structure.shift(target, -1) },
            { label: 'Move down', testId: 'v2-menu-down', disabled: structure.shiftReason(target, 1), run: () => structure.shift(target, 1) },
            { label: 'Move to…', testId: 'v2-menu-move', disabled: newOwners(store, target).length ? undefined : 'Nothing else can own it.', run: () => setMoving(target) },
            ...(isPackage(target) ? [] : [{
                label: 'New specialization…', testId: 'v2-menu-specialize', disabled: unnamed ?? (kind ? undefined : 'No kind of element makes one like it.'),
                run: () => setCreating({ kind: kind!, ownerId: target.ownerId, preset: { fields: { specializes: [{ name: referenceName(target, byId) }] } } }),
            }]),
            ...(isPackage(target) || isDefinition(target) ? [] : [{
                label: 'Make a definition…', testId: 'v2-menu-definition', disabled: target.types.length ? 'It has a definition already.' : unnamed,
                run: () => setDefining(target),
            }]),
        ];
    };

    const dialogs = (
        <>
            {creating && <CreateDialog data-help-topic="sysml-v2-diagrams" kind={creating.kind} ownerId={creating.ownerId} preset={creating.preset} store={store} onClose={() => setCreating(null)}
                onCreated={onCreated} />}
            {moving && <MoveDialog data-help-topic="sysml-v2-diagrams" store={store} element={moving} onClose={() => setMoving(null)} onMoved={select} />}
            {looping && <LoopDialog store={store} {...looping} onClose={() => setLooping(null)} onCreated={onCreated} />}
            {defining && <DefinitionDialog data-help-topic="sysml-v2-diagrams" store={store} element={defining} onClose={() => setDefining(null)} onDone={select} />}
        </>
    );
    return {
        sections, reasons, actions, copy, paste, dialogs, structure,
        create: (kind: KindInfo, ownerId: string | null) => setCreating({ kind, ownerId }),
    };
}
