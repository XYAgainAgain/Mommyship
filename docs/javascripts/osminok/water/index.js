import * as THREE from 'three/webgpu';
import { uniform, vec2, vec3, vec4, mix, smoothstep, varying } from 'three/tsl';
import {
  CURRENT, haze, stirAt, wave, instancedQuads, slot, frustumDist, wrapWindow, billboard, spriteMaterial, instancedMesh, disc,
} from '../core/index.js';
import { SHAFTS, GLOWFOG } from './shafts.js';
import { swayAt, rewrap } from './eddies.js';
import { SNOW, MURK, STRATA, SNOW_LAYERS, MURK_SLABS, MURK_ON, AFTER_MURK, columnBackdrop, snowLayer, murkSlab, placeMurk, veil } from './layers.js';
import { BUBBLES, bubbleField } from './bubbles.js';
import { createTrench, TRENCH, TRENCH_KNOBS } from './trench.js';

export { SHAFTS, GLOWFOG, SNOW, MURK, STRATA, BUBBLES, AFTER_MURK, TRENCH };

/* Written into the kit's CURRENT once at import, so a rebuild keeps panel tuning */
export const WATER_CURRENT = { churn: 3, churnDepth: 150, undertow: 0.1, churnSize: 10, churnRate: 0.3, surge: 3.5, drift: 0.69 };
for (const [k, v] of Object.entries(WATER_CURRENT)) CURRENT[k].value = v;

export const GLOW = { tumble: uniform(0.25) }; // m of orbit at the surface; stirAt fades it with depth

export const WATER_LIMITS = { murkSlabs: MURK_SLABS.length };

/* Panel rows as [bag, key, label, min, max, step], shared by the water lab and the dive's dev panel */
export const WATER_KNOBS = [
  {
    title: 'Churn',
    open: true,
    items: [
      [CURRENT, 'churn', 'Churn at surface (m)', 0, 25, 0.1],
      [CURRENT, 'churnDepth', 'Churn depth (m)', 10, 1500, 5],
      [CURRENT, 'undertow', 'Undertow share', 0, 1, 0.01],
      [CURRENT, 'churnSize', 'Eddy size (m)', 4, 150, 1],
      [CURRENT, 'churnRate', 'Eddy rate (cells/s)', 0, 1.5, 0.01],
      [CURRENT, 'surge', 'Surge (m)', 0, 5, 0.05],
      [CURRENT, 'drift', 'Drift (m/s)', 0, 2, 0.01],
      [GLOW, 'tumble', 'Glow tumble (m)', 0, 6, 0.05],
    ],
  },
  {
    title: 'Shafts (Zone 1)',
    open: false,
    items: [
      [SHAFTS, 'strength', 'Strength', 0, 2.5, 0.01],
      [SHAFTS, 'flash', 'Lightning gain', 0, 2, 0.01],
      [SHAFTS, 'flashReach', 'Lightning reach (m)', 10, 600, 5],
      [SHAFTS, 'aurora', 'Aurora gain', 0, 2, 0.01],
      [SHAFTS, 'churn', 'Churn bend', 0, 2, 0.01],
      [SHAFTS, 'edge', 'Edge threshold', 0.5, 0.98, 0.005],
      [SHAFTS, 'soft', 'Edge softness', 0.01, 0.3, 0.005],
      [SHAFTS, 'width', 'Width (m/cell)', 4, 60, 0.5],
      [SHAFTS, 'depthCell', 'Depth cell (m)', 10, 200, 1],
      [SHAFTS, 'farDist', 'Backdrop dist (m)', 40, 400, 5],
      [SHAFTS, 'octave2', '2nd octave', 0, 1, 0.01],
      [SHAFTS, 'fan', 'Fan spread (/m)', 0, 0.025, 0.0005],
      [SHAFTS, 'drift', 'Drift (tiles/period)', 0, 160, 1],
      [SHAFTS, 'sway', 'Swell sway', 0, 4, 0.05],
      [SHAFTS, 'reachStart', 'Fade start (m)', 0, 200, 1],
      [SHAFTS, 'reachEnd', 'Fade end (m)', 50, 600, 5],
    ],
  },
  {
    title: 'Layer Weights',
    open: false,
    items: [
      [SHAFTS, 'backdrop', 'Backdrop', 0, 1.5, 0.01],
      [SHAFTS, 'gaps', 'Backdrop gaps', 0, 0.5, 0.01],
      [SHAFTS, 'murk', 'Murk slabs', 0, 5, 0.05],
      [SHAFTS, 'snow', 'Snow flare', 0, 4, 0.05],
      [SHAFTS, 'bubbles', 'Bubble glint', 0, 3, 0.05],
      [SHAFTS, 'shadow', 'Critter shadow (reserved)', 0, 1, 0.01],
    ],
  },
  {
    title: 'Murk and Strata',
    open: false,
    items: [
      [MURK, 'strength', 'Murk opacity', 0, 1, 0.01],
      [MURK, 'churn', 'Murk churn share', 0, 1.5, 0.01],
      [MURK, 'variety', 'Tint variety', 0, 1, 0.01],
      [MURK, 'dark', 'Dark patch level', 0, 1.2, 0.01],
      [MURK, 'tint', 'Murk brightness', 0.2, 2, 0.01],
      [MURK, 'cell', 'Murk cell (m)', 2, 20, 0.1],
      [STRATA, 'strength', 'Backdrop strata', 0, 1, 0.01],
      [STRATA, 'band', 'Strata band (m)', 10, 200, 1],
      [STRATA, 'width', 'Strata width (m)', 50, 1500, 10],
    ],
  },
  {
    title: 'Snow and Bubbles',
    open: false,
    items: [
      [SNOW, 'sink', 'Snow sink (m/s)', 0, 2, 0.01],
      [SNOW, 'bright', 'Snow brightness', 0, 1.5, 0.01],
      [BUBBLES, 'rise', 'Bubble rise ×', 0, 3, 0.01],
      [BUBBLES, 'wobble', 'Bubble wobble ×', 0, 3, 0.01],
      [BUBBLES, 'flatten', 'Big bubble flatten', 0, 1.5, 0.01],
      [BUBBLES, 'size', 'Bubble size ×', 0.2, 3, 0.01],
      [BUBBLES, 'bright', 'Bubble brightness', 0, 2, 0.01],
    ],
  },
  {
    title: 'Deep Glow (Zone 2)',
    open: false,
    items: [
      [GLOWFOG, 'scatter', 'Backdrop scatter', 0, 2.5, 0.05],
      [GLOWFOG, 'texture', 'Water unevenness', 0, 1, 0.01],
      [GLOWFOG, 'cell', 'Noise cell (m)', 6, 80, 1],
      [GLOWFOG, 'speed', 'Noise speed (m/s)', 0, 2, 0.05],
    ],
  },
  TRENCH_KNOBS,
];

export function knobReset(groups) {
  const saved = groups.flatMap((g) => g.items.map(([bag, key]) => [bag, key, bag[key].value]));
  return () => { for (const [bag, key, v] of saved) bag[key].value = v; };
}

const GLOW_COUNT = 180;

const palette = (h) => mix(
  mix(vec3(0.2, 0.95, 1.0), vec3(0.45, 1.0, 0.55), smoothstep(0, 0.5, h)),
  vec3(0.75, 0.4, 1.0),
  smoothstep(0.5, 1, h),
);

/* Dev glows that prove the water reads the light buffer */
function testGlows() {
  // aA = (seed x, seed y, dist m, phase), aB = (size m, hue, pulse hz, swim m/s)
  const geo = instancedQuads(GLOW_COUNT, ['aA', 'aB'], (rng, row) => {
    row[0] = [rng(), rng(), frustumDist(rng, 14, 150), rng()];
    row[1] = [1.0 + 3.4 * rng() ** 2, rng(), 0.08 + rng() * 0.35, (rng() - 0.5) * 0.6];
  }, 2026);
  const a = slot('aA'), b = slot('aB');
  const opts = { padX: 1.15, padY: 1.2, margin: 4 };
  const base = wrapWindow({ seed: a.xy, dist: a.z, swim: b.w, ...opts });
  // Two orbits at unrelated rates, so a glow near the surface tumbles on no fixed circle
  const spin = (hz, ph) => vec2(wave(hz, ph), wave(hz, ph.add(0.25)));
  const tumble = spin(b.z.mul(1.7).add(0.12), a.w).add(spin(b.z.mul(3.9).add(0.3), a.w.mul(2.3)).mul(0.45))
    .mul(GLOW.tumble.mul(stirAt(base.y.negate())));
  const center = rewrap(base, swayAt(base.x, base.y, a.z).add(tumble), a.z, opts);
  const pulse = wave(b.z, a.w).mul(0.35).add(0.65);
  const wet = varying(smoothstep(0, 1.5, center.y.negate()));
  const color = (shape, gain) => vec4(palette(b.y).mul(shape).mul(pulse).mul(haze(a.z)).mul(wet).mul(gain), 1);
  const seen = instancedMesh(geo, veil(spriteMaterial(billboard(center, b.x), color(disc(20).add(disc(5).mul(0.35)), 1.5))));
  const glow = instancedMesh(geo, spriteMaterial(billboard(center, b.x.mul(7.5)), color(disc(2.8), 0.48)));
  seen.renderOrder = AFTER_MURK;
  return { seen, glow };
}

/* MURK_ON is module state, so only the newest water writes it; a stale one disposed late leaves it alone */
let activeWater = null;

/* The open-water column. Add `group` to the scene and `lightGroup` to the light buffer's scene, and set
   `background` as the scene's backgroundNode, or hand `backdropAt` (depth node → vec4) to a sky that paints
   its own. The light buffer stays the caller's. */
export function createWater({ lightBuffer, glows = false }) {
  const background = columnBackdrop(lightBuffer);
  const snow = SNOW_LAYERS.map((L) => snowLayer(L, lightBuffer));
  const bubbles = bubbleField(lightBuffer);
  const murk = MURK_SLABS.map((S) => murkSlab(S, lightBuffer));
  const dev = testGlows();
  const trench = createTrench();
  const group = new THREE.Group(), lightGroup = new THREE.Group();
  group.name = 'osminok-water';
  lightGroup.name = 'osminok-water-light';
  group.add(...snow, ...bubbles.meshes, ...murk, dev.seen, trench.mesh);
  lightGroup.add(dev.glow);

  const show = { snow: true, bubbles: true, murk: true };
  const water = {
    group, lightGroup, background, trench,
    backdropAt: (depth) => columnBackdrop(lightBuffer, depth),
    density: { snow: 1, bubbles: 1, murk: MURK_SLABS.length },
    counts: () => ({ snow: snow.reduce((n, m) => n + m.geometry.instanceCount, 0), ...bubbles.counts }),
    get glowsOn() { return dev.seen.visible; },
    /* lightGroup hides with the glows, so an empty light scene tells the caller it can skip the buffer */
    setGlows(on) { dev.seen.visible = lightGroup.visible = on; },
    /* Per-layer switches, on top of the density */
    setShown(next) { Object.assign(show, next); water.setDensity({}); },
    setDensity({ snow: s = water.density.snow, bubbles: bb = water.density.bubbles, murk: mk = water.density.murk }) {
      const unit = (f) => Math.min(Math.max(f, 0), 1) || 0;
      s = unit(s);
      bb = unit(bb);
      mk = Math.min(Math.max(Math.round(mk), 0), MURK_SLABS.length) || 0;
      water.density = { snow: s, bubbles: bb, murk: mk };
      snow.forEach((m, i) => {
        m.geometry.instanceCount = Math.round(SNOW_LAYERS[i].count * s);
        m.visible = show.snow && m.geometry.instanceCount > 0;
      });
      bubbles.setDensity(bb);
      bubbles.visible = show.bubbles;
      murk.forEach((m, i) => {
        m.visible = show.murk && i < mk;
        if (activeWater === water) MURK_ON[i].value = m.visible ? 1 : 0;
      });
    },
    /* `dt` in s and `depth` (the view center's, m) drive the trench's bubble streams */
    update(camera, dt = 0, depth = -camera.position.y) {
      placeMurk(murk, camera);
      trench.update(dt, depth);
    },
    dispose() {
      if (activeWater === water) {
        activeWater = null;
        for (const u of MURK_ON) u.value = 0;
      }
      bubbles.dispose();
      trench.dispose();
      for (const m of [...snow, ...murk, dev.seen, dev.glow]) {
        m.removeFromParent();
        m.material.dispose();
      }
      for (const m of [...snow, ...murk, dev.seen]) m.geometry.dispose();
      group.removeFromParent();
      lightGroup.removeFromParent();
    },
  };
  activeWater = water;
  for (const u of MURK_ON) u.value = 1;
  water.setGlows(glows);
  return water;
}
