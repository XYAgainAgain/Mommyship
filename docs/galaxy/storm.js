import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { main as stormFrag, HEIGHT, RADIUS, u } from './tsl/frag/storm.tsl.js';

/* rad/s, the disk's spin around r = 100 */
const BASE_SPEED = 0.061;
const TAU = Math.PI * 2;

/* Seconds */
const FLASHES = [{ every: 11.69, lasts: 4.2 }, { every: 14.2, lasts: 6.9 }, { every: 16.9, lasts: 5.4 }];
const FLICKER = 0.69;

function hash(n) {
  const s = Math.sin(n * 12.9898 + 69) * 43758.5453;
  return s - Math.floor(s);
}

/* Photosensitive-safe: at least 2 s to swell and as long to fade */
function flashLevel({ every, lasts }, seconds) {
  const t = seconds % every;
  return t < lasts ? Math.sin(Math.PI * t / lasts) ** 2 : 0;
}

/* Create the dust first: the storm samples its noise volume */
export function createStorm(scene) {
  const mat = new MeshBasicNodeMaterial();
  mat.fragmentNode = stormFrag();
  mat.side = THREE.BackSide;
  mat.transparent = true;
  mat.depthWrite = false;
  /* Premultiplied, so thick cloud hides the sky and dust behind it */
  mat.blending = THREE.CustomBlending;
  mat.blendSrc = THREE.OneFactor;
  mat.blendDst = THREE.OneMinusSrcAlphaFactor;

  const mesh = new THREE.Mesh(new THREE.BoxGeometry(RADIUS * 2, HEIGHT * 2, RADIUS * 2), mat);
  mesh.frustumCulled = false;
  scene.add(mesh);

  const calm = matchMedia('(prefers-reduced-motion: reduce)');

  function update(elapsed, rotationTime) {
    const spin = rotationTime * BASE_SPEED;
    u.spin.value = spin % TAU;
    u.spinMagenta.value = spin * 0.9 % TAU;
    u.spinBlue.value = spin * 1.1 % TAU;
    u.churn.value = elapsed * 0.0016;

    FLASHES.forEach((flash, i) => {
      const key = Math.floor(elapsed / flash.every) * FLASHES.length + i;
      const angle = hash(key) * TAU + spin, r = 90 + hash(key + 0.42) * 169;
      u.flashes[i].value.set(Math.cos(angle) * r, (hash(key + 0.69) - 0.5) * 24, Math.sin(angle) * r,
        calm.matches ? 0 : flashLevel(flash, elapsed) * FLICKER);
    });
  }

  return { update };
}
