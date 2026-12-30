/** The list of predictions and the card that explains a marked mistake, placed at a position of the text. */
import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { Wrench } from 'lucide-react';
import type { Diagnostic, Repair } from '../../client/types';
import { Advice, SeverityIcon } from '../Problems';
import type { Completion } from './completion';

/** A place in the window: below `bottom`, or above `top` when there is more room. */
export interface Anchor { left: number; top: number; bottom: number }

export function usePlacement(anchor: () => Anchor | null) {
    const ref = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        const node = ref.current;
        const at = anchor();
        if (!node || !at) return;
        const scrolled = node.scrollTop;
        node.style.maxHeight = '';
        const below = window.innerHeight - at.bottom - 8, above = at.top - 8;
        const up = node.offsetHeight > below && above > below;
        const height = Math.min(node.offsetHeight, up ? above : below);
        if (node.offsetHeight > height) node.style.maxHeight = `${height}px`;
        node.scrollTop = scrolled;
        const left = Math.max(8, Math.min(at.left, window.innerWidth - node.offsetWidth - 8));
        const top = up ? at.top - height - 2 : at.bottom + 2;
        node.style.left = `${left}px`;
        node.style.top = `${top}px`;
        // A transformed panel around the editor would move a fixed box.
        const placed = node.getBoundingClientRect();
        if (placed.width && (Math.abs(placed.left - left) > 1 || Math.abs(placed.top - top) > 1)) {
            node.style.left = `${2 * left - placed.left}px`;
            node.style.top = `${2 * top - placed.top}px`;
        }
    });
    return ref;
}

/** The pointer and clicks in a popup must not take the focus from the text. */
const keepFocus = (event: React.MouseEvent) => event.preventDefault();

export function CompletionPopup({ id, items, index, anchor, onPick }: { id: string; items: Completion[]; index: number; anchor: () => Anchor | null; onPick: (index: number) => void }) {
    const ref = usePlacement(anchor);
    useEffect(() => {
        const list = ref.current;
        const chosen = list?.children[index] as HTMLElement | undefined;
        if (!list || !chosen) return;
        if (chosen.offsetTop < list.scrollTop) list.scrollTop = chosen.offsetTop;
        const bottom = chosen.offsetTop + chosen.offsetHeight - list.clientHeight;
        if (bottom > list.scrollTop) list.scrollTop = bottom;
    }, [index, items, ref]);
    return (
        <div ref={ref} id={id} role="listbox" aria-label="Predictions" data-testid="v2-completions" className="v2-completions ui-card" data-help-topic="sysml-v2-text" onMouseDown={keepFocus}>
            {items.map((item, i) => (
                <div key={`${item.label}:${item.detail}:${i}`} id={`${id}-${i}`} role="option" aria-selected={i === index} data-kind={item.kind}
                    data-help-topic="sysml-v2-text" onClick={() => onPick(i)}>
                    <span>{item.label}</span><span className="v2-completion-detail">{item.detail}</span>
                </div>
            ))}
        </div>
    );
}

export function MarkCard({ diagnostics, anchor, blocked, onRepair, onPointer }: {
    diagnostics: Diagnostic[]; anchor: () => Anchor | null; blocked: (repair: Repair) => boolean;
    onRepair: (repair: Repair) => void; onPointer: (inside: boolean) => void;
}) {
    const ref = usePlacement(anchor);
    return (
        <div ref={ref} role="dialog" aria-label="Explanation" data-testid="v2-mark-card" data-help-topic="sysml-v2-text" className="v2-mark-card ui-card"
            onMouseDown={keepFocus} onMouseEnter={() => onPointer(true)} onMouseLeave={() => onPointer(false)}>
            {diagnostics.map((diagnostic, index) => (
                <section key={index} className={`v2-mark-${diagnostic.severity}`}>
                    <strong><SeverityIcon severity={diagnostic.severity} /> {diagnostic.title ?? diagnostic.severity}</strong>
                    <p className="v2-advice">{diagnostic.message}</p>
                    <Advice reason={diagnostic.reason} fix={diagnostic.fix} />
                    <DraftFixes repairs={diagnostic.repairs} blocked={blocked} onRepair={onRepair} />
                </section>
            ))}
        </div>
    );
}

/** One button for each repair; it changes the unapplied text only. */
export function DraftFixes({ repairs, blocked, onRepair }: { repairs?: Repair[]; blocked: (repair: Repair) => boolean; onRepair: (repair: Repair) => void }) {
    if (!repairs?.length) return null;
    return (
        <div className="v2-inline v2-fixes">
            {repairs.map(repair => (
                <button key={`${repair.label}:${repair.edits[0].start}`} type="button" className="ui-control v2-button v2-fix" data-testid="v2-draft-fix"
                    data-help-topic="sysml-v2-text" disabled={blocked(repair)} onClick={() => onRepair(repair)}>
                    <Wrench size={12} aria-hidden="true" /> {repair.label}
                </button>
            ))}
        </div>
    );
}
