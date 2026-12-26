/** What a simulation model offers to measure, for the attach wizard. */
import { BLOCK_LIBRARY } from '../../../engine/xbridges/BlockDefinitions';
import { extractVlabInterface } from '../../../engine/trmSim/vlabInterface';
import type { ExternalSimulationModel, SysmlV2Runtime } from '../project/host';
import { chartSignals } from './chartSignals';
import { TOOLS, blockLabel } from './runVerification';

export type ToolId = keyof typeof TOOLS;
export interface ModelChoice { id: string; name: string; signals: { name: string; label: string }[] }

export function modelChoices(tool: ToolId, runtime: SysmlV2Runtime, stateMachines: Record<string, unknown>, chartNames: Map<string, string>): ModelChoice[] {
    if (tool === 'sm') {
        return [
            ...Object.entries(stateMachines).map(([id, chart]: [string, any]) => ({ id, name: chartNames.get(id) ?? id, signals: chartSignals(chart) })),
            // An empty chart has nothing to run; its variables alone do not change.
            ...(runtime.stateMachineModels?.() ?? []).filter(item => item.chart.states?.length)
                .map(item => ({ id: item.id, name: item.name, signals: chartSignals(item.chart) })),
        ];
    }
    const models = tool === 'xb' ? runtime.xbridgesModels() : runtime.vlabModels();
    return models.filter(model => model.nodes.length).map(model => ({
        id: model.id, name: model.name,
        signals: tool === 'xb' ? xbSignals(model.nodes) : vlabSignals(model),
    }));
}

/** Ports as the engine builds them from each block's type and parameters. */
function xbSignals(nodes: any[]): ModelChoice['signals'] {
    return nodes.flatMap(node => {
        const type = node.data?.type ?? node.type;
        const id = node.data?.id ?? node.id;
        if (!BLOCK_LIBRARY[type]) return [];
        const block = BLOCK_LIBRARY[type](id, structuredClone(node.data?.params ?? {}));
        return [...(block.outputs ?? []), ...(block.inputs ?? [])].map((port: { id: string }) =>
            ({ name: `${id}.${port.id}`, label: `${blockLabel(node)} . ${port.id}` }));
    });
}

function vlabSignals(model: ExternalSimulationModel): ModelChoice['signals'] {
    const byId = new Map(model.nodes.map(node => [node.data?.id ?? node.id, node]));
    return extractVlabInterface({ canvas: model.id, nodes: model.nodes, edges: model.edges }).signals
        .filter(signal => signal.kind !== 'conserving' && signal.direction === 'observe')
        .map(signal => ({ name: `${signal.blockId}.${signal.portId}`, label: `${blockLabel(byId.get(signal.blockId) ?? { id: signal.blockId })} . ${signal.portId}` }));
}
