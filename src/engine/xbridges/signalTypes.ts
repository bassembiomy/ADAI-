// src/engine/xbridges/signalTypes.ts
// Data types of the signals at compile time (Simulink propagates and checks them when the diagram is updated).
// Only types that are known for certain are propagated; an unknown type is never reported.
import type { ModelDiagnostic, XBlock } from './types';
import type { FlatConnection } from './modelChecks';
import { isDataInput, propagateSignalTypes, signalKey } from '../../utils/stateMachine/xbIntegerSums';

const BITWISE = new Set(['BitwiseAND', 'BitwiseOR', 'BitwiseXOR', 'BitwiseNOT']);

/** Blocks whose continuous states are of type double in Simulink. */
const needsDouble = (b: XBlock): boolean => ['Integrator', 'INTEGRATOR', 'INTEGRATOR_CONTINUOUS', 'TRANSFER_FUNCTION', 'ZERO_POLE_GAIN'].includes(b.type)
  || (b.type === 'STATE_SPACE' && b.params?.representation !== 'discrete');

/**
 * `order`: the blocks in execution order. `integerSums`: by block, the integer type of a sum, which the engine wraps.
 */
export function checkSignalTypes(order: readonly XBlock[], sourceOf: (block: string, port: string) => FlatConnection | undefined): { diagnostics: ModelDiagnostic[]; integerSums: Map<string, string> } {
  const out: ModelDiagnostic[] = [];
  const { types, integerSums } = propagateSignalTypes(
    order.map((b) => ({ id: b.id, type: b.type, params: b.params ?? {}, inputs: b.inputs.map(({ id }) => id), outputs: b.outputs.map(({ id }) => id) })),
    (block, port) => { const from = sourceOf(block, port); return from && [from.sourceBlock, from.sourcePort]; });
  const nameOf = (b: XBlock): string => b.label || b.type;
  const refuse = (b: XBlock, message: string, source: string) =>
    out.push({ severity: 'error', code: 'DATA_TYPE_MISMATCH', message: `Data type mismatch: ${message}`, blockIds: [b.id, source] });

  for (const b of order) {
    const inputs = b.inputs.flatMap((port) => {
      const from = sourceOf(b.id, port.id);
      const type = from && types.get(signalKey(from.sourceBlock, from.sourcePort));
      return from && isDataInput(b.type, port.id) ? [{ port, type, source: from.sourceBlock }] : [];
    });

    if (needsDouble(b)) {
      for (const { port, type, source } of inputs.slice(0, 1)) {
        if (type && type !== 'double') refuse(b, `input port '${port.name}' of block '${nameOf(b)}' expects a signal of data type 'double', but it is driven by a signal of data type '${type}'. Insert a Data Type Conversion block with the output type float64.`, source);
      }
    } else if (BITWISE.has(b.type)) {
      const floating = inputs.find(({ type }) => type === 'double' || type === 'single' || type === 'half');
      if (floating) refuse(b, `block '${nameOf(b)}' does not support floating-point data types, but input port '${floating.port.name}' is driven by a signal of data type '${floating.type}'. Give the source an integer or boolean output type, or insert a Data Type Conversion block.`, floating.source);
    } else if (b.type === 'MUX') {
      const known = inputs.filter(({ type }) => type);
      const other = known.find(({ type }) => type !== known[0].type);
      if (other) refuse(b, `the inputs of block '${nameOf(b)}' must have one data type, but '${known[0].port.name}' is '${known[0].type}' and '${other.port.name}' is '${other.type}'.`, other.source);
    }
  }
  return { diagnostics: out, integerSums };
}
