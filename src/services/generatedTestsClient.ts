/**
 * Runs the unit tests of a generated C package on this computer. Desktop: IPC to the main process. Development server:
 * `POST /generated-tests`. Anywhere else there is no compiler to reach: NO_HOST.
 */
export interface GeneratedFile { name: string; content: string }

export interface GeneratedTestsReply {
  ok: boolean;
  /** Only without ok: what kept the tests from running to their end. */
  code?: string;
  message?: string;
  /** Messages of the compiler. */
  output?: string;
  compiler?: string;
  compileMs?: number;
  runMs?: number;
  planned?: number;
  passed?: number;
  failed?: number;
  failures?: Array<{ id: string; message: string }>;
}

const noHost = (): GeneratedTestsReply => ({
  ok: false, code: 'NO_HOST', message: 'This page has no access to a C compiler. Use the ADIA desktop application or the local development server.',
});
const isReply = (value: unknown): value is GeneratedTestsReply => typeof (value as GeneratedTestsReply | null)?.ok === 'boolean';

export const hasGeneratedTests = (files: readonly GeneratedFile[]): boolean => files.some((file) => file.name === 'tests/test_main.c');

const send = async (payload: unknown): Promise<GeneratedTestsReply> => {
  try {
    const desktop = (window as unknown as { electronAPI?: { invoke?: (channel: string, payload: unknown) => Promise<unknown> } }).electronAPI?.invoke;
    const reply = desktop
      ? await desktop('generated-tests', payload)
      : await (await fetch('/generated-tests', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) })).json();
    return isReply(reply) ? reply : noHost();
  } catch {
    return noHost();
  }
};

const standardOf = (files: readonly GeneratedFile[]): string => {
  try {
    return String(JSON.parse(files.find((file) => file.name === 'verification/test_manifest.json')!.content).verification.cStandard);
  } catch {
    return 'c11';
  }
};

/** Aborting the signal stops the compiler or the tests; the reply is then CANCELLED. */
export const runGeneratedTests = async (files: readonly GeneratedFile[], signal?: AbortSignal): Promise<GeneratedTestsReply> => {
  const stop = () => { void send({ action: 'cancel' }); };
  signal?.addEventListener('abort', stop);
  try {
    return await send({
      action: 'run', standard: standardOf(files),
      files: files.filter((file) => /^(production|tests)\/[^/]+\.[ch]$/.test(file.name)).map(({ name, content }) => ({ name, content })),
    });
  } finally {
    signal?.removeEventListener('abort', stop);
  }
};

export const RESULTS_FILE = 'verification/unit_test_results.md';

const seconds = (ms?: number) => (ms === undefined ? '-' : `${(ms / 1000).toFixed(1)} s`);

/** The result as a document of the package. */
export const renderTestResults = (reply: GeneratedTestsReply, files: readonly GeneratedFile[], at: Date): string => {
  let hash = 'unknown';
  try {
    hash = String(JSON.parse(files.find((file) => file.name === 'verification/test_manifest.json')!.content).modelHash);
  } catch { /* no manifest */ }
  const verdict = !reply.ok ? 'NOT COMPLETED' : reply.failed === 0 ? 'PASS' : 'FAIL';
  return [
    '# Unit test results', '',
    'Written by Run tests in ADIA after the package was generated: `sm_testing_report.md` still shows the state before this run.', '',
    `- Result: ${verdict}`, `- Tests passed: ${reply.passed ?? 0}`, `- Tests failed: ${reply.failed ?? 0}`, `- Tests in the package: ${reply.planned ?? 'unknown'}`,
    `- Date: ${at.toISOString()}`, `- Compiler: ${reply.compiler ?? 'none'}`, `- Compile time: ${seconds(reply.compileMs)}`, `- Run time: ${seconds(reply.runMs)}`,
    `- Model hash (SHA-256): ${hash}`, '',
    ...(reply.ok ? [] : ['## Why it did not complete', '', reply.message ?? '', '']),
    ...(reply.output ? ['```', reply.output, '```', ''] : []),
    ...(reply.failures?.length ? ['## Failed tests', '', ...reply.failures.map((failure) => `- \`${failure.id}\`: ${failure.message}`), ''] : []),
    '## What this shows', '',
    'The generated C was compiled and run on this computer. The expected values come from the simulation of ADIA, so a pass shows that the',
    'C code behaves like the simulated chart. It does not show that the chart meets its requirements, nor anything about the target MCU:',
    'timing, drivers and stack need tests on the board. It is not a certificate.', '',
  ].join('\n');
};
