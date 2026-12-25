/**
 * Removes the tests for a latched arithmetic fault that cannot fail, because nothing can have latched one on any path
 * to them: an unreachable branch of the generated code. It reads only the regular form the generator writes and keeps
 * a test wherever it is in doubt. Used for charts with the newer operators (other charts keep their output).
 */

const NO_FAULT = 'instance->error_status == SM_ERR_NONE';
const FAULT = 'instance->error_status != SM_ERR_NONE';
const LATCHES = /\bSM_(?:Div|IDiv|Rem|Coerce_Integer|Coerce_Real)\(/;
const DEFINITION = /^(static )?[A-Za-z_][\w ]*?\*?\s*\b(\w+)\(.*\)$/;

interface Branch { header: string; body: Node[] }
type Node = { line: string } | { branches: Branch[]; close: string };

interface Definition {
  name: string;
  isStatic: boolean;
  /** Rows of the body in the file, both inclusive. */
  from: number;
  to: number;
  body: Node[];
}

const parseBody = (rows: readonly string[], start: number): { nodes: Node[]; next: number } => {
  const nodes: Node[] = [];
  let index = start;
  while (index < rows.length) {
    const text = rows[index].trim();
    if (text.startsWith('}')) break;
    if (!text.endsWith('{')) {
      nodes.push({ line: rows[index] });
      index += 1;
      continue;
    }
    const branches: Branch[] = [];
    let header = rows[index];
    for (;;) {
      const inner = parseBody(rows, index + 1);
      branches.push({ header, body: inner.nodes });
      index = inner.next;
      const closing = rows[index] ?? '';
      if (!closing.trim().endsWith('{')) {
        nodes.push({ branches, close: closing });
        index += 1;
        break;
      }
      header = closing;
    }
  }
  return { nodes, next: index };
};

const definitionsOf = (rows: readonly string[]): Definition[] => {
  const found: Definition[] = [];
  rows.forEach((row, index) => {
    const match = DEFINITION.exec(row);
    if (match === null || rows[index + 1] !== '{') return;
    const to = rows.indexOf('}', index + 2);
    found.push({
      name: match[2], isStatic: match[1] !== undefined, from: index + 2, to: to - 1,
      body: parseBody(rows.slice(index + 2, to), 0).nodes,
    });
  });
  return found;
};

export const dropSettledFaultTests = (sources: readonly string[]): string[] => {
  const files = sources.map((source) => source.split('\n'));
  const definitions = files.map(definitionsOf);
  const all = definitions.flat();
  const names = new Set(all.map((definition) => definition.name));
  const callsIn = (text: string): string[] => [...text.matchAll(/\b(\w+)\(/g)].map((match) => match[1])
    .filter((name) => names.has(name));
  // Whether a fault may be latched when the function is entered, and whether the function can latch one.
  const entered = new Map<string, boolean>(all.map((definition) => [definition.name, false]));
  const latches = new Map<string, boolean>(all.map((definition) => [definition.name, false]));
  // A function nothing here calls is an entry point: anything may be latched when it is called.
  const statements = files.flat().filter((row) => row.startsWith(' ')).join('\n');
  const internal = new Set(callsIn(statements));
  for (const definition of all) {
    if (!internal.has(definition.name)) entered.set(definition.name, true);
  }
  let changed = true;
  const raise = (map: Map<string, boolean>, name: string): void => {
    if (map.get(name) === false) {
      map.set(name, true);
      changed = true;
    }
  };

  /** Effect of an expression or statement on "a fault may be latched". */
  const through = (text: string, dirty: boolean): boolean => {
    let state = dirty || LATCHES.test(text);
    for (const name of callsIn(text)) {
      if (state) raise(entered, name);
      if (latches.get(name) === true) state = true;
    }
    const assignment = /instance->error_status = (\w+)/.exec(text);
    // The fault reaction restores the error it was entered with.
    if (assignment !== null && assignment[1] !== 'latched_error') state = assignment[1] !== 'SM_ERR_NONE';
    return state;
  };

  const walk = (nodes: readonly Node[], start: boolean, rewrite: boolean): { dirty: boolean; rows: string[] } => {
    let dirty = start;
    const rows: string[] = [];
    for (const node of nodes) {
      if ('line' in node) {
        const label = /^\s*(case\b.*|default):/.test(node.line);
        if (label) dirty = dirty || start;
        dirty = through(node.line, dirty);
        rows.push(node.line);
        continue;
      }
      const loop = /^\s*(for|while)\b/.test(node.branches[0].header);
      let pending = dirty;
      let after = false;
      let exhaustive = false;
      const out: string[] = [];
      let unwrapped: string[] | null = null;
      for (const branch of node.branches) {
        const condition = branch.header;
        const isElse = /}\s*else\s*{$/.test(condition);
        pending = through(condition.replace(/^\s*}\s*/, ''), pending);
        const testsClean = condition.includes(NO_FAULT) && !condition.includes('||');
        const testsFault = condition.includes(FAULT) && !condition.includes('&&');
        let inside = testsClean ? false : pending;
        if (loop) inside = inside || walk(branch.body, inside, false).dirty;
        const result = walk(branch.body, inside, rewrite);
        after = after || result.dirty;
        let header = condition;
        if (rewrite && !pending) {
          if (node.branches.length === 1 && condition.trim() === `if (${NO_FAULT}) {`
            && !result.rows.some((row) => /^\s*(?:const )?(?:double|bool|u?int\d+_t|SM_\w+_t) \w+/.test(row))) {
            const indent = condition.length - condition.trimStart().length;
            unwrapped = result.rows.map((row) => (row.startsWith(' '.repeat(indent + 4)) ? row.slice(4) : row));
          } else {
            header = condition.replace(` && (${NO_FAULT})`, '');
          }
        }
        out.push(header, ...result.rows);
        if (testsFault) pending = false;
        if (isElse) exhaustive = true;
      }
      dirty = exhaustive ? after : after || pending || (loop && dirty);
      rows.push(...(unwrapped ?? [...out, node.close]));
    }
    return { dirty, rows };
  };

  while (changed) {
    changed = false;
    for (const definition of all) {
      // Whether it can latch by itself, then what a latched fault reaches from here.
      if (walk(definition.body, false, false).dirty) raise(latches, definition.name);
      walk(definition.body, entered.get(definition.name)!, false);
    }
  }
  return files.map((file, position) => {
    const rows = [...file];
    for (const definition of [...definitions[position]].reverse()) {
      rows.splice(definition.from, definition.to - definition.from + 1,
        ...walk(definition.body, entered.get(definition.name)!, true).rows);
    }
    return rows.join('\n');
  });
};
