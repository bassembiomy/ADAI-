/** What the app gives the SysML v2 explorer and workspace (features/sysmlv2/ui). */
import type { SysmlV2Project } from './types';

export interface ExternalSimulationModel {
  /** 'main' for the project canvas, otherwise the workspace file id (as in `adia://xbridges/<id>`). */
  id: string;
  name: string;
  nodes: any[];
  edges: any[];
  simulation?: unknown;
}

export interface SysmlV2Runtime {
  tickMs: number;
  xbridgesModels(): ExternalSimulationModel[];
  vlabModels(): ExternalSimulationModel[];
  openWorkspace(kind: 'xbridges' | 'vlab', id?: string): void;
}

export interface SysmlV2HostProps {
  project: SysmlV2Project;
  onProjectChange(updater: (project: SysmlV2Project) => SysmlV2Project): void;
  /**
   * Opens the native ADIA state machine of a state def. `elementId` is the `ADIA::NativeStateMachine` id of the
   * state def (stable across renames); its chart is kept live in `project.stateMachines[elementId]`.
   */
  openStateMachine(elementId: string, name: string): void;
  runtime: SysmlV2Runtime;
}
