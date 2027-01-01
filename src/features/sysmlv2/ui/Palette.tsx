/** The palette column: a group choice, a search and foldable categories with one element per line. */
import React, { useState } from 'react';
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import type { KindGroup, KindInfo } from '../client/types';
import { MetaclassIcon } from './icons';
import { kindTestId } from './model';
import { GROUP_NAMES, rankKinds } from './offers';

const STORE_KEY = 'adia.sysmlv2.palette';
/** `v2-create-<field>` names the fields of the creation dialog, and a subject is one of them. */
const itemId = (kind: string) => (kind === 'subject' ? 'v2-palette-subject' : `v2-create-${kindTestId(kind)}`);
/** Rarely used, so closed until asked for. */
const CLOSED_AT_FIRST: string[] = ['annotation', 'metadata', 'kerml'];

function remembered(): { folded: boolean; closed: string[] } {
    try {
        const saved = JSON.parse(localStorage.getItem(STORE_KEY) ?? 'null');
        if (saved && Array.isArray(saved.closed)) return { folded: !!saved.folded, closed: saved.closed };
    } catch { /* storage blocked or damaged: use the defaults */ }
    return { folded: false, closed: CLOSED_AT_FIRST };
}

export function Palette({ kinds, group, suited, hasKermlFile, busy, reasons, onGroup, onPick }: {
    kinds: KindInfo[];
    /** '' = the groups that suit the view, 'all', or one group. */
    group: string;
    suited: KindGroup[] | undefined;
    hasKermlFile: boolean;
    busy: boolean;
    /** Why a kind cannot be added where it would go now. */
    reasons?: Map<string, string>;
    onGroup: (group: string) => void;
    onPick: (kind: KindInfo) => void;
}) {
    const [{ folded, closed }, setState] = useState(remembered);
    const [query, setQuery] = useState('');
    const change = (next: { folded: boolean; closed: string[] }) => {
        setState(next);
        try { localStorage.setItem(STORE_KEY, JSON.stringify(next)); } catch { /* not remembered */ }
    };
    const searching = !!query.trim();
    const groups = new Map<KindGroup, KindInfo[]>();
    kinds.forEach(kind => groups.set(kind.group, [...(groups.get(kind.group) ?? []), kind]));
    // A search looks through every category, not only the ones of the view.
    const found = new Set(rankKinds(kinds, query));
    const visible = [...groups]
        .filter(([name]) => searching || group === 'all' || (group ? name === group : suited!.includes(name)))
        .map(([name, list]) => [name, list.filter(kind => found.has(kind))] as const)
        .filter(([, list]) => list.length);

    const toggle = (
        <button type="button" className="ui-control v2-button v2-palette-toggle" data-help-topic="sysml-v2-diagrams" data-testid="v2-palette-toggle"
            aria-label={folded ? 'Show the palette' : 'Hide the palette'} title={folded ? 'Show the palette' : 'Hide the palette'} aria-expanded={!folded}
            onClick={() => change({ folded: !folded, closed })}>
            {folded ? <PanelLeftOpen size={13} /> : <PanelLeftClose size={13} />}
        </button>
    );
    if (folded) return <nav className="v2-palette v2-palette-folded ui-card" aria-label="Palette">{toggle}</nav>;
    return (
        <nav className="v2-palette ui-card" aria-label="Palette">
            <div className="v2-palette-top">
                {toggle}
                <select aria-label="Palette group" data-help-topic="sysml-v2-diagrams" data-testid="v2-palette-group" value={group} onChange={event => onGroup(event.target.value)}>
                    {suited && <option value="">Suited to this view</option>}
                    <option value="all">All elements</option>
                    {[...groups.keys()].map(name => <option key={name} value={name}>{GROUP_NAMES[name]} only</option>)}
                </select>
                <input aria-label="Search palette" data-help-topic="sysml-v2-diagrams" data-testid="v2-palette-search" placeholder="Search"
                    value={query} onChange={event => setQuery(event.target.value)} />
            </div>
            <div className="v2-palette-list">
                {searching && !visible.length && <p className="v2-empty">No element matches.</p>}
                {visible.map(([name, list]) => {
                    const blocked = name === 'kerml' && !hasKermlFile;
                    return (
                        <details key={name} className="v2-palette-group" role="group" aria-label={name} open={searching || !closed.includes(name)}>
                            <summary data-help-topic="sysml-v2-diagrams" onClick={event => {
                                event.preventDefault();
                                if (!searching) change({ folded, closed: closed.includes(name) ? closed.filter(item => item !== name) : [...closed, name] });
                            }}>{GROUP_NAMES[name]}</summary>
                            {list.map(kind => {
                                const reason = reasons?.get(kind.kind);
                                return (
                                <button key={kind.kind} type="button" className="v2-palette-item" data-help-topic="sysml-v2-diagrams" data-testid={itemId(kind.kind)}
                                    title={blocked ? 'KerML elements need a .kerml file: add one in the Text tab.' : reason ?? `${kind.title ?? kind.label} «${kind.keyword}»`}
                                    disabled={busy || blocked} aria-disabled={reason ? true : undefined} onClick={() => { if (!reason) onPick(kind); }}>
                                    <MetaclassIcon metaclass={kind.metaclass} /> <span>{kind.title ?? kind.label}</span>
                                </button>
                                );
                            })}
                        </details>
                    );
                })}
            </div>
        </nav>
    );
}
