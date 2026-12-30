/** The Types tab of the Variables sidebar: enumeration types of the chart and their literals. */
import React, { useState } from 'react';
import {
  enumUse, newEnumLiteral, newEnumType, renameEnumLiteral, renameEnumType, type EnumChart,
} from '../../utils/stateMachine/smDataEdits';
import { CAPTION, FIELD, NumberField } from './VariableSettings';

/** A name field that applies a usable name as it is typed and returns to the last one on leaving. */
const NameField = ({ label, value, onRename, onStart }: {
  label: string; value: string; onRename: (name: string) => boolean; onStart: () => void;
}) => {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input data-help-topic="sm-data"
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
  chart: EnumChart;
  onChange: (chart: EnumChart) => void;
  /** Called before a change, so that it can be undone. */
  onBeforeChange: () => void;
  onRefuse: (message: string) => void;
}

const REMOVE = 'shrink-0 w-5 text-[#666] hover:text-red-500';

export const EnumTypesPanel = ({ chart, onChange, onBeforeChange, onRefuse }: Props) => {
  const types = chart.enumTypes;
  const change = (next: EnumChart): void => {
    onBeforeChange();
    onChange(next);
  };
  const setType = (index: number, literals: EnumChart['enumTypes'][number]['literals']): EnumChart => ({
    ...chart, enumTypes: types.map((type, at) => (at === index ? { ...type, literals } : type)),
  });
  const rename = (next: EnumChart | null): boolean => {
    if (next === null) return false;
    onChange(next);
    return true;
  };
  return (
    <div data-help-topic="sm-data" className="p-3 space-y-3 min-w-0">
      <button type="button" onClick={() => change({ ...chart, enumTypes: [...types, newEnumType(types)] })}
        className="h-7 px-3 rounded bg-[#f97316] text-[#0a0a0a] text-[10px] font-bold hover:bg-[#ea580c]">
        Add type
      </button>
      {types.map((type, typeIndex) => (
        <div key={typeIndex} className="border border-[#222] rounded p-2 space-y-1.5 min-w-0">
          <div className="flex gap-1 min-w-0">
            <NameField label="Type name" value={type.name} onStart={onBeforeChange}
              onRename={(name) => rename(renameEnumType(chart, typeIndex, name))} />
            <button type="button" aria-label={`Remove enumeration ${type.name}`} className={REMOVE}
              onClick={() => {
                const use = enumUse(chart, type.name);
                if (use !== null) onRefuse(`Enumeration ${type.name} is used by ${use}.`);
                else change({ ...chart, enumTypes: types.filter((_, at) => at !== typeIndex) });
              }}>×</button>
          </div>
          <div className="flex gap-1 min-w-0" aria-hidden="true">
            <span className={`${CAPTION} flex-1`}>Literal</span>
            <span className={`${CAPTION} w-14`}>Value</span>
            <span className="w-5" />
          </div>
          {type.literals.map((literal, literalIndex) => (
            <div key={literalIndex} className="flex gap-1 min-w-0">
              <div className="flex-1 min-w-0">
                <NameField label="Literal name" value={literal.name} onStart={onBeforeChange}
                  onRename={(name) => rename(renameEnumLiteral(chart, typeIndex, literalIndex, name))} />
              </div>
              <div className="w-14 shrink-0">
                <NumberField label="Literal value" integer value={literal.value}
                  onCommit={(value) => {
                    if (value === undefined) return;
                    change(setType(typeIndex, type.literals.map((item, at) => (at === literalIndex ? { ...item, value } : item))));
                  }} />
              </div>
              <button type="button" aria-label={`Remove ${type.name}.${literal.name}`} className={REMOVE}
                onClick={() => {
                  const use = enumUse(chart, type.name, literal.name);
                  if (use !== null) onRefuse(`${type.name}.${literal.name} is used by ${use}.`);
                  else change(setType(typeIndex, type.literals.filter((_, at) => at !== literalIndex)));
                }}>×</button>
            </div>
          ))}
          <button type="button" onClick={() => change(setType(typeIndex, [...type.literals, newEnumLiteral(type)]))}
            className="text-[10px] font-bold text-[#f97316] hover:underline">
            Add literal
          </button>
        </div>
      ))}
      {types.length === 0 && <p className="py-6 text-center opacity-30 text-[10px] font-bold uppercase tracking-widest">No Types</p>}
    </div>
  );
};
