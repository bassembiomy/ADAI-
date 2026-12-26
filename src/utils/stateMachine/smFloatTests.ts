/**
 * NaN / infinity / sign tests of the generated C, as plain comparisons.
 *
 * The C99 <math.h> classification macros (isnan, isfinite, isinf, signbit) are type-generic. mingw-w64 expands them to one
 * call per floating type inside the caller's source line, so every use on a `double` is reported by -Wfloat-conversion
 * ("conversion from 'double' to 'float' may change value") and a strict -Werror build of the generated C fails. The
 * generated C therefore uses SM_isnan / SM_isfinite / SM_isinf / SM_signbit for `double` and SM_F32_isnan ... for
 * `float` (no promotion to double on a single-precision FPU).
 *
 * `withFloatTests` defines, in each C source, exactly the tests that source uses. In C90 mode `portFileToC90` maps the
 * names to the SM_ISNAN ... macros of sm_c90_types.h and removes these definitions (copysign and fabsf are C99).
 */

const DEFINITIONS: readonly (readonly [name: string, body: string])[] = [
  // A NaN compares false with everything, so it fails the <= and the > tests.
  ['SM_isfinite', '(fabs(x) <= DBL_MAX)'],
  ['SM_F32_isfinite', '(fabsf(x) <= FLT_MAX)'],
  ['SM_isnan', '(!(fabs(x) <= HUGE_VAL))'],
  ['SM_F32_isnan', '(!(fabsf(x) <= HUGE_VALF))'],
  ['SM_isinf', '(fabs(x) > DBL_MAX)'],
  ['SM_F32_isinf', '(fabsf(x) > FLT_MAX)'],
  ['SM_signbit', '(copysign(1.0, (x)) < 0.0)'],
  ['SM_F32_signbit', '(copysignf(1.0f, (x)) < 0.0f)'],
];

const COMMENT = '/* NaN / infinity tests as comparisons: the type-generic <math.h> macros warn in strict builds on some toolchains. */';

/** The definitions (with the headers they need) of the tests used by `source`; '' when it uses none. */
export const renderFloatTests = (source: string): string => {
  const used = DEFINITIONS.filter(([name]) => new RegExp(`\\b${name}\\(`).test(source));
  if (used.length === 0) return '';
  return [COMMENT, ...used.map(([name, body]) => `#define ${name}(x) ${body}`)].join('\n');
};

/** Inserts the definitions after the include block at the top of a C source, which has <float.h> and <math.h>. */
export const withFloatTests = (source: string): string => {
  const block = renderFloatTests(source);
  if (block === '') return source;
  const include = /^#include [^\n]*(?:\n+#include [^\n]*)*/m.exec(source);
  if (include === null) throw new Error('Generated C uses a floating-point test but includes no header');
  const end = include.index + include[0].length;
  return `${source.slice(0, end)}\n\n${block}${source.slice(end)}`;
};

/** C90 mode: drop the definitions and use the sm_c90_types.h macros (they accept both floating types). */
export const floatTestsToC90 = (source: string): string => source
  .replace(`\n\n${COMMENT}`, '')
  .replace(/\n#define SM_(?:F32_)?(?:isfinite|isnan|isinf|signbit)\(x\) [^\n]*/g, '')
  .replace(/\bSM_(?:F32_)?(isfinite|isnan|isinf|signbit)\(/g, (_match, name: string) => `SM_${name.toUpperCase()}(`);
