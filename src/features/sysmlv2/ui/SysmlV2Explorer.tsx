/** Cameo-like containment tree: the OMG areas, full ownership (Containment) and the standard libraries. */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Search } from 'lucide-react';
import type { KernelElement, KindInfo } from '../client/types';
import type { SysmlV2HostProps } from '../project/host';
import { useSysmlV2Model, type ModelStore } from './store';
import { AREAS, ancestors, areaOf, childrenOf, displayName, isPackage, typingSuffix } from './model';
import { notationFor } from './notation/notation';
import { MetaclassIcon } from './icons';
import { KernelNotice } from './KernelNotice';
import { CreateDialog } from './CreateDialog';
import { ElementPicker, Popup } from './ElementPicker';
import { kermlFile, offeredKinds, sectionsFor } from './offers';
import { useChartTextSync } from './chartText';
import { DesignDialog } from '../design/DesignDialog';
import { canLink } from '../design/model';
import { marksOf } from './problemList';
import { Advice, ProblemMark, Refusal } from './Problems';
import { openNativeStateMachine, stateDefinitionOf } from './stateMachine';
import './sysmlv2.css';

const ROW = 24;
const VIRTUAL_FROM = 200;

interface Row {
    key: string;
    depth: number;
    label: string;
    element?: KernelElement;
    library?: boolean;
    expandable: boolean;
    expanded: boolean;
}

interface Menu { x: number; y: number; element: KernelElement | null }

export function SysmlV2Explorer({ store: injected, ...host }: SysmlV2HostProps & { store?: ModelStore }) {
    const { elements, byId, files, kinds, diagnostics, status, selectionId, notice, store, edit } = useSysmlV2Model(host, injected);
    const [open, setOpen] = useState<Set<string>>(() => new Set(AREAS.map(area => `area:${area}`)));
    const [query, setQuery] = useState('');
    const [menu, setMenu] = useState<Menu | null>(null);
    const [renaming, setRenaming] = useState<{ key: string; id: string; name: string } | null>(null);
    const [creating, setCreating] = useState<{ kind: KindInfo; ownerId: string | null } | null>(null);
    const [refused, setRefused] = useState<{ element: KernelElement; message: string; reason?: string; fix?: string; references: string[] } | null>(null);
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
        const own = elements.filter(element => !element.isLibrary);
        const text = query.trim().toLowerCase();
        if (text) {
            for (const element of own) {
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
            out.push({ key, depth, label: displayName(element, byId), element, expandable: children.length > 0, expanded });
            if (expanded) children.forEach(child => push(child, depth + 1, scope));
        };
        for (const area of AREAS) {
            const key = `area:${area}`;
            const expanded = open.has(key);
            out.push({ key, depth: 0, label: area, expandable: true, expanded });
            if (!expanded) continue;
            // Parameters, subjects and other role features belong to their owner, not to the area list.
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

    const activate = (row: Row) => {
        const element = row.element;
        if (!element) return toggle(row);
        if (stateDefinitionOf(element, byId)) return void openNativeStateMachine(element, store, host);
        if (row.library) return toggle(row);
        if (element['@type'] === 'ViewUsage') return store.openView(element.id);
        store.setTab('diagram');
    };

    const remove = async (element: KernelElement, force: boolean) => {
        setRefused(null);
        const result = await edit({ type: 'delete', id: element.id, ...(force ? { force: true } : {}) });
        const failed = !result && store.getState().notice;
        if (failed && !force && failed.code === 'HAS_REFERENCES') {
            const listed = (failed.references ?? []).map(item => {
                const entry = item as { id?: string; qualifiedName?: string; name?: string };
                return typeof item === 'string' ? byId.get(item)?.qualifiedName ?? item : entry.qualifiedName ?? entry.name ?? byId.get(entry.id ?? '')?.qualifiedName ?? JSON.stringify(item);
            });
            setRefused({ element, message: failed.text, reason: failed.reason, fix: failed.fix, references: [...listed, ...failed.diagnostics.map(d => `${d.file}:${d.line} ${d.message}`)] });
        }
    };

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
        if (!row) return;
        const handled = () => event.preventDefault();
        if (event.key === 'ArrowDown') { handled(); moveCursor(cursor + 1); }
        else if (event.key === 'ArrowUp') { handled(); moveCursor(cursor - 1); }
        else if (event.key === 'Home') { handled(); moveCursor(0); }
        else if (event.key === 'End') { handled(); moveCursor(rows.length - 1); }
        else if (event.key === 'ArrowRight') { handled(); if (row.expandable && !row.expanded) toggle(row); else moveCursor(cursor + 1); }
        else if (event.key === 'ArrowLeft') {
            handled();
            if (row.expandable && row.expanded) toggle(row);
            else for (let i = cursor - 1; i >= 0; i--) if (rows[i].depth < row.depth) { moveCursor(i); break; }
        }
        else if (event.key === 'Enter') { handled(); activate(row); }
        else if (event.key === 'F2' && row.element && !row.library) { handled(); setRenaming({ key: row.key, id: row.element.id, name: row.element.name ?? '' }); }
        else if (event.key === 'Delete' && row.element && !row.library) { handled(); void remove(row.element, false); }
    };

    const marks = marksOf(diagnostics, byId);
    const height = listRef.current?.clientHeight || 600;
    const virtual = rows.length > VIRTUAL_FROM;
    const first = virtual ? Math.max(0, Math.floor(scroll / ROW) - 10) : 0;
    const last = virtual ? Math.min(rows.length, first + Math.ceil(height / ROW) + 20) : rows.length;

    const menuSections = useMemo(() => {
        if (!menu) return [];
        const path = menu.element ? menu.element.file : kermlFile(files) ?? files[0]?.path;
        return sectionsFor(menu.element, offeredKinds(menu.element, kinds, path));
    }, [menu, kinds, files]);

    const act = (action: () => void) => () => { setMenu(null); action(); };

    return (
        <div className="v2-explorer ui-surface" data-testid="v2-explorer" onClick={() => setMenu(null)}>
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
                        const editable = !!element && !row.library;
                        return (
                            <div key={row.key} role="treeitem" aria-level={row.depth + 1}
                                aria-expanded={row.expandable ? row.expanded : undefined}
                                aria-selected={element ? element.id === selectionId : undefined}
                                className={`v2-row${element && element.id === selectionId ? ' v2-row-selected' : ''}${index === cursor ? ' v2-row-cursor' : ''}${element ? '' : ' v2-row-area'}`}
                                style={{ paddingLeft: 4 + row.depth * 12 }}
                                title={element ? `${element.qualifiedName ?? row.label} «${notationFor(element['@type']).keyword}»` : row.label}
                                draggable={editable}
                                onDragStart={event => { if (element) event.dataTransfer.setData('application/x-adia-sysmlv2', element.id); }}
                                onDragOver={event => { if (editable) event.preventDefault(); }}
                                onDrop={event => {
                                    const id = event.dataTransfer.getData('application/x-adia-sysmlv2');
                                    if (!editable || !id || id === element!.id) return;
                                    event.preventDefault();
                                    void edit({ type: 'move', id, ownerId: element!.id });
                                }}
                                onClick={() => { setCursor(index); if (element) store.select(element.id); else toggle(row); }}
                                onDoubleClick={() => { if (element) activate(row); }}
                                onContextMenu={event => {
                                    event.preventDefault();
                                    event.stopPropagation();
                                    if (row.library) return;
                                    if (element) store.select(element.id);
                                    setMenu({ x: event.clientX, y: event.clientY, element: element ?? null });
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
                                {element && typingSuffix(element) && <span className="v2-muted">{typingSuffix(element)}</span>}
                                <ProblemMark mark={element && (row.expanded ? marks.own : marks.inside).get(element.id)} />
                                {element && <span className="v2-keyword">«{notationFor(element['@type']).keyword}»</span>}
                            </div>
                        );
                    })}
                </div>
            </div>

            {menu && (
                <Popup key={`${menu.x}:${menu.y}`} x={menu.x} y={menu.y} onClose={() => setMenu(null)}
                    className="v2-popup ui-card" role="menu" aria-label="Model element menu" data-testid="v2-tree-menu">
                    <div className="v2-popup-head">
                        <strong>{menu.element ? displayName(menu.element, byId) : 'Model'}</strong>
                        <span className="v2-keyword">{menu.element ? `«${notationFor(menu.element['@type']).keyword}»` : 'top level'}</span>
                    </div>
                    <ElementPicker sections={menuSections} itemRole="menuitem" itemTestId="v2-menu-create-" searchTestId="v2-menu-search"
                        onPick={kind => act(() => setCreating({ kind, ownerId: menu.element?.id ?? null }))()} />
                    {menu.element && (
                        <div className="v2-popup-actions">
                            <button role="menuitem" type="button" data-help-topic="sysml-v2" onClick={act(() => {
                                const row = rows.find(item => item.element?.id === menu.element!.id);
                                if (row) setRenaming({ key: row.key, id: menu.element!.id, name: menu.element!.name ?? '' });
                            })}>Rename</button>
                            <button role="menuitem" type="button" data-help-topic="sysml-v2" onClick={act(() => { void remove(menu.element!, false); })}>Delete</button>
                            <button role="menuitem" type="button" data-help-topic="sysml-v2" onClick={act(() => {
                                if (stateDefinitionOf(menu.element!, byId)) void openNativeStateMachine(menu.element!, store, host);
                                else if (menu.element!['@type'] === 'ViewUsage') store.openView(menu.element!.id);
                                else store.setTab('diagram');
                            })}>Open in diagram</button>
                            <button role="menuitem" type="button" data-help-topic="sysml-v2" onClick={act(() => store.goToText(menu.element!))}>Go to text</button>
                            {canLink(menu.element) && (
                                <button role="menuitem" type="button" data-help-topic="sysml-v2" data-testid="v2-menu-design" onClick={act(() => setLinking(menu.element!.id))}>Link to a design…</button>
                            )}
                            <button role="menuitem" type="button" data-help-topic="sysml-v2" onClick={act(() => store.showImpact(menu.element!.id))}>Impact</button>
                        </div>
                    )}
                </Popup>
            )}

            {refused && (
                <div className="v2-modal" role="alertdialog" aria-label="Element is referenced">
                    <div className="v2-modal-card ui-card">
                        <strong>“{displayName(refused.element, byId)}” is still referenced</strong>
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
            )}

            {linking && <DesignDialog store={store} elementId={linking} onClose={() => setLinking(null)} />}

            {creating && <CreateDialog kind={creating.kind} ownerId={creating.ownerId} store={store} onClose={() => setCreating(null)} />}
        </div>
    );
}
