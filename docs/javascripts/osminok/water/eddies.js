import { float, vec2, vec3, fract, cameraPosition } from 'three/tsl';
import { laps, tileNoise, CURRENT, churnAt, stirAt, uTanHalf, uAspect } from '../core/index.js';

const CHURN_TILE = 32;

/* Churn sample point, offset by distance so layers at different distances swirl apart. JS numbers fold in JS,
   since Firefox's WGSL compiler rejects all-literal expressions. */
export const churnPoint = (x, y, dist) => {
  const isNum = typeof x === 'number', dNum = typeof dist === 'number';
  const shiftX = isNum && dNum ? float(x + dist * 7.3)
    : (isNum ? float(x) : x).add(dNum ? dist * 7.3 : dist.mul(7.3));
  return vec2(shiftX, y);
};

/* Eddy sway (vec2, m) of something `dist` m ahead at world (x, y) */
export const swayAt = (x, y, dist) => churnAt(churnPoint(x, y, dist));

/* The x term of churnAt alone, for per-pixel callers. Mirrors churnAt in core/current.js. */
export function churnX(p) {
  const q = p.div(CURRENT.churnSize);
  const roll = (k) => laps(CURRENT.churnRate.mul(k), CHURN_TILE).mul(CHURN_TILE);
  const ax = tileNoise(q.add(vec2(roll(1), roll(0.6))), vec2(CHURN_TILE, CHURN_TILE));
  return ax.sub(0.5).mul(2).mul(CURRENT.churn).mul(stirAt(p.y.negate()));
}

/* Moves a wrapWindow center by `offset` (vec2, m) and wraps it again in the same window, so a displaced
   instance wraps off screen. Pass the same pads and margin; mirrors the spans in core/instancing.js. */
export function rewrap(center, offset, dist, { padX = 1.15, padY = 1.2, margin = 0 } = {}) {
  const halfH = (typeof dist === 'number' ? float(dist) : dist).mul(uTanHalf);
  const span = vec2(halfH.mul(uAspect).mul(2 * padX).add(2 * margin), halfH.mul(2 * padY).add(2 * margin));
  const cam = cameraPosition.xy;
  const xy = cam.add(fract(center.xy.add(offset).sub(cam).div(span).add(0.5)).sub(0.5).mul(span));
  return vec3(xy, center.z);
}
