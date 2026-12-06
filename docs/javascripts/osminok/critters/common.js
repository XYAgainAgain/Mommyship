import * as THREE from 'three/webgpu';
import {
  abs, cameraPosition, cos, float, floor, fract, mix, positionLocal, round, sin, smoothstep, step, uniform, uniformArray, uv, vec2, vec3,
} from 'three/tsl';
export { disc } from '../core/index.js';
import {
  PX_PER_M, PERIOD, uTextDist, uTanHalf, uAspect, laps, CURRENT, surgeAt, mulberry32, hashString, hash21, hash21JS, instancedMesh,
} from '../core/index.js';
import { AFTER_MURK, veil } from '../water/layers.js';
export { AFTER_MURK, murkVeil, clearOfMurk } from '../water/layers.js';

/* Density multiplies instance counts only; the frame rate is never touched */
export const TIERS = { high: 1, medium: 0.7, low: 0.45, min: 0.3 };
const ALIAS = { desktop: 'high', phone: 'medium' };
export const densityOf = (quality) => (typeof quality === 'number' ? quality : TIERS[ALIAS[quality] ?? quality] ?? 1);

/* World size (m) that shows `px` CSS px from `dist` m away */
export const pxAt = (px, dist) => (px / PX_PER_M) * (dist / uTextDist.value);
export const pxAtNode = (px, dist) => dist.div(uTextDist).mul(px / PX_PER_M);

const rgb = (list) => list.map((c) => c.map((v) => v / 255));
export const PALETTES = {
  shallow: rgb([[65, 234, 212], [100, 210, 230], [80, 200, 190], [120, 230, 200], [60, 180, 160]]),
  twilight: rgb([[100, 130, 255], [131, 50, 172], [180, 100, 220], [80, 160, 255], [160, 80, 200]]),
  abyss: rgb([[40, 40, 220], [180, 30, 60], [255, 120, 30], [200, 50, 180], [100, 20, 200], [255, 160, 50]]),
};

/* Smooth 1D value noise for CPU-driven motion, −1–1 */
export function noise1(t, seed) {
  const i = Math.floor(t), f = t - i, u = f * f * (3 - 2 * f);
  const h = (n) => { let x = Math.imul((n + seed * 7919) | 0, 0x2C1B3C6D) ^ 0x297A2D39; x = Math.imul(x ^ (x >>> 15), 0x85EBCA6B); return ((x ^ (x >>> 13)) >>> 0) / 4294967295; };
  return (h(i) + (h(i + 1) - h(i)) * u) * 2 - 1;
}

export const seedFor = (castSeed, id) => (castSeed ^ hashString(id)) >>> 0;

export function rngKit(seed) {
  const rng = mulberry32(seed);
  const range = (a, b) => a + (b - a) * rng();
  return { rng, range, int: (a, b) => Math.floor(range(a, b + 1)), pick: (arr) => arr[Math.floor(rng() * arr.length)], sign: () => (rng() < 0.5 ? -1 : 1) };
}

const twice = (base, m) => (typeof m === 'number' ? (m ? base.add(2 * m) : base) : base.add(m.mul(2)));

/* The kit's wrapWindow, plus the lap ids it hides: hash them so each pass of a fast swimmer differs.
   Group members pass the same seed, dist, speed, and margins, so they wrap together. Mirrors passOf in eels.js. */
export function lane({ seed, dist, speed = 0, padX = 1.15, padY = 1.2, marginX = 0, marginY = 0 }) {
  const d = typeof dist === 'number' ? float(dist) : dist;
  const halfH = d.mul(uTanHalf);
  const spanX = twice(halfH.mul(uAspect).mul(2 * padX), marginX);
  const spanY = twice(halfH.mul(2 * padY), marginY);
  const cam = cameraPosition;
  const yPhase = seed.y.sub(cam.y.div(spanY));
  const y = cam.y.add(fract(yPhase).sub(0.5).mul(spanY));
  const xPhase = seed.x.sub(cam.x.div(spanX)).add(laps(CURRENT.drift.add(speed), spanX)).add(surgeAt(y).div(spanX));
  // laps() makes whole turns per clock period; the lap id wraps with them, so no pass changes at the seam
  const turns = abs(round(CURRENT.drift.add(speed).mul(PERIOD).div(spanX))).max(1);
  const lap = floor(xPhase);
  return {
    x: cam.x.add(fract(xPhase).sub(0.5).mul(spanX)), y, z: cam.z.sub(d),
    frac: fract(xPhase), lapX: lap.sub(turns.mul(floor(lap.div(turns)))), lapY: floor(yPhase), spanX, spanY,
  };
}

/* Trapezoid over depth (m): x–y fades in, z–w fades out */
export const bandFade = (depth, band) => smoothstep(band.x, band.y, depth).mul(smoothstep(band.z, band.w, depth).oneMinus());

/* Full between min and max, with 10% ramps inside each end */
export const bandOf = (min, max) => [min, min + (max - min) * 0.1, max - (max - min) * 0.1, max];

export const rot2 = (p, a) => {
  const c = cos(a), s = sin(a);
  return vec2(p.x.mul(c).sub(p.y.mul(s)), p.x.mul(s).add(p.y.mul(c)));
};

export const quadUV = () => uv().sub(0.5).mul(2);
export const near = (v, k) => step(abs(v.sub(k)), 0.5);

export const paleWithDepth = (c, depth, pale, k) => {
  const f = depth.sub(200).div(10800).clamp(0, 1);
  return mix(c, pale, f.mul(k));
};

/* Packs rows of vec4s onto a base mesh's position, uv, and index; WebGPU's 8 buffers allow 6 slots */
export function packInstances(base, rows, slots) {
  if (slots.length > 6) throw new Error(`critters: ${slots.length} vec4 slots, 6 at most`);
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = base.index;
  geo.setAttribute('position', base.getAttribute('position'));
  geo.setAttribute('uv', base.getAttribute('uv'));
  const count = Math.max(rows.length, 1);
  slots.forEach((name, s) => {
    const data = new Float32Array(count * 4);
    rows.forEach((row, i) => data.set(row[s], i * 4));
    geo.setAttribute(name, new THREE.InstancedBufferAttribute(data, 4));
  });
  geo.instanceCount = rows.length;
  geo.userData.max = rows.length;
  return geo;
}

/* Keeps groups whole: a density cut always lands on a group boundary */
export function setDensity(geo, groupEnds, f) {
  const want = Math.round(geo.userData.max * Math.min(Math.max(f, 0), 1));
  let n = 0;
  for (const end of groupEnds) { if (end > want) break; n = end; }
  geo.instanceCount = n;
}

export const inView = (depth, viewM, band) => depth + viewM > band[0] && depth - viewM < band[3];

export const billboardAt = (center, size) => center.add(vec3(positionLocal.xy.mul(size), 0));

/* A main-scene glow: drawn after the murk slabs and dimmed by those in front of it. Light-buffer copies skip this.
   `gate` is 1 where the instance draws and 0 where it collapses, as murkVeil takes it. */
export function glowMesh(geometry, material, gate = null) {
  const mesh = instancedMesh(geometry, veil(material, gate));
  mesh.renderOrder = AFTER_MURK;
  return mesh;
}

export const AVOID_MAX = 48;

/* showAll: a lab switch that ignores depth bands, so every shader compiles and draws at one depth.
   avoid: points along big animals, vec4(x ÷ dist, y ÷ dist from the camera, 1 if it joins the next point, dist m). */
export const createShared = () => ({
  showAll: uniform(0),
  avoid: uniformArray(Array.from({ length: AVOID_MAX + 1 }, () => new THREE.Vector4()), 'vec4'),
  avoidCount: uniform(0, 'int'),
  hunters: [],
  catches: [],
  stirrers: [],
});

/* Clears what last frame's species wrote, so one that skips its update leaves nothing stale.
   stirrers: { key, x, y, z, r, v?, gain? } in world m (v in m/s), things that stir the blooms this frame. */
export function resetShared(shared) {
  shared.avoidCount.value = 0;
  shared.stirrers.length = 0;
  for (const h of shared.hunters) h.active = false;
}
/* A knob's per-individual range, vec3(lo, hi, on), made on first use and found by the studio as uniforms[`${key}Range`] */
export const rangeOf = (uniforms, key) => (uniforms[`${key}Range`] ??= uniform(new THREE.Vector3(uniforms[key].value, uniforms[key].value, 0)));
const saltOf = (key) => hashString(key) & 0xFFFF;

/* With the range on, each individual reads lo–hi, hashed from its id (a whole number fixed per individual) and the knob
   name, never from draw order, so dragging a range never reshuffles the cast. varyJS is the CPU twin, bit-exact. */
export const vary = (uniforms, key, id) => {
  const r = rangeOf(uniforms, key);
  return mix(uniforms[key], mix(r.x, r.y, hash21(vec2(id, saltOf(key)))), r.z);
};
export const varyJS = (uniforms, key, id) => {
  const r = rangeOf(uniforms, key).value;
  return r.z ? r.x + (r.y - r.x) * hash21JS(id, saltOf(key)) : uniforms[key].value;
};

export const faded = (fade, shared) => (shared ? mix(fade, float(1), shared.showAll) : fade);

/* r184 has no compileComputeAsync: a zero-workgroup dispatch builds each pipeline and runs no invocation */
export function compileCompute(renderer, nodes) {
  renderer.compute(nodes, [0, 0, 0]);
  return renderer.backend.device.queue.onSubmittedWorkDone();
}
