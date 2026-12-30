/** The model as SysML v2 textual notation: the source of truth, editable directly. */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { Diagnostic, Repair } from '../client/types';
import type { SysmlV2HostProps } from '../project/host';
import { useSysmlV2Model, type ModelStore } from './store';
import { Advice } from './Problems';
import { isLibraryPath, userFiles } from './model';
import { CodeEditor } from './editor/CodeEditor';
import { DraftFixes } from './editor/editorPopups';
import { marksOf, moveMarks, moveOffset, repairedText } from './editor/marks';
import { lineFeeds, useLiveCheck, type LiveCheck } from './editor/useLiveCheck';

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

const counted = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
const statusText = ({ state, diagnostics }: LiveCheck) => {
    if (state === 'checking') return 'Checking…';
    if (state === 'failed') return 'The text could not be checked.';
    const errors = diagnostics.filter(item => item.severity === 'error').length;
    const warnings = diagnostics.filter(item => item.severity === 'warning').length;
    return [errors && counted(errors, 'error'), warnings && counted(warnings, 'warning')].filter(Boolean).join(', ') || 'No errors';
};

/** A range to select, or a message whose file is shown first. */
type Jump = { seq: number } & ({ start: number; end: number } | { diagnostic: Diagnostic });

export function TextEditor({ host, store: injected }: { host: SysmlV2HostProps; store?: ModelStore }) {
    const model = useSysmlV2Model(host, injected);
    const { files, reveal, drafts, store, edit } = model;
    const [path, setPath] = useState(() => reveal?.file ?? userFiles(files)[0]?.path ?? '');
    const file = files.find(item => item.path === path) ?? userFiles(files)[0] ?? files[0];
    /** A file of a used library is shown, not edited. */
    const readOnly = !!file && isLibraryPath(file.path);
    // Unapplied text lives in the store, so it survives tab and file changes and a kernel restart.
    const draft = file ? drafts[file.path] : undefined;
    const mine = draft && draft.value !== file!.text ? draft : null;
    const setDraft = (value: string | null) =>
        store.setDraft(file!.path, value === null ? null : { base: mine?.base ?? file!.text, value });
    const value = lineFeeds(mine ? mine.value : file?.text ?? '');
    const [newPath, setNewPath] = useState('');
    const [jump, setJump] = useState<Jump | null>(null);
    const area = useRef<HTMLTextAreaElement>(null);
    const repairText = useRef<((repair: Repair) => void) | null>(null);

    const live = useLiveCheck(store, model, file);
    const checkedMarks = useMemo(() => readOnly ? [] : marksOf(live.text, live.diagnostics.filter(item => item.file === file?.path)), [live.text, live.diagnostics, file?.path, readOnly]);
    const marks = useMemo(() => moveMarks(checkedMarks, live.text, value), [checkedMarks, live.text, value]);

    useEffect(() => {
        if (!reveal) return;
        setPath(reveal.file);
        setJump(reveal);
    }, [reveal]);
    useEffect(() => {
        const node = area.current;
        if (!jump || !node) return;
        let range: { start: number; end: number };
        if ('diagnostic' in jump) {
            const { diagnostic } = jump;
            if (diagnostic.file !== file?.path) return;
            const checked = offsetOf(live.text, diagnostic.line, diagnostic.column);
            const start = moveOffset(live.text, value, checked) ?? Math.min(checked, value.length);
            range = { start, end: Math.min(value.length, start + Math.max(0, diagnostic.range.end - diagnostic.range.start)) };
        } else range = jump;
        node.focus();
        node.setSelectionRange(range.start, range.end);
        const line = node.value.slice(0, range.start).split('\n').length;
        node.scrollTop = Math.max(0, (line - 5) * 18);
    }, [jump, file?.path]);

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
        setJump({ diagnostic, seq: Date.now() });
    };
    /** A repair fits the text it was offered for; the model is not changed by it. */
    const blocked = (repair: Repair) => {
        const target = repair.edits[0].file;
        if (isLibraryPath(target)) return true;
        return target === file?.path ? value !== live.text : live.state !== 'checked' && live.state !== 'applied';
    };
    const repairDraft = (repair: Repair) => {
        const target = files.find(item => item.path === repair.edits[0].file);
        if (!target) return;
        if (target.path === file?.path) { repairText.current?.(repair); return; }
        const draft = drafts[target.path];
        store.setDraft(target.path, { base: draft?.base ?? target.text, value: repairedText(lineFeeds(draft?.value ?? target.text), repair) });
    };

    return (
        <div data-help-topic="sysml-v2-text" className="v2-text">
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
            <CodeEditor key={file?.path} area={area} path={file?.path ?? ''} value={value} readOnly={readOnly} onChange={setDraft} onSave={() => { void apply(); }}
                repairs={repairText} marks={marks} repairable={value === live.text} elements={live.elements} kinds={model.kinds} store={store} />
            <div className="v2-status-line">
                <span role="status" data-testid="v2-live-status" className={`v2-live-${live.state}`}>{statusText(live)}</span>
                {!readOnly && <span className="v2-muted">Ctrl+Space predict · Ctrl+. explain · F8 next error · Ctrl+S apply</span>}
            </div>
            <ul className="v2-diagnostics v2-text-diagnostics" aria-label="Diagnostics">
                {live.diagnostics.length === 0 && <li className="v2-muted">No diagnostics.</li>}
                {live.diagnostics.map((diagnostic, index) => (
                    <li key={index} className={`v2-${diagnostic.severity}`}>
                        <button type="button" onClick={() => go(diagnostic)}>
                            {diagnostic.file}:{diagnostic.line}:{diagnostic.column} {diagnostic.severity} {diagnostic.code}: {diagnostic.message}
                        </button>
                        <Advice reason={diagnostic.reason} fix={diagnostic.fix} />
                        <DraftFixes repairs={diagnostic.repairs} blocked={blocked} onRepair={repairDraft} />
                    </li>
                ))}
            </ul>
        </div>
    );
}
