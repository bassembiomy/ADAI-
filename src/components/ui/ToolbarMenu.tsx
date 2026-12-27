import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

interface ToolbarMenuProps {
  label: string;
  children: React.ReactNode;
  /** Only one menu is open at a time: the open menu's id is broadcast on this event. */
  testId?: string;
}

const OPEN_EVENT = 'adia-toolbar-menu-open';
const PANEL_MARGIN = 4;

/**
 * Small in-house dropdown for the app header. The panel is portaled to document.body with fixed positioning (the
 * header clips overflow) and kept inside the viewport. Clicking a button inside it, Escape or an outside click closes it.
 */
export const ToolbarMenu: React.FC<ToolbarMenuProps> = ({ label, children, testId }) => {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const idRef = useRef(`tbm-${Math.random().toString(36).slice(2)}`);

  const close = useCallback(() => setOpen(false), []);

  useLayoutEffect(() => {
    if (!open || !triggerRef.current || !panelRef.current) return;
    const t = triggerRef.current.getBoundingClientRect();
    const p = panelRef.current.getBoundingClientRect();
    let left = t.left;
    if (left + p.width > window.innerWidth - PANEL_MARGIN) left = t.right - p.width;
    left = Math.max(PANEL_MARGIN, Math.min(left, window.innerWidth - p.width - PANEL_MARGIN));
    setPos({ top: t.bottom + PANEL_MARGIN, left });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    const onDown = (e: MouseEvent) => {
      const n = e.target as Node;
      if (panelRef.current?.contains(n) || triggerRef.current?.contains(n)) return;
      close();
    };
    const onOther = (e: Event) => { if ((e as CustomEvent).detail !== idRef.current) close(); };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    window.addEventListener(OPEN_EVENT, onOther);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener(OPEN_EVENT, onOther);
      window.removeEventListener('resize', close);
    };
  }, [open, close]);

  const toggle = () => {
    if (!open) window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: idRef.current }));
    setOpen(o => !o);
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        data-help-feature="app-toolbar-menu"
        data-help-source="src/components/ui/ToolbarMenu.tsx"
        data-testid={testId}
        onClick={toggle}
        className="ui-control ui-focus-ring h-7 px-2.5 flex items-center gap-1 text-xs font-semibold rounded-md border border-[var(--border-default)] whitespace-nowrap cursor-pointer text-[var(--text-secondary)] hover:text-[#f97316]"
      >
        {label}<span aria-hidden="true" className="text-[9px]">▾</span>
      </button>
      {open && createPortal(
        <div
          ref={panelRef}
          role="menu"
          data-help-feature="app-toolbar-menu"
          data-help-source="src/components/ui/ToolbarMenu.tsx"
          style={{ position: 'fixed', top: pos.top, left: pos.left, zIndex: 10000 }}
          className="flex flex-col items-stretch gap-0.5 p-1 min-w-[11rem] rounded-lg border border-[var(--border-default)] bg-[var(--surface-panel)] shadow-xl [&>button]:justify-start"
          onClick={(e) => { if ((e.target as HTMLElement).closest('button')) close(); }}
        >
          {children}
        </div>,
        document.body,
      )}
    </>
  );
};

export default ToolbarMenu;
