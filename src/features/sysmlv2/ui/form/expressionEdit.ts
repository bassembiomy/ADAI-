/**
 * Putting an expression together by choosing. A gap `…` stands where something is missing. Brackets are written
 * exactly where the priorities of the signs need them; what is not changed keeps its spelling.
 */
export const SLOT = '…';

export interface Draft { text: string; start: number; end: number }
export interface Item { kind: 'value' | 'operator' | 'function'; insert: string }
/** A sign as `/choices` offers it: a higher priority binds tighter. */
export interface Operator { insert: string; priority?: number; operands?: number }

/** Signs written in a text that are not offered bind like an offered one. */
const LIKE: Record<string, string> = {
    '/': '*', '%': '*', '-': '+', '^': '**', '>': '<', '>=': '<=', '<=': '<', '!=': '==', '===': '==', '!==': '==',
    istype: '==', hastype: '==', '@': '==', as: '==', xor: 'or', '|': 'or', '&': 'and',
};
/** `a - (b - c)` needs its brackets; with these signs the order makes no difference. */
const ASSOCIATIVE = new Set(['and', 'or', 'xor', '&', '|', '+', '*']);
const RIGHT_TO_LEFT = new Set(['**', '^']);
/** Constructs that bind looser than every sign. */
const LOOSE = new Set(['if', 'else', '??', '..', '?', ',']);
const OPEN = new Set(['(', '[', '{']);
const CLOSE = new Set([')', ']', '}']);

interface Token { text: string; start: number; end: number; depth: number }

const PATTERN = /\s+|\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\n]*|"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|…|->|\.\.|\.\?|===|!==|\*\*|==|!=|<=|>=|\?\?|::|[A-Za-z_]\w*|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|./g;

function tokensOf(text: string): Token[] {
    let depth = 0;
    const out: Token[] = [];
    for (const match of text.matchAll(PATTERN)) {
        const found = match[0];
        if (/^(\s|\/\*|\/\/)/.test(found)) continue;
        if (CLOSE.has(found)) depth--;
        out.push({ text: found, start: match.index, end: match.index + found.length, depth });
        if (OPEN.has(found)) depth++;
    }
    return out;
}

interface Table { priority: (sign: string) => number | undefined; unary: (sign: string) => number }

function tableOf(operators: Operator[]): Table {
    const listed = new Map(operators.map(item => [item.insert, item]));
    const priority = (sign: string): number | undefined => {
        const item = listed.get(sign);
        if (item && item.operands !== 1) return item.priority;
        return LIKE[sign] ? priority(LIKE[sign]) : undefined;
    };
    return { priority, unary: sign => (sign === 'not' ? listed.get('not')?.priority ?? Infinity : Infinity) };
}

/** A sign that stands before its only operand: at the start, or behind another sign or an opening bracket. */
function isPrefix(tokens: Token[], index: number, table: Table) {
    const { text } = tokens[index];
    if (text !== 'not' && text !== '-' && text !== '+' && text !== '~') return false;
    const before = tokens[index - 1]?.text;
    return before === undefined || OPEN.has(before) || before === ',' || before === 'not' || table.priority(before) !== undefined;
}

/** How tightly the loosest sign outside brackets holds the text together; Infinity for a single thing. */
function bindingOf(text: string, table: Table): { priority: number; sign: string | null; negative: boolean } {
    const tokens = tokensOf(text);
    let lowest = { priority: Infinity, sign: null as string | null };
    tokens.forEach((token, index) => {
        if (token.depth !== 0) return;
        let priority: number | undefined;
        if (LOOSE.has(token.text)) priority = -Infinity;
        else if (isPrefix(tokens, index, table)) priority = token.text === 'not' ? table.unary('not') : undefined;
        else priority = table.priority(token.text);
        if (priority !== undefined && priority < lowest.priority) lowest = { priority, sign: token.text };
    });
    return { ...lowest, negative: tokens[0]?.text === '-' };
}

/** Whether this part of a text is something that can stand as an operand. */
function isOperand(text: string, start: number, end: number, table: Table) {
    const all = tokensOf(text);
    if (all.some(token => token.start < start && start < token.end || token.start < end && end < token.end)) return false;
    const tokens = tokensOf(text.slice(start, end));
    if (!tokens.length) return false;
    let depth = 0;
    for (const token of tokens) {
        if (OPEN.has(token.text)) depth++;
        else if (CLOSE.has(token.text) && --depth < 0) return false;
    }
    const first = tokens[0].text, last = tokens.at(-1)!.text;
    // Whether a sign at the start is a prefix shows only in the whole text.
    const leading = table.priority(first) !== undefined && !isPrefix(all, all.findIndex(token => token.start >= start), table);
    return depth === 0 && !leading && table.priority(last) === undefined && last !== 'not';
}

/** Whether what replaces [start, end) needs brackets because of the signs around it. */
function enclosed(text: string, start: number, end: number, made: { priority: number; sign: string | null }, table: Table) {
    if (made.priority === Infinity) return false;
    const tokens = tokensOf(text);
    const before = tokens.filter(token => token.end <= start);
    const left = before.at(-1)?.text;
    if (left !== undefined) {
        if (isPrefix(tokens, before.length - 1, table)) {
            if (table.unary(left) >= made.priority) return true;
        } else {
            const outer = table.priority(left);
            if (outer !== undefined && (outer > made.priority
                || outer === made.priority && !RIGHT_TO_LEFT.has(left) && !(left === made.sign && ASSOCIATIVE.has(left)))) return true;
        }
    }
    const right = tokens.find(token => token.start >= end)?.text;
    if (right === undefined) return false;
    // A unit or a member belongs to what stands directly before it.
    if (right === '[' || right === '.' || right === '->' || right === '.?') return true;
    const outer = table.priority(right);
    return outer !== undefined && (outer > made.priority || outer === made.priority && RIGHT_TO_LEFT.has(right));
}

/** The first gap is marked; without one the caret goes to `caret`. */
function marked(text: string, caret: number): Draft {
    const gap = text.indexOf(SLOT);
    return gap < 0 ? { text, start: caret, end: caret } : { text, start: gap, end: gap + SLOT.length };
}

/**
 * A value fills the marked part or an empty expression, otherwise the draft stays as it is. A sign or a function
 * takes the marked part, or the whole expression, as its (left) operand and adds a gap.
 */
export function place(draft: Draft, item: Item, operators: Operator[]): Draft {
    const table = tableOf(operators);
    let start = Math.max(0, Math.min(draft.start, draft.end, draft.text.length));
    let end = Math.min(draft.text.length, Math.max(draft.start, draft.end, 0));
    while (start < end && /\s/.test(draft.text[start])) start++;
    while (end > start && /\s/.test(draft.text[end - 1])) end--;
    const selected = end > start;
    const empty = !draft.text.trim();
    if (selected && !isOperand(draft.text, start, end, table)) return draft;
    if (item.kind === 'value' && !selected && !empty) return draft;

    const text = selected ? draft.text : draft.text.trim();
    if (!selected) { start = 0; end = text.length; }
    const operand = text.slice(start, end) || SLOT;
    const binding = bindingOf(operand, table);
    const wrap = (needed: boolean) => (needed ? `(${operand})` : operand);

    let made: string;
    let holds = { priority: Infinity, sign: null as string | null };
    if (item.kind === 'value') {
        made = item.insert;
        holds = bindingOf(made, table);
    } else if (item.kind === 'function') {
        made = `${item.insert}(${operand})`;
    } else {
        const sign = item.insert;
        const unary = operators.find(entry => entry.insert === sign)?.operands === 1;
        const priority = unary ? table.unary(sign) : table.priority(sign) ?? 0;
        holds = { priority, sign };
        if (unary) {
            made = `${sign} ${wrap(binding.priority < priority)}`;
        } else {
            const looser = binding.priority < priority || RIGHT_TO_LEFT.has(sign) && (binding.priority === priority || binding.negative);
            made = `${wrap(looser)} ${sign} ${SLOT}`;
        }
    }
    if (enclosed(text, start, end, holds, table)) made = `(${made})`;
    return marked(text.slice(0, start) + made + text.slice(end), start + made.length);
}
