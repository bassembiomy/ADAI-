/** Generate C/H audit: flags only the real dangling-target marker (not the legitimate X-Bridges float32 `#error` guard). */
export const DANGLING_TARGET_MARKER = 'Dangling transition target detected in generated code';

export const auditGeneratedFiles = (files: readonly { name: string; content: string }[]): string[] =>
  files
    .filter((file) => file.content.includes(DANGLING_TARGET_MARKER))
    .map((file) => `Dangling transition target in ${file.name}`);
