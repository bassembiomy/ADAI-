import type { TransitionTrigger } from '../../types/sm_types';
import { limitCIdentifierLength } from './smCIdentifierPolicy';
import { toCIdentifier } from './smExpressions';
import { operationName } from '../../engine/sysml/interaction';

/**
 * Pure helpers shared by the semantic builder and the validator for executable UML transition triggers
 * (UML 2.5.1 §14.2.3.8). See docs/superpowers/plans/2026-12-13-sm-event-triggers.md section 3.
 */

export type TimeTriggerErrorCode = 'TRIGGER_TIME_MALFORMED' | 'TRIGGER_TIME_NOT_TICK_MULTIPLE';

export type TimeTriggerParse =
  | { ok: true; kind: 'after' | 'at'; thresholdMs: number }
  | { ok: false; code: TimeTriggerErrorCode; message: string };

const TIME_PATTERN = /^(after|at)\s*\(\s*([0-9]+(?:\.[0-9]+)?|[0-9]*\.[0-9]+)\s*([A-Za-z]+)\s*\)$/;

/** `after(n unit)` / `at(n unit)`; units `ms`, `s` / `sec`, `tick` / `ticks`. */
export const parseTimeTrigger = (expression: string, tickMs: number): TimeTriggerParse => {
  const text = expression.trim();
  const malformed = (message: string): TimeTriggerParse => ({ ok: false, code: 'TRIGGER_TIME_MALFORMED', message });
  const match = TIME_PATTERN.exec(text);
  if (match === null) {
    return malformed(`'${text}' is not of the form after(<n> <unit>) or at(<n> <unit>) with unit ms, s, sec or tick.`);
  }
  const amount = Number(match[2]);
  const unit = match[3].toLowerCase();
  const factor = unit === 'ms' ? 1
    : unit === 's' || unit === 'sec' ? 1000
    : unit === 'tick' || unit === 'ticks' ? tickMs
    : null;
  if (factor === null) {
    return malformed(`Unknown time unit '${match[3]}' in '${text}' (use ms, s, sec or tick).`);
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    return malformed(`The time in '${text}' must be a positive number.`);
  }
  const thresholdMs = Math.round(amount * factor);
  if (thresholdMs <= 0) {
    return malformed(`The time in '${text}' must be a positive number of milliseconds.`);
  }
  if (!Number.isInteger(tickMs) || tickMs <= 0 || thresholdMs % tickMs !== 0) {
    return {
      ok: false,
      code: 'TRIGGER_TIME_NOT_TICK_MULTIPLE',
      message: `The time ${thresholdMs} ms in '${text}' is not a whole number of ticks (tick = ${tickMs} ms).`,
    };
  }
  return { ok: true, kind: match[1] as 'after' | 'at', thresholdMs };
};

/**
 * Returns the Boolean expression of a change trigger: `when(expr)` is unwrapped, a bare `expr` is returned
 * as is. Returns `null` when `when(` is unbalanced or the expression is empty.
 */
export const unwrapChangeExpression = (expression: string): string | null => {
  const text = expression.trim();
  const head = /^when\s*\(/.exec(text);
  if (head === null) return text.length === 0 ? null : text;
  const start = head[0].length;
  let depth = 1;
  let end = -1;
  for (let index = start; index < text.length; index += 1) {
    const character = text[index];
    if (character === '(') depth += 1;
    else if (character === ')') {
      depth -= 1;
      if (depth === 0) {
        end = index;
        break;
      }
    }
  }
  if (end < 0 || text.slice(end + 1).trim().length > 0) return null;
  const inner = text.slice(start, end).trim();
  return inner.length === 0 ? null : inner;
};

const C_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

export type EventNameResolution = { ok: true; name: string } | { ok: false; code: 'TRIGGER_SIGNAL_UNRESOLVED' | 'TRIGGER_OPERATION_INVALID'; message: string };

/** Name of the event a signal / call trigger reacts to; `undefined` for change / time triggers. */
export const resolveEventName = (
  trigger: TransitionTrigger,
  signalNames?: ReadonlyMap<string, string>,
): EventNameResolution | undefined => {
  if (trigger.kind === 'signal') {
    const signalId = (trigger.signalId ?? '').trim();
    const name = signalNames !== undefined ? signalNames.get(signalId) : (C_IDENTIFIER.test(signalId) ? signalId : undefined);
    if (name === undefined || name.trim().length === 0) {
      return {
        ok: false,
        code: 'TRIGGER_SIGNAL_UNRESOLVED',
        message: signalNames !== undefined
          ? `Signal '${signalId}' is not a Signal of the repository.`
          : `Signal '${signalId}' has no name: pass the repository signal names or use a C identifier as signal id.`,
      };
    }
    return { ok: true, name };
  }
  if (trigger.kind === 'call') {
    const operationId = (trigger.operationId ?? '').trim();
    const name = operationName(operationId);
    if (!C_IDENTIFIER.test(name)) {
      return { ok: false, code: 'TRIGGER_OPERATION_INVALID', message: `Operation '${operationId}' is not a C identifier.` };
    }
    return { ok: true, name };
  }
  return undefined;
};

/** C enumerator of an event: `SM_EVT_SIG_<NAME>` / `SM_EVT_CALL_<NAME>`. */
export const eventEnumName = (kind: 'signal' | 'call', name: string): string =>
  limitCIdentifierLength(`SM_EVT_${kind === 'signal' ? 'SIG' : 'CALL'}_${toCIdentifier(name).toUpperCase()}`);
