/**
 * ISO C90 pass for the generated HIL package (cStandard === 'c90' only).
 *
 * C90 requires declarations at the start of a block, forbids a trailing comma in an enumerator list and has no
 * `inline` keyword or `snprintf`. The generated HIL sources are rewritten line by line: late declarations are hoisted
 * to the top of their block (an initializer becomes an assignment at the original place), `for (int i = ...)`
 * declares `i` at the top of the enclosing block, `static inline` becomes `static`, and the enumerator list no longer
 * ends with a comma.
 */

const TYPE = '(?:const\\s+)?(?:unsigned\\s+|signed\\s+|struct\\s+)?(?:char|short|int|long|float|double|size_t|bool|u?int(?:8|16|32|64)_t|[A-Za-z_]\\w*_t)';
const DECL = new RegExp(`^(\\s*)(${TYPE})\\s*(\\*?)\\s*([A-Za-z_]\\w*)\\s*(\\[[^\\]]*\\])?\\s*(?:=\\s*(.+?))?;\\s*$`);
const FOR_DECL = new RegExp(`^(\\s*)for\\s*\\(\\s*(${TYPE})\\s+([A-Za-z_]\\w*)\\s*=`);

const stripNoise = (line: string): string =>
  line.replace(/"(?:\\.|[^"\\])*"/g, '""').replace(/'(?:\\.|[^'\\])'/g, "''").replace(/\/\*.*?\*\//g, '').replace(/\/\/.*$/, '');

const withoutConst = (type: string): string => type.replace(/^const\s+/, '');

interface Block {
  /** Index in `out` where hoisted declarations are inserted. */
  insertAt: number;
  sawStatement: boolean;
}

/** Late declarations move to the start of their block; an initializer becomes an assignment at the original place. */
export const hoistDeclarations = (source: string): string => {
  const out: string[] = [];
  const stack: Block[] = [];
  let braceDepth = 0;
  let enumDepth = -1;
  for (const raw of source.split('\n')) {
    const code = stripNoise(raw);
    const trimmed = code.trim();
    const top = stack[stack.length - 1];
    let line = raw;
    let drop = false;
    if (top !== undefined && enumDepth < 0 && trimmed !== '' && !trimmed.startsWith('#')) {
      const forMatch = FOR_DECL.exec(line);
      const decl = forMatch ? null : DECL.exec(line);
      if (forMatch) {
        const indent = /^\s*/.exec(line)?.[0] ?? '    ';
        out.splice(top.insertAt, 0, `${indent}${withoutConst(forMatch[2])} ${forMatch[3]};`);
        top.insertAt += 1;
        line = line.replace(new RegExp(`for\\s*\\(\\s*${TYPE}\\s+`), 'for (');
        top.sawStatement = true;
      } else if (decl !== null && !/^\s*(?:return|else|goto|case|break|continue)\b/.test(line)) {
        if (top.sawStatement) {
          const [, indent, type, star, name, dims, init] = decl;
          out.splice(top.insertAt, 0, `${indent}${withoutConst(type)} ${star}${name}${dims ?? ''};`);
          top.insertAt += 1;
          if (init === undefined) drop = true;
          else line = `${indent}${name} = ${init};`;
        } else {
          top.insertAt = out.length + 1;
        }
      } else {
        top.sawStatement = true;
      }
    }
    if (!drop) out.push(line);
    for (const ch of code) {
      if (ch === '{') {
        braceDepth += 1;
        if (enumDepth < 0 && /\benum\b/.test(code)) enumDepth = braceDepth;
        else if (enumDepth < 0) stack.push({ insertAt: out.length, sawStatement: false });
      } else if (ch === '}') {
        if (enumDepth === braceDepth) enumDepth = -1;
        else stack.pop();
        braceDepth -= 1;
      }
    }
  }
  return out.join('\n');
};

const dropEnumTrailingComma = (source: string): string =>
  source.replace(/(typedef\s+enum\b[^{};]*\{[^{}]*?),(\s*\})/g, '$1$2');

/** Port one generated HIL C source / header to C90. */
export const portHilSourceToC90 = (content: string): string =>
  dropEnumTrailingComma(hoistDeclarations(content.replace(/\bstatic\s+inline\b/g, 'static')));
