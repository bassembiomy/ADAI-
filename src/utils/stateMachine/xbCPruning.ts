/**
 * Production output of the X-Bridges C: only what the chart calls is kept (no dead code), and a function used by one
 * translation unit only has internal linkage (Rule 8.7). The exported renderers stay complete; test builds
 * (includeTestShims) keep every function external so that a harness can call it.
 */
export interface PrunableFile {
  name: string;
  content: string;
}

interface Definition {
  name: string;
  start: number;
  end: number;
  text: string;
}

/** Top-level `SM_XB_` function definitions: signature (possibly over several lines), `{` ... `}` in column one. */
const definitions = (source: string): Definition[] => [...source.matchAll(
  /^(?:static )?[A-Za-z_]\w* (SM_XB_\w+)\([^;{}]*\)\n\{\n(?:(?!\}).*\n)*\}\n\n?/gm,
)].map((match) => ({ name: match[1], start: match.index, end: match.index + match[0].length, text: match[0] }));

const references = (text: string): string[] => text.match(/\bSM_XB_\w+\b/g) ?? [];

const removePrototype = (header: string, name: string): string =>
  header.replace(new RegExp(`^[A-Za-z_]\\w* ${name}\\([^;{}]*\\);\\n`, 'm'), '');

const uses = (text: string, name: string): number => text.match(new RegExp(`\\b${name}\\b`, 'g'))?.length ?? 0;

/**
 * Removes what nothing uses any more: macros (Rule 2.5) and enumeration / result types (Rule 2.3) of the X-Bridges
 * files. A macro of the source file is visible there only; a declaration of the header everywhere.
 */
const removeUnused = (name: string, content: string, all: string): string => {
  const scope = name.endsWith('.c') ? content : all;
  let result = content.replace(
    /^#define (SM_(?:XB_SUPPORTS_\w+|XB_MAX_SAFE_INTEGER|isfinite|isnan|isinf|signbit))\b.*\n/gm,
    (line, macro: string) => (uses(scope, macro) > 1 ? line : ''),
  );
  if (name.endsWith('.h')) {
    let others = all;
    // The result structure first: it is the only user of the fault enumeration in the header.
    for (const type of ['SM_XB_NumericResult_t', 'SM_XB_Fault_t', 'SM_XB_Rounding_t', 'SM_XB_Overflow_t']) {
      if (uses(others, type) > 1) continue;
      const declaration = new RegExp(`^typedef (?:enum|struct) \\{\\n(?:    .*\\n)*\\} ${type};\\n\\n?`, 'm');
      result = result.replace(declaration, '');
      others = others.replace(declaration, '');
    }
  }
  return result.replace(/\n{3,}/g, '\n\n');
};

export const pruneXBridgesC = <T extends PrunableFile>(files: readonly T[]): T[] => {
  const content = new Map(files.map((file) => [file.name, file.content]));
  const core = content.get('sm_core.c');
  if (core === undefined || !content.has('sm_xbridges.h')) return [...files];
  let header = content.get('sm_xbridges.h')!;
  let helpers = content.get('sm_xbridges.c')!;
  let main = core;

  // Lifecycle and block helpers defined in sm_core.c.
  const local = definitions(main);
  let rest = main;
  for (const definition of [...local].reverse()) {
    rest = `${rest.slice(0, definition.start)}${rest.slice(definition.end)}`;
  }
  const used = new Set(references(rest));
  for (const definition of [...local].reverse()) {
    if (used.has(definition.name)) references(definition.text).forEach((name) => used.add(name));
  }
  for (const definition of [...local].reverse()) {
    if (!used.has(definition.name)) {
      main = `${main.slice(0, definition.start)}${main.slice(definition.end)}`;
    } else if (!definition.text.startsWith('static ')) {
      main = `${main.slice(0, definition.start)}static ${main.slice(definition.start)}`;
    }
    header = removePrototype(header, definition.name);
  }

  // Helpers of sm_xbridges.c: keep what the other files reach.
  const shared = definitions(helpers);
  const external = new Set(files
    .filter((file) => file.name !== 'sm_xbridges.c' && file.name !== 'sm_xbridges.h')
    .flatMap((file) => references(file.name === 'sm_core.c' ? main : file.content)));
  const reached = new Set(external);
  for (let grew = true; grew;) {
    const before = reached.size;
    shared.filter((definition) => reached.has(definition.name))
      .forEach((definition) => references(definition.text).forEach((name) => reached.add(name)));
    grew = reached.size !== before;
  }
  for (const definition of [...shared].reverse()) {
    if (!reached.has(definition.name)) {
      helpers = `${helpers.slice(0, definition.start)}${helpers.slice(definition.end)}`;
      header = removePrototype(header, definition.name);
    } else if (!external.has(definition.name)) {
      if (!definition.text.startsWith('static ')) {
        helpers = `${helpers.slice(0, definition.start)}static ${helpers.slice(definition.start)}`;
      }
      header = removePrototype(header, definition.name);
    }
  }

  content.set('sm_core.c', main);
  content.set('sm_xbridges.c', helpers);
  content.set('sm_xbridges.h', header);
  const all = [...content.values()].join('\n');
  return files.map((file) => ({
    ...file,
    content: file.name.startsWith('sm_xbridges.')
      ? removeUnused(file.name, content.get(file.name)!, all)
      : content.get(file.name)!,
  }));
};
