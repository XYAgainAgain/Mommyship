import { vec3 } from 'three/tsl';
import { SNOW, SNOW_LAYERS, snowLayer } from '../water/layers.js';
import { SHAFTS } from '../water/shafts.js';

/* The water column's marine snow under the ice. Values are SNOW's uniforms; the lab's snow sliders move them. */
export const ICE_SNOW = { bright: 0.55, lit: 2.5, size: 0.5, sink: 0.06, glint: 0.12, swell: 0.35, flash: 0.55, flake: 1, soft: 0.1 };

const NO_LIGHT = { lightAt: () => vec3(0, 0, 0) };
// Values from before any ice instance set them, and the instance that set them last
let hold = null;

/* Builds the shared snow layers and puts SNOW (and the water's shaft flare, which has no leads to follow here)
   to the polar settings; dispose() of the last instance puts them back. setCount(scale) scales every layer. */
export function createSnow({ quality = 'desktop', lightBuffer = null }) {
  hold ??= { snow: Object.fromEntries(Object.keys(ICE_SNOW).map((k) => [k, SNOW[k].value])), shaftSnow: SHAFTS.snow.value };
  const owner = {};
  hold.owner = owner;
  for (const [k, v] of Object.entries(ICE_SNOW)) SNOW[k].value = v;
  SHAFTS.snow.value = 0;

  const meshes = SNOW_LAYERS.map((L) => {
    const m = snowLayer(L, lightBuffer ?? NO_LIGHT, { flakes: true });
    m.name = 'ice-snow';
    return m;
  });
  const base = quality === 'phone' ? 0.3 : 0.6;
  const setCount = (scale) => meshes.forEach((m, i) => {
    m.geometry.instanceCount = Math.round(SNOW_LAYERS[i].count * base * scale);
    m.visible = scale > 0;
  });
  setCount(1);

  return {
    meshes,
    setCount,
    dispose() {
      if (hold?.owner === owner) {
        for (const [k, v] of Object.entries(hold.snow)) SNOW[k].value = v;
        SHAFTS.snow.value = hold.shaftSnow;
        hold = null;
      }
      for (const m of meshes) {
        m.geometry.dispose();
        m.material.dispose();
      }
    },
  };
}
