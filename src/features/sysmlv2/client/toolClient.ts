/**
 * Client of the tool host that reads and writes designs (docs/sysmlv2/DESIGN-LINK.md). Desktop: IPC to the main
 * process. Development server: `POST /sysmlv2-tools`. Without a host every request answers NO_HOST; nothing is made up.
 */
export interface DesignQuantity { name: string; value: number; unit?: string | null }

export interface ToolInfo {
    name: string;
    kind: string;
    available: boolean;
    path: string | null;
    reason: string | null;
    fileTypes: string[];
    canChange: boolean;
}

/** One entry of what a design offers. */
export interface DesignName { name: string; label?: string; value: unknown; unit?: string | null; canSet?: boolean }

export type ToolRequest =
    | { action: 'tools' }
    | { action: 'setTool'; name: string; path: string; args?: string[] }
    | { action: 'removeTool'; name: string }
    | { action: 'pick'; tool: string }
    | { action: 'approve'; tool: string; uri: string; change: boolean }
    | { action: 'revoke'; tool: string; uri: string }
    | { action: 'state'; tool: string; uri: string; files?: string[] }
    | { action: 'run'; tool: string; uri: string; configuration?: string; inputs: DesignQuantity[]; outputs: { name: string; unit?: string }[] }
    | { action: 'names'; tool: string; uri: string; configuration?: string }
    | { action: 'feedback'; tool: string; uri: string; items: { name: string; text: string }[] }
    | { action: 'cancel'; tool: string; uri: string };

/** Fields beyond `ok` depend on the action; `code` and `message` come with every refusal. */
export interface ToolReply {
    ok: boolean;
    code?: string;
    message?: string;
    tools?: ToolInfo[];
    uri?: string;
    exists?: boolean;
    approved?: boolean;
    change?: boolean;
    hash?: string;
    values?: DesignQuantity[];
    files?: string[];
    toolVersion?: string;
    changed?: boolean;
    names?: DesignName[];
}

export interface ToolClient { request(payload: ToolRequest): Promise<ToolReply> }

const noHost = (): ToolReply => ({
    ok: false, code: 'NO_HOST',
    message: 'This build cannot run design tools. Use the ADIA desktop application or the development server.',
});

const isReply = (value: unknown): value is ToolReply => typeof (value as ToolReply | null)?.ok === 'boolean';

export function createToolClient(fetchImpl: typeof fetch = (...args) => fetch(...args)): ToolClient {
    return {
        async request(payload) {
            const electron = typeof window !== 'undefined' ? (window as any).electronAPI : undefined;
            try {
                let reply: any;
                if (electron?.invoke) reply = await electron.invoke('sysmlv2:tools', payload);
                else {
                    const response = await fetchImpl('/sysmlv2-tools', {
                        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
                    });
                    reply = await response.json();
                }
                if (isReply(reply)) return reply;
                // The kernel proxy wraps its replies; accept the same here.
                return isReply(reply?.body) ? reply.body : noHost();
            } catch {
                return noHost();
            }
        },
    };
}
