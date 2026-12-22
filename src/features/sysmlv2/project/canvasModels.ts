/** The X-Bridges and V-Lab models of the project by stable id, for verification cases (`adia://xbridges/<id>`). */
import type { ExternalSimulationModel } from './host';

export interface CanvasFile { id: string; name: string; type: string; data?: any }

/** The id `main` in a tool URI: the project's main file, never whichever canvas was shown last. */
export const MAIN_FILE_ID = { xbridges: 'default_xbridges', vlab: 'default_vlab' } as const;
export const canvasFileId = (type: 'xbridges' | 'vlab', id: string) => (id === 'main' ? MAIN_FILE_ID[type] : id);

/** `live` is the canvas on screen: it replaces the stored data of the active file only. */
export function canvasModels(type: 'xbridges' | 'vlab', files: CanvasFile[], activeFileId: string, live: unknown): ExternalSimulationModel[] {
    return files.filter(file => file.type === type).map(file => {
        const data: any = (file.id === activeFileId ? live : file.data) ?? {};
        const id = file.id === MAIN_FILE_ID[type] ? 'main' : file.id;
        return type === 'xbridges'
            ? { id, name: file.name, nodes: data.globalXBridgesNodes ?? [], edges: data.globalXBridgesEdges ?? [], simulation: data.globalXBridgesSimulation }
            : { id, name: file.name, nodes: data.vlabNodes ?? [], edges: data.vlabEdges ?? [] };
    });
}
