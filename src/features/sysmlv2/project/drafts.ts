/** Files with text typed in the v2 editor and not applied, so the app can warn before save, close or switch. */
let unapplied: string[] = [];

export const reportUnapplied = (paths: string[]) => { unapplied = paths; };
export const unappliedPaths = (): string[] => unapplied;
