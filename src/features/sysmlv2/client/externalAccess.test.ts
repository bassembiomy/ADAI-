/** Real Java kernel: the second listener for outside tools. */
import http from 'node:http';
import { existsSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { kernelJar, startKernel, type KernelHandle } from '../kernel/kernelTestClient';

let kernel: KernelHandle;
let project = '';
const change = (body: unknown) => kernel.call('POST', '/adia/v1/external-access', body);

interface Answer { status: number; body: any }
function outside(port: number, method: string, path: string, token: string | null, body?: unknown, host?: string): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (token !== null) headers.authorization = `Bearer ${token}`;
    if (host) headers.host = host;
    const request = http.request({ host: '127.0.0.1', port, method, path, headers, agent: false }, response => {
      let text = '';
      response.on('data', chunk => { text += chunk; });
      response.on('end', () => resolve({ status: response.statusCode!, body: text ? JSON.parse(text) : null }));
    });
    request.on('error', reject);
    request.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

describe.skipIf(!existsSync(kernelJar))('external access (needs npm run kernel:build)', () => {
  beforeAll(async () => {
    kernel = await startKernel();
    project = (await kernel.call('POST', '/projects', { '@type': 'Project', name: 'thread' })).body['@id'];
  }, 90_000);
  afterAll(async () => { await kernel?.stop(); });

  it('is off until asked for', async () => {
    expect((await kernel.call('GET', '/adia/v1/external-access')).body).toEqual({ enabled: false, port: null, readOnly: true });
  });

  it('opens a read-only listener with its own token, shown only by the call that made it', async () => {
    const on = (await change({ enabled: true })).body;
    expect(on).toMatchObject({ enabled: true, readOnly: true });
    expect(on.port).toBeGreaterThan(0);
    expect(on.port).not.toBe(kernel.port);
    expect(on.token).toMatch(/^[0-9a-f]{64}$/);
    expect(on.token).not.toBe(kernel.token);
    expect((await kernel.call('GET', '/adia/v1/external-access')).body.token).toBeUndefined();
    expect((await change({ enabled: true })).body.token).toBeUndefined();

    const listed = await outside(on.port, 'GET', '/projects', on.token);
    expect(listed.status).toBe(200);
    expect(listed.body.map((p: any) => p['@id'])).toContain(project);
  });

  it('keeps the two tokens apart and has no internal routes', async () => {
    const { port, token } = (await change({ enabled: true, rotate: true })).body;
    expect((await outside(port, 'GET', '/projects', null)).status).toBe(401);
    expect((await outside(port, 'GET', '/projects', kernel.token)).status).toBe(401);
    expect((await kernel.call('GET', '/projects', undefined, { authorization: `Bearer ${token}` })).status).toBe(401);
    for (const [method, path] of [['GET', '/adia/v1/health'], ['POST', '/adia/v1/external-access'], ['POST', '/adia/v1/edit'],
      ['GET', `/adia/v1/projects/${project}/bundle`], ['PUT', `/adia/v1/projects/${project}/bundle`]]) {
      expect((await outside(port, method, path, token, method === 'GET' ? undefined : {})).status, `${method} ${path}`).toBe(404);
    }
  });

  it('refuses writes when read-only, allows queries, and writes only when told to', async () => {
    const { port, token } = (await change({ enabled: true, rotate: true })).body;
    for (const [method, path] of [['POST', '/projects'], ['PUT', `/projects/${project}`], ['DELETE', `/projects/${project}`],
      ['POST', `/projects/${project}/branches`], ['POST', `/projects/${project}/queries`]]) {
      const answer = await outside(port, method, path, token, { name: 'x' });
      expect([answer.status, answer.body.error.code], `${method} ${path}`).toEqual([403, 'READ_ONLY']);
    }
    // Reading by POST: the project has no commit yet, so the answer is "not found", not "forbidden".
    expect((await outside(port, 'POST', `/projects/${project}/query-results`, token, { '@type': 'Query' })).status).toBe(404);
    expect((await change({ enabled: true, readOnly: false })).body.readOnly).toBe(false);
    expect((await outside(port, 'POST', '/projects', token, { name: 'from outside' })).status).toBe(201);
    await change({ enabled: true });
    expect((await outside(port, 'POST', '/projects', token, { name: 'again' })).status).toBe(403);
  });

  it('checks the Host header and the body size', async () => {
    const { port, token } = (await change({ enabled: true, rotate: true })).body;
    expect((await outside(port, 'GET', '/projects', token, undefined, `evil.example:${port}`)).status).toBe(403);
    await change({ enabled: true, readOnly: false });
    const large = await outside(port, 'POST', '/projects', token, { name: 'x'.repeat(33 * 1024 * 1024) });
    expect(large.status).toBe(413);
  }, 60_000);

  it('a new token replaces the old one', async () => {
    const first = (await change({ enabled: true, rotate: true })).body;
    const second = (await change({ enabled: true, rotate: true })).body;
    expect(second.port).toBe(first.port);
    expect((await outside(first.port, 'GET', '/projects', first.token)).status).toBe(401);
    expect((await outside(first.port, 'GET', '/projects', second.token)).status).toBe(200);
  });

  it('closes the port when switched off', async () => {
    const { port, token } = (await change({ enabled: true, rotate: true })).body;
    expect((await change({ enabled: false })).body).toEqual({ enabled: false, port: null, readOnly: true });
    await expect(outside(port, 'GET', '/projects', token)).rejects.toThrow(/ECONNREFUSED/);
  });

  it('lists each relationship of an element once', async () => {
    const branch = (await kernel.call('GET', `/projects/${project}/branches`)).body[0]['@id'];
    const commit = (await kernel.call('POST', `/adia/v1/projects/${project}/commits`, { branchId: branch, description: 'd', author: 'a',
      files: [{ path: 'm.sysml', text: 'package P {\n\tpart def A;\n\tpart a : A;\n}\n' }] })).body['@id'];
    const { port, token } = (await change({ enabled: true, rotate: true })).body;
    const elements = (await outside(port, 'GET', `/projects/${project}/commits/${commit}/elements`, token)).body;
    const usage = elements.find((e: any) => e['@type'] === 'PartUsage');
    const found = (await outside(port, 'GET', `/projects/${project}/commits/${commit}/elements/${usage['@id']}/relationships?direction=out`, token)).body;
    expect(found.map((r: any) => r['@type'])).toContain('FeatureTyping');
    expect(new Set(found.map((r: any) => r['@id'])).size).toBe(found.length);
    await change({ enabled: false });
  });

  it('refuses a busy port or bad input and changes nothing', async () => {
    const busy = await change({ enabled: true, port: kernel.port });
    expect([busy.status, busy.body.error.code]).toEqual([409, 'PORT_IN_USE']);
    for (const bad of [{}, { enabled: 'yes' }, { enabled: true, port: 70000 }, { enabled: true, port: 1.5 }, { enabled: true, readOnly: 'no' }]) {
      expect((await change(bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await kernel.call('GET', '/adia/v1/external-access')).body.enabled).toBe(false);
  });
});
