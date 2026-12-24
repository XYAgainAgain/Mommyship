import * as THREE from 'three/webgpu';
import { uniform, renderGroup } from 'three/tsl';
import { swatch } from './renderer.js';

/* The sky writes these each frame; the defaults stand in when no sky runs */
export const SKYLIGHT = {
  level: uniform(0.3), // 0–1 share of open-sky light
  flash: uniform(0), // 0 to about 2 for a close strike
  flashX: uniform(0), // m, world x of the brightest strike
  flashColor: uniform(new THREE.Color(1, 1, 1)), // brightness-weighted, max channel 1
  aurora: uniform(new THREE.Color(0, 0, 0)), // color × strength
};
for (const u of Object.values(SKYLIGHT)) u.setGroup(renderGroup);

export const LIGHTNING_HUES = [0x99f7f4, 0xd4fcff, 0xfcffa3, 0xfcec60, 0xfcd960].map(swatch);

export function lightningColor(r, target = new THREE.Color()) {
  const x = (Math.min(Math.max(r, 0), 1) || 0) * (LIGHTNING_HUES.length - 1);
  const i = Math.min(Math.floor(x), LIGHTNING_HUES.length - 2);
  return target.copy(LIGHTNING_HUES[i]).lerp(LIGHTNING_HUES[i + 1], x - i);
}
