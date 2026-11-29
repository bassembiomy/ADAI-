/**
 * WP-M0 (plan 2026-11-25 Part 3, REMAINING-WORK item 5.1): the Simulink division loop y = a/y + b, a = 2, b = 1, from a zero
 * start. At y = 0 the term a/y is infinite, so the loop's start point is a point where F is not defined. This file records
 * what Simulink does there.
 *
 * GOLDEN from the division case of `scripts/xbridges-verification/goldens/far_root_loop.m`, run by the user in MATLAB R2024b:
 *   docs/xbridges-verification/goldens/far_root_division.csv  (+ .meta.json)
 * Columns: solver,a,b,start,status,error_id,error_msg,y. status is ok | nonfinite | fail. One row per AlgebraicLoopSolver
 * (TrustRegion, LineSearch). The folder can be overridden with XB_GOLDEN_DIR.
 *
 * WHAT THIS FILE DOES NOT DO. It does not compare ADIA with the golden. Whether ADIA must solve this loop where Simulink
 * does is WP-M3's decision, and it needs acceptance first (a finding if Simulink solves it and ADIA does not; a documented
 * limitation if Simulink fails too).
 *
 * RULES, per solver:
 *   no CSV or no row -> it.skip by name, with the matlab command. A skip is not a pass.
 *   status ok        -> y is finite and satisfies the loop equation y = a/y + b (roots 2 and -1). A converged loop that does
 *                       not satisfy its own equation would mean the golden is wrong, so that is asserted.
 *   status nonfinite -> recorded, not asserted: Simulink returned Inf or NaN without an error.
 *   status fail      -> the error identifier and message must be recorded (non-empty message).
 * One test always runs: the script file exists.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const GOLDEN_DIR = process.env.XB_GOLDEN_DIR ?? join(process.cwd(), 'docs', 'xbridges-verification', 'goldens');
const COMMAND = `matlab -batch "run('scripts/xbridges-verification/goldens/far_root_loop.m')"`;
const SOLVERS = ['TrustRegion', 'LineSearch'] as const;
const A = 2;
const B = 1;
const RESIDUAL_TOL = 1e-6;

interface Row { solver: string; status: string; errorId: string; errorMsg: string; y: number }

/** Split one CSV line honouring double-quoted fields with "" escapes. */
const splitCsv = (line: string): string[] => {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') quoted = false; else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out;
};

/** Reads far_root_division.csv. Returns null when the file is absent: the caller skips, never passes. */
const readRows = (): Row[] | null => {
  const path = join(GOLDEN_DIR, 'far_root_division.csv');
  if (!existsSync(path)) return null;
  const lines = readFileSync(path, 'utf8').split(/\r?\n/).filter((l) => l.trim() !== '' && !l.startsWith('#'));
  const header = splitCsv(lines[0]);
  const at = (name: string): number => {
    const index = header.indexOf(name);
    if (index < 0) throw new Error(`${path}: no column '${name}' in the header`);
    return index;
  };
  const iSolver = at('solver');
  const iStatus = at('status');
  const iErrorId = at('error_id');
  const iErrorMsg = at('error_msg');
  const iY = at('y');
  return lines.slice(1).map((line) => {
    const f = splitCsv(line);
    return {
      solver: f[iSolver],
      status: f[iStatus],
      errorId: f[iErrorId],
      errorMsg: f[iErrorMsg],
      y: f[iY] === '' ? NaN : Number(f[iY]),
    };
  });
};

describe('WP-M0 golden: Simulink division loop y = a/y + b from a zero start', () => {
  it('the golden script is in the repository', () => {
    expect(existsSync(join(process.cwd(), 'scripts', 'xbridges-verification', 'goldens', 'far_root_loop.m'))).toBe(true);
  });

  const rows = readRows();
  for (const solver of SOLVERS) {
    const label = `division y = a/y + b (a = ${A}, b = ${B}), ${solver}, zero start`;
    const row = rows?.find((r) => r.solver === solver);

    if (!rows || !row) {
      const why = rows ? `no row for ${solver} in far_root_division.csv` : 'no golden yet (far_root_division.csv)';
      it.skip(`${label}: ${why}; run ${COMMAND}`, () => {});
      continue;
    }

    it(`${label}: Simulink ${row.status} is recorded and, when converged, satisfies its own equation`, () => {
      expect(['ok', 'nonfinite', 'fail']).toContain(row.status);
      console.log(`WP_M0_DIVISION_SIMULINK ${solver}: ${row.status} ${row.errorId} y = ${row.y}`);
      if (row.status === 'fail') {
        expect(row.errorMsg, 'a failed loop must record its message').not.toBe('');
        return;
      }
      if (row.status === 'ok') {
        expect(Number.isFinite(row.y), 'a converged loop must return a finite y').toBe(true);
        const residual = Math.abs(row.y - (A / row.y + B));
        expect(residual, `y = ${row.y} does not satisfy y = a/y + b`).toBeLessThanOrEqual(RESIDUAL_TOL * (1 + Math.abs(row.y)));
      }
    });
  }
});
