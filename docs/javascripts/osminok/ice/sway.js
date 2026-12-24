import { cos, fract } from 'three/tsl';
import { CURRENT, cycles, uCycle, PERIOD, TAU } from '../core/index.js';

// Share of the surge that rides up and down; the swell's orbits flatten under the ice
const SWELL = 0.35;

const phase = (y) => fract(cycles(CURRENT.surgeHz).add(y.div(CURRENT.surgeLen))).mul(TAU);

/* m; a quarter turn off surgeAt, so water traces flat orbits */
export const swellAt = (y) => CURRENT.surge.mul(SWELL).mul(cos(phase(y)));

/* Surge velocity as a −1–1 share */
export const surgePull = (y) => cos(phase(y));

/* Mirrors surgeAt in core/current.js, `ago` s in the past */
export function surgeJS(y, ago = 0) {
  const turns = Math.round(CURRENT.surgeHz.value * PERIOD);
  const cycle = uCycle.value - ago / PERIOD;
  return CURRENT.surge.value * Math.sin(TAU * ((cycle * turns + y / CURRENT.surgeLen.value) % 1));
}
