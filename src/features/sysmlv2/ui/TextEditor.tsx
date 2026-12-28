/** The model as SysML v2 textual notation: the source of truth, editable directly. */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { Diagnostic } from '../client/types';
import type { SysmlV2HostProps } from '../project/host';
import { useSysmlV2Model, type ModelStore } from './store';
import { Advice } from './Problems';
import { isLibraryPath, userFiles } from './model';

const offsetOf = (text: string, line: number, column: number) => {
    let offset = 0;
    for (let i = 1; i < line; i++) {
        const next = text.indexOf('\n', offset);
        if (next < 0) break;
        offset = next + 1;
    }
    return Math.min(text.length, offset + Math.max(0, column - 1));
};

const freePath = (name: string, taken: Set<string>) => {
    const [, stem, extension] = /^(.*?)(\.(?:sysml|kerml))?$/i.exec(name)!;
    const suffix = extension ?? '.sysml';
    let path = `${stem}${suffix}`;
    for (let i = 2; taken.has(path); i++) path = `${stem}-${i}${suffix}`;
    return path;
};

export function TextEditor({ host, store: injected }: { host: SysmlV2HostProps; store?: ModelStore }) {
    const { files, diagnostics, reveal, drafts, store, edit } = useSysmlV2Model(host, injected);
    const [path, setPath] = useState(() => reveal?.file ?? userFiles(files)[0]?.path ?? '');
    const file = files.find(item => item.path === path) ?? userFiles(files)[0] ?? files[0];
    /** A file of a used library is shown, not edited. */
    const readOnly = !!file && isLibraryPath(file.path);
    // Unapplied text lives in the store, so it survives tab and file changes and a kernel restart.
    const draft = file ? drafts[file.path] : undefined;
    const mine = draft && draft.value !== file!.text ? draft : null;
    const setDraft = (value: string | null) =>
        store.setDraft(file!.path, value === null ? null : { base: mine?.base ?? file!.text, value });
    const value = mine ? mine.value : file?.text ?? '';
    const [newPath, setNewPath] = useState('');
    const [jump, setJump] = useState<{ start: number; end: number; seq: number } | null>(null);
    const area = useRef<HTMLTextAreaElement>(null);
    const gutter = useRef<HTMLPreElement>(null);

    useEffect(() => {
        if (!reveal) return;
        setPath(reveal.file);
        setJump(reveal);
    }, [reveal]);
    useEffect(() => {
        const node = area.current;
        if (!jump || !node) return;
        node.focus();
        node.setSelectionRange(jump.start, jump.end);
        const line = node.value.slice(0, jump.start).split('\n').length;
        node.scrollTop = Math.max(0, (line - 5) * 18);
    }, [jump, file?.path]);

    const numbers = useMemo(() => Array.from({ length: value.split('\n').length }, (_, i) => i + 1).join('\n'), [value]);

    const apply = async () => {
        if (!file || !mine) return;
        const result = await edit({ type: 'replaceText', file: file.path, text: mine.value });
        if (result) store.setDraft(file.path, null);
    };
    const add = async (name: string, text?: string) => {
        const target = freePath(name, new Set(files.map(item => item.path)));
        const added = await edit({ type: 'addFile', path: target });
        if (!added) return;
        if (text !== undefined) await edit({ type: 'replaceText', file: target, text });
        setPath(target);
        setNewPath('');
    };
    const exportFile = () => {
        if (!file) return;
        const url = URL.createObjectURL(new Blob([value], { type: 'text/plain' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = file.path.split('/').pop()!;
        link.click();
        URL.revokeObjectURL(url);
    };
    const go = (diagnostic: Diagnostic) => {
        setPath(diagnostic.file);
        const text = files.find(item => item.path === diagnostic.file)?.text ?? '';
        const start = offsetOf(text, diagnostic.line, diagnostic.column);
        setJump({ start, end: Math.max(start, start + diagnostic.range.end - diagnostic.range.start), seq: Date.now() });
    };

    return (
        <div data-help-topic="sysml-v2-get-started" className="v2-text">
            <div className="v2-toolbar">
                {[...userFiles(files), ...files.filter(item => isLibraryPath(item.path))].map(item => (
                    <button type="button" key={item.path} className="ui-control v2-button" aria-pressed={item.path === file?.path} onClick={() => setPath(item.path)}>{item.path}{isLibraryPath(item.path) && <span className="v2-muted"> (read only)</span>}{drafts[item.path] && <span className="v2-warning"> (unapplied)</span>}</button>
                ))}
                <input aria-label="New file name" placeholder="new file name" value={newPath} onChange={event => setNewPath(event.target.value)} />
                <button type="button" className="ui-control v2-button" disabled={!newPath.trim()} onClick={() => { void add(newPath.trim()); }}>Add file</button>
                <button type="button" className="ui-control v2-button" disabled={userFiles(files).length < 2 || !file || readOnly}
                    onClick={() => { if (window.confirm(`Remove ${file!.path} from the project?`)) void edit({ type: 'removeFile', path: file!.path }).then(done => { if (done) store.setDraft(file!.path, null); }); }}>Remove file</button>
                <label className="ui-control v2-button">Import
                    <input type="file" accept=".sysml,.kerml" data-testid="v2-import" className="v2-hidden" onChange={event => {
                        const chosen = event.target.files?.[0];
                        event.target.value = '';
                        if (chosen) void chosen.text().then(text => add(chosen.name, text));
                    }} />
                </label>
                <button type="button" className="ui-control v2-button" data-testid="v2-export" onClick={exportFile}>Export</button>
                <button type="button" className="ui-control v2-button v2-primary" data-testid="v2-text-apply" disabled={!mine} onClick={() => { void apply(); }}>Apply</button>
            </div>
            {mine && mine.base !== file!.text && (
                <div className="v2-message" role="status">
                    The model changed while you were editing. Apply replaces it with your text.
                    <button type="button" onClick={() => setDraft(null)}>Discard my text</button>
                </div>
            )}
            <div className="v2-code">
                <pre ref={gutter} aria-hidden="true">{numbers}</pre>
                <textarea ref={area} data-testid="v2-text-editor" aria-label="SysML v2 text" spellCheck={false} wrap="off" value={value} readOnly={readOnly}
                    onScroll={event => { if (gutter.current) gutter.current.scrollTop = event.currentTarget.scrollTop; }}
                    onChange={event => setDraft(event.target.value)}
                    onKeyDown={event => {
                        if (event.key === 's' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); event.stopPropagation(); void apply(); }
                        if (readOnly || event.key !== 'Tab' || event.shiftKey) return;
                        event.preventDefault();
                        const node = event.currentTarget;
                        node.setRangeText('\t', node.selectionStart, node.selectionEnd, 'end');
                        setDraft(node.value);
                    }} />
            </div>
            <ul className="v2-diagnostics v2-text-diagnostics" aria-label="Diagnostics">
                {diagnostics.length === 0 && <li className="v2-muted">No diagnostics.</li>}
                {diagnostics.map((diagnostic, index) => (
                    <li key={index} className={`v2-${diagnostic.severity}`}>
                        <button type="button" onClick={() => go(diagnostic)}>
                            {diagnostic.file}:{diagnostic.line}:{diagnostic.column} {diagnostic.severity} {diagnostic.code}: {diagnostic.message}
                        </button>
                        <Advice reason={diagnostic.reason} fix={diagnostic.fix} />
                    </li>
                ))}
            </ul>
        </div>
    );
}
