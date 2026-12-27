export interface ActiveSysmlDiagramTargetInput {
  diagramMode: string;
  activeDiagramId?: string | null;
  currentLayerId?: string | null;
  /**
   * Creation commands (createOwnedFeature in an IBD) are owned by the contextual Block and keep the
   * Block id as their IBD target. Presentation commands (addToDiagram, removeFromDiagram) do not set this.
   */
  blockScopedCreation?: boolean;
}

/**
 * Resolves the diagram id used by presentation commands.
 *
 * A mode such as `requirements` is only a view kind. Once owned diagrams
 * exist, commands must address the concrete diagram id so the persisted
 * presentation and the rendered canvas are the same diagram.
 */
export function resolveActiveSysmlDiagramTarget({
  diagramMode,
  activeDiagramId,
  currentLayerId,
  blockScopedCreation = false,
}: ActiveSysmlDiagramTargetInput): string {
  // Creation commands in an IBD are owned by the contextual Block (the gateway's legacy-compatible IBD
  // target). Presentation commands address the open IBD diagram itself (Cameo: the element appears on the
  // diagram the user is looking at).
  if (diagramMode === 'ibd' && blockScopedCreation) return currentLayerId || activeDiagramId || diagramMode;
  return activeDiagramId || (diagramMode === 'ibd' ? currentLayerId : undefined) || diagramMode;
}
