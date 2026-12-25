import { describe, expect, it } from 'vitest';
import { withoutNewExpressionWords } from './smFeatures';
import { parseTransitionLabel } from './transitionView';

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
