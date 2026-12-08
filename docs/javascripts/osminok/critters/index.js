import * as THREE from 'three/webgpu';
import { densityOf, seedFor, createShared, resetShared, RESIDENCY_KNOBS } from './common.js';
import * as glows from './glows.js';
import * as eels from './eels.js';
import * as shimmerfish from './shimmerfish.js';
import * as glowspirals from './glowspirals.js';
import * as thoughtwater from './thoughtwater/index.js';
import * as blooms from './blooms.js';
import * as darkmaws from './darkmaws.js';
import * as siphonophores from './siphonophores.js';

export { TIERS, densityOf } from './common.js';

/* Each create({ seed, quality, lightBuffer, renderer, shared }) returns { group, lightGroup, uniforms, update(dt, camera, frame),
   setDensity(f), stats(), dispose() }. `knobs` are lab sliders over the uniforms, `actions` lab buttons; `band` is in m.
   A knob's optional sixth entry, { group, vary }, is for the studio: its panel section, and whether it varies per individual. */
const LOOK = { group: 'Look' }, LIGHT = { group: 'Light' }, MOTION = { group: 'Motion' }, BEHAVIOR = { group: 'Behavior' }, POPULATION = { group: 'Population' };
const each = (meta) => ({ ...meta, vary: true });
export const SPECIES = [
  {
    id: 'glows', name: 'Bio glows', band: [250, 12000], create: glows.create,
    knobs: [
      ...RESIDENCY_KNOBS,
      ['gain', 'Brightness', 0, 5, 0.01], ['lightGain', 'Light gain', 0, 2, 0.01], ['lightSpread', 'Light spread', 1, 14, 0.1],
      ['count', 'Count', 0, 1, 0.01], ['near', 'Nearest (m)', 4, 40, 0.5], ['far', 'Farthest (m)', 40, 300, 1],
      ['nearSize', 'Near size (×)', 0.2, 5, 0.01], ['farSize', 'Far size (×)', 0.1, 2, 0.01], ['falloff', 'Dimming with distance', 0, 2, 0.01],
      ['blur', 'Near blur', 0, 1, 0.01], ['pulseRate', 'Pulse rate', 0.1, 3, 0.01], ['pulseVar', 'Pulse rate spread', 0, 1, 0.01],
      ['twinkle', 'Twinkle', 0, 1, 0.01], ['driftRate', 'Drift speed', 0, 3, 0.01],
      ...glows.HUES.map((k) => [k, `${k[0].toUpperCase()}${k.slice(1)} share`, 0, 3, 0.01]),
      ['avoid', 'Avoid radius (m)', 0, 30, 0.1], ['eatChance', 'Eaten when too close', 0, 1, 0.01],
    ],
    actions: [['eat', 'Feed one to a siphonophore']],
  },
  {
    id: 'eels', name: 'Longlightning', band: [200, 11000], create: eels.create,
    knobs: [
      ...RESIDENCY_KNOBS,
      ['gain', 'Brightness', 0, 5, 0.01], ['lightGain', 'Light gain', 0, 2, 0.01], ['lightSpread', 'Light spread', 1, 12, 0.1],
      ['speed', 'Speed', 0.25, 2, 0.01], ['gap', 'Gap between passes', 0, 2, 0.01], ['eatChance', 'Taken per pass', 0, 1, 0.01],
      ['amp', 'Tail swing', 0, 3, 0.01], ['waves', 'Waves along body', 0.5, 4, 0.01], ['waveRate', 'Tail beat rate', 0.25, 3, 0.01],
      ['turn', 'Turn rate', 0.1, 3, 0.01], ['wander', 'Wander', 0, 3, 0.01],
      ['braidR', 'Coil radius', 0, 4, 0.01], ['braidSpin', 'Coil turns per length', 0.1, 4, 0.01],
    ],
  },
  {
    id: 'shimmerfish', name: 'Shimmerfish', band: [200, 3000], create: shimmerfish.create,
    knobs: [
      ['gain', 'Brightness', 0, 4, 0.01], ['alpha', 'Opacity', 0, 2, 0.01], ['shine', 'Shine from neighbors', 0, 3, 0.01],
      ['flash', 'Silver flash', 0, 3, 0.01], ['bank', 'Roll into turns', 0, 3, 0.01], ['glow', 'Bacterial glow', 0, 2, 0.01],
      ['swing', 'Tail swing', 0, 3, 0.01], ['speed', 'Speed', 0.25, 2, 0.01], ['part', 'Part radius (px)', 0, 400, 1],
      ['sep', 'Spacing (WebGPU)', 0, 40, 0.1],
    ],
  },
  {
    id: 'glowspirals', name: 'Glowspirals', band: [200, 1200], create: glowspirals.create,
    knobs: [
      ...RESIDENCY_KNOBS,
      ['size', 'Size (×)', 0.3, 3, 0.01, each(LOOK)], ['hue', 'Hue shift (turns)', -0.5, 0.5, 0.01, each(LOOK)],
      ['gain', 'Brightness', 0, 5, 0.01, each(LIGHT)], ['lightGain', 'Light gain', 0, 2, 0.01, LIGHT], ['lightSpread', 'Light spread', 1, 12, 0.1, LIGHT],
      ['shellLight', 'Shell lit by neighbors', 0, 4, 0.01, LIGHT], ['ambient', 'Shell lit by water', 0, 2, 0.01, LIGHT],
      ['speed', 'Speed', 0.25, 3, 0.01, each(MOTION)], ['jetRate', 'Jet pulse rate', 0.25, 3, 0.01, each(MOTION)],
      ['rock', 'Shell rock', 0, 3, 0.01, each(MOTION)], ['sway', 'Tentacle sway', 0, 4, 0.01, each(MOTION)],
      ['turnChance', 'Turn around per pass', 0, 1, 0.01, BEHAVIOR], ['gobbleChance', 'Gobbled per pass', 0, 1, 0.01, BEHAVIOR],
    ],
  },
  {
    id: 'thoughtwater', name: 'Thoughtwater', band: [800, 4500], create: thoughtwater.create,
    knobs: [
      ...RESIDENCY_KNOBS,
      ['gain', 'Brightness', 0, 4, 0.01], ['lightGain', 'Light gain', 0, 3, 0.01], ['lightSpread', 'Light spread (bells)', 1, 20, 0.1],
      ['bellLight', 'Bell lit by neighbors', 0, 3, 0.01], ['tentGlow', 'Tentacle glints', 0, 3, 0.01],
      ['speed', 'Swim speed', 0, 3, 0.01], ['pulseRate', 'Pulse rate', 0.25, 3, 0.01],
      ['drag', 'Water drag (1/s)', 0.2, 8, 0.01], ['sag', 'Sag (m/s²)', 0, 1, 0.01], ['bend', 'Stiffness (1/s)', 0, 12, 0.05],
      ['fan', 'Tentacle fan', 0, 2, 0.01], ['jet', 'Pulse jet', 0, 8, 0.01], ['turb', 'Water swirl (m/s)', 0, 0.4, 0.005],
      ['follow', 'Body follows surge', 0, 1, 0.01],
    ],
  },
  {
    id: 'blooms', name: 'Algae blooms', band: [200, 11000], create: blooms.create,
    knobs: [
      ...RESIDENCY_KNOBS,
      ['gain', 'Brightness', 0, 6, 0.01], ['lightGain', 'Light gain', 0, 3, 0.01], ['lightSpread', 'Light spread', 1, 6, 0.1],
      ['speed', 'Speed', 0.25, 3, 0.01], ['wander', 'Lobe wander', 0, 2, 0.01],
      ['grain', 'Grain', 0, 1, 0.01], ['grainSize', 'Grain size (px)', 1, 8, 0.1], ['swirl', 'Grain swirl (m)', 0, 1.5, 0.01], ['swirlRate', 'Swirl speed', 0, 1, 0.005], ['edge', 'Bright edges', 0, 3, 0.01], ['filaments', 'Filaments', 0, 3, 0.01],
      ['flare', 'Stir flare', 0, 8, 0.01], ['stirReach', 'Stir reach', 0.2, 4, 0.01], ['stirFade', 'Stir fade (s)', 0.3, 10, 0.1],
    ],
  },
  {
    id: 'darkmaws', name: 'Darkmaw', band: [3500, 11000], create: darkmaws.create,
    knobs: [
      ['size', 'Size (×)', 0.3, 3, 0.01, each(LOOK)], ['skin', 'Skin vs water', 0, 1.5, 0.01, each(LOOK)],
      ['sheen', 'Skin sheen', 0, 0.5, 0.001, each(LOOK)], ['rim', 'Jaw rim', 0, 0.4, 0.001, each(LOOK)],
      ['toothBase', 'Teeth in the dark', 0, 0.3, 0.001, LOOK], ['glint', 'Tooth glint', 0, 6, 0.01, each(LOOK)],
      ['gain', 'Lure brightness', 0, 4, 0.01, each(LIGHT)], ['lightGain', 'Lure light', 0, 5, 0.01, LIGHT], ['lightSpread', 'Lure light spread', 1, 20, 0.1, LIGHT],
      ['lureTooth', 'Lure lights teeth', 0, 6, 0.01, each(LIGHT)], ['reachScale', 'Lure light reach', 0.2, 4, 0.01, LIGHT],
      ['toothLight', 'Teeth catch other glows', 0, 4, 0.01, LIGHT],
      ['speed', 'Speed', 0.25, 6, 0.01, each(MOTION)], ['chance', 'Shows per 5 s roll', 0, 1, 0.01, POPULATION],
    ],
    actions: [['summon', 'Summon one'], ['peek', 'One in view now']],
  },
  {
    id: 'siphonophores', name: 'Giant siphonophores', band: siphonophores.BAND, create: siphonophores.create,
    knobs: [
      ['gain', 'Brightness', 0, 4, 0.01], ['lightGain', 'Light gain', 0, 2, 0.01], ['lightSpread', 'Light spread', 1, 8, 0.1],
      ['bodyLight', 'Body lit by glows', 0, 4, 0.01], ['speed', 'Swim speed', 0, 4, 0.01], ['sway', 'Sway', 0, 6, 0.01],
      ['pulseRate', 'Light cascades', 0, 4, 0.01], ['coilEvery', 'Coils about every (s)', 10, 300, 1], ['coilHold', 'Coil holds (s)', 3, 90, 0.5],
    ],
    actions: [['summon', 'Summon one'], ['coil', 'Coil']],
  },
];

const HUNTERS_FIRST = ['siphonophores'];
const STIRRED_LAST = ['blooms'];

/* frame: { depth (m at the screen's center), viewM (m the view spans top to bottom), viewW, viewH (CSS px),
   pointer: { x, y (CSS px), active } }. Add cast.lightGroup to the light buffer's scene. */
export function createCast({ seed = 1, quality = 'high', lightBuffer = null, renderer = null, only = null } = {}) {
  const group = new THREE.Group(), lightGroup = new THREE.Group();
  group.name = 'osminok-critters';
  const shared = createShared();
  const members = {}, off = new Set();
  for (const S of SPECIES) {
    if (only && !only.includes(S.id)) continue;
    const m = S.create({ seed: seedFor(seed, S.id), quality, lightBuffer, renderer, shared });
    members[S.id] = m;
    group.add(m.group);
    lightGroup.add(m.lightGroup);
  }
  // Hunters fill shared.avoid before the glows read it, and blooms read shared.stirrers after all others wrote it
  const rank = (id) => (HUNTERS_FIRST.includes(id) ? 0 : STIRRED_LAST.includes(id) ? 2 : 1);
  const order = Object.keys(members).sort((a, b) => rank(a) - rank(b));
  return {
    group, lightGroup, shared, members,
    setQuality(q) { for (const m of Object.values(members)) m.setDensity(densityOf(q)); },
    setEnabled(id, on) {
      const m = members[id];
      if (!m) return;
      if (on) off.delete(id); else off.add(id);
      m.group.visible = m.lightGroup.visible = on;
    },
    update(dt, camera, frame) {
      resetShared(shared);
      for (const id of order) if (!off.has(id)) members[id].update(dt, camera, frame);
    },
    /* Builds every compute pipeline the cast dispatches; no critter state changes */
    async compile(renderer) { await Promise.all(Object.values(members).map((m) => m.compile?.(renderer))); },
    stats() { return Object.fromEntries(Object.entries(members).map(([k, m]) => [k, m.stats()])); },
    dispose() {
      for (const m of Object.values(members)) m.dispose();
      group.clear();
      lightGroup.clear();
    },
  };
}
