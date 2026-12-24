/* Only the volume store is in use: planet and star atlases bake fresh every load */

const DB_NAME = 'galaxy-cache';
const DB_VERSION = 1;
export const CACHE_VERSION = 43;

const STORES = {
  PLANET: 'planet-atlas',
  STAR:   'star-atlas',
  VOLUME: 'volume-3d',
};

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of Object.values(STORES)) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
      }
    };
    req.onsuccess = () => resolve(req.result);
    /* Another tab on an older version blocks the upgrade forever */
    req.onblocked = () => {
      dbPromise = null;
      reject(new Error('Galaxy cache DB blocked by another tab'));
    };
    req.onerror = () => {
      console.warn('Galaxy cache DB failed to open:', req.error);
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

export function planetCacheKey(bodyId, params) {
  return fnv1a(JSON.stringify([
    CACHE_VERSION, bodyId, params.seed, params.mode, params.slopeness,
    params.oceanLevel, params.temperature, params.craterDensity, params.specular,
    params.baseColor1, params.baseColor2, params.baseColor3,
    params.atmosphereIntensity, params.atmosphereTint,
    params.bandCount, params.warpStrength, params.stormSize,
    params.crackScale, params.subsurfaceColor,
    params.emissiveIntensity, params.emissiveColor, params.bulbosity,
    params.roughness, params.metalness, params.crystalMetric,
    params.moistureOffset, params.biomeCount,
    params.terrainType, params.crackPattern,
  ]));
}

export function starCacheKey(bodyId, params) {
  return fnv1a(JSON.stringify([
    CACHE_VERSION, bodyId, params.lowTemp, params.highTemp,
    params.granScale, params.spotAmp, params.slopeness,
    params.emissive, params.radius,
  ]));
}

export function volumeCacheKey(seed, resolution, frequency, octaves, lacunarity, gain) {
  return fnv1a(JSON.stringify([
    CACHE_VERSION, seed, resolution, frequency, octaves, lacunarity, gain,
  ]));
}


export async function getEntry(storeName, key) {
  try {
    const db = await openDB();
    const store = db.transaction(storeName, 'readonly').objectStore(storeName);
    return new Promise((resolve) => {
      const req = store.get(key);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => resolve(null);
    });
  } catch { return null; }
}

export async function putEntry(storeName, key, data) {
  try {
    const db = await openDB();
    const tx = db.transaction(storeName, 'readwrite');
    const req = tx.objectStore(storeName).put(data, key);
    /* Quota failures land after the catch below is out of scope */
    req.onerror = () => console.warn('Galaxy cache put failed:', storeName, req.error);
    tx.onabort = () => console.warn('Galaxy cache write aborted:', storeName, tx.error);
    tx.onerror = () => console.warn('Galaxy cache transaction failed:', storeName, tx.error);
  } catch (e) {
    console.warn('Galaxy cache write failed:', e);
  }
}

export async function clearStore(storeName) {
  try {
    const db = await openDB();
    db.transaction(storeName, 'readwrite').objectStore(storeName).clear();
  } catch {}
}

export async function clearAll() {
  const db = await openDB();
  const names = Object.values(STORES);
  const tx = db.transaction(names, 'readwrite');
  for (const name of names) tx.objectStore(name).clear();
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error);
  });
}

/* Keys are content hashes, so a CACHE_VERSION bump strands every older entry */
try {
  const lsKey = 'mommyship-galaxy-cache-version';
  if (localStorage.getItem(lsKey) !== String(CACHE_VERSION)) {
    clearAll().then(
      () => { try { localStorage.setItem(lsKey, String(CACHE_VERSION)); } catch {} },
      e => console.warn('Galaxy cache prune failed, retrying next load:', e)
    );
  }
} catch {}

export function deleteDatabase() {
  dbPromise = null;
  indexedDB.deleteDatabase(DB_NAME);
}

export { STORES };
