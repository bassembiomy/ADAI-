/**
 * Design link adapter for C source files: the constants an embedded program is built with (#define, const and other
 * file-scope objects with an initial value, enumerators, members of initialised structures). It reads only.
 *
 * A requirement is judged with these numbers, so a value is given only when it is certain; otherwise it is refused with
 * the reason. Nothing is compiled and nothing is started: the files are preprocessed and scanned here.
 *
 * Assumed of the compiler: char is 8, short 16, int 32, long long 64 bits, two's complement. Whether char is signed and
 * whether long is 32 or 64 bits is not assumed. A result that overflows, or that depends on the width of int or long
 * (wrap around of unsigned, ~ of an unsigned, ...), is refused. A floating constant with f keeps its written decimal
 * value (0.15f is 0.15) and is refused where the single precision of the compiler would give a different number.
 * Targets with a 16-bit int are not detected.
 *
 * Conditions the read files do not decide (names they do not define can come from the build options) are followed on
 * every branch; a name has a value only if all branches give it the same one.
 *
 * Usage: node csource.cjs <request.json> <response.json>
 */
const fs = require('fs');
const path = require('path');

const LIMITS = {
  files: 200, inclusions: 600, bytes: 32 * 1024 * 1024, depth: 40, expanded: 4000, nesting: 150,
  work: 4_000_000, variants: 8, names: 5000, statement: 60_000, messages: 40,
};

class Failure extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const fail = (code, message) => { throw new Failure(code, message); };

/** No value for one name; the message is the reason. */
class Refusal extends Error {}
const refuse = reason => { throw new Refusal(reason); };

const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const short = text => (text.length > 80 ? `${text.slice(0, 77)}...` : text);
const isName = t => typeof t === 'string' && /^[A-Za-z_$\u0080-\uffff]/.test(t) && !/^(u8|[uUL])?["']/.test(t);

// ---- text to lines of tokens -------------------------------------------------------------------------

function decode(buffer) {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return buffer.toString('utf16le', 2);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer); } catch { return buffer.toString('latin1'); }
}

const TOKEN = new RegExp([
  /(\n)/, /([ \t\r\f\v\u00a0\ufeff]+)/, /(\/\/[^\n]*)/, /(\/\*[\s\S]*?(?:\*\/|$))/,
  /(\.?[0-9](?:[eEpP][+-]|'?[0-9A-Za-z_]|\.)*)/, /((?:u8|[uUL])?"(?:\\.|[^"\\\n])*"|(?:u8|[uUL])?'(?:\\.|[^'\\\n])*')/,
  /([A-Za-z_$\u0080-\uffff][A-Za-z0-9_$\u0080-\uffff]*)/,
  /(<<=|>>=|\.\.\.|->|\+\+|--|<<|>>|<=|>=|==|!=|&&|\|\||\+=|-=|\*=|\/=|%=|&=|\^=|\|=|##|::|[\s\S])/,
].map(r => r.source).join('|'), 'g');

/** The logical lines: { tokens, lines (source line of each token), fnLike (a #define with parameters) }. */
function tokenise(text) {
  // Lines ending in a backslash are joined; starts[i] is the source line on which joined line i begins.
  const starts = [];
  const joined = [];
  let open = false;
  text.replace(/\r\n?/g, '\n').split('\n').forEach((line, i) => {
    const continued = /\\[ \t]*$/.test(line);
    const part = continued ? line.replace(/\\[ \t]*$/, '') : line;
    if (open) joined[joined.length - 1] += part;
    else { joined.push(part); starts.push(i + 1); }
    open = continued;
  });
  const source = joined.join('\n');
  const result = [];
  let current = { tokens: [], lines: [], fnLike: false };
  let row = 0;
  const push = () => {
    if (current.tokens.length) result.push(current);
    current = { tokens: [], lines: [], fnLike: false };
  };
  TOKEN.lastIndex = 0;
  let match;
  while ((match = TOKEN.exec(source))) {
    if (match[1]) { push(); row++; continue; }
    if (match[2] || match[3]) continue;
    if (match[4]) { for (let i = 0; i < match[4].length; i++) if (match[4][i] === '\n') row++; continue; }
    const { tokens } = current;
    let token = match[0];
    if (token === '<' && tokens.length === 2 && tokens[0] === '#' && tokens[1] === 'include') {
      const end = source.indexOf('>', TOKEN.lastIndex);
      if (end >= 0 && !source.slice(TOKEN.lastIndex, end).includes('\n')) {
        token = source.slice(match.index, end + 1);
        TOKEN.lastIndex = end + 1;
      }
    }
    tokens.push(token);
    current.lines.push(starts[row]);
    if (tokens.length === 3 && tokens[0] === '#' && tokens[1] === 'define' && source[TOKEN.lastIndex] === '(') current.fnLike = true;
  }
  push();
  return result;
}

/** Directives and text as a tree, so that a conditional is one node. */
function treeOf(lines) {
  const root = [];
  const stack = [];
  let nodes = root;
  for (const line of lines) {
    const [hash, word = ''] = line.tokens;
    if (hash !== '#') { nodes.push({ kind: 'text', line }); continue; }
    const directive = { kind: word, rest: line.tokens.slice(2), line: line.lines[0], fnLike: line.fnLike };
    if (word === 'if' || word === 'ifdef' || word === 'ifndef') {
      const node = { kind: 'cond', branches: [{ ...directive, nodes: [] }] };
      nodes.push(node);
      stack.push({ node, parent: nodes });
      nodes = node.branches[0].nodes;
    } else if (word === 'elif' || word === 'elifdef' || word === 'elifndef' || word === 'else') {
      if (!stack.length) continue;
      const branch = { ...directive, nodes: [] };
      stack[stack.length - 1].node.branches.push(branch);
      nodes = branch.nodes;
    } else if (word === 'endif') {
      if (stack.length) nodes = stack.pop().parent;
    } else {
      nodes.push(directive);
    }
  }
  return root;
}

// ---- types and numbers -------------------------------------------------------------------------------

const integer = (bits, unsigned, rank, fixed = false) => ({ bits, unsigned, rank, fixed });
const INT = integer(32, false, 3);
const UINT = integer(32, true, 3);
const LONG = integer(32, false, 4);
const ULONG = integer(32, true, 4);
const LLONG = integer(64, false, 5);
const ULLONG = integer(64, true, 5, true);
// unsigned long with long long: unsigned long long where long is 64 bits, else long long. Only what is the same in both.
const WIDE = integer(63, true, 5);
const SCHAR = integer(8, false, 1);
const UCHAR = integer(8, true, 1, true);
const SHORT = integer(16, false, 2);
const USHORT = integer(16, true, 2, true);
const CHAR = { bits: 8, unsigned: false, rank: 1, plain: true };
const BOOL = { bits: 1, unsigned: true, rank: 0, bool: true };
// bool can also be a type of the program's own, so that only 0 and 1 are certain.
const NAMED_BOOL = { ...BOOL, named: true };
const FLOAT = { float: 32 };
const DOUBLE = { float: 64 };
const STDINT = {
  int8_t: SCHAR, uint8_t: UCHAR, int16_t: SHORT, uint16_t: USHORT, int32_t: INT, uint32_t: integer(32, true, 3, true),
  int64_t: LLONG, uint64_t: ULLONG, size_t: ULONG,
};
const TYPE_WORDS = new Set(['void', 'char', 'short', 'int', 'long', 'signed', 'unsigned', 'float', 'double', '_Bool', 'bool']);

function builtin(words) {
  const count = w => words.filter(x => x === w).length;
  if (count('void')) return null;
  if (count('_Bool')) return BOOL;
  if (count('bool')) return NAMED_BOOL;
  if (count('float')) return FLOAT;
  if (count('double')) return count('long') ? null : DOUBLE;
  const unsigned = count('unsigned') > 0;
  if (count('char')) return unsigned ? UCHAR : count('signed') ? SCHAR : CHAR;
  if (count('short')) return unsigned ? USHORT : SHORT;
  if (count('long') > 1) return unsigned ? ULLONG : LLONG;
  if (count('long')) return unsigned ? ULONG : LONG;
  return unsigned ? UINT : INT;
}

const minOf = t => (t.unsigned ? 0n : -(1n << BigInt(t.bits - 1)));
const maxOf = t => (1n << BigInt(t.unsigned ? t.bits : t.bits - 1)) - 1n;
const fits = (n, t) => n >= minOf(t) && n <= maxOf(t);
const whole = (t, v) => ({ t, v });
const real = (t, v, s) => {
  const value = t.float === 32 ? Math.fround(v) : v;
  if (!Number.isFinite(value) || !Number.isFinite(s)) refuse('the floating point result is not a finite number');
  return { t, v: value, s };
};
const truth = x => {
  if (!x.t.float) return x.v !== 0n;
  if ((x.v !== 0) !== (x.s !== 0)) refuse('the result depends on the precision of float');
  return x.v !== 0;
};

function convert(x, t, explicit = false) {
  if (t.bool) {
    const value = truth(x) ? 1n : 0n;
    if (t.named && !explicit && (x.t.float ? x.v !== Number(value) : x.v !== value)) refuse('a bool that is given another value than 0 or 1');
    return whole(t, value);
  }
  if (t.float) {
    if (x.t.float) return real(t, x.v, x.s);
    const n = Number(x.v);
    if (BigInt(n) !== x.v || (t.float === 32 && Math.fround(n) !== n)) refuse(`${x.v} has no exact floating point value`);
    return real(t, n, n);
  }
  let n = x.v;
  if (x.t.float) {
    const a = Math.trunc(x.v);
    if (a !== Math.trunc(x.s)) refuse('the integer part depends on the precision of float');
    n = BigInt(a);
  }
  if (t.plain && (n < 0n || n > 127n)) refuse(`${n} in a char depends on whether char is signed`);
  if (!fits(n, t)) {
    if (!(explicit && !x.t.float && t.unsigned && t.fixed)) refuse(`${x.t.float ? x.s : n} does not fit ${t.unsigned ? 'an unsigned' : 'a signed'} ${t.bits}-bit type`);
    n = BigInt.asUintN(t.bits, n);
  }
  return whole(t, n);
}

// In #if all integers are intmax_t or uintmax_t.
const promote = (x, pp) => {
  if (x.t.float) return x;
  if (pp) return whole(x.t.unsigned && x.t.rank >= 3 ? ULLONG : LLONG, x.v);
  return x.t.rank < INT.rank ? whole(INT, x.v) : x;
};

function common(a, b) {
  if (a.float || b.float) return a.float === 64 || b.float === 64 ? DOUBLE : FLOAT;
  if (a.unsigned === b.unsigned) return a.rank > b.rank || (a.rank === b.rank && (a.fixed || !b.fixed)) ? a : b;
  const [u, s] = a.unsigned ? [a, b] : [b, a];
  if (u.rank >= s.rank) return u;
  if (u.rank === LONG.rank && s.rank === LLONG.rank) return WIDE;
  if (s.bits > u.bits) return s;
  return s.rank === LONG.rank ? ULONG : ULLONG;
}

/** A result of integer arithmetic in type t. Only unsigned long long has a wrap around that is the same everywhere. */
function result(t, n) {
  if (fits(n, t)) return whole(t, n);
  if (t.unsigned && t.bits === 64) return whole(t, BigInt.asUintN(64, n));
  return refuse(t.unsigned ? 'the unsigned arithmetic wraps around, which depends on the width of the type' : 'the arithmetic overflows');
}

function unary(op, operand, pp) {
  if (op === '!') return whole(INT, truth(operand) ? 0n : 1n);
  const x = promote(operand, pp);
  if (op === '+') return x;
  if (op === '-') return x.t.float ? real(x.t, -x.v, -x.s) : result(x.t, -x.v);
  if (x.t.float) refuse('~ of a floating point number');
  if (!x.t.unsigned) return whole(x.t, -x.v - 1n);
  if (x.t.bits !== 64) refuse('~ of an unsigned number depends on the width of the type');
  return whole(x.t, maxOf(x.t) - x.v);
}

function binary(op, left, right, pp) {
  let a = promote(left, pp);
  let b = promote(right, pp);
  if (op === '<<' || op === '>>') {
    if (a.t.float || b.t.float) refuse('shift of a floating point number');
    if (b.v < 0n || b.v >= BigInt(a.t.bits)) refuse(`shift by ${b.v} bits of a ${a.t.bits}-bit number`);
    if (a.v < 0n) refuse('shift of a negative number');
    return result(a.t, op === '<<' ? a.v << b.v : a.v >> b.v);
  }
  const t = common(a.t, b.t);
  const to = x => (t.float ? convert(x, t) : x.v >= 0n || !t.unsigned ? convert(x, t) : t.bits === 64 ? whole(t, BigInt.asUintN(64, x.v))
    : refuse('a negative number becomes unsigned, and the result depends on the width of the type'));
  a = to(a);
  b = to(b);
  const compare = {
    '<': (x, y) => x < y, '>': (x, y) => x > y, '<=': (x, y) => x <= y, '>=': (x, y) => x >= y, '==': (x, y) => x === y, '!=': (x, y) => x !== y,
  };
  if (compare[op]) {
    const exact = compare[op](a.v, b.v);
    if (t.float && compare[op](a.s, b.s) !== exact) refuse('the comparison depends on the precision of float');
    return whole(INT, exact ? 1n : 0n);
  }
  if (t.float) {
    const f = { '+': (x, y) => x + y, '-': (x, y) => x - y, '*': (x, y) => x * y, '/': (x, y) => x / y }[op];
    if (!f) refuse(`${op} of a floating point number`);
    if (op === '/' && (b.v === 0 || b.s === 0)) refuse('division by zero');
    return real(t, f(a.v, b.v), f(a.s, b.s));
  }
  if ((op === '/' || op === '%') && b.v === 0n) refuse('division by zero');
  if (op === '%' && !t.unsigned && b.v === -1n && a.v === minOf(t)) refuse('the arithmetic overflows');
  const f = {
    '+': () => a.v + b.v, '-': () => a.v - b.v, '*': () => a.v * b.v, '/': () => a.v / b.v, '%': () => a.v % b.v,
    '&': () => a.v & b.v, '|': () => a.v | b.v, '^': () => a.v ^ b.v,
  };
  return result(t, f[op]());
}

function numberOf(token) {
  const text = token.replace(/'/g, '');
  const int = /^(0[xX][0-9a-fA-F]+|0[bB][01]+|0[0-7]*|[1-9][0-9]*)([uU](?:ll|LL|[lL])?|(?:ll|LL|[lL])[uU]?)?$/.exec(text);
  if (int) {
    const digits = int[1];
    const decimal = !digits.startsWith('0');
    const n = /^0[0-7]+$/.test(digits) ? BigInt(`0o${digits.slice(1)}`) : BigInt(digits);
    const suffix = (int[2] ?? '').toLowerCase();
    const u = suffix.includes('u');
    const longs = suffix.replace('u', '').length;
    let types = [INT, UINT, LONG, ULONG, LLONG, ULLONG].filter(t => t.rank >= (longs === 2 ? 5 : longs === 1 ? 4 : 3));
    if (u) types = types.filter(t => t.unsigned);
    else if (decimal) types = types.filter(t => !t.unsigned);
    const t = types.find(type => fits(n, type));
    return t ? whole(t, n) : refuse(`the number ${token} is too large`);
  }
  const float = /^((?:[0-9]+\.[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?|[0-9]+[eE][+-]?[0-9]+)([fF]?)$/.exec(text);
  if (float) return real(float[2] ? FLOAT : DOUBLE, Number(float[1]), Number(float[1]));
  return refuse(`the number ${token} is of a kind ADIA does not read`);
}

function characterOf(token) {
  const body = /^'([\s\S]*)'$/.exec(token)?.[1];
  const escapes = { n: 10, t: 9, r: 13, a: 7, b: 8, f: 12, v: 11, '\\': 92, "'": 39, '"': 34, '?': 63 };
  let code = null;
  if (body?.length === 1 && body !== '\\') code = body.charCodeAt(0);
  else if (body?.length === 2 && body[0] === '\\' && own(escapes, body[1])) code = escapes[body[1]];
  else if (/^\\[0-7]{1,3}$/.test(body ?? '')) code = parseInt(body.slice(1), 8);
  else if (/^\\x[0-9a-fA-F]{1,2}$/.test(body ?? '')) code = parseInt(body.slice(2), 16);
  if (code === null || code > 127) refuse(`ADIA cannot tell the number of the character ${token}`);
  return whole(INT, BigInt(code));
}

// ---- expressions -------------------------------------------------------------------------------------

const PRECEDENCE = [['||'], ['&&'], ['|'], ['^'], ['&'], ['==', '!='], ['<', '>', '<=', '>='], ['<<', '>>'], ['+', '-'], ['*', '/', '%']];
const LEVEL = new Map(PRECEDENCE.flatMap((ops, i) => ops.map(op => [op, i])));

/**
 * Parses tokens into a function that gives the value. names(name) gives the value of an identifier, typeOf(words) the type
 * of a cast. Parts that have no value only refuse when they are evaluated.
 */
function compile(tokens, { names, typeOf, pp }) {
  let at = 0;
  let depth = 0;
  const bad = () => refuse(tokens.length ? 'it is not a constant expression' : 'it has no value');
  const never = reason => () => refuse(reason);
  const skipParens = () => {
    let level = 0;
    do {
      const t = tokens[at++];
      if (t === undefined) bad();
      if (t === '(') level++;
      else if (t === ')') level--;
    } while (level > 0);
  };
  const castType = () => {
    if (pp || tokens[at] !== '(') return null;
    const words = [];
    let i = at + 1;
    for (; isName(tokens[i]) && words.length < 8; i++) words.push(tokens[i]);
    if (!words.length || tokens[i] !== ')') return null;
    const type = typeOf(words);
    if (type) at = i + 1;
    return type;
  };
  const primary = () => {
    const token = tokens[at++];
    if (token === undefined) return bad();
    if (typeof token === 'object') return () => token.value;
    if (token === '(') {
      const inner = conditional();
      if (tokens[at++] !== ')') bad();
      return inner;
    }
    if (/^\.?[0-9]/.test(token)) return () => numberOf(token);
    if (token.startsWith("'")) return () => characterOf(token);
    if (/^(u8|[uUL])?["']/.test(token)) {
      while (/^(u8|[uUL])?"/.test(tokens[at] ?? '')) at++;
      return never(token.includes('"') ? 'it is a text, not a number' : `ADIA cannot tell the number of the character ${token}`);
    }
    if (token === 'sizeof' || token === '_Alignof' || token === 'offsetof') {
      if (tokens[at] === '(') skipParens();
      else primary();
      return never(`it uses ${token}, which depends on the compiler`);
    }
    if (!isName(token)) return bad();
    if (tokens[at] === '(') { skipParens(); return never(`it calls ${token}(), whose value ADIA cannot know`); }
    if (tokens[at] === '[' || tokens[at] === '.' || tokens[at] === '->') return never(`it reads an element or member of ${token}`);
    return () => names(token);
  };
  const prefix = () => {
    if (++depth > LIMITS.nesting) refuse('the expression is nested too deeply');
    const token = tokens[at];
    let node;
    if (token === '-' || token === '+' || token === '!' || token === '~') {
      at++;
      const operand = prefix();
      node = () => unary(token, operand(), pp);
    } else {
      const type = castType();
      if (type) {
        const operand = prefix();
        node = () => (type.refused ? refuse(type.refused) : convert(operand(), type, true));
      } else node = primary();
    }
    depth--;
    return node;
  };
  const logical = (op, a, b) => () => {
    const decided = op === '||';
    let left;
    try { left = truth(a()); } catch (error) {
      // In #if an operand the files do not decide does not matter if the other one decides alone.
      if (pp && error instanceof Refusal && truth(b()) === decided) return whole(INT, decided ? 1n : 0n);
      throw error;
    }
    if (left === decided) return whole(INT, decided ? 1n : 0n);
    return whole(INT, truth(b()) ? 1n : 0n);
  };
  const operators = level => {
    let node = prefix();
    let length = 0;
    for (;;) {
      const op = tokens[at];
      const next = typeof op === 'string' ? LEVEL.get(op) : undefined;
      if (next === undefined || next < level) return node;
      if (++length > 600) refuse('the expression is too long');
      at++;
      const left = node;
      const right = operators(next + 1);
      node = op === '||' || op === '&&' ? logical(op, left, right) : () => binary(op, left(), right(), pp);
    }
  };
  function conditional() {
    const condition = operators(0);
    if (tokens[at] !== '?') return condition;
    at++;
    const yes = conditional();
    if (tokens[at++] !== ':') bad();
    const no = conditional();
    return () => {
      // Both are needed: the type of the result is that of both together.
      const a = yes();
      const b = no();
      const chosen = truth(condition()) ? a : b;
      const t = common(promote(a, pp).t, promote(b, pp).t);
      return t.unsigned && !t.float && chosen.v < 0n ? refuse('a negative number becomes unsigned') : convert(chosen, t);
    };
  }
  const node = conditional();
  if (at !== tokens.length) bad();
  return node;
}

/** The number to show for a value. */
function shown(x) {
  if (x.t.float) {
    if (Math.abs(x.v - x.s) > 1e-6 * Math.max(Math.abs(x.v), Math.abs(x.s))) refuse('the result depends on the precision of float');
    return x.s;
  }
  const n = Number(x.v);
  return Number.isSafeInteger(n) ? n : refuse(`${x.v} is too large to be passed on exactly`);
}

// ---- the names, with what may differ between builds --------------------------------------------------

/** A map that can be set back, so that the branches of a condition start from the same names. */
class Table {
  constructor() { this.map = new Map(); this.journals = []; this.version = 0; }

  get(key) { return this.map.get(key); }

  set(key, value) {
    const journal = this.journals[this.journals.length - 1];
    if (journal && !journal.has(key)) journal.set(key, this.map.get(key));
    this.put(key, value);
  }

  put(key, value) {
    if (value === undefined) this.map.delete(key);
    else this.map.set(key, value);
    this.version++;
  }

  begin() { this.journals.push(new Map()); }

  /** Takes back the changes since begin() and returns them. */
  end() {
    const journal = this.journals.pop();
    const changes = new Map();
    for (const [key, old] of journal) { changes.set(key, this.map.get(key)); this.put(key, old); }
    return changes;
  }

  /** Joins the branches: a name has everything that it has at the end of any of them. */
  merge(branches, never) {
    const keys = new Set(branches.flatMap(b => [...b.changes.keys()]));
    for (const key of keys) {
      const variants = new Map();
      for (const { changes, when } of branches) {
        const changed = changes.has(key);
        for (const v of (changed ? changes.get(key) : this.map.get(key)) ?? [never]) {
          const id = identity(v);
          if (!variants.has(id) && variants.size < LIMITS.variants) variants.set(id, changed ? { ...v, when: v.when ? short(`${when} and ${v.when}`) : when } : v);
        }
      }
      const list = [...variants.values()];
      this.set(key, list.length === 1 && list[0].never ? undefined : list);
    }
  }
}

function identity(v) {
  if (v.never) return 'never';
  if (v.gone) return 'undef';
  if (v.body) return `m${v.fn ? '(' : ''} ${v.body.join(' ')}`;
  if (v.value) return `v ${v.value.t.float ?? ''} ${v.value.t.bits}${v.value.t.unsigned} ${v.value.v} ${v.value.s} ${v.changes}`;
  if (v.type) return `t ${JSON.stringify(v.type)}`;
  return `e ${v.error}`;
}

// ---- reading -----------------------------------------------------------------------------------------

const QUALIFIERS = new Set(['const', 'volatile', 'static', 'extern', 'register', 'inline', '__inline', '__inline__', '_Thread_local', 'constexpr',
  'restrict', '__restrict', 'auto', '__const', '__volatile__', '__I', '__O', '__IO', '__IM', '__OM', '__IOM', 'PROGMEM', '_Noreturn', '__extension__']);
const ATTRIBUTES = new Set(['__attribute__', '__attribute', '__declspec', '_Alignas', 'alignas', '__asm__', '__asm', 'asm', '_Pragma', '__pragma']);

/** Without __attribute__((...)) and the like, and without "@ address". */
function stripped(tokens) {
  const result = [];
  let reshaped = false;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i].t;
    // A keyword such as PROGMEM may also stand after the name.
    if (QUALIFIERS.has(t) && t !== 'const' && t !== 'volatile' && [undefined, '=', '[', ','].includes(tokens[i + 1]?.t)) continue;
    const attribute = ATTRIBUTES.has(t) && tokens[i + 1]?.t === '(';
    const standard = t === '[' && tokens[i + 1]?.t === '[';
    if (attribute || standard || (t === '@' && tokens[i + 1])) {
      let level = 0;
      let j = i + (standard ? 0 : 1);
      do {
        const inner = tokens[j]?.t;
        if (inner === '(' || inner === '[') level++;
        else if (inner === ')' || inner === ']') level--;
        else if (attribute && /^(__)?(mode|vector_size)(__)?$/.test(inner)) reshaped = true;
        j++;
      } while (level > 0 && j < tokens.length);
      i = j - 1;
      continue;
    }
    result.push(tokens[i]);
  }
  return { tokens: result, reshaped };
}

/** The parts of a list, split at the commas that are in no bracket. */
function split(tokens, separator = ',') {
  const parts = [[]];
  let level = 0;
  for (const token of tokens) {
    if (token.t === '(' || token.t === '{' || token.t === '[') level++;
    else if (token.t === ')' || token.t === '}' || token.t === ']') level--;
    if (level === 0 && token.t === separator) parts.push([]);
    else parts[parts.length - 1].push(token);
  }
  return parts;
}

function closing(tokens, open) {
  let level = 0;
  for (let i = open; i < tokens.length; i++) {
    const t = tokens[i].t;
    if (t === '(' || t === '{' || t === '[') level++;
    else if (t === ')' || t === '}' || t === ']') { if (--level === 0) return i; }
  }
  return tokens.length;
}

class Reader {
  constructor(source) {
    this.source = path.resolve(source);
    this.plainC = /\.[ch]$/i.test(source);
    this.macros = new Table();
    this.symbols = new Table();
    this.order = new Set();
    this.files = [this.source];
    this.parsed = new Map();
    this.messages = new Set();
    this.overridable = new Set();
    this.bytes = 0;
    this.inclusions = 0;
    this.work = 0;
    this.memo = new Map();
    this.memoVersion = '';
    this.resolving = new Set();
    this.scan = { statement: [], depth: 0, skipping: false, externs: 0, taint: null, lost: false };
    if (this.plainC) this.macros.set('__cplusplus', [{ gone: true }]);
  }

  say(message) { if (this.messages.size < LIMITS.messages) this.messages.add(message); }

  at(file, line) { return `${path.basename(file)}:${line}`; }

  // ---- files ------------------------------------------------------------------------------------------

  load(file) {
    let entry = this.parsed.get(file);
    if (entry) return entry;
    const { size } = fs.statSync(file);
    this.bytes += size;
    if (this.bytes > LIMITS.bytes || this.parsed.size >= LIMITS.files) fail('NO_VALUE', 'The source and what it includes are too large for ADIA to read');
    const tree = treeOf(tokenise(decode(fs.readFileSync(file))));
    entry = { tree, guard: guardOf(tree) };
    this.parsed.set(file, entry);
    return entry;
  }

  include(node, file, depth) {
    let [name] = node.rest;
    if (!/^["<]/.test(name ?? '')) name = this.expand(node.rest, 'text').join('');
    const quoted = /^"(.*)"$/.exec(name);
    let found = null;
    if (quoted) {
      const relative = quoted[1].replace(/\\/g, '/');
      found = [path.dirname(file), path.dirname(this.source)].map(folder => path.resolve(folder, relative))
        .find(candidate => { try { return fs.statSync(candidate).isFile(); } catch { return false; } });
    }
    if (!found) {
      if (name !== '<stdint.h>' && name !== '<stdbool.h>') this.say(`not found: ${name}, what it defines is unknown`);
      if (this.scan.statement.length) this.scan.taint = `a file that was not found is included inside it (${name})`;
      return;
    }
    if (depth >= LIMITS.depth || ++this.inclusions > LIMITS.inclusions) fail('NO_VALUE', 'The files include each other too often or too deeply for ADIA to follow');
    if (!this.files.includes(found)) this.files.push(found);
    this.file(found, depth + 1);
  }

  file(file, depth) {
    const { tree, guard } = this.load(file);
    // "#pragma once" is noted among the macros, so that it holds only in the branches that read the file.
    if (this.macros.get(`#once ${file}`)?.every(v => v.body)) return;
    if (guard) {
      const variants = this.macros.get(guard.name);
      if (variants?.every(v => v.body)) return;
      // Not (or not in every build) included yet: its content has been read once after this in every build.
      if (!variants || variants.some(v => v.never)) { this.run(guard.nodes, file, depth); return; }
    }
    this.run(tree, file, depth);
  }

  // ---- preprocessing ----------------------------------------------------------------------------------

  /** Returns true if an #error was reached, i.e. no build gets here. */
  run(nodes, file, depth) {
    let error = false;
    for (const node of nodes) {
      if (node.kind === 'text') this.text(node.line, file);
      else if (node.kind === 'cond') error = this.condition(node, file, depth) || error;
      else if (node.kind === 'define') this.define(node, file);
      else if (node.kind === 'undef') { if (node.rest[0]) this.macros.set(node.rest[0], [{ gone: true, file, line: node.line }]); }
      else if (node.kind === 'include') this.include(node, file, depth);
      else if (node.kind === 'pragma') { if (node.rest[0] === 'once') this.macros.set(`#once ${file}`, [{ body: [] }]); }
      else if (node.kind === 'error') {
        error = true;
        if (!this.macros.journals.length) this.say(`the build stops at the #error at ${this.at(file, node.line)}`);
      }
      else if (node.kind === 'include_next' || node.kind === 'import') this.say(`not found: #${node.kind} at ${this.at(file, node.line)}, what it defines is unknown`);
    }
    return error;
  }

  define(node, file) {
    const [name, ...rest] = node.rest;
    if (!isName(name)) return;
    let body = rest;
    let fn = false;
    if (node.fnLike) { fn = true; body = rest.slice(rest.indexOf(')') + 1); }
    const old = this.macros.get(name);
    const variant = { body, fn, file, line: node.line };
    if (old?.length === 1 && old[0].body && identity(old[0]) !== identity(variant)) this.say(`${name} is defined again at ${this.at(file, node.line)}; the later definition is used`);
    this.macros.set(name, [variant]);
    this.order.add(name);
  }

  /** true, false, or null when the files do not decide. */
  test(branch, file) {
    const { kind, rest } = branch;
    if (kind === 'else') return true;
    const defined = name => {
      const variants = this.macros.get(name);
      if (variants?.every(v => v.body)) return true;
      return variants?.every(v => v.gone) ? false : null;
    };
    if (kind.endsWith('def')) {
      const is = defined(rest[0]);
      return is === null || kind === 'ifdef' || kind === 'elifdef' ? is : !is;
    }
    try {
      const tokens = [];
      for (let i = 0; i < rest.length; i++) {
        if (rest[i] !== 'defined') { tokens.push(rest[i]); continue; }
        const parens = rest[i + 1] === '(';
        const name = rest[i + (parens ? 2 : 1)];
        const is = defined(name);
        tokens.push(is === null ? `__adia_unknown_${name}` : { value: whole(INT, is ? 1n : 0n) });
        i += parens ? 3 : 1;
      }
      const expanded = this.expand(tokens, 'value', true);
      const node = compile(expanded, { pp: true, typeOf: () => null, names: name => refuse(`${name} is not defined in the files`) });
      return truth(node());
    } catch (error) {
      if (error instanceof Refusal) return null;
      throw error;
    }
  }

  condition(node, file, depth) {
    const [first] = node.branches;
    // #ifndef X / #define X v / #endif: v, unless the build sets X.
    const fallback = node.branches.length === 1 && first.nodes.length === 1 && first.nodes[0].kind === 'define' && negated(first);
    if (fallback && first.nodes[0].rest[0] === fallback && !this.macros.get(fallback) && first.nodes[0].rest.length > 1) {
      this.define(first.nodes[0], file);
      if (!this.overridable.has(fallback)) {
        this.overridable.add(fallback);
        this.say(`${fallback} has the value written at ${this.at(file, first.nodes[0].line)} under #ifndef: a build option or a file that was not found could override it`);
      }
      return false;
    }
    const alternatives = [];
    const before = [];
    let complete = false;
    for (const branch of node.branches) {
      const is = this.test(branch, file);
      if (is === false) { before.push(`not (${text(branch)})`); continue; }
      const here = is === null && branch.kind !== 'else' ? text(branch) : null;
      const when = short([...before, here].filter(Boolean).join(' and ') || 'otherwise');
      alternatives.push({ nodes: branch.nodes, when });
      if (is) { complete = true; break; }
      before.push(`not (${text(branch)})`);
    }
    if (!complete) alternatives.push({ nodes: [], when: short(before.join(' and ') || 'otherwise') });
    if (alternatives.length === 1) return this.run(alternatives[0].nodes, file, depth);
    return this.alternatives(alternatives, file, depth);
  }

  alternatives(alternatives, file, depth) {
    const { scan } = this;
    const start = { statement: scan.statement, length: scan.statement.length, depth: scan.depth, skipping: scan.skipping, externs: scan.externs, taint: scan.taint, lost: scan.lost };
    const results = alternatives.map(({ nodes, when }) => {
      this.macros.begin();
      this.symbols.begin();
      const error = this.run(nodes, file, depth);
      const end = { ...scan, tail: scan.statement === start.statement ? scan.statement.slice(start.length) : scan.statement, same: scan.statement === start.statement };
      const macros = this.macros.end();
      const symbols = this.symbols.end();
      start.statement.length = start.length;
      Object.assign(scan, { statement: start.statement, depth: start.depth, skipping: start.skipping, externs: start.externs, taint: start.taint, lost: start.lost });
      return { when, error, end, macros, symbols };
    });
    const possible = results.some(r => !r.error) ? results.filter(r => !r.error) : results;
    this.macros.merge(possible.map(r => ({ when: r.when, changes: r.macros })), { never: true });
    this.symbols.merge(possible.map(r => ({ when: r.when, changes: r.symbols })), { never: true });

    // Where the scanner goes on. The branches should leave the code in the same place.
    const ends = possible.map(r => r.end);
    const pending = e => (e.skipping ? '' : `${e.same} ${e.tail.map(x => x.t).join(' ')}`);
    const longest = ends.reduce((a, b) => (b.tail.length > a.tail.length ? b : a));
    scan.statement = longest.same ? start.statement.concat(longest.tail) : longest.tail;
    scan.depth = longest.depth;
    scan.skipping = longest.skipping;
    scan.externs = ends.find(e => e.externs !== start.externs)?.externs ?? start.externs;
    scan.taint = ends.find(e => e.taint)?.taint ?? null;
    scan.lost = ends.some(e => e.lost);
    if (new Set(ends.map(e => `${e.depth} ${e.skipping}`)).size > 1) this.lose(file, 'braces differ between the branches of a condition');
    if (new Set(ends.map(pending)).size > 1 && scan.statement.length) scan.taint = 'it is written differently depending on a condition the files do not decide';
    return results.every(r => r.error);
  }

  // ---- macro expansion --------------------------------------------------------------------------------

  /**
   * Textual replacement of the object-like macros. mode 'text' leaves a macro that differs between builds as it is;
   * mode 'value' replaces it by its value if all builds agree, else refuses. done: the tokens are already replaced, only
   * the macros that differ between builds are left to do (a name that refers to itself must not be replaced again).
   */
  expand(tokens, mode, pp = false, done = false) {
    const out = [];
    const active = new Set();
    let cycle = false;
    const version = `${this.macros.version} ${this.symbols.version}`;
    if (this.memoVersion !== version) { this.memo.clear(); this.memoVersion = version; }
    const emit = token => {
      if (out.length >= LIMITS.expanded || ++this.work > LIMITS.work) {
        if (mode === 'text') { out.overflow = true; return; }
        refuse('the macros expand to more than ADIA follows');
      }
      out.push(token);
    };
    const one = token => {
      if (out.overflow) return;
      const variants = typeof token === 'string' ? this.macros.get(token) : undefined;
      if (!variants || !variants.some(v => v.body) || (done && variants.length === 1)) { emit(token); return; }
      if (variants.length > 1) {
        if (mode === 'text') emit(token);
        else emit({ value: this.agreed(token, variants, pp) });
        return;
      }
      const [{ body, fn }] = variants;
      if (fn) { emit(token); return; }
      if (active.has(token)) { cycle = true; emit(token); return; }
      if (active.size > LIMITS.nesting) refuse('the macros refer to each other too deeply');
      const key = `${mode}${pp} ${token}`;
      const known = this.memo.get(key);
      if (known) { for (const t of known) emit(t); return; }
      const start = out.length;
      const cycleBefore = cycle;
      cycle = false;
      active.add(token);
      for (const t of body) one(t);
      active.delete(token);
      if (!cycle && !out.overflow) this.memo.set(key, out.slice(start));
      cycle = cycle || cycleBefore;
    };
    try { for (const token of tokens) one(token); } catch (error) {
      if (mode !== 'text' || !(error instanceof Refusal)) throw error;
      return tokens.slice();
    }
    return out.overflow ? tokens.slice() : out;
  }

  /** The value of a macro that has several definitions, used inside another expression. */
  agreed(name, variants, pp) {
    const differ = () => refuse(`${name} has no certain value: ${this.describe(name, variants)}`);
    const atomic = body => body.length === 1 || (body[0] === '(' && closing(body.map(t => ({ t })), 0) === body.length - 1);
    if (!variants.every(v => v.body && !v.fn && atomic(v.body)) || this.resolving.has(name)) differ();
    this.resolving.add(name);
    try {
      const values = variants.map(v => this.evaluate(v.body, pp));
      if (new Set(values.map(value => identity({ value }))).size > 1) differ();
      return values[0];
    } finally {
      this.resolving.delete(name);
    }
  }

  evaluate(tokens, pp = false, done = false) {
    const expanded = this.expand(tokens, 'value', pp, done);
    return compile(expanded, { pp, typeOf: words => this.typeOf(words), names: name => this.symbolValue(name, true) })();
  }

  // ---- looking a name up ------------------------------------------------------------------------------

  describe(name, variants) {
    return variants.map(v => {
      const what = v.never || v.gone ? 'no value' : v.body ? short(v.body.join(' ') || '(empty)') : v.value ? String(v.value.t.float ? v.value.s : v.value.v) : v.error;
      const where = [v.file && this.at(v.file, v.line), v.when && `if ${v.when}`].filter(Boolean).join(' ');
      return where ? `${what} (${where})` : what;
    }).join(' or ');
  }

  /** The value of an object or enumerator. constant: for use in an expression, where a changeable object has none. */
  symbolValue(name, constant) {
    const variants = this.symbols.get(name);
    if (!variants) {
      if (name === 'true' || name === 'false') return whole(INT, name === 'true' ? 1n : 0n);
      if (this.macros.get(name)?.some(v => v.body)) refuse(`${name} depends on itself or is a macro that takes arguments`);
      refuse(`${name} is not defined in the files that were read`);
    }
    if (variants.length > 1) {
      if (variants.some(v => !v.value) || new Set(variants.map(v => (constant ? identity(v) : shown(v.value)))).size > 1) refuse(`${name} has no certain value: ${this.describe(name, variants)}`);
    }
    const [variant] = variants;
    if (!variant.value) refuse(`${name}: ${variant.error}`);
    if (constant && variants.some(v => v.changes)) refuse(`it uses ${name}, which the program can change`);
    return variant.value;
  }

  /** { value, variant } of a name as it is at the end of the source; throws a Refusal with the reason. */
  lookup(name) {
    const macro = this.macros.get(name);
    // "#define X X" leaves X what it is.
    if (macro?.some(v => v.body) && !(macro.length === 1 && macro[0].body?.join(' ') === name)) {
      if (macro.some(v => !v.body)) refuse(`it has a value only in some builds: ${this.describe(name, macro)}`);
      const values = macro.map(v => {
        try {
          if (v.fn) refuse('it is a macro that takes arguments, not a value');
          return this.evaluate(macro.length === 1 ? [name] : v.body);
        } catch (error) {
          if (error instanceof Refusal && macro.length > 1) refuse(`${error.message}; ${this.describe(name, macro)}`);
          throw error;
        }
      });
      const numbers = values.map(shown);
      if (new Set(numbers).size > 1) refuse(`it differs between builds: ${this.describe(name, macro)}`);
      return { value: numbers[0], variant: macro[0] };
    }
    if (!this.symbols.get(name)) refuse(macro?.every(v => v.gone) ? 'it is not defined at the end of the source (#undef)' : 'there is no constant of this name in the files that were read');
    return { value: shown(this.symbolValue(name, false)), variant: this.symbols.get(name)[0] };
  }

  // ---- declarations -----------------------------------------------------------------------------------

  lose(file, why) {
    if (!this.scan.lost) this.say(`ADIA cannot follow the code of ${path.basename(file)} (${why}); declarations after that point are not read`);
    this.scan.lost = true;
  }

  reset() { Object.assign(this.scan, { statement: [], taint: null, skipping: false }); }

  text(line, file) {
    const { scan } = this;
    for (let i = 0; i < line.tokens.length && !scan.lost; i++) {
      const token = line.tokens[i];
      const variants = this.macros.get(token);
      if (!variants) { this.feed(token, file, line.lines[i]); continue; }
      if (variants.some(v => v.fn && v.body.filter(t => t === '{').length !== v.body.filter(t => t === '}').length)) {
        this.lose(file, `the macro ${token} has an unpaired brace`);
        return;
      }
      for (const t of this.expand([token], 'text')) this.feed(t, file, line.lines[i]);
    }
  }

  feed(t, file, line) {
    const { scan } = this;
    if (scan.skipping) {
      if (t === '{') scan.depth++;
      else if (t === '}' && --scan.depth === 0) this.reset();
      return;
    }
    if (t === '{' && scan.depth === 0) {
      const head = stripped(scan.statement).tokens.map(x => x.t);
      if (head[0] === 'extern' && head.length === 2 && head[1].startsWith('"')) { scan.externs++; this.reset(); return; }
      let level = 0;
      const assigned = head.some(x => { if (x === '(') level++; else if (x === ')') level--; return level === 0 && x === '='; });
      const end = head[head.length - 1];
      const body = !head.length || head[0] === 'namespace' || head.includes('class') || (!assigned && (end === ')' || (end === 'const' && head.includes('('))));
      if (body) { scan.statement = []; scan.taint = null; scan.skipping = true; scan.depth = 1; return; }
    }
    if (t === '{') scan.depth++;
    else if (t === '}') {
      if (scan.depth === 0) {
        if (scan.externs > 0 && !scan.statement.length) scan.externs--;
        else this.lose(file, 'a closing brace without an opening one');
        return;
      }
      scan.depth--;
    } else if (t === ';' && scan.depth === 0) {
      const { statement, taint } = scan;
      this.reset();
      if (statement.length) this.declaration(statement, taint);
      return;
    }
    if (scan.statement.length < LIMITS.statement) scan.statement.push({ t, file, line });
    else scan.taint = 'the declaration is too large';
  }

  typeNamed(name) {
    if (own(STDINT, name)) return STDINT[name];
    const variants = this.symbols.get(`type:${name}`);
    if (!variants) return null;
    return variants.length === 1 ? variants[0].type : { refused: `the type ${name} differs between builds` };
  }

  /** The type of the words of a cast, or null if they are no type. */
  typeOf(words) {
    const plain = words.filter(w => w !== 'const' && w !== 'volatile');
    if (plain.length && plain.every(w => TYPE_WORDS.has(w))) return builtin(plain) ?? { refused: `a cast to ${plain.join(' ')}` };
    return plain.length === 1 ? this.typeNamed(plain[0]) : null;
  }

  declaration(raw, taint) {
    const { tokens, reshaped } = stripped(raw);
    if (!tokens.length) return;
    let problem = taint ?? (reshaped ? 'an attribute changes its type' : null);
    const where = tokens[0];
    const words = [];
    const unknown = [];
    let type = null;
    let isConst = false;
    let isVolatile = false;
    let isTypedef = false;
    let isExtern = false;
    let i = 0;
    const nameAt = k => isName(tokens[k]?.t);
    for (; i < tokens.length; i++) {
      const { t } = tokens[i];
      const next = tokens[i + 1]?.t;
      if (t === 'typedef') isTypedef = true;
      else if (QUALIFIERS.has(t)) {
        if (t === 'const' || t === 'constexpr' || t === '__const') isConst = true;
        if (t === 'volatile' || /^__(I|IO|IM|IOM|volatile__)$/.test(t)) isVolatile = true;
        if (t === 'extern') { isExtern = true; if (next?.startsWith('"')) i++; }
      } else if (TYPE_WORDS.has(t)) words.push(t);
      else if (t === 'struct' || t === 'union' || t === 'enum') {
        let j = i + 1;
        if (t === 'enum' && (tokens[j]?.t === 'class' || tokens[j]?.t === 'struct')) return;
        const tag = nameAt(j) ? tokens[j++].t : null;
        if (t === 'enum' && tokens[j]?.t === ':') while (j < tokens.length && tokens[j].t !== '{') j++;
        let members;
        if (tokens[j]?.t === '{') {
          const end = closing(tokens, j);
          const body = tokens.slice(j + 1, end);
          if (t === 'enum') this.enumeration(body, problem);
          else members = t === 'struct' && !problem ? this.members(body) : null;
          j = end + 1;
          if (tag && t !== 'enum') this.symbols.set(`type:${t} ${tag}`, [{ type: { members } }]);
        }
        type = t === 'enum' ? INT : members !== undefined ? { members } : (tag && this.typeNamed(`${t} ${tag}`)) || { members: null };
        i = j - 1;
      } else if (isName(t) && next === '(' && tokens[i + 2]?.t !== '*') {
        // Specifier with arguments, or the name of a function.
        const end = closing(tokens, i + 1);
        if (!type && !words.length) unknown.push(t);
        i = end;
      } else if (isName(t) && (nameAt(i + 1) || next === '*' || (next === '(' && tokens[i + 2]?.t === '*'))) {
        // Not the last word before the declarator: a type name, or a keyword of the compiler.
        const named = !type && !words.length ? this.typeNamed(t) : null;
        if (named) type = named;
        else unknown.push(t);
      } else break;
    }
    if (words.length) type = builtin(words);
    if (!type && unknown.length) type = { refused: `its type ${unknown[unknown.length - 1]} is not defined in the files that were read` };
    else if (!type) type = words.includes('void') || words.length ? { refused: 'ADIA does not read its type' } : { refused: 'it is declared without a type that ADIA reads' };
    else if (unknown.length) this.say(`ignored ${unknown.join(', ')} in a declaration at ${this.at(where.file, where.line)}`);
    for (const part of split(tokens.slice(i))) {
      this.declarator(part, { type, isConst, isVolatile, isTypedef, isExtern, problem });
    }
  }

  declarator(tokens, { type, isConst, isVolatile, isTypedef, isExtern, problem }) {
    const equals = split(tokens, '=');
    let head = equals[0];
    const initialiser = equals.length > 1 ? tokens.slice(head.length + 1) : null;
    let pointer = false;
    let constant = isConst;
    while (head.length && (head[0].t === '*' || head[0].t === '&' || QUALIFIERS.has(head[0].t))) {
      if (head[0].t === '*' || head[0].t === '&') { pointer = true; constant = false; } else if (head[0].t === 'const') constant = true;
      head = head.slice(1);
    }
    if (head[0]?.t === '(') return; // a pointer to a function or an array
    // Words after the name, such as a keyword of the compiler, are passed over.
    const name = head[0];
    if (!name || !isName(name.t)) return;
    const suffix = head.slice(1).find(x => x.t === '[' || x.t === '(' || x.t === ':')?.t;
    if (suffix === '(') return; // a function
    if (isTypedef) {
      const alias = pointer || suffix ? { refused: `${name.t} is a pointer or an array type` } : problem ? { refused: problem } : type;
      this.symbols.set(`type:${name.t}`, [{ type: alias }]);
      return;
    }
    const meta = { file: name.file, line: name.line, changes: !constant || isVolatile };
    const record = (key, variant) => this.record(key, { ...meta, ...variant });
    if (isExtern && !initialiser) { if (!this.symbols.get(name.t)) record(name.t, { error: 'it is declared extern, its value is not in these files', tentative: true }); return; }
    if (problem) { record(name.t, { error: problem }); return; }
    if (pointer) { record(name.t, { error: 'it is a pointer' }); return; }
    if (suffix) { record(name.t, { error: suffix === '[' ? 'it is an array' : 'ADIA does not read its declaration' }); return; }
    if (!initialiser) { record(name.t, { error: 'it has no initial value in the code', tentative: true }); return; }
    if (type.refused) { record(name.t, { error: type.refused }); return; }
    if (type.members !== undefined) { this.structure(name.t, type.members, initialiser, record); return; }
    record(name.t, this.initial(initialiser, type));
  }

  /** The variant for an initialiser of a type: { value } or { error }. */
  initial(initialiser, type) {
    try {
      if (type.refused) refuse(type.refused);
      let tokens = initialiser.map(x => x.t);
      if (tokens[0] === '{' && tokens[tokens.length - 1] === '}') tokens = tokens.slice(1, tokens[tokens.length - 2] === ',' ? -2 : -1);
      return { value: convert(this.evaluate(tokens, false, true), type) };
    } catch (error) {
      if (error instanceof Refusal) return { error: error.message };
      throw error;
    }
  }

  /** The members of a structure, if it is simple: only scalar members, one type each. Else null. */
  members(body) {
    const members = [];
    for (const part of split(body, ';')) {
      if (!part.length) continue;
      const { tokens, reshaped } = stripped(part);
      let i = 0;
      const words = [];
      let named = null;
      for (; i < tokens.length - 1; i++) {
        const { t } = tokens[i];
        if (QUALIFIERS.has(t)) continue;
        if (TYPE_WORDS.has(t)) words.push(t);
        else if (!named && !words.length && this.typeNamed(t)) named = this.typeNamed(t);
        else break;
      }
      const type = words.length ? builtin(words) : named;
      const names = split(tokens.slice(i));
      if (reshaped || !type || type.refused || type.members !== undefined || names.some(n => n.length !== 1 || !isName(n[0].t))) return null;
      for (const [{ t }] of names) members.push({ name: t, type });
    }
    return members;
  }

  structure(name, members, initialiser, record) {
    record(name, { error: 'it is a structure; choose one of its members' });
    if (initialiser[0]?.t !== '{') return;
    const items = split(initialiser.slice(1, -1)).filter(item => item.length);
    const designated = items.filter(item => item[0].t === '.');
    const mixed = designated.length > 0 && designated.length < items.length;
    const seen = new Set();
    items.forEach((item, i) => {
      let member = members?.[i]?.name;
      let value = item;
      if (designated.length) {
        if (item[0].t !== '.' || item[2]?.t !== '=') return;
        member = item[1].t;
        value = item.slice(3);
      }
      if (!member) return;
      const type = members?.find(m => m.name === member)?.type;
      const variant = mixed || seen.has(member) ? { error: 'the initialiser of the structure is not simple' }
        : !type ? { error: 'ADIA does not know the type of this member: the structure is not defined in the files, or is not simple' }
          : this.initial(value, type);
      seen.add(member);
      record(`${name}.${member}`, { ...variant, file: value[0]?.file ?? item[0].file, line: value[0]?.line ?? item[0].line });
    });
  }

  record(name, variant) {
    const old = this.symbols.get(name);
    this.order.add(name);
    if (old?.length === 1 && !old[0].tentative && !old[0].never) {
      if (variant.tentative) return;
      if (identity(old[0]) !== identity(variant)) {
        this.symbols.set(name, [{ ...variant, value: undefined, error: `two different definitions: ${this.describe(name, [old[0], variant])}` }]);
        return;
      }
    }
    this.symbols.set(name, [variant]);
  }

  enumeration(body, problem) {
    let next = whole(INT, 0n);
    let error = problem;
    for (const item of split(body)) {
      const name = item[0];
      if (!name || !isName(name.t)) continue;
      const equals = item.findIndex(x => x.t === '=');
      if (equals >= 0 && !problem) {
        const variant = this.initial(item.slice(equals + 1), INT);
        next = variant.value;
        error = variant.value ? null : variant.error;
      }
      const meta = { file: name.file, line: name.line, changes: false };
      if (error || !next) this.record(name.t, { ...meta, error: error ?? 'the value of the enumerator before it is unknown' });
      else {
        this.record(name.t, { ...meta, value: next });
        next = next.v < maxOf(INT) ? whole(INT, next.v + 1n) : undefined;
      }
    }
  }
}

const text = branch => {
  const rest = short(branch.rest.join(' ').replace(/ ?([()]) ?/g, '$1'));
  if (branch.kind.endsWith('ifdef')) return `defined(${rest})`;
  return branch.kind.endsWith('ifndef') ? `not defined(${rest})` : rest;
};

/** X if the branch is "#ifndef X" or "#if !defined(X)". */
function negated({ kind, rest }) {
  if (kind === 'ifndef') return rest[0];
  if (kind !== 'if') return null;
  return /^! defined (?:\( (\S+) \)|(\S+))$/.exec(rest.join(' '))?.slice(1).find(Boolean) ?? null;
}

/** The include guard around a whole file. */
function guardOf(tree) {
  const rest = tree.filter(node => node.kind !== 'pragma' && node.kind !== '');
  if (rest.length !== 1 || rest[0].kind !== 'cond' || rest[0].branches.length !== 1) return null;
  const [branch] = rest[0].branches;
  const name = negated(branch);
  const [first] = branch.nodes;
  return name && branch.nodes.length > 1 && first.kind === 'define' && first.rest[0] === name && /^1?$/.test(first.rest.slice(1).join(' ')) ? { name, nodes: branch.nodes } : null;
}

// ---- the request -------------------------------------------------------------------------------------

function answer(request) {
  const { file, action, inputs = [], outputs = [] } = request;
  const readOnly = 'ADIA cannot change C source code: the value is changed in the code by whoever writes it';
  if (action === 'feedback') fail('NO_RESULTS', `${readOnly}, and results are not written into it`);
  if (inputs.length) fail('TOOL_ERROR', readOnly);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) fail('FILE_MISSING', `The source file is missing: ${file}`);
  const reader = new Reader(file);
  reader.file(reader.source, 0);

  const find = name => {
    try {
      return reader.lookup(name);
    } catch (error) {
      if (error instanceof Refusal) return { refused: error.message };
      if (error instanceof RangeError) return { refused: 'it is nested too deeply for ADIA to follow' };
      throw error;
    }
  };
  if (action === 'names') {
    const names = [];
    for (const name of reader.order) {
      if (names.length >= LIMITS.names) { reader.say(`only the first ${LIMITS.names} names are listed`); break; }
      const { value, variant, refused } = find(name);
      if (refused) continue;
      const place = `(${reader.at(variant.file, variant.line)})`;
      const label = variant.changes ? `${name}, initial value ${place}; the program can change it` : `${name} ${place}`;
      names.push({ name, label, value, unit: '', canSet: false });
    }
    return { ok: true, names, files: reader.files, messages: [...reader.messages] };
  }
  const refused = [];
  const values = outputs.map(({ name }) => {
    const found = find(name);
    if (found.refused) refused.push(found.refused.startsWith(`${name}: `) ? found.refused : `${name}: ${found.refused}`);
    return { name, value: found.value, unit: '' };
  });
  if (refused.length) fail('NO_VALUE', [...refused, ...reader.messages].join('; '));
  return { ok: true, files: reader.files, changed: false, messages: [...reader.messages], toolVersion: 'C source reader 1.0', values };
}

function main([requestFile, responseFile]) {
  let reply;
  try {
    reply = answer(JSON.parse(fs.readFileSync(requestFile, 'utf8')));
  } catch (error) {
    reply = { ok: false, code: error instanceof Failure ? error.code : 'TOOL_ERROR', message: error?.message ?? String(error) };
  }
  fs.writeFileSync(responseFile, JSON.stringify(reply), 'utf8');
}

if (require.main === module) main(process.argv.slice(2));
module.exports = { answer };
