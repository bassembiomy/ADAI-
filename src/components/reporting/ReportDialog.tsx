import React, { useState } from 'react';
import { Button, Input, Label } from '../ui/EngineeringPrimitives';

export type ReportScope = 'full' | 'requirements';

const SCOPES: { value: ReportScope; label: string; hint: string }[] = [
  { value: 'full', label: 'Full report', hint: 'All chapters: packages, requirements, use cases, structure, parametrics, behaviour and traceability.' },
  { value: 'requirements', label: 'Requirements report', hint: 'Requirements with text, priority and assignee, grouped by block with a parent / child view, attachments and traceability.' },
];

export const ReportDialog = ({
  onClose,
  onGenerate
}: {
  onClose: () => void;
  onGenerate: (projectName: string, author: string, scope: ReportScope) => void;
}) => {
  const [projectName, setProjectName] = useState('My Project');
  const [author, setAuthor] = useState('Author');
  const [scope, setScope] = useState<ReportScope>('full');

  return (
    <div data-help-feature="live:App:345b43c4fed5" className="fixed inset-0 bg-black bg-opacity-60 flex items-center justify-center z-50" onMouseDown={onClose}>
      <div className="bg-[#1a1a1a] border border-[#f97316] rounded-lg w-[400px] flex flex-col" onMouseDown={e => e.stopPropagation()}>
        <div className="h-12 flex items-center px-5 border-b border-[#222]">
          <h2 className="text-lg font-bold text-[#f97316]">Generate Report</h2>
        </div>
        <div className="p-5 space-y-4">
          <div>
            <Label htmlFor="report-project-name">Project Name</Label>
            <Input id="report-project-name" data-help-feature="app-project-name" data-help-source="src/App.tsx" value={projectName} onChange={e => setProjectName(e.target.value)} className="w-full mt-1" />
          </div>
          <div>
            <Label htmlFor="report-author">Author</Label>
            <Input id="report-author" data-help-feature="app-report-author" data-help-source="src/App.tsx" value={author} onChange={e => setAuthor(e.target.value)} className="w-full mt-1" />
          </div>
          <fieldset className="space-y-2">
            <legend className="text-xs text-[var(--text-secondary)] mb-1">Report type</legend>
            {SCOPES.map(option => (
              <div key={option.value} className="flex items-start gap-2">
                <input data-help-feature="live:components/reporting/ReportDialog:340fd19299bf" type="radio" id={`report-scope-${option.value}`} name="report-scope" value={option.value} checked={scope === option.value} onChange={() => setScope(option.value)} className="mt-1 accent-[#f97316]" />
                <div>
                  <label htmlFor={`report-scope-${option.value}`} className="text-sm text-white cursor-pointer">{option.label}</label>
                  <div className="text-xs text-[var(--text-secondary)]">{option.hint}</div>
                </div>
              </div>
            ))}
          </fieldset>
          <Button data-help-feature="app-report-generate" data-help-source="src/App.tsx" onClick={() => onGenerate(projectName, author, scope)} className="w-full bg-[#f97316] text-[#0a0a0a] font-bold">Generate Report</Button>
        </div>
      </div>
    </div>
  );
};
