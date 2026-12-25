/**
 * ISO C90 portability pass for generated C (cStandard === 'c90' only; every other standard is untouched).
 *
 * In C90 mode no generated file includes <stdint.h> / <stdbool.h> (they are C99). One type header,
 * `sm_c90_types.h`, provides width-correct fixed-width typedefs chosen with <limits.h> (uint32_t must be 32 bits on
 * LP64 hosts, where `unsigned long` is 64 bits) and C90 replacements for the C99 math classification macros.
 */
import { hoistDeclarations } from '../../engine/hil/hilC90';
import { floatTestsToC90 } from './smFloatTests';

export interface C90File {
  name: string;
  content: string;
}

export const C90_TYPES_HEADER_NAME = 'sm_c90_types.h';

/** C++ test-shim sources (Arduino / HAL stand-ins) are not C90 translation units. */
const SHIM_BASENAMES = new Set([
  'Arduino.h', 'Arduino.cpp', 'SPI.h', 'Wire.h', 'SoftwareSerial.h', 'stm32f4xx_hal.h', 'stm32f1xx_hal.h',
]);

/** bool and the 8/16/32-bit types, width-correct via <limits.h>; guarded so any generated header may embed it. */
export const C90_BASIC_TYPES = `#ifndef SM_C90_BASIC_TYPES
#define SM_C90_BASIC_TYPES
#include <limits.h>
#ifndef __cplusplus
typedef unsigned char bool;
#define true 1
#define false 0
#endif

#if UCHAR_MAX != 0xFFU
#error "unsigned char must be 8 bits"
#endif
typedef unsigned char uint8_t;
typedef signed char int8_t;

#if USHRT_MAX == 0xFFFFU
typedef unsigned short uint16_t;
typedef signed short int16_t;
#elif UINT_MAX == 0xFFFFU
typedef unsigned int uint16_t;
typedef signed int int16_t;
#else
#error "no 16-bit integer type found"
#endif

#if UINT_MAX == 0xFFFFFFFFUL
typedef unsigned int uint32_t;
typedef signed int int32_t;
#elif ULONG_MAX == 0xFFFFFFFFUL
typedef unsigned long uint32_t;
typedef signed long int32_t;
#else
#error "no 32-bit integer type found"
#endif
#endif /* SM_C90_BASIC_TYPES */`;

export const renderC90TypesHeader = (): string => `/* ISO C90 fixed-width types and math helpers for ADIA generated code (no <stdint.h> / <stdbool.h>). */
#ifndef SM_C90_TYPES_H
#define SM_C90_TYPES_H

#include <float.h>
#include <math.h>

${C90_BASIC_TYPES}
#define SM_UINT32_MAX 0xFFFFFFFFUL

/* 64-bit types (X-Bridges stored integers): C90 has none, use the widest the compiler offers. */
#if ULONG_MAX > 0xFFFFFFFFUL
typedef unsigned long uint64_t;
typedef signed long int64_t;
#elif defined(__GNUC__)
__extension__ typedef unsigned long long uint64_t;
__extension__ typedef signed long long int64_t;
#else
#error "no 64-bit integer type found"
#endif

#ifndef INFINITY
#define INFINITY HUGE_VAL
#endif
#ifndef NAN
#define NAN (0.0 / 0.0)
#endif

/* C90 replacements for the C99 <math.h> classification macros and trunc. */
#define SM_ISNAN(x) ((x) != (x))
#define SM_ISFINITE(x) ((x) == (x) && fabs(x) <= DBL_MAX)
#define SM_ISINF(x) ((x) == (x) && fabs(x) > DBL_MAX)
#define SM_SIGNBIT(x) (((x) < 0.0) || (((x) == 0.0) && ((1.0 / (x)) < 0.0)))
#define SM_TRUNC(x) (((x) < 0.0) ? ceil(x) : floor(x))

#endif /* SM_C90_TYPES_H */
`;

const isTranslationFile = (name: string): boolean => {
  const base = name.slice(name.lastIndexOf('/') + 1);
  return /\.(c|h)$/.test(name) && !SHIM_BASENAMES.has(base);
};

export const portFileToC90 = (content: string): string => {
  let result = content;
  let typesIncluded = result.includes(`"${C90_TYPES_HEADER_NAME}"`);
  result = result.replace(/^[ \t]*#include <(?:stdint|stdbool)\.h>[ \t]*\r?\n/gm, () => {
    if (typesIncluded) return '';
    typesIncluded = true;
    return `#include "${C90_TYPES_HEADER_NAME}"\n`;
  });
  result = result.replace(/#ifndef UINT32_MAX\r?\n#define UINT32_MAX \(?0xFFFFFFFFU\)?\r?\n#endif\r?\n\r?\n?/g, '');
  result = result.replace(/\bUINT32_C\((\d+)\)/g, '$1UL');
  result = result.replace(/\bUINT64_C\((\d+)\)/g, '((uint64_t)$1)');
  result = result.replace(/\bINT64_C\((\d+)\)/g, '((int64_t)$1)');
  result = result.replace(/\bUINT32_MAX\b/g, 'SM_UINT32_MAX');
  result = floatTestsToC90(result);
  result = result.replace(/\bisnan\(/g, 'SM_ISNAN(');
  result = result.replace(/\bisfinite\(/g, 'SM_ISFINITE(');
  result = result.replace(/\bisinf\(/g, 'SM_ISINF(');
  result = result.replace(/\bsignbit\(/g, 'SM_SIGNBIT(');
  result = result.replace(/\btrunc\(/g, 'SM_TRUNC(');
  return result;
};

/** Port every C source / header; add the one C90 type header next to each `sm_config.h`. Idempotent. */
export const portFilesToC90 = (files: readonly C90File[]): C90File[] => {
  const present = new Set(files.map((file) => file.name));
  const ported = files.map((file) => {
    if (!isTranslationFile(file.name) || file.name.endsWith(C90_TYPES_HEADER_NAME)) return file;
    // The X-Bridges numerics declare their constants next to the use, which C90 does not allow.
    const portable = portFileToC90(file.content);
    const content = file.name.endsWith('.c') ? hoistDeclarations(portable) : portable;
    return content === file.content ? file : { ...file, content };
  });
  const added: C90File[] = [];
  for (const file of files) {
    if (!file.name.endsWith('sm_config.h')) continue;
    const name = `${file.name.slice(0, file.name.length - 'sm_config.h'.length)}${C90_TYPES_HEADER_NAME}`;
    if (present.has(name)) continue;
    present.add(name);
    added.push({ name, content: renderC90TypesHeader() });
  }
  return [...ported, ...added];
};
