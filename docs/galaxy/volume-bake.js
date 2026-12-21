import * as THREE from 'three';
import { createRng } from './rng.js';
import { STORES, volumeCacheKey, getEntry, putEntry } from './galaxy-cache.js';

const VOLUME_SEED = 31337;
const RESOLUTION = 128;

function fade(t) { return t * t * t * (t * (t * 6 - 15) + 10); }
function lerp(a, b, t) { return a + t * (b - a); }

function grad3d(hash, x, y, z) {
  const h = hash & 15;
  const u = h < 8 ? x : y;
  const v = h < 4 ? y : (h === 12 || h === 14 ? x : z);
  return ((h & 1) ? -u : u) + ((h & 2) ? -v : v);
}

export function buildPermutationTable(rng) {
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p[i] = i;
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rng.next() * (i + 1));
    [p[i], p[j]] = [p[j], p[i]];
  }
  const perm = new Uint8Array(512);
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
  return perm;
}

function latticeIndex(value, period) {
  const index = Math.floor(value);
  return period === 256 ? index & 255 : ((index % period) + period) % period;
}

export function perlin3d(x, y, z, perm, period = 256) {
  const X = latticeIndex(x, period);
  const Y = latticeIndex(y, period);
  const Z = latticeIndex(z, period);
  const nextX = X + 1 === period ? 0 : X + 1;
  const nextY = Y + 1 === period ? 0 : Y + 1;
  const nextZ = Z + 1 === period ? 0 : Z + 1;
  const xf = x - Math.floor(x);
  const yf = y - Math.floor(y);
  const zf = z - Math.floor(z);
  const u = fade(xf), v = fade(yf), w = fade(zf);

  const AA = perm[perm[X] + Y];
  const AB = perm[perm[X] + nextY];
  const BA = perm[perm[nextX] + Y];
  const BB = perm[perm[nextX] + nextY];

  return lerp(
    lerp(
      lerp(grad3d(perm[AA + Z], xf,     yf,     zf),
           grad3d(perm[BA + Z], xf - 1, yf,     zf), u),
      lerp(grad3d(perm[AB + Z], xf,     yf - 1, zf),
           grad3d(perm[BB + Z], xf - 1, yf - 1, zf), u), v),
    lerp(
      lerp(grad3d(perm[AA + nextZ], xf,     yf,     zf - 1),
           grad3d(perm[BA + nextZ], xf - 1, yf,     zf - 1), u),
      lerp(grad3d(perm[AB + nextZ], xf,     yf - 1, zf - 1),
           grad3d(perm[BB + nextZ], xf - 1, yf - 1, zf - 1), u), v), w);
}

function fbm3d(x, y, z, perm, octaves, lacunarity, gain, tileFrequency) {
  let value = 0, amplitude = 1, frequency = 1, maxVal = 0;
  for (let i = 0; i < octaves; i++) {
    const period = tileFrequency ? tileFrequency * frequency : 256;
    value += amplitude * perlin3d(x * frequency, y * frequency, z * frequency, perm, period);
    maxVal += amplitude;
    amplitude *= gain;
    frequency *= lacunarity;
  }
  return value / maxVal;
}

function computeVolumeData(seed, res, frequency, octaves, lacunarity, gain, tileFrequency) {
  const rng = createRng(seed);
  const perm = buildPermutationTable(rng);
  const data = new Uint8Array(res * res * res);

  for (let z = 0; z < res; z++) {
    for (let y = 0; y < res; y++) {
      for (let x = 0; x < res; x++) {
        const nx = (x / res) * frequency;
        const ny = (y / res) * frequency;
        const nz = (z / res) * frequency;
        const val = fbm3d(nx, ny, nz, perm, octaves, lacunarity, gain, tileFrequency) * 0.5 + 0.5;
        data[z * res * res + y * res + x] = Math.floor(Math.max(0, Math.min(1, val)) * 255);
      }
    }
  }
  return data;
}

function dataToTexture(data, res) {
  const texture = new THREE.Data3DTexture(data, res, res, res);
  texture.format = THREE.RedFormat;
  texture.type = THREE.UnsignedByteType;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.wrapR = THREE.RepeatWrapping;
  texture.needsUpdate = true;
  return texture;
}

/* Bake seeded 3D FBM noise, checking IndexedDB cache first */
export async function bakeVolumeTexture(opts = {}) {
  const seed       = opts.seed ?? VOLUME_SEED;
  const res        = opts.resolution ?? RESOLUTION;
  const frequency  = opts.frequency ?? 4.0;
  const octaves    = opts.octaves ?? 5;
  const lacunarity = opts.lacunarity ?? 2.0;
  const gain       = opts.gain ?? 0.5;

  if (opts.tileable) {
    let octaveFrequency = 1;
    for (let octave = 0; octave < octaves; octave++) {
      const period = frequency * octaveFrequency;
      if (!Number.isInteger(period) || period < 1 || period > 256) {
        throw new RangeError('Tileable noise requires integer octave periods between 1 and 256');
      }
      octaveFrequency *= lacunarity;
    }
  }
  const cacheKey = volumeCacheKey(seed, res, frequency, octaves, lacunarity, gain);
  const key = opts.tileable ? 'periodic-v1:' + cacheKey : cacheKey;
  const cached = await getEntry(STORES.VOLUME, key);

  if (cached) {
    console.log('Volume texture: from cache');
    return dataToTexture(cached, res);
  }

  const data = computeVolumeData(seed, res, frequency, octaves, lacunarity, gain, opts.tileable ? frequency : 0);
  putEntry(STORES.VOLUME, key, data);

  return dataToTexture(data, res);
}
