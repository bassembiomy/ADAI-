/**
 * Assessment work products of an exported Generate C/H package: MISRA documentation, traceability matrix and the
 * certification work product list. Everything is derived from the final generated files and the test manifest; a
 * statement that was not measured is marked as such.
 */
import { usesFixedPoint } from './smFixedPoint';
import type { SemanticModel } from './smSemanticModel';
import type { VerificationBundle } from './smVerificationEvidence';
import type { VerificationEvidence } from './smReports';
import { renderMisraComplianceReport } from './smMisraCompliance';

interface PackageFile {
  name: string;
  content: string;
}

interface ManifestCase {
  id: string;
  applicability: { status: string };
  traceability: { stateIds: readonly string[]; transitionIds: readonly string[] };
}

interface TraceBlock {
  file: string;
  line: number;
  symbol: string;
}

interface CFunction {
  name: string;
  file: string;
  /** Body without comments and literals. */
  body: string;
  traced: boolean;
}

const lines = (...parts: string[]): string => `${parts.join('\n')}\n`;

/** Ids that start with TEST- are placeholders of the test planner, not requirements. */
const requirementsOf = (ids: readonly string[]): string[] =>
  [...new Set(ids.filter((id) => !id.startsWith('TEST-')))].sort();

/** Comments and literals blanked, line structure kept. */
const stripC = (source: string): string => source.replace(
  /\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g,
  (match) => match.replace(/[^\n]/g, ' '),
);

const traceBlocks = (files: readonly PackageFile[]): Map<string, TraceBlock> => {
  const blocks = new Map<string, TraceBlock>();
  for (const file of files) {
    file.content.split('\n').forEach((text, index) => {
      const match = /\/\* TRACE-BEGIN: traceId=(\S+) symbol=(\S+)/.exec(text);
      if (match && !blocks.has(match[1])) blocks.set(match[1], { file: file.name, line: index + 1, symbol: match[2] });
    });
  }
  return blocks;
};

/** Function definitions of the generated sources (generator layout: braces of a body in column 0). */
const functionsOf = (files: readonly PackageFile[]): CFunction[] => {
  const functions: CFunction[] = [];
  for (const file of files) {
    const raw = file.content.split('\n');
    const code = stripC(file.content).split('\n');
    for (let index = 1; index < code.length; index += 1) {
      if (code[index].trimEnd() !== '{') continue;
      let head = index - 1;
      while (head > 0 && !code[head].includes('(')) head -= 1;
      const name = /^[A-Za-z_][\w \t*]*?\b([A-Za-z_]\w*)\s*\(/.exec(code[head])?.[1];
      if (name === undefined) continue;
      let end = index + 1;
      while (end < code.length && code[end].trimEnd() !== '}') end += 1;
      const around = raw.slice(Math.max(0, head - 1), end + 1).join('\n');
      functions.push({
        name,
        file: file.name,
        body: code.slice(index + 1, end).join('\n'),
        traced: around.includes('TRACE-BEGIN'),
      });
      index = end;
    }
  }
  return functions;
};

/** Longest chain of generated functions in frames; `recursive` lists functions on a call cycle. */
const callDepth = (files: readonly PackageFile[], functions: readonly CFunction[]) => {
  const calls = (body: string): string[] => [...body.matchAll(/\b([A-Za-z_]\w*)\s*\(/g)].map((match) => match[1]);
  const macros = new Map<string, string[]>();
  for (const file of files) {
    for (const match of stripC(file.content).matchAll(/^#define ([A-Za-z_]\w*)\([^)\n]*\)(.*)$/gm)) {
      macros.set(match[1], [...(macros.get(match[1]) ?? []), ...calls(match[2])]);
    }
  }
  const bodies = new Map<string, string[]>();
  for (const fn of functions) bodies.set(fn.name, [...(bodies.get(fn.name) ?? []), ...calls(fn.body)]);
  const calleesOf = (name: string): string[] => [...new Set((bodies.get(name) ?? []).flatMap((callee) =>
    (bodies.has(callee) ? [callee] : (macros.get(callee) ?? []).filter((inner) => bodies.has(inner)))))];

  const recursive = new Set<string>();
  const memo = new Map<string, string[]>();
  const open = new Set<string>();
  const chain = (name: string): string[] => {
    const known = memo.get(name);
    if (known) return known;
    if (open.has(name)) {
      recursive.add(name);
      return [];
    }
    open.add(name);
    let best: string[] = [];
    for (const callee of calleesOf(name)) {
      const candidate = chain(callee);
      if (candidate.length > best.length) best = candidate;
    }
    open.delete(name);
    const result = [name, ...best];
    memo.set(name, result);
    return result;
  };
  let deepest: string[] = [];
  for (const name of [...bodies.keys()].sort()) {
    const candidate = chain(name);
    if (candidate.length > deepest.length) deepest = candidate;
  }
  return { deepest, recursive: [...recursive].sort() };
};

/** RFC 4180 quoting; a leading quote mark keeps spreadsheets from reading a model text as a formula. */
const csvField = (value: string): string => {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};

interface ElementTrace {
  kind: 'state' | 'transition';
  id: string;
  name: string;
  requirements: string[];
  block: TraceBlock | undefined;
  tests: string[];
}

const elementTraces = (
  ir: SemanticModel,
  blocks: ReadonlyMap<string, TraceBlock>,
  cases: readonly ManifestCase[],
): ElementTrace[] => ir.traceableElements
  .filter((element) => element.kind === 'state' || element.kind === 'transition')
  .map((element) => {
    const kind = element.kind as 'state' | 'transition';
    const transition = ir.transitions[element.id];
    const stateName = (id: string): string => ir.states[id]?.name ?? id;
    const name = kind === 'state'
      ? stateName(element.id)
      : `${stateName(transition.sourceStateId)} -> ${stateName(transition.destinationStateId)}`;
    const tests = cases
      .filter((test) => test.applicability.status === 'applicable'
        && (kind === 'state' ? test.traceability.stateIds : test.traceability.transitionIds).includes(element.id))
      .map((test) => test.id)
      .sort();
    return {
      kind, id: element.id, name, requirements: requirementsOf(element.requirementIds),
      block: blocks.get(element.traceId), tests,
    };
  })
  .sort((left, right) => left.kind.localeCompare(right.kind) || left.id.localeCompare(right.id));

const traceabilityMatrix = (elements: readonly ElementTrace[]): string => lines(
  'requirement,element_kind,element_id,element_name,file,line,symbol,test_cases',
  ...elements.flatMap((element) => (element.requirements.length > 0 ? element.requirements : ['']).map((requirement) => [
    requirement, element.kind, element.id, element.name, element.block?.file ?? '',
    element.block ? String(element.block.line) : '', element.block?.symbol ?? '', element.tests.join(';'),
  ].map(csvField).join(','))),
);

const bullets = (items: readonly string[]): string[] => (items.length > 0 ? items.map((item) => `- ${item}`) : ['None.']);

const traceabilityReport = (
  ir: SemanticModel,
  elements: readonly ElementTrace[],
  functions: readonly CFunction[],
): string => {
  const requirements = requirementsOf(elements.flatMap((element) => element.requirements));
  const untested = requirements.filter((requirement) =>
    !elements.some((element) => element.requirements.includes(requirement) && element.tests.length > 0));
  const label = (element: ElementTrace): string => `${element.kind} \`${element.id}\` (${element.name.replace(/[\r\n`]+/g, ' ')})`;
  const untraced = elements.filter((element) => element.requirements.length === 0);
  const withoutCode = elements.filter((element) => element.block === undefined);
  const withoutTest = elements.filter((element) => element.tests.length === 0);
  return lines(
    '# Traceability report',
    '',
    `Model hash (SHA-256): ${ir.modelHash}`,
    '',
    'Matrix: `traceability_matrix.csv`. File and line point to the first TRACE-BEGIN marker of the element in',
    '`production/`. Test cases are designed cases of `test_manifest.json`; this export has not executed them.',
    'States and transitions are traced (guards and actions belong to their transition or state). A requirement linked',
    'to another kind of element does not appear.',
    '',
    '## Counts',
    '',
    `- States: ${elements.filter((element) => element.kind === 'state').length}`,
    `- Transitions: ${elements.filter((element) => element.kind === 'transition').length}`,
    `- Requirements linked to them: ${requirements.length}`,
    `- Elements without a requirement: ${untraced.length}`,
    `- Elements without a trace marker in the code: ${withoutCode.length}`,
    `- Elements without a test case: ${withoutTest.length}`,
    `- Requirements without a test case: ${untested.length}`,
    '',
    '## Elements without a requirement',
    '',
    ...bullets(untraced.map(label)),
    '',
    '## Elements without a trace marker in the code',
    '',
    ...bullets(withoutCode.map(label)),
    '',
    '## Elements without a test case',
    '',
    ...bullets(withoutTest.map(label)),
    '',
    '## Requirements without a test case',
    '',
    ...bullets(untested),
    '',
    '## Code without a model element (functions outside every TRACE block)',
    '',
    'Run-time infrastructure and helpers, including the per-state entry, exit and action helpers, which carry no',
    'marker of their own. A structural coverage or code review has to account for them.',
    '',
    ...bullets([...new Set(functions.filter((fn) => !fn.traced).map((fn) => `\`${fn.name}\` (${fn.file})`))].sort()),
  );
};

/** Facts checked on the generated production files of this package. */
const designFacts = (ir: SemanticModel, files: readonly PackageFile[], functions: readonly CFunction[]): string[] => {
  const code = stripC(files.map((file) => file.content).join('\n'));
  const { deepest, recursive } = callDepth(files, functions);
  const heap = [...code.matchAll(/\b(malloc|calloc|realloc|free)\s*\(/g)].map((match) => match[1]);
  const pointerTypes = [...code.matchAll(/\(\s*\*\s*([A-Za-z_]\w*)\s*\)\s*\(/g)].map((match) => match[1]);
  const multiReturn = functions.filter((fn) => (fn.body.match(/\breturn\b/g)?.length ?? 0) > 1).map((fn) => fn.name);
  const forLoops = [...code.matchAll(/\bfor\s*\(([^;]*);([^;]*);/g)];
  const constantBound = forLoops.filter((match) => /<=?\s*(?:[A-Z][A-Z0-9_]*|\d+U?L?)\s*$/.test(match[2])).length;
  const whileLoops = code.match(/\bwhile\s*\((?!\s*0U?\s*\))/g)?.length ?? 0;
  return [
    '| Property | Result on the generated `production/` files |',
    '|---|---|',
    `| recursion | ${recursive.length === 0 ? 'none found in the call graph' : `FOUND: ${recursive.join(', ')}`} |`,
    `| dynamic memory | ${heap.length === 0 ? 'no call of malloc, calloc, realloc or free' : `FOUND: ${[...new Set(heap)].join(', ')}`} |`,
    `| function pointers | ${pointerTypes.length === 0 ? 'none' : [...new Set(pointerTypes)].map((type) => (type === 'SM_TraceSink_t' ? 'the optional trace sink SM_TraceSink_t (compiled with SM_TRACE_ENABLED only)' : type)).join(', ')} |`,
    `| single exit | ${multiReturn.length === 0 ? 'every function has at most one return statement' : `more than one return in: ${multiReturn.join(', ')}`} |`,
    `| loops | ${forLoops.length} for loops, ${constantBound} of them with a constant upper bound; ${whileLoops} while loops${constantBound === forLoops.length && whileLoops === 0 ? '' : ' (review the others)'} |`,
    `| static call depth of this chart | ${deepest.length} generated functions: ${deepest.join(' -> ')} |`,
    `| states / layers | ${Object.keys(ir.states).length} states, ${Object.keys(ir.layers).length} layers |`,
    '',
    'The call depth does not include C library and MCAL functions, the trace sink or interrupts.',
    '',
    '### RAM and stack',
    '',
    'The chart data is in `ADIA_Instance_t`, allocated by the caller. Its size depends on the target ABI: measure',
    '`sizeof(ADIA_Instance_t)` with the target compiler. Measure the stack with the target compiler too, for example',
    '`gcc -fstack-usage -c production/*.c` (frame size per function in the `.su` files), and add the frames along the',
    'call chain above plus the library, MCAL and interrupt use. No RAM or stack figure was measured by this export.',
  ];
};

const workProductRows: ReadonlyArray<readonly [string, string, string]> = [
  ['ISO 26262-6', 'Software unit design and implementation (generated C, `production/`)', 'Provided (`production/`)'],
  ['ISO 26262-6', 'Requirement, model, code and test traceability', 'Provided (`verification/traceability_matrix.csv`, `traceability_report.md`)'],
  ['ISO 26262-6', 'Coding guideline evidence (MISRA C:2012)', 'Provided as plan (`verification/misra_compliance_report.md`); the analysis is To be run'],
  ['ISO 26262-6', 'Unit test specification and test code', 'Provided (`tests/`, `verification/test_manifest.json`)'],
  ['ISO 26262-6', 'Unit and integration test results, structural coverage (statement, branch, MC/DC)', 'To be run'],
  ['ISO 26262-6', 'Software safety requirements, architectural design, safety analyses', 'Project responsibility'],
  ['ISO 26262-8', 'Tool classification and qualification of the generator and of the verification tools', 'Project responsibility (proposal below)'],
  ['ISO 26262-8', 'Configuration management and change management', 'Project responsibility'],
  ['IEC 61508-3', 'Source code, static metrics and testing report', 'Provided (`production/`, `verification/static_metrics_report.md`, `sm_testing_report.md`)'],
  ['IEC 61508-3', 'Software module testing, static analysis, dynamic analysis results', 'To be run'],
  ['IEC 61508-3', 'Software safety requirements specification, validation plan, functional safety assessment', 'Project responsibility'],
  ['DO-178C / DO-331', 'Source code and trace data model to code to test', 'Provided (`production/`, `verification/traceability_matrix.csv`)'],
  ['DO-178C / DO-331', 'Model coverage analysis and requirements-based test results, structural coverage', 'To be run'],
  ['DO-178C / DO-331', 'High and low level requirements, standards, plans (PSAC, SDP, SVP), reviews', 'Project responsibility'],
  ['DO-178C / DO-331', 'Source to object code verification (level A)', 'Not provided'],
  ['DO-330', 'Tool operational requirements, tool qualification plan and tool qualification data', 'Not provided'],
  ['EN 50128', 'Source code, traceability and test specification', 'Provided (`production/`, `tests/`, `verification/`)'],
  ['EN 50128', 'Verification report, tool class (T3) justification', 'Project responsibility'],
  ['IEC 62304', 'Software unit implementation and unit verification material', 'Provided (`production/`, `tests/`)'],
  ['IEC 62304', 'Software development plan, risk management (ISO 14971), release', 'Project responsibility'],
  ['IEEE 754', 'Assumptions on floating-point arithmetic', 'Provided (section below); To be run on the target'],
  ['IEEE 1012', 'Verification and validation plan, independence, V&V reports', 'Project responsibility'],
  ['ISO/IEC/IEEE 29119', 'Test design (test cases with traceability)', 'Provided (`verification/test_manifest.json`, `tests/`)'],
  ['ISO/IEC/IEEE 29119', 'Test execution log and test completion report', 'To be run'],
  ['All', 'Qualified static analysis / MISRA checker, qualification kit of the generator', 'Not provided'],
  ['All', 'Worst-case execution time analysis, stack measurement on the target', 'To be run'],
];

const certificationWorkProducts = (
  ir: SemanticModel,
  generatorVersion: string,
  files: readonly PackageFile[],
  functions: readonly CFunction[],
): string => lines(
  '# Certification work products',
  '',
  `- Generator: ADIA State Machine Coder ${generatorVersion}`,
  `- Model hash (SHA-256): ${ir.modelHash}`,
  `- C standard: ${ir.verification.cStandard.toUpperCase()}`,
  '',
  'Neither the generator nor this package holds a certificate or a tool qualification. Certification needs an',
  'independent assessment of a tool version and of the project that uses it; this list shows what the export gives',
  'as input to it and what is still missing.',
  '',
  '## 1. Work products by standard',
  '',
  'Status: Provided (file in this export), To be run (a tool or test has to be run; no result here), Project',
  'responsibility, Not provided.',
  '',
  '| Standard | Work product | Status |',
  '|---|---|---|',
  ...workProductRows.map((row) => `| ${row.join(' | ')} |`),
  '',
  '## 2. Design facts of the generated code',
  '',
  ...designFacts(ir, files, functions),
  '',
  '## 3. IEEE 754 assumptions',
  '',
  '- Model arithmetic is evaluated in IEEE 754 binary64 (`double`) where the value is not a plain 32-bit integer',
  '  operation; `single` variables are binary32.',
  '- Integers are exact in `double` up to 2^53 in magnitude.',
  '- Rounding mode: round to nearest, ties to even (the default). The code does not change it.',
  '- No fused multiply-add contraction, no excess precision, no flush-to-zero, NaN and infinity honoured.',
  '- Do not use: `-ffast-math`, `-Ofast`, `-funsafe-math-optimizations`, `-fassociative-math`,',
  '  `-freciprocal-math`, `-ffinite-math-only`, `-fno-signed-zeros`, `-ffp-contract=fast`, `-mfpmath=387`,',
  '  MSVC `/fp:fast`, armclang `-ffp-mode=fast`, IAR `--relaxed_fp` or the equivalent of the target compiler.',
  '- Build with `-ffp-contract=off` (GCC contracts by default in its GNU dialects).',
  '- A target without IEEE 754 conforming arithmetic (in software or hardware) is outside these assumptions.',
  ...(usesFixedPoint(ir)
    ? ['- Fixed-point data are stored integers (real-world value times 2^fraction); their operations use `int64_t`.']
    : []),
  '',
  '## 4. Proposed tool classification (to be confirmed)',
  '',
  'These are proposals of the tool supplier for the integrator, not results of a qualification.',
  '',
  '| Standard | Proposal | Condition |',
  '|---|---|---|',
  '| ISO 26262-8 clause 11 | TI2, TD2, TCL2 | With the generated tests, coverage, static analysis and back-to-back comparison run and reviewed; without them TD3, TCL3. |',
  '| IEC 61508-4 | T3 (the output is part of the executable software) | A code generator is a T3 tool; IEC 61508-3 clause 7.4.4 asks for evidence that it conforms to its specification. |',
  '| DO-330 | TQL-1 (criterion 1, level A) if the output is not verified; TQL-5 (criterion 3) for a verification tool | With full verification of the generated code as for hand-written code, qualification of the generator may not be needed. |',
  '| EN 50128 | T3 | Justification and validation of the tool are required. |',
  '',
  '## 5. Known limitations',
  '',
  '- Stateflow features that are not supported: MATLAB functions, Simulink functions, `ml.` calls, custom C calls,',
  '  atomic subcharts, variable-size data, undirected or recursive broadcasts (`send` names its receiving state and',
  '  the sends form no cycle), Moore and Mealy chart types, continuous-time charts.',
  '- Restrictions: a graphical function or truth table writes only its own output and local variables; `%` and',
  '  `int64` / `uint64` data do not mix with fixed point; arrays of an enumeration type are not supported.',
  '- `int64` / `uint64` chart data is evaluated in `double`: exact only up to 2^53.',
  '- cppcheck is not a qualified tool and its MISRA addon does not implement every guideline (see',
  '  `misra_compliance_report.md`); an assessor may ask for a qualified checker.',
  '- MC/DC is measured with clang (`-fcoverage-mcdc`), which limits the number of conditions in a decision',
  '  (6 in LLVM 18); a larger decision is not measured and needs another tool or an analysis.',
  '- Verification on a host does not cover the target compiler, the target hardware, scheduling and timing.',
  '',
  '## 6. Activities required from the project',
  '',
  '1. Derive the safety requirements and the integrity level from the hazard analysis; link them to the model.',
  '2. Compile with the target compiler, run the tests and measure coverage on exactly this package.',
  '3. Run a MISRA C:2012 checker, justify its findings and review the guidelines it does not check.',
  '4. Confirm the tool classification and qualify the tools as the standard requires.',
  '5. Keep the package, the model and the evidence under configuration management.',
);

const misraAnalysisOf = (
  evidence: VerificationEvidence | VerificationBundle | undefined,
  modelHash: string | undefined,
) => {
  // Only a bundle of exactly this model counts.
  if (evidence === undefined || !('activities' in evidence) || evidence.modelHash !== modelHash) return undefined;
  return evidence.activities['misra-analysis'] as Parameters<typeof renderMisraComplianceReport>[0]['analysis'];
};

export const renderWorkProducts = (
  ir: SemanticModel,
  /** The exported files after every post-processing step: line numbers are taken from them. */
  packageFiles: readonly PackageFile[],
  options: { generatorVersion: string; evidence?: VerificationEvidence | VerificationBundle },
): PackageFile[] => {
  const production = packageFiles.filter((file) => /^production\/[^/]+\.[ch]$/.test(file.name));
  const manifest = packageFiles.find((file) => file.name === 'verification/test_manifest.json');
  const cases = manifest ? (JSON.parse(manifest.content) as { cases: ManifestCase[] }).cases : [];
  const functions = functionsOf(production);
  const elements = elementTraces(ir, traceBlocks(production), cases);
  return [
    {
      name: 'verification/misra_compliance_report.md',
      content: renderMisraComplianceReport({
        modelHash: ir.modelHash ?? 'not computed',
        generatorVersion: options.generatorVersion,
        cStandard: ir.verification.cStandard,
        analysis: misraAnalysisOf(options.evidence, ir.modelHash),
      }),
    },
    { name: 'verification/traceability_matrix.csv', content: traceabilityMatrix(elements) },
    { name: 'verification/traceability_report.md', content: traceabilityReport(ir, elements, functions) },
    {
      name: 'verification/certification_workproducts.md',
      content: certificationWorkProducts(ir, options.generatorVersion, production, functions),
    },
  ];
};
