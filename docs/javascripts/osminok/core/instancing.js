import * as THREE from 'three/webgpu';
import { attribute, cameraPosition, dot, exp, float, fract, positionLocal, uv, vec3 } from 'three/tsl';
import { mulberry32 } from './hash.js';
import { laps } from './clock.js';
import { uAspect, uTanHalf } from './view.js';
import { CURRENT, surgeAt } from './current.js';

/* WebGPU allows 8 vertex buffers a draw and the quad takes 2, so instance data packs into 6 vec4 slots at most.
   fill(rng, row, i) writes row[slot][0–3] for instance i. */
export function instancedQuads(count, slots, fill, seed = 1) {
  if (slots.length > 6) throw new Error(`osminok: ${slots.length} vec4 slots, 6 at most`);
  const geo = new THREE.InstancedBufferGeometry();
  const quad = new THREE.PlaneGeometry(1, 1);
  geo.index = quad.index;
  geo.setAttribute('position', quad.getAttribute('position'));
  geo.setAttribute('uv', quad.getAttribute('uv'));
  const data = slots.map(() => new Float32Array(count * 4));
  const row = slots.map(() => [0, 0, 0, 0]);
  const rng = mulberry32(seed);
  for (let i = 0; i < count; i++) {
    fill(rng, row, i);
    for (let s = 0; s < slots.length; s++) data[s].set(row[s], i * 4);
  }
  slots.forEach((name, s) => geo.setAttribute(name, new THREE.InstancedBufferAttribute(data[s], 4)));
  geo.instanceCount = count;
  return geo;
}

export const slot = (name) => attribute(name, 'vec4');

/* Even density through the view frustum, which widens with distance */
export const frustumDist = (rng, near, far) => Math.cbrt(near ** 3 + rng() * (far ** 3 - near ** 3));

/* World center of an instance in a window that wraps around the camera, so the column never ends.
   seed is a 0–1 vec2, dist m ahead (keep it ≥ 4: float32 jitters nearer at 15 km), margin m ≥ half the quad. */
export function wrapWindow({ seed, dist, swim = 0, rise = 0, padX = 1.15, padY = 1.2, margin = 0 }) {
  const halfH = (typeof dist === 'number' ? float(dist) : dist).mul(uTanHalf);
  const spanX = halfH.mul(uAspect).mul(2 * padX).add(2 * margin);
  const spanY = halfH.mul(2 * padY).add(2 * margin);
  const cam = cameraPosition;
  const yPhase = seed.y.sub(cam.y.div(spanY)).add(rise === 0 ? 0 : laps(rise, spanY));
  const y = cam.y.add(fract(yPhase).sub(0.5).mul(spanY));
  const xPhase = seed.x.sub(cam.x.div(spanX)).add(laps(CURRENT.drift.add(swim), spanX)).add(surgeAt(y).div(spanX));
  const center = vec3(cam.x.add(fract(xPhase).sub(0.5).mul(spanX)), y, cam.z.sub(dist));
  // Keep the vec3 contract for particles that use this directly as a shader node.
  return Object.defineProperties(center, {
    cellX: { get: () => xPhase.floor() },
    cellY: { get: () => yPhase.floor() },
  });
}

/* A Gaussian over a quad (p runs −1–1) that reaches exactly 0 at the edge, or additive light quads show
   their square outline once anything amplifies the light buffer. `k` is a JS number. */
export const disc = (k, p = uv().sub(0.5).mul(2)) => {
  const e = Math.exp(-k);
  return exp(dot(p, p).mul(-k)).sub(e).mul(1 / (1 - e)).max(0);
};

/* Screen-aligned quad around a center; right for the side-on camera, which never rotates */
export const billboard = (center, size) => center.add(vec3(positionLocal.xy.mul(size), 0));

export function spriteMaterial(positionNode, colorNode, blending = THREE.AdditiveBlending) {
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
  material.blending = blending;
  if (positionNode) material.positionNode = positionNode;
  material.colorNode = colorNode;
  return material;
}

/* Instances spread far past the geometry's bounds, so culling would drop the whole set */
export function instancedMesh(geometry, material) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  return mesh;
}
