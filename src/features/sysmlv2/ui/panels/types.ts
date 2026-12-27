import type { SysmlV2HostProps } from '../../project/host';
import type { ModelStore } from '../store';

/** What a workspace panel receives: the host and the shared model store (elements, diagnostics, client, selection). */
export interface PanelProps {
    host: SysmlV2HostProps;
    store: ModelStore;
}
