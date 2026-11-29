/**
 * Pure planning of a DOE block export into the workspace (DOE-R01, R17, R19).
 * Does not mutate its inputs.
 */

export interface WorkspaceExportFile {
  id: string;
  name: string;
  type: string;
  data: any;
}

export interface PlanDOEExportArgs {
  files: WorkspaceExportFile[];
  activeFileId: string | null | undefined;
  openTabIds: string[];
  mode: 'xbridges' | 'vlab';
  node: any;
  newFileId: string;
}

export interface DOEExportPlan {
  files: WorkspaceExportFile[];
  targetFile: WorkspaceExportFile;
  isNew: boolean;
  openTabIds: string[];
  node: any;
}

export function planDOEExportIntoWorkspace(args: PlanDOEExportArgs): DOEExportPlan {
  const { files, activeFileId, openTabIds, mode, node, newFileId } = args;
  const nodesKey = mode === 'vlab' ? 'vlabNodes' : 'globalXBridgesNodes';
  const edgesKey = mode === 'vlab' ? 'vlabEdges' : 'globalXBridgesEdges';

  const target =
    files.find(f => f.id === activeFileId && f.type === mode) ||
    files.find(f => openTabIds.includes(f.id) && f.type === mode) ||
    files.find(f => f.type === mode);

  if (!target) {
    const targetFile: WorkspaceExportFile = {
      id: newFileId,
      name: mode === 'vlab' ? 'Main V-Lab' : 'Main X-Bridges',
      type: mode,
      data: { [nodesKey]: [node], [edgesKey]: [] },
    };
    return {
      files: [...files, targetFile],
      targetFile,
      isNew: true,
      openTabIds: openTabIds.includes(newFileId) ? [...openTabIds] : [...openTabIds, newFileId],
      node,
    };
  }

  const currentData = target.data || {};
  const existing: any[] = Array.isArray(currentData[nodesKey]) ? currentData[nodesKey] : [];
  const taken = new Set(existing.map(n => n?.id));
  let uniqueId = node?.id;
  for (let k = 2; taken.has(uniqueId); k++) uniqueId = `${node.id}_${k}`;
  const offset =
    existing.filter(n => n?.data?.type === 'DOE_MODEL' || n?.data?.type === 'doe_custom').length * 40;
  const placed = {
    ...node,
    id: uniqueId,
    position: { x: (node?.position?.x ?? 400) + offset, y: (node?.position?.y ?? 300) + offset },
    data: node?.data ? { ...node.data, id: uniqueId } : node?.data,
  };
  const targetFile: WorkspaceExportFile = {
    ...target,
    data: { ...currentData, [nodesKey]: [...existing, placed] },
  };
  return {
    files: files.map(f => (f.id === target.id ? targetFile : f)),
    targetFile,
    isNew: false,
    openTabIds: openTabIds.includes(target.id) ? [...openTabIds] : [...openTabIds, target.id],
    node: placed,
  };
}
