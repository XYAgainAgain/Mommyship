import { uniform, renderGroup, sin, fract, exp, max, vec2, float } from 'three/tsl';
import { cycles, laps, PERIOD, TAU } from './clock.js';
import { tileNoise } from './noise.js';

export const CURRENT = {
  drift: uniform(0.12), // m/s along +x
  surge: uniform(0.6), // m each way
  surgeHz: uniform(1 / 11), // rounded to whole turns per clock period
  surgeLen: uniform(140), // m between crests, down the column
  churn: uniform(0), // m of eddy sway at the surface
  churnDepth: uniform(250), // m, 1/e falloff toward the undertow
  undertow: uniform(0.25), // share of the churn left at any depth
  churnSize: uniform(36), // m across an eddy
  churnRate: uniform(0.18), // eddy cells per s
};
for (const u of Object.values(CURRENT)) u.setGroup(renderGroup);

const CHURN_TILE = 32;

/* 1 at the surface, never below CURRENT.undertow. JS numbers fold in JS, as in ambientAt. */
export const stirAt = (depth) => {
  const d = typeof depth === 'number' ? float(Math.max(depth, 0)) : max(depth, 0);
  return CURRENT.undertow.add(CURRENT.undertow.oneMinus().mul(exp(d.div(CURRENT.churnDepth).negate())));
};

/* Eddy displacement (m along x and y) at world (x, y) */
export const churnAt = (p) => {
  const q = p.div(CURRENT.churnSize);
  const period = vec2(CHURN_TILE, CHURN_TILE);
  const roll = (k) => laps(CURRENT.churnRate.mul(k), CHURN_TILE).mul(CHURN_TILE);
  const ax = tileNoise(q.add(vec2(roll(1), roll(0.6))), period);
  const ay = tileNoise(q.add(vec2(roll(-0.7), roll(1.1))).add(13.7), period);
  return vec2(ax, ay).sub(0.5).mul(2).mul(CURRENT.churn).mul(stirAt(p.y.negate()));
};

/* m along x at world height y, without the drift; surgeJS in ice/sway.js mirrors it */
export const surgeAt = (y) => CURRENT.surge.mul(sin(fract(cycles(CURRENT.surgeHz).add(y.div(CURRENT.surgeLen))).mul(TAU)));

/* Mirrors surgeAt plus the drift, as a velocity (m/s along x); `cycle` is uCycle.value */
export function currentVelocity(y, cycle) {
  const turns = Math.round(CURRENT.surgeHz.value * PERIOD);
  const phase = (cycle * turns + y / CURRENT.surgeLen.value) * TAU;
  return CURRENT.drift.value + CURRENT.surge.value * TAU * (turns / PERIOD) * Math.cos(phase);
}
