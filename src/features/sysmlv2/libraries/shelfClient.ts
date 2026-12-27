/**
 * Client of the library shelf (docs/sysmlv2/LIBRARIES.md). Desktop: IPC to the main process. Development server:
 * `POST /sysmlv2-libraries`. Without a host every request answers NO_HOST.
 */
import type { KernelFile } from '../client/types';

export interface LibraryRef { name: string; version: string }
export interface LibraryInfo extends LibraryRef { description: string; uses: LibraryRef[]; saved?: string }
export interface Library extends LibraryInfo { files: KernelFile[] }

export type ShelfRequest =
    | { action: 'list' }
    | ({ action: 'read' } & LibraryRef)
    | { action: 'save'; library: Library; replace?: boolean }
    | ({ action: 'remove' } & LibraryRef)
    | { action: 'pack'; library: Library }
    | { action: 'unpack'; fileName: string; base64: string }
    | { action: 'folder'; path?: string };

export interface ShelfReply {
    ok: boolean;
    code?: string;
    message?: string;
    folder?: string;
    libraries?: LibraryInfo[];
    problems?: { file: string; message: string }[];
    library?: Library;
    fileName?: string;
    base64?: string;
}

export interface ShelfClient { request(payload: ShelfRequest): Promise<ShelfReply> }

const noHost = (): ShelfReply => ({ ok: false, code: 'NO_HOST', message: 'This build cannot keep libraries. Use the ADIA desktop application or the development server.' });
const isReply = (value: unknown): value is ShelfReply => typeof (value as ShelfReply | null)?.ok === 'boolean';

export const isDesktop = () => typeof window !== 'undefined' && !!(window as any).electronAPI?.invoke;

export function createShelfClient(fetchImpl: typeof fetch = (...args) => fetch(...args)): ShelfClient {
    return {
        async request(payload) {
            try {
                let reply: unknown;
                if (isDesktop()) reply = await (window as any).electronAPI.invoke('sysmlv2:libraries', payload);
                else {
                    const response = await fetchImpl('/sysmlv2-libraries', {
                        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
                    });
                    reply = await response.json();
                }
                return isReply(reply) ? reply : noHost();
            } catch {
                return noHost();
            }
        },
    };
}
