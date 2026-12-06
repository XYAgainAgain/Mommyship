/* Pure CPU bake math with relative imports only, so bake-worker.js can load it (workers get no import map) */
import { ICE_DEFAULTS } from './defaults.js';

const TAU = Math.PI * 2;
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smoothstepJS = (a, b, x) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
// The in-range test skips two modulos on almost every call
const wrapInt = (i, n) => (i >= 0 && i < n ? i : ((i % n) + n) % n);

/* Mirrors mulberry32 in core/hash.js, which imports three and so can't load in the worker */
export function mulberry32(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* PCG-style integer hash, with no sin() */
function hash2i(ix, iy, seed) {
  let h = Math.imul(ix | 0, 374761393) ^ Math.imul(iy | 0, 668265263) ^ Math.imul(seed | 0, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function tileValueNoise(u, v, px, py, seed) {
  const fx = u * px;
  const fy = v * py;
  const ix = Math.floor(fx);
  const iy = Math.floor(fy);
  const tx = fx - ix;
  const ty = fy - iy;
  const sx = tx * tx * (3 - 2 * tx);
  const sy = ty * ty * (3 - 2 * ty);
  const x0 = wrapInt(ix, px);
  const x1 = wrapInt(ix + 1, px);
  const y0 = wrapInt(iy, py);
  const y1 = wrapInt(iy + 1, py);
  const a = hash2i(x0, y0, seed);
  const b = hash2i(x1, y0, seed);
  const c = hash2i(x0, y1, seed);
  const d = hash2i(x1, y1, seed);
  return (a + (b - a) * sx) + ((c + (d - c) * sx) - (a + (b - a) * sx)) * sy;
}

function tileFbm(u, v, px, py, octaves, seed) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let fx = px;
  let fy = py;
  for (let o = 0; o < octaves; o++) {
    sum += tileValueNoise(u, v, fx, fy, seed + o * 97) * amp;
    norm += amp;
    amp *= 0.5;
    fx *= 2;
    fy *= 2;
  }
  return sum / norm;
}

function tileBillow(u, v, px, py, octaves, seed) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let fx = px;
  let fy = py;
  for (let o = 0; o < octaves; o++) {
    const n = tileValueNoise(u, v, fx, fy, seed + o * 131);
    const puff = 1 - Math.abs(n * 2 - 1);
    sum += puff * puff * amp;
    norm += amp;
    amp *= 0.5;
    fx *= 2;
    fy *= 2;
  }
  return sum / norm;
}

function makeVoronoiGrid(cells, rng) {
  const sx = new Float32Array(cells * cells);
  const sy = new Float32Array(cells * cells);
  const id = new Float32Array(cells * cells);
  for (let y = 0; y < cells; y++) {
    for (let x = 0; x < cells; x++) {
      const idx = y * cells + x;
      sx[idx] = 0.14 + rng() * 0.72;
      sy[idx] = 0.14 + rng() * 0.72;
      id[idx] = rng();
    }
  }
  return { cells, sx, sy, id };
}

function sampleVoronoi(grid, u, v) {
  const n = grid.cells;
  const px = u * n;
  const py = v * n;
  const ix = Math.floor(px);
  const iy = Math.floor(py);
  const fx = px - ix;
  const fy = py - iy;

  let minD2 = 1e9;
  let bestDx = 0;
  let bestDy = 0;
  let bestOx = 0;
  let bestOy = 0;
  let bestId = 0;

  for (let oy = -1; oy <= 1; oy++) {
    const cy = wrapInt(iy + oy, n);
    for (let ox = -1; ox <= 1; ox++) {
      const cx = wrapInt(ix + ox, n);
      const idx = cy * n + cx;
      const dx = ox + grid.sx[idx] - fx;
      const dy = oy + grid.sy[idx] - fy;
      const d2 = dx * dx + dy * dy;
      if (d2 < minD2) {
        minD2 = d2;
        bestDx = dx;
        bestDy = dy;
        bestOx = ox;
        bestOy = oy;
        bestId = grid.id[idx];
      }
    }
  }

  let edge = 1e9;
  for (let oy = bestOy - 1; oy <= bestOy + 1; oy++) {
    const cy = wrapInt(iy + oy, n);
    for (let ox = bestOx - 1; ox <= bestOx + 1; ox++) {
      if (ox === bestOx && oy === bestOy) continue;
      const cx = wrapInt(ix + ox, n);
      const idx = cy * n + cx;
      const dx = ox + grid.sx[idx] - fx;
      const dy = oy + grid.sy[idx] - fy;
      const vx = dx - bestDx;
      const vy = dy - bestDy;
      const len = Math.sqrt(vx * vx + vy * vy);
      if (len > 1e-5) {
        const mx = 0.5 * (bestDx + dx);
        const my = 0.5 * (bestDy + dy);
        const d = (mx * vx + my * vy) / len;
        if (d < edge) edge = d;
      }
    }
  }
  return { f1: Math.sqrt(minD2), edge: Math.max(0, edge), id: bestId };
}

/* Periodic separable box blur so deeper ice layers scatter softly without relying on mipmaps */
function blurPeriodic(src, size, radius, passes) {
  let a = new Float32Array(src);
  let b = new Float32Array(src.length);
  const w = 2 * radius + 1;
  const invW = 1 / w;
  for (let p = 0; p < passes; p++) {
    for (let y = 0; y < size; y++) {
      const row = y * size;
      let acc = 0;
      for (let k = -radius; k <= radius; k++) acc += a[row + wrapInt(k, size)];
      for (let x = 0; x < size; x++) {
        b[row + x] = acc * invW;
        acc += a[row + wrapInt(x + radius + 1, size)] - a[row + wrapInt(x - radius, size)];
      }
    }
    for (let x = 0; x < size; x++) {
      let acc = 0;
      for (let k = -radius; k <= radius; k++) acc += b[wrapInt(k, size) * size + x];
      for (let y = 0; y < size; y++) {
        a[y * size + x] = acc * invW;
        acc += b[wrapInt(y + radius + 1, size) * size + x] - b[wrapInt(y - radius, size) * size + x];
      }
    }
  }
  return a;
}

function bakeBubbles(size, cells, rng, radiusMin, radiusMax) {
  const out = new Float32Array(size * size);
  const bx = new Float32Array(cells * cells);
  const by = new Float32Array(cells * cells);
  const br = new Float32Array(cells * cells);
  const bOn = new Float32Array(cells * cells);
  for (let i = 0; i < cells * cells; i++) {
    bx[i] = 0.2 + rng() * 0.6;
    by[i] = 0.2 + rng() * 0.6;
    br[i] = radiusMin + rng() * (radiusMax - radiusMin);
    bOn[i] = rng() < 0.62 ? 1 : 0;
  }
  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / size;
    const py = v * cells;
    const iy = Math.floor(py);
    const fy = py - iy;
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const px = u * cells;
      const ix = Math.floor(px);
      const fx = px - ix;
      let val = 0;
      for (let oy = -1; oy <= 1; oy++) {
        const cy = wrapInt(iy + oy, cells);
        for (let ox = -1; ox <= 1; ox++) {
          const cx = wrapInt(ix + ox, cells);
          const idx = cy * cells + cx;
          if (!bOn[idx]) continue;
          const dx = ox + bx[idx] - fx;
          const dy = oy + by[idx] - fy;
          const r = br[idx];
          const d = Math.sqrt(dx * dx + dy * dy) / r;
          if (d < 1.0) {
            const rim = smoothstepJS(0.55, 0.82, d) * (1 - smoothstepJS(0.84, 1.0, d));
            const crescent = clamp01(0.55 - (dx * 0.5 + dy * 0.86) / (r + 1e-4));
            const body = (1 - d * d) * 0.30;
            val = Math.max(val, clamp01(body + rim * (0.42 + 0.52 * crescent)));
          }
        }
      }
      out[y * size + x] = val;
    }
  }
  return out;
}

function packRGBA(r, g, b, a, size) {
  const data = new Uint8Array(size * size * 4);
  const count = size * size;
  for (let i = 0; i < count; i++) {
    const o = i * 4;
    data[o] = Math.round(clamp01(r[i]) * 255);
    data[o + 1] = Math.round(clamp01(g[i]) * 255);
    data[o + 2] = Math.round(clamp01(b[i]) * 255);
    data[o + 3] = Math.round(clamp01(a[i]) * 255);
  }
  return data;
}

/* Lead openings that shafts, ceiling glow, and caustics share */
export function generateLeads(seed) {
  const rng = mulberry32((seed ^ 0x51F15EED) >>> 0);
  return [
    {
      x: -14 + (rng() - 0.5) * 6,
      z: -48 + (rng() - 0.5) * 8,
      radius: 4.8 + rng() * 1.4,
      strength: 1.0,
    },
    {
      x: 20 + (rng() - 0.5) * 8,
      z: -70 + (rng() - 0.5) * 12,
      radius: 5.5 + rng() * 1.8,
      strength: 0.90,
    },
    {
      x: -30 + (rng() - 0.5) * 12,
      z: -104 + (rng() - 0.5) * 16,
      radius: 6.4 + rng() * 2.2,
      strength: 0.84,
    },
    {
      x: 34 + (rng() - 0.5) * 14,
      z: -138 + (rng() - 0.5) * 18,
      radius: 7.2 + rng() * 2.4,
      strength: 0.78,
    },
  ];
}

/* Seeded downhill brine centerline on floorHeightAt; halfWidthMax (m) caps the turn so the ribbon never folds.
   A start boxed in by relief tries a few headings off the slope and keeps the longest run. */
export function traceDownhillPath(startX, startZ, floorHeightAt, seed, opts = {}) {
  let best = null;
  for (const swing of [0, 0.7, -0.7, 1.4, -1.4]) {
    const path = traceOnce(startX, startZ, floorHeightAt, seed, swing, opts);
    if (!best || path.totalLength > best.totalLength + 1e-6) best = path;
    if (best.totalLength >= (opts.maxLength ?? 42) * 0.8) break;
  }
  return best;
}

function traceOnce(startX, startZ, floorHeightAt, seed, swing, {
  maxLength = 42,
  stepLen = 0.85,
  fallbackAngle = Math.PI * 0.78,
  halfWidthMax = 0,
  maxRise = 0.45,
} = {}) {
  const rng = mulberry32((seed ^ 0xF8057B1E) >>> 0);
  const { spanX, zNear, zFar } = ICE_DEFAULTS;
  const maxSteps = Math.max(8, Math.round(maxLength / stepLen));
  const maxTurn = halfWidthMax > 0 ? stepLen / halfWidthMax : Math.PI;
  const hStep = 2.4;

  const gx0 = (floorHeightAt(startX + hStep, startZ) - floorHeightAt(startX - hStep, startZ)) / (2 * hStep);
  const gz0 = (floorHeightAt(startX, startZ + hStep) - floorHeightAt(startX, startZ - hStep)) / (2 * hStep);
  const gLen0 = Math.hypot(gx0, gz0);
  const a0 = (gLen0 > 1e-4 ? Math.atan2(-gz0, -gx0) : fallbackAngle) + swing;
  let vx = Math.cos(a0);
  let vz = Math.sin(a0);
  const startDirX = vx;
  const startDirZ = vz;

  const rawPts = [];
  let cx = startX;
  let cz = startZ;
  let sAcc = 0;
  let lowest = Infinity;
  let wanderPhase = rng() * TAU;

  const recent = [];
  for (let i = 0; i <= maxSteps; i++) {
    const y = floorHeightAt(cx, cz);
    // A small basin fills and spills over its lip; only the last ~10 m count toward the rise
    recent.push(y);
    if (recent.length > 12) recent.shift();
    lowest = Math.min(...recent);
    rawPts.push({
      x: cx,
      z: cz,
      y,
      s: sAcc,
      widthMult: 0.78 + 0.42 * (0.5 + 0.5 * Math.sin(sAcc * 0.28 + wanderPhase)),
    });

    if (i === maxSteps) break;
    const gx = (floorHeightAt(cx + hStep, cz) - floorHeightAt(cx - hStep, cz)) / (2 * hStep);
    const gz = (floorHeightAt(cx, cz + hStep) - floorHeightAt(cx, cz - hStep)) / (2 * hStep);
    const gLen = Math.hypot(gx, gz);
    const dx = gLen > 1e-4 ? -gx / gLen : vx;
    const dz = gLen > 1e-4 ? -gz / gLen : vz;
    const perpX = -vz;
    const perpZ = vx;
    const deflect = Math.sin(sAcc * 0.34 + wanderPhase) * 0.14 + (rng() - 0.5) * 0.08;

    const nx = vx * 0.55 + dx * 0.45 + perpX * deflect;
    const nz = vz * 0.55 + dz * 0.45 + perpZ * deflect;
    const want = Math.max(-maxTurn, Math.min(maxTurn, Math.atan2(vx * nz - vz * nx, vx * nx + vz * nz)));
    // Facing a rise, the brine swings as hard as the ribbon allows toward the lower side (judged a few steps
    // along each arc) before it gives up and pools
    let best = null;
    for (const turn of [want, maxTurn, -maxTurn]) {
      const tx = vx * Math.cos(turn) - vz * Math.sin(turn);
      const tz = vx * Math.sin(turn) + vz * Math.cos(turn);
      const h = floorHeightAt(cx + tx * stepLen, cz + tz * stepLen);
      let ax = cx;
      let az = cz;
      let ahead = 0;
      for (let k = 1; k <= 4; k++) {
        const a = Math.atan2(tz, tx) + turn * (k - 1);
        ax += Math.cos(a) * stepLen;
        az += Math.sin(a) * stepLen;
        ahead = Math.max(ahead, floorHeightAt(ax, az));
      }
      if (!best || ahead < best.ahead - 0.02) best = { tx, tz, h, ahead };
      if (ahead <= lowest + maxRise * 0.5) break;
    }
    vx = best.tx;
    vz = best.tz;

    const nextX = cx + vx * stepLen;
    const nextZ = cz + vz * stepLen;
    if (Math.abs(nextX) > spanX * 0.42 || nextZ > zNear - 14 || nextZ < zFar + 36) break;
    // Brine pools at a basin floor; the first steps always run so the ribbon has length
    if (i >= 3 && best.h > lowest + maxRise) break;
    cx = nextX;
    cz = nextZ;
    sAcc += stepLen;
  }

  const points = rawPts.map((p, idx) => {
    const prev = rawPts[Math.max(0, idx - 1)];
    const next = rawPts[Math.min(rawPts.length - 1, idx + 1)];
    const tx = next.x - prev.x;
    const tz = next.z - prev.z;
    const tLen = Math.hypot(tx, tz);
    const dirX = tLen > 1e-6 ? tx / tLen : startDirX;
    const dirZ = tLen > 1e-6 ? tz / tLen : startDirZ;
    return {
      x: p.x,
      z: p.z,
      y: p.y,
      s: p.s,
      dirX,
      dirZ,
      nx: -dirZ,
      nz: dirX,
      widthMult: p.widthMult,
    };
  });

  return { points, totalLength: sAcc };
}

/* Replays the bake RNG in its original order, so the worker and the main thread derive the same seeds */
function seedStream(seed) {
  const rng = mulberry32((seed ^ 0x1CEBACE) >>> 0);
  const grids = {
    hairline: makeVoronoiGrid(5, rng),
    caustic: makeVoronoiGrid(10, rng),
    plateBig: makeVoronoiGrid(9, rng),
    plateMed: makeVoronoiGrid(19, rng),
  };
  const out = {
    rng,
    grids,
    warpSeed: (rng() * 1e9) | 0,
    reliefSeed: (rng() * 1e9) | 0,
    thickSeed: (rng() * 1e9) | 0,
    fiberSeed: (rng() * 1e9) | 0,
  };
  grids.grain = makeVoronoiGrid(24, rng);
  return out;
}

function ceilingFrom(seed, thickSeed, leads) {
  const lobeRng = mulberry32((seed ^ 0x4EE15EED) >>> 0);
  const cloudLobes = Array.from({ length: 14 }, (_, i) => ({
    x: (lobeRng() - 0.5) * 260,
    z: -12 - i * 19 + (lobeRng() - 0.5) * 22,
    rx: 18 + lobeRng() * 28,
    rz: 14 + lobeRng() * 22,
    depth: 1.8 + lobeRng() * 3.6,
    phase: lobeRng() * TAU,
  }));

  function keelDepthAt(wx, wz) {
    let d = 0;
    for (let i = 0; i < cloudLobes.length; i++) {
      const l = cloudLobes[i];
      const dx = (wx - l.x) / l.rx;
      const dz = (wz - l.z) / l.rz;
      const r2 = dx * dx + dz * dz;
      if (r2 < 5.0) {
        const lobe = Math.exp(-r2 * 0.85) * l.depth;
        d = Math.max(d, lobe);
      }
    }
    const u1 = ((wx / 72) % 1 + 1) % 1;
    const v1 = ((wz / 72) % 1 + 1) % 1;
    const u2 = ((wx / 28) % 1 + 1) % 1;
    const v2 = ((wz / 28) % 1 + 1) % 1;
    const bigBillow = tileBillow(u1, v1, 3, 3, 2, thickSeed + 991) * 3.2;
    const smallBillow = tileBillow(u2, v2, 4, 4, 2, thickSeed + 1237) * 1.15;
    const total = d * 0.65 + bigBillow + smallBillow - 0.9;

    // Flatten around open leads so bright shafts punch cleanly through thin breaks
    let leadFlatten = 1;
    for (let i = 0; i < leads.length; i++) {
      const l = leads[i];
      const dist = Math.hypot(wx - l.x, wz - l.z);
      leadFlatten *= smoothstepJS(l.radius * 0.65, l.radius * 2.2, dist);
    }
    return Math.max(0, total * leadFlatten);
  }

  return { keelDepthAt, ceilingHeightAt: (wx, wz) => -keelDepthAt(wx, wz) };
}

const posMod = (v, n) => ((v % n) + n) % n;
// Tiling fBm in world meters with a `period` m repeat
const fbmM = (x, z, period, cells, octaves, seed) => tileFbm(posMod(x / period, 1), posMod(z / period, 1), cells, cells, octaves, seed);

/* Seabed features sit where the camera looks (z < 0, |x| within the view's spread) */
function makeSeabed(seed, nSeed, floorDepth) {
  const rng = mulberry32((seed ^ 0xF100B5ED) >>> 0);
  const tiltAng = rng() * TAU;
  const tiltK = 0.012 + rng() * 0.008;
  const tx = Math.cos(tiltAng) * tiltK;
  const tz = Math.sin(tiltAng) * tiltK;
  const ph = Array.from({ length: 4 }, () => rng() * TAU);
  const spreadX = (z, k = 0.85) => (rng() - 0.5) * 2 * (Math.abs(z) * k + 8);

  const ridges = Array.from({ length: 3 }, () => {
    const z = -55 - rng() * 120;
    const ang = (rng() - 0.5) * 1.4;
    return {
      x: spreadX(z, 0.6), z, dx: Math.cos(ang), dz: Math.sin(ang),
      half: 30 + rng() * 45, w: 5 + rng() * 5, h: 1.6 + rng() * 2.2, ph: rng() * TAU,
    };
  });
  const outcrops = Array.from({ length: 6 }, (_, i) => {
    const z = -40 - i * 24 - rng() * 22;
    return { x: spreadX(z), z, r: 3.5 + rng() * 5.5, h: 1.8 + rng() * 3.4, p1: rng() * TAU, p2: rng() * TAU };
  });
  const mounds = Array.from({ length: 4 }, () => {
    const z = -48 - rng() * 120;
    return { x: spreadX(z), z, r: 8 + rng() * 10, h: 1.0 + rng() * 1.6 };
  });
  const channels = Array.from({ length: 2 }, (_, i) => ({
    z: -40 - i * 55 - rng() * 30, amp: 6 + rng() * 10, k: 0.035 + rng() * 0.03, ph: rng() * TAU,
    w: 3.5 + rng() * 2.5, d: 1.0 + rng() * 0.8,
  }));

  // Hash grid, so a lookup checks only nearby rocks
  const CELL = 8;
  const boulderGrid = new Map();
  for (let i = 0; i < 420; i++) {
    const z = -18 - 215 * rng() ** 1.6;
    const x = spreadX(z, 0.95);
    const r = 0.45 + 2.0 * rng() ** 2.2;
    const b = { x, z, r, h: r * (0.5 + rng() * 0.3) };
    for (let cx = Math.floor((x - r) / CELL); cx <= Math.floor((x + r) / CELL); cx++) {
      for (let cz = Math.floor((z - r) / CELL); cz <= Math.floor((z + r) / CELL); cz++) {
        const key = cx * 4099 + cz;
        if (!boulderGrid.has(key)) boulderGrid.set(key, []);
        boulderGrid.get(key).push(b);
      }
    }
  }

  // 4, 2, and 1 m octaves, faded where the far mesh's vertices spread too far apart to hold them
  const detail = (x, z) => (fbmM(x, z, 32, 8, 3, nSeed + 1733) - 0.5) * 2.4 * (1 - smoothstepJS(60, 140, -z));

  // Ground without pools, split so rivers can trace the smooth part
  function shape(x, z, rough) {
    let h = -floorDepth + tx * x + tz * z
      + Math.sin(x * 0.019 + z * 0.012 + ph[0]) * 1.3 + Math.cos(x * 0.011 - z * 0.021 + ph[1]) * 0.9
      + (fbmM(x, z, 96, 4, 1, nSeed + 1409) - 0.5) * 1.1
      + (rough ? (fbmM(x, z, 48, 8, 2, nSeed + 1511) - 0.5) * 1.2 + detail(x, z) : 0);
    let rock = 0;
    for (const r of ridges) {
      const ox = x - r.x;
      const oz = z - r.z;
      const along = ox * r.dx + oz * r.dz;
      const across = Math.abs(-ox * r.dz + oz * r.dx);
      if (across > r.w || Math.abs(along) > r.half) continue;
      const crest = (1 - across / r.w) ** 1.5;
      const ends = 1 - smoothstepJS(r.half * 0.55, r.half, Math.abs(along));
      const jag = 0.7 + 0.3 * Math.sin(along * 0.21 + r.ph) * Math.sin(along * 0.077 + r.ph * 2);
      const v = crest * ends * jag;
      h += r.h * v;
      rock = Math.max(rock, Math.min(1, v * 2));
    }
    for (const o of outcrops) {
      const ox = x - o.x;
      const oz = z - o.z;
      const d = Math.hypot(ox, oz);
      if (d > o.r * 1.5) continue;
      const th = Math.atan2(oz, ox);
      const rr = o.r * (1 + 0.24 * Math.sin(3 * th + o.p1) + 0.14 * Math.sin(5 * th + o.p2));
      const body = 1 - smoothstepJS(0.62, 1.04, d / rr);
      const top = 0.86 + 0.14 * Math.sin(ox * 0.9 + o.p1) * Math.cos(oz * 0.8 + o.p2);
      h += o.h * body * top;
      rock = Math.max(rock, body);
    }
    for (const m of mounds) {
      const q = Math.hypot(x - m.x, z - m.z) / m.r;
      if (q >= 1) continue;
      const dome = (1 - q * q) ** 0.8;
      h += m.h * dome;
      // Pillow lobes: one rounded bulge per jittered cell, stacked over the mound
      if (rough) {
        const px = x / 2.6;
        const pz = z / 2.6;
        const ix = Math.floor(px);
        const iz = Math.floor(pz);
        let f1 = 9;
        for (let oy = -1; oy <= 1; oy++) {
          for (let ox = -1; ox <= 1; ox++) {
            const jx = hash2i(ix + ox, iz + oy, nSeed + 77);
            const jz = hash2i(ix + ox, iz + oy, nSeed + 91);
            f1 = Math.min(f1, Math.hypot(ix + ox + 0.15 + 0.7 * jx - px, iz + oy + 0.15 + 0.7 * jz - pz));
          }
        }
        h += Math.sqrt(Math.max(0, 1 - (f1 / 0.72) ** 2)) * 0.75 * Math.sqrt(dome);
      }
      rock = Math.max(rock, Math.min(1, dome * 1.6));
    }
    for (const c of channels) {
      const dz = z - (c.z + c.amp * Math.sin(x * c.k + c.ph));
      const cross = dz * dz / (c.w * c.w);
      if (cross < 6) h -= c.d * Math.exp(-cross * 1.4);
    }
    if (rough) {
      const list = boulderGrid.get(Math.floor(x / CELL) * 4099 + Math.floor(z / CELL));
      if (list) {
        for (const b of list) {
          const q = Math.hypot(x - b.x, z - b.z) / b.r;
          if (q < 1) {
            h += b.h * Math.sqrt(1 - q * q);
            rock = Math.max(rock, 1 - q * q);
          }
        }
      }
    }
    return { h, rock };
  }

  // Each pool fills a carved bowl up to just under its lowest rim, so its surface lies flat
  const pools = [];
  for (let i = 0; i < 2; i++) {
    const z = -34 - i * 38 - rng() * 30;
    const p = { x: spreadX(z, 0.55), z, r: 4.5 + rng() * 3.5, d: 1.4, level: 0 };
    let rim = Infinity;
    for (let k = 0; k < 24; k++) {
      const a = (k / 24) * TAU;
      rim = Math.min(rim, shape(p.x + Math.cos(a) * p.r, p.z + Math.sin(a) * p.r, false).h);
    }
    p.level = rim - 0.12;
    pools.push(p);
  }
  function withPools(x, z, h) {
    for (const p of pools) {
      const q = Math.hypot(x - p.x, z - p.z) / p.r;
      if (q < 1.2) h = Math.max(h - p.d * Math.max(0, 1 - q * q), p.level);
    }
    return h;
  }

  const floorHeightAt = (x, z) => withPools(x, z, shape(x, z, true).h);

  /* Per drawn vertex: the height, then Crustsludge cover and hue, silt, and bare rock (0–1 each) */
  function floorVertexAt(x, z) {
    const s = shape(x, z, true);
    const patch = smoothstepJS(0.38, 0.66, fbmM(x, z, 64, 4, 3, nSeed + 2203));
    const cover = Math.min(1, (s.rock * 0.8 + 0.2) * patch);
    const hue = fbmM(x + 17, z - 9, 110, 3, 3, nSeed + 2417);
    const silt = (1 - s.rock) * smoothstepJS(0.3, 0.62, fbmM(x - 31, z + 5, 48, 4, 3, nSeed + 2609));
    return [withPools(x, z, s.h), cover, hue, silt, s.rock];
  }

  return {
    floorHeightAt,
    // Boulders and pillow lobes left out, so brine runs around them and not into every hollow between
    floorFlowAt: (x, z) => withPools(x, z, shape(x, z, false).h),
    floorVertexAt,
    floorPools: pools.map(({ x, z, r, level }) => ({ x, z, r, level })),
  };
}

/* Analytic ceiling and floor heights; cheap, so the main thread builds meshes while the worker bakes */
export function makeTerrain({ seed = ICE_DEFAULTS.seed, leads, floorDepth = ICE_DEFAULTS.floorDepth }) {
  const { thickSeed } = seedStream(seed);
  return { ...ceilingFrom(seed, thickSeed, leads), ...makeSeabed(seed, thickSeed, floorDepth) };
}

// Bump whenever the bake's output changes, or a reload keeps serving the cached textures
export const BAKE_VERSION = 2;

export const LAYER_NAMES = [
  'surfaceTex', 'midLayerTex', 'deepLayerTex', 'thicknessTex', 'inclusionTex', 'causticTex', 'rockTex', 'frostFiberTex',
];

/* Wrapped stamp of one bubble: a bright rim and crescent catch light (`lit`), the air body shades the ice (`body`) */
function stampBubble(lit, body, size, cx, cy, r, aspect, ang, gain) {
  const ext = Math.ceil(r * Math.max(aspect, 1) + 2);
  const ca = Math.cos(ang);
  const sa = Math.sin(ang);
  for (let oy = -ext; oy <= ext; oy++) {
    const py = Math.floor(cy) + oy;
    const fy = py + 0.5 - cy;
    const row = wrapInt(py, size) * size;
    for (let ox = -ext; ox <= ext; ox++) {
      const px = Math.floor(cx) + ox;
      const fx = px + 0.5 - cx;
      const u = (fx * ca + fy * sa) / aspect;
      const v = -fx * sa + fy * ca;
      const d = Math.hypot(u, v) / r;
      if (d >= 1.12) continue;
      const rim = smoothstepJS(0.55, 0.88, d) * (1 - smoothstepJS(0.9, 1.12, d));
      const crescent = clamp01(0.5 - (u * 0.6 + v * 0.8) / r);
      const glint = 1 - smoothstepJS(0.12, 0.3, Math.hypot(u / r + 0.32, v / r + 0.3));
      const i = row + wrapInt(px, size);
      lit[i] = Math.max(lit[i], clamp01((rim * (0.15 + 0.4 * crescent) + glint * 0.85 + (1 - d * d) * 0.12) * gain));
      body[i] = Math.max(body[i], clamp01((1 - d * d) * gain));
    }
  }
}

/* Air bubbles in streams, clusters, and singles, sized for the texel scale */
function bakeInclusions(size, rng) {
  const lit = new Float32Array(size * size);
  const body = new Float32Array(size * size);
  const dust = new Float32Array(size * size);
  const dummy = new Float32Array(size * size);
  const k = size / 512;
  for (let s = 0; s < 20; s++) {
    let x = rng() * size;
    let y = rng() * size;
    let ang = rng() * TAU;
    const turn = (rng() - 0.5) * 0.25;
    const n = 6 + Math.floor(rng() * 18);
    let r = (1.5 + rng() * 2.4) * k;
    for (let b = 0; b < n; b++) {
      const stretch = 1.4 + rng();
      stampBubble(lit, body, size, x, y, Math.max(0.9, r), stretch, ang, 0.55 + 0.45 * rng());
      const step = r * (stretch * 1.5 + rng() * 2.5);
      x += Math.cos(ang) * step;
      y += Math.sin(ang) * step;
      ang += turn + (rng() - 0.5) * 0.18;
      r *= 0.9 + rng() * 0.16;
    }
  }
  for (let c = 0; c < 30; c++) {
    const cx = rng() * size;
    const cy = rng() * size;
    const sigma = (5 + rng() * 11) * k;
    const n = 10 + Math.floor(rng() * 34);
    for (let b = 0; b < n; b++) {
      const a = rng() * TAU;
      const d = sigma * Math.sqrt(-2 * Math.log(1 - rng() * 0.98));
      stampBubble(lit, body, size, cx + Math.cos(a) * d, cy + Math.sin(a) * d, Math.max(0.8, (1 + rng() * 2.4) * k), 1, 0, 0.6 + 0.4 * rng());
    }
  }
  for (let i = 0; i < 320; i++) {
    stampBubble(lit, body, size, rng() * size, rng() * size, Math.max(0.9, (1.4 + rng() * 3) * k), 1 + rng() * 0.5, rng() * TAU, 0.45 + 0.4 * rng());
  }
  // Bubble dust, too small to resolve one by one
  for (let i = 0; i < 1400; i++) {
    stampBubble(dust, dummy, size, rng() * size, rng() * size, 0.75, 1, 0, 0.35 + 0.65 * rng());
  }
  return { lit, body, dust };
}

/* Brine drainage channels: branching walks drawn as tapering lines */
function bakeVeins(size, rng) {
  const out = new Float32Array(size * size);
  const k = size / 512;
  const line = (x0, y0, x1, y1, w, v) => {
    const minX = Math.floor(Math.min(x0, x1) - w - 1);
    const maxX = Math.ceil(Math.max(x0, x1) + w + 1);
    const minY = Math.floor(Math.min(y0, y1) - w - 1);
    const maxY = Math.ceil(Math.max(y0, y1) + w + 1);
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len2 = Math.max(1e-6, dx * dx + dy * dy);
    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        const t = clamp01(((px + 0.5 - x0) * dx + (py + 0.5 - y0) * dy) / len2);
        const d = Math.hypot(px + 0.5 - x0 - dx * t, py + 0.5 - y0 - dy * t);
        const a = (1 - smoothstepJS(w * 0.35, w + 0.6, d)) * v;
        const i = wrapInt(py, size) * size + wrapInt(px, size);
        if (a > out[i]) out[i] = a;
      }
    }
  };
  const walk = (x, y, ang, len, w, v, depth) => {
    const steps = Math.round(len / (3 * k));
    for (let i = 0; i < steps; i++) {
      const f = i / steps;
      const nx = x + Math.cos(ang) * 3 * k;
      const ny = y + Math.sin(ang) * 3 * k;
      line(x, y, nx, ny, w * (1 - 0.7 * f), v * (1 - 0.5 * f));
      x = nx;
      y = ny;
      ang += (rng() - 0.5) * 0.5;
      if (depth < 2 && rng() < 0.07) walk(x, y, ang + (rng() < 0.5 ? -1 : 1) * (0.5 + rng() * 0.6), len * (1 - f) * 0.6, w * 0.6, v * 0.8, depth + 1);
    }
  };
  for (let c = 0; c < 6; c++) {
    const cx = rng() * size;
    const cy = rng() * size;
    const arms = 5 + Math.floor(rng() * 4);
    for (let a = 0; a < arms; a++) walk(cx, cy, (a / arms) * TAU + rng() * 0.5, (40 + rng() * 60) * k, (1.6 + rng()) * k, 0.8 + 0.2 * rng(), 0);
  }
  return out;
}

// Per-pixel planes, each a pure function of its texel, so row bands can bake on separate workers
export const ROW_PLANES = [
  'billowRelief', 'fineDetail', 'grainNet', 'plateMottle', 'brineWisps', 'cloudiness', 'causticA', 'causticB', 'floorGrain', 'rockH',
  'crustLace', 'fiberStrands', 'frostTufts', 'fringeSpikes', 'frostSparkle', 'thickR', 'thickG', 'thickB', 'thickA',
];

/* Rows y0 to y1 of every row plane, each a Float32Array of (y1 − y0) × size */
export function bakeRows({ seed = ICE_DEFAULTS.seed, size = 256, leads }, y0 = 0, y1 = size) {
  const { grids, warpSeed, reliefSeed, thickSeed, fiberSeed } = seedStream(seed);
  const { keelDepthAt } = ceilingFrom(seed, thickSeed, leads);
  const n = (y1 - y0) * size;
  const P = Object.fromEntries(ROW_PLANES.map((k) => [k, new Float32Array(n)]));
  const {
    billowRelief, fineDetail, grainNet, plateMottle, brineWisps, cloudiness, causticA, causticB, floorGrain, rockH, crustLace,
    fiberStrands, frostTufts, fringeSpikes, frostSparkle, thickR, thickG, thickB, thickA,
  } = P;

  // Spike length varies by column only (v = 1 at the top, 0 at the needle tips)
  const spikeLenCol = new Float64Array(size);
  for (let x = 0; x < size; x++) {
    const u = (x + 0.5) / size;
    const colSpike = tileFbm(u, 0.25, 18, 1, 3, fiberSeed + 701);
    const subSpike = tileFbm(u, 0.75, 44, 1, 2, fiberSeed + 877);
    spikeLenCol[x] = 0.22 + colSpike * 0.48 + subSpike * 0.24;
  }

  for (let y = y0; y < y1; y++) {
    const v = (y + 0.5) / size;
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const idx = (y - y0) * size + x;

      const wx = (tileFbm(u, v, 3, 3, 3, warpSeed) - 0.5) * 0.14;
      const wy = (tileFbm(u + 0.37, v + 0.19, 3, 3, 3, warpSeed + 313) - 0.5) * 0.14;
      const wu = u + wx;
      const wv = v + wy;

      const macroBillow = tileBillow(wu, wv, 3, 3, 3, reliefSeed);
      const midBillow = tileBillow(wu + 0.29, wv - 0.17, 6, 6, 3, reliefSeed + 211);
      const frazil = tileFbm(u, v, 16, 16, 2, reliefSeed + 419);
      billowRelief[idx] = clamp01(macroBillow * 0.58 + midBillow * 0.30 + frazil * 0.12);

      const vHair = sampleVoronoi(grids.hairline, wu * 1.0, wv * 1.0);
      const sparseGate = smoothstepJS(0.58, 0.84, tileFbm(u + 0.13, v + 0.47, 3, 3, 2, warpSeed + 701));
      const hairline = (1 - smoothstepJS(0.004, 0.022, vHair.edge)) * sparseGate * 0.48;
      fineDetail[idx] = clamp01(frazil * 0.55 + hairline * 0.65);

      const mottle = tileFbm(wu + 0.21, wv + 0.63, 4, 4, 3, reliefSeed + 823);
      plateMottle[idx] = clamp01(mottle * 0.72 + midBillow * 0.28);
      const wisp = tileFbm(u, v, 10, 4, 3, reliefSeed + 1231);
      brineWisps[idx] = smoothstepJS(0.42, 0.80, wisp);
      cloudiness[idx] = clamp01(0.2 + 0.8 * tileBillow(u + 0.31, v + 0.71, 4, 4, 3, reliefSeed + 1607));

      const c1 = sampleVoronoi(grids.caustic, u + wx * 0.5, v + wy * 0.5);
      const c2 = sampleVoronoi(grids.caustic, u + 0.41 - wy * 0.45, v + 0.27 + wx * 0.45);
      const fil1 = Math.pow(clamp01(1 - c1.edge * 3.8), 2.4);
      const fil2 = Math.pow(clamp01(1 - c2.edge * 4.2), 2.6);
      causticA[idx] = clamp01(fil1 * 0.85 + Math.exp(-c1.edge * 16) * 0.35);
      causticB[idx] = clamp01(fil2 * 0.85 + Math.exp(-c2.edge * 16) * 0.35);
      floorGrain[idx] = tileFbm(u, v, 18, 18, 4, thickSeed + 409);

      // Fractured basalt
      const cwX = (tileFbm(u, v, 8, 8, 2, thickSeed + 733) - 0.5) * 0.03;
      const cwY = (tileFbm(u + 0.23, v + 0.61, 8, 8, 2, thickSeed + 857) - 0.5) * 0.03;
      const pBig = sampleVoronoi(grids.plateBig, u + cwX, v + cwY);
      const pMed = sampleVoronoi(grids.plateMed, u - cwY * 0.7 + 0.31, v + cwX * 0.7 + 0.19);
      const facet = 0.42 + 0.3 * pBig.id + 0.12 * pMed.id - 0.18 * pBig.f1;
      const cracks = smoothstepJS(0.0, 0.045, pBig.edge) * (0.55 + 0.45 * smoothstepJS(0.0, 0.03, pMed.edge));
      const pits = smoothstepJS(0.7, 0.86, tileFbm(u, v, 40, 40, 2, thickSeed + 911));
      rockH[idx] = clamp01(facet * cracks - pits * 0.22 + (floorGrain[idx] - 0.5) * 0.3);
      crustLace[idx] = clamp01(tileFbm(u + cwY, v + cwX, 7, 7, 4, thickSeed + 1021) * 0.75 + tileBillow(u, v, 15, 15, 2, thickSeed + 1123) * 0.35 - 0.05);

      const vGrain = sampleVoronoi(grids.grain, wu, wv);
      grainNet[idx] = (1 - smoothstepJS(0.004, 0.02, vGrain.edge)) * (0.5 + 0.5 * vGrain.id);

      const fWarp = (tileFbm(u, v, 4, 4, 3, fiberSeed) - 0.5) * 0.12;
      const longStrands = tileFbm(u + fWarp * 0.7, v + fWarp * 0.2, 22, 4, 3, fiberSeed + 101);
      const fineStrands = tileFbm(u - fWarp * 0.4, v, 42, 7, 2, fiberSeed + 233);
      fiberStrands[idx] = clamp01(longStrands * 0.62 + fineStrands * 0.38);

      const tuftA = tileFbm(u + fWarp * 0.5, v + fWarp * 0.5, 10, 10, 3, fiberSeed + 409);
      const tuftB = tileBillow(u, v, 18, 18, 2, fiberSeed + 563);
      frostTufts[idx] = clamp01(tuftA * 0.55 + tuftB * 0.45);

      const spikeLen = spikeLenCol[x];
      const jaggedEdge = smoothstepJS(1 - spikeLen - 0.16, 1 - spikeLen + 0.08, v);
      const feathery = 0.55 + 0.45 * fiberStrands[idx];
      fringeSpikes[idx] = clamp01(jaggedEdge * feathery);

      frostSparkle[idx] = hash2i(x, y, fiberSeed + 997);
    }
  }

  const { spanX, zNear, zFar } = ICE_DEFAULTS;
  for (let y = y0; y < y1; y++) {
    const v = (y + 0.5) / size;
    const wz = zNear + (zFar - zNear) * v;
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const wx = (u - 0.5) * spanX;
      const idx = (y - y0) * size + x;

      const cloudCover = tileBillow(u, v, 5, 5, 3, thickSeed + 19);
      const thinPatches = smoothstepJS(0.58, 0.86, tileFbm(u + 0.17, v + 0.39, 6, 5, 3, thickSeed + 173));
      const keelD = keelDepthAt(wx, wz);
      const keelNorm = clamp01(keelD / 5.4);

      let leadMask = 0;
      for (let i = 0; i < leads.length; i++) {
        const l = leads[i];
        const dx = (wx - l.x) * 0.65;
        const dz = (wz - l.z) * 1.1;
        const dist = Math.hypot(dx, dz) / l.radius;
        const n = (tileFbm(u, v, 8, 8, 2, thickSeed + 311 + i * 17) - 0.5) * 0.45;
        const open = (1 - smoothstepJS(0.32, 1.15, dist + n)) * l.strength;
        if (open > leadMask) leadMask = open;
      }

      const farBand = smoothstepJS(0.18, 0.46, v) * (1 - smoothstepJS(0.55, 0.88, v));
      const baseThick = 0.38 + cloudCover * 0.48 + keelNorm * 0.36 - thinPatches * 0.38 - farBand * 0.22;
      thickR[idx] = clamp01(baseThick * (1 - leadMask * 0.90));
      thickG[idx] = clamp01(Math.max(leadMask, thinPatches * 0.52));
      thickB[idx] = clamp01(0.22 + keelNorm * 0.52 + tileFbm(u, v, 5, 5, 2, thickSeed + 613) * 0.32);
      thickA[idx] = keelNorm;
    }
  }
  return P;
}

/* The bake's seeded stamps (bubbles, veins), which must run in order on one thread */
export function bakeStamps({ seed = ICE_DEFAULTS.seed, size = 256 }) {
  const { rng } = seedStream(seed);
  const { lit, body, dust } = bakeInclusions(size, rng);
  const veins = bakeVeins(size, rng);
  const bubblesMid = bakeBubbles(size, 22, rng, 0.07, 0.16);
  const bubblesDeep = bakeBubbles(size, 28, rng, 0.06, 0.14);
  return { lit, body, dust, veins, bubblesMid, bubblesDeep };
}

/* Blurs, rock normals, and packing, from full-size row planes (ROW_PLANES) and the stamps */
export function bakeFinish({ size = 256 }, P, stamps) {
  const count = size * size;
  const blurR1 = Math.max(1, Math.round(size / 96));
  const blurR2 = Math.max(2, Math.round(size / 48));

  // Pre-blur deeper cloud layers on the CPU so WebGPU and WebGL2 scatter identically
  const midBillowBlur = blurPeriodic(P.billowRelief, size, blurR1, 2);
  const midBubbles = blurPeriodic(stamps.bubblesMid, size, blurR1, 1);
  const midWisps = blurPeriodic(P.brineWisps, size, blurR1, 1);
  const midVeins = blurPeriodic(stamps.veins, size, blurR1, 2);

  const deepBillowBlur = blurPeriodic(P.billowRelief, size, blurR2, 3);
  const deepCloud = blurPeriodic(P.cloudiness, size, blurR2, 3);
  const deepBubbles = blurPeriodic(stamps.bubblesDeep, size, blurR2, 3);

  const { rockH } = P;
  const rockNx = new Float32Array(count);
  const rockNy = new Float32Array(count);
  // Gain tuned at 512; texel steps shrink as size grows, so this keeps relief size-independent
  const rockK = 3.4 * (size / 512);
  for (let y = 0; y < size; y++) {
    const ym = wrapInt(y - 1, size) * size;
    const yp = wrapInt(y + 1, size) * size;
    const row = y * size;
    for (let x = 0; x < size; x++) {
      const xm = wrapInt(x - 1, size);
      const xp = wrapInt(x + 1, size);
      rockNx[row + x] = clamp01((rockH[row + xp] - rockH[row + xm]) * rockK * 0.5 + 0.5);
      rockNy[row + x] = clamp01((rockH[yp + x] - rockH[ym + x]) * rockK * 0.5 + 0.5);
    }
  }

  return {
    surfaceTex: packRGBA(P.billowRelief, P.fineDetail, P.grainNet, P.plateMottle, size),
    midLayerTex: packRGBA(midBillowBlur, midBubbles, midWisps, midVeins, size),
    deepLayerTex: packRGBA(deepBillowBlur, deepCloud, deepBubbles, deepCloud, size),
    thicknessTex: packRGBA(P.thickR, P.thickG, P.thickB, P.thickA, size),
    inclusionTex: packRGBA(stamps.lit, stamps.body, stamps.veins, stamps.dust, size),
    causticTex: packRGBA(P.causticA, P.causticB, P.floorGrain, P.cloudiness, size),
    rockTex: packRGBA(rockH, P.crustLace, rockNx, rockNy, size),
    frostFiberTex: packRGBA(P.fiberStrands, P.frostTufts, P.fringeSpikes, P.frostSparkle, size),
  };
}

/* Every static ice texture as RGBA8 bytes (size² × 4), keyed by LAYER_NAMES, on one thread */
export function bakeIceData(params) {
  return bakeFinish(params, bakeRows(params), bakeStamps(params));
}
