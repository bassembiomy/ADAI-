// Planner-owned acceptance: random models whose verdict is computed independently here and compared with the kernel.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startKernel, type KernelHandle } from './kernelTestClient';

let k: KernelHandle;
beforeAll(async () => { k = await startKernel(); }, 90_000);
afterAll(async () => { await k?.stop(); });

/** Deterministic generator (mulberry32), so a failure can be repeated from its seed. */
const rng = (seed: number) => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
type V = 'true' | 'false' | 'undetermined';
const and = (xs: V[]): V => (xs.includes('false') ? 'false' : xs.includes('undetermined') ? 'undetermined' : 'true');
const units: [string, number][] = [['kg', 1], ['g', 0.001], ['tonne', 1000]];

it('agrees with an independent oracle on 300 random models', async () => {
  const wrong: string[] = []; const seen: Record<string, number> = {};
  for (let seed = 1; seed <= 300; seed++) {
    const r = rng(seed); const pick = <T,>(a: T[]) => a[Math.floor(r() * a.length)]; const int = (n: number) => 1 + Math.floor(r() * n);
    const base = int(500); const adds = Array.from({ length: int(3) }, () => ({ u: pick(units), n: int(400) }));
    const known = r() > 0.2; const over = r() > 0.5 ? int(900) : null; // a redefinition in the usage
    const sim = r() > 0.5 ? { mode: pick(['max', 'none', 'error'] as const), v: int(900) } : null;
    const lims = Array.from({ length: int(3) }, () => ({ op: pick(['<=', '>', '>=', '<']), u: pick(units), n: int(1500), assume: r() > 0.85 }));
    const own = over ?? (known ? base : null);
    const nominal = own === null ? null : own + adds.reduce((s, a) => s + a.n * a.u[1], 0);
    const mass = sim ? (sim.mode === 'max' ? sim.v : null) : nominal;
    const test = (l: typeof lims[number]): V => { if (mass === null) return 'undetermined'; const b = l.n * l.u[1]; return String({ '<=': mass <= b, '<': mass < b, '>=': mass >= b, '>': mass > b }[l.op]) as V; };
    const near = mass !== null && lims.some((l) => Math.abs(mass - l.n * l.u[1]) < 1e-6);
    if (near) continue; // equality is covered by fixed cases
    const req = lims.filter((l) => !l.assume).map(test); const asm = lims.filter((l) => l.assume).map(test);
    const expected: V = !req.length || asm.some((a) => a !== 'true') ? 'undetermined' : and(req);
    const cons = lims.map((l) => `${l.assume ? 'assume' : 'require'} constraint { m ${l.op} ${l.n} [${l.u[0]}] }`).join(' ');
    const text = `package M { private import SI::*; private import AnalysisTooling::*; private import ADIA::*;
 part def D { attribute own :> ISQ::mass${known ? ` = ${base} [kg]` : ''}; ${adds.map((a, i) => `part c${i} { attribute w :> ISQ::mass = ${a.n} [${a.u[0]}]; }`).join(' ')} attribute total :> ISQ::mass = own${adds.map((_, i) => ` + c${i}.w`).join('')}; }
 part d : D { ${over === null ? '' : `:>> own = ${over} [kg];`} }
 requirement <'R'> r { doc /* It shall. */ subject s : D; attribute m :> ISQ::mass${sim ? '' : ' = s.total'}; ${cons} }
 satisfy r by d;
 verification def T { subject t : D; ${sim ? 'metadata ToolExecution { toolName = "X-Bridges"; uri = "adia://xbridges/main"; } attribute meas :> ISQ::mass { @ToolVariable { name = "a.y"; } }' : ''} objective { verify r ${sim ? '{ :>> m = meas; }' : ''}; } }
}`.replace('verify r ;', 'verify r;').replace('meas; };', 'meas; }');
    const files = [{ path: 'm.sysml', text }];
    const a = (await k.call('POST', '/adia/v1/analyze', { files })).body;
    const errors = a.diagnostics.filter((d: any) => d.severity === 'error');
    const T = a.elements.find((e: any) => e.qualifiedName === 'M::T')?.id;
    const results = !sim || sim.mode === 'none' ? undefined : { [T]: sim.mode === 'error' ? { overrides: {}, error: 'failed' } : { overrides: { meas: sim.v } } };
    const got = errors.length ? `error ${errors[0].message}` : (await k.call('POST', '/adia/v1/matrix', { files, results })).body.rows[0].verdict;
    seen[expected] = (seen[expected] ?? 0) + 1;
    if (got !== expected) wrong.push(`seed ${seed}: kernel ${got}, oracle ${expected}\n${text}`);
  }
  expect(wrong.slice(0, 3)).toEqual([]);
  for (const v of ['true', 'false', 'undetermined']) expect(seen[v] ?? 0, v).toBeGreaterThan(20); // the sample covers all three
}, 120_000);
