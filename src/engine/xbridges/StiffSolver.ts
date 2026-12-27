// src/engine/xbridges/StiffSolver.ts
// Stiff solvers for X-Bridges: ode14x (fixed-step implicit extrapolation) and ode23tb (variable-step TR-BDF2).
// The continuous state of every block with evaluateDerivatives is flattened into one Float64Array so that the
// Jacobian is global (it couples blocks), as in Simulink.
import { ConsecutiveCrossings, crossedOrTouched, scheduledEvent, crossBracket, type ScheduleCache, MAX_INTERNAL_STEPS_BATCH, MAX_INTERNAL_STEPS_LIVE, chatterMessage, crossingBlock, reportStepBudget } from './zeroCrossingGuard';
import { XbridgesEngine } from './XbridgesEngine';
import { stepEndTime } from './stepEndTime';
import { SolverOptions } from './types';
import { VectorUtils } from './VectorUtils';
import { stepLimitProblem } from './AdaptiveSolver';

type Path = (string | number)[];
interface Leaf { blockId: string; path: Path }
interface Layout { leaves: Leaf[]; n: number }

const SQRT_EPS = Math.sqrt(2.22e-16);

class StiffSolverError extends Error {
  constructor(public code: string, message: string) { super(message); }
}

function collectLeaves(blockId: string, v: any, path: Path, out: Leaf[]) {
  if (typeof v === 'number') out.push({ blockId, path });
  else if (Array.isArray(v)) v.forEach((x, i) => collectLeaves(blockId, x, [...path, i], out));
  else if (v !== null && typeof v === 'object') for (const k of Object.keys(v)) collectLeaves(blockId, v[k], [...path, k], out);
  // booleans, strings, null: not integrated
}

function getAt(v: any, path: Path): number {
  let cur = v;
  for (const k of path) {
    if (cur === null || cur === undefined) return 0;
    cur = cur[k as any];
  }
  return typeof cur === 'number' ? cur : 0;
}

/**
 * Derivative of the leaf at `path` of `state`, read with the convention the explicit solvers use (VectorUtils.integrateState):
 * an object state takes an object derivative by key, an array derivative by position in Object.keys(state), a scalar
 * derivative for every key; an array state takes an array derivative by index (a scalar for every element); a numeric
 * state takes Number(derivative) (0 when that is not a number).
 */
function derivAt(state: any, deriv: any, path: Path): number {
  if (path.length === 0) {
    // Only a missing derivative (unconnected input) counts as 0; NaN / Inf propagate so STIFF_SOLVER_NONFINITE fires (XBV-175).
    if (deriv === undefined || deriv === null) return 0;
    return Number(deriv);
  }
  const [k, ...rest] = path;
  let sub: any;
  if (Array.isArray(state)) {
    sub = Array.isArray(deriv) ? deriv[k as number] : (deriv !== null && typeof deriv === 'object' ? (deriv[k as any] ?? 0) : deriv);
  } else if (state !== null && typeof state === 'object') {
    if (deriv !== null && typeof deriv === 'object' && !Array.isArray(deriv)) sub = deriv[k as any];
    else if (Array.isArray(deriv)) sub = deriv[Object.keys(state).indexOf(k as string)];
    else sub = deriv;
  } else return 0;
  if (sub === undefined || sub === null) return 0;
  return derivAt(state[k as any], sub, rest);
}

function cloneState(v: any): any {
  if (Array.isArray(v)) return v.map(cloneState);
  if (v !== null && typeof v === 'object') {
    const o: any = {};
    for (const k of Object.keys(v)) o[k] = cloneState(v[k]);
    return o;
  }
  return v;
}

function setAt(root: any, path: Path, value: number) {
  let cur = root;
  for (let i = 0; i < path.length - 1; i++) cur = cur[path[i] as any];
  cur[path[path.length - 1] as any] = value;
}

/** Output step suggested for the next live output step, per engine. */
const LIVE_TB_HINT = new WeakMap<object, { h: number }>();

function snapshotStates(engine: XbridgesEngine): Map<string, any> {
  const m = new Map<string, any>();
  engine.executionOrder.forEach(b => { if (b.state !== undefined) m.set(b.id, JSON.parse(JSON.stringify(b.state))); });
  return m;
}

/**
 * Zero-crossing test of a trial step [t, t + h] (statesPrev at t, statesCurr = the trial state at t + h).
 * Returns the located bracket [tLow, tHigh] of the event, or null when the step has no event inside or the event is at
 * its end. The caller restores statesPrev and retakes the step to that length WITH the error test (XBV-177); the blocks then
 * update their discrete state at the event (clutch lock, switch mode).
 */
function eventStepLength(
  engine: XbridgesEngine, t: number, h: number, statesPrev: Map<string, any>, statesCurr: Map<string, any>,
  zeroTol: number, hMin: number,
): { tLow: number; tHigh: number } | null {
  engine.computeOutputs(t, statesPrev);
  const zcPrev = engine.getZeroCrossings(t, statesPrev);
  engine.computeOutputs(t + h, statesCurr);
  const zcCurr = engine.getZeroCrossings(t + h, statesCurr);
  if (!crossedOrTouched(zcPrev, zcCurr)) return null;
  // Own bisection (engine.bracketZeroCrossing compares against the signals left by the previous evaluation, which are the
  // ones of the trial end, not of the base). Much tighter than the step: the mode of a Switch flips at the next major step.
  const tol = Math.min(zeroTol, Math.max(1e-11, 16 * Number.EPSILON * Math.abs(t)));
  let lo = t, hi = t + h;
  for (let iter = 0; iter < 80 && hi - lo > tol; iter++) {
    const mid = (lo + hi) / 2;
    if (!(mid > lo && mid < hi)) break;
    const frac = (mid - t) / h;
    const sMid = new Map<string, any>();
    statesPrev.forEach((sPrev, blockId) => {
      const sCurr = statesCurr.get(blockId);
      sMid.set(blockId, sCurr === undefined ? sPrev
        : VectorUtils.integrateState(sPrev, VectorUtils.applyElementWise(sCurr, sPrev, 'subtract'), frac));
    });
    engine.computeOutputs(mid, sMid);
    const zcMid = engine.getZeroCrossings(mid, sMid);
    if (crossedOrTouched(zcPrev, zcMid)) hi = mid; else lo = mid;
  }
  const hEv = hi - t;
  // An event at the very end of the step (a stop time on the edge) is kept: the retake ends before it, at tLow.
  if (!(hEv > hMin && lo < t + h)) return null;
  // The retake ends at the last point before the event (tLow); the bracket [tLow, tHigh] is then crossed in one step that is
  // accepted without the error test (the integrand jumps inside it), as in the explicit solvers.
  // A zero of the crossing function at hi has not switched the block yet (rising edge of duty > carrier): extend a little beyond it.
  return { tLow: lo, tHigh: Math.min(hi + 2 * tol, t + h) };
}

function reportError(engine: XbridgesEngine, code: string, message: string) {
  if (!engine.diagnostics.some(d => d.code === code)) {
    engine.diagnostics.push({ severity: 'error', code, message });
  }
}

/** Substeps of the ode14x sequences 1..order, ascending: the first `order` of 12, 8, 6, 4 (a higher order adds finer ones). */
const substepCounts = (order: number): number[] => {
  const counts = [12, 8, 6, 4].slice(0, order);
  for (let count = 16; counts.length < order; count += 4) counts.push(count);
  return [0, ...counts.sort((a, b) => a - b)];
};

export class StiffSolver {
  /** The block whose zero-crossing function changes sign over [t, t + h] (for the chatter diagnostic). */
  private static chatterBlock(engine: XbridgesEngine, t: number, h: number, statesPrev: Map<string, any>, statesCurr: Map<string, any>): string | null {
    engine.computeOutputs(t, statesPrev);
    const zcPrev = engine.getZeroCrossings(t, statesPrev);
    engine.computeOutputs(t + h, statesCurr);
    return crossingBlock(zcPrev, engine.getZeroCrossings(t + h, statesCurr));
  }

  // ---------------------------------------------------------------- flatten / unflatten

  static buildLayout(engine: XbridgesEngine): Layout {
    const leaves: Leaf[] = [];
    for (const block of engine.executionOrder) {
      if (!block.evaluateDerivatives || block.state === undefined) continue;
      const discrete = block.discreteStateKeys;
      if (discrete && discrete.length > 0 && block.state !== null && typeof block.state === 'object' && !Array.isArray(block.state)) {
        // Hybrid block: declared discrete states are updated by updateDiscrete, never integrated.
        for (const k of Object.keys(block.state)) if (!discrete.includes(k)) collectLeaves(block.id, block.state[k], [k], leaves);
      } else collectLeaves(block.id, block.state, [], leaves);
    }
    return { leaves, n: leaves.length };
  }

  /**
   * A block may widen its state while its derivatives are first evaluated (a scalar initial condition expands over a
   * vector input, as in Simulink). One derivative evaluation at (t, x) lets the state take its final shape before the
   * layout is built; otherwise the scalar state would be flattened as one leaf, the vector derivative would read as 0 at
   * the missing path and the state would stay frozen (XBV-155).
   */
  private static settleStateShapes(engine: XbridgesEngine, t: number) {
    engine.computeDerivatives(t);
  }

  static flattenStates(engine: XbridgesEngine, layout: Layout): Float64Array {
    const x = new Float64Array(layout.n);
    layout.leaves.forEach((l, i) => { x[i] = getAt(engine.getBlock(l.blockId)?.state, l.path); });
    return x;
  }

  /** Writes vector x into a fresh Map<blockId, state> (structure and non-numeric leaves from the block state). */
  static unflatten(engine: XbridgesEngine, layout: Layout, x: ArrayLike<number>): Map<string, any> {
    const states = new Map<string, any>();
    layout.leaves.forEach((l, i) => {
      let s = states.get(l.blockId);
      if (s === undefined) {
        s = cloneState(engine.getBlock(l.blockId)?.state);
        states.set(l.blockId, s);
      }
      if (l.path.length === 0) states.set(l.blockId, x[i]);
      else setAt(s, l.path, x[i]);
    });
    return states;
  }

  static flattenDerivatives(derivs: Map<string, any>, layout: Layout, states: Map<string, any>): Float64Array {
    const d = new Float64Array(layout.n);
    layout.leaves.forEach((l, i) => { d[i] = derivAt(states.get(l.blockId), derivs.get(l.blockId), l.path); });
    return d;
  }

  /**
   * Outputs with the algebraic loop solved to a tight tolerance. The finite-difference Jacobian divides f differences by
   * a perturbation of about 1e-8, so a loop warm-started only to the default algTol (1e-6) makes f drift and the Jacobian
   * wrong (XBV-016: y = 0.5 y + 1 feeding an integrator gave 51.6 instead of 2). If the tight solve does not converge, the
   * evaluation is repeated with the user's tolerance, which then reports a genuine failure.
   */
  private static computeOutputsTight(engine: XbridgesEngine, t: number, temp: Map<string, any>) {
    const prev = engine.options;
    const userTol = prev?.algTol ?? 1e-6;
    if (!prev || !(userTol > 1e-10)) { engine.computeOutputs(t, temp); return; }
    const before = engine.diagnostics.length;
    engine.options = { ...prev, algTol: 1e-10 };
    try { engine.computeOutputs(t, temp); } finally { engine.options = prev; }
    const added = engine.diagnostics.slice(before);
    if (added.some(d => d.code === 'ALGEBRAIC_LOOP_NOT_CONVERGED')) {
      engine.diagnostics.splice(before, added.length, ...added.filter(d => d.code !== 'ALGEBRAIC_LOOP_NOT_CONVERGED'));
      engine.computeOutputs(t, temp);
    }
  }

  /** f(t, x): outputs at the trial state, then derivatives, flattened in layout order. */
  static f(engine: XbridgesEngine, layout: Layout, t: number, x: ArrayLike<number>): Float64Array {
    const temp = StiffSolver.unflatten(engine, layout, x);
    // Single pass: the engine's sorted order now evaluates stateful blocks before their feedthrough consumers.
    StiffSolver.computeOutputsTight(engine, t, temp);
    const d = StiffSolver.flattenDerivatives(engine.computeDerivatives(t, temp), layout, temp);
    for (let i = 0; i < d.length; i++) {
      if (!Number.isFinite(d[i])) throw new StiffSolverError('STIFF_SOLVER_NONFINITE', 'Stiff solver: non-finite derivative encountered.');
    }
    return d;
  }

  // ---------------------------------------------------------------- linear algebra

  /** Dense forward finite-difference Jacobian J[i][j] = d f_i / d x_j, row-major n*n. */
  static jacobian(engine: XbridgesEngine, layout: Layout, t: number, x: Float64Array, f0: Float64Array): Float64Array {
    const n = layout.n;
    const J = new Float64Array(n * n);
    const xp = Float64Array.from(x);
    for (let j = 0; j < n; j++) {
      let delta = SQRT_EPS * Math.max(Math.abs(x[j]), 1);
      xp[j] = x[j] + delta;
      delta = xp[j] - x[j]; // representable perturbation
      const fp = StiffSolver.f(engine, layout, t, xp);
      for (let i = 0; i < n; i++) J[i * n + j] = (fp[i] - f0[i]) / delta;
      xp[j] = x[j];
    }
    return J;
  }

  /** LU factorisation of W = I - c*J with partial pivoting. Returns null if singular. */
  static factor(J: Float64Array, n: number, c: number): { lu: Float64Array; piv: Int32Array } | null {
    const lu = new Float64Array(n * n);
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) lu[i * n + j] = (i === j ? 1 : 0) - c * J[i * n + j];
    const piv = new Int32Array(n);
    let scale = 0;
    for (let i = 0; i < lu.length; i++) scale = Math.max(scale, Math.abs(lu[i]));
    for (let k = 0; k < n; k++) {
      let p = k, big = Math.abs(lu[k * n + k]);
      for (let i = k + 1; i < n; i++) {
        const v = Math.abs(lu[i * n + k]);
        if (v > big) { big = v; p = i; }
      }
      if (!(big > 1e-14 * scale) || !Number.isFinite(big)) return null;
      piv[k] = p;
      if (p !== k) for (let j = 0; j < n; j++) { const tmp = lu[k * n + j]; lu[k * n + j] = lu[p * n + j]; lu[p * n + j] = tmp; }
      for (let i = k + 1; i < n; i++) {
        const m = lu[i * n + k] / lu[k * n + k];
        lu[i * n + k] = m;
        if (m !== 0) for (let j = k + 1; j < n; j++) lu[i * n + j] -= m * lu[k * n + j];
      }
    }
    return { lu, piv };
  }

  static solve(F: { lu: Float64Array; piv: Int32Array }, n: number, b: Float64Array): Float64Array {
    const y = Float64Array.from(b);
    const { lu, piv } = F;
    for (let k = 0; k < n; k++) {
      const p = piv[k];
      if (p !== k) { const tmp = y[k]; y[k] = y[p]; y[p] = tmp; }
      for (let i = k + 1; i < n; i++) y[i] -= lu[i * n + k] * y[k];
    }
    for (let i = n - 1; i >= 0; i--) {
      let s = y[i];
      for (let j = i + 1; j < n; j++) s -= lu[i * n + j] * y[j];
      y[i] = s / lu[i * n + i];
    }
    return y;
  }

  private static factorOrThrow(J: Float64Array, n: number, c: number) {
    const F = StiffSolver.factor(J, n, c);
    if (!F) throw new StiffSolverError('STIFF_SOLVER_SINGULAR', 'Stiff solver: (I - h*J) is singular; the implicit step cannot be solved.');
    return F;
  }

  // ---------------------------------------------------------------- ode14x

  /**
   * One ode14x macro step (implicit Euler extrapolation, Simulink defaults: order 4, 1 Newton iteration).
   * As in Simulink R2026b (adia_xb_accuracy.m, order 4 and 1 iteration): 12, 8, 6 and 4 substeps, and the first Newton
   * iteration of a substep takes the inputs at its start.
   * Returns false (state not committed, diagnostic pushed) on failure.
   */
  static stepODE14x(
    engine: XbridgesEngine, t: number, h: number,
    opts?: { extrapolationOrder?: number; newtonIterations?: number },
  ): boolean {
    const order = opts?.extrapolationOrder ?? 4;
    const newton = opts?.newtonIterations ?? 1;
    if (!Number.isInteger(order) || order < 1 || !Number.isInteger(newton) || newton < 1) {
      reportError(engine, 'STIFF_SOLVER_INVALID_OPTION', 'ode14x requires integer extrapolationOrder >= 1 and newtonIterations >= 1.');
      return false;
    }
    engine.fixedStages = true;
    engine.computeOutputs(t);
    engine.updateDiscreteStates(t);
    try {
      StiffSolver.settleStateShapes(engine, t);
      const layout = StiffSolver.buildLayout(engine);
      const n = layout.n;
      if (n === 0) return true;
      const x0 = StiffSolver.flattenStates(engine, layout);
      const f0 = StiffSolver.f(engine, layout, t, x0);
      const J = StiffSolver.jacobian(engine, layout, t, x0, f0); // one Jacobian per macro step, at (t, x)

      // T[j][1]: N[j] implicit-Euler substeps of size h/N[j]
      const N = substepCounts(order);
      const T: Float64Array[][] = [];
      for (let j = 1; j <= order; j++) {
        const hs = h / N[j];
        const F = StiffSolver.factorOrThrow(J, n, hs);
        let y = Float64Array.from(x0);
        for (let s = 1; s <= N[j]; s++) {
          const yPrev = y;
          let yk = Float64Array.from(yPrev);
          const end = s === N[j] ? stepEndTime(engine, t, h) : t + s * hs;
          for (let it = 0; it < newton; it++) {
            const fk = s === 1 && it === 0 ? f0 : StiffSolver.f(engine, layout, it === 0 ? t + (s - 1) * hs : end, yk);
            const r = new Float64Array(n);
            for (let i = 0; i < n; i++) r[i] = -(yk[i] - yPrev[i] - hs * fk[i]);
            const dx = StiffSolver.solve(F, n, r);
            const next = new Float64Array(n);
            for (let i = 0; i < n; i++) next[i] = yk[i] + dx[i];
            yk = next;
          }
          y = yk;
        }
        T[j] = [undefined as any, y];
      }
      // Aitken-Neville: T[j][k] = T[j][k-1] + (T[j][k-1] - T[j-1][k-1]) / (N[j]/N[j-k+1] - 1)
      for (let k = 2; k <= order; k++) {
        for (let j = k; j <= order; j++) {
          const a = T[j][k - 1], b = T[j - 1][k - 1];
          const den = N[j] / N[j - k + 1] - 1;
          const r = new Float64Array(n);
          for (let i = 0; i < n; i++) r[i] = a[i] + (a[i] - b[i]) / den;
          T[j][k] = r;
        }
      }
      const result = T[order][order];
      for (let i = 0; i < n; i++) {
        if (!Number.isFinite(result[i])) throw new StiffSolverError('STIFF_SOLVER_NONFINITE', 'Stiff solver: non-finite state after step.');
      }
      engine.commitStateUpdates(StiffSolver.unflatten(engine, layout, result));
      return true;
    } catch (err) {
      if (err instanceof StiffSolverError) { reportError(engine, err.code, err.message); return false; }
      throw err;
    }
  }

  static runODE14x(engine: XbridgesEngine, options: SolverOptions) {
    const startTime = options.startTime;
    const stopTime = options.stopTime;
    const dt = options.fixedStep ?? 0.01;
    if (!(dt > 0)) {
      reportError(engine, 'STIFF_SOLVER_INVALID_OPTION', 'ode14x requires fixedStep > 0.');
      return;
    }
    const opts = { extrapolationOrder: options.extrapolationOrder, newtonIterations: options.newtonIterations };
    let t = startTime;
    let c = 0.0;
    engine.options = options;

    while (t < stopTime && !engine.hasFatalError()) {
      let currentStep = dt;
      if (t + currentStep > stopTime) currentStep = stopTime - t;

      if (!this.stepODE14x(engine, t, currentStep, opts)) break;
      const advance = currentStep;
      const y = advance - c;
      const temp = t + y;
      c = (temp - t) - y;
      t = temp;
    }
    engine.finishAtStopTime(stopTime);
  }

  // ---------------------------------------------------------------- ode23tb

  /**
   * One TR-BDF2 step (Bank et al. 1985; Hosea & Shampine 1996, ode23tb), gamma = 2 - sqrt(2), d = gamma/2.
   *   stage 1 (trapezoidal to t+gamma*h): yg = y0 + d*h*(f0 + f(tg, yg))
   *   stage 2 (BDF2 to t+h):  y1 = yg/(gamma(2-gamma)) - (1-gamma)^2/(gamma(2-gamma)) * y0 + d*h*f(t1, y1)
   *   (note (1-gamma)/(2-gamma) = d). Both stages use W = I - d*h*J.
   * Error estimate: the TR-BDF2 local error is  C*h^3*y''' with C = (3*gamma^2 - 4*gamma + 2)/(12*(2-gamma)),
   * and y''' = f'' ~ 2*f[t0, tg, t1] (second divided difference of f over the three stage times):
   *   f[t0,tg,t1] = (1/h^2) * ( f0/gamma - fg/(gamma*(1-gamma)) + f1/(1-gamma) ).
   * Hence  est = 2*C*h*( f0/gamma - fg/(gamma*(1-gamma)) + f1/(1-gamma) ),  filtered by W^-1 as in Hosea &
   * Shampine so that stiff components do not dominate. The error is a weighted RMS norm with relTol/absTol.
   * Step-size controller: hNext = h*min(5, max(0.2, SAFETY*err^(-1/3))), SAFETY = 0.8 (brief says 0.9; with 0.9 the
   * stiff acceptance test reaches a global error of 1.01e-5 for relTol 1e-6, i.e. just above its 1e-5 bound).
   * Accepted when err <= 1.
   * `fg`, `f1` are the stage derivatives at the converged stage values.
   */
  static stepODE23TB(
    engine: XbridgesEngine, t: number, h: number, relTol: number, absTol: number, discrete = true,
  ): { accepted: boolean; err: number; hNext: number; failed?: boolean; candidate?: Map<string, any> } {
    const gamma = 2 - Math.SQRT2;
    const d = gamma / 2;
    engine.computeOutputs(t);
    if (discrete) engine.updateDiscreteStates(t);
    try {
      StiffSolver.settleStateShapes(engine, t);
      const layout = StiffSolver.buildLayout(engine);
      const n = layout.n;
      if (n === 0) return { accepted: true, err: 0, hNext: h * 5 };
      const x0 = StiffSolver.flattenStates(engine, layout);
      const f0 = StiffSolver.f(engine, layout, t, x0);
      const J = StiffSolver.jacobian(engine, layout, t, x0, f0);
      const W = StiffSolver.factorOrThrow(J, n, d * h);

      const wrms = (v: Float64Array, ref: Float64Array, ref2?: Float64Array) => {
        let s = 0;
        for (let i = 0; i < n; i++) {
          const sc = absTol + relTol * Math.max(Math.abs(ref[i]), ref2 ? Math.abs(ref2[i]) : 0);
          const q = v[i] / sc;
          s += q * q;
        }
        return Math.sqrt(s / n);
      };
      const newtonTol = Math.min(1e-3, relTol / 10);
      // A non-finite derivative at a trial (stage / Newton iterate) state is a failed step (shrink h and retry, as a Newton
      // non-convergence); only the derivative at the accepted base state x0 (above) stops the run (XBV-175, XBV-185).
      const trialF = (ts: number, y: ArrayLike<number>): Float64Array | null => {
        try { return StiffSolver.f(engine, layout, ts, y); } catch (e) {
          if (e instanceof StiffSolverError && e.code === 'STIFF_SOLVER_NONFINITE') return null;
          throw e;
        }
      };
      const MAX_IT = 10;
      // Newton on r(y) = y - base - d*h*f(ts, y) = 0, base = known part of the stage equation
      const newtonStage = (ts: number, base: Float64Array, guess: Float64Array): Float64Array | null => {
        let y = Float64Array.from(guess);
        for (let it = 0; it < MAX_IT; it++) {
          const fk = trialF(ts, y);
          if (!fk) return null;
          const r = new Float64Array(n);
          for (let i = 0; i < n; i++) r[i] = -(y[i] - base[i] - d * h * fk[i]);
          const dx = StiffSolver.solve(W, n, r);
          const next = new Float64Array(n);
          for (let i = 0; i < n; i++) next[i] = y[i] + dx[i];
          y = next;
          if (!Number.isFinite(dx[0]) || !dx.every(Number.isFinite)) return null;
          if (wrms(dx, y) <= newtonTol) return y;
          // Round-off floor: the corrections cannot get below the rounding of the terms of the stage equation, so a
          // tolerance tighter than eps/RelTol would never be met (RelTol 1e-9 on x' = cos(10 t) failed at t = 6e-6, XBV-183).
          let atRoundoff = true;
          for (let i = 0; i < n && atRoundoff; i++) {
            if (Math.abs(dx[i]) > 64 * Number.EPSILON * (Math.abs(y[i]) + Math.abs(base[i]) + d * h * Math.abs(fk[i]))) atRoundoff = false;
          }
          if (atRoundoff) return y;
        }
        return null;
      };

      // Trial state for event detection only when the implicit stages do not converge (a derivative jump inside the step):
      // the explicit Euler predictor. It is never committed; the event retake is a full TR-BDF2 step with the error test.
      const predictor = () => {
        const xe = new Float64Array(n);
        for (let i = 0; i < n; i++) xe[i] = x0[i] + h * f0[i];
        return StiffSolver.unflatten(engine, layout, xe);
      };
      const tg = t + gamma * h;
      const t1 = t + h;
      const base1 = new Float64Array(n);
      for (let i = 0; i < n; i++) base1[i] = x0[i] + d * h * f0[i];
      const guess1 = new Float64Array(n);
      for (let i = 0; i < n; i++) guess1[i] = x0[i] + gamma * h * f0[i];
      const yg = newtonStage(tg, base1, guess1);
      if (!yg) return { accepted: false, err: Infinity, hNext: h * 0.25, candidate: predictor() };

      const a = 1 / (gamma * (2 - gamma));
      const b = ((1 - gamma) * (1 - gamma)) / (gamma * (2 - gamma));
      const base2 = new Float64Array(n);
      for (let i = 0; i < n; i++) base2[i] = a * yg[i] - b * x0[i];
      const y1 = newtonStage(t1, base2, yg);
      if (!y1) return { accepted: false, err: Infinity, hNext: h * 0.25, candidate: predictor() };

      const fg = trialF(tg, yg);
      const f1 = fg ? trialF(t1, y1) : null;
      if (!fg || !f1) return { accepted: false, err: Infinity, hNext: h * 0.25, candidate: predictor() };
      const C = (3 * gamma * gamma - 4 * gamma + 2) / (12 * (2 - gamma));
      const raw = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        raw[i] = 2 * C * h * (f0[i] / gamma - fg[i] / (gamma * (1 - gamma)) + f1[i] / (1 - gamma));
      }
      const est = StiffSolver.solve(W, n, raw);
      const err = wrms(est, x0, y1);
      if (!Number.isFinite(err)) return { accepted: false, err: Infinity, hNext: h * 0.25, candidate: predictor() };

      const factor = err > 0 ? Math.min(5, Math.max(0.2, 0.8 * Math.pow(err, -1 / 3))) : 5;
      const hNext = h * factor;
      // The trial state is returned also for a rejected step: a step across a switching instant is rejected by the error
      // estimate, and the caller needs the trial state to find the zero crossing inside it.
      const candidate = StiffSolver.unflatten(engine, layout, y1);
      if (err <= 1) {
        engine.commitStateUpdates(candidate);
        return { accepted: true, err, hNext, candidate };
      }
      return { accepted: false, err, hNext, candidate };
    } catch (e) {
      if (e instanceof StiffSolverError) {
        reportError(engine, e.code, e.message);
        return { accepted: false, err: Infinity, hNext: h, failed: true };
      }
      throw e;
    }
  }

  /**
   * Live canvas step over the output step [t, t + dt] with error-controlled TR-BDF2 substeps (decision D3, XBV-026).
   * A rejected substep is retried with the smaller step; the state is never left unchanged without a diagnostic.
   * Discrete states are updated once, at t. Returns false (error diagnostic on the engine) when the step fails.
   */
  static stepLiveODE23TB(engine: XbridgesEngine, t: number, dt: number, relTol: number, absTol: number): boolean {
    if (!(relTol > 0) || !(absTol > 0) || !(dt > 0)) {
      reportError(engine, 'STIFF_SOLVER_INVALID_OPTION', 'ode23tb requires relTol, absTol and the step > 0.');
      return false;
    }
    const limitProblem = stepLimitProblem(engine.options?.minStep, engine.options?.maxStep);
    if (limitProblem !== null) {
      reportError(engine, 'STIFF_SOLVER_INVALID_OPTION', `ode23tb: ${limitProblem}`);
      return false;
    }
    engine.computeOutputs(t);
    engine.updateDiscreteStates(t);
    if (engine.hasFatalError()) return false;
    const tEnd = t + dt;
    const hMin = Math.max(engine.options?.minStep ?? 0, 16 * Number.EPSILON * Math.max(1, Math.abs(t)));
    const hMax = engine.options?.maxStep ?? dt;
    let hints = LIVE_TB_HINT.get(engine);
    if (hints === undefined) { hints = { h: dt }; LIVE_TB_HINT.set(engine, hints); }
    let h = Math.min(hints.h, hMax, dt);
    let tc = t;
    const hasZc = engine.executionOrder.some(b => !!b.ZeroCrossingFn);
    let ev: { tLow: number; tHigh: number; scheduled?: boolean } | null = null;
    const hasSched = engine.hasScheduledEvents();
    const sched: ScheduleCache = {};
    const crossings = new ConsecutiveCrossings(); // consecutive zero crossings within a tiny time window (XBV-408)
    let passes = 0;
    while (tc < tEnd && !engine.hasFatalError()) {
      if (++passes > MAX_INTERNAL_STEPS_LIVE) { reportStepBudget(engine, MAX_INTERNAL_STEPS_LIVE, tc, 'ode23tb'); return false; }
      if (ev === null && hasSched) {
        const se = scheduledEvent(engine, tc, tEnd, hMin, sched);
        if (se === 'close') { reportError(engine, 'STIFF_SOLVER_STEP_TOO_SMALL', `ode23tb: scheduled events at t=${tc} are spaced closer than the minimum step (${hMin}); the requested accuracy cannot be met.`); return false; }
        if (se !== null) ev = se;
      }
      const target = ev === null ? tEnd : (tc < ev.tLow ? ev.tLow : ev.tHigh);
      const sliver = ev !== null && tc >= ev.tLow;
      if (sliver && ev!.scheduled) {
        // The bracket of a scheduled event is a few 1e-11 s wide: crossed without integrating; the major step at its end decides the new modes.
        engine.computeOutputs(tc);
        crossBracket(engine, tc, ev!.tHigh, engine.computeDerivatives(tc));
        tc = ev!.tHigh; ev = null;
        if (tc < tEnd) { engine.computeOutputs(tc); engine.updateDiscreteStates(tc); }
        continue;
      }
      const remaining = tc === t && target === tEnd ? dt : target - tc; // the first substep measures the output step itself, not (t + dt) - t
      let hTry = sliver ? remaining : Math.min(h, hMax);
      let reaches = false;
      if (hTry >= remaining - hMin) { hTry = remaining; reaches = true; }
      const statesPrev = hasZc ? snapshotStates(engine) : null;
      const res = StiffSolver.stepODE23TB(engine, tc, hTry, relTol, absTol, false);
      if (res.failed) return false;
      if (sliver) {
        if (!res.accepted && res.candidate !== undefined) engine.commitStateUpdates(res.candidate);
        tc = ev!.tHigh; ev = null;
        if (tc < tEnd) { engine.computeOutputs(tc); engine.updateDiscreteStates(tc); }
        continue;
      }
      if (statesPrev !== null) {
        // A step across a zero crossing (clutch lock, switch, ...) is retaken up to the located event with the error test;
        // the blocks then update their discrete state there (XBV-177).
        if (res.candidate !== undefined && (ev === null || ev.scheduled)) {
          const located = eventStepLength(engine, tc, hTry, statesPrev, res.candidate, engine.options?.zeroTol ?? 1e-6, hMin);
          if (located !== null) {
            if (crossings.note(located.tHigh, 1e-9 * Math.max(1, Math.abs(tc)))) { reportError(engine, 'ZERO_CROSSING_CHATTER', chatterMessage(engine, StiffSolver.chatterBlock(engine, tc, hTry, statesPrev, res.candidate), tc, 'ode23tb')); return false; }
            engine.commitStateUpdates(statesPrev); ev = located; continue;
          }
        }
        if (res.accepted && !reaches) { engine.computeOutputs(tc + hTry); engine.updateDiscreteStates(tc + hTry); }
      }
      if (res.accepted) {
        tc = reaches ? target : tc + hTry;
        if (ev !== null && !reaches) ev = null; // the located bracket stands only if the retake reached it; otherwise the event is searched again
        let hNew = Math.min(hMax, Math.max(res.hNext, hMin));
        // A step shortened to land on the output time says nothing against the step that was asked for.
        if (hTry < h) hNew = Math.max(hNew, Math.min(h, hMax));
        h = hNew;
      } else {
        if (hTry <= hMin) {
          reportError(engine, 'STIFF_SOLVER_STEP_TOO_SMALL', `ode23tb step size fell below the minimum step (${hMin}) at t=${tc}.`);
          return false;
        }
        h = Math.max(hMin, Math.min(res.hNext, hTry * 0.9));
      }
    }
    hints.h = h;
    return !engine.hasFatalError();
  }

  static runODE23TB(engine: XbridgesEngine, options: SolverOptions) {
    const startTime = options.startTime;
    const stopTime = options.stopTime;
    const span = stopTime - startTime;
    const relTol = options.relTol ?? 1e-3;
    const absTol = options.absTol ?? 1e-6;
    const hMax = options.maxStep ?? span / 50;
    const hMin = options.minStep ?? 1e-12;
    if (!(relTol > 0) || !(absTol > 0) || !(hMax > 0) || !(hMin > 0)) {
      reportError(engine, 'STIFF_SOLVER_INVALID_OPTION', 'ode23tb requires relTol, absTol, maxStep and minStep > 0.');
      return;
    }
    const limitProblem = stepLimitProblem(options.minStep, options.maxStep);
    if (limitProblem !== null) {
      reportError(engine, 'STIFF_SOLVER_INVALID_OPTION', `ode23tb: ${limitProblem}`);
      return;
    }
    engine.options = options;
    let t = startTime;
    let h = Math.min(hMax, span / 100);
    const landTol = 1e-12 * Math.max(1, Math.abs(stopTime));
    const hasZc = engine.executionOrder.some(b => !!b.ZeroCrossingFn);
    const zeroTol = options.zeroTol ?? 1e-6;
    let ev: { tLow: number; tHigh: number; scheduled?: boolean } | null = null;
    const hasSched = engine.hasScheduledEvents();
    const sched: ScheduleCache = {};
    const crossings = new ConsecutiveCrossings(); // consecutive zero crossings within a tiny time window (XBV-408)
    let passes = 0;

    while (stopTime - t > landTol && !engine.hasFatalError()) {
      if (++passes > MAX_INTERNAL_STEPS_BATCH) { reportStepBudget(engine, MAX_INTERNAL_STEPS_BATCH, t, 'ode23tb'); break; }
      if (ev === null && hasSched) {
        const se = scheduledEvent(engine, t, stopTime, hMin, sched);
        if (se === 'close') { reportError(engine, 'STIFF_SOLVER_STEP_TOO_SMALL', `ode23tb: scheduled events at t=${t} are spaced closer than the minimum step (${hMin}); the requested accuracy cannot be met.`); break; }
        if (se !== null) ev = se;
      }
      const target = ev === null ? stopTime : (t < ev.tLow ? ev.tLow : ev.tHigh);
      const sliver = ev !== null && t >= ev.tLow;
      if (sliver && ev!.scheduled) {
        // The bracket of a scheduled event is a few 1e-11 s wide: crossed without integrating; the major step at its end decides the new modes.
        engine.computeOutputs(t);
        crossBracket(engine, t, ev!.tHigh, engine.computeDerivatives(t));
        t = ev!.tHigh; ev = null;
        continue;
      }
      const remaining = target - t;
      let hTry = sliver ? remaining : Math.min(h, hMax, remaining);
      if (!sliver && remaining - hTry < hMin) {
        // A remainder below minStep is merged into this step when it fits maxStep (up to rounding drift of the time sum, XBV-428),
        // else the step is halved; if the half would fall below minStep, the full step is taken and the last step before the
        // target is the short one (it may be shorter than minStep).
        if (remaining <= hMax * (1 + 1e-9)) hTry = remaining;
        else if (remaining / 2 >= hMin) hTry = remaining / 2;
      }
      if (!sliver && hTry < hMin && hTry < remaining) {
        reportError(engine, 'STIFF_SOLVER_STEP_TOO_SMALL', `ode23tb step size fell below minStep (${hMin}) at t=${t}.`);
        break;
      }
      let res: ReturnType<typeof StiffSolver.stepODE23TB>;
      if (hasZc) {
        // Zero-crossing blocks (clutch lock, relay, ...): a discontinuous right-hand side stepped across its switching
        // instant makes the error control chatter down to the minimum step (XBV-177). As ode45 and ode14x do, the step
        // that crosses an event is retaken to just before the located event with the error test; the bracket around the
        // event is then crossed in one step without it, and the block updates its discrete state at its end.
        engine.computeOutputs(t);
        engine.updateDiscreteStates(t);
        const statesPrev = snapshotStates(engine);
        res = StiffSolver.stepODE23TB(engine, t, hTry, relTol, absTol, false);
        if (res.failed) break;
        if (sliver) {
          if (!res.accepted && res.candidate !== undefined) engine.commitStateUpdates(res.candidate);
          t = ev!.tHigh; ev = null;
          continue;
        }
        if (res.candidate !== undefined && (ev === null || ev.scheduled)) {
          const located = eventStepLength(engine, t, hTry, statesPrev, res.candidate, zeroTol, hMin);
          if (located !== null) {
            if (crossings.note(located.tHigh, Math.min(zeroTol, 1e-9 * Math.max(1, Math.abs(t))))) { reportError(engine, 'ZERO_CROSSING_CHATTER', chatterMessage(engine, StiffSolver.chatterBlock(engine, t, hTry, statesPrev, res.candidate), t, 'ode23tb')); break; }
            engine.commitStateUpdates(statesPrev);
            ev = located; // retake up to tLow with the error test; shorter than the event, so it is not found again
            continue;
          }
        }
      } else res = StiffSolver.stepODE23TB(engine, t, hTry, relTol, absTol);
      if (res.accepted) {
        t = hTry === remaining ? target : t + hTry;
        if (ev !== null && hTry !== remaining) ev = null; // an event located from a trial that was only a retake stays valid only if the step reached it
        h = Math.min(hMax, res.hNext);
      } else {
        h = res.hNext;
        if (h < hMin) {
          reportError(engine, 'STIFF_SOLVER_STEP_TOO_SMALL', `ode23tb step size fell below minStep (${hMin}) at t=${t}.`);
          break;
        }
      }
    }
    engine.finishAtStopTime(stopTime);
  }
}
