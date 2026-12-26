/**
 * Removes the tests for a latched arithmetic fault that cannot fail, because nothing can have latched one on any path
 * to them: an unreachable branch of the generated code. It reads only the regular form the generator writes and keeps
 * a test wherever it is in doubt. Used for charts with the newer operators (other charts keep their output).
 */

const NO_FAULT = 'instance->error_status == SM_ERR_NONE';
const FAULT = 'instance->error_status != SM_ERR_NONE';
const LATCHES = /\bSM_(?:Div|IDiv|Rem|Coerce_Integer|Coerce_Real|Range|Index|Fx_Div|Fx_Rem|Fx_Store|Fx_Range|Fx_Index)\(/;
/**
 * The path evaluation of a flow chart (sm_search loop): every latch ends the search, so what one segment latches is
 * not present in the others; and a path that completed latched nothing.
 */
const FLOW_LOOP = 'while (sm_search) {';
const FLOW_LIMIT = 'instance->error_status = SM_ERR_FLOW_LIMIT;';
const FLOW_CALL = /\bSM_Flow_(?:Outer|Inner|Default)_\d+\(/;
const FLOW_PATH = /\bsm_flow\w* == [1-9]\d*U/;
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

/**
 * The rows (from 1) of each source with a test for a latched fault that cannot fail. The generator keeps such tests in
 * the code of charts without the newer operators.
 */
export const settledFaultTestRows = (sources: readonly string[], integerMembers: ReadonlySet<string> = new Set()): Array<Set<number>> => {
  // A sum or product of a few integers is finite, and an integer store that saturates latches only what is not finite.
  const finite = (text: string): boolean => {
    let rest = text.replace(/\((?:double|u?int\d+_t|bool)\)/g, ' ')
      .replace(/instance->data\.(\w+)\b(?!\s*\[)/g, (match, member: string) => (integerMembers.has(member) ? ' 1 ' : match));
    if ((rest.match(/[-+*]/g) ?? []).length > 12) return false;
    rest = rest.replace(/\b\d{1,12}(?:\.\d{1,12})?(?:U|UL)?(?![\w.])/g, ' ');
    return /^[-+*()\s]*$/.test(rest);
  };
  const known = sources.map((source) => source.split('\n').map((row) => {
    const store = /^(\s*double sm_value = )SM_Coerce_Integer\(instance, (.*), -?[\d.]+, -?[\d.]+, false\);$/.exec(row);
    return store !== null && finite(store[2]) ? `${store[1]}${store[2]};` : row;
  }).join('\n'));
  return settledRows(known);
};

const settledRows = (sources: readonly string[]): Array<Set<number>> => {
  const lean = dropSettledFaultTests(sources, true, true);
  return sources.map((source, position) => {
    const before = source.split('\n').map((row) => row.trim());
    const after = lean[position].split('\n').map((row) => row.trim());
    const settled = new Set<number>();
    let at = 0;
    before.forEach((row, index) => {
      if (row === after[at]) at += 1;
      else if (row.replace(` && (${NO_FAULT})`, '') === after[at]) {
        settled.add(index + 1);
        at += 1;
      } else if (row === `if (${NO_FAULT}) {`) settled.add(index + 1);
    });
    // Rows that do not line up prove nothing.
    return at === after.length ? settled : new Set<number>();
  });
};

/** The dispatch of a layer: of consecutive tests of the one state read once, only one runs. */
const STATE_DISPATCH = /^\s*if \(active_state == SM_ST_\w+\) \{$/;

/**
 * `casesBreak`: a fault of one `switch` case ending in `break` does not reach the next case.
 * `dispatchExclusive`: nor does a fault of one state of a layer reach the dispatch of the next one.
 */
export const dropSettledFaultTests = (
  sources: readonly string[], casesBreak = false, dispatchExclusive = false,
): string[] => {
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
    // The search ends at the limit: nothing after it in the evaluation sees the error. Its caller does.
    if (text.includes(FLOW_LIMIT)) return dirty;
    for (const name of callsIn(text)) {
      if (state) raise(entered, name);
      if (latches.get(name) === true) state = true;
    }
    const assignment = /instance->error_status = (\w+)/.exec(text);
    // The fault reaction restores the error it was entered with.
    if (assignment !== null && assignment[1] !== 'latched_error') state = assignment[1] !== 'SM_ERR_NONE';
    return state;
  };

  const walk = (
    nodes: readonly Node[], start: boolean, rewrite: boolean, segmentSwitch = false, casesOfSwitch = false,
  ): { dirty: boolean; rows: string[] } => {
    let dirty = start;
    // What the cases that broke out of the switch have latched, and whether the previous statement was such a break.
    let left = false;
    let broke = false;
    let cleanFlow = false;
    let beforeDispatch: boolean | null = null;
    const rows: string[] = [];
    for (const node of nodes) {
      if ('line' in node) {
        beforeDispatch = null;
        const label = /^\s*(case\b.*|default):/.test(node.line);
        if (label) dirty = segmentSwitch || broke ? start : dirty || start;
        broke = casesOfSwitch && node.line.trim() === 'break;';
        if (broke) left = left || dirty;
        if (FLOW_CALL.test(node.line)) cleanFlow = !dirty;
        dirty = through(node.line, dirty);
        rows.push(node.line);
        continue;
      }
      const loop = /^\s*(for|while)\b/.test(node.branches[0].header);
      const dispatch = dispatchExclusive && node.branches.length === 1 && STATE_DISPATCH.test(node.branches[0].header);
      const carried: boolean = dirty;
      beforeDispatch = dispatch ? beforeDispatch ?? dirty : null;
      let pending: boolean = beforeDispatch ?? dirty;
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
        let inside = testsClean || (cleanFlow && FLOW_PATH.test(condition)) ? false : pending;
        const flowLoop = condition.trim() === FLOW_LOOP;
        if (loop && !flowLoop) inside = inside || walk(branch.body, inside, false).dirty;
        const result = walk(branch.body, inside, rewrite, condition.includes('switch (sm_segment)'),
          casesBreak && /^\s*switch\s*\(/.test(condition));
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
      dirty = exhaustive ? after : after || pending || ((loop || dispatch) && carried);
      rows.push(...(unwrapped ?? [...out, node.close]));
    }
    return { dirty: dirty || left, rows };
  };

  while (changed) {
    changed = false;
    for (const definition of all) {
      // Whether it can latch by itself, then what a latched fault reaches from here.
      const limits = files.some((rows, position) => definitions[position].includes(definition)
        && rows.slice(definition.from, definition.to + 1).some((row) => row.includes(FLOW_LIMIT)));
      if (walk(definition.body, false, false).dirty || limits) raise(latches, definition.name);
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
