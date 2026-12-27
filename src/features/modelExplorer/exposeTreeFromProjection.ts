import type { SysmlRepository } from '../../engine/sysml/model';
import { buildExposeTree, type ExposeNode } from '../../engine/sysml/views';
import type { ModelTreeProjection } from './modelExplorerTypes';

/**
 * The tree a View's "Expose elements" picker shows: the same folders, elements and diagrams as the Hierarchy panel
 * (`buildUnifiedModelProjection`), plus the state machine with its states. A node is tickable when it stands for
 * something a View can expose: a SysML element, feature or diagram known to the repository, or a state of the state
 * machine (`stateIds`); folders / pillars / regions only group. Reference rows (an element listed under the diagram
 * that presents it) and external-model nodes are left out.
 */
export function buildExposeTreeFromProjection(
  projection: ModelTreeProjection,
  repository: SysmlRepository,
  options: { excludeId?: string; stateIds: ReadonlySet<string> },
): ExposeNode[] {
  const exposable = new Set<string>();
  const collect = (nodes: ExposeNode[]) => { for (const node of nodes) { exposable.add(node.id); collect(node.children); } };
  collect(buildExposeTree(repository, options.excludeId));
  exposable.delete('model');
  if (options.excludeId) exposable.delete(options.excludeId);

  const used = new Set<string>();
  const convert = (nodeId: string): ExposeNode | undefined => {
    const node = projection.nodes[nodeId];
    if (!node || node.presentedOnDiagramId) return undefined;
    const isMachine = node.kind === 'stateMachine';
    const sysml = node.domain === 'sysml' && node.nodeId.startsWith('sysml:element:') && exposable.has(node.semanticId);
    const state = node.domain === 'stateMachine' && node.kind === 'state' && options.stateIds.has(node.semanticId);
    const grouping = node.kind === 'model' || node.kind === 'pillar' || node.kind === 'folder' || node.kind === 'group'
      || node.kind === 'region' || isMachine || (node.domain === 'sysml' && !sysml);
    if (!sysml && !state && !grouping) return undefined;
    if (node.domain !== 'sysml' && node.domain !== 'project' && node.domain !== 'stateMachine') return undefined;

    const tickable = (sysml || state) && !used.has(node.semanticId);
    if (tickable) used.add(node.semanticId);
    const children = node.childNodeIds.map(convert).filter((child): child is ExposeNode => Boolean(child));
    const label = node.label || node.semanticId;
    const metaclass = node.secondaryLabel ? `${node.kind} ${node.secondaryLabel}` : node.kind;
    const out: ExposeNode = { id: tickable ? node.semanticId : node.nodeId, label, metaclass, children };
    if (!tickable) out.tickable = false;
    if (node.kind === 'model' || node.kind === 'pillar') out.expanded = true;
    if (isMachine) {
      const stateIds: string[] = [];
      const gather = (nodes: ExposeNode[]) => { for (const child of nodes) { if (child.tickable !== false) stateIds.push(child.id); gather(child.children); } };
      gather(children);
      delete out.tickable;
      out.selectIds = stateIds;
      out.id = node.nodeId;
      out.expanded = true;
    }
    // A grouping node with nothing exposable below it is noise, except the model root and its pillars.
    if (!tickable && !isMachine && children.length === 0 && node.kind !== 'model' && node.kind !== 'pillar') return undefined;
    return out;
  };
  return projection.roots.map(convert).filter((node): node is ExposeNode => Boolean(node));
}
