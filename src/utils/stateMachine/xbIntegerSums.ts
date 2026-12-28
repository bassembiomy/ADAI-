/**
 * Data types of the X-Bridges signals, as far as they are certain, and the sums of integers that follow from them.
 * The canvas engine and the semantic builder of the state machine charts use the same rule, so a sum that overflows wraps
 * the same way on the canvas, in a chart and in the generated C.
 */
import { xbConvertScalar } from './xbNumeric';

export interface TypedBlock {
  id: string; type: string; params: Readonly<Record<string, unknown>>;
  /** Ids of the ports. */
  inputs: readonly string[]; outputs: readonly string[];
}

/** The integer types: signed or not, and the number of bits. */
export const INTEGER_TYPES: Readonly<Record<string, readonly [signed: boolean, bits: number]>> = {
  int8: [true, 8], uint8: [false, 8], int16: [true, 16], uint16: [false, 16], int32: [true, 32], uint32: [false, 32],
};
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

const UNKNOWN = '?';
export const signalKey = (block: string, port: string): string => `${block}\u0000${port}`;
/** The control input of a Switch only decides; its type does not reach the output. */
export const isDataInput = (blockType: string, port: string): boolean => !(blockType === 'SWITCH' && port === 'ctrl');

/**
 * `sourceOf`: the output that drives an input. `given`: the type of a port that is known from elsewhere, for example of an
 * input that a chart variable drives. Around a loop a type holds as long as nothing in the loop contradicts it: the counter
 * x = x + 1 with an int8 constant and a Unit Delay is int8 throughout.
 */
export function propagateSignalTypes(
  blocks: readonly TypedBlock[],
  sourceOf: (block: string, port: string) => readonly [block: string, port: string] | undefined,
  given: (block: string, port: string) => string | undefined = () => undefined,
): { types: Map<string, string>; integerSums: Map<string, string> } {
  const found = new Map<string, string>(); // absent: not decided yet
  /** One type for all, UNKNOWN when they differ or one is unknown, undefined while none is decided. */
  const commonOf = (b: TypedBlock): string | undefined => {
    const inputs = b.inputs.filter((port) => isDataInput(b.type, port)).flatMap((port) => {
      const known = given(b.id, port);
      if (known !== undefined) return [known];
      const from = sourceOf(b.id, port);
      return from ? [found.get(signalKey(...from))] : [];
    });
    if (inputs.length === 0) return UNKNOWN;
    const decided = new Set(inputs.filter((type) => type !== undefined));
    return decided.size === 0 ? undefined : decided.size === 1 ? [...decided][0] : UNKNOWN;
  };
  const outputOf = (b: TypedBlock): string | undefined => {
    if (b.type === 'Constant') return nameOfType(b.params.output_type ?? 'auto');
    if (b.type === 'DATA_TYPE_CONVERSION') return nameOfType(b.params.output_type ?? 'float32');
    if (BOOLEAN_OUTPUT.has(b.type)) return 'boolean';
    if (DOUBLE_OUTPUT.has(b.type) || (b.type === 'STATE_SPACE' && b.params.representation !== 'discrete')) return 'double';
    const common = commonOf(b);
    if (common === undefined || SAME_AS_INPUT.has(b.type)) return common;
    if (DOUBLE_FROM_DOUBLE.has(b.type) && common === 'double') return common;
    return SUMS.has(b.type) && INTEGER_TYPES[common] ? common : UNKNOWN;
  };
  const ids = new Set(blocks.map(({ id }) => id));
  // A type only goes from open to decided to unknown, so this ends.
  for (let changed = true; changed;) {
    changed = false;
    for (const b of blocks) {
      const output = outputOf(b);
      for (const port of b.outputs) {
        const key = signalKey(b.id, port);
        const next = given(b.id, port) ?? output;
        const before = found.get(key);
        if (next === undefined || next === before || before === UNKNOWN) continue;
        found.set(key, before === undefined ? next : UNKNOWN);
        changed = true;
      }
    }
  }
  for (const [key, type] of found) if (type === UNKNOWN || !ids.has(key.split('\u0000')[0])) found.delete(key);
  const integerSums = new Map<string, string>();
  for (const b of blocks) {
    const type = SUMS.has(b.type) && b.outputs.length > 0 ? found.get(signalKey(b.id, b.outputs[0])) : undefined;
    if (type && INTEGER_TYPES[type]) integerSums.set(b.id, type);
  }
  return { types: found, integerSums };
}

/** The value an integer type holds after an overflow that wraps, as in Simulink. */
export const wrapInteger = (value: number, type: string): number => {
  const [signed, wordLength] = INTEGER_TYPES[type];
  if (!Number.isFinite(value)) return value;
  return Number(xbConvertScalar(value, { kind: 'fixed', signed, wordLength, fractionLength: 0 }, { rounding: 'floor', overflow: 'wrap' }).value);
};
