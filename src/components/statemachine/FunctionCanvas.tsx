/**
 * Editor of one graphical function: connective junctions and transitions with a guard, a condition action and an
 * execution order. The function starts at the start junction; it has no states and no transition actions.
 */
import React, { useRef, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import type { GraphicalFunctionDef, JunctionData, TransitionData } from '../../types/sm_types';

interface Props {
  item: GraphicalFunctionDef;
  onChange: (item: GraphicalFunctionDef) => void;
  /** Called before a change, so that it can be undone. */
  onBeforeChange: () => void;
}

const INPUT = 'w-full min-w-0 h-7 px-2 rounded border border-[var(--border-default)] bg-[var(--surface-canvas)] text-xs font-mono text-[var(--text-primary)] outline-none';
const BUTTON = 'h-7 px-3 rounded border border-[var(--border-default)] bg-[var(--surface-raised)] text-[11px] font-bold text-[var(--text-primary)] disabled:opacity-40';
const LABEL = 'block text-[10px] font-bold uppercase text-[var(--text-muted)]';
const R = 10;

/** The curve of a transition and the point its label hangs on. `bend` separates transitions of the same pair. */
const route = (from: JunctionData, to: JunctionData, bend: number): { path: string; x: number; y: number } => {
  if (from.id === to.id) {
    const reach = 46 + bend * 18;
    return {
      path: `M ${from.x - 6} ${from.y - R} C ${from.x - reach} ${from.y - reach}, ${from.x + reach} ${from.y - reach}, ${from.x + 6} ${from.y - R}`,
      x: from.x, y: from.y - reach * 0.75 - 6,
    };
  }
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy) || 1;
  const offset = 14 + bend * 34;
  const cx = (from.x + to.x) / 2 - (dy / length) * offset;
  const cy = (from.y + to.y) / 2 + (dx / length) * offset;
  const endLength = Math.hypot(to.x - cx, to.y - cy) || 1;
  const ex = to.x - ((to.x - cx) / endLength) * R;
  const ey = to.y - ((to.y - cy) / endLength) * R;
  return { path: `M ${from.x} ${from.y} Q ${cx} ${cy} ${ex} ${ey}`, x: (from.x + 2 * cx + to.x) / 4, y: (from.y + 2 * cy + to.y) / 4 };
};

export const FunctionCanvas = ({ item, onChange, onBeforeChange }: Props) => {
  const [selected, setSelected] = useState<string | null>(null);
  /** null: not connecting; '' waits for the source; otherwise the source junction. */
  const [connecting, setConnecting] = useState<string | null>(null);
  const drag = useRef<{ id: string; dx: number; dy: number; moved: boolean } | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const junction = item.junctions.find((entry) => entry.id === selected);
  const transition = item.transitions.find((entry) => entry.id === selected);
  const change = (next: GraphicalFunctionDef): void => {
    onBeforeChange();
    onChange(next);
  };
  const point = (event: React.MouseEvent): { x: number; y: number } => {
    const rect = svg.current!.getBoundingClientRect();
    // The app zooms with CSS: screen pixels are not canvas units.
    return { x: (event.clientX - rect.left) * (width / (rect.width || width)), y: (event.clientY - rect.top) * (height / (rect.height || height)) };
  };
  const addJunction = (): void => {
    const count = item.junctions.length;
    const added: JunctionData = {
      id: uuidv4(), x: 120 + (count % 5) * 110, y: 120 + Math.floor(count / 5) * 110, name: `J${count + 1}`,
      color: '#f97316', parentId: null, type: 'junction',
    };
    change({ ...item, junctions: [...item.junctions, added] });
    setSelected(added.id);
  };
  const connect = (sourceId: string, targetId: string): void => {
    const order = 1 + Math.max(0, ...item.transitions.filter((entry) => entry.sourceId === sourceId).map((entry) => entry.order));
    const added: TransitionData = {
      id: uuidv4(), sourceId, targetId, condition: '', action: '', afterTicks: null, type: 'condition',
      hasControlPoint: false, order,
    };
    change({ ...item, transitions: [...item.transitions, added] });
    setSelected(added.id);
  };
  const remove = (): void => {
    change({
      ...item,
      junctions: item.junctions.filter((entry) => entry.id !== selected),
      transitions: item.transitions.filter((entry) => entry.id !== selected && entry.sourceId !== selected && entry.targetId !== selected),
    });
    setSelected(null);
  };
  const setStart = (): void => change({
    ...item,
    junctions: item.junctions.map((entry) => {
      const { autostart: _old, ...rest } = entry;
      return entry.id === selected ? { ...rest, autostart: true } : rest;
    }),
  });
  const setTransition = (part: Partial<TransitionData>): void => onChange({
    ...item,
    transitions: item.transitions.map((entry) => {
      if (entry.id !== selected) return entry;
      const next = { ...entry, ...part };
      if (next.conditionAction === '') delete next.conditionAction;
      return next;
    }),
  });
  const pick = (id: string): void => {
    if (connecting === null) {
      setSelected(id);
      return;
    }
    if (connecting === '') {
      setConnecting(id);
      return;
    }
    connect(connecting, id);
    setConnecting(null);
  };
  const byId = new Map(item.junctions.map((entry) => [entry.id, entry]));
  const width = Math.max(640, ...item.junctions.map((entry) => entry.x + 120));
  const height = Math.max(420, ...item.junctions.map((entry) => entry.y + 120));

  return (
    <div data-help-topic="sm-functions" data-testid="function-canvas"
      className="h-full w-full flex flex-col bg-[var(--surface-panel)] text-[var(--text-primary)]"
      onKeyDown={(event) => {
        const typing = event.target instanceof HTMLInputElement;
        if (!typing && (event.key === 'Delete' || event.key === 'Backspace') && selected !== null) {
          event.preventDefault();
          remove();
        }
      }}>
      <div className="flex flex-wrap items-center gap-2 p-2 border-b border-[var(--border-default)]">
        <h2 className="text-sm font-bold mr-2">{`Function ${item.name}`}</h2>
        <button type="button" className={BUTTON} onClick={addJunction}>Add junction</button>
        <button type="button" className={BUTTON} aria-pressed={connecting !== null}
          onClick={() => setConnecting((value) => (value === null ? '' : null))}>Connect</button>
        <button type="button" className={BUTTON} disabled={junction === undefined} onClick={setStart}>Start junction</button>
        <button type="button" className={BUTTON} disabled={selected === null} onClick={remove}>Delete selected</button>
        <span className="text-[11px] text-[var(--text-muted)]">
          {connecting === null ? '' : connecting === '' ? 'Click the source junction.' : 'Click the target junction.'}
        </span>
      </div>
      {transition && (
        <div className="grid grid-cols-[2fr_2fr_5rem] gap-2 p-2 border-b border-[var(--border-default)]">
          <label className={LABEL}>Condition
            <input className={INPUT} value={transition.condition} onFocus={onBeforeChange}
              onChange={(event) => setTransition({ condition: event.target.value })} />
          </label>
          <label className={LABEL}>Condition action
            <input className={INPUT} value={transition.conditionAction ?? ''} onFocus={onBeforeChange}
              onChange={(event) => setTransition({ conditionAction: event.target.value })} />
          </label>
          <label className={LABEL}>Order
            <input className={INPUT} type="number" min={1} value={transition.order} onFocus={onBeforeChange}
              onChange={(event) => {
                const order = Number(event.target.value);
                if (Number.isInteger(order) && order > 0) setTransition({ order });
              }} />
          </label>
        </div>
      )}
      <div className="flex-1 overflow-auto">
        <svg ref={svg} width={width} height={height} role="group" aria-label={`Flow chart of ${item.name}`}
          onMouseDown={() => setSelected(null)}
          onMouseMove={(event) => {
            const moving = drag.current;
            if (moving === null) return;
            if (event.buttons === 0) {
              drag.current = null;
              return;
            }
            const at = point(event);
            if (!moving.moved) onBeforeChange();
            moving.moved = true;
            onChange({
              ...item,
              junctions: item.junctions.map((entry) => (entry.id === moving.id
                ? { ...entry, x: Math.max(R, Math.round(at.x - moving.dx)), y: Math.max(R, Math.round(at.y - moving.dy)) }
                : entry)),
            });
          }}
          onMouseUp={() => { drag.current = null; }}>
          <defs>
            <marker id="function-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--text-muted)" />
            </marker>
          </defs>
          {item.transitions.map((entry, index) => {
            const from = byId.get(entry.sourceId);
            const to = byId.get(entry.targetId);
            if (!from || !to) return null;
            const bend = item.transitions.slice(0, index)
              .filter((other) => other.sourceId === entry.sourceId && other.targetId === entry.targetId).length;
            const curve = route(from, to, bend);
            const text = `${entry.order}:${entry.condition ? ` [${entry.condition}]` : ''}${entry.conditionAction ? ` {${entry.conditionAction}}` : ''}`;
            const colour = entry.id === selected ? '#f97316' : 'var(--text-muted)';
            return (
              <g key={entry.id} role="button" tabIndex={0} aria-label={`Transition ${text}`} className="cursor-pointer"
                onMouseDown={(event) => { event.stopPropagation(); setSelected(entry.id); }}
                onFocus={() => setSelected(entry.id)}>
                <path d={curve.path} fill="none" stroke="transparent" strokeWidth={12} />
                <path d={curve.path} fill="none" stroke={colour} strokeWidth={1.5} markerEnd="url(#function-arrow)" />
                <text x={curve.x} y={curve.y - 4} textAnchor="middle" fontSize={11} fill="var(--text-primary)">{text}</text>
              </g>
            );
          })}
          {item.junctions.map((entry) => (
            <g key={entry.id} role="button" tabIndex={0} className="cursor-pointer"
              aria-label={`Junction ${entry.name}${entry.autostart ? ' (start)' : ''}`}
              onMouseDown={(event) => {
                event.stopPropagation();
                event.preventDefault();
                (event.currentTarget as SVGGElement).focus();
                const at = point(event);
                if (connecting === null) drag.current = { id: entry.id, dx: at.x - entry.x, dy: at.y - entry.y, moved: false };
                pick(entry.id);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); pick(entry.id); }
              }}>
              {entry.autostart && (
                <>
                  <circle cx={entry.x - 42} cy={entry.y} r={4} fill="var(--text-primary)" />
                  <path d={`M ${entry.x - 42} ${entry.y} L ${entry.x - R} ${entry.y}`} stroke="var(--text-muted)" strokeWidth={1.5} markerEnd="url(#function-arrow)" />
                </>
              )}
              <circle cx={entry.x} cy={entry.y} r={R} fill="var(--surface-raised)"
                stroke={entry.id === selected || entry.id === connecting ? '#f97316' : 'var(--text-primary)'} strokeWidth={2} />
              <text x={entry.x} y={entry.y + R + 13} textAnchor="middle" fontSize={11} fill="var(--text-muted)">{entry.name}</text>
            </g>
          ))}
        </svg>
      </div>
    </div>
  );
};
