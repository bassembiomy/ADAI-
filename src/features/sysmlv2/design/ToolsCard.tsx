/** "Design tools on this machine": which are found, where, and the person's own programs. Nothing of it is project data. */
import React, { useCallback, useEffect, useState } from 'react';
import type { ToolInfo } from '../client/toolClient';
import type { ModelStore } from '../ui/store';

const BUILT_IN = ['SolidWorks', 'MATLAB', 'GNU Octave', 'FreeCAD', 'BasicCAD'];

export function ToolsCard({ store }: { store: ModelStore }) {
    const [tools, setTools] = useState<ToolInfo[] | null>(null);
    const [error, setError] = useState('');
    /** The tool whose path is being set; '' for a new program. */
    const [editing, setEditing] = useState<string | null>(null);
    const [name, setName] = useState('');
    const [path, setPath] = useState('');
    const [args, setArgs] = useState('');

    const load = useCallback(async () => {
        const reply = await store.tools.request({ action: 'tools' });
        if (reply.ok) setTools(reply.tools ?? []);
        else setError(reply.message ?? 'The design tools of this machine could not be listed.');
    }, [store]);
    useEffect(() => { void load(); }, [load]);

    const open = (tool: ToolInfo | null) => {
        setEditing(tool?.name ?? '');
        setName(tool?.name ?? '');
        setPath(tool?.path ?? '');
        setArgs('');
        setError('');
    };
    const send = async (request: Parameters<ModelStore['tools']['request']>[0]) => {
        setError('');
        const reply = await store.tools.request(request);
        if (!reply.ok) {
            if (reply.code !== 'CANCELLED') setError(reply.message ?? 'The tool could not be changed.');
            return false;
        }
        await load();
        void store.checkDesigns();
        return true;
    };
    const save = async () => {
        if (!name.trim() || !path.trim()) return setError('Give the tool a name and the full path of its program.');
        const list = args.split('\n').map(line => line.trim()).filter(Boolean);
        if (await send({ action: 'setTool', name: name.trim(), path: path.trim(), ...(list.length ? { args: list } : {}) })) setEditing(null);
    };
    const button = (label: string, testId: string, onClick: () => void) => (
        <button type="button" className="ui-control v2-button" data-help-topic="sysml-v2-design" data-testid={testId} onClick={onClick}>{label}</button>
    );

    return (
        <section data-testid="v2-tools" aria-label="Design tools on this machine">
            <h4>Design tools on this machine</h4>
            <p className="v2-muted">Programs that read the designs linked to parts of the model. These settings stay on this computer and are not saved in the project.</p>
            {error && <div className="v2-message" role="alert">{error}</div>}
            {!!tools?.length && (
                <table className="v2-table">
                    <thead><tr><th>Tool</th><th>Found</th><th>Program or reason</th><th /></tr></thead>
                    <tbody>{tools.map(tool => (
                        <tr key={tool.name} data-testid={`v2-tool-${tool.name}`}>
                            <td>{tool.name}</td>
                            <td className={tool.available ? '' : 'v2-warning'}>{tool.available ? 'found' : 'not found'}</td>
                            <td className="v2-design-path">{tool.available ? tool.path : tool.reason}</td>
                            <td><div className="v2-inline">
                                {button('Set path', 'v2-tool-edit', () => open(tool))}
                                {!BUILT_IN.includes(tool.name) && button('Remove', 'v2-tool-remove', () => { void send({ action: 'removeTool', name: tool.name }); })}
                            </div></td>
                        </tr>
                    ))}</tbody>
                </table>
            )}
            {editing === null ? <div className="v2-inline">{button('Add own program…', 'v2-tool-add', () => open(null))}</div> : (
                <div className="v2-design-tool">
                    <label className="v2-field"><span>Name</span>
                        <input data-help-topic="sysml-v2-design" data-testid="v2-tool-name" readOnly={!!editing} value={name} onChange={event => setName(event.target.value)} />
                    </label>
                    <label className="v2-field"><span>Full path of the program</span>
                        <input data-help-topic="sysml-v2-design" data-testid="v2-tool-path" spellCheck={false} value={path} onChange={event => setPath(event.target.value)} />
                    </label>
                    <label className="v2-field"><span>Arguments before the request file, one per line (optional)</span>
                        <textarea data-help-topic="sysml-v2-design" data-testid="v2-tool-args" rows={2} spellCheck={false} value={args} onChange={event => setArgs(event.target.value)} />
                    </label>
                    <div className="v2-inline">
                        {button('Save', 'v2-tool-save', () => { void save(); })}
                        {button('Cancel', 'v2-tool-cancel', () => setEditing(null))}
                    </div>
                </div>
            )}
        </section>
    );
}
