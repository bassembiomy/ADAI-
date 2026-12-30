/** Search box over the offered element kinds, and the small window it lives in (tree menu, double-click on a diagram). */
import { createPortal } from 'react-dom';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KindInfo } from '../client/types';
import { kindTestId } from './model';
import { rankKinds, type KindSection } from './offers';
import { MetaclassIcon } from './icons';

const EDGE = 8;

/** At the pointer, moved inside the window; Escape and a press elsewhere close it. */
export function Popup({ x, y, onClose, children, ...rest }: {
    x: number; y: number; onClose: () => void; children: React.ReactNode;
    className: string; role: string; 'aria-label': string; 'data-testid': string;
}) {
    const box = useRef<HTMLDivElement>(null);
    const close = useRef(onClose);
    close.current = onClose;
    useLayoutEffect(() => {
        const element = box.current!;
        element.style.left = `${x}px`;
        element.style.top = `${y}px`;
        const at = element.getBoundingClientRect();
        // A contained panel moves the origin of `position: fixed`, so correct by what was measured.
        const inside = (wanted: number, size: number, room: number) => Math.max(EDGE, Math.min(wanted, room - size - EDGE));
        element.style.left = `${x + inside(x, at.width, window.innerWidth) - at.left}px`;
        element.style.top = `${y + inside(y, at.height, window.innerHeight) - at.top}px`;
    }, [x, y]);
    useEffect(() => {
        const onDown = (event: MouseEvent) => { if (!box.current?.contains(event.target as Node)) close.current(); };
        const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); close.current(); } };
        // Capture: the canvas stops these events before they bubble.
        window.addEventListener('mousedown', onDown, true);
        window.addEventListener('keydown', onKey);
        return () => {
            window.removeEventListener('mousedown', onDown, true);
            window.removeEventListener('keydown', onKey);
        };
    }, []);
    const keep = (event: React.SyntheticEvent) => event.stopPropagation();
    // In the body, so that the resize bar of the panel it was opened in cannot lie over it.
    return createPortal(<div data-help-topic="sysml-v2-diagrams" ref={box} {...rest} onClick={keep} onDoubleClick={keep} onContextMenu={event => { event.preventDefault(); keep(event); }}>{children}</div>, document.body);
}

export function ElementPicker({ sections, itemRole, itemTestId, searchTestId, reasons, onPick }: {
    sections: KindSection[];
    itemRole: 'menuitem' | 'option';
    /** Prefix of the test id of each entry. */
    itemTestId: string;
    searchTestId: string;
    /** Why a kind cannot be added yet: it is listed, but stays closed. */
    reasons?: Map<string, string>;
    onPick: (kind: KindInfo) => void;
}) {
    const [query, setQuery] = useState('');
    const [cursor, setCursor] = useState(0);
    const input = useRef<HTMLInputElement>(null);
    const list = useRef<HTMLDivElement>(null);
    const searching = !!query.trim();
    const shown: KindSection[] = searching ? [{ title: '', kinds: rankKinds(sections.flatMap(section => section.kinds), query) }] : sections;
    const flat = shown.flatMap(section => section.kinds);

    useEffect(() => { input.current?.focus({ preventScroll: true }); }, []);
    useEffect(() => { list.current?.querySelector('[data-cursor]')?.scrollIntoView?.({ block: 'nearest' }); }, [cursor, query]);

    const onKeyDown = (event: React.KeyboardEvent) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            setCursor(value => Math.max(0, Math.min(flat.length - 1, value + (event.key === 'ArrowDown' ? 1 : -1))));
        } else if (event.key === 'Enter') {
            event.preventDefault();
            if (flat[cursor]) pick(flat[cursor]);
        }
    };

    const pick = (kind: KindInfo) => { if (!reasons?.get(kind.kind)) onPick(kind); };
    let index = 0;
    return (
        <>
            <input ref={input} className="v2-picker-search" data-help-topic="sysml-v2-diagrams" data-testid={searchTestId} aria-label="Search element"
                placeholder="Search element" value={query} onKeyDown={onKeyDown}
                onChange={event => { setQuery(event.target.value); setCursor(0); }} />
            <div ref={list} className="v2-picker-list" role={itemRole === 'option' ? 'listbox' : 'group'} aria-label="Elements">
                {!flat.length && <p className="v2-empty">No element matches.</p>}
                {shown.map(section => (
                    <React.Fragment key={section.title}>
                        {section.title && <div className="v2-picker-title" role="presentation">{section.title}</div>}
                        {section.kinds.map(kind => {
                            const at = index++;
                            const reason = reasons?.get(kind.kind);
                            return (
                                <button key={kind.kind} type="button" role={itemRole} className="v2-picker-item" data-help-topic="sysml-v2-diagrams"
                                    data-testid={`${itemTestId}${kindTestId(kind.kind)}`} title={reason ?? kind.description ?? `«${kind.keyword}»`}
                                    aria-disabled={reason ? true : undefined}
                                    aria-selected={itemRole === 'option' ? at === cursor : undefined} data-cursor={at === cursor ? '' : undefined}
                                    onMouseEnter={() => setCursor(at)} onClick={() => pick(kind)}>
                                    <MetaclassIcon metaclass={kind.metaclass} /> {kind.title ?? kind.label}
                                    {reason && <small className="v2-muted v2-picker-reason">{reason}</small>}
                                </button>
                            );
                        })}
                    </React.Fragment>
                ))}
            </div>
        </>
    );
}
