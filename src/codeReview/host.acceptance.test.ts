// The generated code opened for review in Visual Studio Code: what is written, what is started, and what is never overwritten.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const { createCodeReview, findVsCode } = createRequire(import.meta.url)('./host.cjs');
let root: string; let started: { program: string; args: string[]; env: Record<string, string | undefined> }[];
const gitPath = (() => { try { return execFileSync(process.platform === 'win32' ? 'where' : 'which', ['git'], { encoding: 'utf8' }).split(/\r?\n/)[0].trim(); } catch { return null; } })();
beforeEach(() => { root = mkdtempSync(path.join(tmpdir(), 'adia review ü-')); started = []; });
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

const host = (more: object = {}) => createCodeReview({
  folder: path.join(root, 'reviews'), dataDir: path.join(root, 'data'), env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  vscode: () => ({ path: '/apps/code', reason: null }), git: () => gitPath,
  launch: async (program: string, args: string[], options: any) => { started.push({ program, args, env: options.env }); }, ...more,
});
const files = (body = 'int a;\n') => [{ name: 'production/statechart.c', content: body }, { name: 'production/statechart.h', content: '#pragma once\n' }, { name: 'README.md', content: 'read\n' }];
const open = (review: any, list: object[] = files(), more: object = {}) => review.request({ action: 'open', project: 'Air Fryer', files: list, ...more });

describe('review of generated code in Visual Studio Code', () => {
  it('writes the package into a folder of the project and opens that folder in a new window', async () => {
    const reply = await open(host());
    expect(reply, JSON.stringify(reply)).toMatchObject({ ok: true });
    expect(reply.folder).toBe(path.join(root, 'reviews', 'Air Fryer'));
    expect(readFileSync(path.join(reply.folder, 'production/statechart.c'), 'utf8')).toBe('int a;\n');
    expect(started).toHaveLength(1);
    expect(started[0].program).toBe('/apps/code');
    expect(started[0].args).toEqual(['--new-window', reply.folder]);
    // ADIA may itself run as Node.js; Visual Studio Code would then start as Node.js too.
    expect(Object.keys(started[0].env)).not.toContain('ELECTRON_RUN_AS_NODE');
  });

  it.skipIf(!gitPath)('makes the folder a git repository and never commits, so that Source Control shows what changed since the last commit', async () => {
    const review = host();
    const { folder } = await open(review);
    const git = (...args: string[]) => execFileSync(gitPath!, ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', ...args], { cwd: folder, encoding: 'utf8' });
    expect(existsSync(path.join(folder, '.git'))).toBe(true);
    expect(git('status', '--porcelain', '-uall')).toContain('?? production/statechart.c');
    git('add', '-A'); git('commit', '-q', '-m', 'reviewed');
    const again = await open(review, files('int b;\n'));
    expect(again, JSON.stringify(again)).toMatchObject({ ok: true });
    expect(git('status', '--porcelain').trim()).toBe('M production/statechart.c');
    expect(git('log', '--oneline').trim().split('\n')).toHaveLength(1);
  });

  it('works without git and says so', async () => {
    const reply = await open(host({ git: () => null }));
    expect(reply).toMatchObject({ ok: true });
    expect(existsSync(path.join(reply.folder, '.git'))).toBe(false);
    expect(reply.message).toMatch(/git/i);
  });

  it('does not overwrite what the reviewer wrote, unless told to', async () => {
    const review = host();
    const { folder } = await open(review);
    const mine = path.join(folder, 'production/statechart.c');
    writeFileSync(mine, 'int a; // why not static?\n');
    writeFileSync(path.join(folder, 'notes.txt'), 'my notes');
    started = [];
    // The same code again: nothing would be lost by opening, and the edit stays.
    const refused = await open(host(), files('int b;\n'));
    expect(refused).toMatchObject({ ok: false, code: 'EDITED', files: ['production/statechart.c'] });
    expect(readFileSync(mine, 'utf8')).toContain('why not static');
    expect(started).toHaveLength(0);
    const same = await open(host());
    expect(same, JSON.stringify(same)).toMatchObject({ ok: true });
    expect(readFileSync(mine, 'utf8')).toContain('why not static');
    const replaced = await open(host(), files('int b;\n'), { replace: true });
    expect(replaced).toMatchObject({ ok: true });
    expect(readFileSync(mine, 'utf8')).toBe('int b;\n');
    expect(readFileSync(path.join(folder, 'notes.txt'), 'utf8')).toBe('my notes');
  });

  it('takes away files that are no longer generated, but only its own', async () => {
    const review = host();
    const { folder } = await open(review);
    writeFileSync(path.join(folder, 'production', 'mine.c'), 'x');
    await open(review, files().slice(0, 1));
    expect(existsSync(path.join(folder, 'README.md'))).toBe(false);
    expect(existsSync(path.join(folder, 'production', 'mine.c'))).toBe(true);
  });

  it('does not take over a folder it did not make', async () => {
    const folder = path.join(root, 'reviews', 'Air Fryer');
    mkdirSync(path.join(folder, 'production'), { recursive: true });
    writeFileSync(path.join(folder, 'production', 'statechart.c'), 'older work');
    expect(await open(host())).toMatchObject({ ok: false, code: 'EDITED', files: ['production/statechart.c'] });
    expect(readFileSync(path.join(folder, 'production', 'statechart.c'), 'utf8')).toBe('older work');
  });

  it('refuses names that leave the folder or that Visual Studio Code or git would act on', async () => {
    for (const name of ['../out.c', '/abs.c', 'C:/x.c', 'a\\..\\b.c', 'production/../../x.c', '.vscode/tasks.json', 'production/.git/config', 'a//b.c', 'nul.c', 'a.c ', 'a:b.c', '']) {
      expect(await open(host(), [{ name, content: 'x' }]), name).toMatchObject({ ok: false, code: 'BAD_REQUEST' });
    }
    expect(await open(host(), [...files(), files()[0]])).toMatchObject({ ok: false, code: 'BAD_REQUEST' });
    for (const bad of [null, {}, { action: 'run' }, { action: 'open', project: 'x' }, { action: 'open', project: 'x', files: [] }, { action: 'open', project: 'x', files: [{ name: 'a.c' }] }]) {
      expect(await host().request(bad)).toMatchObject({ ok: false, code: 'BAD_REQUEST' });
    }
    expect(started).toHaveLength(0);
  });

  it('makes a folder name from any project name, inside the reviews folder', async () => {
    for (const project of ['..', '../../etc', 'a/b', 'CON', 'x:y*?', '', '   ', 'end.']) {
      const reply = await open(host(), files(), { project });
      expect(reply, project).toMatchObject({ ok: true });
      expect(path.dirname(reply.folder), project).toBe(path.join(root, 'reviews'));
      expect(path.basename(reply.folder), project).toMatch(/^[^.<>:"/\\|?*][^<>:"/\\|?*]*$/);
      expect(path.basename(reply.folder), project).not.toMatch(/^(con|nul)$|[. ]$/i);
    }
  });

  it('writes nothing when Visual Studio Code is not installed, and says when it cannot be started', async () => {
    const none = await open(host({ vscode: () => ({ path: null, reason: 'Visual Studio Code was not found.' }) }));
    expect(none).toMatchObject({ ok: false, code: 'NOT_FOUND', message: expect.stringContaining('Visual Studio Code') });
    expect(existsSync(path.join(root, 'reviews'))).toBe(false);
    const broken = await open(host({ launch: async () => { throw new Error('spawn EACCES'); } }));
    expect(broken).toMatchObject({ ok: false, code: 'NOT_STARTED', message: expect.stringContaining('EACCES') });
  });

  it('finds the program itself, never a batch file', () => {
    const windows = { LOCALAPPDATA: path.join(root, 'local'), ProgramFiles: path.join(root, 'pf'), PATH: '' };
    expect(findVsCode({ env: windows, platform: 'win32' })).toMatchObject({ path: null, reason: expect.stringMatching(/Visual Studio Code/) });
    const exe = path.join(root, 'local', 'Programs', 'Microsoft VS Code', 'Code.exe');
    mkdirSync(path.dirname(exe), { recursive: true }); writeFileSync(exe, '');
    expect(findVsCode({ env: windows, platform: 'win32' }).path).toBe(exe);
    if (process.platform === 'win32') return;
    const bin = path.join(root, 'bin'); mkdirSync(bin); writeFileSync(path.join(bin, 'code'), ''); chmodSync(path.join(bin, 'code'), 0o755);
    expect(findVsCode({ env: { PATH: `relative:${bin}` }, platform: 'linux' }).path).toBe(path.join(bin, 'code'));
  });
});
