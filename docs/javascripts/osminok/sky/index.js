import * as THREE from 'three/webgpu';
import { uViewM, uAspect, uTextDist, WATER, SKYLIGHT, CURRENT, PERIOD, lightningColor, swatch } from '../core/index.js';
import { SHAFTS } from '../water/shafts.js';
import { createSkyUniforms, bakeCloudNoise } from './common.js';
import { createWaves } from './waves.js';
import { createLine } from './line.js';
import { createClouds } from './clouds.js';
import { createSea } from './sea.js';
import { createChop } from './chop.js';
import { createStormClock, hash } from './storm.js';
import {
  createBackground, stormBackdrop, createFarQuad, createWaterQuad, createCausticQuad, placeBand, lineAt, FAR, GOD_RAYS_TO, RAYS_TO, AURORA_MIN, SURFACE_HANG,
} from './surface.js';
import { createBolts, SEA_GLOW } from './bolts.js';
import { createRain } from './rain.js';
import { createSpray, createSeaSpray, createPlunge } from './spray.js';
import { createBeacon, BEACON_ISLANDS } from './island.js';

/* Density per engine tier (quality.js names); 'desktop' and 'phone' alias high and low. `channels` and `lights`
   size the strike pools, `cols` × `rows` the sea mesh; CLOUD_TIERS sizes the cloud march. `plain` drops the towers. */
export const SKY_TIERS = {
  high: { noise: 256, rain: 7000, splash: 700, spray: 2600, seaSpray: 3200, plunge: 900, channels: 5, lights: 6, cols: 256, rows: 384, trains: 8 },
  medium: { noise: 256, rain: 4500, splash: 520, spray: 1600, seaSpray: 2200, plunge: 650, channels: 4, lights: 4, cols: 192, rows: 288, trains: 8 },
  low: { noise: 128, rain: 2600, splash: 340, spray: 900, seaSpray: 1000, plunge: 420, channels: 3, lights: 3, cols: 128, rows: 192, trains: 4 },
  min: { noise: 128, rain: 1400, splash: 220, spray: 480, seaSpray: 500, plunge: 260, channels: 3, lights: 2, cols: 96, rows: 144, trains: 4, plain: true },
};
const ALIAS = { desktop: 'high', phone: 'low' };

export const SKY_DEFAULTS = {
  seed: 1, storm: 0.9, rate: 550, boltRate: 180, crawlOdds: 0.3, wind: 72, cover: 0.9,
  coverWander: true, coverMin: 0.69, coverMax: 0.99, aurora: 'on', hazeStrength: 0.9, hazeStart: 0,
  height: 65, period: 14, pace: 8, paceRogue: 5, chop: 1, ripple: 1, rogue: 1.15, rain: 0.8, spindrift: 1.2, stormLight: 0.35,
  silver: 1.15, godRays: 1.69, fft: true, chopSize: 1.4, chopSharp: 0.5, foamFade: 0.5, bend: 28,
};

/* [lo, hi] of each value the storm intensity drives, reached at the intensity's own min and max. `storm` is that
   range, which the intensity wanders; `window` follows the wave slope over the camera instead. */
export const SKY_DRIVE = {
  storm: [0.8, 1], wind: [45, 100], rate: [100, 1000], boltRate: [60, 300], rain: [0.6, 1], stormLight: [0.25, 0.5],
  height: [50, 80], period: [10, 18], window: [0, 1], foamBias: [0.86, 0.96],
};
const G = 9.81;
// Kit values the live skies take over, kept from before the first one: a tier change builds the new sky first
const held = { skies: 0, surge: [0, 0], handoff: 0, level: 0.3 };
// The intensity's wander as (amplitude, period s, seeded phase multiple) sines around 0.5
const WANDER = [[0.25, 53, 1], [0.15, 89, 2.3], [0.1, 31, 4.1]];
const wanderAt = (t, q) => WANDER.reduce((w, [a, T, m]) => w + a * Math.sin((TAU_JS * t) / T + m * q), 0.5);
/* ∫ wanderAt dt */
const wanderSum = (t, q) => WANDER.reduce((w, [a, T, m]) => w - ((a * T) / TAU_JS) * Math.cos((TAU_JS * t) / T + m * q), 0.5 * t);

const AURORA_ODDS = 0.3;
const CEILING_MAX = 170; // m; below this the underside is lost in haze
const CEILING_FADE = 50; // m over which it fades out before then
const softCap = (x, cap) => cap * (1 - Math.exp(-x / cap));
const BASE_TINT = swatch(0xd4e6ff);
const TAU_JS = Math.PI * 2;
const HOLD_FLASH = 1.5;

const uni = (x) => ({ get: () => x.value, set: (v) => { x.value = v; } });
const prop = (o, k) => ({ get: () => o[k], set: (v) => { o[k] = v; } });
/* Insertion order is setKnobs' order: `cover` pins the cover, then `wander` may free it again, and `pins` comes
   last. A driven knob that is not pinned stays out of knobValues. */
const knobApi = (knobs) => ({
  knob: (key) => knobs[key],
  knobValues: () => Object.fromEntries(Object.entries(knobs).filter(([, a]) => !a.skip?.()).map(([k, a]) => [k, a.get()])),
  setKnobs(values) {
    for (const [k, a] of Object.entries(knobs)) if (k in values) a.set(values[k]);
  },
});

/* A value that follows a 0–1 signal from lo to hi until its knob is set, which pins it */
function driver([lo, hi], apply) {
  const d = { lo, hi, pinned: false, value: lo };
  d.knob = { get: () => d.value, set: (v) => { d.pinned = true; d.value = v; apply(v, true); }, skip: () => !d.pinned };
  // Moving an end hands the value back to its signal
  const end = (k) => ({ get: () => d[k], set: (v) => { d[k] = v; d.pinned = false; } });
  d.loKnob = end('lo');
  d.hiKnob = end('hi');
  d.follow = (s) => {
    if (d.pinned) return;
    d.value = d.lo + (d.hi - d.lo) * s;
    apply(d.value);
  };
  return d;
}

/* Writes a slow uniform only past `eps`, since each changed uniform is a GPU upload in every material reading it */
const coarse = (x, eps) => (v, exact) => { if (exact || Math.abs(v - x.value) >= eps) x.value = v; };

const driverKnobs = (drive) => Object.fromEntries(Object.entries(drive).flatMap(([k, d]) => [[k, d.knob], [`${k}Lo`, d.loKnob], [`${k}Hi`, d.hiKnob]]));
/* The pinned drivers' keys; setting it pins exactly those, so a saved set restores both values and pins */
const pinsKnob = (drive) => ({
  get: () => Object.keys(drive).filter((k) => drive[k].pinned),
  set: (keys) => { for (const [k, d] of Object.entries(drive)) d.pinned = keys.includes(k); },
});

/* Panel rows as [key, label, min, max, step] for sky.knob(key), shared by the sky lab and the dive's dev panel.
   `wander`, `flashes`, `flashLimit`, `fft`, `foamView`, `aurora` ('auto' | 'on' | 'off'), and `pins` are knobs with no row. */
const driven = (key, label, min, max, step) => [
  [key, label, min, max, step], [`${key}Lo`, `${label}, low`, min, max, step], [`${key}Hi`, `${label}, high`, min, max, step],
];
export const SKY_KNOBS = [
  {
    title: 'Storm',
    open: true,
    items: [
      ['storm', 'Intensity, pinned', 0, 1, 0.01],
      ['stormLo', 'Intensity min', 0, 1, 0.01],
      ['stormHi', 'Intensity max', 0, 1, 0.01],
      ...driven('wind', 'Wind (m/s)', 0, 120, 1),
      ...driven('rate', 'Flashes per minute', 0, 1500, 10),
      ...driven('boltRate', 'Bolts per minute', 0, 400, 5),
      ['crawl', 'Crawler share', 0, 0.5, 0.01],
      ['coverMin', 'Cover min', 0, 1, 0.01],
      ['coverMax', 'Cover max', 0, 1, 0.01],
      ['cover', 'Cloud cover, pinned', 0, 1, 0.01],
      ['haze', 'Haze', 0, 2, 0.01],
      ['hazeStart', 'Haze start (m)', 0, 2000, 10],
    ],
  },
  {
    title: 'Sea',
    open: false,
    items: [
      ...driven('height', 'Wave height, Hs (m)', 0, 90, 0.5),
      ...driven('period', 'Wave period (s)', 4, 20, 0.1),
      ['pace', 'Sea pace', 0.5, 10, 0.05],
      ['paceRogue', 'Sea pace under a rogue', 0.5, 10, 0.05],
      ['rogue', 'Rogue waves', 0, 2, 0.01],
      ['chop', 'Choppiness', 0, 1, 0.01],
      ['ripple', 'Ripples', 0, 1, 0.01],
      ['bend', 'Crest bend (m)', 0, 80, 1],
      ['chopSize', 'FFT chop height (% of Hs)', 0, 6, 0.1],
      ['chopSharp', 'FFT chop sharpness', 0, 1.5, 0.01],
      ...driven('foamBias', 'FFT foam bias', 0.5, 1.3, 0.01),
      ['foamFade', 'Foam fade (1/s of sea clock)', 0.05, 3, 0.01],
      ...driven('rain', 'Rain', 0, 1, 0.01),
      ['spindrift', 'Spindrift', 0, 1.5, 0.01],
    ],
  },
  {
    title: 'Underside',
    open: false,
    items: [
      ...driven('stormLight', 'Storm light', 0, 1.5, 0.01),
      ...driven('window', "Snell's window tilt", 0, 1, 0.01),
      ['silver', 'Silver', 0, 2, 0.01],
      ['rays', 'God rays', 0, 2, 0.01],
      ['caustics', 'Caustics', 0, 3, 0.01],
    ],
  },
];

/* The storm's light with nothing drawn: the lightning schedule, SKYLIGHT, and WATER.surface = WATER.base × the
   light. createSky runs one; a lab with no sky can run one alone, so its flashes match the dive's exactly. */
export function createSkyLight({ seed = SKY_DEFAULTS.seed, channels = 5, lights = 6, flashes = true, flashLimit = true } = {}) {
  const u = createSkyUniforms(channels + lights);
  for (const k of ['storm', 'wind', 'cover', 'rain', 'spindrift', 'hazeStrength', 'hazeStart']) u[k].value = SKY_DEFAULTS[k];
  const storm = createStormClock(seed, { limited: flashLimit, channels, lights });
  Object.assign(storm.opts, { rate: SKY_DEFAULTS.rate, boltRate: SKY_DEFAULTS.boltRate, crawlOdds: SKY_DEFAULTS.crawlOdds });
  const state = {
    seed,
    time: 0,
    steps: 0,
    aurora: SKY_DEFAULTS.aurora, // 'auto' follows the seed; 'on' | 'off'
    // While `coverWander` is on, the cover drifts between these over minutes and the gaps open and close
    coverWander: SKY_DEFAULTS.coverWander,
    coverMin: SKY_DEFAULTS.coverMin,
    coverMax: SKY_DEFAULTS.coverMax,
    auroraSeeded: hash(seed, 7, 77) < AURORA_ODDS,
    flashes,
    hold: false, // pins SKYLIGHT.flash on, for tuning what the strikes light
    stormLight: SKY_DEFAULTS.stormLight, // daylight that reaches the sea, before the storm and cover take theirs
    rate: SKY_DEFAULTS.rate,
    boltRate: SKY_DEFAULTS.boltRate,
    level: 1, // 0–1, where the intensity sits in its range
    strike: null,
    cloudSum: 0,
    lit: { bolts: 0, all: 0 },
  };
  state.drive = {
    storm: driver(SKY_DRIVE.storm, coarse(u.storm, 0.002)),
    wind: driver(SKY_DRIVE.wind, coarse(u.wind, 0.25)),
    rate: driver(SKY_DRIVE.rate, (v) => { state.rate = v; }),
    boltRate: driver(SKY_DRIVE.boltRate, (v) => { state.boltRate = v; }),
    rain: driver(SKY_DRIVE.rain, coarse(u.rain, 0.004)),
    stormLight: driver(SKY_DRIVE.stormLight, (v) => { state.stormLight = v; }),
  };
  const drive = state.drive;
  const boltCurve = { key: '', n: 0, phase: () => 0 };
  // Per pool slot, the first `channels` of them drawn as bolts: the storm's entry, its world x, and its sea glow
  const placed = Array.from({ length: channels + lights }, () => ({ e: null, x: 0, sea: 0 }));
  const mixed = new THREE.Color(), slotColor = new THREE.Color();
  const entries = Array(channels + lights).fill(null);
  const writeCover = coarse(u.cover, 0.002), writeStormLight = coarse(u.stormLight, 0.001), writeLevel = coarse(SKYLIGHT.level, 0.001);
  const levelWas = SKYLIGHT.level.value;

  const placeOf = (s, viewM, aspect, D) => {
    if (s.target) return [s.target.x - s.seaDx, -s.target.z];
    return [s.xFrac * (viewM / (2 * D)) * aspect * s.dist, s.dist];
  };

  /* `camX` (world m) places a held flash */
  function step(dt, camX = 0) {
    state.time += dt;
    const t = state.time;
    if (state.coverWander) {
      // Two slow beats with seeded phases, so the cover never settles into one rhythm
      const p = TAU_JS * hash(state.seed, 11, 111);
      const w = 0.5 + 0.3 * Math.sin((TAU_JS * t) / 170 + p) + 0.2 * Math.sin((TAU_JS * t) / 290 + 2.7 * p);
      writeCover(state.coverMin + (state.coverMax - state.coverMin) * w);
    }
    const q = TAU_JS * hash(state.seed, 13, 131);
    drive.storm.follow(wanderAt(t, q));
    const { lo, hi } = drive.storm;
    state.level = hi - lo > 1e-6 ? Math.min(1, Math.max(0, (drive.storm.value - lo) / (hi - lo))) : 1;
    for (const k of ['wind', 'rate', 'boltRate', 'rain', 'stormLight']) drive[k].follow(state.level);

    const wantAurora = state.aurora === 'on' || (state.aurora === 'auto' && state.auroraSeeded) ? 1 : 0;
    // Fades over a few seconds; snaps on the first step and on a frozen clock, and lands exactly
    const eased = u.aurora.value + (wantAurora - u.aurora.value) * (1 - Math.exp(-0.6 * Math.max(dt, 0)));
    u.aurora.value = state.steps === 0 || dt === 0 || Math.abs(wantAurora - eased) < AURORA_MIN ? wantAurora : eased;
    state.steps++;

    // The schedules run on fixed slot grids, since a rate change renumbers the slots. Flashes thin by hash; bolts
    // keep the slots where a count curve, a pure function of time, crosses a whole number, so they stay evenly spaced.
    const ceil = (d) => Math.max(d.lo, d.hi, d.value);
    const B = drive.boltRate, S = drive.storm;
    const follows = !B.pinned && !S.pinned && S.hi - S.lo > 1e-6;
    const flat = B.pinned ? B.value : B.lo + (B.hi - B.lo) * state.level;
    const key = follows ? `w|${B.lo}|${B.hi}|${q}` : `c|${flat}`;
    if (key !== boltCurve.key) {
      const F = follows ? (x) => (B.lo * x + (B.hi - B.lo) * wanderSum(x, q)) / 60 : (x) => (flat * x) / 60;
      const at = boltCurve.phase(t), F0 = F(t);
      boltCurve.phase = (x) => at + F(x) - F0;
      boltCurve.key = key;
      boltCurve.n++;
    }
    Object.assign(storm.opts, {
      intensity: Math.round(u.storm.value * 20) / 20, rate: ceil(drive.rate), keep: state.rate / Math.max(ceil(drive.rate), 1e-6),
      boltRate: 4 * ceil(B), boltPhase: boltCurve.phase, boltKey: boltCurve.n,
    });
    storm.enabled = state.flashes;
    const o = storm.step(t);
    const viewM = uViewM.value, aspect = uAspect.value, D = uTextDist.value;
    let sum = 0, cloudSum = 0, channel = 0, best = null, bestW = 0, seaBest = 0, bolting = 0, lit = 0;
    mixed.setRGB(0, 0, 0);
    for (let i = 0; i < channels; i++) entries[i] = o.channels[i];
    for (let i = 0; i < lights; i++) entries[channels + i] = o.lights[i];
    entries.forEach((e, i) => {
      const L = u.lights[i], P = placed[i];
      P.e = e;
      if (!e) {
        L.a.value.w = 0;
        L.b.value.z = 0;
        return;
      }
      const s = e.strike;
      const [x, dist] = placeOf(s, viewM, aspect, D);
      const hx = s.kind === 'crawl' ? x + s.dir * s.len * (Math.min(e.reveal, 1) * 0.9 - 0.45) : x;
      const glow = e.broad + e.channel * 0.6;
      const sea = s.kind === 'bolt' && !s.target && e.reveal >= 1 ? e.broad * 0.8 + e.channel * 0.6 : 0;
      P.x = x;
      P.sea = sea;
      L.a.value.set(hx, s.kind === 'bolt' ? s.y * 1.02 : s.y, -dist, glow);
      L.b.value.set(s.radius, x + s.seaDx, sea, 0);
      lightningColor(s.tint ?? 0.25, L.c.value);
      const w = Math.min(1.2, Math.max(0.3, 1600 / dist)) * (s.kind === 'cloud' ? 0.6 : 1);
      sum += glow * w;
      mixed.add(slotColor.copy(L.c.value).multiplyScalar(glow * w));
      if (s.kind === 'cloud') cloudSum += e.broad;
      channel = Math.max(channel, e.channel);
      if (glow * w > bestW) { bestW = glow * w; best = e; u.strike.value.set(hx, L.a.value.y, -dist); }
      if (sea > seaBest) { seaBest = sea; u.seaHit.value.set(x + s.seaDx, 0, -dist, sea); }
      if (s.kind === 'bolt' && e.channel > 0 && e.reveal >= 1) bolting++;
      if (glow > 0.01) lit++;
    });
    if (seaBest === 0) u.seaHit.value.w = 0;
    // The lit strikes' colors weighted by their light, max channel 1; white when none is lit
    const peak = Math.max(mixed.r, mixed.g, mixed.b);
    if (peak > 1e-4) mixed.multiplyScalar(1 / peak);
    else mixed.setRGB(1, 1, 1);
    SKYLIGHT.flashColor.value.copy(mixed);
    u.flashTint.value.copy(peak > 1e-4 ? mixed : BASE_TINT);
    u.flash.value = softCap(sum * 0.35, 1);
    u.channel.value = channel;
    state.strike = best ? { strike: best.strike, age: best.age } : null;
    state.cloudSum = cloudSum;
    state.lit.bolts = bolting;
    state.lit.all = lit;

    // SKYLIGHT is the one source for light from above, and the water's surface light follows it
    const dim = Math.min(1, state.stormLight * (1 - 0.8 * u.storm.value * (0.4 + 0.6 * u.cover.value)));
    writeStormLight(dim);
    writeLevel(dim);
    SKYLIGHT.flash.value = state.hold ? HOLD_FLASH : 2 * u.flash.value;
    SKYLIGHT.flashX.value = state.hold ? camX : best ? u.strike.value.x : 0;
    // Through the cover's gaps and toward grey, so the shafts below carry only a tint of the curtains' color
    const sa = SKYLIGHT.aurora.value.copy(u.auroraLow.value).lerp(u.auroraHigh.value, 0.4);
    const grey = (sa.r + sa.g + sa.b) / 3;
    sa.lerp(slotColor.setRGB(grey, grey, grey), 0.35).multiplyScalar(0.08 * u.aurora.value * (0.3 + 0.7 * (1 - u.cover.value)));
    WATER.surface.value.copy(WATER.base.value).multiplyScalar(SKYLIGHT.level.value + 0.04 * SKYLIGHT.flash.value);
    u.ambient.value = 0.22 + dim * 1.1 + 0.45 * u.flash.value;
  }

  const knobs = {
    ...driverKnobs(drive),
    crawl: prop(storm.opts, 'crawlOdds'), coverMin: prop(state, 'coverMin'), coverMax: prop(state, 'coverMax'),
    cover: { get: () => u.cover.value, set: (v) => { state.coverWander = false; u.cover.value = v; } },
    wander: prop(state, 'coverWander'), flashes: prop(state, 'flashes'),
    flashLimit: { get: () => storm.limited, set: (v) => { storm.limited = v; } },
    aurora: prop(state, 'aurora'),
    pins: pinsKnob(drive),
  };

  return {
    uniforms: u,
    storm,
    state,
    placed,
    step,
    knobs,
    ...knobApi(knobs),
    reseed(s) {
      state.seed = s;
      state.auroraSeeded = hash(s, 7, 77) < AURORA_ODDS;
      storm.reseed(s);
    },
    /* `age` (s) starts the strike partway through, for still captures; `target` (world m) ends a bolt mid-air */
    strikeNow: (ground = true, age = 0, target = null) => storm.force(state.time - age, ground, target),
    /* Hands the kit back its undimmed surface light and a dark sky; `level` defaults to the one found at creation */
    restore(level = levelWas) {
      WATER.surface.value.copy(WATER.base.value);
      SKYLIGHT.level.value = level;
      SKYLIGHT.flash.value = 0;
      SKYLIGHT.flashX.value = 0;
      SKYLIGHT.flashColor.value.setRGB(1, 1, 1);
      SKYLIGHT.aurora.value.setRGB(0, 0, 0);
    },
  };
}

/* The 0 m set piece: megastorm, heaving surface, and the silvery underside for the first ~100 m. `background`
   replaces scene.backgroundNode; `underwater(depth)` (a vec4 for a depth node ≥ 0) paints it under the wave line. */
export function createSky({
  seed = SKY_DEFAULTS.seed, quality = 'high', lightBuffer = null, flashes = true, flashLimit = true, underwater = null,
} = {}) {
  const tierName = ALIAS[quality] ?? (SKY_TIERS[quality] ? quality : 'high');
  const tier = SKY_TIERS[tierName];
  const C = tier.channels;
  const light = createSkyLight({ seed, channels: C, lights: tier.lights, flashes, flashLimit });
  const { uniforms: u, storm, placed } = light;
  const waves = createWaves({ ...SKY_DEFAULTS, trains: tier.trains, seed });
  waves.step(0);
  waves.line = createLine(waves);
  const noise = bakeCloudNoise(seed, tier.noise);
  const clouds = createClouds(u, tierName);
  clouds.reseed(seed);
  let backdropFn = stormBackdrop(u);

  const group = new THREE.Group();
  group.name = 'osminok-sky';
  const lightGroup = new THREE.Group();
  lightGroup.name = 'osminok-sky-lights';

  const far = createFarQuad(u, waves, noise, clouds, () => backdropFn, { rich: !tier.plain });
  const sea = createSea(u, waves, { clouds, backdrop: () => backdropFn, lineAt: () => lineAt(waves), noise, cols: tier.cols, rows: tier.rows, channels: C, underwater });
  const water = createWaterQuad(u, waves, noise, { channels: C });
  const caustics = createCausticQuad(u, waves);
  const bolts = createBolts(u, waves, C);
  const rain = createRain(u, waves, { count: tier.rain, splashes: tier.splash, seed });
  const spray = createSpray(u, waves, { count: tier.spray, seed, lightBuffer });
  const seaSpray = createSeaSpray(u, waves, { count: tier.seaSpray, seed, lightBuffer });
  const plunge = createPlunge(u, waves, { count: tier.plunge, seed, lightBuffer });
  const beacon = createBeacon(u, waves, seed);
  group.add(sea.mesh, far, water, bolts.mesh, rain.mesh, rain.splashMesh, spray.mesh, seaSpray.mesh, plunge.mesh, beacon.group);
  lightGroup.add(caustics, bolts.lightMesh, bolts.seaGlow);

  const state = Object.assign(light.state, {
    tier: tierName,
    lastDepth: null,
    lastRel: null, // m the camera sat below the line last frame
    skyOnScreen: true,
    // False once the view is past everything the sky draws, so the line buffer stops
    near: true,
    plungeArmed: true,
    plungeAt: -Infinity,
    island: BEACON_ISLANDS[Math.floor(hash(seed, 3, 33) * BEACON_ISLANDS.length)],
  });

  const background = createBackground(u, waves, underwater);
  const drift = new Float64Array(8);
  const W = waves.uniforms;
  for (const k of ['silver', 'godRays']) u[k].value = SKY_DEFAULTS[k];
  Object.assign(state, { pace: SKY_DEFAULTS.pace, paceRogue: SKY_DEFAULTS.paceRogue, sidechain: 0, tilt: 0.5 });
  const drive = state.drive;
  drive.height = driver(SKY_DRIVE.height, coarse(W.height, 0.25));
  drive.period = driver(SKY_DRIVE.period, coarse(W.period, 0.02));
  drive.window = driver(SKY_DRIVE.window, (v) => { u.window.value = v; });
  drive.foamBias = driver(SKY_DRIVE.foamBias, (v) => { state.foamBias = v; });
  W.bend.value = SKY_DEFAULTS.bend;
  // The FFT chop, built by fitChop on the first WebGPU render or compile while `state.fft` is on; WebGL2 keeps the analytic sea
  let chop = null;
  Object.assign(state, { seaClock: 0, fft: SKY_DEFAULTS.fft, chopSize: SKY_DEFAULTS.chopSize, chopSharp: SKY_DEFAULTS.chopSharp, foamFade: SKY_DEFAULTS.foamFade, foamBias: 1 });
  if (held.skies++ === 0) Object.assign(held, { surge: [CURRENT.surgeHz.value, CURRENT.surgeLen.value], handoff: SHAFTS.handoff.value, level: SKYLIGHT.level.value });
  // The kit's surge runs at the period range's middle as a deep-water swell, set only when that range moves:
  // a live retune would jump its phase
  let surgeT = 0;
  const surgeTie = () => {
    const T = (drive.period.lo + drive.period.hi) / 2;
    if (T === surgeT) return;
    surgeT = T;
    CURRENT.surgeHz.value = 1 / T;
    CURRENT.surgeLen.value = (G * T * T) / TAU_JS;
    W.lengthPeriod.value = T;
  };
  // The sky's slanted rays own the water down to RAYS_TO, and the water's shafts take over below
  SHAFTS.handoff.value = RAYS_TO;

  let writeAmp = null;
  function syncChop() {
    // Far above the spectrum's peak, wind enters only through JONSWAP's α ∝ U^0.44 at a fixed fetch
    const c = chop.uniforms;
    writeAmp((state.chopSize / 100) * W.height.value * (u.wind.value / 72.5) ** 0.44);
    c.lambda.value = state.chopSharp;
    c.bias.value = state.foamBias;
    c.decay.value = state.foamFade;
  }

  /* Reseeds the storm, clouds, beacon, and aurora; rain and spray keep their layout */
  function setSeed(s) {
    const fresh = bakeCloudNoise(s, tier.noise);
    noise.image.data.set(fresh.image.data);
    noise.needsUpdate = true;
    fresh.dispose();
    light.reseed(s);
    state.island = BEACON_ISLANDS[Math.floor(hash(s, 3, 33) * BEACON_ISLANDS.length)];
    beacon.reseed(s);
    clouds.reseed(s);
    waves.setSeed(s);
    chop?.reseed(s);
  }

  function setBackdrop(fn) {
    backdropFn = fn ?? stormBackdrop(u);
    far.material.needsUpdate = true;
    sea.mesh.material.needsUpdate = true;
  }

  /* Everything that moves on the CPU clock */
  function advance(dt) {
    surgeTie();
    // A rogue crossing the view slows the sea toward paceRogue, so it lingers
    const near = waves.rogueNear((uViewM.value * uAspect.value) / 2, uTextDist.value);
    // A backward setTime gives dt < 0, and exp() of it blows the pace up past where waves.js can place a rogue
    state.sidechain += (near - state.sidechain) * (1 - Math.exp(-Math.max(dt, 0) / 1.2));
    W.pace.value = state.pace + (Math.min(state.paceRogue, state.pace) - state.pace) * state.sidechain;
    waves.step(dt);
    state.seaClock += dt * W.pace.value;
    chop?.update(dt * W.pace.value);
    clouds.update(dt);
    const wind = u.wind.value;
    drift[0] = (drift[0] + (wind * 0.55 * dt) / 4200) % 1;
    drift[6] = (drift[6] + (wind * 0.12 * dt) / 55) % 1;
    drift[7] = (drift[7] + wind * 0.15 * 0.031 * dt) % 1;
    // Curtains race when the storm and cover are up and idle when they ease; 1 is the folds' 3 tiles per 64 s
    const race = 0.25 + 2.25 * (u.storm.value * u.cover.value) ** 2;
    drift[1] = (drift[1] + (race * 192 * dt) / PERIOD) % 64;
    drift[2] = (drift[2] + (race * 1792 * dt) / PERIOD) % 256;
    u.driftA.value.set(drift[0], drift[1], drift[2], 0);
    u.driftB.value.set(0, 0, drift[6], drift[7]);
  }

  function triggerPlunge() {
    state.plungeAt = state.time;
    plunge.uniforms.y.value = waves.heightAt(0, -uTextDist.value);
    plunge.start(state.time);
  }

  /* dt drives all motion; the engine's third argument (frame) is accepted and unused */
  function update(dt, camera) {
    // The drivers move first, so the waves configure on this frame's height and period
    light.step(dt, camera.position.x);
    for (const k of ['height', 'period', 'foamBias']) drive[k].follow(state.level);
    if (chop) syncChop();
    advance(dt);
    // The window swings with the slope of the cut straight over the camera, eased past the chop's flicker
    const slope = (waves.heightAt(camera.position.x + 1, -uTextDist.value) - waves.heightAt(camera.position.x - 1, -uTextDist.value)) / 2;
    state.tilt += (Math.min(1, Math.max(0, 0.5 + 1.6 * slope)) - state.tilt) * (1 - Math.exp(-Math.max(dt, 0) / 0.3));
    drive.window.follow(state.tilt);
    const t = state.time;
    const camY = camera.position.y;
    const viewM = uViewM.value, aspect = uAspect.value, D = uTextDist.value;
    const reach = waves.uniforms.reach.value;
    const top = camY + viewM / 2, bottom = camY - viewM / 2;
    const depth = -camY;
    state.skyOnScreen = top > -reach - 1;
    state.near = top > -Math.max(GOD_RAYS_TO, SURFACE_HANG) - reach - 20;
    u.skyOn.value = state.skyOnScreen ? 1 : 0;
    u.lineOn.value = state.near ? 1 : 0;

    bolts.mesh.visible = bolts.lightMesh.visible = state.skyOnScreen;
    bolts.seaGlow.visible = top > SEA_GLOW[0] && bottom < SEA_GLOW[1];
    if (state.skyOnScreen || bolts.seaGlow.visible) {
      for (let i = 0; i < C; i++) bolts.set(i, placed[i].e, placed[i].x, placed[i].sea);
      bolts.wash(softCap(state.cloudSum, 1) * 0.3, u.flashTint.value);
      bolts.flush();
    }

    // The underside fades in from one wave height above 0 m to one below it, so nothing jumps at the crossing
    const sink = Math.min(1, Math.max(0, (depth + reach) / (2 * Math.max(reach, 0.5))));
    u.ceiling.value = Math.min(1, Math.max(0, (CEILING_MAX - depth) / CEILING_FADE)) * sink * sink * (3 - 2 * sink);
    placeBand(far, FAR, top, Math.max(-reach - 1, bottom), camY, viewM, aspect, D);
    sea.update(viewM, aspect, D);
    sea.mesh.visible = state.skyOnScreen || u.ceiling.value > 0;
    placeBand(water, D, Math.min(reach + 1, top), Math.max(-(u.aurora.value > AURORA_MIN ? GOD_RAYS_TO : RAYS_TO), bottom), camY, viewM, aspect, D);
    placeBand(caustics, D, Math.min(reach + 1, top), Math.max(-100, bottom), camY, viewM, aspect, D);

    rain.update(dt, state.skyOnScreen, t);
    spray.mesh.visible = top > -reach - 2 && bottom < reach + 14;
    seaSpray.mesh.visible = state.skyOnScreen;
    beacon.update(t, camY, viewM, aspect, D);

    // Re-arms only well above the line and 0 m, so a trough or a passing wave never retriggers it
    const lineDepth = -waves.heightAt(0, -D);
    if (depth < Math.min(lineDepth, 0) - 3) state.plungeArmed = true;
    // The camera's height over the water changes sign: the camera sank, or a crest swept up past it. The line moves
    // tens of meters a second, so a test against this frame's line alone misses most slow crossings.
    const rel = depth - lineDepth;
    // A sky built under the water, as a tier change at depth does, starts disarmed
    if (state.lastRel === null && rel >= 0) state.plungeArmed = false;
    if (state.plungeArmed && state.lastRel !== null && state.lastRel < 0 && rel >= 0) {
      state.plungeArmed = false;
      triggerPlunge();
    }
    state.lastDepth = depth;
    state.lastRel = rel;
    plunge.update(t);
    if (!state.near) plunge.mesh.visible = false;
  }

  const { pins, ...lightKnobs } = light.knobs;
  const knobs = {
    ...lightKnobs,
    ...driverKnobs({ height: drive.height, period: drive.period, window: drive.window, foamBias: drive.foamBias }),
    foamView: { get: () => sea.foamView.value > 0, set: (v) => { sea.foamView.value = v ? 1 : 0; } },
    fft: prop(state, 'fft'), chopSize: prop(state, 'chopSize'), chopSharp: prop(state, 'chopSharp'), foamFade: prop(state, 'foamFade'), bend: uni(W.bend),
    haze: uni(u.hazeStrength), hazeStart: uni(u.hazeStart),
    pace: prop(state, 'pace'), paceRogue: prop(state, 'paceRogue'), rogue: uni(W.rogue), chop: uni(W.chop), ripple: uni(W.ripple),
    spindrift: uni(u.spindrift), silver: uni(u.silver), rays: uni(u.godRays), caustics: uni(u.caustics),
    pins,
  };

  function fitChop(renderer) {
    const want = state.fft && renderer.backend.isWebGPUBackend === true;
    if (want === (chop !== null)) return;
    chop?.dispose();
    chop = want ? createChop({ seed: state.seed }) : null;
    if (chop) {
      writeAmp = coarse(chop.uniforms.amp, 0.005);
      chop.setClock(state.seaClock);
      syncChop();
    }
    sea.build(chop);
  }

  let disposed = false;
  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const m of [far, water, caustics]) {
      m.geometry.dispose();
      m.material.dispose();
    }
    sea.dispose();
    clouds.dispose();
    waves.line.dispose();
    bolts.dispose();
    rain.dispose();
    spray.dispose();
    seaSpray.dispose();
    plunge.dispose();
    beacon.dispose();
    noise.dispose();
    chop?.dispose();
    chop = null;
    // Any other live sky writes the kit's light every frame, so only the last one hands it back
    if (--held.skies === 0) {
      light.restore(held.level);
      [CURRENT.surgeHz.value, CURRENT.surgeLen.value] = held.surge;
      SHAFTS.handoff.value = held.handoff;
    }
  }

  return {
    group,
    lightGroup,
    uniforms: u,
    waves: waves.uniforms,
    background,
    /* `(dir) => vec3` behind the clouds and aurora, for a ray scaled so z is −1; set null for the storm glow */
    get backdrop() { return backdropFn; },
    set backdrop(fn) { setBackdrop(fn); },
    state,
    storm,
    heightAt: waves.heightAt,
    setSeed,
    ...knobApi(knobs),
    strikeNow: light.strikeNow,
    aimAt: (fn) => storm.aimAt(fn),
    plunge: triggerPlunge,
    /* Jumps the clock, waves and clouds included; for still captures and rebuilds */
    setTime: (t) => {
      advance(t - state.time);
      state.time = t;
    },
    update,
    /* Draws the cut line and the clouds into their buffers; once a frame after update() and before the light buffer */
    render(renderer) {
      if (state.near) waves.line.render(renderer);
      if (state.skyOnScreen) clouds.render(renderer);
      fitChop(renderer);
      if (chop && sea.mesh.visible) chop.run(renderer);
    },
    /* Builds the line, cloud, and chop pipelines at any depth, drawing and dispatching nothing */
    compile(renderer) {
      fitChop(renderer);
      return Promise.all([waves.line.compile(renderer), clouds.compile(renderer), chop?.compile(renderer)]);
    },
    get chop() { return chop; },
    dispose,
  };
}
