import { cos, fract } from 'three/tsl';
import { CURRENT, cycles, uCycle, PERIOD, TAU } from '../core/index.js';

// Under the ice the swell's orbits flatten: this share of the surge rides up and down
const SWELL = 0.35;

const phase = (y) => fract(cycles(CURRENT.surgeHz).add(y.div(CURRENT.surgeLen))).mul(TAU);

/* Vertical swell (m) at world height y, a quarter turn off surgeAt, so water traces flat orbits */
export const swellAt = (y) => CURRENT.surge.mul(SWELL).mul(cos(phase(y)));

/* Surge velocity at y as a −1–1 share; a hanging thing trails it */
export const surgePull = (y) => cos(phase(y));

/* Mirrors the kit's surgeAt in JS (m along x) at world height y, `ago` s in the past */
export function surgeJS(y, ago = 0) {
  const turns = Math.round(CURRENT.surgeHz.value * PERIOD);
  const cycle = uCycle.value - ago / PERIOD;
  return CURRENT.surge.value * Math.sin(TAU * ((cycle * turns + y / CURRENT.surgeLen.value) % 1));
}
