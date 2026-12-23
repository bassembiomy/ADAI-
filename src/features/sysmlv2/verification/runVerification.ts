/**
 * Runs the verification cases of the model: each case's tool (X-Bridges, V-Lab, ADIA state machine) is simulated
 * with ADIA's own engine sessions, the measured values go back to the kernel and the kernel decides the verdicts.
 * A case that cannot be run is reported with the reason and is never given values.
 */
import { createSimSessionFromSource, type SimEngine, type SimEngineSession } from '../../../engine/trmSim/simSession';
import { formatSimTarget, parseSimTarget } from '../../../engine/trmSim/simTarget';
import { BLOCK_LIBRARY } from '../../../engine/xbridges/BlockDefinitions';
import { DEFAULT_SIMULATION_CONFIG, fromSimulationSettings, resolveSimulationConfig } from '../../../engine/xbridges/simulationConfig';
import { normalizeSolverConfiguration } from '../../../engine/vlab/kernel/PhysicalNetworkExtractor';
import { selectSolverConfigurationNode } from '../../../engine/vlab/kernel/SolverConfigurationSelection';
import { validateSolverConfiguration } from '../../../engine/vlab/kernel/types';
import type { KernelClient } from '../client/kernelClient';
import type { CaseResults, DesignValues, KernelFile, MatrixCase, MatrixResult, MatrixVariable } from '../client/types';
import type { ExternalSimulationModel, SysmlV2Runtime } from '../project/host';
import { closestEvents, scheduledEvents, type ScheduledEvents } from './eventTimes';

export const DEFAULT_STOP_TIME = 10;
export const MAX_STEPS = 1_000_000;
const CHUNK = 250;
/** A canvas run is repeated with a step that is not a simple fraction of the first, so that aliasing shows. */
const REFINE = 0.382;
const AGREEMENT = 0.01;
const VLAB_STEP = 0.05;
/** An event the model does not schedule (a comparison of signals) is looked for with at least this many samples. */
const MIN_STEPS = 5000;

export const TOOLS = { xb: 'X-Bridges', vlab: 'V-Lab', sm: 'ADIA State Machine' } as const;
export const MEASURES = ['final', 'max', 'min', 'mean', 'rms'] as const;

/** `startTime` / `stopTime` come from the variable's `ADIA::Measure`. */
export type MeasuredVariable = MatrixVariable & { startTime?: number | null; stopTime?: number | null };

export interface CaseRun {
    caseId: string;
    name: string;
    tool: string;
    uri: string;
    status: 'done' | 'error';
    message?: string;
    /** Feature name → measured value. */
    measured: Record<string, number>;
    signals: { feature: string; signal: string; measure: string }[];
    stopTime: number;
    step: number;
    /** X-Bridges and V-Lab: an event the model does not schedule and that is shorter than this can be missed [s]. */
    shortestEvent?: number;
}

export interface VerificationOptions {
    files: KernelFile[];
    client: Pick<KernelClient, 'matrix'>;
    runtime: SysmlV2Runtime;
    /** `project.stateMachines`, keyed by the native state machine id. */
    stateMachines?: Record<string, unknown>;
    /** What the linked designs have; verification cases read it like any other value. */
    design?: DesignValues;
    signal?: AbortSignal;
    onProgress?: (done: number, total: number, name: string) => void;
}

export interface VerificationOutcome { runs: CaseRun[]; matrix: MatrixResult; results: CaseResults }

const checkCancelled = (signal?: AbortSignal) => {
    if (signal?.aborted) throw new DOMException('Verification run cancelled', 'AbortError');
};
const breathe = () => new Promise<void>(resolve => setTimeout(resolve, 0));

export function toolKind(toolName: string): 'xb' | 'vlab' | 'sm' | null {
    const wanted = toolName.trim().toLowerCase();
    const hit = (Object.entries(TOOLS) as ['xb' | 'vlab' | 'sm', string][]).find(([, name]) => name.toLowerCase() === wanted);
    return hit?.[0] ?? null;
}

const URI_HOST = { xb: 'xbridges', vlab: 'vlab', sm: 'statemachine' } as const;
export const toolUri = (kind: keyof typeof URI_HOST, id: string) => `adia://${URI_HOST[kind]}/${encodeURIComponent(id)}`;

export function parseToolUri(uri: string): { kind: 'xb' | 'vlab' | 'sm'; id: string } | null {
    const match = /^adia:\/\/(xbridges|vlab|statemachine)\/(.+)$/.exec(uri);
    if (!match) return null;
    const kind = match[1] === 'xbridges' ? 'xb' : match[1] === 'vlab' ? 'vlab' : 'sm';
    return { kind, id: decodeURIComponent(match[2]) };
}

export const blockLabel = (node: any): string => String(node?.data?.label ?? node?.data?.name ?? node?.data?.id ?? node?.id);

interface Stepping {
    /** First step tried. */
    step: number;
    /** The user fixed it: a disagreement with a finer step is reported instead of refined away. */
    fixed: boolean;
    solver?: string;
    solverOptions?: Record<string, unknown>;
    vlabConfiguration?: any;
}
interface Source {
    source: any;
    engine: SimEngine;
    toTarget: (name: string) => string;
    stepping?: (stop: number) => Stepping;
    events?: (stop: number) => ScheduledEvents;
}

/** The X-Bridges model's own solver settings, resolved as the workspace resolves them. */
function xbStepping(model: ExternalSimulationModel, stop: number): Stepping {
    const saved = fromSimulationSettings(model.simulation);
    const config = { ...(saved ?? DEFAULT_SIMULATION_CONFIG), fixedStep: saved ? saved.fixedStep : 'auto' as const, startTime: 0, stopTime: stop };
    const blocks = model.nodes.flatMap(node => {
        const type = node.data?.type ?? node.type;
        try {
            return BLOCK_LIBRARY[type] ? [BLOCK_LIBRARY[type](node.data?.id ?? node.id, structuredClone(node.data?.params ?? {}))] : [];
        } catch {
            return [];   // the session reports blocks it cannot rebuild
        }
    });
    const resolved = resolveSimulationConfig(config, blocks);
    const problem = resolved.diagnostics.find(item => item.severity === 'error');
    if (problem) throw new Error(problem.message);
    const { solver, relTol, absTol, maxStep, minStep, extrapolationOrder, newtonIterations, algTol, maxIter } = config;
    return {
        step: resolved.fixedStep, fixed: config.fixedStep !== 'auto', solver,
        solverOptions: JSON.parse(JSON.stringify({ relTol, absTol, maxStep, minStep, extrapolationOrder, newtonIterations, algTol, maxIter })),
    };
}

/** V-Lab's own step: the workspace's default, inside the limits of the Solver Configuration block. */
function vlabStepping(model: ExternalSimulationModel): Stepping {
    const node = selectSolverConfigurationNode(model.nodes, model.edges);
    const config = node ? normalizeSolverConfiguration(node) : null;
    const valid = config && validateSolverConfiguration(config).valid ? config : null;
    const limit = (value: unknown, fallback: number) => (typeof value === 'number' && value > 0 ? value : fallback);
    const minimum = limit(valid?.minimumStep, 0);
    const step = Math.max(Math.min(VLAB_STEP, limit(valid?.maximumStep, Infinity)), minimum);
    return { step, fixed: step * REFINE < minimum, vlabConfiguration: valid };
}

function canvasSource(engine: 'xb' | 'vlab', model: ExternalSimulationModel, variables: MeasuredVariable[]): Source {
    // A full `sim:` target names its canvas; 'global' is the project canvas, which the host calls 'main'.
    const named = variables.map(variable => parseSimTarget(variable.name)).find(Boolean);
    const canvas = named && 'canvas' in named && (named.canvas === model.id || (named.canvas === 'global' && model.id === 'main')) ? named.canvas : model.id;
    return {
        engine,
        source: { canvas, nodes: model.nodes, edges: model.edges },
        toTarget(name) {
            if (name.startsWith('sim:')) return name;
            if (name.startsWith('$var/')) {
                if (engine !== 'vlab') throw new Error(`"${name}": solver variables exist only in V-Lab`);
                return formatSimTarget({ domain: 'vlab', canvas, kind: 'solverVariable', name: name.slice(5) });
            }
            const dot = name.lastIndexOf('.');
            if (dot <= 0) throw new Error(`ToolVariable "${name}" must be written block.port`);
            const block = name.slice(0, dot);
            const node = model.nodes.find(item => item.id === block || item.data?.id === block)
                ?? model.nodes.find(item => blockLabel(item) === block);
            if (!node) throw new Error(`Block "${block}" is not in the ${TOOLS[engine]} model "${model.name}"`);
            const port = name.slice(dot + 1);
            return formatSimTarget({ domain: engine, canvas, kind: 'port', blockId: node.data?.id ?? node.id, portId: engine === 'vlab' ? port.replace(/_[st]$/, '') : port });
        },
    };
}

function chartSource(chart: any): Source {
    return {
        engine: 'sm',
        source: chart,
        toTarget(name) {
            if (name.startsWith('sim:')) return name;
            const variable = (chart.variables ?? []).find((item: any) => item.id === name || item.name === name);
            if (variable) return formatSimTarget({ domain: 'sm', kind: 'variable', id: variable.id });
            const state = (chart.states ?? []).find((item: any) => item.id === name || item.name === name);
            if (state) return state.id;
            throw new Error(`"${name}" is neither a variable nor a state of the state machine`);
        },
    };
}

function sourceFor(testCase: MatrixCase, variables: MeasuredVariable[], options: VerificationOptions): Source {
    const { toolName, uri } = testCase.tool!;
    const kind = toolKind(toolName);
    if (!kind) throw new Error(`Unsupported tool "${toolName}". ADIA runs ${Object.values(TOOLS).join(', ')}.`);
    const parsed = parseToolUri(uri);
    if (!parsed || parsed.kind !== kind) throw new Error(`"${uri}" is not a ${toolName} model (expected adia://${URI_HOST[kind]}/<id>)`);
    if (kind === 'sm') {
        const chart = options.stateMachines?.[parsed.id] as any;
        if (!chart || !chart.states?.length) throw new Error('The state machine of this state def has no states yet');
        return chartSource(chart);
    }
    const models = kind === 'xb' ? options.runtime.xbridgesModels() : options.runtime.vlabModels();
    const model = models.find(item => item.id === parsed.id);
    if (!model || !model.nodes.length) throw new Error(`${toolName} model "${parsed.id}" does not exist or is empty`);
    return {
        ...canvasSource(kind, model, variables),
        stepping: stop => (kind === 'xb' ? xbStepping(model, stop) : vlabStepping(model)),
        events: stop => scheduledEvents(kind, model, stop),
    };
}

export function applyMeasure(samples: { t: number; value: number }[], measure: string): number {
    const values = samples.map(sample => sample.value);
    switch (measure) {
        case 'final': return values[values.length - 1];
        case 'max': return values.reduce((a, b) => Math.max(a, b), -Infinity);
        case 'min': return values.reduce((a, b) => Math.min(a, b), Infinity);
        case 'mean': return values.reduce((a, b) => a + b, 0) / values.length;
        case 'rms': return Math.sqrt(values.reduce((a, b) => a + b * b, 0) / values.length);
        default: throw new Error(`Unknown measure "${measure}"`);
    }
}

async function simulate(testCase: MatrixCase, run: CaseRun, options: VerificationOptions, progress: (percent: number) => void): Promise<void> {
    const variables = testCase.variables as MeasuredVariable[];
    if (!variables.length) throw new Error('The case has no ToolVariable, so there is nothing to measure');
    const source = sourceFor(testCase, variables, options);
    const targets = variables.map(variable => source.toTarget(variable.name));

    const stop = Math.max(...variables.map(variable => variable.stopTime ?? DEFAULT_STOP_TIME));
    if (!(stop > 0)) throw new Error('The stop time must be greater than zero');
    run.stopTime = stop;

    const stepsOf = (step: number) => Math.max(1, Math.ceil(stop / step - 1e-9));
    /** One run; `size` is the largest magnitude each signal reached. */
    const once = async (step: number, stepping?: Stepping) => {
        if (!(step > 0)) throw new Error('The simulation step must be greater than zero');
        const steps = stepsOf(step);
        if (steps > MAX_STEPS) throw new Error(`Too many simulation steps (${steps}); shorten the stop time or raise the step`);
        const dt = source.engine === 'sm' ? step : stop / steps;
        run.step = dt;
        const created = createSimSessionFromSource(source.engine, source.source, {
            observe: targets, drive: [], step: dt, solver: stepping?.solver, solverOptions: stepping?.solverOptions, vlabConfiguration: stepping?.vlabConfiguration,
        });
        if (!created.session) throw new Error(created.diagnostics.map(item => item.message).join('; '));
        const session: SimEngineSession = created.session;
        const traces = variables.map(() => [] as { t: number; value: number }[]);
        const size = variables.map(() => 0);
        const sample = (t: number) => targets.forEach((target, i) => {
            const value = session.read(target);
            if (value === null || !Number.isFinite(value)) throw new Error(`"${variables[i].name}" has no finite value at t = ${t}`);
            traces[i].push({ t, value });
            size[i] = Math.max(size[i], Math.abs(value));
        });

        let shown = performance.now();
        const failed = session.initialize();
        if (failed) throw new Error(failed.message);
        if (session.hasInitialSample) sample(0);
        for (let k = 1; k <= steps; k++) {
            const error = session.step((k - 1) * dt, dt);
            if (error) throw new Error(error.message);
            sample(k * dt);
            // By time too: one step of a large model can take milliseconds.
            if (k % CHUNK === 0 || performance.now() - shown > 100) {
                shown = performance.now();
                progress(Math.floor(100 * k / steps));
                await breathe();
                checkCancelled(options.signal);
            }
        }
        const values = variables.map((variable, i) => {
            const from = variable.startTime ?? 0;
            const to = variable.stopTime ?? stop;
            const window = traces[i].filter(point => point.t >= from - 1e-9 && point.t <= to + 1e-9);
            if (!window.length) throw new Error(`No sample of "${variable.name}" lies between ${from} s and ${to} s`);
            return applyMeasure(window, variable.measure ?? 'final');
        });
        return { values, size, step: dt };
    };

    let result: Awaited<ReturnType<typeof once>>;
    const stepping = source.stepping?.(stop);
    if (!stepping) {
        // A state machine runs in ticks of its own: there is nothing to refine.
        result = await once((source.source.tickMs ?? options.runtime.tickMs) / 1000);
    } else {
        const windows = variables.flatMap(variable => [variable.startTime ?? 0, variable.stopTime ?? stop]);
        const closest = closestEvents(source.events!(stop), windows, stop);
        // One sample falls inside every gap at this step; the finer run then has at least two, and a miss would show as a disagreement.
        const limit = closest ? closest.gap : Infinity;
        const seconds = (value: number) => String(Number(value.toPrecision(6)));
        const tooShort = () => `An event at ${seconds(closest!.at)} s lasts only ${seconds(closest!.gap)} s, which is shorter than this run can resolve`;
        let step = stepping.step;
        if (stepping.fixed) {
            if (step > limit * (1 + 1e-9)) throw new Error(`${tooShort()} with the fixed step of ${seconds(step)} s; use a step of at most ${seconds(limit)} s`);
        } else {
            step = Math.min(step, limit, stop / Math.ceil(MIN_STEPS * REFINE));
            if (closest && stepsOf(Math.min(step, limit) * REFINE) > MAX_STEPS) {
                throw new Error(`${tooShort()} within ${MAX_STEPS} steps; shorten the stop time`);
            }
            const minimum = Number(stepping.vlabConfiguration?.minimumStep) || 0;
            if (step * REFINE < minimum) {
                throw new Error(`The run needs a step of ${seconds(step * REFINE)} s, shorter than the solver configuration's minimum step`);
            }
        }
        if (stepsOf(step * REFINE) > MAX_STEPS) {
            throw new Error(`The model needs steps of ${seconds(step)} s, and checking the result with a finer step would exceed ${MAX_STEPS} steps; shorten the stop time`);
        }
        let coarse = await once(step, stepping);
        for (;;) {
            step = coarse.step * REFINE;
            if (stepsOf(step) > MAX_STEPS) {
                throw new Error(`The result still changes with the simulation step at ${coarse.step.toPrecision(3)} s and a finer step would exceed ${MAX_STEPS} steps`);
            }
            const fine = await once(step, stepping);
            const agrees = fine.values.every((value, i) => {
                const other = coarse.values[i];
                // The second term covers values that are zero but for rounding.
                return Math.abs(value - other) <= AGREEMENT * Math.max(Math.abs(value), Math.abs(other)) + 1e-9 * Math.max(fine.size[i], coarse.size[i], 1);
            });
            if (agrees) {
                result = stepping.fixed ? coarse : fine;
                break;
            }
            if (stepping.fixed) {
                run.step = coarse.step;
                throw new Error(`The fixed step of ${coarse.step.toPrecision(3)} s is too coarse: a finer step gives a different result`);
            }
            coarse = fine;
        }
    }
    run.step = result.step;
    if (stepping) run.shortestEvent = result.step;
    run.measured = Object.fromEntries(variables.map((variable, i) => [variable.feature, result.values[i]]));
}

export async function runVerificationCases(options: VerificationOptions): Promise<VerificationOutcome> {
    checkCancelled(options.signal);
    const model = await options.client.matrix(options.files, undefined, options.design);
    const cases = model.cases.filter(testCase => testCase.tool);
    const runs: CaseRun[] = [];
    const results: CaseResults = {};
    for (const [index, testCase] of cases.entries()) {
        options.onProgress?.(index, cases.length, testCase.name);
        await breathe();
        checkCancelled(options.signal);
        const run: CaseRun = {
            caseId: testCase.id, name: testCase.name, tool: testCase.tool!.toolName, uri: testCase.tool!.uri, status: 'done', measured: {},
            signals: testCase.variables.map(variable => ({ feature: variable.feature, signal: variable.name, measure: variable.measure ?? 'final' })),
            stopTime: 0, step: 0,
        };
        try {
            await simulate(testCase, run, options, percent => options.onProgress?.(index, cases.length, `${testCase.name} (${percent}%)`));
            results[testCase.id] = { overrides: run.measured };
        } catch (error) {
            if ((error as Error).name === 'AbortError') throw error;
            run.status = 'error';
            run.message = (error as Error).message;
            run.measured = {};
            results[testCase.id] = { overrides: {}, error: run.message };
        }
        runs.push(run);
    }
    options.onProgress?.(cases.length, cases.length, '');
    checkCancelled(options.signal);
    const matrix = await options.client.matrix(options.files, results, options.design);
    return { runs, matrix, results };
}
