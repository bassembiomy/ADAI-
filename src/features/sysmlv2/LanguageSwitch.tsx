/** Toolbar switch between the SysML v1.6 and SysML v2 interfaces of the open project. Same size in every project. */
import React from 'react';
import type { ModelingLanguage } from './project/types';

const CHOICES: { language: ModelingLanguage; label: string; title: string }[] = [
  { language: 'sysml-v1', label: 'v1.6', title: 'Show the SysML v1.6 interface' },
  { language: 'sysml-v2', label: 'v2', title: 'Show the SysML v2 interface' },
];

export const LanguageSwitch: React.FC<{ language: ModelingLanguage; onSwitch(language: ModelingLanguage): void }> = ({ language, onSwitch }) => (
  <div role="group" aria-label="SysML interface" className="h-7 shrink-0 flex items-center gap-1 rounded-md border border-[var(--border-default)] pl-2 pr-0.5 text-xs">
    <span className="text-[var(--text-muted)] whitespace-nowrap">SysML</span>
    {CHOICES.map(choice => (
      <button
        key={choice.language}
        type="button"
        data-testid={`switch-${choice.language}`}
        data-help-feature="app-language-switch"
        data-help-source="src/App.tsx"
        aria-pressed={language === choice.language}
        title={choice.title}
        onClick={() => onSwitch(choice.language)}
        className={`ui-focus-ring h-6 w-10 rounded font-semibold cursor-pointer ${language === choice.language
          ? 'bg-orange-500/20 text-orange-500'
          : 'text-[var(--text-secondary)] hover:text-[#f97316] hover:bg-[var(--surface-raised)]'}`}
      >
        {choice.label}
      </button>
    ))}
  </div>
);
