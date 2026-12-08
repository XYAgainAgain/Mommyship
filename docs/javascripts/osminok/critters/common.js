import * as THREE from 'three/webgpu';
import {
  abs, cameraPosition, cos, float, floor, fract, mix, positionLocal, round, sin, smoothstep, step, uniform, uniformArray, uv, vec2, vec3,
} from 'three/tsl';
export { disc } from '../core/index.js';
import {
  PX_PER_M, PERIOD, TAU, uTextDist, uTanHalf, uAspect, uCycle, CURRENT, surgeAt, mulberry32, hashString, hash21, hash21JS, instancedMesh,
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

const SEED_SCALE = 1 << 23;
const ID_SCALE = 1 << 24;
const PAD_Y = 1.2; // lane()'s default padY, so a cell spans the view plus the off-screen fade
const DEFAULT_OCCUPANCY = 1;
export const RESIDENCY_KNOBS = [
  ['cellOccupancy', 'Occupied depth cells', 0, 1, 0.01],
  ['cellFade', 'Depth cell edge fade (share)', 0.01, 0.25, 0.01],
];
export const residencyUniforms = () => ({ cellOccupancy: uniform(DEFAULT_OCCUPANCY), cellFade: uniform(0.08) });
export const residentSalt = (seed) => hash21JS(seed & 0xffff, seed >>> 16) * ID_SCALE;

// lane()'s wrap span: cells track the view, so a resize reshuffles residents but none fade on screen
export const residentPitch = (dist, margin) => {
  if (typeof dist !== 'number') return twice(dist.mul(uTanHalf).mul(2 * PAD_Y), margin);
  const f = Math.fround;
  return f(f(f(f(dist) * f(uTanHalf.value)) * f(2 * PAD_Y)) + f(f(margin) * 2));
};

export function residentCellIndexJS(sy, pitch, cameraY) {
  const f = Math.fround;
  const phase = f(f(f(cameraY) / f(pitch)) - f(sy));
  return Math.floor(f(phase + 0.5));
}

function residentCellJS(sx, sy, pitch, salt, cameraY) {
  const f = Math.fround;
  const cellY = residentCellIndexJS(sy, pitch, cameraY);
  const y = f(f(cellY + f(sy)) * f(pitch));
  const id = hash21JS(Math.floor(f(sx) * SEED_SCALE), hash21JS(cellY, salt) * ID_SCALE) * ID_SCALE;
  const roll = (key) => hash21JS(id, key);
  return { y, cellY, id, roll, direction: roll(2) < 0.5 ? -1 : 1 };
}

export function residentCell(seed, pitch, salt, U, cameraY = cameraPosition.y) {
  const meters = typeof pitch === 'number' ? float(pitch) : pitch;
  const cellY = floor(cameraY.div(meters).sub(seed.y).add(0.5));
  const y = cellY.add(seed.y).mul(meters);
  const id = hash21(vec2(floor(seed.x.mul(SEED_SCALE)), hash21(vec2(cellY, salt)).mul(ID_SCALE))).mul(ID_SCALE);
  const roll = (key) => hash21(vec2(id, key));
  const direction = mix(-1, 1, step(0.5, roll(2)));
  const present = roll(3).lessThan(U.cellOccupancy).select(1, 0);
  const edge = abs(y.sub(cameraY)).div(meters);
  const fade = smoothstep(U.cellFade.max(1e-4).negate().add(0.5), 0.5, edge).oneMinus().mul(present);
  return { y, cellY, id, roll, direction, fade };
}

const laneTurns = (speed, span) => floor(CURRENT.drift.add(speed).mul(PERIOD).div(span).add(0.5));

// Match the shader's layout and its tie rule for a negative velocity.
export function lanePassJS({ seed, pitch, salt, dist, speed, marginX, cam }) {
  const at = residentCellJS(...seed, pitch, salt, cam.y);
  const f = Math.fround;
  const halfH = f(f(dist) * f(uTanHalf.value));
  const spanX = f(f(f(halfH * f(uAspect.value)) * f(2.3)) + f(2 * marginX));
  const velocity = f(f(CURRENT.drift.value) + f(f(speed) * at.direction));
  const lapTurns = Math.floor(f(f(f(velocity * PERIOD) / spanX) + 0.5));
  const cycle = f(uCycle.value);
  const surgeTurns = Math.round(f(f(CURRENT.surgeHz.value) * PERIOD));
  const surgePhase = f(f(cycle * surgeTurns) + f(at.y / f(CURRENT.surgeLen.value)));
  const surge = f(f(CURRENT.surge.value) * Math.sin(f((surgePhase - Math.floor(surgePhase)) * TAU)));
  const xPhase = f(f(f(at.roll(1) - f(f(cam.x) / spanX)) + f(cycle * lapTurns)) + f(surge / spanX));
  const lap = Math.floor(xPhase), turns = Math.max(1, Math.abs(lapTurns)), progress = xPhase - lap;
  return { ...at, lapX: lap - turns * Math.floor(lap / turns), p: speed * at.direction >= 0 ? progress : 1 - progress };
}

// Group members share their seed, spacing, speed, and margins so they cross together.
export function lane({ seed, dist, speed = 0, padX = 1.15, padY = 1.2, marginX = 0, marginY = 0,
  resident, cam = cameraPosition, follow = 1 }) {
  const d = typeof dist === 'number' ? float(dist) : dist;
  const halfH = d.mul(uTanHalf);
  const spanX = twice(halfH.mul(uAspect).mul(2 * padX), marginX);
  const spanY = twice(halfH.mul(2 * padY), marginY);
  const yPhase = seed.y.sub(cam.y.div(spanY));
  const y = resident?.y ?? cam.y.add(fract(yPhase).sub(0.5).mul(spanY));
  const xStart = resident ? resident.roll(1) : seed.x;
  const swim = resident ? resident.direction.mul(speed) : speed;
  const laps = resident ? laneTurns(swim, spanX) : round(CURRENT.drift.add(swim).mul(PERIOD).div(spanX));
  const xPhase = xStart.sub(cam.x.div(spanX)).add(uCycle.mul(laps)).add(surgeAt(y).mul(follow).div(spanX));
  const turns = abs(laps).max(1);
  const lap = floor(xPhase);
  return {
    x: cam.x.add(fract(xPhase).sub(0.5).mul(spanX)), y, z: cam.z.sub(d),
    frac: fract(xPhase), lapX: lap.sub(turns.mul(floor(lap.div(turns)))), lapY: resident?.cellY ?? floor(yPhase), cellY: resident?.cellY ?? floor(yPhase), spanX, spanY, swim,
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
