/** The Functions tab of the Variables sidebar: graphical functions and truth tables, their data, open and delete. */
import React, { useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import type { SMFunctionData, SMFunctionDef, SMFunctionLocal, VariableType } from '../../types/sm_types';
import {
  functionUse, newFunction, renameFunction, renameFunctionData, type FunctionChart,
} from '../../utils/stateMachine/smFunctionEdits';
import { FUNCTION_DATA_TYPES } from '../../utils/stateMachine/smFunctionValidator';
import { CAPTION, FIELD } from './VariableSettings';

/** A name field that applies a usable name as it is typed and returns to the last one on leaving. */
const NameField = ({ label, value, onRename, onStart }: {
  label: string; value: string; onRename: (name: string) => boolean; onStart: () => void;
}) => {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      aria-label={label}
      className={FIELD}
      value={draft ?? value}
      aria-invalid={draft !== null && draft !== value}
      onFocus={onStart}
      onChange={(event) => setDraft(onRename(event.target.value) ? null : event.target.value)}
      onBlur={() => setDraft(null)}
    />
  );
};

interface Props {
  chart: FunctionChart;
  onChange: (chart: FunctionChart) => void;
  /** Called before a change, so that it can be undone. */
  onBeforeChange: () => void;
  onRefuse: (message: string) => void;
  onOpen: (id: string) => void;
}

const REMOVE = 'shrink-0 w-5 text-[#666] hover:text-red-500';
const ADD = 'text-[10px] font-bold text-[#f97316] hover:underline';
const PRIMARY = 'h-7 px-2 rounded bg-[#f97316] text-[#0a0a0a] text-[10px] font-bold hover:bg-[#ea580c]';

const TypeSelect = ({ label, value, onChange }: { label: string; value: VariableType; onChange: (type: VariableType) => void }) => (
  <select aria-label={label} className={`${FIELD} !w-20 shrink-0`} value={value}
    onChange={(event) => onChange(event.target.value as VariableType)}>
    {FUNCTION_DATA_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
  </select>
);

export const FunctionsPanel = ({ chart, onChange, onBeforeChange, onRefuse, onOpen }: Props) => {
  const change = (next: FunctionChart): void => {
    onBeforeChange();
    onChange(next);
  };
  const replaced = (item: SMFunctionDef): FunctionChart => ({
    ...chart, functions: chart.functions.map((entry) => (entry.id === item.id ? item : entry)),
  });
  const update = (item: SMFunctionDef): void => change(replaced(item));
  const add = (kind: SMFunctionDef['kind']): void =>
    change({ ...chart, functions: [...chart.functions, newFunction(chart, kind, uuidv4)] });

  const renameData = (item: SMFunctionDef, from: string, to: string): boolean => {
    const next = renameFunctionData(item, from, to);
    if (next === null) return false;
    onChange(replaced(next));
    return true;
  };
  const nextName = (item: SMFunctionDef, base: string): string => {
    const taken = new Set([...item.inputs, item.output, ...(item.locals ?? [])].map((entry) => entry.name)
      .concat(chart.variables.map((variable) => variable.name), chart.functions.map((entry) => entry.name)));
    let serial = 1;
    while (taken.has(`${base}${serial}`)) serial += 1;
    return `${base}${serial}`;
  };
  const setLocals = (item: SMFunctionDef, locals: SMFunctionLocal[]): void => {
    const { locals: _old, ...rest } = item;
    update((locals.length > 0 ? { ...rest, locals } : rest) as SMFunctionDef);
  };

  const dataRow = (item: SMFunctionDef, entry: SMFunctionData, caption: string, key: number,
    onType: (type: VariableType) => void, onRemove?: () => void) => (
    <div key={key} className="flex gap-1 min-w-0">
      <div className="flex-1 min-w-0">
        <NameField label={`${caption} name`} value={entry.name} onStart={onBeforeChange}
          onRename={(name) => renameData(item, entry.name, name)} />
      </div>
      <TypeSelect label={`${caption} type`} value={entry.type} onChange={onType} />
      {onRemove
        ? <button type="button" aria-label={`Remove ${entry.name}`} className={REMOVE} onClick={onRemove}>×</button>
        : <span className="w-5 shrink-0" />}
    </div>
  );

  return (
    <div
      className="p-3 space-y-3 min-w-0">
      <div className="flex flex-wrap gap-1.5">
        <button type="button" className={PRIMARY} onClick={() => add('graphical')}>New graphical function</button>
        <button type="button" className={PRIMARY} onClick={() => add('truthTable')}>New truth table</button>
      </div>
      {chart.functions.map((item) => (
        <div key={item.id} className="border border-[#222] rounded p-2 space-y-1.5 min-w-0">
          <span className={CAPTION}>{item.kind === 'truthTable' ? 'Truth table' : 'Graphical function'}</span>
          <div className="flex gap-1 min-w-0">
            <NameField label="Function name" value={item.name} onStart={onBeforeChange}
              onRename={(name) => {
                const next = renameFunction(chart, item.id, name);
                if (next === null) return false;
                onChange(next);
                return true;
              }} />
            <button type="button" aria-label={`Delete ${item.name}`} className={REMOVE}
              onClick={() => {
                const use = functionUse(chart, item.name);
                if (use !== null) onRefuse(`Function ${item.name} is called by ${use}.`);
                else change({ ...chart, functions: chart.functions.filter((entry) => entry.id !== item.id) });
              }}>×</button>
          </div>
          <button type="button" className={ADD} onClick={() => onOpen(item.id)}>{`Open ${item.name}`}</button>

          <span className={CAPTION}>Inputs</span>
          {item.inputs.map((entry, index) => dataRow(item, entry, 'Input', index,
            (type) => update({ ...item, inputs: item.inputs.map((input, at) => (at === index ? { ...input, type } : input)) }),
            () => update({ ...item, inputs: item.inputs.filter((_, at) => at !== index) })))}
          <button type="button" className={ADD}
            onClick={() => update({ ...item, inputs: [...item.inputs, { name: nextName(item, 'u'), type: 'int32' }] })}>
            Add input
          </button>

          <span className={CAPTION}>Output</span>
          {dataRow(item, item.output, 'Output', 0, (type) => update({ ...item, output: { ...item.output, type } }))}

          <span className={CAPTION}>Local variables</span>
          {(item.locals ?? []).map((entry, index) => (
            <div key={index} className="space-y-1">
              {dataRow(item, entry, 'Local', 0,
                (type) => setLocals(item, item.locals!.map((local, at) => (at === index ? { ...local, type } : local))),
                () => setLocals(item, item.locals!.filter((_, at) => at !== index)))}
              <input aria-label={`Initial value of ${entry.name}`} className={FIELD} value={entry.initialValue}
                placeholder="Initial value" onFocus={onBeforeChange}
                onChange={(event) => onChange(replaced({
                  ...item,
                  locals: item.locals!.map((local, at) => (at === index ? { ...local, initialValue: event.target.value } : local)),
                }))} />
            </div>
          ))}
          <button type="button" className={ADD}
            onClick={() => setLocals(item, [...(item.locals ?? []), { name: nextName(item, 'v'), type: 'int32', initialValue: '0' }])}>
            Add local variable
          </button>
        </div>
      ))}
      {chart.functions.length === 0 && <p className="py-6 text-center opacity-30 text-[10px] font-bold uppercase tracking-widest">No Functions</p>}
    </div>
  );
};
