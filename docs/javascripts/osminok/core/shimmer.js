import * as THREE from 'three/webgpu';
import { uniform, uv, vec2, vec4, smoothstep, mix, step, round, clamp, screenUV, viewportSharedTexture } from 'three/tsl';
import { tileNoise } from './noise.js';
import { uCycle, PERIOD } from './clock.js';

const TILE = 64; // noise cells before the pattern repeats; it scrolls whole tiles per clock period

/* Light bending in one screen patch: heat rising off a vent (dir 1) or brine sinking (dir −1).
   Only pixels under the quad redraw, so a phone pays for a small patch. Place `mesh` in the world. */
export function createShimmer({ width = 6, height = 12, dir = 1, strength = 0.004, scale = 1.5, speed = 0.6 } = {}) {
  const u = { strength: uniform(strength), scale: uniform(scale), speed: uniform(speed), dir: uniform(dir) };
  const local = uv();
  const p = local.mul(vec2(width, height)).mul(u.scale);
  const flow = (rate) => uCycle.mul(round(u.speed.mul(u.scale).mul(rate * PERIOD / TILE))).mul(TILE).mul(u.dir);
  const tiles = vec2(TILE, TILE);
  const n = (rate, shift) => tileNoise(p.add(vec2(shift, flow(rate).negate())), tiles);
  const bend = vec2(n(1, 0).add(n(1.7, 23).mul(0.5)), n(1, 41).add(n(1.7, 67).mul(0.5))).sub(0.75).mul(u.strength.mul(1.4));
  // From the source end; GLSL leaves smoothstep undefined when edge0 > edge1, so falloffs use oneMinus()
  const along = mix(local.y, local.y.oneMinus(), step(0, u.dir));
  const sides = smoothstep(0, 0.2, local.x).mul(smoothstep(0.8, 1, local.x).oneMinus());
  const mask = sides.mul(smoothstep(0, 0.7, along)).mul(smoothstep(0.9, 1, along).oneMinus());
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false });
  material.colorNode = vec4(viewportSharedTexture(clamp(screenUV.add(bend.mul(mask)), 0, 1)).rgb, 1);
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), material);
  mesh.renderOrder = 100;
  return {
    mesh,
    uniforms: u,
    dispose() {
      mesh.geometry.dispose();
      material.dispose();
    },
  };
}
