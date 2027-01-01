/** The Requirements card of a simulation block or a state in a SysML v2 project. */
import React, { useMemo, useRef } from 'react';
import { parseSimTarget } from '../../../engine/trmSim/simTarget';
import type { MatrixResult } from '../client/types';
import type { SysmlV2HostProps } from '../project/host';
import { chartTarget } from '../verification/chartSignals';
import { blockLabel, toolUri } from '../verification/runVerification';
import { useJudgement } from './panels/useJudgement';
import { sharedModelStore, useSysmlV2Model } from './store';

export interface RequirementLink { requirementId: string; label: string; caseId: string; caseName: string; signals: string[] }

/** The requirements whose verification cases measure a signal of the element in the model `uri`. */
export function requirementsOf(matrix: MatrixResult | null, uri: string, measures: (signal: string) => boolean): RequirementLink[] {
    if (!matrix) return [];
    const cases = new Map(matrix.cases.map(item => [item.id, item]));
    return matrix.rows.flatMap(row => row.verifiedBy.flatMap(caseId => {
        const testCase = cases.get(caseId);
        if (testCase?.tool?.uri !== uri) return [];
        const signals = [...new Set(testCase.variables.map(variable => variable.name).filter(measures))];
        return signals.length ? [{
            requirementId: row.requirementId, label: row.reqId ? `${row.reqId} ${row.name}` : row.name,
            caseId, caseName: testCase.name, signals,
        }] : [];
    }));
}

const cardClass = 'border border-[#2a2a2a] bg-[#141414] rounded-lg p-3 my-2 space-y-3';
const noteClass = 'text-[11px] text-[#666] italic py-1';

function Card({ elementName, count, children }: { elementName: string; count?: number; children: React.ReactNode }) {
    return (
        <section aria-label={`Requirements of ${elementName}`} className={cardClass}>
            <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#e0e0e0]">Requirements</span>
                {count !== undefined && (
                    <span className="text-[10px] bg-[#222] text-[#888] px-2 py-0.5 rounded-full border border-[#333]">
                        {count} {count === 1 ? 'link' : 'links'}
                    </span>
                )}
            </div>
            {children}
        </section>
    );
}

export function ElementRequirementsCard({ elementName, links, total, onOpenMatrix }: {
    elementName: string; links: RequirementLink[]; total: number; onOpenMatrix: () => void;
}) {
    return (
        <Card elementName={elementName} count={links.length}>
            {links.length === 0 ? (
                <p className={noteClass}>
                    {total === 0 ? 'The model has no requirements yet.'
                        : `The model has ${total} ${total === 1 ? 'requirement' : 'requirements'}, none verified with this element. Use “Attach to simulation” in the verification matrix.`}
                </p>
            ) : (
                <ul aria-label="Linked requirements" className="space-y-1.5">
                    {links.map(link => (
                        <li key={`${link.requirementId}/${link.caseId}`} className="p-2 rounded bg-[#1c1c1c] border border-[#2e2e2e] text-xs text-[#ddd] break-words">
                            <span className="font-medium">{link.label}</span>{' '}
                            <span className="text-[#888]">{link.caseName}</span>{' '}
                            <span className="font-mono text-[10px] text-[#aaa]">{link.signals.join(', ')}</span>
                        </li>
                    ))}
                </ul>
            )}
            <button data-help-topic="sysml-v2-verify" type="button" onClick={onOpenMatrix}
                className="px-3 py-1.5 text-xs font-medium rounded bg-orange-500 text-[#111827] hover:bg-orange-400 transition-colors">
                Open verification matrix
            </button>
        </Card>
    );
}

export interface ElementRequirementsProps {
    host: SysmlV2HostProps;
    kind: 'xb' | 'vlab' | 'sm';
    modelId: string;
    elementId: string;
    elementName: string;
    onOpenMatrix: () => void;
}

/** Whether a ToolVariable name, in any spelling the verification run accepts, is a signal of the element. */
function measurer({ host, kind, modelId, elementId }: ElementRequirementsProps): (signal: string) => boolean {
    if (kind === 'sm') {
        const chart: any = host.project.stateMachines[modelId] ?? host.runtime.stateMachineModels?.().find(item => item.id === modelId)?.chart;
        return signal => {
            try { return chartTarget(chart ?? {}, signal) === elementId; } catch { return false; }
        };
    }
    const models = kind === 'xb' ? host.runtime.xbridgesModels() : host.runtime.vlabModels();
    const nodes = models.find(item => item.id === modelId)?.nodes ?? [];
    return signal => {
        if (signal.startsWith('sim:')) {
            const target = parseSimTarget(signal);
            return !!target && target.domain === kind && 'blockId' in target && target.blockId === elementId
                && (target.canvas === modelId || (target.canvas === 'global' && modelId === 'main'));
        }
        const dot = signal.lastIndexOf('.');
        if (dot <= 0) return false;
        const block = signal.slice(0, dot);
        // As the run resolves it: an id first, then the first block with that label.
        const node = nodes.find(item => item.id === block || item.data?.id === block) ?? nodes.find(item => blockLabel(item) === block);
        return node ? (node.data?.id ?? node.id) === elementId : block === elementId;
    };
}

function Connected(props: ElementRequirementsProps) {
    const { host, kind, modelId, elementId, elementName, onOpenMatrix } = props;
    const store = sharedModelStore();
    const { analyzed, files } = useSysmlV2Model(host, store);
    const { matrix, pending } = useJudgement(host, store);
    const latest = useRef(props);
    latest.current = props;
    const ready = analyzed && files === host.project.files && !pending && !!matrix;
    // A block's signal is read as `GAIN.y`, not with the block's id.
    const readable = (signal: string) => (kind !== 'sm' && !signal.startsWith('sim:') ? `${elementName}${signal.slice(signal.lastIndexOf('.'))}` : signal);
    const links = useMemo(() => (ready ? requirementsOf(matrix, toolUri(kind, modelId), measurer(latest.current)) : [])
        .map(link => ({ ...link, signals: link.signals.map(readable) })),
        [ready, matrix, kind, modelId, elementId, elementName, host.project.stateMachines]);

    if (!ready) return <Card elementName={elementName}><p className={noteClass}>Open the model to read its requirements.</p></Card>;
    return (
        <ElementRequirementsCard data-help-topic="sysml-v2-verify" elementName={elementName} links={links} total={matrix!.rows.length}
            onOpenMatrix={() => { store.setTab('matrix'); onOpenMatrix(); }} />
    );
}

/** The app renders again on every simulation tick; only a change of the project or of the element matters here. */
export const ElementRequirements = React.memo(Connected, (before, after) => before.host.project === after.host.project
    && before.kind === after.kind && before.modelId === after.modelId && before.elementId === after.elementId
    && before.elementName === after.elementName && before.onOpenMatrix === after.onOpenMatrix);
