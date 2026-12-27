import type { TransitionData } from '../../types/sm_types';

/** Validate's conflict grouping key: type, guard, afterTicks and the trigger (kind + signal / operation / expression). */
export const transitionConflictKey = (
  t: Pick<TransitionData, 'type' | 'condition' | 'afterTicks' | 'trigger' | 'temporalOperator' | 'temporalUnit'>
): string => {
  const tr = t.trigger;
  let trig = 'none';
  if (tr) {
    const kind = (tr as { kind?: string }).kind ?? '';
    const x = tr as { signalId?: string; operationId?: string; expression?: string };
    trig = `${kind}:${x.signalId ?? ''}:${x.operationId ?? ''}:${(x.expression ?? '').trim()}`;
  }
  const timer = [t.temporalOperator, t.temporalUnit].filter((value) => value !== undefined);
  return JSON.stringify([t.type, t.condition, t.afterTicks, trig, ...timer]);
};
