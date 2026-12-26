/**
 * Planner-owned acceptance test support — executors must not edit.
 *
 * The corpus of trigger-less state machine charts whose generated output must stay byte-identical when
 * UML transition triggers (TransitionData.trigger) become executable in the generated C code. The golden
 * hashes in `__fixtures__/smEventTriggers.triggerless-golden.json` were captured from this corpus on the
 * baseline commit named in that file, before any trigger work started.
 */
import { createHash } from 'crypto';
import { generateMISRACCode } from '../stateMachineCodeGenerator';
import { generateAutosarSwc } from './autosar/autosarSwcGenerator';
import {
  flatOrFixture,
  historyFixture,
  hybridXBridgesFixture,
  interpreterFixture,
  nestedAndFixture,
  parallelHistoryFixture,
  reviewedTwoStateFixture,
  semanticFixture,
  xb6StepFixture,
  type DifferentialFixtureName,
  type InterpreterFixtureName,
  type ParallelHistoryFixtureName,
} from './smFixtures';
import type { AnyStateMachineModel } from './smModel';

const INTERPRETER_FIXTURES: readonly InterpreterFixtureName[] = [
  'exit-action-entry', 'outer-during-inner', 'ancestor-destination', 'transition-priority',
  'external-self', 'internal-action', 'atomic-junction', 'reset',
];

const PARALLEL_HISTORY_FIXTURES: readonly ParallelHistoryFixtureName[] = [
  'parallel-order', 'parallel-parent-exit', 'parallel-terminal', 'timing-boundary',
];

const DIFFERENTIAL_FIXTURES: readonly DifferentialFixtureName[] = [
  'flat-priority', 'nested-cross-boundary', 'external-self', 'internal-action', 'inner-descendant',
  'inner-history', 'parallel-independent', 'parallel-parent-exit', 'shallow-history', 'deep-history-and',
  'junction-backtracking', 'temporal-exact-boundary', 'timing-jitter-normalized', 'terminal-or',
  'terminal-and-sibling', 'reset', 'safe-output-fault', '50-substep-pkg',
];

export const triggerlessCorpus = (): Array<{ name: string; model: AnyStateMachineModel }> => [
  { name: 'flatOr', model: flatOrFixture() },
  { name: 'hybridXBridges', model: hybridXBridgesFixture() },
  { name: 'nestedAnd', model: nestedAndFixture() },
  { name: 'xb6Step', model: xb6StepFixture() },
  { name: 'reviewedTwoState', model: reviewedTwoStateFixture() },
  { name: 'history-shallow', model: historyFixture('shallow') },
  { name: 'history-deep', model: historyFixture('deep') },
  ...INTERPRETER_FIXTURES.map((name) => ({ name: `interpreter-${name}`, model: interpreterFixture(name) })),
  ...PARALLEL_HISTORY_FIXTURES.map((name) => ({ name: `parallel-${name}`, model: parallelHistoryFixture(name) })),
  ...DIFFERENTIAL_FIXTURES.map((name) => ({ name: `semantic-${name}`, model: semanticFixture(name).model })),
];

const sha256 = (content: string): string => createHash('sha256').update(content, 'utf8').digest('hex');

type Variant = 'default' | 'test-shims+host-harness' | 'c90' | 'autosar';

const VARIANTS: readonly Variant[] = ['default', 'test-shims+host-harness', 'c90', 'autosar'];

const generate = (model: AnyStateMachineModel, variant: Variant) => {
  // A deep copy per variant: generators must not observe each other's mutations.
  const chart = JSON.parse(JSON.stringify(model)) as AnyStateMachineModel;
  switch (variant) {
    case 'default':
      return generateMISRACCode(chart as never);
    case 'test-shims+host-harness':
      return generateMISRACCode(chart as never, { includeTestShims: true, includeHostHarness: true });
    case 'c90':
      if ('verification' in chart && chart.verification !== undefined) {
        chart.verification = { ...chart.verification, cStandard: 'c90' };
      }
      return generateMISRACCode(chart as never);
    case 'autosar':
      return generateAutosarSwc(chart as never);
  }
};

/** sha256 of every generated file (and of the error / warning lists) per corpus chart and generator variant. */
export const computeTriggerlessGolden = (): Record<string, Record<string, string>> => {
  const result: Record<string, Record<string, string>> = {};
  for (const { name, model } of triggerlessCorpus()) {
    for (const variant of VARIANTS) {
      const generated = generate(model, variant);
      const entry: Record<string, string> = {};
      for (const file of generated.files) entry[file.name] = sha256(file.content);
      entry['#errors'] = sha256(JSON.stringify(generated.errors.map((error) => [error.id, error.type, error.message])));
      entry['#warnings'] = sha256(JSON.stringify(generated.warnings));
      result[`${name}|${variant}`] = entry;
    }
  }
  return result;
};
