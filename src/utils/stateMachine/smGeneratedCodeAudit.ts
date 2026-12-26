/** Generate C/H audit: flags only the real dangling-target marker (not the legitimate X-Bridges float32 `#error` guard). */
export const DANGLING_TARGET_MARKER = 'Dangling transition target detected in generated code';

export const auditGeneratedFiles = (files: readonly { name: string; content: string }[]): string[] =>
  files
    .filter((file) => file.content.includes(DANGLING_TARGET_MARKER))
    .map((file) => `Dangling transition target in ${file.name}`);

/** C sources only: a command such as `production/*.c` in a Markdown report opens no comment. */
export const filesWithUnbalancedComments = (files: readonly { name: string; content: string }[]): string[] =>
  files
    .filter((file) => /\.(c|h|cpp|hpp|ino)$/i.test(file.name))
    .filter((file) => (file.content.match(/\/\*/g) ?? []).length !== (file.content.match(/\*\//g) ?? []).length)
    .map((file) => file.name);
