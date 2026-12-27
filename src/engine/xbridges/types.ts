// src/engine/xbridges/types.ts

// --- Value Types ---
export type XScalar = number | boolean;
export type XVector = number[] | boolean[];
export type XMatrix = number[][] | boolean[][];
export type XBusElement = number | boolean | number[] | boolean[] | number[][] | XBus;
/** Bus signal: plain ordered object of named elements (nested buses allowed). */
export interface XBus { [element: string]: XBusElement }
export type XValue = XScalar | XVector | XMatrix | XBus;

// --- Signal Types ---
export type XSignalType = 'continuous' | 'discrete' | 'logical' | 'vector' | 'matrix' | 'bit_array' | 'power' | 'measurement' | 'transform' | 'auto';

export interface XPort {
  id: string;
  name: string;
  type: XSignalType;
  direction: 'input' | 'output';
  position?: 'left' | 'right' | 'top' | 'bottom'; // NEW: For specialized layout (Clock on top, etc)
  value: XValue;
  dimensions?: number[]; // [length] for vector, [rows, cols] for matrix. Empty/undefined for scalar.
  inferredType?: string; // For UI display in properties panel
  dataType?: string;
  unit?: string;
  /** 'control': an enable / reset / command port (drawn amber on the canvas); a role, not a signal type. */
  role?: 'control';
  sampleRate?: number;
  frame?: string;
}

/**
 * Evaluation context the engine passes as the 5th argument of execute / evaluateDerivatives (Simulink: major versus
 * minor time step). `minor` is true for the stage evaluations of a solver step. Discontinuous blocks (Step, Relay,
 * Switch, Saturation, limited Integrator ...) decide their mode at major steps and keep it during minor steps:
 * `setMode(m)` stores the mode computed at a major step, `mode` returns the stored one.
 */
export interface BlockEvalContext {
  minor: boolean;
  mode: any;
  setMode: (mode: any) => void;
  /** Fixed-step solver: no event location, a source that depends on time alone is evaluated at the time of every stage. */
  fixedStages: boolean;
  /** Fixed-step time grid t = start + i*step of the run (absent for variable-step solvers). */
  timeGrid?: { start: number; step: number };
}

export interface XBlock {
  id: string;
  type: string;
  label?: string; // Optional user-defined name
  parentId?: string; // NEW: For hierarchical subsystems ('root' or subsystem ID)
  params: Record<string, any>;
  inputs: XPort[];
  outputs: XPort[];
  state?: any; // For blocks with memory (integrators, unit delays, flip-flops)
  /** True when some output depends on the current value of an input. Default: !isStateful (backward compatible). */
  directFeedthrough?: boolean;
  /** Input port ids that have direct feedthrough (Simulink per-port feedthrough). Absent: every input of a feedthrough block. */
  feedthroughInputs?: string[];
  isStateful?: boolean; // NEW: Indicates if the block breaks algebraic loops
  allowDynamicInputs?: boolean; // Can the user add more inputs? (e.g. Sum, Mul, Concat)
  allowDynamicOutputs?: boolean; // Can the user add more outputs? (e.g. Demux)
  equation?: string; // For Help Center documentation
  icon?: string; // For Help Center documentation
  description?: string; // For Help Center documentation
  hitIndex?: number; // Integer sample-hit counter: next hit at t = hitIndex * Ts
  nextTick?: number; // Scheduled sample-time tick for discrete blocks
  
  execute: (inputs: XValue[], params: Record<string, any>, state: any, time: number, ctx?: BlockEvalContext) => { 
    outputs: XValue[]; 
    nextState?: any; 
    error?: string; // Runtime error propagation
    /** Typed runtime diagnostic (recorded once per block per code per run by the engine). */
    diagnostic?: { code: string; severity: 'error' | 'warning' | 'info'; message: string };
  };

  // Optional: For continuous-time blocks (like Integrators), this returns the state derivative (dx/dt)
  // This is required for solvers like ODE1 and ODE4.
  evaluateDerivatives?: (inputs: XValue[], params: Record<string, any>, state: any, time: number, ctx?: BlockEvalContext) => any;
  /** Continuous block whose state is projected (e.g. a limited integrator is clamped): the engine applies execute's nextState at each major step. */
  projectsState?: boolean;
  /** Hybrid blocks (with evaluateDerivatives): pure discrete update (Simulink mdlUpdate) returning the new state. Called once per major step. */
  updateDiscrete?: (inputs: XValue[], params: Record<string, any>, state: any, time: number) => any;
  /** Hybrid blocks: top-level keys of the state object that are discrete states (never integrated by a solver). */
  discreteStateKeys?: string[];

  // Optional: Returns zero-crossing values for discontinuities bracketing
  ZeroCrossingFn?: (inputs: XValue[], params: Record<string, any>, state: any, time: number) => number[];
  /**
   * Optional (non-enumerable, rebuilt from the factory by the engine): the next time after `time` at which the output of the
   * block can jump or its zero-crossing function changes direction, or undefined. The variable-step solvers land exactly on it.
   */
  nextEventTime?: (params: Record<string, any>, state: any, time: number) => number | undefined;
}


export interface XModel {
  blocks: XBlock[];
  connections: { sourceBlock: string; sourcePort: string; targetBlock: string; targetPort: string }[];
}

export interface SolverOptions {
  solver: 'euler' | 'ode1' | 'ode2' | 'ode3' | 'ode4' | 'rk4' | 'ode5' | 'ode23' | 'ode45' | 'ode14x' | 'ode23tb' | 'fixedStep' | 'discrete';
  fixedStep?: number; // e.g. 0.01 for RK4/Euler
  extrapolationOrder?: number; // ode14x, default 4
  newtonIterations?: number; // ode14x, default 1
  startTime: number;
  stopTime: number;
  maxStep?: number;
  minStep?: number;
  tolerance?: number;
  relTol?: number;
  absTol?: number;
  algTol?: number;   // Tolerance for Newton-Raphson algebraic loop solver
  /** Max Gauss-Seidel passes over an algebraic loop before Newton-Raphson is tried (default 50). */
  algMaxPasses?: number;
  maxIter?: number;  // Max iterations for Newton-Raphson algebraic loop solver
  zeroTol?: number;  // Zero-crossing detection time tolerance
}

export interface ModelDiagnostic {
  severity: 'error' | 'warning' | 'info';
  code: string;
  message: string;
  blockIds?: string[];
}

export interface XbridgesPortCapability {
  readonly id: string;
  readonly name: string;
  readonly direction: 'input' | 'output';
  readonly type: string;
  readonly unit: string;
  readonly position?: 'left' | 'right' | 'top' | 'bottom';
  readonly dimensions?: readonly number[];
}

export interface XbridgesParameterCapability {
  readonly name: string;
  readonly type: string;
  readonly defaultValue: unknown;
  readonly unit: string;
}

export interface XbridgesBlockCapability {
  readonly id: string;
  readonly type: string;
  readonly label: string;
  readonly category: string;
  readonly description: string;
  readonly ports: readonly XbridgesPortCapability[];
  readonly inputs: readonly XbridgesPortCapability[];
  readonly outputs: readonly XbridgesPortCapability[];
  readonly parameterNames: readonly string[];
  readonly parameters: Readonly<Record<string, XbridgesParameterCapability>>;
  readonly isStateful: boolean;
  readonly hasDerivative: boolean;
  readonly hasZeroCrossing: boolean;
  readonly allowDynamicInputs: boolean;
  readonly allowDynamicOutputs: boolean;
  readonly aliases: readonly string[];
  readonly equation?: string;
  readonly solverFeatures: readonly string[];
}

export interface XbridgesCapabilityIndex {
  readonly catalogFingerprint: string;
  readonly totalBlocks: number;
  readonly blocks: ReadonlyMap<string, XbridgesBlockCapability>;
  readonly aliases: ReadonlyMap<string, string>;
  readonly categories: readonly string[];
}

