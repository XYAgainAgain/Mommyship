import * as THREE from 'three/webgpu';
import { ICE_DEFAULTS } from './defaults.js';
import { bakeIceData, makeTerrain, generateLeads, traceDownhillPath, LAYER_NAMES, BAKE_VERSION } from './bake-core.js';

export { generateLeads, traceDownhillPath };

// Crisp bubbles sparkle into noise at a distance without mips; the blurred layers don't need them
const MIPPED = new Set(['inclusionTex', 'rockTex']);

function makeTileTexture(size, name) {
  const tex = new THREE.DataTexture(new Uint8Array(size * size * 4), size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  const wrap = name === 'thicknessTex' ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  tex.wrapS = wrap;
  tex.wrapT = wrap;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = MIPPED.has(name) ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  tex.generateMipmaps = MIPPED.has(name);
  // Seen at a grazing slant, the crisp layers blur to nothing without anisotropic filtering
  if (MIPPED.has(name)) tex.anisotropy = 4;
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

/* Bakes off the main thread: row bands on several workers, and a finisher that stamps, assembles, and packs.
   Falls back to a main-thread bake only when a worker can't start or load. cancel() resolves with null. */
function runBake(params) {
  let cancel = () => {};
  const promise = new Promise((resolve) => {
    const bands = Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 4) - 2));
    const workers = [];
    let settled = false;
    const finish = (layers) => {
      if (settled) return;
      settled = true;
      for (const w of workers) {
        w.onmessage = null;
        w.onerror = null;
        w.onmessageerror = null;
        w.terminate();
      }
      resolve(layers === undefined ? bakeIceData(params) : layers);
    };
    cancel = () => finish(null);
    const fail = (e) => {
      e?.preventDefault?.();
      finish(undefined);
    };
    try {
      for (let i = 0; i <= bands; i++) workers.push(new Worker(new URL('./bake-worker.js', import.meta.url), { type: 'module' }));
    } catch {
      finish(undefined);
      return;
    }
    const [finisher, ...rowWorkers] = workers;
    for (const w of workers) {
      w.onerror = fail;
      w.onmessageerror = fail;
    }
    finisher.onmessage = (e) => finish(e.data);
    finisher.postMessage({ job: 'finish', params, bands });
    rowWorkers.forEach((w, i) => {
      w.onmessage = ({ data }) => finisher.postMessage(data, Object.values(data.planes).map((a) => a.buffer));
      const y0 = Math.round((i * params.size) / bands);
      const y1 = Math.round(((i + 1) * params.size) / bands);
      w.postMessage({ job: 'rows', params, y0, y1 });
    });
  });
  return { promise, cancel: () => cancel() };
}

/* One cached bake in IndexedDB, so a reload skips the workers. Every failure (private mode, quota) reads as a miss. */
const CACHE = { db: 'osminok-ice', store: 'bakes' };
function openCache() {
  return new Promise((resolve) => {
    let settled = false;
    const settle = (db) => {
      // A connection that opens after the timeout has no caller, so close it or it blocks later upgrades
      if (settled) { db?.close(); return; }
      settled = true;
      clearTimeout(timer);
      resolve(db);
    };
    // A stalled open (another tab mid-upgrade, a stuck profile) must not hold the scene back
    const timer = setTimeout(() => settle(null), 1000);
    try {
      const req = indexedDB.open(CACHE.db, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(CACHE.store);
      req.onsuccess = () => settle(req.result);
      req.onerror = () => settle(null);
      req.onblocked = () => settle(null);
    } catch {
      settle(null);
    }
  });
}
const cacheKey = ({ seed, size, leads }) => `v${BAKE_VERSION}:${seed}:${size}:${JSON.stringify(leads)}`;

async function readCache(key) {
  const db = await openCache();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const req = db.transaction(CACHE.store).objectStore(CACHE.store).get(key);
      req.onsuccess = () => resolve(LAYER_NAMES.every((n) => req.result?.[n] instanceof Uint8Array) ? req.result : null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  }).finally(() => db.close());
}

// Keeps only the newest bake: each is 8 MB at desktop size
async function writeCache(key, layers) {
  const db = await openCache();
  if (!db) return;
  try {
    const store = db.transaction(CACHE.store, 'readwrite').objectStore(CACHE.store);
    store.clear();
    store.put(layers, key);
    store.transaction.oncomplete = () => db.close();
    store.transaction.onerror = () => db.close();
  } catch {
    db.close();
  }
}

/* The cached bake when there is one, else the worker bake, which then fills the cache */
function cachedBake(params) {
  let bake = null;
  let cancelled = false;
  const key = cacheKey(params);
  const promise = readCache(key).then((hit) => {
    if (cancelled) return null;
    if (hit) return hit;
    bake = runBake(params);
    return bake.promise.then((layers) => {
      if (layers && !cancelled) setTimeout(() => writeCache(key, layers), 0);
      return layers;
    });
  });
  return {
    promise,
    cancel() {
      cancelled = true;
      bake?.cancel();
    },
  };
}

/* Static ice textures (RGBA8) plus deterministic ceiling and seabed functions. The textures stay
   blank until `ready` resolves (true once filled, false if disposed first). */
export function bakeIceTextures({ seed = ICE_DEFAULTS.seed, size = 256, leads = null, floorDepth = ICE_DEFAULTS.floorDepth } = {}) {
  const resolvedLeads = leads || generateLeads(seed);
  const { ceilingHeightAt, floorHeightAt, floorFlowAt, floorVertexAt, floorPools } = makeTerrain({ seed, leads: resolvedLeads, floorDepth });
  const textures = Object.fromEntries(LAYER_NAMES.map((name) => [name, makeTileTexture(size, name)]));

  let disposed = false;
  const bake = cachedBake({ seed, size, leads: resolvedLeads, floorDepth });
  const ready = bake.promise.then((layers) => {
    if (disposed || !layers) return false;
    for (const name of LAYER_NAMES) {
      textures[name].image.data = layers[name];
      textures[name].needsUpdate = true;
    }
    return true;
  });

  return {
    leads: resolvedLeads,
    ...textures,
    ceilingHeightAt,
    floorHeightAt,
    floorFlowAt,
    floorVertexAt,
    floorPools,
    ready,
    cancel: () => bake.cancel(),
    dispose() {
      disposed = true;
      bake.cancel();
      for (const name of LAYER_NAMES) textures[name].dispose();
    },
  };
}
