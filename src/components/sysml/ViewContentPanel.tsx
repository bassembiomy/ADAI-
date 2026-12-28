import React from 'react';
import type { SysmlRepository } from '../../engine/sysml/model';
import type { DiagramPresentation } from '../../engine/sysml/presentationState';
import { buildViewContent, exposedElementIds } from '../../engine/sysml/views';
import { sysmlObjectLabel } from '../../features/sysml/sysmlDisplayLabel';

export interface ViewContentPanelProps {
  repository: SysmlRepository;
  viewId: string;
  /** Where each diagram's elements are drawn: the diagrams the exposed elements appear on are listed too. */
  diagramPresentations?: Record<string, DiagramPresentation>;
  /** Elements outside the SysML repository (the state machine's states) a View can expose, by id. */
  externalElements?: ReadonlyArray<{ id: string; name: string }>;
  onOpenDiagram?: (diagramId: string) => void;
}

const nameOf = (repository: SysmlRepository, id: string, external?: ReadonlyArray<{ id: string; name: string }>) => {
  const item = repository.packages[id] ?? repository.definitions[id] ?? repository.requirements[id] ?? repository.usages[id]
    ?? repository.actors?.[id] ?? repository.useCases?.[id] ?? repository.verificationCases[id] ?? repository.diagrams[id];
  if (item) return sysmlObjectLabel(item as { name?: string }, id);
  const feature = Object.values(repository.definitions).flatMap(definition => [
    ...((definition as { properties?: Array<{ id: string; name: string }> }).properties ?? []),
    ...((definition as { ports?: Array<{ id: string; name: string }> }).ports ?? []),
  ]).find(candidate => candidate.id === id);
  return feature?.name ?? external?.find(candidate => candidate.id === id)?.name ?? id;
};

/** SysML 1.6 §7.3.2: what a View shows - its Viewpoint's purpose, stakeholders and concerns, the exposed elements and the diagrams. */
export const ViewContentPanel: React.FC<ViewContentPanelProps> = ({ repository, viewId, diagramPresentations, externalElements, onOpenDiagram }) => {
  const content = buildViewContent(repository, viewId, diagramPresentations);
  const list = 'flex flex-col gap-0.5 px-2 py-1 bg-[#0a0a0a] border border-[#333] rounded max-h-32 overflow-y-auto';
  // Exposed ids that are not SysML elements (states) are listed by name, after the elements the View owns.
  const exposedExternal = exposedElementIds(repository, viewId).filter(id => externalElements?.some(element => element.id === id));
  const elementIds = [...content.elementIds, ...exposedExternal.filter(id => !content.elementIds.includes(id))];
  return (
    <section data-help-topic="reports-guide" aria-label="View content" className="space-y-2 border-t border-[#333] pt-3 text-xs text-[#ccc]">
      <div className="text-[11px] font-semibold uppercase tracking-wider text-[#888]">View content</div>
      {!content.viewpointId ? (
        <div className="text-[#888] italic">No Viewpoint chosen.</div>
      ) : (
        <>
          <div><span className="text-[#888]">Purpose: </span>{content.purpose || '-'}</div>
          <div><span className="text-[#888]">Stakeholders: </span>{content.stakeholders.join(', ') || '-'}</div>
          <div>
            <span className="text-[#888]">Concerns: </span>{content.concerns.length === 0 ? '-' : ''}
            {content.concerns.length > 0 && <ul className={list}>{content.concerns.map(text => <li key={text}>{text}</li>)}</ul>}
          </div>
        </>
      )}
      <div>
        <div className="text-[#888]">Elements ({elementIds.length})</div>
        <ul className={list} aria-label="View elements">
          {elementIds.length === 0 && <li className="italic text-[#888]">Nothing exposed.</li>}
          {elementIds.map(id => <li key={id}>{nameOf(repository, id, externalElements)}</li>)}
        </ul>
      </div>
      <div>
        <div className="text-[#888]">Diagrams ({content.diagramIds.length})</div>
        <ul className={list} aria-label="View diagrams">
          {content.diagramIds.length === 0 && <li className="italic text-[#888]">No diagram to show.</li>}
          {content.diagramIds.map(id => (
            <li key={id}>
              <button type="button" className="text-left text-[#f97316] hover:underline" onClick={() => onOpenDiagram?.(id)}>
                {nameOf(repository, id)}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
};
