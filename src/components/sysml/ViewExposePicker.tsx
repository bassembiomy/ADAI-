import React, { useMemo, useState } from 'react';
import type { ExposeNode } from '../../engine/sysml/views';

export interface ViewExposePickerProps {
  /** The whole model as a containment tree (`buildExposeTree`). */
  tree: ExposeNode[];
  /** Ids exposed now. */
  selected: string[];
  onApply: (elementIds: string[]) => void;
  onCancel: () => void;
}

function matches(node: ExposeNode, needle: string): boolean {
  return node.label.toLowerCase().includes(needle) || node.metaclass.toLowerCase().includes(needle);
}

/** Ids of the nodes to show for `needle`: a match, its ancestors and its descendants. */
function visibleIds(tree: ExposeNode[], needle: string): Set<string> {
  const visible = new Set<string>();
  const addAll = (node: ExposeNode) => { visible.add(node.id); node.children.forEach(addAll); };
  const walk = (node: ExposeNode): boolean => {
    if (matches(node, needle)) { addAll(node); return true; }
    let any = false;
    for (const child of node.children) if (walk(child)) any = true;
    if (any) visible.add(node.id);
    return any;
  };
  tree.forEach(walk);
  return visible;
}

/** SysML 1.6 §7.3.2: pick, from the whole model, the elements (and diagrams) a View exposes. */
export const ViewExposePicker: React.FC<ViewExposePickerProps> = ({ tree, selected, onApply, onCancel }) => {
  const [filter, setFilter] = useState('');
  const [checked, setChecked] = useState<Set<string>>(() => new Set(selected));
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    const open = new Set(tree.map(node => node.id));
    const walkOpen = (node: ExposeNode) => { if (node.expanded) open.add(node.id); node.children.forEach(walkOpen); };
    tree.forEach(walkOpen);
    return open;
  });
  const needle = filter.trim().toLowerCase();
  const visible = useMemo(() => (needle ? visibleIds(tree, needle) : undefined), [tree, needle]);

  const toggle = (node: ExposeNode, on: boolean) => setChecked(previous => {
    const next = new Set(previous);
    for (const id of node.selectIds ?? [node.id]) { if (on) next.add(id); else next.delete(id); }
    return next;
  });
  const isChecked = (node: ExposeNode) => {
    const ids = node.selectIds ?? [node.id];
    return ids.length > 0 && ids.every(id => checked.has(id));
  };
  const toggleExpanded = (id: string) => setExpanded(previous => {
    const next = new Set(previous);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const shown: string[] = [];
  const render = (node: ExposeNode, depth: number): React.ReactNode => {
    if (visible && !visible.has(node.id)) return null;
    if (node.tickable !== false && !node.selectIds) shown.push(node.id);
    else if (node.selectIds) shown.push(...node.selectIds);
    const hasChildren = node.children.length > 0;
    const open = visible ? true : expanded.has(node.id);
    return (
      <li data-help-topic="reports-guide" key={node.id} role="treeitem" aria-expanded={hasChildren ? open : undefined} aria-selected={node.tickable === false ? undefined : isChecked(node)}>
        <div className="flex items-center gap-1 py-0.5" style={{ paddingLeft: depth * 14 }}>
          {hasChildren ? (
            <button
              type="button"
              aria-label={`${open ? 'Collapse' : 'Expand'} ${node.label}`}
              onClick={() => toggleExpanded(node.id)}
              className="w-4 text-[10px] text-[#888] hover:text-white"
            >{open ? '▾' : '▸'}</button>
          ) : <span className="w-4" />}
          {node.tickable === false ? (
            <span className="flex items-center gap-2">
              <span className="text-xs font-medium text-[#bbb]">{node.label}</span>
              <span className="text-[10px] text-[#777]">{node.metaclass}</span>
            </span>
          ) : (
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                aria-label={node.label}
                checked={isChecked(node)}
                onChange={event => toggle(node, event.target.checked)}
              />
              <span className="text-xs text-[#e0e0e0]">{node.label}</span>
              <span className="text-[10px] text-[#777]">{node.metaclass}</span>
            </label>
          )}
        </div>
        {hasChildren && open && <ul role="group">{node.children.map(child => render(child, depth + 1))}</ul>}
      </li>
    );
  };
  const rows = tree.map(node => render(node, 0));

  const button = 'px-2.5 py-1 rounded text-xs font-medium bg-[#1f1f1f] border border-[#333] text-[#e0e0e0] hover:bg-[#2a2a2a]';
  return (
    <div data-help-topic="reports-guide" className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/60">
      <div role="dialog" aria-modal="true" aria-label="Expose elements" className="flex flex-col w-[480px] max-w-[92vw] max-h-[80vh] bg-[#111] border border-[#333] rounded-md p-3 gap-2 text-[#e0e0e0]">
        <h3 className="text-sm font-semibold">Expose elements</h3>
        <p className="text-[11px] text-[#888]">Tick the model elements and diagrams this View shows. Anything an exposed element owns is shown with it.</p>
        <input
          type="text"
          placeholder="Filter elements"
          aria-label="Filter elements"
          value={filter}
          onChange={event => setFilter(event.target.value)}
          className="px-2 py-1 bg-[#0a0a0a] rounded border border-[#333] text-xs"
        />
        <div className="flex gap-2">
          <button type="button" className={button} onClick={() => setChecked(previous => new Set([...previous, ...shown]))}>Select all shown</button>
          <button type="button" className={button} onClick={() => setChecked(new Set())}>Clear</button>
          <span className="ml-auto text-[11px] text-[#888]" role="status">{checked.size} selected</span>
        </div>
        <ul role="tree" aria-label="Model elements" className="flex-1 overflow-y-auto border border-[#222] rounded p-1 min-h-[160px]">
          {rows}
          {shown.length === 0 && <li className="text-xs italic text-[#888] p-2">No element matches.</li>}
        </ul>
        <div className="flex justify-end gap-2">
          <button type="button" className={button} onClick={onCancel}>Cancel</button>
          <button type="button" className={`${button} !bg-[#f97316] !text-black`} onClick={() => onApply([...checked])}>Apply</button>
        </div>
      </div>
    </div>
  );
};
