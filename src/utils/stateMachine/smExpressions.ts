import type { LiteralResolver } from './smData';
import type { VariableType } from '../../types/sm_types';

/** The functions of a chart by name. A call is only read where these are given. */
export type FunctionSignatures = ReadonlyMap<string, {
  readonly inputs: readonly VariableType[]; readonly output: VariableType;
  /** Fraction lengths of a fixed-point function; absent otherwise. */
  readonly inputFractions?: readonly number[]; readonly fraction?: number;
}>;
export type BinaryOperator =
  | '||'
  | '&&'
  | '=='
  | '!='
  | '<'
  | '<='
  | '>'
  | '>='
  | '+'
  | '-'
  | '*'
  | '/'
  | '%';

export type UnaryOperator = '!' | '+' | '-';

export type ExpressionNode =
  /**
   * `real`: an integral value written with '.' or an exponent (2.0, 1e3); a real, not an integer.
   * `enumType` / `enumLiteral`: the value was written Type.Literal.
   */
  | { kind: 'literal'; value: number | boolean; real?: boolean; enumType?: string; enumLiteral?: string }
  /** `elements`: set by the semantic builder when the name is a whole array (the source of a copy). */
  | { kind: 'variable'; name: string; cName: string; elements?: number }
  | {
    kind: 'binary';
    operator: BinaryOperator;
    left: ExpressionNode;
    right: ExpressionNode;
    /** `/` of two integers: truncates toward zero (set by markIntegerDivision). */
    integerDivision?: boolean;
  }
  | { kind: 'unary'; operator: UnaryOperator; operand: ExpressionNode }
  /** `extraArguments`: the second argument of min, max, pow and atan2 (absent for one-argument functions). */
  | { kind: 'call'; functionName: string; argument: ExpressionNode; extraArguments?: ExpressionNode[] }
  | TemporalNode
  /**
   * An element of an array: a[i], m[r][c]. `self`: it is the element the same action assigns (`a[i] += 1`), so its
   * index is evaluated once.
   */
  | {
    kind: 'element'; name: string; cName: string; indices: ExpressionNode[]; self?: boolean;
    /** Set by the semantic builder: the size of the array, and the flat position when every index is a constant. */
    elements?: number; flat?: number;
  }
  /** A call of a chart function; the types are those of its signature. */
  | {
    kind: 'userCall'; name: string; args: ExpressionNode[]; type: VariableType; inputTypes: VariableType[];
    fraction?: number; inputFractions?: number[];
  }
  /** in(State): `stateId` is the written path until a state resolver replaces it by the id. */
  | { kind: 'stateActive'; path: string; stateId: string }
  /** hasChanged / hasChangedFrom / hasChangedTo between the starts of the previous and of this wake-up. */
  | { kind: 'changed'; name: string; cName: string; from?: ExpressionNode; to?: ExpressionNode };

export type TemporalOperator = 'before' | 'after' | 'every' | 'count' | 'elapsed';
export type TemporalUnit = 'tick' | 'msec' | 'sec';

export type TemporalNode = {
  kind: 'temporal';
  operator: TemporalOperator;
  unit: TemporalUnit;
  /** before / after / every: whole ticks (unit tick) or whole milliseconds (msec, sec). */
  amount?: number;
  /** The limit in milliseconds, set by the semantic builder from the tick period. */
  limitMs?: number;
  /** `every` as a condition of a transition, in a model with sends: also true while a sent event is handled in that tick. */
  inSentEvents?: true;
};

/** Name of the operator as the user writes it. */
export const temporalOperatorName = (node: TemporalNode): string =>
  (node.operator === 'count' ? 'temporalCount' : node.operator);

export const temporalLimitMs = (node: TemporalNode, tickMs: number): number =>
  (node.unit === 'tick' ? (node.amount ?? 0) * tickMs : node.amount ?? 0);

/** Argument count of every function of the expression language. */
export const EXPRESSION_FUNCTIONS: Readonly<Record<string, number>> = {
  sin: 1, cos: 1, exp: 1, sqrt: 1, abs: 1, min: 2, max: 2, floor: 1, ceil: 1, round: 1, pow: 2, atan2: 2, tan: 1, log: 1,
};

/** The one definition of the functions for every evaluator in TypeScript; the C helpers do the same. */
export const applyFunction = (name: string, args: readonly number[]): number => {
  const [a, b] = args;
  switch (name) {
    case 'sin': return Math.sin(a);
    case 'cos': return Math.cos(a);
    case 'exp': return Math.exp(a);
    case 'sqrt': return Math.sqrt(a);
    case 'abs': return Math.abs(a);
    case 'tan': return Math.tan(a);
    case 'log': return Math.log(a);
    case 'floor': return Math.floor(a);
    case 'ceil': return Math.ceil(a);
    // C99 round(): halves away from zero.
    case 'round': return a < 0 ? -Math.round(-a) : Math.round(Math.abs(a));
    // A NaN operand gives NaN, as SM_Min / SM_Max do.
    case 'min': return a < b ? a : b <= a ? b : a + b;
    case 'max': return a > b ? a : b >= a ? b : a + b;
    // C pow() where it differs from Math.pow.
    case 'pow': return a === 1 || (a === -1 && (b === Infinity || b === -Infinity)) ? 1 : Math.pow(a, b);
    case 'atan2': return Math.atan2(a, b);
    default: throw new Error(`unsupported function '${name}'`);
  }
};

/** Child expressions of a node, for every walk over the tree. */
export const expressionChildren = (node: ExpressionNode): ExpressionNode[] => {
  switch (node.kind) {
    case 'binary': return [node.left, node.right];
    case 'unary': return [node.operand];
    case 'call': return [node.argument, ...(node.extraArguments ?? [])];
    case 'userCall': return node.args;
    case 'element': return node.indices;
    case 'changed': return [node.from, node.to].filter((item): item is ExpressionNode => item !== undefined);
    default: return [];
  }
};

/** `node` and everything below it. */
export const expressionNodes = (node: ExpressionNode, out: ExpressionNode[] = []): ExpressionNode[] => {
  out.push(node);
  for (const child of expressionChildren(node)) expressionNodes(child, out);
  return out;
};

/** Resolves the dotted path of in(...) to a state id; throws when no or more than one state matches. */
export type StateResolver = (path: string) => string;

export const createStateResolver = (model: {
  states: ReadonlyArray<{ id: string; name: string }>;
  layers: ReadonlyArray<{ parentStateId: string | null; stateIds: readonly string[] }>;
}): StateResolver => {
  const byId = new Map(model.states.map((state) => [state.id, state]));
  const parentOf = new Map<string, string | null>();
  for (const layer of model.layers) {
    for (const id of layer.stateIds) parentOf.set(id, layer.parentStateId);
  }
  return (path) => {
    const names = path.split('.');
    const matches = model.states.filter((state) => {
      let current: string | null | undefined = state.id;
      for (let index = names.length - 1; index >= 0; index -= 1) {
        if (!current || byId.get(current)?.name !== names[index]) return false;
        current = parentOf.get(current);
      }
      return true;
    });
    if (matches.length === 0) throw new ReferenceError(`unknown state '${path}' in in(${path})`);
    if (matches.length > 1) {
      throw new ReferenceError(`state name '${path}' is ambiguous (more than one state matches in(${path})); use a path such as Parent.${names[names.length - 1]}`);
    }
    return matches[0].id;
  };
};

export type AssignNode = {
  kind: 'assign';
  target: string;
  value: ExpressionNode;
  /** The indices of an element target; absent for a scalar or a whole array. */
  indices?: ExpressionNode[];
};

/**
 * `send(Event, State);`: the receiver handles the signal event at once, then the sender goes on. `stateId` is the
 * written path until a state resolver replaces it by the id.
 */
export type SendNode = { kind: 'send'; event: string; path: string; stateId: string; target?: never };

export type ActionNode = AssignNode | SendNode;

export const isAssign = (action: ActionNode): action is AssignNode => action.kind === 'assign';
export const isSend = (action: ActionNode): action is SendNode => action.kind === 'send';

export interface ParsedInternalTransition {
  guard: ExpressionNode;
  actions: ActionNode[];
  afterTicks: number | null;
  triggerMode: 'condition' | 'after' | 'and' | 'or';
}

export interface SymbolReference {
  id: string;
  cName: string;
}

export type SymbolDeclarations =
  | ReadonlySet<string>
  | ReadonlyMap<string, string | SymbolReference>;

type TokenKind = 'identifier' | 'number' | 'operator' | 'punctuation' | 'eof';

interface Token {
  kind: TokenKind;
  value: string;
  offset: number;
}

const BINARY_PRECEDENCE: Readonly<Record<string, number>> = {
  '||': 1,
  '&&': 2,
  '==': 3,
  '!=': 3,
  '<': 4,
  '<=': 4,
  '>': 4,
  '>=': 4,
  '+': 5,
  '-': 5,
  '*': 6,
  '/': 6,
  '%': 6,
};

const normalizeIdentifierOperator = (value: string): string => {
  if (value === 'and') return '&&';
  if (value === 'or') return '||';
  if (value === 'not') return '!';
  return value;
};

/**
 * One numeric rule for simulation and C: an expression is an integer when it is an integer variable, a literal written
 * without '.' or exponent, or `+ - * / %` / unary minus / abs of integers. Marks every `/` of two integers.
 * Returns whether `node` itself is an integer.
 */
export const markIntegerDivision = (
  node: ExpressionNode,
  isIntegerVariable: (name: string) => boolean,
): boolean => {
  switch (node.kind) {
    case 'literal': return typeof node.value === 'number' && node.real !== true && Number.isInteger(node.value);
    case 'variable': return isIntegerVariable(node.name);
    case 'unary': {
      const operand = markIntegerDivision(node.operand, isIntegerVariable);
      return node.operator !== '!' && operand;
    }
    case 'call': {
      const integers = expressionChildren(node).map((child) => markIntegerDivision(child, isIntegerVariable));
      return ['abs', 'min', 'max', 'floor', 'ceil', 'round'].includes(node.functionName) && integers.every(Boolean);
    }
    case 'temporal': return node.operator === 'count';
    case 'userCall': {
      for (const child of node.args) markIntegerDivision(child, isIntegerVariable);
      return node.fraction === undefined && (node.type.startsWith('int') || node.type.startsWith('uint'));
    }
    case 'stateActive': return false;
    case 'element': {
      for (const child of node.indices) markIntegerDivision(child, isIntegerVariable);
      return isIntegerVariable(node.name);
    }
    case 'changed': {
      for (const child of expressionChildren(node)) markIntegerDivision(child, isIntegerVariable);
      return false;
    }
    case 'binary': {
      const left = markIntegerDivision(node.left, isIntegerVariable);
      const right = markIntegerDivision(node.right, isIntegerVariable);
      const integer = left && right && ['+', '-', '*', '/', '%'].includes(node.operator);
      if (integer && node.operator === '/') node.integerDivision = true;
      return integer;
    }
  }
};

/** `/` and `%` of every evaluator of model expressions: a zero divisor faults, `%` is fmod. */
export const divideValues = (
  operator: '/' | '%',
  left: number,
  right: number,
  integerDivision = false,
): number => {
  if (right === 0) throw new Error(operator === '/' ? 'division by zero' : 'remainder by zero');
  if (operator === '%') return left % right;
  return integerDivision ? Math.trunc(left / right) : left / right;
};

export const toCIdentifier = (value: string): string => {
  const normalized = value.replace(/[^A-Za-z0-9_]/g, '_');
  const prefixed = /^[A-Za-z_]/.test(normalized) ? normalized : `_${normalized}`;
  return prefixed || '_';
};

const tokenize = (source: string): Token[] => {
  const tokens: Token[] = [];
  let offset = 0;

  while (offset < source.length) {
    const rest = source.slice(offset);
    const whitespace = rest.match(/^\s+/);
    if (whitespace) {
      offset += whitespace[0].length;
      continue;
    }

    if (rest.startsWith('//')) {
      const newline = rest.indexOf('\n');
      offset += newline < 0 ? rest.length : newline;
      continue;
    }

    if (rest.startsWith('/*')) {
      const end = rest.indexOf('*/', 2);
      if (end < 0) {
        throw new SyntaxError(`unterminated comment at offset ${offset}`);
      }
      offset += end + 2;
      continue;
    }

    const number = rest.match(
      /^(?:(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?)(?:[uUlLfF]+)?/,
    );
    if (number) {
      tokens.push({ kind: 'number', value: number[0], offset });
      offset += number[0].length;
      continue;
    }

    const identifier = rest.match(/^[A-Za-z_][A-Za-z0-9_]*/);
    if (identifier) {
      const value = normalizeIdentifierOperator(identifier[0]);
      tokens.push({
        kind: value === '&&' || value === '||' || value === '!'
          ? 'operator'
          : 'identifier',
        value,
        offset,
      });
      offset += identifier[0].length;
      continue;
    }

    const operator = [
      '===', '!==', '&&', '||', '<=', '>=', '==', '!=',
      '+=', '-=', '*=', '/=', '%=', '++', '--',
      '=', '+', '-', '*', '/', '%', '<', '>', '!',
    ].find((candidate) => rest.startsWith(candidate));
    if (operator) {
      tokens.push({
        kind: 'operator',
        value: operator === '===' ? '==' : operator === '!==' ? '!=' : operator,
        offset,
      });
      offset += operator.length;
      continue;
    }

    if (rest[0] === '(' || rest[0] === ')' || rest[0] === ';' || rest[0] === ',' || rest[0] === '.'
      || rest[0] === '[' || rest[0] === ']') {
      tokens.push({ kind: 'punctuation', value: rest[0], offset });
      offset += 1;
      continue;
    }

    throw new SyntaxError(`unexpected token '${rest[0]}' at offset ${offset}`);
  }

  tokens.push({ kind: 'eof', value: '', offset: source.length });
  return tokens;
};

class Parser {
  private readonly tokens: Token[];
  private index = 0;

  constructor(
    source: string,
    private readonly declaredSymbols?: SymbolDeclarations,
    private readonly resolveState?: StateResolver,
    private readonly resolveLiteral?: LiteralResolver,
    private readonly functions?: FunctionSignatures,
  ) {
    this.tokens = tokenize(source);
  }

  parseExpression(minimumPrecedence = 0): ExpressionNode {
    let left = this.parseUnary();

    while (true) {
      const token = this.peek();
      const precedence = BINARY_PRECEDENCE[token.value];
      if (
        token.kind !== 'operator'
        || precedence === undefined
        || precedence < minimumPrecedence
      ) {
        break;
      }

      this.index += 1;
      const right = this.parseExpression(precedence + 1);
      left = {
        kind: 'binary',
        operator: token.value as BinaryOperator,
        left,
        right,
      };
    }

    return left;
  }

  /** `send` is a statement only when '(' follows; as a variable name it keeps its meaning. */
  private parseSend(): ActionNode {
    const form = 'send(Event, State) is expected';
    this.index += 2;
    const fail = (): never => { throw new SyntaxError(form); };
    const event = this.peek().kind === 'identifier' ? this.consume('identifier').value : fail();
    if (this.peek().value !== ',') fail();
    this.index += 1;
    const names = [this.peek().kind === 'identifier' ? this.consume('identifier').value : fail()];
    while (this.peek().value === '.') {
      this.index += 1;
      names.push(this.peek().kind === 'identifier' ? this.consume('identifier').value : fail());
    }
    if (this.peek().value !== ')') fail();
    this.index += 1;
    const path = names.join('.');
    let stateId = path;
    if (this.resolveState !== undefined) {
      try {
        stateId = this.resolveState(path);
      } catch (error) {
        const reason = error instanceof Error ? error.message.replace(/in\(/g, 'send(..., ') : String(error);
        throw new ReferenceError(`send(${event}, ${path}): ${reason}`);
      }
    }
    return { kind: 'send', event, path, stateId };
  }

  parseStatement(): ActionNode {
    if (this.peek().value === 'send' && this.tokens[this.index + 1]?.value === '(') return this.parseSend();
    const targetToken = this.consume('identifier').value;
    this.assertDeclared(targetToken);
    const target = this.resolveSymbol(targetToken).id;
    const indices = this.parseIndices();
    const assignment = this.consume('operator');
    const action = (value: ExpressionNode): ActionNode => (indices.length === 0
      ? { kind: 'assign', target, value }
      : { kind: 'assign', target, value, indices });
    /** What `+=`, `++` and their like read: the variable, or the element that is assigned. */
    const current = (): ExpressionNode => {
      const variable = this.variable(targetToken) as { name: string; cName: string };
      return indices.length === 0
        ? this.variable(targetToken)
        : { kind: 'element', name: variable.name, cName: variable.cName, indices, self: true };
    };

    if (assignment.value === '++' || assignment.value === '--') {
      return action({
        kind: 'binary',
        operator: assignment.value === '++' ? '+' : '-',
        left: current(),
        right: { kind: 'literal', value: 1 },
      });
    }

    if (!['=', '+=', '-=', '*=', '/=', '%='].includes(assignment.value)) {
      throw new SyntaxError(
        `expected assignment operator at offset ${assignment.offset}`,
      );
    }

    const parsedValue = this.parseExpression();
    return action(assignment.value === '='
      ? parsedValue
      : {
        kind: 'binary' as const,
        operator: assignment.value[0] as BinaryOperator,
        left: current(),
        right: parsedValue,
      });
  }

  /** The `[..]` after a name, one for each dimension. */
  private parseIndices(): ExpressionNode[] {
    const indices: ExpressionNode[] = [];
    while (this.peek().value === '[') {
      this.index += 1;
      indices.push(this.parseExpression());
      this.consumeValue(']');
    }
    return indices;
  }

  consumeTerminator(): void {
    if (this.peek().value === ';') {
      this.index += 1;
      return;
    }
    if (this.peek().kind !== 'eof') {
      throw new SyntaxError(
        `expected ';' at offset ${this.peek().offset}`,
      );
    }
  }

  consumeEnd(): void {
    if (this.peek().kind !== 'eof') {
      throw new SyntaxError(
        `unexpected token '${this.peek().value}' at offset ${this.peek().offset}`,
      );
    }
  }

  isAtEnd(): boolean {
    return this.peek().kind === 'eof';
  }

  private parseUnary(): ExpressionNode {
    const token = this.peek();
    if (
      token.kind === 'operator'
      && (token.value === '!' || token.value === '+' || token.value === '-')
    ) {
      this.index += 1;
      return {
        kind: 'unary',
        operator: token.value as UnaryOperator,
        operand: this.parseUnary(),
      };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): ExpressionNode {
    const token = this.peek();
    if (token.kind === 'number') {
      this.index += 1;
      const value = Number(token.value.replace(/[uUlLfF]+$/, ''));
      if (!Number.isFinite(value)) {
        throw new SyntaxError(`invalid numeric literal '${token.value}'`);
      }
      return /[.eE]/.test(token.value) && Number.isInteger(value)
        ? { kind: 'literal', value, real: true }
        : { kind: 'literal', value };
    }

    if (token.kind === 'identifier') {
      this.index += 1;
      if (token.value === 'true' || token.value === 'false') {
        return { kind: 'literal', value: token.value === 'true' };
      }
      // A word is a function or operator only when '(' follows; otherwise it is a variable name.
      if (this.peek()?.value === '(') {
        if (this.functions?.has(token.value) === true) return this.parseUserCall(token.value);
        if (Object.prototype.hasOwnProperty.call(EXPRESSION_FUNCTIONS, token.value)) return this.parseCall(token.value);
        if (['before', 'after', 'every'].includes(token.value)) {
          return this.parseThreshold(token.value as 'before' | 'after' | 'every');
        }
        if (token.value === 'temporalCount' || token.value === 'elapsed') return this.parseElapsed(token.value);
        if (token.value === 'in') return this.parseStateActive();
        if (['hasChanged', 'hasChangedFrom', 'hasChangedTo'].includes(token.value)) return this.parseChanged(token.value);
      }
      if (this.peek()?.value === '.') return this.parseEnumLiteral(token.value);
      this.assertDeclared(token.value);
      if (this.peek().value === '[') {
        const variable = this.variable(token.value) as { name: string; cName: string };
        return { kind: 'element', name: variable.name, cName: variable.cName, indices: this.parseIndices() };
      }
      return this.variable(token.value);
    }

    if (token.value === '(') {
      this.index += 1;
      const expression = this.parseExpression();
      this.consumeValue(')');
      return expression;
    }

    throw new SyntaxError(
      `expected expression at offset ${token.offset}`,
    );
  }

  private parseEnumLiteral(typeName: string): ExpressionNode {
    this.consumeValue('.');
    const literal = this.consume('identifier').value;
    // Without declarations only the syntax is checked.
    if (this.resolveLiteral === undefined && this.declaredSymbols !== undefined) {
      throw new ReferenceError(`unknown enumeration type '${typeName}' in ${typeName}.${literal}`);
    }
    return {
      kind: 'literal', value: this.resolveLiteral?.(typeName, literal) ?? 0, enumType: typeName, enumLiteral: literal,
    };
  }

  private parseCall(functionName: string): ExpressionNode {
    this.consumeValue('(');
    const args = [this.parseExpression()];
    while (this.peek().value === ',') {
      this.index += 1;
      args.push(this.parseExpression());
    }
    const expected = EXPRESSION_FUNCTIONS[functionName];
    if (args.length !== expected) {
      throw new SyntaxError(`${functionName}(...) takes ${expected} argument${expected === 1 ? '' : 's'}, received ${args.length}`);
    }
    this.consumeValue(')');
    return expected === 1
      ? { kind: 'call', functionName, argument: args[0] }
      : { kind: 'call', functionName, argument: args[0], extraArguments: args.slice(1) };
  }

  private parseUserCall(name: string): ExpressionNode {
    const signature = this.functions!.get(name)!;
    this.consumeValue('(');
    const args: ExpressionNode[] = [];
    while (this.peek().value !== ')') {
      if (args.length > 0) this.consumeValue(',');
      args.push(this.parseExpression());
    }
    this.consumeValue(')');
    const expected = signature.inputs.length;
    if (args.length !== expected) {
      throw new SyntaxError(`function ${name}(...) takes ${expected} argument${expected === 1 ? '' : 's'}, received ${args.length}`);
    }
    return {
      kind: 'userCall', name, args, type: signature.output, inputTypes: [...signature.inputs],
      ...(signature.fraction === undefined ? {} : { fraction: signature.fraction }),
      ...(signature.inputFractions === undefined ? {} : { inputFractions: [...signature.inputFractions] }),
    };
  }

  private parseUnit(operator: string): TemporalUnit {
    const token = this.peek();
    if (token.value !== 'tick' && token.value !== 'msec' && token.value !== 'sec') {
      throw new SyntaxError(`${operator}(...): '${token.value}' is not a time unit; use tick, msec or sec`);
    }
    this.index += 1;
    return token.value;
  }

  private parseThreshold(operator: 'before' | 'after' | 'every'): ExpressionNode {
    this.consumeValue('(');
    const token = this.peek();
    const value = token.kind === 'number' ? Number(token.value.replace(/[uUlLfF]+$/, '')) : Number.NaN;
    if (!(value > 0) || !Number.isFinite(value)) {
      throw new SyntaxError(`${operator}(n, unit): n must be a positive number`);
    }
    this.index += 1;
    if (this.peek().value !== ',') {
      throw new SyntaxError(`${operator}(n, unit) needs a time unit: tick, msec or sec`);
    }
    this.index += 1;
    const unit = this.parseUnit(operator);
    this.consumeValue(')');
    const amount = unit === 'sec' ? Math.round(value * 1000) : value;
    if (!Number.isInteger(amount) || (unit === 'sec' && Math.abs(value * 1000 - amount) > 1e-6)) {
      throw new SyntaxError(`${operator}(${token.value}, ${unit}): the time must be a whole number of ${unit === 'tick' ? 'ticks' : 'milliseconds'}`);
    }
    return { kind: 'temporal', operator, unit, amount };
  }

  private parseElapsed(word: 'temporalCount' | 'elapsed'): ExpressionNode {
    this.consumeValue('(');
    const unit = this.parseUnit(word);
    if (word === 'elapsed' && unit !== 'sec') throw new SyntaxError('elapsed(sec) is the only form of elapsed');
    this.consumeValue(')');
    return { kind: 'temporal', operator: word === 'elapsed' ? 'elapsed' : 'count', unit };
  }

  private parseStateActive(): ExpressionNode {
    this.consumeValue('(');
    const names = [this.consume('identifier').value];
    while (this.peek().value === '.') {
      this.index += 1;
      names.push(this.consume('identifier').value);
    }
    this.consumeValue(')');
    const path = names.join('.');
    return { kind: 'stateActive', path, stateId: this.resolveState?.(path) ?? path };
  }

  private parseChanged(word: string): ExpressionNode {
    this.consumeValue('(');
    const token = this.peek();
    const form = word === 'hasChanged' ? `${word}(variable)` : `${word}(variable, value)`;
    if (token.kind !== 'identifier') throw new SyntaxError(`${form}: a variable name is expected`);
    this.index += 1;
    this.assertDeclared(token.value);
    const variable = this.variable(token.value) as { name: string; cName: string };
    const node: Extract<ExpressionNode, { kind: 'changed' }> = { kind: 'changed', name: variable.name, cName: variable.cName };
    if (word !== 'hasChanged') {
      if (this.peek().value !== ',') throw new SyntaxError(`${form} is expected`);
      this.index += 1;
      node[word === 'hasChangedFrom' ? 'from' : 'to'] = this.parseExpression();
    }
    if (this.peek().value !== ')') throw new SyntaxError(`${form} takes a variable, not an expression`);
    this.index += 1;
    return node;
  }

  private variable(name: string): ExpressionNode {
    const resolver = this.declaredSymbols as
      | ReadonlyMap<string, string | SymbolReference>
      | undefined;
    const resolution = typeof resolver?.get === 'function'
      ? resolver.get(name)
      : undefined;
    const symbol = typeof resolution === 'string'
      ? { id: name, cName: resolution }
      : resolution ?? { id: name, cName: name };
    return {
      kind: 'variable',
      name: symbol.id,
      cName: toCIdentifier(symbol.cName),
    };
  }

  private resolveSymbol(name: string): SymbolReference {
    const resolver = this.declaredSymbols as
      | ReadonlyMap<string, string | SymbolReference>
      | undefined;
    const resolution = typeof resolver?.get === 'function'
      ? resolver.get(name)
      : undefined;
    if (typeof resolution === 'string') return { id: name, cName: resolution };
    return resolution ?? { id: name, cName: name };
  }

  private assertDeclared(name: string): void {
    if (this.declaredSymbols && !this.declaredSymbols.has(name)) {
      throw new ReferenceError(`undeclared symbol '${name}'`);
    }
  }

  private consume(kind: TokenKind): Token {
    const token = this.peek();
    if (token.kind !== kind) {
      throw new SyntaxError(`expected ${kind} at offset ${token.offset}`);
    }
    this.index += 1;
    return token;
  }

  private consumeValue(value: string): void {
    const token = this.peek();
    if (token.value !== value) {
      throw new SyntaxError(`expected '${value}' at offset ${token.offset}`);
    }
    this.index += 1;
  }

  private peek(): Token {
    return this.tokens[this.index];
  }
}

export const parseCondition = (
  source: string,
  declaredSymbols?: SymbolDeclarations,
  resolveState?: StateResolver,
  resolveLiteral?: LiteralResolver,
  functions?: FunctionSignatures,
): ExpressionNode => {
  if (source.trim() === '') {
    return { kind: 'literal', value: true };
  }
  const parser = new Parser(source, declaredSymbols, resolveState, resolveLiteral, functions);
  const expression = parser.parseExpression();
  parser.consumeTerminator();
  parser.consumeEnd();
  return expression;
};

export const parseActions = (
  source: string,
  declaredSymbols?: SymbolDeclarations,
  resolveState?: StateResolver,
  resolveLiteral?: LiteralResolver,
  functions?: FunctionSignatures,
): ActionNode[] => {
  const parser = new Parser(source, declaredSymbols, resolveState, resolveLiteral, functions);
  const actions: ActionNode[] = [];
  while (!parser.isAtEnd()) {
    actions.push(parser.parseStatement());
    parser.consumeTerminator();
  }
  return actions;
};

export const parseAction = (
  source: string,
  declaredSymbols?: SymbolDeclarations,
): ActionNode => {
  const actions = parseActions(source, declaredSymbols);
  if (actions.length !== 1) {
    throw new SyntaxError(`expected exactly one action, received ${actions.length}`);
  }
  return actions[0];
};

const findInternalActionSlash = (source: string): number => {
  let bracketDepth = 0;
  let parenDepth = 0;
  let inBlockComment = false;
  for (let offset = 0; offset < source.length; offset += 1) {
    const current = source[offset];
    const next = source[offset + 1];
    if (inBlockComment) {
      if (current === '*' && next === '/') {
        inBlockComment = false;
        offset += 1;
      }
      continue;
    }
    if (current === '/' && next === '*') {
      inBlockComment = true;
      offset += 1;
      continue;
    }
    if (current === '/' && next === '/') return -1;
    if (current === '[') bracketDepth += 1;
    else if (current === ']') bracketDepth -= 1;
    else if (current === '(') parenDepth += 1;
    else if (current === ')') parenDepth -= 1;
    else if (current === '/' && bracketDepth === 0 && parenDepth === 0) {
      return offset;
    }
    if (bracketDepth < 0 || parenDepth < 0) {
      throw new SyntaxError(`unbalanced internal transition at offset ${offset}`);
    }
  }
  if (inBlockComment || bracketDepth !== 0 || parenDepth !== 0) {
    throw new SyntaxError('unbalanced internal transition');
  }
  return -1;
};

export const parseInternalTransition = (
  source: string,
  declaredSymbols?: SymbolDeclarations,
  resolveState?: StateResolver,
  resolveLiteral?: LiteralResolver,
  functions?: FunctionSignatures,
): ParsedInternalTransition => {
  const actionSlash = findInternalActionSlash(source);
  const trigger = (
    actionSlash < 0 ? source : source.slice(0, actionSlash)
  ).trim();
  const actionSource = actionSlash < 0 ? '' : source.slice(actionSlash + 1);
  const openBracket = trigger.indexOf('[');
  const closeBracket = trigger.lastIndexOf(']');
  if ((openBracket < 0) !== (closeBracket < 0) || closeBracket < openBracket) {
    throw new SyntaxError('invalid internal-transition guard brackets');
  }
  const condition = openBracket < 0
    ? ''
    : trigger.slice(openBracket + 1, closeBracket);
  const afterMatch = trigger.match(/after\s*\(\s*(\d+)\s*\)/);
  let unparsedTrigger = trigger;
  if (openBracket >= 0) {
    unparsedTrigger =
      `${unparsedTrigger.slice(0, openBracket)}${unparsedTrigger.slice(closeBracket + 1)}`;
  }
  if (afterMatch) {
    unparsedTrigger = unparsedTrigger.replace(afterMatch[0], '');
  }
  const hasCondition = openBracket >= 0;
  const hasTemporal = afterMatch !== null;
  const connector = unparsedTrigger.trim();
  if (
    hasCondition
    && hasTemporal
    && connector !== '&&'
    && connector !== '||'
  ) {
    throw new SyntaxError(
      `invalid internal-transition trigger '${trigger}': expected exactly one '&&' or '||'`,
    );
  }
  if ((!hasCondition || !hasTemporal) && connector !== '') {
    throw new SyntaxError(`invalid internal-transition trigger '${trigger}'`);
  }
  const afterTicks = afterMatch ? Number(afterMatch[1]) : null;
  if (afterTicks !== null && afterTicks <= 0) {
    throw new SyntaxError('after(...) requires a positive integer threshold');
  }
  const triggerMode = hasCondition && hasTemporal
    ? connector === '||' ? 'or' : 'and'
    : hasTemporal ? 'after' : 'condition';
  return {
    guard: parseCondition(condition, declaredSymbols, resolveState, resolveLiteral, functions),
    actions: parseActions(actionSource, declaredSymbols, resolveState, resolveLiteral, functions),
    afterTicks,
    triggerMode,
  };
};

export const parseInternalTransitions = (
  source: string,
  declaredSymbols?: SymbolDeclarations,
  resolveState?: StateResolver,
  resolveLiteral?: LiteralResolver,
  functions?: FunctionSignatures,
): ParsedInternalTransition[] =>
  source
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => parseInternalTransition(line, declaredSymbols, resolveState, resolveLiteral, functions));

/** Syntax errors of the internal-transition text, checked line by line with the parser the simulator and the C generator use. */
export const findInternalTransitionSyntaxErrors = (
  source: string,
): { line: string; message: string }[] => {
  const errors: { line: string; message: string }[] = [];
  for (const line of source.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
    try {
      parseInternalTransition(line);
    } catch (error) {
      errors.push({ line, message: error instanceof Error ? error.message : String(error) });
    }
  }
  return errors;
};
