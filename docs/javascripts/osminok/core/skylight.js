import * as THREE from 'three/webgpu';
import { uniform, renderGroup } from 'three/tsl';
import { swatch } from './renderer.js';

/* Light from the storm above: the sky writes it each frame and everything lit from above reads it, so every
   scene flickers with the same strikes. The defaults stand in for the storm between strikes when no sky runs. */
export const SKYLIGHT = {
  level: uniform(0.3), // 0–1 share of open-sky light that gets through the storm
  flash: uniform(0), // summed lightning light, 0 dark to about 2 for a close strike
  flashX: uniform(0), // m, world x under the brightest lit strike
  flashColor: uniform(new THREE.Color(1, 1, 1)), // brightness-weighted color of the lit strikes, max channel 1
  aurora: uniform(new THREE.Color(0, 0, 0)), // aurora light, color × strength
};
for (const u of Object.values(SKYLIGHT)) u.setGroup(renderGroup);

// Aqua, ice white, pale yellow, yellow, gold
export const LIGHTNING_HUES = [0x99f7f4, 0xd4fcff, 0xfcffa3, 0xfcec60, 0xfcd960].map(swatch);

/* r 0–1 runs along the palette, blending neighbors, so a seeded r gives each strike a separate shade */
export function lightningColor(r, target = new THREE.Color()) {
  const x = (Math.min(Math.max(r, 0), 1) || 0) * (LIGHTNING_HUES.length - 1);
  const i = Math.min(Math.floor(x), LIGHTNING_HUES.length - 2);
  return target.copy(LIGHTNING_HUES[i]).lerp(LIGHTNING_HUES[i + 1], x - i);
}
