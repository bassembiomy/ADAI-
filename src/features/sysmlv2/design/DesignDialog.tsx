/** "Link to a design…": which part, tool and file, and which values go which way. */
import { createPortal } from 'react-dom';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { DesignName, ToolInfo, ToolReply } from '../client/toolClient';
import type { ModelStore } from '../ui/store';
import { displayName, referenceName } from '../ui/model';
import { useModelState } from './useModelState';
import { attributesOfPart, canLink, filePath, fileUri, isQuantity, metadataOf, quantityText, sourceOf, VALUE_TYPE } from './model';
import { removeLink, writeLink, type MappedValue } from './edits';

const desktop = () => typeof window !== 'undefined' && !!(window as any).electronAPI;
const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');

export function DesignDialog({ store, elementId, onClose }: { store: ModelStore; elementId?: string; onClose: () => void }) {
    const { elements, byId } = useModelState(store);
    const parts = useMemo(() => {
        const list = elements.filter(item => canLink(item) && item.name);
        const count = new Map<string, number>();
        list.forEach(item => count.set(item.name!, (count.get(item.name!) ?? 0) + 1));
        return list.map(item => ({ id: item.id, label: count.get(item.name!)! > 1 ? referenceName(item, byId) : displayName(item, byId) }));
    }, [elements, byId]);
    const [partId, setPartId] = useState(elementId ?? '');
    const [tools, setTools] = useState<ToolInfo[] | null>(null);
    const [tool, setTool] = useState('');
    const [file, setFile] = useState('');
    const [configuration, setConfiguration] = useState('');
    const [change, setChange] = useState(false);
    /** Until the person clicks the box it shows what this machine already allows, and confirming leaves that as it is. */
    const touched = useRef(false);
    const [offered, setOffered] = useState<DesignName[] | null>(null);
    const [mapping, setMapping] = useState<Record<string, string>>({});
    const [directions, setDirections] = useState<Record<string, MappedValue['direction']>>({});
    const [units, setUnits] = useState<Record<string, string>>({});
    const [busy, setBusy] = useState('');
    const [error, setError] = useState('');

    const part = byId.get(partId);
    const attributes = useMemo(() => (part ? attributesOfPart(part, byId) : []), [part, byId]);
    const linked = part ? sourceOf(part) : null;

    useEffect(() => {
        void store.tools.request({ action: 'tools' }).then(reply => {
            if (reply.ok) setTools(reply.tools ?? []);
            else { setTools([]); setError(reply.message ?? 'The design tools of this machine could not be listed.'); }
        });
    }, [store]);

    // The part chosen brings its link, if it has one.
    useEffect(() => {
        const element = store.getState().byId.get(partId);
        const source = element ? sourceOf(element) : null;
        setTool(source?.toolName ?? '');
        setFile(source ? filePath(source.uri) : '');
        setConfiguration(source?.configuration ?? '');
        touched.current = false;
        setOffered(null);
        setError('');
        const mapped: Record<string, string> = {};
        const ways: Record<string, MappedValue['direction']> = {};
        const stated: Record<string, string> = {};
        for (const { name, element: attribute, own } of element ? attributesOfPart(element, store.getState().byId) : []) {
            const values = own ? metadataOf(attribute, VALUE_TYPE)?.values : undefined;
            if (!values) continue;
            mapped[name] = String(values.name ?? '');
            if (values.unit) stated[name] = String(values.unit);
            if (String(values.direction ?? '').endsWith('toDesign')) ways[name] = 'toDesign';
        }
        setMapping(mapped);
        setDirections(ways);
        setUnits(stated);
    }, [partId, store]);

    const uri = fileUri(file);
    useEffect(() => {
        let stale = false;
        if (!touched.current) setChange(false);
        if (!tool || !uri) return;
        const timer = setTimeout(() => {
            void store.tools.request({ action: 'state', tool, uri }).then(state => {
                if (!stale && !touched.current) setChange(!!(state.ok && state.approved && state.change));
            });
        }, 250);
        return () => { stale = true; clearTimeout(timer); };
    }, [store, tool, uri, partId]);
    const refuse = (reply: ToolReply, fallback: string) => { setError(reply.message || fallback); return false; };

    /** Asks the person at this machine for the permission the link needs, unless it is already given as wanted. */
    const approve = async (wanted: boolean | null): Promise<boolean> => {
        const state = await store.tools.request({ action: 'state', tool, uri: uri! });
        if (!state.ok) return refuse(state, 'The file could not be looked at.');
        if (state.exists === false) return refuse({ ok: false }, `The file ${filePath(uri!)} does not exist. Check the path.`);
        if (state.approved && (wanted === null || !!state.change === wanted)) return true;
        const reply = await store.tools.request({ action: 'approve', tool, uri: uri!, change: wanted ?? false });
        return reply.ok || refuse(reply, `ADIA was not allowed to open ${filePath(uri!)}.`);
    };

    const incomplete = () => {
        if (!part) return 'Choose the part of the model.';
        if (!tool) return 'Choose the design tool.';
        if (!uri) return 'Type the full path of the design file, for example C:\\cad\\car.SLDASM or /home/me/car.FCStd.';
        return '';
    };

    const read = async () => {
        const missing = incomplete();
        if (missing) return setError(missing);
        setError('');
        setBusy('read');
        try {
            if (!await approve(null)) return;
            const reply = await store.tools.request({ action: 'names', tool, uri: uri!, ...(configuration.trim() ? { configuration: configuration.trim() } : {}) });
            if (!reply.ok) return void refuse(reply, `${tool} could not read the design.`);
            const names = reply.names ?? [];
            setOffered(names);
            setMapping(current => {
                const next = { ...current };
                for (const { name } of attributes) {
                    const same = names.find(item => plain(item.name) === plain(name) || plain(item.label ?? '') === plain(name));
                    if (next[name] === undefined && same) next[name] = same.name;
                }
                return next;
            });
        } finally {
            setBusy('');
        }
    };

    const names = new Map((offered ?? []).map(item => [item.name, item]));
    /** A quantity whose value the tool gives as a plain number: the person says which unit it is in. */
    const unitless = new Set(attributes.filter(item => names.get(mapping[item.name])?.unit === '' && isQuantity(item.element, byId)).map(item => item.name));
    // Before "Read" nothing is known of the design, so a stated unit stays.
    const unitShown = (name: string) => !!mapping[name] && (offered ? unitless.has(name) : units[name] !== undefined);
    const mapped: MappedValue[] = attributes.filter(item => mapping[item.name]).map(item => ({
        attribute: item.name, name: mapping[item.name], direction: directions[item.name] ?? 'fromDesign',
        ...(unitShown(item.name) && units[item.name]?.trim() ? { unit: units[item.name].trim() } : {}),
    }));

    const confirm = async () => {
        const missing = incomplete();
        if (missing) return setError(missing);
        if (!mapped.length) return setError('Choose for at least one attribute the value of the design it stands for. "Read" lists them.');
        const twice = mapped.find((item, index) => mapped.findIndex(other => other.name === item.name) !== index);
        if (twice) return setError(`"${twice.name}" is chosen for two attributes. Give each attribute its own value of the design.`);
        const bare = mapped.find(item => unitless.has(item.attribute) && !item.unit);
        if (bare) return setError(`State the unit of "${bare.name}": ${tool} gives it as a plain number, and a mm read as m would give a false verdict.`);
        setError('');
        setBusy('confirm');
        try {
            if (!await approve(touched.current ? change : null)) return;
            const done = await writeLink(store, partId, { toolName: tool, uri: uri!, configuration: configuration.trim() }, mapped);
            if (!done) return setError(store.getState().notice?.text ?? 'The model could not take the link. Correct the model text first, then try again.');
            void store.checkDesigns();
            onClose();
        } finally {
            setBusy('');
        }
    };

    const browse = async () => {
        const reply = await store.tools.request({ action: 'pick', tool });
        if (reply.ok && reply.uri) setFile(filePath(reply.uri));
        else if (reply.code !== 'CANCELLED') setError(reply.message ?? 'No file dialog is available. Type the path.');
    };

    const options = [...names.keys(), ...Object.values(mapping).filter(name => name && !names.has(name))];
    const choices = tools?.some(item => item.name === tool) || !tool ? tools ?? [] : [...tools ?? [], { name: tool, available: false } as ToolInfo];
    const written = mapped.filter(item => item.direction === 'toDesign').map(item => item.name);
    const button = (label: string, testId: string | undefined, onClick: () => void, disabled = false, primary = false) => (
        <button type="button" className={`ui-control v2-button${primary ? ' v2-primary' : ''}`} data-help-topic="sysml-v2" data-testid={testId} disabled={!!busy || disabled} onClick={onClick}>{label}</button>
    );

    // In the body: opened from the tree or the properties, the panel's own bars must not lie over it.
    return createPortal(
        <div className="v2-modal" role="dialog" aria-modal="true" aria-label="Link to a design" data-testid="v2-design-dialog"
            onClick={event => event.stopPropagation()} onContextMenu={event => event.stopPropagation()}
            onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape') onClose(); }}>
            <div className="v2-modal-card v2-design-card ui-card">
                <strong>Link to a design</strong>
                <span className="v2-muted">Link a part once. Its requirements are then judged on the values the design tool reports.</span>
                <div className="v2-design-grid">
                    <label className="v2-field"><span>Part of the model</span>
                        <select autoFocus data-help-topic="sysml-v2" data-testid="v2-design-element" value={partId} onChange={event => setPartId(event.target.value)}>
                            <option value="">Choose…</option>
                            {parts.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
                        </select>
                    </label>
                    <label className="v2-field"><span>Design tool</span>
                        <select data-help-topic="sysml-v2" data-testid="v2-design-tool" value={tool} onChange={event => { setTool(event.target.value); setOffered(null); }}>
                            <option value="">Choose…</option>
                            {choices.map(item => <option key={item.name} value={item.name}>{item.name}{item.available ? '' : ' (not found on this machine)'}</option>)}
                        </select>
                    </label>
                </div>
                <label className="v2-field"><span>Design file</span>
                    <span className="v2-design-file">
                        <input data-help-topic="sysml-v2" data-testid="v2-design-uri" placeholder="Full path of the file" spellCheck={false} value={file}
                            onChange={event => { setFile(event.target.value); setOffered(null); }} />
                        {desktop() && button('Browse…', 'v2-design-browse', () => { void browse(); }, !tool)}
                    </span>
                </label>
                <div className="v2-design-grid">
                    <label className="v2-field"><span>Configuration (optional)</span>
                        <input data-help-topic="sysml-v2" data-testid="v2-design-configuration" value={configuration} onChange={event => setConfiguration(event.target.value)} />
                    </label>
                    <div className="v2-actions">{button(busy === 'read' ? 'Reading…' : 'Read', 'v2-design-read', () => { void read(); }, !part)}</div>
                </div>
                {offered && (
                    <div className="v2-design-values" data-testid="v2-design-values">
                        <span className="v2-muted">The design offers:</span>
                        {offered.length ? <ul>{offered.map(item => <li key={item.name}>{item.label || item.name} = {quantityText(item.value, item.unit)}</li>)}</ul>
                            : <p className="v2-warning">Nothing. Give the design named values (mass, dimensions, variables), save it and read again.</p>}
                    </div>
                )}
                {part && (attributes.length ? (
                    <table className="v2-table v2-design-map">
                        <thead><tr><th>Attribute</th><th>Value in the design</th><th>Direction</th></tr></thead>
                        <tbody>{attributes.map(({ name }) => (
                            <tr key={name}>
                                <td>{name}</td>
                                <td><select aria-label={`Value of the design for ${name}`} data-help-topic="sysml-v2" data-testid={`v2-design-map-${name}`} value={mapping[name] ?? ''}
                                    onChange={event => setMapping(current => ({ ...current, [name]: event.target.value }))}>
                                    <option value="">not linked</option>
                                    {options.map(option => <option key={option} value={option}>{names.get(option)?.label || option}</option>)}
                                </select>
                                {unitShown(name) && (
                                    <label className="v2-design-unit"><span>Unit</span>
                                        <input aria-label={`Unit of ${name}`} data-help-topic="sysml-v2" data-testid={`v2-design-unit-${name}`} placeholder="mm, kg, …" spellCheck={false}
                                            value={units[name] ?? ''} onChange={event => setUnits(current => ({ ...current, [name]: event.target.value }))} />
                                    </label>
                                )}</td>
                                <td><select aria-label={`Direction of ${name}`} data-help-topic="sysml-v2" data-testid={`v2-design-direction-${name}`} value={directions[name] ?? 'fromDesign'}
                                    disabled={!mapping[name]} onChange={event => setDirections(current => ({ ...current, [name]: event.target.value as MappedValue['direction'] }))}>
                                    <option value="fromDesign">design → model</option>
                                    <option value="toDesign" disabled={names.get(mapping[name])?.canSet === false}>model → design</option>
                                </select></td>
                            </tr>
                        ))}</tbody>
                    </table>
                ) : <p className="v2-warning">This part has no attributes. Add one for each value to check, for example "attribute mass : ISQ::MassValue;".</p>)}
                {!!unitless.size && <span className="v2-muted">{tool} gives these numbers without a unit. State the unit they are in: a mm read as m would give a false verdict.</span>}
                <label className="v2-check">
                    <input type="checkbox" data-help-topic="sysml-v2" data-testid="v2-design-change" checked={change} onChange={event => { touched.current = true; setChange(event.target.checked); }} />
                    {' '}Let ADIA change the design
                </label>
                <span className="v2-muted">
                    {change ? `ADIA writes into the file and saves it: ${written.length ? `the model's values of ${written.join(', ')}, and ` : ''}for each requirement on this part its id, text, result and measured values.`
                        : `ADIA only reads the file.${written.length ? ' The values going model → design are not written, so a design that differs from the model gives no verdict.' : ''}`}
                </span>
                {error && <div className="v2-error" role="alert">{error}</div>}
                <div className="v2-actions">
                    {linked && button('Remove link', 'v2-design-remove', () => { void removeLink(store, partId).then(done => { if (done) onClose(); }); })}
                    <button type="button" className="ui-control v2-button" data-help-topic="sysml-v2" onClick={onClose}>Cancel</button>
                    {button(linked ? 'Save link' : 'Link', 'v2-design-confirm', () => { void confirm(); }, !part, true)}
                </div>
            </div>
        </div>, document.body);
}

/** Lets ADIA open the design of an existing link on this machine. */
export function AllowDialog({ store, tool, uri, onClose }: { store: ModelStore; tool: string; uri: string; onClose: () => void }) {
    const [change, setChange] = useState(false);
    const [error, setError] = useState('');
    const allow = async () => {
        const reply = await store.tools.request({ action: 'approve', tool, uri, change });
        if (!reply.ok) return setError(reply.message ?? 'The permission was not given.');
        void store.checkDesigns();
        onClose();
    };
    return createPortal(
        <div className="v2-modal" role="dialog" aria-modal="true" aria-label="Allow the design" data-testid="v2-design-allow-dialog"
            onKeyDown={event => { if (event.key === 'Escape') onClose(); }}>
            <div className="v2-modal-card ui-card">
                <strong>Allow ADIA to open this design?</strong>
                <p>{tool} opens <code className="v2-design-path">{filePath(uri)}</code> on this machine. Allow it only if you know the file and the project.</p>
                <label className="v2-check">
                    <input type="checkbox" data-help-topic="sysml-v2" data-testid="v2-design-allow-change" checked={change} onChange={event => setChange(event.target.checked)} />
                    {' '}Let ADIA change the design (values going model → design, and the results of requirements)
                </label>
                {error && <div className="v2-error" role="alert">{error}</div>}
                <div className="v2-actions">
                    <button type="button" className="ui-control v2-button" data-help-topic="sysml-v2" onClick={onClose}>Cancel</button>
                    <button type="button" className="ui-control v2-button v2-primary" data-help-topic="sysml-v2" data-testid="v2-design-allow-confirm" onClick={() => { void allow(); }}>Allow</button>
                </div>
            </div>
        </div>, document.body);
}
