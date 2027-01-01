// Constants read from C source files, run as the tool host runs the adapter: node csource.cjs <request> <response>.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

const dir = mkdtempSync(path.join(tmpdir(), 'adia c ü-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const main = path.join(dir, 'src', 'heater.c');
const write = (name: string, text: string) => { const file = path.join(dir, name); mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text); return file; };
beforeEach(() => rmSync(path.join(dir, 'src'), { recursive: true, force: true }));
function ask(request: any = {}) {
  const q = path.join(dir, 'q.json'); const r = path.join(dir, 'r.json'); rmSync(r, { force: true });
  writeFileSync(q, JSON.stringify({ protocol: 1, action: 'run', file: main, configuration: null, inputs: [], outputs: [], items: [], change: false, ...request }));
  execFileSync(process.execPath, [path.join(__dirname, 'adapters/csource.cjs'), q, r], { encoding: 'utf8' });
  return JSON.parse(readFileSync(r, 'utf8'));
}
const read = (...names: string[]) => ask({ outputs: names.map(name => ({ name, unit: '' })) });
const value = (name: string) => { const reply = read(name); expect(reply, JSON.stringify(reply)).toMatchObject({ ok: true }); return reply.values[0].value; };
const refused = (name: string) => { const reply = read(name); expect(reply, JSON.stringify(reply)).toMatchObject({ ok: false, code: 'NO_VALUE' }); return reply.message as string; };

describe('values of C source code', () => {
  it('reads macros, constants, enumerations and initial values as a compiler would', () => {
    write('src/heater.c', `
#include <stdint.h>
#define HEATER_POWER_W   (1800U)      // limit
#define HEATER_MAX       HEATER_POWER_W
#define PERIOD_US        (10 * 1000UL) /* ten ms */
#define MASK             (1u << 4 | 0x0F)
#define NEG              (-5)
#define GAIN             1.5e-1f
#define HALF_INT         (1 / 2)
#define HALF             (1 / 2.0)
#define BIG              1'000'000
static const uint16_t kLimit = 250;
const volatile float  kp = 0.75F;
const int a = 3, b = a * 2;
uint32_t speed_rpm = 1500u;
enum mode { OFF, ON = 5, AUTO };
typedef enum { RED = 1 << 2, GREEN } Color;
const struct { int limit; float gain; } cfg = { .limit = 42, .gain = 2.5f };
#define STR "HEATER_POWER_W 5"
#define SQUARE(x) ((x) * (x))
`);
    expect(['HEATER_POWER_W', 'HEATER_MAX', 'PERIOD_US', 'MASK', 'NEG', 'HALF_INT', 'HALF', 'kLimit', 'kp', 'a', 'b', 'speed_rpm', 'OFF', 'ON', 'AUTO', 'RED', 'GREEN', 'cfg.limit', 'cfg.gain'].map(value))
      .toEqual([1800, 1800, 10000, 31, -5, 0, 0.5, 250, 0.75, 3, 6, 1500, 0, 5, 6, 4, 5, 42, 2.5]);
    expect(value('GAIN')).toBeCloseTo(0.15, 7);
    for (const name of ['STR', 'SQUARE', 'nothing']) expect(refused(name)).toContain(name);
  });

  it('follows the include files beside the source, and says which files the value depends on', () => {
    const header = write('src/inc/config.h', '#ifndef CONFIG_H\n#define CONFIG_H\n#include "../limits.h"\n#define POWER (BASE * 2)\n#endif\n');
    const limits = write('src/limits.h', '#pragma once\n#include "inc/config.h"\n#define BASE 900\n');
    write('src/heater.c', '#include "inc/config.h"\n#include "missing_hal.h"\n#include <vendor.h>\n');
    const reply = read('POWER');
    expect(reply, JSON.stringify(reply)).toMatchObject({ ok: true, changed: false, values: [{ name: 'POWER', value: 1800 }] });
    expect([...reply.files].sort()).toEqual([main, header, limits].sort());
    expect(reply.messages.join()).toContain('missing_hal.h');
  });

  it('gives no value rather than a wrong one', () => {
    write('src/heater.c', `
#ifdef USE_220V
#define POWER 2200
#else
#define POWER 1800
#endif
#if 0
#define OLD 1
#endif
// #define COMMENTED 5
/* #define BLOCK 6
   const int inblock = 7; */
#define FROM_HAL (HAL_CLOCK / 2)
#define CALL     read_adc()
#define LOOP_A LOOP_B
#define LOOP_B LOOP_A
#define ZERO (1 / 0)
#define SIZE sizeof(int)
#define TWICE 1
#undef TWICE
#define AGAIN 1
#undef AGAIN
#define AGAIN 2
static const int unset;
void f(void) { const int local = 9; int limit = 3; }
const uint8_t wrapped = 300;
const int cut = 2.9;
int table[3] = { 1, 2, 3 };
`);
    expect(refused('POWER')).toMatch(/2200[\s\S]*1800/);
    expect(refused('FROM_HAL')).toContain('HAL_CLOCK');
    for (const name of ['OLD', 'COMMENTED', 'BLOCK', 'inblock', 'CALL', 'LOOP_A', 'ZERO', 'SIZE', 'TWICE', 'unset', 'local', 'limit', 'table']) refused(name);
    expect(value('AGAIN')).toBe(2);
    // The value the variable really has, or none: never the number that is merely written.
    for (const name of ['wrapped', 'cut']) { const reply = read(name); if (reply.ok) expect(reply.values[0].value).toBe(name === 'cut' ? 2 : 44); }
  });

  it('decides a condition only when it can, and takes the same value from both branches', () => {
    write('src/heater.c', '#define REV 2\n#if REV >= 2 && defined(REV)\n#define POWER 1800\n#else\n#define POWER 1700\n#endif\n#ifdef UNKNOWN\n#define SAME 7\n#else\n#define SAME 7\n#endif\n#ifndef LATE\n#define LATE 3\n#endif\n#ifdef __cplusplus\nextern "C" {\n#endif\nconst int inside = 4;\n#ifdef __cplusplus\n}\n#endif\n');
    expect(['POWER', 'SAME', 'LATE', 'inside'].map(value)).toEqual([1800, 7, 3, 4]);
  });

  it('lists what can be chosen, and tells an initial value from a constant', () => {
    write('src/heater.c', '#define POWER 1800\nconst int k = 2;\nint speed = 5;\n#define CALL f()\n');
    const reply = ask({ action: 'names' });
    expect(reply, JSON.stringify(reply)).toMatchObject({ ok: true });
    expect(reply.names.map((n: any) => [n.name, n.value, n.unit, n.canSet])).toEqual([['POWER', 1800, '', false], ['k', 2, '', false], ['speed', 5, '', false]]);
    expect(reply.names[2].label).toMatch(/initial value/);
    expect(reply.names[0].label).toMatch(/heater\.c:1/);
  });

  it('never changes the code, and reads files as embedded tools write them', () => {
    write('src/heater.c', '\uFEFF#define POWER \\\r\n  1800\r\n#define UNIT_W 1 // caf\u00e9\r\n');
    expect(value('POWER')).toBe(1800);
    expect(ask({ inputs: [{ name: 'POWER', value: 5, unit: '' }], change: true })).toMatchObject({ ok: false, message: expect.stringMatching(/cannot change/i) });
    expect(ask({ action: 'feedback', change: true, items: [{ name: 'R1', text: 'TRUE' }] })).toMatchObject({ ok: false });
    writeFileSync(main, Buffer.from('#define POWER 7 // caf\xe9\n', 'latin1'));
    expect(value('POWER')).toBe(7);
    rmSync(main);
    expect(read('POWER')).toMatchObject({ ok: false, code: 'FILE_MISSING' });
  });
});
