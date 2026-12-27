// Every message code and refusal code the kernel sources emit must have its reason and repair.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startKernel, type KernelHandle } from './kernelTestClient';

let k: KernelHandle;
beforeAll(async () => { k = await startKernel(); }, 90_000);
afterAll(async () => { await k?.stop(); });

const sources = path.resolve(__dirname, '../../../../sysmlv2-kernel/src/main/java/com/adia/sysmlv2');
const java = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? java(path.join(dir, e.name)) : e.name.endsWith('.java') ? [path.join(dir, e.name)] : []);
const emitted = (pattern: RegExp) => new Set(java(sources)
  .filter((f) => !f.endsWith('Advice.java'))
  .flatMap((f) => [...readFileSync(f, 'utf8').matchAll(pattern)].map((m) => m[1])));

describe('advice covers the kernel sources', () => {
  it('has an entry for every diagnostic code', async () => {
    const codes = emitted(/(?:\b(?:error|warning|warn|info|report|missing)\(\s*(?:"(?:error|warning|info)",\s*)?|new Diagnostic\(\s*"\w+",\s*|Diagnostic\.(?:error|warning|info)\(\s*|String code = switch[^}]*?->\s*|\?\s*|:\s*)"([A-Z][A-Z_]{3,})"/g);
    const listed = new Set((await k.call('GET', '/adia/v1/rules')).body.map((r: any) => r.code));
    // Codes of failed requests, not of messages on a model.
    for (const request of ['TIMEOUT', 'TOO_COMPLEX', 'INTERNAL']) codes.delete(request);
    for (const code of ['ATTRIBUTE_UNTYPED', 'PORT_UNTYPED']) codes.add(code);
    expect([...codes].filter((c) => !listed.has(c))).toEqual([]);
    expect(codes.size).toBeGreaterThan(40);
  });

  it('explains every refusal of an edit', () => {
    const refusals = emitted(/(?:Edits\.refused\(|ApiException\(422,\s*)"([A-Z_]+)"/g);
    const advice = readFileSync(path.join(sources, 'validate/Advice.java'), 'utf8');
    expect([...refusals].filter((c) => !advice.includes(`refuse("${c}"`))).toEqual([]);
  });
});
