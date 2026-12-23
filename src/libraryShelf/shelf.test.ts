import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const { createLibraryShelf } = createRequire(import.meta.url)('./shelf.cjs');

let root: string; let folder: string; let shelf: any;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "adia o'k ü-"));
  folder = path.join(root, 'libs');
  shelf = createLibraryShelf({ dataDir: path.join(root, 'data'), defaultFolder: folder });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const library = (more: object = {}) => ({
  name: 'Drives', version: '1.0.0', description: 'Motors we use.', uses: [{ name: 'Base Parts', version: '2.0.0' }],
  files: [{ path: 'Drives.sysml', text: 'library package Drives { part def Motor; }\n' }], ...more,
});
const save = (more: object = {}, replace?: boolean) => shelf.request({ action: 'save', library: library(more), replace });
const list = () => shelf.request({ action: 'list' });
const unpack = (fileName: string, content: string | Uint8Array) =>
  shelf.request({ action: 'unpack', fileName, base64: Buffer.from(content as any).toString('base64') });
const zipped = async (files: Record<string, string>) => {
  const zip = new JSZip();
  for (const [name, text] of Object.entries(files)) zip.file(name, text);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
};
const project = (more: object = {}) => JSON.stringify({ name: 'Drives', version: '1.0', ...more });
const meta = (more: object = {}) => JSON.stringify({ index: { Drives: 'a.sysml' }, ...more });

describe('library shelf', () => {
  it('saves, lists newest first, reads back the same and removes', async () => {
    expect(await list()).toMatchObject({ ok: true, folder, libraries: [], problems: [] });
    expect(await save()).toEqual({ ok: true });
    await save({ version: '1.10.0' });
    await save({ version: '1.2.0' });
    expect((await list()).libraries.map((item: any) => item.version)).toEqual(['1.10.0', '1.2.0', '1.0.0']);
    const read = await shelf.request({ action: 'read', name: 'Drives', version: '1.0.0' });
    expect(read.library).toEqual(library());
    expect(await shelf.request({ action: 'remove', name: 'Drives', version: '1.0.0' })).toEqual({ ok: true });
    expect((await shelf.request({ action: 'read', name: 'Drives', version: '1.0.0' })).code).toBe('NOT_FOUND');
    expect((await shelf.request({ action: 'remove', name: 'Drives', version: '1.0.0' })).code).toBe('NOT_FOUND');
    expect(readdirSync(folder).filter(name => name.endsWith('.tmp'))).toEqual([]);
  });

  it('refuses to replace a version unless it is said', async () => {
    await save();
    expect(await save({ description: 'other' })).toMatchObject({ ok: false, code: 'EXISTS' });
    expect(await save({ description: 'other' }, true)).toEqual({ ok: true });
    expect((await list()).libraries).toHaveLength(1);
    expect((await list()).libraries[0].description).toBe('other');
  });

  it('keeps names with spaces, quotes, unicode and characters Windows forbids apart', async () => {
    const names = ["My 'Parts'", 'Räder & Achsen', 'a<b>:c"d/e\\f|g?h*', 'CON', 'con', 'Fans', 'fans', 'x'.repeat(200), 'dot.'];
    for (const name of names) expect(await save({ name, uses: [] }), name).toEqual({ ok: true });
    for (const file of readdirSync(folder)) {
      expect(file).not.toMatch(/[<>:"/\\|?*]/);
      expect(Buffer.byteLength(file)).toBeLessThan(200);
    }
    expect(new Set(readdirSync(folder).map(file => file.toLowerCase())).size).toBe(names.length);
    for (const name of names) expect((await shelf.request({ action: 'read', name, version: '1.0.0' })).library.name).toBe(name);
  });

  it('refuses requests that are not a library', async () => {
    for (const bad of [null, {}, { action: 'nope' }, { action: 'toString' }, { action: 'save' }, { action: 'unpack' }]) {
      expect((await shelf.request(bad)).code).toBe('BAD_REQUEST');
    }
    for (const more of [{ name: '' }, { version: '1.0' }, { files: [] }, { files: [{ path: '../x.sysml', text: '' }] }, { files: [{ path: 'C:/x.sysml', text: '' }] },
      { files: [{ path: 'x.exe', text: '' }] }, { files: [{ path: 'a.sysml', text: '' }, { path: 'A.sysml', text: '' }] }, { uses: [{ name: 'x' }] }]) {
      expect((await save(more)).code, JSON.stringify(more)).toBe('BAD_REQUEST');
    }
    expect((await save({ files: [{ path: 'a.sysml', text: 'x'.repeat(33 * 1024 * 1024) }] })).code).toBe('TOO_LARGE');
  });

  it('writes an archive as KerML 10.3 describes it', async () => {
    const { fileName, base64 } = await shelf.request({ action: 'pack', library: library() });
    expect(fileName).toBe('Drives-1.0.0.kpar');
    const zip = await JSZip.loadAsync(Buffer.from(base64, 'base64'));
    expect(Object.keys(zip.files).sort()).toEqual(['.meta.json', '.project.json', 'Drives.sysml']);
    const about = JSON.parse(await zip.file('.meta.json')!.async('string'));
    expect(about).toMatchObject({ index: { Drives: 'Drives.sysml' }, includesDerived: false, includesImplied: false, checksum: { 'Drives.sysml': { algorithm: 'SHA256' } } });
    expect((await shelf.request({ action: 'unpack', fileName, base64 })).library).toEqual(library());
  });

  it('reads an archive of another tool: several files, extra fields, no checksum, version "1.0"', async () => {
    const reply = await unpack('other.kpar', await zipped({
      '.project.json': project({ description: 'd', license: 'x', usage: [{ resource: 'https://www.omg.org/spec/SysML/20250201/Systems-Library.kpar' }, { resource: 'https://example.com/Frames.kpar', versionConstraint: '2.1' }] }),
      '.meta.json': meta({ index: { Drives: 'sub/b.sysml' }, extra: true }), 'sub/b.sysml': 'package Drives;', 'a.kerml': '', 'notes.txt': 'n',
    }));
    expect(reply, JSON.stringify(reply)).toMatchObject({ ok: true, library: { name: 'Drives', version: '1.0.0', uses: [{ name: 'Frames', version: '2.1.0' }] } });
    expect(reply.library.files.map((file: any) => file.path)).toEqual(['sub/b.sysml', 'a.kerml']);
  });

  it('refuses a wrong checksum, a path out of the archive, too many files and a bomb', async () => {
    const good = { '.project.json': project(), '.meta.json': meta(), 'a.sysml': 'package Drives;' };
    expect((await unpack('x.kpar', await zipped({ ...good, '.meta.json': meta({ checksum: { 'a.sysml': { value: '00', algorithm: 'SHA256' } } }) }))).code).toBe('BAD_ARCHIVE');
    expect((await unpack('x.kpar', await zipped({ ...good, '../evil.sysml': 'package E;' }))).code).toBe('BAD_ARCHIVE');
    expect((await unpack('x.kpar', 'not a zip')).code).toBe('BAD_ARCHIVE');
    expect((await unpack('x.kpar', await zipped({ 'a.sysml': '' }))).code).toBe('BAD_ARCHIVE');
    const many = Object.fromEntries(Array.from({ length: 1101 }, (_, i) => [`f${i}.sysml`, '']));
    expect((await unpack('x.kpar', await zipped({ ...good, ...many }))).code).toBe('TOO_LARGE');
    expect((await unpack('x.kpar', await zipped({ ...good, 'big.sysml': ' '.repeat(33 * 1024 * 1024) }))).code).toBe('TOO_LARGE');
  }, 60_000);

  it('lists broken files as problems and goes on', async () => {
    await save();
    writeFileSync(path.join(folder, 'broken.kpar'), 'rubbish');
    writeFileSync(path.join(folder, 'copy.kpar'), readFileSync(path.join(folder, 'Drives-1.0.0.kpar')));
    writeFileSync(path.join(folder, 'readme.txt'), '');
    const reply = await list();
    expect(reply.libraries).toHaveLength(1);
    expect(reply.problems.map((item: any) => item.file).sort()).toEqual(['broken.kpar', 'copy.kpar']);
  });

  it('takes the name of a single text file from its root package', async () => {
    const text = "// package No {}\n/* package Neither */\nprivate import ISQ::*;\nlibrary package <'d'> 'My Drives' {\n  doc /* The motors\n   * we use. */\n  package Inner;\n}\n";
    const reply = await unpack('x.sysml', text);
    expect(reply, JSON.stringify(reply)).toMatchObject({ ok: true, library: { name: 'My Drives', version: '1.0.0', description: 'The motors\nwe use.', uses: [] } });
    expect(reply.library.files).toEqual([{ path: 'My Drives.sysml', text }]);
    expect(await unpack('p.kerml', 'package P { }')).toMatchObject({ ok: true, library: { name: 'P' } });
    expect((await unpack('two.sysml', 'package A; package B;')).message).toMatch(/2 root packages/);
    expect((await unpack('none.sysml', 'part def A;')).code).toBe('BAD_REQUEST');
    expect((await unpack('x.txt', 'package A;')).code).toBe('BAD_REQUEST');
  });

  it('changes the folder, and says when a chosen one is away', async () => {
    const other = path.join(root, 'share');
    expect((await shelf.request({ action: 'folder', path: other })).code).toBe('IO_ERROR');
    expect((await shelf.request({ action: 'folder', path: 'relative' })).code).toBe('BAD_REQUEST');
    mkdirSync(other);
    expect(await shelf.request({ action: 'folder', path: other })).toMatchObject({ ok: true, folder: other });
    await save();
    expect(existsSync(folder)).toBe(false);
    rmSync(other, { recursive: true });
    const away = await list();
    expect(away).toMatchObject({ ok: false, code: 'IO_ERROR', folder: other });
    expect(away.message).toContain(other);
    expect((await save()).code).toBe('IO_ERROR');
    expect(existsSync(other)).toBe(false);
    expect(await shelf.request({ action: 'folder', path: folder })).toMatchObject({ ok: true, folder });
  });

  it('asks the dialog on the desktop and ignores a path from the page', async () => {
    const picked = path.join(root, 'picked');
    mkdirSync(picked);
    let answer: string | null = picked;
    const desktop = createLibraryShelf({ dataDir: path.join(root, 'data'), defaultFolder: folder, pick: async () => answer });
    expect(await desktop.request({ action: 'folder', path: '/elsewhere' })).toMatchObject({ ok: true, folder: picked });
    answer = null;
    expect((await desktop.request({ action: 'folder' })).code).toBe('CANCELLED');
  });
});
