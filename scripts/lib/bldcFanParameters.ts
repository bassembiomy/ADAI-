export interface FanInput { run: boolean; speed_ref: number; vdc: number; extra_load: number }
export const MOTOR = { R: 1.2, L: 2e-3, ke: 0.13, poles: 2, J: 4e-3, fan: 8.9e-5, viscous: 5e-4, friction: 0.01, diode: 2, angle0: 0.6 };
/** 1/L for steps of 1 ms: with it one step gives the exact current of the winding (R and L in series) for a constant voltage. */
export const WINDING_GAIN = (1 - Math.exp(-0.001 * MOTOR.R / MOTOR.L)) / (0.001 * MOTOR.R);
export const CONTROL = {
  speedFilter: 8, overCurrent: 6, underVoltage: 18, startVoltage: 20, stallTicks: 200, alignTicks: 900, alignDuty: 0.12, rampStart: 20, rampEnd: 150, rampStep: 0.1,
  rampDuty: 0.1, rampGain: 0.0011, refStep: 0.3, Kp: 0.0006, Ki: 0.004, trim: 0.3, feedForward: 0.00114, dutyMin: 0.05, dutyMax: 0.95, restSpeed: 20, retryTicks: 1000, maxRetries: 3,
  blankTicks: 2, flux: 0.13 * Math.PI / 24,
};
