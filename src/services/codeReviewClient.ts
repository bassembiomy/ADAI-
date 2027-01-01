/**
 * Opens a generated C package for review in Visual Studio Code on this computer. Desktop: IPC to the main process.
 * Development server: `POST /code-review`. Anywhere else there is no folder to write: NO_HOST.
 */
import type { GeneratedFile } from './generatedTestsClient';

export interface CodeReviewReply {
  ok: boolean;
  /** Only without ok. EDITED: `files` were changed in the review folder and are only replaced when asked to. */
  code?: string;
  message?: string;
  folder?: string;
  files?: string[];
}

const noHost = (): CodeReviewReply => ({
  ok: false, code: 'NO_HOST', message: 'This page cannot open Visual Studio Code. Use the ADIA desktop application or the local development server.',
});
const isReply = (value: unknown): value is CodeReviewReply => typeof (value as CodeReviewReply | null)?.ok === 'boolean';

/** The package holds its C files twice, at the top and in `production`. One copy is enough to read. */
const withoutCopies = (files: readonly GeneratedFile[]): GeneratedFile[] => {
  const production = new Map(files.filter(file => file.name.startsWith('production/')).map(file => [file.name.slice('production/'.length), file.content]));
  return files.filter(file => production.get(file.name) !== file.content).map(({ name, content }) => ({ name, content }));
};

export const openCodeReview = async (project: string, files: readonly GeneratedFile[], replace = false): Promise<CodeReviewReply> => {
  const payload = { action: 'open', project, replace, files: withoutCopies(files) };
  try {
    const desktop = (window as unknown as { electronAPI?: { invoke?: (channel: string, payload: unknown) => Promise<unknown> } }).electronAPI?.invoke;
    const reply = desktop
      ? await desktop('code-review', payload)
      : await (await fetch('/code-review', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) })).json();
    return isReply(reply) ? reply : noHost();
  } catch {
    return noHost();
  }
};

/** The question before files that the reviewer changed are overwritten. */
export const replaceQuestion = (files: readonly string[]): string => {
  const shown = files.slice(0, 10).join('\n');
  const more = files.length > 10 ? `\nand ${files.length - 10} more` : '';
  return `These files in the review folder were changed after ADIA wrote them:\n\n${shown}${more}\n\nReplace them with the newly generated code? Your changes in them are lost.`;
};
