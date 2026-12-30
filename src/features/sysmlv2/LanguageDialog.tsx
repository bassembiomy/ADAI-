/** Asks which SysML version a project is modelled in. Escape, or working outside the dialog, takes the fallback. */
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ModelingLanguage } from './project/types';

export interface LanguageDialogProps {
  onChoose(language: ModelingLanguage, remember: boolean): void;
  /** Taken on Escape or a click outside: v1 at startup, the current language when asked again. */
  fallback?: ModelingLanguage;
}

const CHOICES: { language: ModelingLanguage; testId: string; title: string; text: string }[] = [
  { language: 'sysml-v1', testId: 'choose-sysml-v1', title: 'SysML v1.6', text: 'Block, internal block, requirement and behaviour diagrams (default).' },
  { language: 'sysml-v2', testId: 'choose-sysml-v2', title: 'SysML v2', text: 'OMG textual and graphical modeling with KerML libraries.' },
];

export const LanguageDialog: React.FC<LanguageDialogProps> = ({ onChoose, fallback = 'sysml-v1' }) => {
  const [remember, setRemember] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  const choose = useRef(onChoose);
  choose.current = onChoose;
  const fallbackRef = useRef(fallback);
  fallbackRef.current = fallback;

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    card.current?.querySelector('button')?.focus();
    // The rest of the app is not blocked: using it keeps the default language.
    const outside = (event: Event) => {
      if (card.current && !card.current.contains(event.target as Node)) choose.current(fallbackRef.current, false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      choose.current(fallbackRef.current, false);
    };
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('keydown', escape, true);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('keydown', escape, true);
      previous?.focus?.();
    };
  }, []);

  const trap = (event: React.KeyboardEvent) => {
    event.stopPropagation();
    if (event.key !== 'Tab' || !card.current) return;
    const items = Array.from(card.current.querySelectorAll<HTMLElement>('button, input'));
    const index = items.indexOf(document.activeElement as HTMLElement);
    const next = event.shiftKey ? (index <= 0 ? items.length - 1 : index - 1) : (index + 1) % items.length;
    event.preventDefault();
    items[next]?.focus();
  };

  return createPortal(
    <div data-help-topic="getting-started" className="fixed inset-0 z-[60] flex items-center justify-center pointer-events-none">
      <div aria-hidden="true" className="absolute inset-0 bg-[var(--surface-canvas)] opacity-70" />
      <div
        ref={card}
        role="dialog"
        aria-modal="true"
        aria-labelledby="modeling-language-title"
        data-testid="modeling-language-dialog"
        onKeyDown={trap}
        className="relative pointer-events-auto w-[420px] max-w-[92vw] rounded-lg border border-[var(--border-default)] bg-[var(--surface-panel)] text-[var(--text-primary)] shadow-2xl p-5 space-y-3"
      >
        <h2 id="modeling-language-title" className="text-base font-bold">Choose the modeling language</h2>
        {CHOICES.map(choice => (
          <button
            key={choice.language}
            type="button"
            data-testid={choice.testId}
            data-help-feature="app-asset-create-tab"
            data-help-source="src/App.tsx"
            onClick={() => onChoose(choice.language, remember)}
            className="ui-focus-ring w-full text-left rounded-md border border-[var(--border-default)] bg-[var(--surface-raised)] px-4 py-3 hover:border-[#f97316] cursor-pointer"
          >
            <span className="block text-sm font-bold">{choice.title}</span>
            <span className="block text-xs text-[var(--text-muted)]">{choice.text}</span>
          </button>
        ))}
        <label className="flex items-center gap-2 text-xs text-[var(--text-muted)] cursor-pointer">
          <input
            type="checkbox"
            checked={remember}
            onChange={event => setRemember(event.target.checked)}
            data-help-feature="app-asset-create-tab"
            data-help-source="src/App.tsx"
          />
          Remember my choice
        </label>
        <p className="text-xs text-[var(--text-muted)]">
          Escape or a click outside keeps {CHOICES.find(choice => choice.language === fallback)?.title}. While the project is
          empty and unsaved you can ask again: Create/Open Workspace Asset File, New ADIA Project.
        </p>
      </div>
    </div>,
    document.body,
  );
};
