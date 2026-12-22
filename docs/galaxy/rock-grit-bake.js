/* Toroidally tileable basalt and regolith texture baker (pure JS). */

import { createRng } from './rock-field.js';

const wrapIdx = (i, n) => ((i % n) + n) % n;

const smoothstep01 = (t) => t * t * (3 - 2 * t);

const clampedGauss = (rng) => {
  const g = rng.gauss();
  if (g > 3) return 1;
  if (g < -3) return -1;
  return g / 3;
};

function makePeriodicGrid(cells, rng) {
  const grid = new Float32Array(cells * cells);
  for (let i = 0; i < grid.length; i += 1) grid[i] = rng.next();
  return grid;
}

function samplePeriodicSmooth(grid, cells, u, v) {
  const fx = u * cells;
  const fy = v * cells;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const wx = smoothstep01(fx - x0);
  const wy = smoothstep01(fy - y0);
  const c0 = wrapIdx(x0, cells);
  const c1 = wrapIdx(x0 + 1, cells);
  const r0 = wrapIdx(y0, cells) * cells;
  const r1 = wrapIdx(y0 + 1, cells) * cells;
  const top = grid[r0 + c0] + (grid[r0 + c1] - grid[r0 + c0]) * wx;
  const bot = grid[r1 + c0] + (grid[r1 + c1] - grid[r1 + c0]) * wx;
  return top + (bot - top) * wy;
}

function addDomainWarpedFbm(H, albedoBuf, aoBuf, size, rng) {
  const warpX8 = makePeriodicGrid(8, rng);
  const warpX16 = makePeriodicGrid(16, rng);
  const warpY8 = makePeriodicGrid(8, rng);
  const warpY16 = makePeriodicGrid(16, rng);

  const octCells = [8, 16, 32, 64, 128];
  const octWeights = [0.30, 0.22, 0.16, 0.11, 0.07];
  const octGrids = octCells.map((c) => makePeriodicGrid(c, rng));
  const invSize = 1 / size;

  for (let y = 0; y < size; y += 1) {
    const vBase = y * invSize;
    const rowBase = y * size;
    for (let x = 0; x < size; x += 1) {
      const uBase = x * invSize;
      const wx = ((samplePeriodicSmooth(warpX8, 8, uBase, vBase) - 0.5) * 1.3
        + (samplePeriodicSmooth(warpX16, 16, uBase, vBase) - 0.5) * 0.7);
      const wy = ((samplePeriodicSmooth(warpY8, 8, uBase, vBase) - 0.5) * 1.3
        + (samplePeriodicSmooth(warpY16, 16, uBase, vBase) - 0.5) * 0.7);
      const u = uBase + wx * 0.035;
      const v = vBase + wy * 0.035;

      const c0 = (samplePeriodicSmooth(octGrids[0], octCells[0], u, v) - 0.5) * octWeights[0];
      const c1 = (samplePeriodicSmooth(octGrids[1], octCells[1], u, v) - 0.5) * octWeights[1];
      const coarse = c0 + c1;
      const ledge = coarse + 0.14 * Math.sin(coarse * 10.0);

      let fine = 0;
      for (let o = 2; o < octCells.length; o += 1) {
        fine += (samplePeriodicSmooth(octGrids[o], octCells[o], u, v) - 0.5) * octWeights[o];
      }

      const h = ledge + fine;
      const i = rowBase + x;
      H[i] += h;
      albedoBuf[i] += Math.max(-0.07, Math.min(0.07, coarse * 0.36));
      if (h < 0) {
        aoBuf[i] *= Math.max(0.68, 1 + h * 0.85);
      }
    }
  }
}

function addMicroPits(H, aoBuf, size, rng, count = 240) {
  for (let p = 0; p < count; p += 1) {
    const cx = rng.next() * size;
    const cy = rng.next() * size;
    const r = 1.5 + rng.next() * 5.5;
    const ell = 0.75 + rng.next() * 0.5;
    const invEll = 1 / ell;
    const ang = rng.next() * Math.PI * 2;
    const cosA = Math.cos(ang);
    const sinA = Math.sin(ang);
    const invR = 1 / r;
    const major = r * Math.max(1, ell) * 1.35;
    const reach = Math.ceil(major);
    const ix0 = Math.floor(cx);
    const iy0 = Math.floor(cy);
    const depth = 0.11 * (r / 5);
    const rimGain = 0.028 * (r / 5);

    for (let oy = -reach; oy <= reach + 1; oy += 1) {
      const py = wrapIdx(iy0 + oy, size);
      const dy = iy0 + oy - cy;
      const rowBase = py * size;
      for (let ox = -reach; ox <= reach + 1; ox += 1) {
        const dx = ix0 + ox - cx;
        const lx = dx * cosA + dy * sinA;
        const ly = (-dx * sinA + dy * cosA) * invEll;
        const u = Math.sqrt(lx * lx + ly * ly) * invR;
        if (u >= 1.35) continue;
        const idx = rowBase + wrapIdx(ix0 + ox, size);
        if (u < 1) {
          const u2 = u * u;
          H[idx] += (u2 - 1) * depth;
          aoBuf[idx] *= 0.65 + 0.35 * u2;
        } else {
          H[idx] += Math.sin(((u - 1) / 0.35) * Math.PI) * rimGain;
        }
      }
    }
  }
}

function makeGaussGrid(side, rng) {
  const grid = new Float32Array(side * side);
  for (let i = 0; i < grid.length; i += 1) grid[i] = clampedGauss(rng);
  return grid;
}

function addGaussianGrit(H, albedoBuf, aoBuf, size, rng) {
  const qSide = Math.max(1, size >> 2);
  const hSide = Math.max(1, size >> 1);
  const grid4 = makeGaussGrid(qSide, rng);
  const grid2 = makeGaussGrid(hSide, rng);
  const scale4 = qSide / size;
  const scale2 = hSide / size;

  for (let y = 0; y < size; y += 1) {
    const fy4 = y * scale4;
    const y40 = Math.floor(fy4);
    const wy4 = fy4 - y40;
    const r40 = wrapIdx(y40, qSide) * qSide;
    const r41 = wrapIdx(y40 + 1, qSide) * qSide;

    const fy2 = y * scale2;
    const y20 = Math.floor(fy2);
    const wy2 = fy2 - y20;
    const r20 = wrapIdx(y20, hSide) * hSide;
    const r21 = wrapIdx(y20 + 1, hSide) * hSide;

    const outRow = y * size;
    for (let x = 0; x < size; x += 1) {
      const fx4 = x * scale4;
      const x40 = Math.floor(fx4);
      const wx4 = fx4 - x40;
      const c40 = wrapIdx(x40, qSide);
      const c41 = wrapIdx(x40 + 1, qSide);
      const t4 = grid4[r40 + c40] + (grid4[r40 + c41] - grid4[r40 + c40]) * wx4;
      const b4 = grid4[r41 + c40] + (grid4[r41 + c41] - grid4[r41 + c40]) * wx4;
      const g4 = t4 + (b4 - t4) * wy4;

      const fx2 = x * scale2;
      const x20 = Math.floor(fx2);
      const wx2 = fx2 - x20;
      const c20 = wrapIdx(x20, hSide);
      const c21 = wrapIdx(x20 + 1, hSide);
      const t2 = grid2[r20 + c20] + (grid2[r20 + c21] - grid2[r20 + c20]) * wx2;
      const b2 = grid2[r21 + c20] + (grid2[r21 + c21] - grid2[r21 + c20]) * wx2;
      const g2 = t2 + (b2 - t2) * wy2;

      const g1 = clampedGauss(rng);
      const idx = outRow + x;

      H[idx] += g4 * 0.16 + g2 * 0.14 + g1 * 0.09;
      albedoBuf[idx] += g4 * 0.09 + g2 * 0.11 + g1 * 0.15;
      if (g4 < -0.2) {
        aoBuf[idx] *= Math.max(0.72, 1 + g4 * 0.18);
      }
      if (g1 < -0.25) {
        aoBuf[idx] *= Math.max(0.74, 1 + g1 * 0.16);
      }
    }
  }
}

export function bakeRockGritData(size = 512, seed = 69420) {
  const rng = createRng(seed);
  const count = size * size;
  const H = new Float32Array(count);
  const albedoBuf = new Float32Array(count).fill(0.5);
  const aoBuf = new Float32Array(count).fill(1.0);

  addDomainWarpedFbm(H, albedoBuf, aoBuf, size, rng);
  addMicroPits(H, aoBuf, size, rng, 240);
  addGaussianGrit(H, albedoBuf, aoBuf, size, rng);

  const gradX = new Float32Array(count);
  const gradY = new Float32Array(count);
  let sumSq = 0;

  for (let y = 0; y < size; y += 1) {
    const row = y * size;
    const rowUp = wrapIdx(y + 1, size) * size;
    const rowDn = wrapIdx(y - 1, size) * size;
    for (let x = 0; x < size; x += 1) {
      const i = row + x;
      const dx = H[row + wrapIdx(x + 1, size)] - H[row + wrapIdx(x - 1, size)];
      const dy = H[rowUp + x] - H[rowDn + x];
      gradX[i] = dx;
      gradY[i] = dy;
      sumSq += dx * dx + dy * dy;
    }
  }

  const rms = Math.sqrt(sumSq / (2 * count));
  const slopeScale = Math.min(24, 0.42 / (rms || 0.01));
  const data = new Uint8Array(count * 4);

  for (let i = 0; i < count; i += 1) {
    const sx = Math.max(-1, Math.min(1, gradX[i] * slopeScale));
    const sy = Math.max(-1, Math.min(1, gradY[i] * slopeScale));
    const o = i * 4;
    data[o] = Math.round((sx * 0.5 + 0.5) * 255);
    data[o + 1] = Math.round((sy * 0.5 + 0.5) * 255);
    data[o + 2] = Math.round(Math.max(0, Math.min(1, albedoBuf[i])) * 255);
    data[o + 3] = Math.round(Math.max(0.28, Math.min(1, aoBuf[i])) * 255);
  }

  return { data, size };
}

export function createRockGritTexture(THREE, size = 512, seed = 69420) {
  const { data } = bakeRockGritData(size, seed);
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}
