import { afterEach, describe, expect, it, vi } from 'vitest';
import { openCodeReview, replaceQuestion } from './codeReviewClient';

afterEach(() => vi.unstubAllGlobals());

describe('code review client', () => {
  it('sends every file of the package to the main process', async () => {
    const invoke = vi.fn().mockResolvedValue({ ok: true, folder: '/f' });
    vi.stubGlobal('window', { electronAPI: { invoke } });
    const files = [{ name: 'production/a.c', content: 'a' }, { name: 'README.md', content: 'r' }];
    expect(await openCodeReview('P', files)).toEqual({ ok: true, folder: '/f' });
    expect(invoke).toHaveBeenCalledWith('code-review', { action: 'open', project: 'P', replace: false, files });
  });

  it('leaves out the copies of files that are in production too, but never a file that differs', async () => {
    const invoke = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('window', { electronAPI: { invoke } });
    await openCodeReview('P', [{ name: 'a.c', content: 'a' }, { name: 'b.c', content: 'other' }, { name: 'production/a.c', content: 'a' }, { name: 'production/b.c', content: 'b' }]);
    expect(invoke.mock.calls[0][1].files.map((file: { name: string }) => file.name)).toEqual(['b.c', 'production/a.c', 'production/b.c']);
  });

  it('says NO_HOST where nothing can open Visual Studio Code', async () => {
    vi.stubGlobal('window', {});
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    expect(await openCodeReview('P', [])).toMatchObject({ ok: false, code: 'NO_HOST' });
  });

  it('names at most ten files in the question', () => {
    const question = replaceQuestion(Array.from({ length: 13 }, (_, i) => `f${i}.c`));
    expect(question).toContain('f9.c');
    expect(question).not.toContain('f10.c');
    expect(question).toContain('and 3 more');
  });
});
