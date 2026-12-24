import { DataTexture, HalfFloatType, LinearFilter, RGBAFormat } from 'three';
import { LAND_GAIN } from './tsl/surface/rocky-shape.tsl.js';
import { clampTerrain, CRATER_RANGES, TERRAIN_RANGES } from './planet-params.js';
import { cellHash, MAP_SIZE, noise } from './rivers.js';

export const TERRAIN_MODE = 8;
export const BARREN_MODE = 1;

export const isBaked = (mode) => mode === TERRAIN_MODE || mode === BARREN_MODE;
/* The far view draws only the baked layer, and turns with the close-up so landmarks line up */
export const hasLandmarks = (p) => isBaked(p?.mode);

const seaHeight = (p) => (p.oceanLevel * 2 - 1) * LAND_GAIN + p.seaLevel;

function mapTexture(data, size) {
  const texture = new DataTexture(data, size, size, RGBAFormat, HalfFloatType);
  texture.minFilter = texture.magFilter = LinearFilter;
  texture.needsUpdate = true;
  return texture;
}
export const NO_RIVERS = mapTexture(new Uint16Array(4), 1);

const MAX_MAPS = 4; // 32 MB each, in memory and again on the GPU
const riverMaps = new Map(); // { key, texture } by seed, least recently used first
const wanted = new Map(); // Seed → key, queued or building
let queue = Promise.resolve();
const RIVER_INPUTS = ['terrainSeed', 'ridges', 'featureScale', 'landScale', 'rangeStretch', 'rangeWidth', 'rangeHeight', 'gullies', 'mesa', 'rivers'];

const riverInputs = (p) => ({ sea: seaHeight(p), ...Object.fromEntries(RIVER_INPUTS.map(input => [input, p[input]])) });
const riverKey = (p) => JSON.stringify(riverInputs(p));

function riverMap(p) {
  if (!(p.rivers > 0) || p.mode !== TERRAIN_MODE) return null;
  const map = riverMaps.get(p.seed);
  return map?.key === riverKey(p) ? map : null;
}

function dropMap(seed) {
  riverMaps.get(seed)?.texture.dispose();
  riverMaps.delete(seed);
}
export function keepRivers(seeds) {
  for (const seed of [...riverMaps.keys()]) if (!seeds.has(seed)) dropMap(seed);
}

async function buildMap(terrain) {
  const worker = new Worker(new URL('./rivers.js', import.meta.url), { type: 'module' });
  try {
    return await new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) => resolve(data);
      worker.onerror = (e) => reject(e.error || new Error(e.message || 'River worker failed'));
      worker.postMessage(terrain);
    });
  } finally { worker.terminate(); }
}

/* redraw() finishes before the next map starts; eviction spares a map shown() on a close-up */
export function drawRivers(p, { redraw, shown }) {
  if (!(p.rivers > 0)) {
    wanted.delete(p.seed);
    dropMap(p.seed);
    return;
  }
  const key = riverKey(p);
  if (p.mode !== TERRAIN_MODE || riverMap(p) || wanted.get(p.seed) === key) return;
  wanted.set(p.seed, key);
  const current = () => wanted.get(p.seed) === key && riverKey(p) === key;
  queue = queue.then(async () => {
    if (!current()) return;
    const data = await buildMap(riverInputs(p));
    if (!current()) return;
    dropMap(p.seed);
    riverMaps.set(p.seed, { key, texture: mapTexture(data, MAP_SIZE) });
    for (const [seed, { texture }] of [...riverMaps]) if (riverMaps.size > MAX_MAPS && seed !== p.seed && !shown(texture)) dropMap(seed);
    await redraw();
  }).catch(e => console.warn('Rivers failed:', e)).finally(() => { if (wanted.get(p.seed) === key) wanted.delete(p.seed); });
}

export function setTerrainUniforms(p, seed, land, range, ground, climate, rivers) {
  const map = riverMap(p);
  rivers.value = map?.texture ?? NO_RIVERS;
  if (map) { riverMaps.delete(p.seed); riverMaps.set(p.seed, map); }
  if (!isBaked(p.mode)) return;
  seed.value = p.terrainSeed;
  if (p.mode === BARREN_MODE) {
    /* Lumpy bodies keep bowls at sizes that slump into flat floors on a round one */
    land.value.set(p.craters, p.sizeSpread, p.age, 0.045 + Math.min(1, p.lumps) * 0.2);
    range.value.set(p.darkPlains > 0 ? -0.042 + p.darkPlains * 0.046 : -9, p.rays, Math.min(1, p.lumps) * 0.4, Math.max(0, p.lumps - 1));
    ground.value.set(p.craterRelief, p.gouges, p.cracks, p.groundDetail);
    return;
  }
  land.value.set(p.ridges, p.featureScale, p.landScale, p.rangeStretch);
  range.value.set(p.rangeWidth, p.rangeHeight, p.gullies, p.mesa);
  ground.value.set(p.peakHeight, seaHeight(p), p.snowLine, p.groundDetail);
  climate.value.set(p.aridity, p.waterShade, map ? 1 : 0);
}

/* Unit-sphere ( x, y, z ) to radius, with a margin for craters; mirrors lumps and oddShape in craters.tsl.js */
export function bodyRadius({ terrainSeed, lumps, craterRelief }) {
  const vector = (layer) => { const h = cellHash(0, 0, 0, terrainSeed + layer); return [0, 10, 20].map((shift) => (h >>> shift & 1023) / 512 - 1); };
  const unit = (v) => v.map((c) => c / Math.hypot(...v)), mix = (lo, hi, k) => lo + (hi - lo) * k;
  const [a, b, c] = vector(42), [d, e, f] = vector(43), [kind, r1, r2] = vector(44).map((v) => v * 0.5 + 0.5);
  const [lx, ly, lz] = unit([a, b + 1e-3, c]), [ox, oy, oz] = unit([d + 1e-3, e * 0.25, f]);
  const amount = Math.min(1, lumps) * 0.4, odd = Math.max(0, lumps - 1);
  const shape = (t) => {
    if (kind < 0.36) { const y = (mix(0.42, 0.52, r2) + mix(0.06, 0.2, r1) * t) * Math.sqrt(t * t + 0.006); return y + Math.sqrt(y * y + 0.23); }
    if (kind < 0.68) { const across = mix(0.52, 0.66, r1) ** -2; return (1 + t * 0.14) / Math.sqrt(across + (mix(1.35, 1.55, r2) ** -2 - across) * t * t); }
    const gone = mix(0.32, 0.44, r2), bowl = (1 - t) / mix(0.42, 0.62, r1) * (gone + 0.07) - gone, plain = Math.max(0, t + 0.3) ** 2 * 0.12;
    const within = Math.max(0, Math.min(1, (plain - bowl) / 0.32 + 0.5));
    return 1 + mix(plain, bowl, within) - 0.16 * within * (1 - within);
  };
  return (x, y, z) => {
    const broad = noise(x * 1.1 + 0.37, y * 1.1 + 0.71, z * 1.1 + 0.13, terrainSeed + 40), dents = noise(x * 2.3 + 0.61, y * 2.3 + 0.17, z * 2.3 + 0.43, terrainSeed + 41);
    const lump = (broad * 1.1 + dents * 0.5 + ((x * lx + y * ly + z * lz) ** 2 - 0.33) * 0.4) * amount;
    return (1 + lump + craterRelief * 0.012) * (odd ? 1 + odd * (shape(x * ox + y * oy + z * oz) - 1) : 1);
  };
}

export const cloudShare = (p) => (p.mode === TERRAIN_MODE ? p.cloudShare : 1);
/* A peak that pierces the cloud shell cuts a hard edge in it */
export const cloudLift = (p) => (p.mode === TERRAIN_MODE ? 1 + p.peakHeight * 0.8 : 1);

const UNBAKED_KNOBS = ['groundDetail', 'cloudShare'];
const rangesOf = (p) => (p?.mode === BARREN_MODE ? CRATER_RANGES : TERRAIN_RANGES);
const REBAKE_DELAY = 250; // ms

/* params(id) is live, so writes to it stick */
export function createTerrainTweak({ worlds, params, apply, touch }) {
  let timer = 0, world = null;
  const stale = new Set();
  const flush = () => { const ids = [...stale]; stale.clear(); return apply(ids); };
  const tweak = {
    get worlds() { return worlds(); },
    get world() { return hasLandmarks(params(world)) ? world : world = worlds()[0]; },
    set world(id) { if (worlds().includes(id)) world = id; },
    get ranges() { return Object.fromEntries(Object.entries(rangesOf(params(tweak.world))).map(([key, [min, max]]) => [key, { min, max }])); }
  };
  for (const key of Object.keys({ ...TERRAIN_RANGES, ...CRATER_RANGES })) {
    Object.defineProperty(tweak, key, {
      enumerable: true,
      get: () => params(tweak.world)?.[key],
      set(v) {
        const id = tweak.world, p = params(id);
        if (!p || !(key in rangesOf(p)) || !Number.isFinite(+v)) return;
        p[key] = clampTerrain(key, +v);
        touch(id);
        if (UNBAKED_KNOBS.includes(key)) return;
        stale.add(id);
        clearTimeout(timer);
        timer = setTimeout(flush, REBAKE_DELAY);
      }
    });
  }
  return tweak;
}
