import { floor, fract, mix, vec2, screenCoordinate } from 'three/tsl';
import { hash21 } from './hash.js';

/* MaterialX noises (integer-hashed, no sin()): perlin and fbm span about −1–1, worley 0–1.
   Each costs several hashes per sample, so bake them where a phone would pay per pixel. */
export {
  mx_noise_float as perlin, mx_fractal_noise_float as fbm, mx_worley_noise_float as worley,
} from 'three/tsl';

/* The +0.5 keeps the quotient off whole numbers, where a GPU's reciprocal divide can floor one cell short */
const wrapCell = (a, n) => a.sub(n.mul(floor(a.add(0.5).div(n))));

const smooth = (f) => f.mul(f).mul(f.mul(-2).add(3));

/* Four hashes a sample, cheap enough per pixel on a phone; 0–1 */
export const valueNoise = (p) => {
  const i = floor(p), u = smooth(fract(p));
  const c = (x, y) => hash21(i.add(vec2(x, y)));
  return mix(mix(c(0, 0), c(1, 0), u.x), mix(c(0, 1), c(1, 1), u.x), u.y);
};

/* valueNoise that repeats every `period` cells (vec2), so it can scroll by laps() without a seam */
export const tileNoise = (p, period) => {
  const i = floor(p), u = smooth(fract(p));
  const c = (x, y) => hash21(wrapCell(i.add(vec2(x, y)), period));
  return mix(mix(c(0, 0), c(1, 0), u.x), mix(c(0, 1), c(1, 1), u.x), u.y);
};

/* ±half a step of 8-bit color: breaks up banding in dark gradients */
export const dither = () => hash21(floor(screenCoordinate.xy)).sub(0.5).div(255);
