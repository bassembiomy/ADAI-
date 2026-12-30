/**
 * Typed client of the ADIA SysML v2 kernel. Desktop: IPC to the main process. Development server: the
 * `/sysmlv2-kernel` proxy. Without a kernel every call rejects with a KernelError; no result is ever made up.
 */
import type {
  AnalyzeResult, ApiRecord, CaseResults, ChoiceGroup, ChoiceTarget, DesignValues, ElementForm, Diagnostic, EditOp, EditResult, EvaluateResult, ExpressionResult,
  ExternalAccess, ExternalAccessOptions, ExternalLink, ExtractedLibrary, HealthInfo, ImpactResult, KernelElement, KernelFile, KernelStatus, KindInfo, MatrixResult,
  MergeResult, Overrides, Page, Quantity, ThreadResult,
} from './types';

export type KernelErrorKind =
  | 'kernel-missing' | 'java-missing' | 'unavailable' | 'refused' | 'conflict' | 'http' | 'cancelled';

export class KernelError extends Error {
  constructor(
    readonly kind: KernelErrorKind,
    message: string,
    readonly status?: number,
    readonly code?: string,
    /** Diagnostics of a refused (422) edit. */
    readonly diagnostics: Diagnostic[] = [],
    readonly body?: unknown,
  ) {
    super(message);
    this.name = 'KernelError';
  }
}

export interface TransportReply {
  status: number;
  body: any;
  link?: string | null;
  /** Set when no kernel answered; `status` is then 0. */
  unavailable?: { reason: Extract<KernelStatus, { state: 'unavailable' }>['reason']; message: string };
}

export interface KernelTransport {
  request(method: string, path: string, body: unknown, signal?: AbortSignal): Promise<TransportReply>;
  /** `retry` starts the kernel again. */
  status(retry?: boolean): Promise<KernelStatus>;
}

const noHost = (message: string) => ({ reason: 'no-host' as const, message });

export function ipcTransport(ipc: { invoke(channel: string, ...args: unknown[]): Promise<any> }): KernelTransport {
  return {
    request: (method, path, body) => ipc.invoke('sysmlv2:request', { method, path, body }),
    status: retry => (retry ? ipc.invoke('sysmlv2:status', { retry }) : ipc.invoke('sysmlv2:status')),
  };
}

export function proxyTransport(fetchImpl: typeof fetch = (...args) => fetch(...args), base = '/sysmlv2-kernel'): KernelTransport {
  const send = async (url: string, init: RequestInit): Promise<TransportReply> => {
    let response: Response;
    try {
      response = await fetchImpl(url, init);
    } catch (error) {
      if (init.signal?.aborted) throw new KernelError('cancelled', 'Request cancelled');
      return { status: 0, body: null, unavailable: noHost(`The kernel host cannot be reached: ${(error as Error).message}`) };
    }
    // Only the ADIA proxy sets this header; a plain web server answering with a page is not a kernel.
    if (response.headers.get('x-adia-kernel') !== '1') {
      return { status: 0, body: null, unavailable: noHost('This build has no SysML v2 kernel host. Use the ADIA desktop application or the development server.') };
    }
    const reply = await response.json() as TransportReply;
    return reply;
  };
  return {
    request: (method, path, body, signal) => send(`${base}${path}`, {
      method,
      signal,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    async status(retry) {
      const reply = await send(`${base}/status${retry ? '?retry' : ''}`, { method: 'GET' });
      return reply.unavailable ? { state: 'unavailable', ...reply.unavailable } : reply.body as KernelStatus;
    },
  };
}

export function defaultTransport(): KernelTransport {
  const electron = typeof window !== 'undefined' ? (window as any).electronAPI : undefined;
  return electron?.invoke ? ipcTransport(electron) : proxyTransport();
}

const query = (params: Record<string, string | number | null | undefined>): string => {
  const parts = Object.entries(params)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([key, value]) => `${key === 'page[size]' || key === 'page[after]' ? key.replace('[', '%5B').replace(']', '%5D') : key}=${encodeURIComponent(String(value))}`);
  return parts.length ? `?${parts.join('&')}` : '';
};
const seg = encodeURIComponent;
const nextCursor = (link: string | null | undefined): string | null => {
  const match = link?.match(/<([^>]*)>\s*;\s*rel="?next"?/);
  if (!match) return null;
  const after = match[1].match(/page(?:%5B|\[)after(?:%5D|\])=([^&]+)/i);
  return after ? decodeURIComponent(after[1]) : null;
};

export type PageOptions = { size?: number; after?: string | null };

export function createKernelClient(transport: KernelTransport = defaultTransport()) {
  let status: KernelStatus = { state: 'starting' };
  const listeners = new Set<(status: KernelStatus) => void>();
  const setStatus = (next: KernelStatus) => {
    if (JSON.stringify(next) === JSON.stringify(status)) return;
    status = next;
    listeners.forEach(listener => listener(status));
  };

  async function raw(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<TransportReply> {
    let reply: TransportReply;
    try {
      reply = await transport.request(method, path, body, signal);
    } catch (error) {
      if (error instanceof KernelError) throw error;
      throw new KernelError('unavailable', (error as Error).message);
    }
    if (reply.unavailable) {
      const { reason, message } = reply.unavailable;
      setStatus({ state: 'unavailable', reason, message });
      throw new KernelError(reason === 'kernel-missing' || reason === 'java-missing' ? reason : 'unavailable', message);
    }
    if (reply.status >= 200 && reply.status < 300) return reply;
    const detail = reply.body?.error;
    const kind: KernelErrorKind = reply.status === 422 ? 'refused' : reply.status === 409 ? 'conflict' : 'http';
    throw new KernelError(kind, detail?.message || `Kernel answered ${reply.status}`, reply.status, detail?.code, reply.body?.diagnostics ?? [], reply.body);
  }

  const get = async <T>(path: string) => (await raw('GET', path)).body as T;
  const post = async <T>(path: string, body: unknown, signal?: AbortSignal) => (await raw('POST', path, body, signal)).body as T;
  const page = async <T>(path: string, options: PageOptions = {}, extra: Record<string, string | undefined> = {}): Promise<Page<T>> => {
    const reply = await raw('GET', `${path}${query({ ...extra, 'page[size]': options.size, 'page[after]': options.after })}`);
    return { items: reply.body as T[], next: nextCursor(reply.link) };
  };

  let analyzeController: AbortController | null = null;
  const project = (p: string) => `/projects/${seg(p)}`;
  const commit = (p: string, c: string) => `${project(p)}/commits/${seg(c)}`;
  const adia = (p: string) => `/adia/v1/projects/${seg(p)}`;

  return {
    getStatus: () => status,
    subscribeStatus(listener: (status: KernelStatus) => void): () => void {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    /** Asks the host (starting the kernel if needed) and publishes the answer. */
    async refreshStatus(retry?: boolean): Promise<KernelStatus> {
      try {
        setStatus(await transport.status(retry));
      } catch (error) {
        setStatus({ state: 'unavailable', reason: 'no-host', message: (error as Error).message });
      }
      return status;
    },

    externalAccess: () => get<ExternalAccess>('/adia/v1/external-access'),
    setExternalAccess: (options: ExternalAccessOptions) => post<ExternalAccess>('/adia/v1/external-access', options),

    health: () => get<HealthInfo>('/adia/v1/health'),
    kinds: () => get<KindInfo[]>('/adia/v1/kinds'),
    /** Empty from a kernel that has no such route. */
    quantities: () => get<Quantity[]>('/adia/v1/quantities').then(list => Array.isArray(list) ? list : [], (): Quantity[] => []),
    library: (parentId?: string) => get<{ elements: KernelElement[] }>(`/adia/v1/library${query({ parentId })}`),
    searchLibrary: (q: string, metaclass?: string, limit?: number) =>
      get<{ elements: KernelElement[] }>(`/adia/v1/library/search${query({ q, metaclass, limit })}`),

    /** A newer call cancels the one in flight, which rejects with kind `cancelled`. */
    async analyze(files: KernelFile[], method = false): Promise<AnalyzeResult> {
      analyzeController?.abort();
      const controller = new AbortController();
      analyzeController = controller;
      try {
        const result = await post<AnalyzeResult>('/adia/v1/analyze', method ? { files, checks: ['method'] } : { files }, controller.signal);
        if (controller.signal.aborted) throw new KernelError('cancelled', 'A newer analysis replaced this one');
        return result;
      } catch (error) {
        if (controller.signal.aborted) throw new KernelError('cancelled', 'A newer analysis replaced this one');
        throw error;
      }
    },
    /** An analysis of files that are only considered; it does not replace the one of the model. */
    preview: (files: KernelFile[], method = false) => post<AnalyzeResult>('/adia/v1/analyze', method ? { files, checks: ['method'] } : { files }),
    extractLibrary: (files: KernelFile[], elementId: string) => post<ExtractedLibrary>('/adia/v1/library/extract', { files, elementId }),
    edit: (files: KernelFile[], op: EditOp) => post<EditResult>('/adia/v1/edit', { files, op }),
    /** The property form of an element (`null`: the top level), and of one still to be made. */
    form: (files: KernelFile[], id: string | null) => post<ElementForm>('/adia/v1/form', { files, id }),
    draftForm: (files: KernelFile[], ownerId: string | null, kind: string) => post<ElementForm>('/adia/v1/form', { files, ownerId, kind }),
    choices: (files: KernelFile[], target: ChoiceTarget, field: string, path: string[] = []) =>
      post<{ groups: ChoiceGroup[] }>('/adia/v1/choices', { files, ...target, field, path }),
    evaluate: (files: KernelFile[], targetId: string, overrides?: Overrides, design?: DesignValues) =>
      post<EvaluateResult>('/adia/v1/evaluate', { files, targetId, overrides, design }),
    expression: (files: KernelFile[], contextId: string, expression: string, overrides?: Overrides) =>
      post<ExpressionResult>('/adia/v1/expression', { files, contextId, expression, overrides }),
    matrix: (files: KernelFile[], results?: CaseResults, design?: DesignValues) => post<MatrixResult>('/adia/v1/matrix', { files, results, design }),
    thread: (files: KernelFile[], external?: ExternalLink[]) => post<ThreadResult>('/adia/v1/thread', { files, external }),
    impact: (files: KernelFile[], id: string, direction: 'downstream' | 'upstream' | 'both', depth?: number, external?: ExternalLink[]) =>
      post<ImpactResult>('/adia/v1/impact', { files, id, direction, depth, external }),
    format: (files: KernelFile[]) => post<{ files: KernelFile[] }>('/adia/v1/format', { files }),

    // Configuration management: OMG Systems Modeling API paths.
    listProjects: (options?: PageOptions) => page<ApiRecord>('/projects', options),
    createProject: (body: Record<string, unknown>) => post<ApiRecord>('/projects', body),
    getProject: (p: string) => get<ApiRecord>(project(p)),
    deleteProject: async (p: string) => (await raw('DELETE', project(p))).body as ApiRecord,
    listBranches: (p: string, options?: PageOptions) => page<ApiRecord>(`${project(p)}/branches`, options),
    getBranch: (p: string, b: string) => get<ApiRecord>(`${project(p)}/branches/${seg(b)}`),
    createBranch: (p: string, body: Record<string, unknown>) => post<ApiRecord>(`${project(p)}/branches`, body),
    listTags: (p: string, options?: PageOptions) => page<ApiRecord>(`${project(p)}/tags`, options),
    getTag: (p: string, t: string) => get<ApiRecord>(`${project(p)}/tags/${seg(t)}`),
    createTag: (p: string, body: Record<string, unknown>) => post<ApiRecord>(`${project(p)}/tags`, body),
    listCommits: (p: string, options?: PageOptions) => page<ApiRecord>(`${project(p)}/commits`, options),
    getCommit: (p: string, c: string) => get<ApiRecord>(commit(p, c)),
    listElements: (p: string, c: string, options?: PageOptions) => page<ApiRecord>(`${commit(p, c)}/elements`, options),
    getElement: (p: string, c: string, e: string) => get<ApiRecord>(`${commit(p, c)}/elements/${seg(e)}`),
    listRelationships: (p: string, c: string, e: string, direction: 'in' | 'out' | 'both' = 'both', options?: PageOptions) =>
      page<ApiRecord>(`${commit(p, c)}/elements/${seg(e)}/relationships`, options, { direction }),
    listRoots: (p: string, c: string, options?: PageOptions) => page<ApiRecord>(`${commit(p, c)}/roots`, options),
    diff: (p: string, c: string, baseCommitId: string, options?: PageOptions) =>
      page<ApiRecord>(`${commit(p, c)}/diff`, options, { baseCommitId }),
    listQueries: (p: string, options?: PageOptions) => page<ApiRecord>(`${project(p)}/queries`, options),
    getQuery: (p: string, q: string) => get<ApiRecord>(`${project(p)}/queries/${seg(q)}`),
    createQuery: (p: string, body: Record<string, unknown>) => post<ApiRecord>(`${project(p)}/queries`, body),
    runQuery: (p: string, body: Record<string, unknown>) => post<ApiRecord[]>(`${project(p)}/query-results`, body),

    // ADIA extensions: the source of truth is text.
    commitFiles: (p: string, body: { branchId: string; description: string; author: string; files: KernelFile[]; attachments?: unknown; baseCommitId?: string }) =>
      post<ApiRecord>(`${adia(p)}/commits`, body),
    commitFilesOf: (p: string, c: string) => get<{ files: KernelFile[]; attachments?: unknown }>(`${adia(p)}/commits/${seg(c)}/files`),
    merge: (p: string, body: { sourceBranchId: string; targetBranchId: string; author: string }) =>
      post<MergeResult>(`${adia(p)}/merge`, body),
    getBundle: (p: string) => get<unknown>(`${adia(p)}/bundle`),
    putBundle: async (p: string, bundle: unknown) => (await raw('PUT', `${adia(p)}/bundle`, bundle)).body as unknown,
  };
}

export type KernelClient = ReturnType<typeof createKernelClient>;

let shared: KernelClient | null = null;
export function kernelClient(): KernelClient {
  return (shared ??= createKernelClient());
}
