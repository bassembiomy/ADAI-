/** The MATLAB script that compares the C of ADIA with the C of Embedded Coder; see scripts/build_embedded_coder_compare.ts. */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { front, generate } from '../../src/utils/stateMachine/smChartTestKit';

const MODEL_KEYS = ['tickMs', 'safetyMode', 'states', 'junctions', 'transitions', 'variables', 'layers', 'functions', 'enumTypes'];

/** What both sides of the comparison offer, so that one MEX gate serves both. */
const SIDE_H = `/* One side of the comparison. in: x, u, go of every tick. out: every compared output of every tick, or 0. */
#ifndef SIDE_H
#define SIDE_H
unsigned long side_bytes(void);
int side_run(const double *in, int ticks, double *out);
#endif
`;

const SIDE_MEX_C = `/* [values, bytes, ns per step, error, values of a second run] = gate(inputs, number of outputs) */
#include <time.h>
#include "mex.h"
#include "side.h"

void mexFunction(int nlhs, mxArray *plhs[], int nrhs, const mxArray *prhs[])
{
  mxArray *result[5];
  const double *in;
  int ticks;
  int outputs;
  int error;
  int k;
  double runs = 0.0;
  clock_t start;
  clock_t spent;
  if (nrhs != 2) {
    mexErrMsgTxt("Two inputs are needed.");
  }
  in = mxGetPr(prhs[0]);
  ticks = (int)mxGetN(prhs[0]);
  outputs = (int)mxGetScalar(prhs[1]);
  result[0] = mxCreateDoubleMatrix((mwSize)outputs, (mwSize)ticks, mxREAL);
  error = side_run(in, ticks, mxGetPr(result[0]));
  start = clock();
  do {
    (void)side_run(in, ticks, 0);
    runs += 1.0;
    spent = clock() - start;
  } while (spent < (clock_t)CLOCKS_PER_SEC);
  result[1] = mxCreateDoubleScalar((double)side_bytes());
  result[2] = mxCreateDoubleScalar(((double)spent * 1.0e9) / ((double)CLOCKS_PER_SEC * runs * (double)ticks));
  result[3] = mxCreateDoubleScalar((double)error);
  result[4] = mxCreateDoubleMatrix((mwSize)outputs, (mwSize)ticks, mxREAL);
  (void)side_run(in, ticks, mxGetPr(result[4]));
  for (k = 0; k < 5; k++) {
    if ((k < nlhs) || (k == 0)) {
      plhs[k] = result[k];
    } else {
      mxDestroyArray(result[k]);
    }
  }
}
`;

/** The C files that go into the script: the production code of the chart and the side of ADIA. `outputs` gives the order. */
export const adiaSide = (project: Record<string, unknown>, outputs: readonly string[]): Array<{ name: string; content: string }> => {
  const model = { schemaVersion: 5, ...Object.fromEntries(MODEL_KEYS.map((key) => [key, project[key]])) };
  const generated = generate(model, { includeVerificationPackage: false });
  if (generated.errors.length > 0) throw new Error(generated.errors.map((error) => error.message).join('; '));
  const variables = Object.values(front(model).ir!.variables) as Array<{ name: string; cName: string; fractionLength?: number }>;
  const cName = (name: string) => variables.find((entry) => entry.name === name)!.cName;
  const value = (name: string) => {
    const fraction = variables.find((entry) => entry.name === name)!.fractionLength ?? 0;
    return `(double)sm.data.${cName(name)}${fraction === 0 ? '' : ` / ${2 ** fraction}.0`}`;
  };
  return [
    ...generated.files.map(({ name, content }) => ({ name: name.replace(/^production\//, ''), content })).filter(({ name }) => /^[^/]+\.[ch]$/.test(name)),
    { name: 'side.h', content: SIDE_H },
    { name: 'side_mex.c', content: SIDE_MEX_C },
    { name: 'side_run.c', content: [
      '#include "sm_core.h"', '#include "side.h"', '', 'static ADIA_Instance_t sm;', '',
      'unsigned long side_bytes(void)', '{', '  return (unsigned long)sizeof(sm);', '}', '',
      '/* The first column of Stateflow is the entry of the chart: SM_Init. */',
      'int side_run(const double *in, int ticks, double *out)', '{', '  int k;', '  SM_Error_t error = SM_ERR_NONE;', '  SM_Error_t first = SM_ERR_NONE;',
      '  for (k = 0; k < ticks; k++) {', '    if (k == 0) {', '      error = SM_Init(&sm);', '    } else {',
      `      sm.data.${cName('x')} = (int32_t)in[3 * k];`, `      sm.data.${cName('u')} = in[(3 * k) + 1];`, `      sm.data.${cName('go')} = (int32_t)in[(3 * k) + 2];`,
      '      error = SM_Step(&sm, SM_TICK_MS);', '    }', '    if (first == SM_ERR_NONE) {', '      first = error;', '    }', '    if (out != 0) {',
      ...outputs.map((name) => `      *out++ = ${value(name)};`), '    }', '  }', '  return (int)first;', '}', '',
    ].join('\n') },
  ];
};

const SHARED = ['enumeration_or_empty', 'start_log', 'stop_log', 'full_message', 'set_if_present', 'of_modules', 'build_chart', 'add_functions', 'add_function', 'set_types',
  'module_titles', 'state_rows', 'junction_rows', 'transition_rows', 'data_rows', 'event_rows', 'expected_rows', 'input_values'];

const functionsOf = (script: string): Map<string, string> =>
  new Map(script.split(/^(?=function )/m).slice(1).map((text) => [/^function (?:[^=\n]*= *)?(\w+)/.exec(text)![1], `${text.replace(/\nend\n[^]*$/, '\nend')}\n`]));

export const embeddedCoderScript = async (project: Record<string, unknown>, sm500Script: string): Promise<string> => {
  const functions = functionsOf(sm500Script);
  const outputs = [...functions.get('expected_rows')!.matchAll(/^ {4}\d+, '(\w+)', /gm)].map((row) => row[1]);
  const zip = new JSZip();
  for (const { name, content } of adiaSide(project, outputs)) zip.file(name, content, { date: new Date(Date.UTC(2000, 0, 1)) });
  const packed = await zip.generateAsync({ type: 'base64', compression: 'DEFLATE', compressionOptions: { level: 9 } });
  const template = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'embedded_coder_template.m'), 'utf8');
  return [template, ...SHARED.map((name) => functions.get(name)!), '% The production C that ADIA generated from SM500_Showcase.adia, as a zip file in base64.',
    'function r = adia_zip()', 'r = {', ...packed.match(/.{1,240}/g)!.map((row) => `    '${row}'`), '    };', 'end', ''].join('\n');
};
