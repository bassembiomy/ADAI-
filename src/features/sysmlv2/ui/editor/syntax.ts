/** Tokens and keywords of the textual notation, as the kernel's Lexer.java and Keywords.java read them. */

export type TokenKind = 'keyword' | 'name' | 'quoted' | 'string' | 'number' | 'comment' | 'symbol' | 'invalid';
/** White space is left out; line notes are comments. */
export interface SyntaxToken { kind: TokenKind; start: number; end: number }

const words = (text: string): ReadonlySet<string> => new Set(text.split(' '));

export const KERML_KEYWORDS = words('about abstract alias all and as assoc behavior binding bool by '
    + 'chains class classifier comment composite conjugate conjugates conjugation connector const crosses '
    + 'datatype default dependency derived differences disjoining disjoint doc else end expr false feature '
    + 'featured featuring filter first flow for from function hastype if implies import in inout interaction '
    + 'intersects inv inverse inverting istype language library locale member meta metaclass metadata '
    + 'multiplicity namespace new nonunique not null of or ordered out package portion predicate private '
    + 'protected public redefines redefinition references rep return specialization specializes standard '
    + 'step struct subclassifier subset subsets subtype succession then to true type typed typing unions '
    + 'var xor');

export const SYSML_KEYWORDS = words('about abstract accept action actor after alias all allocate '
    + 'allocation analysis and as assert assign assume at attribute bind binding by calc case comment '
    + 'concern connect connection constant constraint crosses decide def default defined dependency derived '
    + 'do doc else end entry enum event exhibit exit expose false filter first flow for fork frame from '
    + 'hastype if implies import in include individual inout interface istype item join language library '
    + 'locale loop merge message meta metadata new nonunique not null objective occurrence of or ordered '
    + 'out package parallel part perform port private protected public redefines ref references render '
    + 'rendering rep require requirement return satisfy send snapshot specializes stakeholder standard '
    + 'state subject subsets succession terminate then timeslice to transition true until use variant '
    + 'variation verification verify via view viewpoint when while xor');

export const languageOf = (path: string): 'sysml' | 'kerml' => (path.endsWith('.kerml') ? 'kerml' : 'sysml');

// Longest first where one starts another.
const SYMBOLS = ['::>', ':>>', '===', '!==', ':>', '::', ':=', '==', '!=', '<=', '>=', '=>', '->', '..', '.?', '??', '**', '@@',
    ...':;,{}()[]*=<>.?@#&|^~+-/%$'];

/** White space as Java's Character.isWhitespace has it (no no-break spaces), and the byte order mark. */
const SPACE = /[\t-\r\x1c- \u1680\u2000-\u2006\u2008-\u200a\u2028\u2029\u205f\u3000\ufeff]+/y;
const NAME = /[A-Za-z_]\w*/y;
const NUMBER = /(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?/y;

export function tokenize(text: string, language: 'sysml' | 'kerml' = 'sysml'): SyntaxToken[] {
    const reserved = language === 'kerml' ? KERML_KEYWORDS : SYSML_KEYWORDS;
    const tokens: SyntaxToken[] = [];
    let at = 0;
    const match = (pattern: RegExp) => {
        pattern.lastIndex = at;
        return pattern.test(text) ? pattern.lastIndex : 0;
    };
    const push = (kind: TokenKind, end: number) => {
        tokens.push({ kind, start: at, end });
        at = end;
    };
    const closed = (close: string, from: number) => {
        const found = text.indexOf(close, from);
        push(found < 0 ? 'invalid' : 'comment', found < 0 ? text.length : found + close.length);
    };
    while (at < text.length) {
        const char = text[at];
        let end: number;
        if ((end = match(SPACE))) at = end;
        else if (text.startsWith('//*', at)) closed('*/', at + 3);
        else if (text.startsWith('//', at)) {
            const newline = text.indexOf('\n', at);
            push('comment', newline < 0 ? text.length : newline);
        } else if (text.startsWith('/*', at)) closed('*/', at + 2);
        else if ((end = match(NAME))) push(reserved.has(text.slice(at, end)) ? 'keyword' : 'name', end);
        else if ((end = match(NUMBER))) push('number', end);
        else if (char === '\'' || char === '"') {
            let close = at + 1;
            while (close < text.length && text[close] !== char && !(char === '\'' && text[close] === '\n')) close += text[close] === '\\' ? 2 : 1;
            if (text[close] === char) push(char === '"' ? 'string' : 'quoted', close + 1);
            else push('invalid', Math.min(close, text.length));
        } else {
            const symbol = SYMBOLS.find(item => text.startsWith(item, at));
            push(symbol ? 'symbol' : 'invalid', at + (symbol?.length ?? 1));
        }
    }
    return tokens;
}
