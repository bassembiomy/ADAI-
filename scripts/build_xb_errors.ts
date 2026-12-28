/**
 * Writes scripts/matlab/adia_xb_errors.m: mistakes in X-Bridges diagrams (scripts/lib/xbErrorsSpec.ts) with what the engine
 * reports, to compare with what Simulink reports for the same diagrams.
 *
 *   npx tsx scripts/build_xb_errors.ts
 */
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { errorsScript } from './lib/xbErrorsMatlab';
import { mistakes } from './lib/xbErrorsSpec';

const out = resolve(dirname(fileURLToPath(import.meta.url)), 'matlab/adia_xb_errors.m');
writeFileSync(out, errorsScript());
console.log(`${mistakes.length} mistakes; wrote ${out}`);
