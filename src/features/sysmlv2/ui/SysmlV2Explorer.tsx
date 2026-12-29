/** Cameo-like containment tree: the OMG areas, full ownership (Containment) and the standard libraries. */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Search } from 'lucide-react';
import type { KernelElement, KindInfo } from '../client/types';
import type { SysmlV2HostProps } from '../project/host';
import { useSysmlV2Model, type ModelStore } from './store';
import { AREAS, ancestors, areaOf, childrenOf, displayName, isDefinition, isLibraryPath, isPackage, isReadOnly, referenceName, typingSuffix, userFiles } from './model';
import { importLibrary, rootsOf } from '../libraries/actions';
import { elementKeyword } from './notation/notation';
import { MetaclassIcon } from './icons';
import { KernelNotice } from './KernelNotice';
import { CreateDialog, type CreatePreset } from './CreateDialog';
import { Actions, ElementMenu, useRemoval, useStructure, type MenuAction } from './ElementMenu';
import { MoveDialog, newOwners } from './MoveDialog';
import { DefinitionDialog } from './DefinitionDialog';
import { Popup } from './ElementPicker';
import { RelateDialog } from './RelateDialog';
import { exposeOnView, showCreated } from './diagrams/onView';
import { relatedTo } from './diagrams/projection';
import { kermlFile, offeredKinds, sectionsFor } from './offers';
import { useChartTextSync } from './chartText';
import { DesignDialog } from '../design/DesignDialog';
import { canLink } from '../design/model';
import { marksOf } from './problemList';
import { ProblemMark, Refusal } from './Problems';
import { openNativeStateMachine } from './stateMachine';
import { useDiagrams } from './diagrams/useDiagrams';
import { linkedChart } from './diagrams/ownedDiagrams';
import './sysmlv2.css';

const ROW = 24;
const VIRTUAL_FROM = 200;

interface Row {
    key: string;
    depth: number;
    label: string;
    element?: KernelElement;
    /** Of a standard library; its children are asked for when it is opened. */
    library?: boolean;
    expandable: boolean;
    expanded: boolean;
}

interface Menu { x: number; y: number; element: KernelElement | null; rootPackage?: boolean }

export function SysmlV2Explorer({ store: injected, ...host }: SysmlV2HostProps & { store?: ModelStore }) {
    const { elements, byId, files, kinds, diagnostics, status, selectionId, notice, store, edit } = useSysmlV2Model(host, injected);
    const [open, setOpen] = useState<Set<string>>(() => new Set(AREAS.map(area => `area:${area}`)));
    const [query, setQuery] = useState('');
    const [menu, setMenu] = useState<Menu | null>(null);
    const [renaming, setRenaming] = useState<{ key: string; id: string; name: string } | null>(null);
    const [creating, setCreating] = useState<{ kind: KindInfo; ownerId: string | null; preset?: CreatePreset } | null>(null);
    const [moving, setMoving] = useState<KernelElement | null>(null);
    const [defining, setDefining] = useState<KernelElement | null>(null);
    /** The row the cursor is to go to once the tree shows it. */
    const follow = useRef<string | null>(null);
    /** What the kernel offered to add, by element; the last offer is used while the next one loads. */
    const offers = useRef(new Map<string, { kind: string; reason: string | null }[]>());
    const [, offered] = useState(0);
    const [relating, setRelating] = useState<string | null>(null);
    const [linking, setLinking] = useState<string | null>(null);
    const [library, setLibrary] = useState<Map<string, KernelElement[]>>(new Map());
    const [cursor, setCursor] = useState(0);
    const [scroll, setScroll] = useState(0);
    const listRef = useRef<HTMLDivElement>(null);
    // The explorer stays mounted while the native state machine editor is open, so it carries the chart to the text.
    useChartTextSync(host.project.stateMachines, store, { tickMs: host.runtime.tickMs });

    const loadLibrary = useCallback(async (parentId: string | null) => {
        try {
            const reply = await store.client.library(parentId ?? undefined);
            setLibrary(current => new Map(current).set(parentId ?? '', reply.elements));
        } catch (error) {
            store.report(error);
        }
    }, [store]);

    const rows = useMemo(() => {
        const out: Row[] = [];
        const own = elements.filter(element => !isReadOnly(element));
        const text = query.trim().toLowerCase();
        if (text) {
            for (const element of elements.filter(item => !item.isLibrary)) {
                const label = displayName(element, byId);
                if (`${label} ${element.shortName ?? ''} ${element['@type']}`.toLowerCase().includes(text)) {
                    out.push({ key: `find:${element.id}`, depth: 0, label, element, expandable: false, expanded: false });
                }
            }
            return out;
        }
        const push = (element: KernelElement, depth: number, scope: string) => {
            const key = `${scope}:${element.id}`;
            const children = childrenOf(element, byId);
            const expanded = open.has(key);
            // Away from its owner, a diagram of an element says whose it is.
            const owner = scope !== 'containment' && depth === 1 && element['@type'] === 'ViewUsage' ? byId.get(element.ownerId ?? '') : undefined;
            const whose = owner && !isPackage(owner) ? `${displayName(owner, byId)} › ` : '';
            out.push({ key, depth, label: `${whose}${displayName(element, byId)}`, element, expandable: children.length > 0, expanded });
            if (expanded) children.forEach(child => push(child, depth + 1, scope));
        };
        /** Something in it, at any depth, that an area lists. Its diagrams do not count. */
        const hasContent = (owner: KernelElement): boolean => childrenOf(owner, byId)
            .some(child => isPackage(child) ? hasContent(child) : child['@type'] !== 'ViewUsage' && !!areaOf(child));
        for (const area of AREAS) {
            const key = `area:${area}`;
            const expanded = open.has(key);
            out.push({ key, depth: 0, label: area, expandable: true, expanded });
            if (!expanded) continue;
            // Parameters, subjects and other role features belong to their owner, not to the area list.
            // A package with nothing in any area yet would be reachable only through Containment. The empty packages
            // of a new model are named like the areas, whose rows stand for them.
            if (area === 'Structure') own.filter(element => isPackage(element) && element.ownerId && element.name && !hasContent(element)
                && !/^(Structure|Behavior|Requirements|Analysis|Verification|Views)$/.test(element.name)).forEach(element => push(element, 1, key));
            own.filter(element => !isPackage(element) && areaOf(element) === area && !element.role && !element.direction
                // The annotations of design links are the bookkeeping of a part, not threads of their own.
                && !(element['@type'] === 'MetadataUsage' && element.types.some(ref => /(^|::)Design(Source|Value)$/.test(ref.name)))
                && !ancestors(element, byId).some(owner => !isPackage(owner) && (area === 'Structure' || areaOf(owner) === area)))
                .forEach(element => push(element, 1, key));
        }
        const containment = open.has('containment');
        out.push({ key: 'containment', depth: 0, label: 'Containment', expandable: true, expanded: containment });
        if (containment) own.filter(element => !element.ownerId || !byId.has(element.ownerId)).forEach(element => push(element, 1, 'containment'));
        const libraries = open.has('libraries');
        out.push({ key: 'libraries', depth: 0, label: 'Libraries', expandable: true, expanded: libraries });
        // The libraries of the user first: they are what this model brought along.
        if (libraries) {
            elements.filter(element => !element.isLibrary && isLibraryPath(element.file) && (!element.ownerId || !byId.has(element.ownerId)))
                .forEach(element => push(element, 1, 'used'));
        }
        const pushLibrary = (element: KernelElement, depth: number) => {
            const key = `lib:${element.id}`;
            const expanded = open.has(key);
            out.push({ key, depth, label: element.name ?? element.shortName ?? `(${element['@type']})`, element, library: true, expandable: element.childIds.length > 0, expanded });
            if (expanded) (library.get(element.id) ?? []).forEach(child => pushLibrary(child, depth + 1));
        };
        if (libraries) (library.get('') ?? []).forEach(element => pushLibrary(element, 1));
        return out;
    }, [elements, byId, open, query, library]);

    const toggle = (row: Row) => {
        setOpen(current => {
            const next = new Set(current);
            if (next.has(row.key)) next.delete(row.key); else next.add(row.key);
            return next;
        });
        if (open.has(row.key)) return;
        if (row.key === 'libraries' && !library.has('')) void loadLibrary(null);
        if (row.library && row.element && !library.has(row.element.id)) void loadLibrary(row.element.id);
    };

    const diagrams = useDiagrams(store, host);
    const activate = (row: Row, at: { x: number; y: number }) => {
        const element = row.element;
        if (!element) return toggle(row);
        if (!row.library && diagrams.open(element, at)) return;
        if (row.library || (isReadOnly(element) && element['@type'] !== 'ViewUsage')) return toggle(row);
        if (element['@type'] === 'ViewUsage') return store.openView(element.id);
        store.setTab('diagram');
    };

    const { remove, dialog: removalDialog } = useRemoval(store);
    const structure = useStructure(store, id => { follow.current = id; });
    useEffect(() => {
        const at = rows.findIndex(row => row.element?.id === follow.current);
        if (at < 0) return;
        follow.current = null;
        setCursor(at);
    }, [rows, selectionId]);

    const menuId = menu?.element?.id ?? '';
    const offerKnown = offers.current.get(menuId);
    useEffect(() => {
        if (!menu || (menu.element && isReadOnly(menu.element))) return;
        let stale = false;
        store.client.form(files, menu.element?.id ?? null).then(
            form => { if (!stale && Array.isArray(form?.add)) { offers.current.set(menuId, form.add); offered(count => count + 1); } },
            () => { /* the catalogue says what is offered */ },
        );
        return () => { stale = true; };
    }, [menu, files, store]);

    const commitRename = async () => {
        const current = renaming;
        setRenaming(null);
        if (!current?.name.trim() || current.name === byId.get(current.id)?.name) return;
        await edit({ type: 'rename', id: current.id, name: current.name.trim() });
    };

    useEffect(() => { setCursor(value => Math.min(value, Math.max(0, rows.length - 1))); }, [rows.length]);
    const moveCursor = (index: number) => {
        const next = Math.max(0, Math.min(rows.length - 1, index));
        setCursor(next);
        const element = rows[next]?.element;
        if (element && !rows[next].library) store.select(element.id);
        const list = listRef.current;
        if (list && (next * ROW < list.scrollTop || (next + 1) * ROW > list.scrollTop + list.clientHeight)) list.scrollTop = next * ROW - list.clientHeight / 2;
    };
    const onKeyDown = (event: React.KeyboardEvent) => {
        if (renaming) return;
        const row = rows[cursor];
        // Keys typed into a field of a row are that field's.
        if (!row || (event.target as HTMLElement).closest('input, textarea, select')) return;
        const handled = () => event.preventDefault();
        const element = row.library ? undefined : row.element;
        const editable = element && !isReadOnly(element) ? element : undefined;
        const letter = (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey ? event.key.toLowerCase() : '';
        const rowPoint = () => {
            const box = listRef.current!.getBoundingClientRect();
            return { x: box.left + 24, y: box.top + Math.max(0, cursor * ROW - listRef.current!.scrollTop) + ROW };
        };
        if (letter === 'c') {
            // Text marked on the page is what is copied then.
            if (row.element && !window.getSelection()?.toString()) { handled(); structure.copy(row.element); }
        }
        else if (letter === 'v') { if (element) { handled(); structure.paste(element); } }
        else if (letter === 'd') { if (editable) { handled(); structure.duplicate(editable); } }
        else if (letter) return;
        else if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) { handled(); if (editable) structure.shift(editable, event.key === 'ArrowUp' ? -1 : 1); }
        else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { handled(); setMenu({ ...rowPoint(), element: element ?? null }); }
        else if (event.key === 'ArrowDown') { handled(); moveCursor(cursor + 1); }
        else if (event.key === 'ArrowUp') { handled(); moveCursor(cursor - 1); }
        else if (event.key === 'Home') { handled(); moveCursor(0); }
        else if (event.key === 'End') { handled(); moveCursor(rows.length - 1); }
        else if (event.key === 'ArrowRight') { handled(); if (row.expandable && !row.expanded) toggle(row); else moveCursor(cursor + 1); }
        else if (event.key === 'ArrowLeft') {
            handled();
            if (row.expandable && row.expanded) toggle(row);
            else for (let i = cursor - 1; i >= 0; i--) if (rows[i].depth < row.depth) { moveCursor(i); break; }
        }
        else if (event.key === 'Enter') {
            handled();
            activate(row, rowPoint());
        }
        else if (event.key === 'F2' && row.element && !row.library && !isReadOnly(row.element)) { handled(); setRenaming({ key: row.key, id: row.element.id, name: row.element.name ?? '' }); }
        else if (event.key === 'Delete' && row.element && !row.library && !isReadOnly(row.element)) { handled(); void remove(row.element); }
    };

    const marks = marksOf(diagnostics, byId);
    const height = listRef.current?.clientHeight || 600;
    const virtual = rows.length > VIRTUAL_FROM;
    const first = virtual ? Math.max(0, Math.floor(scroll / ROW) - 10) : 0;
    const last = virtual ? Math.min(rows.length, first + Math.ceil(height / ROW) + 20) : rows.length;

    const menuOffer = useMemo(() => {
        const reasons = new Map<string, string>();
        if (!menu || (menu.element && isReadOnly(menu.element))) return { sections: [], reasons };
        const path = menu.element ? menu.element.file : kermlFile(files) ?? userFiles(files)[0]?.path;
        const list = offerKnown?.flatMap(entry => {
            const kind = kinds.find(item => item.kind === entry.kind);
            if (kind && entry.reason) reasons.set(kind.kind, entry.reason);
            return kind ? [kind] : [];
        }) ?? offeredKinds(menu.element, kinds, path);
        return { sections: sectionsFor(menu.element, list), reasons };
    }, [menu, kinds, files, offerKnown]);

    const showRelated = async (element: KernelElement) => {
        store.showInDiagram(element.id);
        await exposeOnView(store, relatedTo(element, byId).map(item => item.id));
        store.showInDiagram(element.id);
    };

    /** The keyboard goes back to the tree when it was in the menu. */
    const closeMenu = () => {
        if (document.activeElement?.closest('.v2-popup')) listRef.current?.focus();
        setMenu(null);
    };
    const reveal = (id: string) => { follow.current = id; store.select(id); };
    const readOnlyMenu = !!menu?.element && isReadOnly(menu.element);
    const actionsFor = (element: KernelElement): MenuAction[] => {
        const open: MenuAction = { label: 'Open in diagram', run: () => {
            if (linkedChart(element, byId)) openNativeStateMachine(element, store, host);
            else if (element['@type'] === 'ViewUsage') store.openView(element.id);
            else store.setTab('diagram');
        } };
        const impact: MenuAction = { label: 'Impact', run: () => store.showImpact(element.id) };
        const goToText: MenuAction = { label: 'Go to text', run: () => store.goToText(element) };
        const copy: MenuAction = { label: 'Copy', testId: 'v2-menu-copy', run: () => structure.copy(element) };
        if (isReadOnly(element)) {
            return [
                copy,
                ...(menu?.rootPackage && element.name ? [{ label: 'Import into model', testId: 'v2-menu-import',
                    run: () => { void importLibrary(store, element.name!).catch(error => store.report(error)); } }] : []),
                // A standard library element is not part of the model: there is nothing to show of it.
                ...(element.isLibrary ? [] : [goToText, impact]),
            ];
        }
        const kind = kinds.find(item => item.metaclass === element['@type']);
        const unnamed = element.name ? undefined : 'Give it a name first.';
        const definition = isDefinition(element);
        return [
            { label: 'New relationship…', testId: 'v2-menu-relate', run: () => setRelating(element.id) },
            { label: 'Duplicate', testId: 'v2-menu-duplicate', run: () => structure.duplicate(element) },
            copy,
            { label: 'Paste', testId: 'v2-menu-paste', disabled: structure.pasteReason(element, offerKnown), run: () => structure.paste(element) },
            { label: 'Move up', testId: 'v2-menu-up', disabled: structure.shiftReason(element, -1), run: () => structure.shift(element, -1) },
            { label: 'Move down', testId: 'v2-menu-down', disabled: structure.shiftReason(element, 1), run: () => structure.shift(element, 1) },
            { label: 'Move to…', testId: 'v2-menu-move', disabled: newOwners(store, element).length ? undefined : 'Nothing else can own it.', run: () => setMoving(element) },
            ...(isPackage(element) ? [] : [{
                label: 'New specialization…', testId: 'v2-menu-specialize', disabled: unnamed ?? (kind ? undefined : 'No kind of element makes one like it.'),
                run: () => setCreating({ kind: kind!, ownerId: element.ownerId, preset: { fields: { specializes: [{ name: referenceName(element, byId) }] } } }),
            }]),
            ...(isPackage(element) || definition ? [] : [{
                label: 'Make a definition…', testId: 'v2-menu-definition', disabled: element.types.length ? 'It has a definition already.' : unnamed,
                run: () => setDefining(element),
            }]),
            { label: 'Show with related elements', testId: 'v2-menu-related', run: () => { void showRelated(element); } },
            { label: 'Rename', run: () => {
                const row = rows.find(item => item.element?.id === element.id);
                if (row) setRenaming({ key: row.key, id: element.id, name: element.name ?? '' });
            } },
            { label: 'Delete', run: () => { void remove(element); } },
            open,
            goToText,
            ...(canLink(element) ? [{ label: 'Link to a design…', testId: 'v2-menu-design', run: () => setLinking(element.id) }] : []),
            ...(isPackage(element) && element.name ? [{ label: 'Save as library…', testId: 'v2-menu-save-library', run: () => store.saveAsLibrary(element.id) }] : []),
            impact,
        ];
    };

    return (
        <div data-help-topic="sysml-v2-get-started" className="v2-explorer ui-surface" data-testid="v2-explorer" onClick={() => setMenu(null)}>
            <label className="v2-search">
                <Search size={13} aria-hidden="true" />
                <input aria-label="Search model" placeholder="Search model" value={query} onChange={event => setQuery(event.target.value)} />
            </label>
            {status.state !== 'ready' && <KernelNotice status={status} store={store} />}
            {notice && (
                <div className="v2-message" role="status">
                    <Refusal notice={notice} />
                    <button type="button" onClick={() => store.dismissNotice()}>Dismiss</button>
                </div>
            )}
            <div ref={listRef} className="v2-tree" role="tree" aria-label="Model" tabIndex={0} onKeyDown={onKeyDown}
                onScroll={event => setScroll(event.currentTarget.scrollTop)}
                onContextMenu={event => { event.preventDefault(); setMenu({ x: event.clientX, y: event.clientY, element: null }); }}>
                <div style={virtual ? { height: rows.length * ROW, paddingTop: first * ROW, boxSizing: 'border-box' } : undefined}>
                    {rows.slice(first, last).map((row, offset) => {
                        const index = first + offset;
                        const element = row.element;
                        const editable = !!element && !row.library && !isReadOnly(element);
                        // An element of a used library may be put on a view, though nothing about it changes.
                        const draggable = !!element && !row.library;
                        return (
                            <div key={row.key} role="treeitem" aria-level={row.depth + 1}
                                aria-expanded={row.expandable ? row.expanded : undefined}
                                aria-selected={element ? element.id === selectionId : undefined}
                                className={`v2-row${element && element.id === selectionId ? ' v2-row-selected' : ''}${index === cursor ? ' v2-row-cursor' : ''}${element ? '' : ' v2-row-area'}`}
                                style={{ paddingLeft: 4 + row.depth * 12 }}
                                title={element ? `${element.qualifiedName ?? row.label} «${elementKeyword(element)}»` : row.label}
                                draggable={draggable}
                                onDragStart={event => { if (element) event.dataTransfer.setData('application/x-adia-sysmlv2', element.id); }}
                                onDragOver={event => { if (editable) event.preventDefault(); }}
                                onDrop={event => {
                                    const id = event.dataTransfer.getData('application/x-adia-sysmlv2');
                                    const dragged = byId.get(id);
                                    if (!editable || !id || id === element!.id || (dragged && isReadOnly(dragged))) return;
                                    event.preventDefault();
                                    void edit({ type: 'move', id, ownerId: element!.id });
                                }}
                                onClick={() => { setCursor(index); if (element) store.select(element.id); else toggle(row); }}
                                onDoubleClick={event => { if (element) activate(row, { x: event.clientX, y: event.clientY }); }}
                                onContextMenu={event => {
                                    event.preventDefault();
                                    event.stopPropagation();
                                    const rootPackage = !!element && row.depth === 1 && isPackage(element) && (row.library || isLibraryPath(element.file));
                                    if (row.library && !rootPackage) return;
                                    if (element && !row.library) store.select(element.id);
                                    setMenu({ x: event.clientX, y: event.clientY, element: element ?? null, rootPackage });
                                }}>
                                <span className="v2-twist" onClick={event => { event.stopPropagation(); if (row.expandable) toggle(row); }}>
                                    {row.expandable && (row.expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />)}
                                </span>
                                {element && <MetaclassIcon metaclass={element['@type']} />}
                                {renaming && renaming.key === row.key ? (
                                    <input autoFocus aria-label="New name" className="v2-rename" value={renaming.name}
                                        onClick={event => event.stopPropagation()}
                                        onChange={event => setRenaming({ ...renaming, name: event.target.value })}
                                        onBlur={() => { void commitRename(); }}
                                        onKeyDown={event => {
                                            event.stopPropagation();
                                            if (event.key === 'Enter') void commitRename();
                                            if (event.key === 'Escape') setRenaming(null);
                                        }} />
                                ) : <span className="v2-row-name">{row.label}</span>}
                                {element?.shortName && <span className="v2-badge">{element.shortName}</span>}
                                {element && typingSuffix(element) && <span className="v2-muted">{typingSuffix(element).replace('StandardViewDefinitions::', '')}</span>}
                                <ProblemMark mark={element && (row.expanded ? marks.own : marks.inside).get(element.id)} />
                                {element && <span className="v2-keyword">«{elementKeyword(element)}»</span>}
                            </div>
                        );
                    })}
                </div>
            </div>

            {menu && readOnlyMenu && (
                <Popup key={`${menu.x}:${menu.y}`} x={menu.x} y={menu.y} onClose={closeMenu} className="v2-popup ui-card" role="menu" aria-label="Library element menu" data-testid="v2-tree-menu">
                    <div className="v2-popup-head"><strong>{menu.element!.name ?? displayName(menu.element!, byId)}</strong><span className="v2-keyword">read only</span></div>
                    <Actions actions={actionsFor(menu.element!)} onClose={closeMenu} />
                </Popup>
            )}
            {menu && !readOnlyMenu && (
                <ElementMenu key={`${menu.x}:${menu.y}`} x={menu.x} y={menu.y} element={menu.element} byId={byId} sections={menuOffer.sections} reasons={menuOffer.reasons} testId="v2-tree-menu"
                    onClose={closeMenu} onPick={kind => setCreating({ kind, ownerId: menu.element?.id ?? null })}
                    actions={menu.element ? actionsFor(menu.element) : [{ label: 'Paste', testId: 'v2-menu-paste', disabled: structure.pasteReason(null, offerKnown), run: () => structure.paste(null) }]}
                    diagrams={diagrams.actions(menu.element, byId)} />
            )}

            {removalDialog}
            {diagrams.chooser}
            {relating && <RelateDialog store={store} sourceId={relating} onClose={() => setRelating(null)} />}

            {linking && <DesignDialog store={store} elementId={linking} onClose={() => setLinking(null)} />}

            {creating && <CreateDialog kind={creating.kind} ownerId={creating.ownerId} preset={creating.preset} store={store} onClose={() => setCreating(null)}
                onCreated={id => { follow.current = id; void showCreated(store, id); }} />}
            {moving && <MoveDialog store={store} element={moving} onClose={() => setMoving(null)} onMoved={reveal} />}
            {defining && <DefinitionDialog store={store} element={defining} onClose={() => setDefining(null)} onDone={reveal} />}
        </div>
    );
}
