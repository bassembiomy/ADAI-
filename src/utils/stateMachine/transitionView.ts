/**
 * Pure geometry + text helpers for the Stateflow-style transition view.
 * The transition path is the quadratic Bezier B(t) = (1-t)^2 sp + 2(1-t)t cp + t^2 tp.
 */
import type { Point, BorderAnchor, BorderSide, TransitionData, TransitionTrigger } from '../../types/sm_types';

export type { BorderAnchor, BorderSide };

/** Rectangle with (x, y) the top-left corner. */
export interface Rect { x: number; y: number; width: number; height: number }

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

export function anchorPoint(rect: Rect, anchor: BorderAnchor): Point {
  const t = clamp01(anchor.t);
  switch (anchor.side) {
    case 'top': return { x: rect.x + t * rect.width, y: rect.y };
    case 'bottom': return { x: rect.x + t * rect.width, y: rect.y + rect.height };
    case 'left': return { x: rect.x, y: rect.y + t * rect.height };
    default: return { x: rect.x + rect.width, y: rect.y + t * rect.height };
  }
}

export function nearestBorderAnchor(rect: Rect, point: Point): BorderAnchor {
  const right = rect.x + rect.width;
  const bottom = rect.y + rect.height;
  const px = Math.min(right, Math.max(rect.x, point.x));
  const py = Math.min(bottom, Math.max(rect.y, point.y));
  const candidates: Array<{ side: BorderSide; d: number; t: number }> = [
    { side: 'top', d: Math.hypot(point.x - px, point.y - rect.y), t: rect.width ? (px - rect.x) / rect.width : 0 },
    { side: 'right', d: Math.hypot(point.x - right, point.y - py), t: rect.height ? (py - rect.y) / rect.height : 0 },
    { side: 'bottom', d: Math.hypot(point.x - px, point.y - bottom), t: rect.width ? (px - rect.x) / rect.width : 0 },
    { side: 'left', d: Math.hypot(point.x - rect.x, point.y - py), t: rect.height ? (py - rect.y) / rect.height : 0 },
  ];
  const best = candidates.reduce((a, b) => (b.d < a.d ? b : a));
  return { side: best.side, t: clamp01(best.t) };
}

export function quadPoint(sp: Point, cp: Point, tp: Point, t: number): Point {
  const u = 1 - t;
  return {
    x: u * u * sp.x + 2 * u * t * cp.x + t * t * tp.x,
    y: u * u * sp.y + 2 * u * t * cp.y + t * t * tp.y,
  };
}

export function quadTangent(sp: Point, cp: Point, tp: Point, t: number): Point {
  const u = 1 - t;
  return {
    x: 2 * u * (cp.x - sp.x) + 2 * t * (tp.x - cp.x),
    y: 2 * u * (cp.y - sp.y) + 2 * t * (tp.y - cp.y),
  };
}

const unit = (v: Point): Point | null => {
  const len = Math.hypot(v.x, v.y);
  return len > 1e-9 ? { x: v.x / len, y: v.y / len } : null;
};

export function arrowHead(sp: Point, cp: Point, tp: Point, length = 10, halfWidth = 4): [Point, Point, Point] {
  const dir = unit({ x: tp.x - cp.x, y: tp.y - cp.y }) ?? unit({ x: tp.x - sp.x, y: tp.y - sp.y }) ?? { x: 1, y: 0 };
  const base = { x: tp.x - dir.x * length, y: tp.y - dir.y * length };
  const nx = -dir.y;
  const ny = dir.x;
  return [
    { x: tp.x, y: tp.y },
    { x: base.x + nx * halfWidth, y: base.y + ny * halfWidth },
    { x: base.x - nx * halfWidth, y: base.y - ny * halfWidth },
  ];
}

/** Outward unit normal of the curve at parameter t (convex side; left normal for a straight line). */
function sideNormal(sp: Point, cp: Point, tp: Point, t: number): Point {
  const p = quadPoint(sp, cp, tp, t);
  const chordPoint = { x: sp.x + (tp.x - sp.x) * t, y: sp.y + (tp.y - sp.y) * t };
  const bow = { x: p.x - chordPoint.x, y: p.y - chordPoint.y };
  if (Math.hypot(bow.x, bow.y) > 1e-6) return unit(bow)!;
  const tan = quadTangent(sp, cp, tp, t);
  return unit({ x: tan.y, y: -tan.x }) ?? { x: 0, y: -1 };
}

export function labelPosition(sp: Point, cp: Point, tp: Point, labelOffset?: Point, gap = 10): Point {
  const mid = quadPoint(sp, cp, tp, 0.5);
  if (labelOffset) return { x: mid.x + labelOffset.x, y: mid.y + labelOffset.y };
  const n = sideNormal(sp, cp, tp, 0.5);
  return { x: mid.x + n.x * gap, y: mid.y + n.y * gap };
}

export function labelOffsetFromDrop(sp: Point, cp: Point, tp: Point, drop: Point): Point {
  const mid = quadPoint(sp, cp, tp, 0.5);
  return { x: drop.x - mid.x, y: drop.y - mid.y };
}

export function orderBadgePosition(sp: Point, cp: Point, tp: Point, gap = 8): Point {
  const p = quadPoint(sp, cp, tp, 0.15);
  const n = sideNormal(sp, cp, tp, 0.15);
  return { x: p.x + n.x * gap, y: p.y + n.y * gap };
}

/** `after(5)`, or `every(5, tick)` / `after(20, msec)` when the operator or unit is not the default. */
export const timerLabelText = (
  input: Pick<TransitionData, 'temporalOperator' | 'temporalUnit'> & { afterTicks: number | string | null },
): string => {
  const operator = input.temporalOperator ?? 'after';
  const unit = input.temporalUnit ?? 'tick';
  return `${operator}(${input.afterTicks ?? '?'}${operator === 'after' && unit === 'tick' ? '' : `, ${unit}`})`;
};

export interface TransitionLabelInput {
  triggerText?: string;
  condition?: string;
  type: TransitionData['type'];
  afterTicks: number | null;
  temporalOperator?: TransitionData['temporalOperator'];
  temporalUnit?: TransitionData['temporalUnit'];
  conditionAction?: string;
  action?: string;
  isInternal?: boolean;
}

export function formatTransitionLabel(input: TransitionLabelInput): string[] {
  const guardText = (input.condition ?? '').trim();
  const guard = guardText && guardText !== 'true' ? `[${guardText}]` : '';
  const after = timerLabelText(input);
  let header: string;
  if (input.type === 'or') {
    header = [guard, after].filter(Boolean).join(' || ');
    if (input.triggerText) header = input.triggerText + header;
  } else {
    const event = input.triggerText || (input.type === 'after' || input.type === 'and' ? after : '');
    header = event + guard;
  }
  if (input.isInternal) header = header ? `«local» ${header}` : '«local»';
  const lines: string[] = header ? [header] : [];
  const conditionAction = (input.conditionAction ?? '').trim();
  if (conditionAction) {
    const parts = conditionAction.split('\n').map(s => s.trim()).filter(Boolean);
    parts[0] = '{' + parts[0];
    parts[parts.length - 1] += '}';
    lines.push(...parts);
  }
  const action = (input.action ?? '').trim();
  if (action) {
    const parts = action.split('\n').map(s => s.trim()).filter(Boolean);
    lines.push('/' + parts[0], ...parts.slice(1));
  }
  return lines;
}

/** Event text shown in the label for a trigger; names are resolved by the caller. */
export function triggerLabelText(
  trigger: TransitionData['trigger'],
  resolveSignalName: (id: string) => string | undefined,
): string {
  if (!trigger) return '';
  switch (trigger.kind) {
    case 'signal': return trigger.signalId ? (resolveSignalName(trigger.signalId) ?? trigger.signalId) : '';
    case 'call': return trigger.operationId ? trigger.operationId.split('(')[0].trim() : '';
    case 'change': {
      const e = (trigger.expression ?? '').trim();
      if (!e) return '';
      return e.startsWith('when(') ? e : `when(${e})`;
    }
    case 'time': {
      const e = (trigger.expression ?? '').trim();
      if (!e) return '';
      return /^(after|at)\(/.test(e) ? e : `after(${e})`;
    }
  }
}

export interface EndpointStates {
  source?: Rect;
  target?: Rect;
}

/** Applies stored border anchors to computed endpoints (state ends only, never self-loops). */
export function applyAnchors(
  sp: Point,
  tp: Point,
  transition: Pick<TransitionData, 'sourceAnchor' | 'targetAnchor'>,
  ends: EndpointStates,
): { sp: Point; tp: Point } {
  return {
    sp: transition.sourceAnchor && ends.source ? anchorPoint(ends.source, transition.sourceAnchor) : sp,
    tp: transition.targetAnchor && ends.target ? anchorPoint(ends.target, transition.targetAnchor) : tp,
  };
}

/** 1-based rank among the source's outgoing transitions by `order` (ties by array index); null when only one. */
export function executionOrderRank(
  transitions: Array<{ id: string; sourceId: string; order: number }>,
  id: string,
): number | null {
  const self = transitions.find(t => t.id === id);
  if (!self) return null;
  const outgoing = transitions
    .map((t, index) => ({ t, index }))
    .filter(x => x.t.sourceId === self.sourceId)
    .sort((a, b) => a.t.order - b.t.order || a.index - b.index);
  if (outgoing.length <= 1) return null;
  return outgoing.findIndex(x => x.t.id === id) + 1;
}

export interface ParseLabelContext {
  signals: Array<{ id: string; name: string }>;
  /** Operation signatures a call trigger can name. */
  operations: string[];
  currentCondition: string;
  currentTrigger?: TransitionTrigger;
  currentTriggerText?: string;
}

export interface ParsedLabelPatch {
  trigger: TransitionTrigger | undefined;
  condition: string;
  action: string;
  /** Undefined when the text has no `{...}`. */
  conditionAction: string | undefined;
  type: TransitionData['type'];
  afterTicks: number | null;
  /** Undefined for the defaults (after, tick), which are not stored. */
  temporalOperator: TransitionData['temporalOperator'];
  temporalUnit: TransitionData['temporalUnit'];
}

/** `after(n)` or `operator(n, unit)` as the whole text; a decimal number is for seconds only. */
const parseTimer = (text: string): Pick<ParsedLabelPatch, 'afterTicks' | 'temporalOperator' | 'temporalUnit'> | null => {
  const match = /^(after|before|every)\(\s*(\d+(?:\.\d+)?)\s*(?:,\s*(tick|msec|sec)\s*)?\)$/.exec(text);
  if (!match) return null;
  const [, operator, amount, unit = 'tick'] = match;
  if (unit !== 'sec' && amount.includes('.')) return null;
  return {
    afterTicks: Number(amount),
    temporalOperator: operator === 'after' ? undefined : operator as 'before' | 'every',
    temporalUnit: unit === 'tick' ? undefined : unit as 'msec' | 'sec',
  };
};

export type ParseLabelResult = { ok: true; patch: ParsedLabelPatch } | { ok: false; error: string };

const isBalanced = (text: string): boolean => {
  const stack: string[] = [];
  for (const ch of text) {
    if (ch === '[' || ch === '(') stack.push(ch);
    else if (ch === ']' || ch === ')') {
      if (stack.pop() !== (ch === ']' ? '[' : '(')) return false;
    }
  }
  return stack.length === 0;
};

/** Maps text typed into the label editor back to the transition fields the Properties panel edits. */
export function parseTransitionLabel(text: string, ctx: ParseLabelContext): ParseLabelResult {
  let src = text.trim();
  if (src.startsWith('«local»')) src = src.slice('«local»'.length);

  // `{condition action}`: the first brace block outside brackets and parentheses, before the action.
  let conditionAction: string | undefined;
  for (let i = 0, level = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === '[' || ch === '(') level++;
    else if (ch === ']' || ch === ')') level = Math.max(0, level - 1);
    else if (ch === '/' && level === 0) break;
    else if (ch === '{' && level === 0) {
      const close = src.indexOf('}', i);
      if (close < 0) return { ok: false, error: `Missing '}' in "${src}"` };
      conditionAction = src.slice(i + 1, close).split('\n').map(l => l.trim()).filter(Boolean).join('\n') || undefined;
      src = `${src.slice(0, i)} ${src.slice(close + 1)}`;
      break;
    }
  }

  // Split the action at the first '/' outside brackets and parentheses.
  let depth = 0;
  let slash = -1;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === '[' || ch === '(') depth++;
    else if (ch === ']' || ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === '/' && depth === 0) { slash = i; break; }
  }
  const headerRaw = slash >= 0 ? src.slice(0, slash) : src;
  const action = slash >= 0
    ? src.slice(slash + 1).split('\n').map(l => l.trim()).filter(Boolean).join('\n')
    : '';
  const header = headerRaw.replace(/\s+/g, ' ').trim();

  if (!isBalanced(header)) return { ok: false, error: `Unbalanced brackets in "${header}"` };

  const keepCondition = (guard: string): string =>
    guard !== '' ? guard : (ctx.currentCondition.trim() === '' || ctx.currentCondition.trim() === 'true' ? ctx.currentCondition : 'true');
  const done = (patch: Omit<ParsedLabelPatch, 'conditionAction'>): ParseLabelResult =>
    ({ ok: true, patch: { ...patch, conditionAction } });

  const orMatch = /^\[(.*)\]\s*\|\|\s*((?:after|before|every)\([^()]*\))$/.exec(header);
  const orTimer = orMatch ? parseTimer(orMatch[2]) : null;
  if (orMatch && orTimer) {
    return done({ trigger: undefined, condition: keepCondition(orMatch[1].trim()), action, type: 'or', ...orTimer });
  }

  // Trailing [guard]: find its matching '['.
  let event = header;
  let guard = '';
  if (header.endsWith(']')) {
    let d = 0;
    let open = -1;
    for (let i = header.length - 1; i >= 0; i--) {
      if (header[i] === ']') d++;
      else if (header[i] === '[') { d--; if (d === 0) { open = i; break; } }
    }
    if (open >= 0) {
      guard = header.slice(open + 1, -1).trim();
      event = header.slice(0, open).trim();
    }
  }
  const condition = keepCondition(guard);
  const plain = (trigger: TransitionTrigger | undefined): ParseLabelResult =>
    done({ trigger, condition, action, type: 'condition', afterTicks: null, temporalOperator: undefined, temporalUnit: undefined });

  if (event === '') return plain(undefined);
  if (ctx.currentTriggerText && event === ctx.currentTriggerText) return plain(ctx.currentTrigger);
  const timer = parseTimer(event);
  if (timer) {
    return done({ trigger: undefined, condition, action, type: guard ? 'and' : 'after', ...timer });
  }
  if (event.startsWith('when(')) return plain({ kind: 'change', expression: event });
  if (/^(after|at)\(/.test(event)) return plain({ kind: 'time', expression: event });
  const signal = ctx.signals.find(sg => sg.name === event);
  if (signal) return plain({ kind: 'signal', signalId: signal.id });
  const operation = ctx.operations.find(sig => sig === event || sig.split('(')[0].trim() === event);
  if (operation) return plain({ kind: 'call', operationId: operation });
  return { ok: false, error: `"${event}" is not a signal or operation` };
}
