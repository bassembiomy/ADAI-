/**
 * The BLDC fan drive written a second time as plain equations in double precision, without the ADIA engine:
 * the independent reference of BLDC_Fan_Inverter.adia (bldcFan.acceptance.test.ts).
 *
 * Order inside one tick of 1 ms: back-EMF sensing, supervisor, commutation, bridge, metering, then one step of the inverter,
 * the back-EMF and the motor. What the plant gives is read in the next tick, like an ADC sample.
 */
import { MOTOR as M, CONTROL as C, WINDING_GAIN, type FanInput } from './bldcFanParameters';

export interface FanFrame extends Record<string, number | string> { mode: string; bridge: string }
const clamp = (x: number, low: number, high: number) => Math.min(high, Math.max(low, x));
const trapezoid = (angle: number) => clamp(Math.asin(Math.sin(angle)) * 6 / Math.PI, -1, 1);
const PI23 = 2 * Math.PI / 3;
/** Sector: high phase, low phase, floating phase, sign of the slope of its back-EMF. */
const SECTORS = [[0, 1, 2, -1], [0, 2, 1, 1], [1, 2, 0, -1], [1, 0, 2, 1], [2, 0, 1, -1], [2, 1, 0, 1]] as const;

export const referenceRun = (inputs: readonly FanInput[]): FanFrame[] => {
  // plant
  let i = [0, 0, 0]; let w = 0; let angle = M.angle0; let v = [0, 0, 0]; let e = [0, 0, 0]; let torque = 0; let idc = 0; let rpm = 0; let shown = [0, 0, 0];
  // sensing
  let filter = 0; let speed = 0; let bemf = 0;
  // supervisor
  let mode = 'Standby'; let timer = 0; let duty = 0; let rpmForced = 0; let ref = 0; let fault = 0; let retries = 0; let integral = 0;
  // commutation
  let commutation = 'Off'; let wait = 0; let turn = 0; let flux = 0; let since = 0; let next = false;
  let bridge = -1; let energy = 0; let time = 0; let measuring = false; let energyOut = 0; let timeOut = 0;
  const speedLoop = () => {
    const error = ref - speed; const raw = C.Kp * error + integral; const out = clamp(raw, -C.trim, C.trim);
    if (!(raw !== out && Math.sign(raw) === Math.sign(C.Ki * error))) integral += C.Ki * error * 0.001;
    duty = clamp(out + C.feedForward * ref, C.dutyMin, C.dutyMax);
  };
  return inputs.map((input, k) => {
    // 1. sensing: the floating phase against the virtual star point, and the speed
    const star = (v[0] + v[1] + v[2]) / 3; const driven = bridge >= 0;
    if (driven) { const [, , f, slope] = SECTORS[bridge]; bemf = 1.5 * (v[f] - star) * slope; } else bemf = 0;
    const back = driven ? duty * input.vdc - 2 * M.R * idc : Math.max(...v) - Math.min(...v);
    const a = 0.001 / (1 / (2 * Math.PI * C.speedFilter) + 0.001);
    filter += a * (back / (2 * M.ke) * 30 / Math.PI - filter); speed = filter;
    const peakNow = peak(shown);
    // 2. supervisor
    timer += 1; const drive = mode === 'Align' || mode === 'Ramp' || mode === 'Run';
    const go = (to: string) => { mode = to; timer = 0; };
    const trip = (code: number) => { go('Fault'); fault = code; duty = 0; retries += 1; };
    if (k === 0) { /* default entry */ }
    else if (drive && peakNow > C.overCurrent) trip(1);
    else if (drive && input.vdc < C.underVoltage) trip(2);
    else if (drive && since > C.stallTicks) trip(3);
    else if (drive && !input.run) { go('Coast'); duty = 0; }
    else if (mode === 'Standby') { if (input.run && input.vdc >= C.startVoltage) { go('Align'); duty = C.alignDuty; rpmForced = C.rampStart; } }
    else if (mode === 'Align') { if (timer >= C.alignTicks) go('Ramp'); }
    else if (mode === 'Ramp') {
      if (rpmForced >= C.rampEnd) { go('Run'); ref = rpmForced; integral = 0; retries = 0; speedLoop(); }
      else { rpmForced += C.rampStep; duty = C.rampDuty + C.rampGain * rpmForced; }
    } else if (mode === 'Run') { ref += clamp(input.speed_ref - ref, -C.refStep, C.refStep); speedLoop(); }
    else if (mode === 'Coast') { if (speed < C.restSpeed) { go('Standby'); retries = 0; } }
    else if (mode === 'Fault') { if (timer >= C.retryTicks && speed < C.restSpeed && retries < C.maxRetries) { go('Standby'); fault = 0; } else if (!input.run) { go('Coast'); fault = 0; } }
    // 3. commutation
    next = false; const stage = mode === 'Align' ? 1 : mode === 'Ramp' ? 2 : mode === 'Run' ? 3 : 0; since += 1;
    if (stage === 0) { commutation = 'Off'; since = 0; }
    else if (stage === 1) { commutation = 'Hold'; since = 0; }
    else if (stage === 2) {
      if (commutation !== 'Forced') { commutation = 'Forced'; turn = 0; next = true; since = 0; }
      else {
        const due = turn >= 1; turn += rpmForced * M.poles * 6 / 60000;
        if (due) { turn -= 1; next = true; since = 0; }
      }
    } else if (commutation === 'Forced') { commutation = 'Blank'; wait = 0; }
    else if (commutation === 'Blank') { wait += 1; if (wait >= C.blankTicks) { commutation = 'Wait'; } }
    else if (commutation === 'Wait') { if (bemf > 0) { commutation = 'Integrate'; flux = bemf * 0.001; } }
    else if (flux >= C.flux) { commutation = 'Blank'; wait = 0; next = true; since = 0; }
    else flux += bemf * 0.001;
    // 4. bridge
    if (stage === 0) bridge = -1; else if (bridge < 0) bridge = 0; else if (next) bridge = (bridge + 1) % 6;
    // 5. metering, held between runs
    measuring = drive_(mode); if (measuring) { energyOut = energy; timeOut = time; energy += input.vdc * idc * duty0(bridge, duty) * 0.001; time += 0.001; }
    // 6. plant
    e = [0, -PI23, PI23].map((shift) => M.ke * w * trapezoid(angle + shift));
    const [h, l] = bridge < 0 ? [-1, -1] : SECTORS[bridge]; const bus = duty * input.vdc;
    const middle = bridge < 0 ? input.vdc / 2 : ((bus - e[h]) + (0 - e[l])) / 2;
    v = [0, 1, 2].map((p) => (p === h ? bus : p === l ? 0 : clamp(e[p] + middle - M.diode * i[p], 0, input.vdc)));
    const star2 = v.reduce((s, x, p) => s + x - e[p], 0) / 3;
    torque = M.ke * [0, -PI23, PI23].reduce((s, shift, p) => s + trapezoid(angle + shift) * i[p], 0);
    idc = h < 0 ? 0 : i[h]; rpm = w * 30 / Math.PI; shown = [...i];
    const load = M.fan * w * Math.abs(w) + M.viscous * w + (M.friction + input.extra_load) * clamp(w / 0.5, -1, 1);
    i = i.map((x, p) => x + 0.001 * WINDING_GAIN * (v[p] - e[p] - star2 - M.R * x));
    angle += 0.001 * M.poles * w; w += 0.001 * (torque - load) / M.J;
    return { mode, commutation, bridge: String(bridge + 1), duty, speed_est: speed, rpm, ia: shown[0], ib: shown[1], ic: shown[2], ea: e[0], eb: e[1], ec: e[2], va: v[0], vb: v[1], vc: v[2],
      idc, torque, bemf, i_peak: peakNow, fault, retries, ref, energy: energyOut, run_time: timeOut, flux, rpm_forced: rpmForced };
  });
};
const peak = (x: number[]) => Math.max(...x.map(Math.abs));
const drive_ = (mode: string) => mode === 'Align' || mode === 'Ramp' || mode === 'Run';
const duty0 = (bridge: number, duty: number) => (bridge < 0 ? 0 : duty);
