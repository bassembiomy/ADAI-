// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { floatTestsToC90, renderFloatTests, withFloatTests } from './smFloatTests';

const STRICT = ['-std=c99', '-Wall', '-Wextra', '-Werror', '-pedantic', '-Wconversion', '-Wfloat-conversion', '-Wdouble-promotion', '-Wshadow'];
const row = (type: string, prefix: string): string =>
  `static void ${type}_row(${type} x) { (void)printf("%d%d%d%d\\n", ${prefix}isfinite(x) ? 1 : 0, ${prefix}isnan(x) ? 1 : 0, ${prefix}isinf(x) ? 1 : 0, ${prefix}signbit(x) ? 1 : 0); }`;
const PROGRAM = `#include <float.h>
#include <math.h>
#include <stdio.h>

${row('double', 'SM_')}
${row('float', 'SM_F32_')}
int main(void)
{
    double_row(0.0); double_row(-0.0); double_row(-1.5); double_row(DBL_MAX); double_row(DBL_MIN); double_row((double)NAN); double_row((double)INFINITY); double_row(-(double)INFINITY);
    float_row(0.0f); float_row(-0.0f); float_row(-1.5f); float_row(FLT_MAX); float_row(FLT_MIN); float_row(NAN); float_row(INFINITY); float_row(-INFINITY);
    return 0;
}
`;

describe('floating-point tests of the generated C', () => {
  it('compile without a diagnostic under strict flags and classify finite, NaN, infinite and signed values', () => {
    const dir = mkdtempSync(join(tmpdir(), 'adia-float-tests-'));
    try {
      writeFileSync(join(dir, 't.c'), withFloatTests(PROGRAM));
      execFileSync('gcc', [...STRICT, 't.c', '-o', 't.exe', '-lm'], { cwd: dir, stdio: 'pipe' });
      const rows = execFileSync(join(dir, 't.exe')).toString().trim().split(/\r?\n/);
      // columns: finite, NaN, infinite, sign; the sign of a NaN is not specified, so only its first three columns count
      const expected = ['1000', '1001', '1001', '1000', '1000', '010', '0010', '0011'];
      const actual = rows.map((text) => (text.startsWith('01') ? text.slice(0, 3) : text));
      expect(actual).toEqual([...expected, ...expected]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it('defines only the tests a source uses, after its include block', () => {
    expect(withFloatTests('#include <math.h>\nint a;\n')).toBe('#include <math.h>\nint a;\n');
    const source = withFloatTests('#include <float.h>\n#include <math.h>\n\nint f(double v) { return SM_isnan(v); }\n');
    expect(source.match(/^#define .*$/gm)).toEqual(['#define SM_isnan(x) (!(fabs(x) <= HUGE_VAL))']);
    expect(source.indexOf('#define')).toBeGreaterThan(source.indexOf('#include <math.h>'));
    expect(source.indexOf('#define')).toBeLessThan(source.indexOf('int f'));
  });

  it('C90 mode uses the sm_c90_types.h macros and keeps no definition', () => {
    const raw = '#include <math.h>\n\nint f(double v, float w) { return SM_isnan(v) && SM_F32_isfinite(w); }\n';
    expect(renderFloatTests(raw)).not.toBe('');
    expect(floatTestsToC90(withFloatTests(raw)))
      .toBe('#include <math.h>\n\nint f(double v, float w) { return SM_ISNAN(v) && SM_ISFINITE(w); }\n');
  });
});
