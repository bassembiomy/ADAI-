import { describe, expect, it } from 'vitest';
import { withoutNewExpressionWords } from './smFeatures';
import { parseTransitionLabel } from './transitionView';
import { arrayChart, dataChart, eventChart, fixedChart, flowChart, functionChart, temporalChart } from './smChartTestKit';

describe('word scans ignore the words of the newer operators', () => {
  const words = (text: string) => withoutNewExpressionWords(text).match(/[A-Za-z_]\w*/g) ?? [];

  it('keeps the variables and drops operator names, units and in() paths', () => {
    expect(words('every(3, tick) && in(A.Run) && hasChangedTo(x, 1)')).toEqual(['true', 'x']);
    expect(words('r = min(r, floor(s)) + temporalCount(msec) + elapsed(sec);')).toEqual(['r', 'r', 's']);
  });

  it('keeps a variable that is named like one of them', () => {
    expect(words('min + round > every')).toEqual(['min', 'round', 'every']);
  });
});

/** Validate of the app compiles the remaining text as JavaScript to find syntax errors. */
describe('the text that is left is still an expression or a list of statements', () => {
  const compiles = (code: string) => { new Function('context', `with (context) { ${code} }`); };
  it.each(Object.entries({ temporalChart, flowChart, dataChart, functionChart, arrayChart, eventChart, fixedChart }))('%s', (_name, chart) => {
    const { states, transitions } = chart() as unknown as { states: Record<string, any>[]; transitions: Record<string, any>[] };
    const actions = [...states.flatMap((s) => [s.entry, s.during, s.exit, ...(s.eventActions ?? []).map((e: { action: string }) => e.action)]),
      ...transitions.flatMap((t) => [t.action, t.conditionAction])].filter(Boolean) as string[];
    for (const text of actions) expect(() => compiles(withoutNewExpressionWords(text)), text).not.toThrow();
    for (const { condition } of transitions) {
      if (condition) expect(() => compiles(`return (${withoutNewExpressionWords(condition)});`), condition).not.toThrow();
    }
  });
  it('every operator with a time unit', () => {
    for (const text of ['elapsed(sec) > 2', 'temporalCount(msec) == 20', 'every(3, tick)', 'before(1.5, sec) && x > 1', 'after( 5 , msec )']) {
      expect(() => compiles(`return (${withoutNewExpressionWords(text)});`), text).not.toThrow();
    }
  });
});

describe('a typed transition label with a timer', () => {
  const parse = (text: string) => parseTransitionLabel(text, { signals: [], operations: [], currentCondition: '' });

  it('maps operator and unit; the defaults are not stored', () => {
    expect(parse('after(1.5, sec)')).toMatchObject({ patch: { type: 'after', afterTicks: 1.5, temporalUnit: 'sec', temporalOperator: undefined } });
    expect(parse('[x > 1] || every(4, tick)')).toMatchObject({ patch: { type: 'or', afterTicks: 4, temporalOperator: 'every', temporalUnit: undefined } });
  });

  it('refuses a decimal number of ticks or milliseconds', () => {
    expect(parse('before(1.5, msec)').ok).toBe(false);
  });
});
