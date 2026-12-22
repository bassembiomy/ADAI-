// Behaviour of the evaluator, metadata edits and project storage, against the built jar.
// Run after `npm run kernel:build`: node sysmlv2-kernel/test/evaluator.check.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const data = mkdtempSync(path.join(tmpdir(), 'adia-check-'));

async function start() {
  const child = spawn('java', ['-jar', path.join(root, 'build/adia-sysmlv2-kernel.jar'), '--port', '0',
    '--library', path.join(root, 'library'), '--adia-library', path.join(root, 'library-adia'), '--data', data],
  { env: { ...process.env, ADIA_KERNEL_TOKEN: 't' } });
  const port = await new Promise((resolve) => child.stdout.on('data', (d) => resolve(JSON.parse(d).port)));
  const call = async (method, route, body) => {
    const res = await fetch(`http://127.0.0.1:${port}${route}`, {
      method, headers: { authorization: 'Bearer t' }, body: body && JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  return { call, stop: () => child.stdin.end() };
}

const kernel = await start();
const post = async (route, body) => (await kernel.call('POST', `/adia/v1${route}`, body)).body;
const failures = [];
const check = (label, actual, expected) => {
  try { assert.deepEqual(actual, expected); } catch { failures.push(`${label}: ${JSON.stringify(actual)}`); }
};

const model = `package T {
	private import ScalarValues::*; private import SI::*; private import NumericalFunctions::*; private import USCustomaryUnits::*;
	private import SequenceFunctions::*; private import ControlFunctions::*; private import StringFunctions::*;
	private import TrigFunctions::*; private import RationalFunctions::gcd; private import TradeStudies::*;
	part def Engine { attribute power : Real; calc boost { in factor : Real; power * factor } }
	part e4 : Engine { :>> power = 100.0; }
	part e6 : Engine { :>> power = 150.0; }
	part car { part engine : Engine { :>> power = 80.0; } }
	calc def Twice { in x : Real; 2 * x }
	analysis def Total { subject e : Engine; return total : Real = e.power + 1; }
	analysis total : Total { subject e = e4; }
	analysis def Best :> TradeStudy {
		subject :>> studyAlternatives : Engine = (e4, e6);
		objective : MaximizeObjective;
		calc :>> evaluationFunction { in part anEngine :>> alternative : Engine; return attribute score : Real = anEngine.power; }
		return part :>> selectedAlternative : Engine;
	}
}
`;
const files = [{ path: 'm.sysml', text: model }];
const analyzed = await post('/analyze', { files });
check('model errors', analyzed.diagnostics.filter((d) => d.severity === 'error').map((d) => d.message), []);
const id = (q) => analyzed.elements.find((e) => e.qualifiedName === q).id;
const evaluate = (expression, contextId = id('T::car')) => post('/expression', { files, contextId, expression });

const values = [
  ['size((1,2,3))', 3], ['isEmpty(())', true], ['notEmpty((1))', true], ['sum((1,2,3))', 6], ['product((2,3,4))', 24],
  ['max(3, 5)', 5], ['NumericalFunctions::min(3, 5)', 3], ['includes((1,2,3), (2,3))', true], ['includesOnly((1,2), (2,1))', true],
  ['excludes((1,2), 3)', true], ['equals((1,2), (1,2))', true], ['same((1,2), (2,1))', false],
  ['union((1,2), (3))', [1, 2, 3]], ['intersection((1,2,3), (2,3,4))', [2, 3]], ['including((1), (2,3))', [1, 2, 3]],
  ['excluding((1,2,3), 2)', [1, 3]], ['includingAt((1,2,3), 9, 2)', [1, 9, 3]], ['excludingAt((1,2,3), 2)', [1, 3]],
  ['subsequence((1,2,3,4), 2, 3)', [2, 3]], ['head((4,5))', 4], ['tail((4,5,6))', [5, 6]], ['last((4,5))', 5],
  ["SequenceFunctions::'#'((4,5,6), 2)", 5], ['CollectionFunctions::contains((1,2), 2)', true],
  ['CollectionFunctions::containsAll((1,2), (1,2))', true], ['allTrue((true, true))', true], ['anyTrue((false, true))', true],
  ['(1,2,3)->forAll {in x; x > 0}', true], ['(1,2,3)->exists {in x; x > 2}', true], ['(1,2,3)->collect {in x; x * 2}', [2, 4, 6]],
  ['(1,2,3)->select {in x; x > 1}', [2, 3]], ['(1,2,3)->selectOne {in x; x > 1}', 2], ['(1,2,3)->reject {in x; x > 1}', [1]],
  ["(1,2,3)->reduce '+'", 6], ['(1,2,3)->minimize {in x; 10 - x}', 7], ['(1,2,3)->maximize {in x; 10 - x}', 9],
  ['(1,2)->collect Twice', [2, 4]], ['abs(-2)', 2], ['RealFunctions::floor(2.7)', 2], ['RealFunctions::round(2.5)', 3],
  ['RealFunctions::sqrt(9.0)', 3], ['isZero(0)', true], ['isUnit(1)', true], ['gcd(12, 18)', 6],
  ['RationalFunctions::rat(1, 4)', 0.25], ['RealFunctions::re(2.0)', 2], ['RealFunctions::im(2.0)', 0],
  ["NumericalFunctions::'+'(1, 2)", 3], ["DataFunctions::'<'(1, 2)", true], ["BooleanFunctions::'xor'(true, false)", true],
  ['BooleanFunctions::ToString(true)', 'true'], ['BooleanFunctions::ToBoolean("false")', false],
  ['RealFunctions::ToReal("2.5")', 2.5], ['IntegerFunctions::ToInteger("7")', 7], ['NaturalFunctions::ToNatural("3")', 3],
  ['Length("abc")', 3], ['Substring("abcdef", 2, 4)', 'bcd'], ['"ab" + "cd"', 'abcd'],
  ['cos(0.0)', 1], ['sin(0.0)', 0], ['tan(0.0)', 0], ['arccos(1.0)', 0], ['arcsin(0.0)', 0], ['arctan(0.0)', 0],
  ['deg(pi)', 180], ['TrigFunctions::rad(180.0) == pi', true],
  ['VectorFunctions::inner((1,2), (3,4))', 11], ['VectorFunctions::norm((3,4))', 5],
  ['VectorFunctions::scalarVectorMult(2, (1,2))', [2, 4]], ['VectorFunctions::vectorScalarDiv((2,4), 2)', [1, 2]],
  ["VectorFunctions::'cartesian+'((1,2), (3,4))", [4, 6]], ['VectorFunctions::isZeroVector((0,0))', true],
  ['NumericalFunctions::sum0((1,2), 0)', 3], ['NumericalFunctions::product1((2,3), 1)', 6], ['RealFunctions::arg(-1.0) == pi', true],
  ['RationalFunctions::ToRational("3")', 3], ['TrigFunctions::cot(1.0) > 0.64 and TrigFunctions::cot(1.0) < 0.65', true],
  ['VectorFunctions::VectorOf((1,2))', [1, 2]], ['VectorFunctions::CartesianVectorOf((1,2))', [1, 2]],
  ['VectorFunctions::CartesianThreeVectorOf((1,2,3))', [1, 2, 3]], ['VectorFunctions::isCartesianZeroVector((0,1))', false],
  ['VectorFunctions::cartesianInner((1,2), (3,4))', 11], ['VectorFunctions::cartesianNorm((3,4))', 5],
  ['VectorFunctions::angle((1,0), (1,0))', 0], ['VectorFunctions::cartesianAngle((1,0), (1,0))', 0],
  ['VectorFunctions::vectorScalarMult((1,2), 3)', [3, 6]], ['VectorFunctions::cartesianScalarVectorMult(2, (1,2))', [2, 4]],
  ['VectorFunctions::cartesianVectorScalarMult((1,2), 2)', [2, 4]], ["VectorFunctions::'cartesian-'((3,4), (1,2))", [2, 2]],
  ['engine.boost(2.0)', 160], ['car.engine.boost(3.0)', 240], ['Twice(x = 4)', 8],
  ["20 ['°F_abs'] < 0 ['°C_abs']", true], ["32 ['°F_abs'] == 0 ['°C_abs']", true],
];
for (const [expression, expected] of values) {
  const r = await evaluate(expression);
  check(expression, r.undetermined ? r.message : r.value, expected);
}

// Every function the library declares either computes or says why it does not; none is silently wrong.
const functionDir = path.join(root, 'library/Kernel Libraries/Kernel Function Library');
for (const file of readdirSync(functionDir)) {
  const source = readFileSync(path.join(functionDir, file), 'utf8');
  for (const [, name] of source.matchAll(/^\s*(?:abstract )?(?:function|behavior)\s+(?:all\s+)?('[^']*'|[A-Za-z]\w*)/gm)) {
    const r = await evaluate(`${file.replace('.kerml', '')}::${name}(1, 1)`);
    check(`${file} ${name} replies`, typeof r.undetermined, 'boolean');
  }
}
for (const unsupported of ['ComplexFunctions::rect(1, 1)', 'OccurrenceFunctions::create(1)', 'RationalFunctions::numer(1)',
  'VectorFunctions::sum((1,2))', 'SequenceFunctions::add(1, 2)']) {
  const r = await evaluate(unsupported);
  check(unsupported, [r.undetermined, /^function .* is not supported$/.test(r.message)], [true, true]);
}

const evaluation = (target) => post('/evaluate', { files, targetId: id(target) });
check('analysis value', (await evaluation('T::total')).value, 101);
check('unbound analysis', (await evaluation('T::Total')).undetermined, true);
const trade = await evaluation('T::Best');
check('trade study', [trade.value, trade.verdict], ['e6', 'true']);

// Metadata applied through 'about'.
const about = `package M {
	private import ModelingMetadata::*;
	part a; part b;
	metadata StatusInfo about a, b { originator = "x"; }
}
`;
const aboutFiles = [{ path: 'a.sysml', text: about }];
const aboutElements = (await post('/analyze', { files: aboutFiles })).elements;
const target = aboutElements.find((e) => e.qualifiedName === 'M::a').id;
const removed = await post('/edit', { files: aboutFiles, op: { type: 'removeMetadata', id: target, metadataType: 'StatusInfo' } });
check('remove about', removed.files?.[0].text, about.replace('about a, b', 'about b'));
const set = await post('/edit', { files: removed.files, op: { type: 'setMetadata', id: aboutElements.find((e) => e.qualifiedName === 'M::b').id, metadataType: 'StatusInfo', values: { originator: 'y' } } });
check('set about', set.files?.[0].text, about.replace('about a, b { originator = "x"; }', 'about b { originator = "y"; }'));

// Projects: rename, and two kernels on one data folder.
const project = (await kernel.call('POST', '/projects', { name: 'p' })).body['@id'];
check('put project', (await kernel.call('PUT', `/projects/${project}`, { name: 'q' })).body.name, 'q');
const second = await start();
const branch = (await kernel.call('GET', `/projects/${project}/branches`)).body[0]['@id'];
const commits = await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? kernel : second)
  .call('POST', `/adia/v1/projects/${project}/commits`, { branchId: branch, files })));
check('concurrent commit status', [...new Set(commits.map((c) => c.status))], [201]);
check('no commit lost', (await second.call('GET', `/projects/${project}/commits`)).body.length, 20);

second.stop();
kernel.stop();
rmSync(data, { recursive: true, force: true });
console.log(failures.length ? failures.join('\n') : 'all checks passed');
process.exitCode = failures.length ? 1 : 0;
