/** How a problem is shown outside the Problems tab: its icon, its mark, its explanation and the alert. */
import React from 'react';
import { CircleX, Info, TriangleAlert, X } from 'lucide-react';
import type { Diagnostic } from '../client/types';
import type { ModelStore, Notice } from './store';
import { problemKey, type Mark, type Severity } from './problemList';

export function SeverityIcon({ severity }: { severity: Severity }) {
    const Icon = severity === 'error' ? CircleX : severity === 'warning' ? TriangleAlert : Info;
    return <Icon size={12} className={`v2-icon v2-severity-${severity}`} aria-hidden="true" />;
}

export function ProblemMark({ mark }: { mark: Mark | undefined }) {
    if (!mark) return null;
    return (
        <span className="v2-mark" data-testid={`v2-mark-${mark.severity}`} role="img" aria-label={`${mark.severity}: ${mark.title}`} title={mark.title}>
            <SeverityIcon severity={mark.severity} />
        </span>
    );
}

export function Advice({ reason, fix }: { reason?: string; fix?: string }) {
    return (
        <>
            {reason && <p className="v2-advice"><strong>Why:</strong> {reason}</p>}
            {fix && <p className="v2-advice"><strong>How to fix:</strong> {fix}</p>}
        </>
    );
}

/** The text of a refusal notice. */
export function Refusal({ notice }: { notice: Notice }) {
    return (
        <span>
            {notice.text}{notice.diagnostics.slice(0, 3).map((item, index) => <em key={index}> {item.file}:{item.line} {item.message}</em>)}
            <Advice reason={notice.reason ?? notice.diagnostics[0]?.reason} fix={notice.fix ?? notice.diagnostics[0]?.fix} />
        </span>
    );
}

/** Errors the user's last changes brought in. It leaves the focus where it is. */
export function ProblemAlert({ keys, diagnostics, store }: { keys: string[]; diagnostics: Diagnostic[]; store: ModelStore }) {
    const first = diagnostics.find(item => problemKey(item) === keys[0]);
    if (!first) return null;
    return (
        <div className="v2-alert ui-card" role="alert" data-testid="v2-problem-alert">
            <strong><SeverityIcon severity="error" /> {first.title ?? 'Error'}</strong>
            <p className="v2-advice">{first.message}</p>
            <Advice reason={first.reason} fix={first.fix} />
            {keys.length > 1 && <p className="v2-muted">and {keys.length - 1} more</p>}
            <div className="v2-actions">
                <button type="button" className="ui-control v2-button v2-primary" data-help-topic="sysml-v2" onClick={() => store.showProblem(keys[0])}>Show</button>
                <button type="button" className="ui-control v2-button" data-help-topic="sysml-v2" onClick={store.dismissAlert}><X size={12} aria-hidden="true" /> Close</button>
            </div>
        </div>
    );
}
