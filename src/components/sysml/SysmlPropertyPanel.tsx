import React, { useState, useEffect, useRef } from 'react';
import {
  getInspectorSchema,
  type InspectorSelection,
  type InspectorSchema,
  type InspectorField,
} from '../../features/sysml/inspectorSchema';
import type { SysmlCommand } from '../../engine/sysml/commands/types';
import type { SysmlRepository } from '../../engine/sysml/model';
import { buildExposeTree, viewsConformingTo, viewsForStakeholder, type ExposeNode } from '../../engine/sysml/views';
import { ViewExposePicker } from './ViewExposePicker';

export type SysmlCommandOutcome = { committed: boolean; message?: string };

export interface SysmlPropertyPanelProps {
  selection: InspectorSelection;
  /** Returns whether the model accepted the command; a refusal snaps the field back and shows `message`. */
  onExecuteCommand?: (command: SysmlCommand) => SysmlCommandOutcome | void;
  /** The canonical repository: lets a View pick what it exposes from the whole model and name them. */
  canonicalRepository?: SysmlRepository;
  /** Generates the report of the Views (and, for a Stakeholder report, the Stakeholder). Shown on a View, Viewpoint or Stakeholder. */
  onGenerateReport?: (viewIds: string[], stakeholderId?: string) => void;
  /** The tree the "Expose elements" picker shows for `viewId`; defaults to the repository's containment tree. */
  buildExposeNodes?: (viewId: string) => ExposeNode[];
  className?: string;
}

function flattenLabels(nodes: ExposeNode[], into = new Map<string, string>()): Map<string, string> {
  for (const node of nodes) { into.set(node.id, node.label); flattenLabels(node.children, into); }
  return into;
}

export const SysmlPropertyPanel: React.FC<SysmlPropertyPanelProps> = ({
  selection,
  onExecuteCommand,
  canonicalRepository,
  onGenerateReport,
  buildExposeNodes,
  className = '',
}) => {
  const schema: InspectorSchema | null = getInspectorSchema(selection);

  if (!schema) {
    return (
      <div className={`p-4 text-xs text-[var(--text-muted)] ${className}`}>
        No SysML element selected.
      </div>
    );
  }

  return (
    <div
      aria-label="SysML Property Inspector"
      data-help-source="src/features/sysml/inspectorSchema.ts"
      data-help-module="sysml"
      className={`sysml-property-panel flex flex-col h-full bg-[var(--surface-panel)] border-l border-[var(--border-default)] p-3 overflow-y-auto text-xs ${className}`}
    >
      <div className="panel-header mb-4 pb-2 border-b border-[var(--border-default)]">
        <h3 className="font-semibold text-sm text-[var(--text-primary)]">{schema.title}</h3>
        <span className="text-[11px] text-[var(--text-muted)] uppercase tracking-wider">{schema.metaclass}</span>
      </div>

      <div className="panel-fields flex flex-col gap-3 flex-1">
        {schema.fields.map((field) => (
          <PropertyFieldRow
            key={field.key}
            field={field}
            exposeTree={field.valueType === 'exposePicker' && canonicalRepository ? (buildExposeNodes ? buildExposeNodes(selection.elementId ?? "") : buildExposeTree(canonicalRepository, selection.elementId)) : undefined}
            onCommit={(val) => {
              if (field.validate) {
                const verdict = field.validate(val);
                if (!verdict.valid) return { committed: false, message: verdict.message ?? `${field.label} is not valid.` };
              }
              if (field.toCommand && onExecuteCommand) {
                const outcome = onExecuteCommand(field.toCommand(val));
                if (outcome && outcome.committed === false) return outcome;
              }
              return { committed: true };
            }}
          />
        ))}
      </div>

      {onGenerateReport && canonicalRepository && selection.elementId && (() => {
        const id = selection.elementId;
        const report = schema.metaclass === 'View'
          ? { label: 'Generate view report', viewIds: [id], stakeholderId: undefined as string | undefined }
          : schema.metaclass === 'Stakeholder'
            ? { label: 'Generate stakeholder report', viewIds: viewsForStakeholder(canonicalRepository, id).map(view => view.id), stakeholderId: id as string | undefined }
            : schema.metaclass === 'Viewpoint'
              ? { label: 'Generate viewpoint report', viewIds: viewsConformingTo(canonicalRepository, id).map(view => view.id), stakeholderId: undefined }
              : undefined;
        if (!report) return null;
        const disabled = report.viewIds.length === 0;
        return (
          <div className="panel-report mt-4 pt-3 border-t border-[var(--border-default)] flex flex-col gap-1">
            <button data-help-topic="reports-guide"
              type="button"
              disabled={disabled}
              onClick={() => onGenerateReport(report.viewIds, report.stakeholderId)}
              className={`px-2.5 py-1 rounded text-xs font-medium bg-[var(--surface-raised)] text-[var(--text-primary)] hover:bg-[var(--surface-overlay)] ${disabled ? 'opacity-40 cursor-not-allowed' : ''}`}
            >
              {report.label}
            </button>
            {disabled && <span className="text-[10px] text-[var(--text-muted)]">No View to report: a View must conform to a Viewpoint of this {schema.metaclass === 'Stakeholder' ? 'Stakeholder' : 'kind'}.</span>}
          </div>
        );
      })()}

      {schema.actions.length > 0 && (
        <div className="panel-actions mt-4 pt-3 border-t border-[var(--border-default)] flex gap-2">
          {schema.actions.map((action) => (
            <button
              key={action.id}
              data-help-topic="inspector-delete"
              data-help-section="delete"
              disabled={!action.enabled}
              title={action.disabledReason}
              onClick={() => {
                if (action.toCommand && onExecuteCommand) {
                  onExecuteCommand(action.toCommand());
                }
              }}
              className={`px-2.5 py-1 rounded text-xs font-medium transition-colors ${
                action.id === 'delete'
                  ? 'bg-red-500/10 text-red-500 hover:bg-red-500/20'
                  : 'bg-[var(--surface-raised)] text-[var(--text-primary)] hover:bg-[var(--surface-overlay)]'
              } ${!action.enabled ? 'opacity-40 cursor-not-allowed' : ''}`}
            >
              {action.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

interface PropertyFieldRowProps {
  field: InspectorField;
  /** The model tree an `exposePicker` field chooses from. */
  exposeTree?: ExposeNode[];
  onCommit: (val: unknown) => SysmlCommandOutcome;
}

const PropertyFieldRow: React.FC<PropertyFieldRowProps> = ({ field, exposeTree, onCommit: commitToModel }) => {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [localVal, setLocalVal] = useState<unknown>(field.value);
  const [error, setError] = useState<string | null>(null);
  // The last value sent to the model; Enter followed by blur must commit once.
  const attempted = useRef<unknown>(field.value);
  const fieldLabelId = `field-${field.key}-label`;
  const warningId = field.referenceWarning ? `field-${field.key}-warning` : undefined;
  const errorId = error ? `field-${field.key}-error` : undefined;

  useEffect(() => {
    setLocalVal(field.value);
    attempted.current = field.value;
  }, [field.value]);

  const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

  /** Sends `val` to the model; a refusal puts the model value back and says why. */
  const onCommit = (val: unknown) => {
    if (sameValue(val, attempted.current)) return;
    attempted.current = val;
    const outcome = commitToModel(val);
    if (outcome.committed) {
      setError(null);
    } else {
      setLocalVal(field.value);
      attempted.current = field.value;
      setError(outcome.message ?? `${field.label} was not changed.`);
    }
  };

  const handleBlur = () => {
    if (localVal !== field.value) {
      onCommit(localVal);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      handleBlur();
    }
  };

  const readOnlyValue = (field.valueType === 'stringList' || field.valueType === 'exposePicker') && Array.isArray(field.value)
    ? field.value.join(', ')
    : field.valueType === 'multiSelect' && Array.isArray(field.value)
    ? field.value.map(value => field.options?.find(option => option.value === value)?.label ?? '').join(', ')
    : field.valueType === 'select'
      ? field.options?.find(option => option.value === field.value)?.label ?? ''
      : String(field.value ?? '');

  return (
    <div className="flex flex-col gap-1" data-help-topic={`inspector-field-${field.key}`} data-help-section="edit">
      <div className="flex justify-between items-center">
        {field.mode === 'readOnly' ? (
          <span id={fieldLabelId} className="text-[11px] font-medium text-[var(--text-secondary)]">
            {field.label}
          </span>
        ) : (
          <label htmlFor={`field-${field.key}`} className="text-[11px] font-medium text-[var(--text-secondary)]">
            {field.label}
          </label>
        )}
        {field.mode === 'readOnly' && (
          <span className="text-[10px] text-[var(--text-muted)] italic" title={field.readOnlyReason}>
            Read-only
          </span>
        )}
      </div>

      {field.mode === 'readOnly' ? (
        <div
          id={`field-${field.key}`}
          role="textbox"
          aria-readonly="true"
          aria-labelledby={fieldLabelId}
          aria-describedby={warningId}
          className="px-2 py-1 bg-[var(--surface-canvas)] rounded border border-[var(--border-subtle)] text-[var(--text-muted)] text-xs select-text cursor-default"
          title={field.readOnlyReason}
        >
          {readOnlyValue}
        </div>
      ) : field.valueType === 'select' && field.options ? (
        <select data-help-feature="ui:sysml/SysmlPropertyPanel:7f8a7f084dd2" data-help-source="src/components/sysml/SysmlPropertyPanel.tsx"
          id={`field-${field.key}`}
          aria-label={field.label}
          aria-describedby={warningId}
          value={String(localVal ?? '')}
          onChange={(e) => {
            setLocalVal(e.target.value);
            onCommit(e.target.value);
          }}
          className="px-2 py-1 bg-[var(--surface-canvas)] rounded border border-[var(--border-default)] text-[var(--text-primary)] text-xs focus:outline-none focus:border-[var(--brand-primary)]"
        >
          {field.options.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      ) : field.valueType === 'multiSelect' && field.options ? (
        <div
          id={`field-${field.key}`}
          role="group"
          aria-label={field.label}
          aria-describedby={warningId}
          className="flex flex-col gap-1 px-2 py-1 bg-[var(--surface-canvas)] rounded border border-[var(--border-default)] max-h-32 overflow-y-auto"
        >
          {field.options.length === 0 && <span className="text-[10px] text-[var(--text-muted)] italic">Nothing available to choose.</span>}
          {field.options.map((opt) => {
            const selected = Array.isArray(localVal) ? (localVal as unknown[]).map(String) : [];
            return (
              <label key={opt.value} className="flex items-center gap-2 cursor-pointer">
                <input data-help-feature="ui:sysml/SysmlPropertyPanel:ded7e237514a" data-help-source="src/components/sysml/SysmlPropertyPanel.tsx"
                  type="checkbox"
                  checked={selected.includes(opt.value)}
                  onChange={(e) => {
                    const next = e.target.checked
                      ? [...selected, opt.value]
                      : selected.filter(value => value !== opt.value);
                    setLocalVal(next);
                    onCommit(next);
                  }}
                  className="rounded border-[var(--border-default)] text-[var(--brand-primary)]"
                />
                <span className="text-xs text-[var(--text-primary)]">{opt.label}</span>
              </label>
            );
          })}
        </div>
      ) : field.valueType === 'exposePicker' ? (
        <div id={`field-${field.key}`} role="group" aria-label={field.label} className="flex flex-col gap-1">
          {(() => {
            const labels = exposeTree ? flattenLabels(exposeTree) : new Map<string, string>();
            const ids = Array.isArray(localVal) ? (localVal as unknown[]).map(String) : [];
            return (
              <ul aria-label="Exposed elements" className="flex flex-col gap-0.5 px-2 py-1 bg-[var(--surface-canvas)] rounded border border-[var(--border-default)] max-h-32 overflow-y-auto">
                {ids.length === 0 && <li className="text-[10px] text-[var(--text-muted)] italic">Nothing exposed.</li>}
                {ids.map(id => <li key={id} className="text-xs text-[var(--text-primary)]">{labels.get(id) ?? field.options?.find(option => option.value === id)?.label ?? id}</li>)}
              </ul>
            );
          })()}
          <button data-help-topic="reports-guide"
            type="button"
            disabled={!exposeTree}
            onClick={() => setPickerOpen(true)}
            className="self-start px-2.5 py-1 rounded text-xs font-medium bg-[var(--surface-raised)] text-[var(--text-primary)] hover:bg-[var(--surface-overlay)] disabled:opacity-40"
          >
            Choose exposed elements…
          </button>
          {pickerOpen && exposeTree && (
            <ViewExposePicker
              tree={exposeTree}
              selected={Array.isArray(localVal) ? (localVal as unknown[]).map(String) : []}
              onCancel={() => setPickerOpen(false)}
              onApply={(ids) => { setPickerOpen(false); setLocalVal(ids); onCommit(ids); }}
            />
          )}
        </div>
      ) : field.valueType === 'stringList' ? (
        <textarea data-help-feature="ui:sysml/SysmlPropertyPanel:acc39b63ab10" data-help-source="src/components/sysml/SysmlPropertyPanel.tsx"
          id={`field-${field.key}`}
          aria-label={field.label}
          rows={3}
          placeholder={field.placeholder ?? 'One entry per line'}
          value={Array.isArray(localVal) ? (localVal as unknown[]).join('\n') : String(localVal ?? '')}
          onChange={(e) => setLocalVal(e.target.value)}
          onBlur={() => {
            const lines = (typeof localVal === 'string' ? localVal : (Array.isArray(localVal) ? (localVal as unknown[]).join('\n') : ''))
              .split('\n').map(line => line.trim()).filter(Boolean);
            const original = (Array.isArray(field.value) ? (field.value as unknown[]).map(String) : []);
            if (lines.join('\n') !== original.join('\n')) onCommit(lines);
          }}
          className="px-2 py-1 bg-[var(--surface-canvas)] rounded border border-[var(--border-default)] text-[var(--text-primary)] text-xs focus:outline-none focus:border-[var(--brand-primary)]"
        />
      ) : field.valueType === 'boolean' ? (
        <label className="flex items-center gap-2 cursor-pointer">
          <input data-help-feature="ui:sysml/SysmlPropertyPanel:43cb13210500" data-help-source="src/components/sysml/SysmlPropertyPanel.tsx"
            id={`field-${field.key}`}
            type="checkbox"
            checked={Boolean(localVal)}
            onChange={(e) => {
              setLocalVal(e.target.checked);
              onCommit(e.target.checked);
            }}
            className="rounded border-[var(--border-default)] text-[var(--brand-primary)]"
          />
          <span className="text-xs text-[var(--text-primary)]">{field.label}</span>
        </label>
      ) : (
        <input data-help-feature="ui:sysml/SysmlPropertyPanel:2fd181fc364d" data-help-source="src/components/sysml/SysmlPropertyPanel.tsx"
          id={`field-${field.key}`}
          name={field.key}
          aria-label={field.key === 'name' ? 'Element Name' : field.label}
          type="text"
          value={String(localVal ?? '')}
          onChange={(e) => { setLocalVal(e.target.value); setError(null); }}
          onBlur={handleBlur}
          onKeyDown={handleKeyDown}
          className="px-2 py-1 bg-[var(--surface-canvas)] rounded border border-[var(--border-default)] text-[var(--text-primary)] text-xs focus:outline-none focus:border-[var(--brand-primary)]"
        />
      )}
      {error && (
        <p id={errorId} role="alert" className="text-[10px] text-red-500">
          {error}
        </p>
      )}
      {field.referenceWarning && (
        <p id={warningId} role="status" className="text-[10px] text-[var(--text-muted)]">
          {field.referenceWarning}
        </p>
      )}
    </div>
  );
};
