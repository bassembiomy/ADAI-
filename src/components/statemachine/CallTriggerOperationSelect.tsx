import React from 'react';
import { resolveCallTriggerOperation } from '../../utils/stateMachine/smCallTriggerOperations';

export interface CallTriggerOperationSelectProps {
  /** TransitionTrigger.operationId ('' when none). */
  value: string;
  /** Context block of the state machine; undefined = no owning Block. */
  context: { blockName: string; operations: readonly string[] } | undefined;
  disabled?: boolean;
  onChange: (signature: string) => void;
  /** Help binding read by the live UI scanner at the call site (the inner select carries its own). */
  'data-help-feature'?: string;
  'data-help-source'?: string;
}

// One fixed class list for every state (project content never changes the UI size).
const SELECT_CLASS = 'w-full h-8 bg-[#0a0a0a] border border-[#333] rounded px-2 text-sm text-[#e0e0e0] truncate';

export const CallTriggerOperationSelect: React.FC<CallTriggerOperationSelectProps> = ({ value, context, disabled, onChange }) => {
  const stored = value.trim();
  const handle = (event: React.ChangeEvent<HTMLSelectElement>) => onChange(event.target.value);
  const label = 'Call event operation';

  if (context === undefined) {
    return (
      <>
        <select aria-label={label} data-help-feature="app-transition-trigger" data-help-source="src/App.tsx"
          value={stored} onChange={handle} className={SELECT_CLASS}>
          <option value="">No owning block</option>
          {stored !== '' && <option value={stored}>{stored}</option>}
        </select>
        <div className="text-[10px] text-[#888]">Create the State Machine Diagram on a Block to choose its operations</div>
      </>
    );
  }

  if (context.operations.length === 0) {
    return (
      <>
        <select aria-label={label} data-help-feature="app-transition-trigger" data-help-source="src/App.tsx"
          value={stored} onChange={handle} disabled className={SELECT_CLASS}>
          <option value="">{`${context.blockName} has no operations`}</option>
          {stored !== '' && <option value={stored}>{`${stored} (not an operation of ${context.blockName})`}</option>}
        </select>
        <div className="text-[10px] text-[#888]">{`Add an operation to ${context.blockName} in its Operations list (Block properties)`}</div>
      </>
    );
  }

  const resolution = resolveCallTriggerOperation(stored, context.operations);
  const selected = stored === '' ? '' : resolution.status === 'unknown' ? stored : resolution.signature;
  return (
    <select aria-label={label} data-help-feature="app-transition-trigger" data-help-source="src/App.tsx"
      value={selected} onChange={handle} disabled={disabled} className={SELECT_CLASS}>
      <option value="">Choose an operation</option>
      {context.operations.map((signature) => <option key={signature} value={signature}>{signature}</option>)}
      {stored !== '' && resolution.status === 'unknown' && (
        <option value={stored}>{`${stored} (not an operation of ${context.blockName})`}</option>
      )}
    </select>
  );
};
