/**
 * Writes scripts/matlab/adia_xb_accuracy.m: the hardest blocks of every X-Bridges group (scripts/lib/xbAccuracySpec.ts) with
 * the values the X-Bridges engine computes in double precision, to compare them with Simulink.
 *
 *   npx tsx scripts/build_xb_accuracy.ts
 */
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { accuracyScript } from './lib/xbAccuracyMatlab';
import { cases } from './lib/xbAccuracySpec';

const out = resolve(dirname(fileURLToPath(import.meta.url)), 'matlab/adia_xb_accuracy.m');
writeFileSync(out, accuracyScript());
console.log(`${cases.length} cases, ${new Set(cases.flatMap((item) => item.blocks.map((block) => block.type))).size} block types; wrote ${out}`);
