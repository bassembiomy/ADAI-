/** Validation of data scope, ranges and enumeration types (smData). */
import type { AnyStateMachineModel, ModelDiagnostic } from './smModel';
import {
  cEnumLiteralName, cEnumTypeName, enumLiteralValue, hasRange, VARIABLE_SCOPES,
} from './smData';
import { getTypeBounds } from './smTypedValue';
import { fractionOf, roundToFraction } from './smFixedPoint';

const IDENTIFIER = /^[A-Za-z_]\w*$/;
const FLOAT32_MAX = 3.4028234663852886e38;
/** Words that cannot name an enumeration or a literal: C keywords and the words of the expression language. */
const RESERVED = new Set([
  'auto', 'break', 'case', 'char', 'const', 'continue', 'default', 'do', 'double', 'else', 'enum', 'extern', 'float',
  'for', 'goto', 'if', 'inline', 'int', 'long', 'register', 'restrict', 'return', 'short', 'signed', 'sizeof', 'static',
  'struct', 'switch', 'typedef', 'union', 'unsigned', 'void', 'volatile', 'while', 'bool', 'true', 'false', 'and', 'or',
  'not', 'in', 'int8', 'uint8', 'int16', 'uint16', 'int32', 'uint32', 'int64', 'uint64', 'uint', 'single',
]);

const error = (code: string, message: string, elementId?: string): ModelDiagnostic =>
  ({ code, message, elementId, severity: 'error' });

const validateEnumTypes = (model: AnyStateMachineModel): ModelDiagnostic[] => {
  const diagnostics: ModelDiagnostic[] = [];
  const typeNames = new Set<string>();
  const generated = new Map<string, string>();
  const register = (name: string, owner: string): void => {
    const previous = generated.get(name);
    if (previous !== undefined && previous !== owner) {
      diagnostics.push(error('ENUM_C_NAME_COLLISION', `Enumeration ${owner} and ${previous} give the same C name '${name}'.`));
    }
    generated.set(name, owner);
  };
  for (const type of model.enumTypes ?? []) {
    const name = String(type.name);
    if (!IDENTIFIER.test(name) || RESERVED.has(name)) {
      diagnostics.push(error('ENUM_TYPE_NAME_INVALID', `'${name}' cannot be the name of an enumeration type.`));
      continue;
    }
    if (typeNames.has(name)) diagnostics.push(error('ENUM_TYPE_DUPLICATE', `The enumeration type '${name}' is declared twice.`));
    typeNames.add(name);
    register(cEnumTypeName(name), name);
    const literals = type.literals ?? [];
    if (literals.length === 0) diagnostics.push(error('ENUM_EMPTY', `The enumeration ${name} has no literal.`));
    const names = new Set<string>();
    const values = new Map<number, string>();
    for (const literal of literals) {
      const text = `${name}.${literal.name}`;
      if (!IDENTIFIER.test(literal.name) || RESERVED.has(literal.name)) {
        diagnostics.push(error('ENUM_LITERAL_NAME_INVALID', `Enumeration ${name}: '${literal.name}' cannot be the name of a literal.`));
      }
      if (names.has(literal.name)) {
        diagnostics.push(error('ENUM_LITERAL_DUPLICATE', `Enumeration ${name} declares the literal '${literal.name}' twice.`));
      }
      names.add(literal.name);
      if (!Number.isInteger(literal.value) || literal.value < -2147483648 || literal.value > 2147483647) {
        diagnostics.push(error('ENUM_LITERAL_VALUE_INVALID', `The value of ${text} must be a whole number in the int32 range.`));
      } else if (values.has(literal.value)) {
        diagnostics.push(error('ENUM_LITERAL_VALUE_DUPLICATE',
          `Enumeration ${name}: ${literal.name} and ${values.get(literal.value)} have the same value ${literal.value}.`));
      }
      values.set(literal.value, literal.name);
      register(cEnumLiteralName(name, literal.name), name);
    }
  }
  return diagnostics;
};

const validateVariables = (model: AnyStateMachineModel): ModelDiagnostic[] => {
  const diagnostics: ModelDiagnostic[] = [];
  for (const variable of model.variables) {
    const fail = (code: string, message: string): void => {
      diagnostics.push(error(code, `Variable '${variable.name}': ${message}`, variable.id));
    };
    if (variable.scope !== undefined && !VARIABLE_SCOPES.includes(variable.scope)) {
      fail('DATA_SCOPE_INVALID', `'${variable.scope}' is not a scope.`);
    }
    if (variable.enumType !== undefined) {
      const type = (model.enumTypes ?? []).find((item) => item.name === variable.enumType);
      if (type === undefined) {
        fail('ENUM_TYPE_UNKNOWN', `the enumeration type '${variable.enumType}' does not exist.`);
        continue;
      }
      if (variable.type !== 'int32') fail('ENUM_BASE_TYPE_INVALID', `an enumeration ${type.name} is stored as int32.`);
      const initial = variable.initialValue.trim();
      if (!initial.startsWith(`${type.name}.`) || enumLiteralValue(initial, model.enumTypes) === undefined) {
        fail('ENUM_INITIAL_INVALID', `the initial value '${initial}' is not a literal of ${type.name} (write ${type.name}.Literal).`);
      }
    }
    if (!hasRange(variable)) continue;
    if (variable.type === 'bool' || variable.enumType !== undefined) {
      fail('DATA_RANGE_TYPE', 'a boolean or enumeration has no minimum or maximum.');
      continue;
    }
    const bounds = getTypeBounds(variable.type);
    // Fixed point: any value within what the type represents; simulation and C compare it exactly.
    const fraction = fractionOf(variable);
    const scale = 2 ** fraction;
    for (const bound of [variable.minimum, variable.maximum]) {
      if (bound === undefined) continue;
      const fits = Number.isFinite(bound) && (bounds !== null
        ? (fraction > 0 || Number.isInteger(bound)) && bound >= bounds.min / scale && bound <= bounds.max / scale
        : (variable.type !== 'float' && variable.type !== 'single') || Math.abs(bound) <= FLOAT32_MAX);
      if (!fits) fail('DATA_RANGE_BOUND', `the bound ${bound} is not a ${variable.type} value.`);
    }
    if (variable.minimum !== undefined && variable.maximum !== undefined && variable.minimum > variable.maximum) {
      fail('DATA_RANGE_EMPTY', `the minimum ${variable.minimum} is above the maximum ${variable.maximum}.`);
    }
    // The elements of an array are checked one by one (validateArrays).
    if (variable.size !== undefined) continue;
    const initial = Number(variable.initialValue.trim().replace(/[uUlLfF]+$/, ''));
    const stored = variable.type === 'float' || variable.type === 'single' ? Math.fround(initial)
      : roundToFraction(initial, fraction);
    if ((variable.minimum !== undefined && !(stored >= variable.minimum))
      || (variable.maximum !== undefined && !(stored <= variable.maximum))) {
      fail('DATA_RANGE_INITIAL', `the initial value ${variable.initialValue} is outside the range.`);
    }
  }
  return diagnostics;
};

export const validateDataScope = (model: AnyStateMachineModel): ModelDiagnostic[] =>
  [...validateEnumTypes(model), ...validateVariables(model)];
