import * as THREE from 'three/webgpu';
import { uniform, renderGroup, vec4, float, exp, max, mix, step, smoothstep, screenUV } from 'three/tsl';
import { uCamDepth, uViewM } from './view.js';
import { dither } from './noise.js';

/* Beer–Lambert per color channel, so red dies first, then green. The rates are artistic,
   tuned so the last blue gives out around 12 km. */
export const WATER = {
  surface: uniform(new THREE.Color(0.22, 0.5, 0.68)), // light arriving at 0 m
  base: uniform(new THREE.Color(0.22, 0.5, 0.68)), // undimmed surface light; a sky writes surface = base × its light
  absorb: uniform(new THREE.Vector3(0.006, 0.0016, 0.0009)), // 1/m of depth
  floor: uniform(new THREE.Vector3(0.002, 0.004, 0.008)), // light that lingers until the black
  black: uniform(new THREE.Vector2(5500, 7000)), // m over which every bit of ambient light fades to true #000
  haze: uniform(new THREE.Vector3(0.02, 0.012, 0.009)), // 1/m of sideways view distance
  sky: uniform(new THREE.Color(0.04, 0.06, 0.09)), // above the surface, until the storm lands
};
for (const u of Object.values(WATER)) u.setGroup(renderGroup);

/* A JS-number depth folds in JS: Firefox's WGSL compiler rejects all-literal expressions */
export const ambientAt = (depth) => {
  const d = typeof depth === 'number' ? float(Math.max(depth, 0)) : max(depth, 0);
  return WATER.surface.mul(exp(d.mul(WATER.absorb).negate())).add(WATER.floor).mul(beforeBlack(d));
};

/* 1 above the black, 0 inside it */
export const beforeBlack = (d) => smoothstep(WATER.black.x, max(WATER.black.y, WATER.black.x.add(1)), d).oneMinus();

/* The water's color at a depth, the sky above 0 m */
export const waterAt = (depth) => {
  if (typeof depth === 'number') return depth >= 0 ? ambientAt(depth) : WATER.sky;
  return mix(WATER.sky, ambientAt(depth), step(0, depth));
};

/* Share of each channel that survives `dist` m of water between a thing and the camera */
export const haze = (dist) => exp(WATER.haze.mul(dist).negate());

/* A lit thing fading into the water around it; emissive glows multiply by haze() alone */
export const fogMix = (color, dist, depth) => {
  const t = haze(dist);
  return color.mul(t).add(waterAt(depth).mul(t.oneMinus()));
};

/* Depth on the text plane at a screen row; screenUV.y grows downward */
export const depthAtScreen = (uvY = screenUV.y) => uCamDepth.add(uvY.sub(0.5).mul(uViewM));

/* Bounded places pass a clamped depth (under the ice there is no sky); fogMix with that same
   depth melts distant things into the backdrop with no seam */
export const backdrop = (depth = depthAtScreen()) => vec4(waterAt(depth).add(dither().mul(beforeBlack(depth))), 1);
