/**
 * Editor of one truth table: condition rows against decision columns. The cells are a keyboard grid (T, F, - and the
 * arrow keys); the status line says whether every combination has a decision.
 */
import React, { useRef } from 'react';
import type { TruthTableDef } from '../../types/sm_types';
import { truthTableCsv, truthTableStatus } from '../../utils/stateMachine/smFunctionEdits';
import { checkTruthTable, MAX_CONDITIONS } from '../../utils/stateMachine/smTruthTable';

type Entry = 'T' | 'F' | '-';

interface Props {
  table: TruthTableDef;
  onChange: (table: TruthTableDef) => void;
  /** Called before a change, so that it can be undone. */
  onBeforeChange: () => void;
}

const INPUT = 'w-full min-w-0 h-7 px-2 rounded border border-[var(--border-default)] bg-[var(--surface-canvas)] text-xs font-mono text-[var(--text-primary)] outline-none';
const BUTTON = 'h-7 px-3 rounded border border-[var(--border-default)] bg-[var(--surface-raised)] text-[11px] font-bold text-[var(--text-primary)]';
const HEAD = 'px-2 py-1 text-left text-[10px] font-bold uppercase text-[var(--text-muted)]';
const CELL = 'border border-[var(--border-default)] p-1 align-top';
const NEXT: Record<Entry, Entry> = { T: 'F', F: '-', '-': 'T' };
const KEYS: Record<string, Entry> = { t: 'T', T: 'T', f: 'F', F: 'F', '-': '-' };

export const TruthTableEditor = ({ table, onChange, onBeforeChange }: Props) => {
  const cells = useRef(new Map<string, HTMLButtonElement>());
  const change = (next: TruthTableDef): void => {
    onBeforeChange();
    onChange(next);
  };
  const { conditions, decisions } = table;
  const setEntry = (decision: number, condition: number, value: Entry): void => {
    if (decisions[decision].entries[condition] === value) return;
    change({
      ...table,
      decisions: decisions.map((item, at) => (at === decision
        ? { ...item, entries: conditions.map((_, row) => (row === condition ? value : item.entries[row] ?? '-')) }
        : item)),
    });
  };
  const onCellKey = (event: React.KeyboardEvent, decision: number, condition: number): void => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
    };
    if (moves[event.key]) {
      event.preventDefault();
      cells.current.get(`${decision + moves[event.key][0]}:${condition + moves[event.key][1]}`)?.focus();
    } else if (KEYS[event.key]) {
      event.preventDefault();
      setEntry(decision, condition, KEYS[event.key]);
    }
  };
  const exportCsv = (): void => {
    const url = URL.createObjectURL(new Blob([truthTableCsv(table)], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${table.name}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div data-help-topic="sm-functions" data-testid="truth-table-editor"
      className="h-full w-full overflow-auto p-4 space-y-3 bg-[var(--surface-panel)] text-[var(--text-primary)]">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-bold mr-2">{`Truth table ${table.name}`}</h2>
        <button type="button" className={BUTTON} disabled={conditions.length >= MAX_CONDITIONS}
          onClick={() => change({
            ...table,
            conditions: [...conditions, { expression: '' }],
            decisions: decisions.map((item) => ({ ...item, entries: [...item.entries, '-' as const] })),
          })}>Add condition</button>
        <button type="button" className={BUTTON}
          onClick={() => change({
            ...table, decisions: [...decisions, { entries: conditions.map(() => 'T' as const), action: '' }],
          })}>Add decision</button>
        <button type="button" className={BUTTON} onClick={exportCsv}>Export CSV</button>
      </div>
      <p role="status" className="text-xs font-bold">{truthTableStatus(checkTruthTable(table))}</p>
      <table className="border-collapse">
        <thead>
          <tr>
            <th className={HEAD}>Condition</th>
            {decisions.map((_, decision) => (
              <th key={decision} className={`${HEAD} min-w-[7rem]`}>
                {`D${decision + 1} `}
                <button type="button" aria-label={`Remove decision ${decision + 1}`} className="hover:text-red-500"
                  onClick={() => change({ ...table, decisions: decisions.filter((_item, at) => at !== decision) })}>×</button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {conditions.map((condition, row) => (
            <tr key={row}>
              <td className={`${CELL} min-w-[11rem]`}>
                <div className="flex items-center gap-1">
                  <input aria-label={`Condition ${row + 1}`} className={INPUT} value={condition.expression}
                    onFocus={onBeforeChange}
                    onChange={(event) => onChange({
                      ...table,
                      conditions: conditions.map((item, at) => (at === row ? { ...item, expression: event.target.value } : item)),
                    })} />
                  {conditions.length > 1 && (
                    <button type="button" aria-label={`Remove condition ${row + 1}`} className="w-5 hover:text-red-500"
                      onClick={() => change({
                        ...table,
                        conditions: conditions.filter((_, at) => at !== row),
                        decisions: decisions.map((item) => ({ ...item, entries: item.entries.filter((_, at) => at !== row) })),
                      })}>×</button>
                  )}
                </div>
              </td>
              {decisions.map((decision, column) => (
                <td key={column} className={`${CELL} text-center`}>
                  <button type="button" aria-label={`Decision ${column + 1} of condition ${row + 1}`}
                    ref={(element) => {
                      if (element) cells.current.set(`${column}:${row}`, element);
                      else cells.current.delete(`${column}:${row}`);
                    }}
                    className="w-full h-7 rounded font-mono text-sm font-bold focus:ring-2 focus:ring-[#f97316] outline-none"
                    onClick={() => setEntry(column, row, NEXT[decision.entries[row] ?? '-'])}
                    onKeyDown={(event) => onCellKey(event, column, row)}>
                    {decision.entries[row] ?? '-'}
                  </button>
                </td>
              ))}
            </tr>
          ))}
          <tr>
            <th className={HEAD}>Action</th>
            {decisions.map((decision, column) => (
              <td key={column} className={CELL}>
                <input aria-label={`Action of decision ${column + 1}`} className={INPUT} value={decision.action}
                  placeholder={`${table.output.name} = ...;`} onFocus={onBeforeChange}
                  onChange={(event) => onChange({
                    ...table,
                    decisions: decisions.map((item, at) => (at === column ? { ...item, action: event.target.value } : item)),
                  })} />
              </td>
            ))}
          </tr>
        </tbody>
      </table>
    </div>
  );
};
