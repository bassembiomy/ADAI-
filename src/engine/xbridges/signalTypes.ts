// src/engine/xbridges/signalTypes.ts
// Data types of the signals at compile time (Simulink propagates and checks them when the diagram is updated).
// Only types that are known for certain are propagated; an unknown type is never reported.
import type { ModelDiagnostic, XBlock } from './types';
import { INTEGER_RANGES, type FlatConnection } from './modelChecks';

const NAMES: Readonly<Record<string, string>> = { auto: 'double', float64: 'double', float32: 'single', float16: 'half', fixed_point: 'fixed point' };
const nameOfType = (type: unknown): string => NAMES[String(type)] ?? String(type);

const BOOLEAN_OUTPUT = new Set(['AND', 'OR', 'NOT', 'NAND', 'NOR', 'XOR']);
/** The output has the type of the data inputs. */
const SAME_AS_INPUT = new Set(['UNIT_DELAY', 'MEMORY', 'DELAY', 'MUX', 'DEMUX', 'SWITCH', 'Inport', 'Outport']);
/** Double inputs give a double output; other types follow a rule of the block and stay unknown. */
const DOUBLE_FROM_DOUBLE = new Set(['GAIN', 'Sum', 'PRODUCT', 'VectorAdd', 'VectorSub', 'VectorMul', 'VectorDiv', 'UnaryNeg', 'Abs', 'SATURATION', 'DEADZONE']);
const DOUBLE_OUTPUT = new Set(['Clock', 'WaveformGen', 'Integrator', 'INTEGRATOR', 'INTEGRATOR_CONTINUOUS', 'TRANSFER_FUNCTION', 'ZERO_POLE_GAIN']);
/** Sums of integers of one type have that type. */
const SUMS = new Set(['Sum', 'SUM_JUNCTION', 'VectorAdd', 'VectorSub']);
const BITWISE = new Set(['BitwiseAND', 'BitwiseOR', 'BitwiseXOR', 'BitwiseNOT']);

/** Blocks whose continuous states are of type double in Simulink. */
const needsDouble = (b: XBlock): boolean => ['Integrator', 'INTEGRATOR', 'INTEGRATOR_CONTINUOUS', 'TRANSFER_FUNCTION', 'ZERO_POLE_GAIN'].includes(b.type)
  || (b.type === 'STATE_SPACE' && b.params?.representation !== 'discrete');

/**
 * `order`: the blocks in execution order, so that a source comes before the blocks it feeds unless they form a loop.
 * `integerSums`: by block, the integer type of a sum, whose range the engine watches while the model runs.
 */
export function checkSignalTypes(order: readonly XBlock[], sourceOf: (block: string, port: string) => FlatConnection | undefined): { diagnostics: ModelDiagnostic[]; integerSums: Map<string, string> } {
  const integerSums = new Map<string, string>();
  const out: ModelDiagnostic[] = [];
  const types = new Map<string, string>();
  const nameOf = (b: XBlock): string => b.label || b.type;
  const refuse = (b: XBlock, message: string, source: string) =>
    out.push({ severity: 'error', code: 'DATA_TYPE_MISMATCH', message: `Data type mismatch: ${message}`, blockIds: [b.id, source] });

  for (const b of order) {
    const inputs = b.inputs.flatMap((port) => {
      const from = sourceOf(b.id, port.id);
      const type = from && types.get(`${from.sourceBlock}\u0000${from.sourcePort}`);
      // The control input of a Switch only decides; its type does not reach the output.
      return from && !(b.type === 'SWITCH' && port.id === 'ctrl') ? [{ port, type, source: from.sourceBlock }] : [];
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

    const set = new Set(inputs.map(({ type }) => type));
    const common = inputs.length > 0 && set.size === 1 ? inputs[0].type : undefined;
    let type: string | undefined;
    if (b.type === 'Constant') type = nameOfType(b.params?.output_type ?? 'auto');
    else if (b.type === 'DATA_TYPE_CONVERSION') type = nameOfType(b.params?.output_type ?? 'float32');
    else if (BOOLEAN_OUTPUT.has(b.type)) type = 'boolean';
    else if (DOUBLE_OUTPUT.has(b.type) || needsDouble(b)) type = 'double';
    else if (SAME_AS_INPUT.has(b.type)) type = common;
    else if (DOUBLE_FROM_DOUBLE.has(b.type) && common === 'double') type = 'double';
    else if (SUMS.has(b.type) && common && INTEGER_RANGES[common]) {
      type = common;
      integerSums.set(b.id, common);
    }
    if (type) for (const port of b.outputs) types.set(`${b.id}\u0000${port.id}`, type);
  }
  return { diagnostics: out, integerSums };
}
