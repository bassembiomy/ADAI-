/**
 * Data scope, ranges and enumerations of a chart: the one definition the parser, the validator, the interpreter, the C
 * generator and the editor share. A variable without `scope` is local.
 */
import type { EnumTypeDef, VariableScope, VariableType } from '../../types/sm_types';
import { limitCIdentifierLength } from './smCIdentifierPolicy';

export const VARIABLE_SCOPES: ReadonlyArray<VariableScope> = ['input', 'output', 'constant', 'parameter'];

interface DataLike {
  scope?: VariableScope;
  minimum?: number;
  maximum?: number;
  enumType?: string;
  type?: VariableType;
}

/** Constants and parameters are calibration data: `const` in C, outside the instance. */
export const isCalibration = (variable: DataLike | undefined): boolean =>
  variable?.scope === 'constant' || variable?.scope === 'parameter';

/** Data a chart never writes. */
export const isReadOnlyData = (variable: DataLike | undefined): boolean =>
  variable?.scope === 'input' || isCalibration(variable);

export const hasRange = (variable: DataLike): boolean => variable.minimum !== undefined || variable.maximum !== undefined;

/** A range that is checked at run time: constants and parameters are checked once, against their value. */
export const isRangeChecked = (variable: DataLike | undefined): boolean =>
  variable !== undefined && !isCalibration(variable) && hasRange(variable);

/** A NaN is outside every range. */
export const outOfRange = (value: number, variable: DataLike): boolean =>
  (variable.minimum !== undefined && !(value >= variable.minimum))
  || (variable.maximum !== undefined && !(value <= variable.maximum));

/** Inputs whose value is checked at the start of every wake-up. */
export const isCheckedInput = (variable: DataLike): boolean =>
  variable.scope === 'input' && (hasRange(variable) || variable.enumType !== undefined);

/** The chart can latch SM_ERR_RANGE. */
export const usesRangeErrors = (chart: { variables: Readonly<Record<string, DataLike>> }): boolean =>
  Object.values(chart.variables).some((variable) => isRangeChecked(variable) || isCheckedInput(variable));

export const usesDataFeatures = (chart: { variables: Readonly<Record<string, DataLike>>; enumTypes?: unknown }): boolean =>
  chart.enumTypes !== undefined
  || Object.values(chart.variables).some((variable) => variable.scope !== undefined || hasRange(variable));

export const cEnumTypeName = (typeName: string): string => limitCIdentifierLength(`SM_ENUM_${typeName}_t`);

export const cEnumLiteralName = (typeName: string, literal: string): string =>
  limitCIdentifierLength(`SM_ENUM_${typeName}_${literal}`);

/** The C lvalue of a variable. */
export const cVariableRef = (variable: { cName: string; scope?: VariableScope; local?: boolean }, instance = 'instance->'): string => {
  if (variable.local === true) return variable.cName;
  if (variable.scope === 'constant') return `SM_Constants.${variable.cName}`;
  if (variable.scope === 'parameter') return `SM_Parameters.${variable.cName}`;
  return `${instance}data.${variable.cName}`;
};

export type LiteralResolver = (typeName: string, literal: string) => number;

export const createLiteralResolver = (enumTypes: readonly EnumTypeDef[] | undefined): LiteralResolver =>
  (typeName, literal) => {
    const type = (enumTypes ?? []).find((item) => item.name === typeName);
    if (type === undefined) throw new ReferenceError(`unknown enumeration type '${typeName}' in ${typeName}.${literal}`);
    const found = type.literals.find((item) => item.name === literal);
    if (found === undefined) throw new ReferenceError(`enumeration ${typeName} has no literal '${literal}'`);
    return found.value;
  };

/** The value of `Type.Literal`, or undefined when the text names no literal. */
export const enumLiteralValue = (text: string, enumTypes: readonly EnumTypeDef[] | undefined): number | undefined => {
  const match = /^\s*([A-Za-z_]\w*)\s*\.\s*([A-Za-z_]\w*)\s*$/.exec(text);
  if (match === null) return undefined;
  return (enumTypes ?? []).find((item) => item.name === match[1])?.literals.find((item) => item.name === match[2])?.value;
};

export const enumLiteralName = (
  value: number | boolean, typeName: string, enumTypes: readonly EnumTypeDef[] | undefined,
): string | undefined => (enumTypes ?? []).find((item) => item.name === typeName)?.literals
  .find((item) => item.value === Number(value))?.name;

/** `Type.Literal` words replaced by a number, for scans that expect every other word to be a variable. */
export const withoutEnumLiterals = (text: string): string =>
  text.replace(/\b[A-Za-z_]\w*\s*\.\s*[A-Za-z_]\w*/g, ' 0 ');
