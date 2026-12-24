import { floor, fract, mix, vec2, screenCoordinate } from 'three/tsl';
import { hash21 } from './hash.js';

/* MaterialX noises: perlin and fbm span about −1–1, worley 0–1. Several hashes a sample, so bake them for phones. */
export {
  mx_noise_float as perlin, mx_fractal_noise_float as fbm, mx_worley_noise_float as worley,
} from 'three/tsl';

/* The +0.5 keeps the quotient off whole numbers, where a GPU's reciprocal divide can floor one cell short */
const wrapCell = (a, n) => a.sub(n.mul(floor(a.add(0.5).div(n))));

const smooth = (f) => f.mul(f).mul(f.mul(-2).add(3));

/* 0–1; cheap enough per pixel on a phone */
export const valueNoise = (p) => {
  const i = floor(p), u = smooth(fract(p));
  const c = (x, y) => hash21(i.add(vec2(x, y)));
  return mix(mix(c(0, 0), c(1, 0), u.x), mix(c(0, 1), c(1, 1), u.x), u.y);
};

/* Repeats every `period` cells (vec2), so it scrolls by laps() without a seam */
export const tileNoise = (p, period) => {
  const i = floor(p), u = smooth(fract(p));
  const c = (x, y) => hash21(wrapCell(i.add(vec2(x, y)), period));
  return mix(mix(c(0, 0), c(1, 0), u.x), mix(c(0, 1), c(1, 1), u.x), u.y);
};

/* ±half an 8-bit step, against banding in dark gradients */
export const dither = () => hash21(floor(screenCoordinate.xy)).sub(0.5).div(255);
