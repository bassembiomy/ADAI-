/**
 * The chart data and chart functions as readable text, for the SysML v2 documentation and the system report. Only a
 * chart that uses data settings newer than a plain name, type and initial value, or has functions, lists them.
 */
import type { EnumTypeDef, SMFunctionData, SMFunctionDef, VariableDef, VariableType } from '../../types/sm_types';
import { fixdtText, fractionOf } from './smFixedPoint';

export interface ChartData {
  variables?: readonly VariableDef[];
  enumTypes?: readonly EnumTypeDef[];
  functions?: readonly SMFunctionDef[];
}

/** A variable has a setting beyond name, type and initial value. */
const hasSettings = (item: VariableDef): boolean => item.scope !== undefined || item.minimum !== undefined
  || item.maximum !== undefined || Boolean(item.unit) || Boolean(item.description) || item.enumType !== undefined
  || item.size !== undefined || fractionOf(item) !== 0;

export const usesDataSettings = (chart: ChartData): boolean =>
  (chart.variables ?? []).some(hasSettings) || (chart.enumTypes?.length ?? 0) > 0;

const typeText = (type: VariableType, data: { fractionLength?: number; enumType?: string }): string =>
  data.enumType ?? (fractionOf(data) === 0 ? type : fixdtText(type, fractionOf(data)));

export const dataType = (item: VariableDef): string => typeText(item.type, item);

export const dataName = (item: VariableDef): string =>
  `${item.name}${(item.size ?? []).map((extent) => `[${extent}]`).join('')}`;

export const dataRange = (item: VariableDef): string => (item.minimum === undefined && item.maximum === undefined ? ''
  : item.minimum === undefined ? `<= ${item.maximum}`
    : item.maximum === undefined ? `>= ${item.minimum}` : `${item.minimum} .. ${item.maximum}`);

/** `input double u = 0, range 0 .. 100, unit degC: description` */
export const dataLine = (item: VariableDef): string => {
  const range = dataRange(item);
  return `${item.scope ?? 'local'} ${dataType(item)} ${dataName(item)} = ${item.initialValue}`
    + `${range ? `, range ${range}` : ''}${item.unit ? `, unit ${item.unit}` : ''}`
    + `${item.description ? `: ${item.description}` : ''}`;
};

export const enumLine = (type: EnumTypeDef): string =>
  `${type.name}: ${type.literals.map((literal) => `${literal.name} = ${literal.value}`).join(', ')}`;

const argument = (data: SMFunctionData): string => `${typeText(data.type, data)} ${data.name}`;

export const functionSignature = (item: SMFunctionDef): string =>
  `${item.kind === 'truthTable' ? 'truth table ' : 'function '}${typeText(item.output.type, item.output)} ${item.name}(${item.inputs.map(argument).join(', ')})`;

/** What the function does, one line each: locals, then the segments of the flow chart or the table. */
export const functionBody = (item: SMFunctionDef): string[] => {
  const lines = [`result: ${item.output.name}`];
  for (const local of item.locals ?? []) lines.push(`local ${argument(local)} = ${local.initialValue}`);
  if (item.kind === 'truthTable') {
    item.conditions.forEach((condition, at) => lines.push(
      `C${at + 1}: ${condition.expression}${condition.description ? ` (${condition.description})` : ''}`));
    item.decisions.forEach((decision, at) => {
      const when = decision.entries.map((entry, row) => (entry === '-' ? '' : `${entry === 'T' ? '' : 'not '}C${row + 1}`))
        .filter(Boolean).join(' and ') || 'otherwise';
      lines.push(`D${at + 1}: ${when} -> ${decision.action}${decision.description ? ` (${decision.description})` : ''}`);
    });
    return lines;
  }
  const names = new Map(item.junctions.map((junction, at) => [junction.id,
    junction.autostart ? 'start' : junction.name || `junction${at + 1}`]));
  const order = new Map(item.junctions.map((junction, at) => [junction.id, junction.autostart ? -1 : at]));
  for (const segment of [...item.transitions].sort((a, b) =>
    (order.get(a.sourceId) ?? 0) - (order.get(b.sourceId) ?? 0) || a.order - b.order)) {
    const label = [segment.condition && `[${segment.condition}]`, segment.conditionAction && `{${segment.conditionAction}}`,
      segment.action && `/ ${segment.action}`].filter(Boolean).join(' ');
    lines.push(`${names.get(segment.sourceId) ?? '?'} -> ${names.get(segment.targetId) ?? '?'}${label ? `: ${label}` : ''}`);
  }
  return lines;
};
