/** The permanent place of the parameters: mine on one side, those of the design on the other, and which equals which. */
import React, { useEffect, useState } from 'react';
import type { DesignName } from '../client/toolClient';
import type { PanelProps } from '../ui/panels/types';
import type { ModelStore } from '../ui/store';
import { displayName } from '../ui/model';
import { AllowDialog, DesignDialog } from './DesignDialog';
import { DesignStrip } from './DesignViews';
import { writeLink, type MappedValue } from './edits';
import { attributesOfPart, hasValue, pairsOf, quantityText, sourceOf } from './model';
import { needsUnit, UNIT_REASON, UnitField } from './UnitField';
import { misfit, PARAMETER_TYPES, valueText } from './quantities';
import { useModelState } from './useModelState';

const WAY = { fromDesign: 'design → model', toDesign: 'model → design' };
const NUMBER = /^-?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?$/;

const button = (label: string, testId: string, onClick: () => void, primary = false, disabled = false) => (
    <button type="button" className={`ui-control v2-button${primary ? ' v2-primary' : ''}`} data-help-topic="sysml-v2-design" data-testid={testId} disabled={disabled} onClick={onClick}>{label}</button>
);

export function ParametersPanel({ store }: PanelProps) {
    const { link, byId, files } = useModelState(store);
    const [chosen, setChosen] = useState('');
    const [linking, setLinking] = useState(false);
    useEffect(() => {
        store.watchDesigns(true);
        return () => store.watchDesigns(false);
    }, [store]);
    const design = link.designs.find(item => item.elementId === chosen) ?? link.designs[0];
    const looking = !design && !link.fresh && !link.failed && files.some(file => file.text.includes('DesignSource'));
    return (
        <div className="v2-param">
            {!design ? (
                <div className="v2-empty">
                    <p>{looking ? 'Looking for linked designs…' : link.failed || 'No part of the model is linked to a design yet. Link one to choose which of your parameters equal those of the design.'}</p>
                    {!looking && button('Link to a design…', 'v2-param-link-design', () => setLinking(true), true)}
                </div>
            ) : (
                <>
                    <div className="v2-toolbar">
                        {link.designs.length > 1 ? (
                            <label className="v2-inline">Part
                                <select data-help-topic="sysml-v2-design" data-testid="v2-param-part" value={design.elementId} onChange={event => setChosen(event.target.value)}>
                                    {link.designs.map(item => <option key={item.elementId} value={item.elementId}>{item.name}</option>)}
                                </select>
                            </label>
                        ) : <strong>Parameters of {design.name}</strong>}
                        {button('Link another part…', 'v2-param-link-design', () => setLinking(true))}
                    </div>
                    <DesignStrip store={store} only={design.elementId} refresh />
                    <Pairs key={design.elementId} store={store} partId={design.elementId} />
                </>
            )}
            {linking && <DesignDialog store={store} onClose={() => setLinking(false)} />}
        </div>
    );
}

function Pairs({ store, partId }: { store: ModelStore; partId: string }) {
    const { link, byId } = useModelState(store);
    const [mine, setMine] = useState('');
    const [theirs, setTheirs] = useState('');
    const [way, setWay] = useState<MappedValue['direction']>('fromDesign');
    const [unit, setUnit] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [asking, setAsking] = useState<MappedValue | null>(null);
    const [creating, setCreating] = useState(false);

    const part = byId.get(partId);
    const source = part && sourceOf(part);
    if (!part || !source) return <p className="v2-empty">Reading the model…</p>;
    const list = link.lists[partId];
    const status = link.status[partId];
    const read = status?.state === 'current' ? link.evidence[partId] : undefined;
    const pairs = pairsOf(part, byId);
    const attributes = attributesOfPart(part, byId);
    const free = attributes.filter(item => !pairs.some(pair => pair.attribute === item.name));
    const offered = list?.names ?? [];
    const named = new Map(offered.map(item => [item.name, item]));
    const open = offered.filter(item => !pairs.some(pair => pair.name === item.name));
    const picked = named.get(theirs);
    const attribute = attributes.find(item => item.name === mine);
    const unitNeeded = !!attribute && needsUnit(picked, attribute.element, byId);
    const settable = picked?.canSet !== false;
    const direction = settable ? way : 'fromDesign';
    const label = (item: DesignName) => item.label || item.name;

    /** Writes the chosen pairs of the part as one undoable step. */
    const write = async (values: MappedValue[]) => {
        setBusy(true);
        setError('');
        try {
            const done = await writeLink(store, partId, sourceOf(store.getState().byId.get(partId)!)!, values);
            if (!done) setError(store.getState().notice?.text ?? 'The model could not take the change. Correct the model text first, then try again.');
            return done;
        } finally {
            setBusy(false);
        }
    };
    const pair = async (value: MappedValue) => {
        const now = store.getState().byId.get(partId);
        if (now && await write([...pairsOf(now, store.getState().byId).filter(item => item.attribute !== value.attribute), value])) {
            setMine('');
            setTheirs('');
            setWay('fromDesign');
            setUnit('');
        }
    };
    const add = async () => {
        if (!attribute || !picked || !list?.current) return setError('Choose one of your parameters and one of the design.');
        if (unitNeeded && !unit.trim()) return setError(`State the unit of "${label(picked)}": the tool gives it as a plain number, and a mm read as m would give a false verdict.`);
        const wrong = misfit(attribute.element, attribute.name, unitNeeded ? unit.trim() : picked.unit, label(picked), byId);
        if (wrong) return setError(wrong);
        const value: MappedValue = { attribute: attribute.name, name: picked.name, direction, ...(unitNeeded ? { unit: unit.trim() } : {}) };
        if (direction === 'toDesign') {
            if (!hasValue(part, attribute.name, byId)) return setError(`Give ${attribute.name} a value first: the design gets it from the model. Set it in the properties of the part, or choose "design → model".`);
            const state = await store.tools.request({ action: 'state', tool: source.toolName, uri: source.uri });
            if (!(state.ok && state.approved && state.change)) return setAsking(value);
        }
        await pair(value);
    };

    return (
        <div className="v2-param-body">
            <div className="v2-scroll v2-param-main">
                <h4>Equal to each other</h4>
                {pairs.length ? (
                    <table className="v2-table">
                        <thead><tr><th>Mine</th><th /><th>In the design</th><th>Present value</th><th>Direction</th><th /></tr></thead>
                        <tbody>{pairs.map(item => {
                            const found = named.get(item.name);
                            const value = item.direction === 'fromDesign' ? read?.values.find(entry => entry.name === item.name) : list?.current ? found : undefined;
                            const gone = list?.current && !found;
                            return (
                                <tr key={item.attribute} data-testid={`v2-param-link-${item.attribute}`}>
                                    <td>{item.attribute}</td><td>=</td><td>{found ? label(found) : item.name}</td>
                                    <td>{gone ? <span className="v2-warning">not in the design any more</span>
                                        : value ? quantityText(value.value, value.unit || item.unit) : <span className="v2-muted">not current</span>}</td>
                                    <td>{WAY[item.direction]}</td>
                                    <td><button type="button" className="ui-control v2-button" data-help-topic="sysml-v2-design" data-testid={`v2-param-unlink-${item.attribute}`} disabled={busy}
                                        aria-label={`Remove the pair ${item.attribute} = ${item.name}`}
                                        onClick={() => { void write(pairs.filter(other => other.attribute !== item.attribute)); }}>Delete</button></td>
                                </tr>
                            );
                        })}</tbody>
                    </table>
                ) : <p className="v2-muted">Nothing yet. Choose below which of your parameters equals which one of the design.</p>}

                <h4>Add a pair</h4>
                <div className="v2-param-add">
                    <label className="v2-field"><span>Mine</span>
                        <select data-help-topic="sysml-v2-design" data-testid="v2-param-mine" value={mine} onChange={event => setMine(event.target.value)}>
                            <option value="">Choose…</option>
                            {free.map(item => <option key={item.name} value={item.name}>{item.name}</option>)}
                        </select>
                    </label>
                    <span className="v2-param-equals" aria-hidden="true">=</span>
                    <label className="v2-field"><span>In the design</span>
                        <select data-help-topic="sysml-v2-design" data-testid="v2-param-theirs" value={theirs} onChange={event => setTheirs(event.target.value)}>
                            <option value="">Choose…</option>
                            {open.map(item => <option key={item.name} value={item.name}>{label(item)}</option>)}
                        </select>
                    </label>
                    <label className="v2-field"><span>Direction</span>
                        <select data-help-topic="sysml-v2-design" data-testid="v2-param-direction" value={direction} onChange={event => setWay(event.target.value as MappedValue['direction'])}>
                            <option value="fromDesign">{WAY.fromDesign}</option>
                            <option value="toDesign" disabled={!settable}>{WAY.toDesign}</option>
                        </select>
                    </label>
                    {button('Add', 'v2-param-add', () => { void add(); }, true, busy || !list?.current)}
                </div>
                {unitNeeded && <><UnitField name={mine} testId="v2-param-unit" value={unit} onChange={setUnit} /><p className="v2-muted">{source.toolName} gives this number without a unit. {UNIT_REASON}</p></>}
                {error && <div className="v2-error" role="alert">{error}</div>}

                {creating
                    ? <NewParameter store={store} partId={partId} taken={attributes.map(item => item.name)} onDone={name => { setCreating(false); if (name) { setMine(name); setError(''); } }} />
                    : <div className="v2-inline">{button('New parameter…', 'v2-param-new', () => setCreating(true))}<span className="v2-muted">Adds an attribute to {displayName(part, byId)}.</span></div>}
            </div>
            <aside className="v2-param-design ui-card" aria-label="Parameters of the design">
                <h4>In the design</h4>
                {!list && <p className="v2-muted">{status && status.state !== 'idle' && status.state !== 'current' && status.state !== 'checking' ? status.message : 'Reading the design…'}</p>}
                {list?.reading && <p className="v2-muted" role="status">Reading the design…</p>}
                {list && !list.current && !list.reading && (
                    <p className="v2-warning">{list.error || status?.message || 'The design changed.'}{list.names ? ' The list below is from before.' : ''}</p>
                )}
                {list?.current && !offered.length && <p className="v2-warning">The design offers nothing. Give it named values (mass, dimensions, variables) and save it.</p>}
                <ul className={list?.current ? '' : 'v2-param-old'}>
                    {offered.map(item => (
                        <li key={item.name} data-testid={`v2-param-offered-${item.name}`}>
                            <span>{label(item)}</span>
                            <span>{quantityText(item.value, item.unit)}{list?.added.includes(item.name) && <span className="v2-badge v2-param-new">new</span>}</span>
                        </li>
                    ))}
                </ul>
            </aside>
            {asking && <AllowDialog store={store} tool={source.toolName} uri={source.uri} onClose={() => setAsking(null)} onAllowed={change => {
                if (change) void pair(asking);
                else setError(`Not added: "${asking.attribute}" goes into the design, and ADIA was not allowed to change it.`);
            }} />}
        </div>
    );
}

function NewParameter({ store, partId, taken, onDone }: { store: ModelStore; partId: string; taken: string[]; onDone: (name?: string) => void }) {
    const [name, setName] = useState('');
    const [type, setType] = useState(PARAMETER_TYPES[0]);
    const [value, setValue] = useState('');
    const [unit, setUnit] = useState(PARAMETER_TYPES[0].units[0]);
    const [error, setError] = useState('');
    const save = async () => {
        const wanted = name.trim();
        const number = value.trim().replace(',', '.');
        if (!/^[A-Za-z_]\w*$/.test(wanted)) return setError('A name starts with a letter and has only letters, digits and "_", for example bodyWidth.');
        if (taken.includes(wanted)) return setError(`This part already has "${wanted}". Choose another name.`);
        if (number && !NUMBER.test(number)) return setError('The value must be a number, for example 1.6. Leave it empty if the design gives it.');
        const result = await store.edit({
            type: 'create', ownerId: partId, kind: 'attribute', name: wanted, typedBy: type.type, ...(number ? { value: valueText(number, unit) } : {}),
        });
        if (result) onDone(wanted);
        else setError(store.getState().notice?.text ?? 'The model could not take the parameter. Correct the model text first, then try again.');
    };
    return (
        <div data-help-topic="sysml-v2-design" className="v2-param-create" role="group" aria-label="New parameter" onKeyDown={event => { if (event.key === 'Escape') onDone(); if (event.key === 'Enter') void save(); }}>
            <label className="v2-field"><span>Name</span>
                <input autoFocus data-help-topic="sysml-v2-design" data-testid="v2-param-new-name" spellCheck={false} value={name} onChange={event => setName(event.target.value)} />
            </label>
            <label className="v2-field"><span>Kind</span>
                <select data-help-topic="sysml-v2-design" data-testid="v2-param-new-type" value={type.label} onChange={event => {
                    const next = PARAMETER_TYPES.find(item => item.label === event.target.value)!;
                    setType(next);
                    setUnit(next.units[0]);
                }}>{PARAMETER_TYPES.map(item => <option key={item.label}>{item.label}</option>)}</select>
            </label>
            <label className="v2-field"><span>Value (optional)</span>
                <input data-help-topic="sysml-v2-design" data-testid="v2-param-new-value" inputMode="decimal" value={value} onChange={event => setValue(event.target.value)} />
            </label>
            {!!type.units.length && (
                <label className="v2-field"><span>Unit</span>
                    <select data-help-topic="sysml-v2-design" data-testid="v2-param-new-unit" value={unit} onChange={event => setUnit(event.target.value)}>
                        {type.units.map(item => <option key={item}>{item}</option>)}
                    </select>
                </label>
            )}
            {button('Create', 'v2-param-new-save', () => { void save(); }, true)}
            {button('Cancel', 'v2-param-new-cancel', () => onDone())}
            {error && <div className="v2-error" role="alert">{error}</div>}
        </div>
    );
}
