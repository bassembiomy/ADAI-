import React from 'react';
import { insertRequirementReference, parseRequirementReferences } from '../../features/reporting/requirementReferences';

export interface RequirementReferencePickerProps {
  requirements: { id: string; requirementId: string; name: string }[];
  currentId: string;
  text: string;
  onChange: (text: string) => void;
}

export function RequirementReferencePicker({ requirements, currentId, text, onChange }: RequirementReferencePickerProps) {
  const options = requirements.filter(r => r.id !== currentId && r.requirementId);
  const known = new Set(requirements.map(r => r.requirementId).filter(Boolean));
  const references = parseRequirementReferences(text);

  return (
    <div className="mt-1">
      <select data-help-feature="live:components/sysml/RequirementReferencePicker:d72885e5edd7"
        aria-label="Reference requirement"
        className="w-full h-8 bg-[#0a0a0a] border border-[#333] rounded px-2 text-xs text-[#e0e0e0] mt-1"
        value=""
        disabled={options.length === 0}
        onChange={e => {
          const id = e.target.value;
          if (id) onChange(insertRequirementReference(text, id).text);
        }}
      >
        <option value="">Insert reference to requirement…</option>
        {options.map(r => (
          <option key={r.id} value={r.requirementId}>
            {`${r.requirementId} - ${r.name}`}
          </option>
        ))}
      </select>
      {references.length > 0 && (
        <div aria-label="Referenced requirements" className="flex flex-wrap gap-1 mt-1">
          {references.map(refId => {
            const missing = !known.has(refId);
            return (
              <span
                key={refId}
                title={missing ? `No requirement with Id ${refId}` : undefined}
                className={`text-[10px] px-1.5 py-0.5 rounded border ${
                  missing
                    ? 'text-red-400 border-red-500/60 bg-red-500/10'
                    : 'text-[#e0e0e0] border-[#333] bg-[#1a1a1a]'
                }`}
              >
                {refId}
              </span>
            );
          })}
        </div>
      )}
      <p className="text-[10px] text-[#777] mt-1">
        Write [[Id]] in the description to reference another requirement; in the report it opens that requirement.
      </p>
    </div>
  );
}
