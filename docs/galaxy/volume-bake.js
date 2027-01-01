import * as THREE from 'three';
import { createRng } from './rng.js';
import { buildPermutationTable, perlin3d } from './perlin.js';
import { STORES, volumeCacheKey, getEntry, putEntry } from './galaxy-cache.js';

const VOLUME_SEED = 31337;
const RESOLUTION = 128;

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
