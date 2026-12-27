/**
 * scripts/matlab/adia_embedded_coder_compare.m: the C of ADIA against the C of Embedded Coder for the chart of SM500_Showcase.adia.
 *
 *   npx tsx scripts/build_embedded_coder_compare.ts
 *
 * The chart is the one of scripts/matlab/adia_sm500_compare.m, function by function (that script ran in MATLAB). The C of ADIA is
 * generated here from the saved project and stored in the script. Run it again after build_sm500_showcase.ts or a change of the C.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { embeddedCoderScript } from './lib/embeddedCoderMatlab';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const text = await embeddedCoderScript(JSON.parse(readFileSync(resolve(ROOT, 'SM500_Showcase.adia'), 'utf8')),
  readFileSync(resolve(ROOT, 'scripts/matlab/adia_sm500_compare.m'), 'utf8'));
writeFileSync(resolve(ROOT, 'scripts/matlab/adia_embedded_coder_compare.m'), text);
console.log(`scripts/matlab/adia_embedded_coder_compare.m: ${Math.round(text.length / 1024)} KB`);
