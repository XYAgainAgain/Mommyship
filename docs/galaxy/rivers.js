/* Also runs as a module worker */

export const MAP_SIZE = 2048; // Texels per side; narrow streams merge at 1024
export const LAND_GAIN = 1.4; // Continents and sea level, not mountain chains
const GRID = 400; // Drainage cells per side
const FAR = 0.25; // Radians to the bank where no river is near
const LAKE_DEPTH = 0.05, LAKE_AREA = 0.0012; // Minimums: rockyShape height, steradians
const SEA_AREA = 0.004; // Steradians; rivers run through smaller pools, bar the largest

/* Mirrors cellVector, slopeNoise, and rockyShape in rocky-shape.tsl.js */
export function cellHash(x, y, z, salt) {
  let h = Math.imul(x, 0x9E3779B1) ^ Math.imul(y, 0x85EBCA77) ^ Math.imul(z, 0xC2B2AE3D) ^ Math.imul(salt, 0x27D4EB2F);
  h = Math.imul(h ^ h >>> 15, 0x2C1B3C6D);
  h = Math.imul(h ^ h >>> 12, 0x297A2D39);
  return h ^ h >>> 15;
}

const cubic = (t) => t * t * (3 - 2 * t);
const clamp01 = (t) => Math.max(0, Math.min(1, t));

export function noise(x, y, z, salt) {
  const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z), fx = x - i, fy = y - j, fz = z - k, u = cubic(fx), v = cubic(fy), w = cubic(fz);
  let sum = 0;
  for (let n = 0; n < 8; n++) {
    const a = n & 1, b = n >> 1 & 1, c = n >> 2, h = cellHash(i + a, j + b, k + c, salt);
    sum += (a ? u : 1 - u) * (b ? v : 1 - v) * (c ? w : 1 - w)
      * (((h & 1023) / 512 - 1) * (fx - a) + ((h >>> 10 & 1023) / 512 - 1) * (fy - b) + ((h >>> 20 & 1023) / 512 - 1) * (fz - c));
  }
  return sum;
}

/* bendNoise's value and gradient */
const quintic = (t) => t * t * t * (t * (t * 6 - 15) + 10), dQuintic = (t) => 30 * t * t * (t * (t - 2) + 1);
function chainNoise(x, y, z, salt, out) {
  const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z), fx = x - i, fy = y - j, fz = z - k;
  const u = quintic(fx), v = quintic(fy), w = quintic(fz), du = dQuintic(fx), dv = dQuintic(fy), dw = dQuintic(fz);
  let sum = 0, gx = 0, gy = 0, gz = 0;
  for (let n = 0; n < 8; n++) {
    const a = n & 1, b = n >> 1 & 1, c = n >> 2, hash = cellHash(i + a, j + b, k + c, salt);
    const x1 = (hash & 1023) / 512 - 1, y1 = (hash >>> 10 & 1023) / 512 - 1, z1 = (hash >>> 20 & 1023) / 512 - 1;
    const h = x1 * (fx - a) + y1 * (fy - b) + z1 * (fz - c), p = a ? u : 1 - u, q = b ? v : 1 - v, r = c ? w : 1 - w;
    sum += p * q * r * h;
    gx += p * q * r * x1 + (a ? du : -du) * q * r * h;
    gy += p * q * r * y1 + (b ? dv : -dv) * p * r * h;
    gz += p * q * r * z1 + (c ? dw : -dw) * p * q * h;
  }
  out[0] = sum; out[1] = gx; out[2] = gy; out[3] = gz;
}

/* Unit-sphere ( x, y, z ) to height above the sea, in rockyShape's scale */
export function createHeight({ terrainSeed, sea, ridges, featureScale, landScale, rangeStretch, rangeWidth, rangeHeight, gullies, mesa }) {
  const salt = Math.trunc(terrainSeed), freq = landScale * 3.5, round = 0.084 - 0.08 * ridges, soft = 0.23 - 0.2 * ridges, chain = [0, 0, 0, 0];
  const h = cellHash(0, 0, 0, salt), axis = [(h & 1023) / 512 - 1, (h >>> 10 & 1023) / 512 - 1 + 1e-3, (h >>> 20 & 1023) / 512 - 1], long = Math.hypot(...axis);
  const [ax, ay, az] = axis.map((v) => v / long);
  const gully = (x, y, z, freq, slant, layer) => {
    const lean = chain[0] * slant / (1 + rangeStretch) / 1.7, n = noise((x - chain[1] * lean) * freq, (y - chain[2] * lean) * freq, (z - chain[3] * lean) * freq, salt + layer);
    const deep = Math.min(1, (Math.hypot(n, soft) - soft) * 1.4);
    return deep * (1.3 - 0.3 * deep);
  };
  return (x, y, z) => {
    const qx = x * featureScale, qy = y * featureScale, qz = z * featureScale, px = qx * freq + 0.37, py = qy * freq + 0.71, pz = qz * freq + 0.13;
    const c1 = noise(px * 2.17, py * 2.17, pz * 2.17, salt + 1), c2 = noise(px * 4.7089, py * 4.7089, pz * 4.7089, salt + 2);
    const broad = noise(px, py, pz, salt) * 0.5 + c1 * 0.225;
    let height = (broad + c2 * 0.10125) * LAND_GAIN - sea;
    const inland = cubic(clamp01((broad + 0.11) / 0.15));
    if (inland > 0) {
      const along = (ax * qx + ay * qy + az * qz) * rangeStretch;
      chainNoise((qx + ax * along) * 1.7 + 0.61, (qy + ay * along) * 1.7 + 0.29, (qz + az * along) * 1.7 + 0.83, salt + 3, chain);
      const off = Math.hypot(chain[0] + c2 * 0.1, round), near = Math.max(0, 1 - off / rangeWidth);
      height += inland * mesa * (1 - cubic(Math.min(1, near * 1.6)));
      if (near > 0) {
        const steep = chain[1] ** 2 + chain[2] ** 2 + chain[3] ** 2, big = gully(qx, qy, qz, 15, 1.6, 4), small = gully(qx, qy, qz, 32, 1.4, 5);
        const cut = (big * 0.95 + small * (0.5 - big * 0.3)) * gullies * (off / (off + 0.05) * 0.65 + 0.35) * steep / (steep + 0.4);
        height += inland * near * near * cubic(Math.min(1, (steep + 5 * chain[0] ** 2) / 0.5)) * (c1 * 0.8 + 1) * rangeHeight * 1.25 * (1 - cut);
      }
    }
    return height;
  };
}

/* Octahedral square, −1…1, to a unit vector; the inverse of riverUv in rivers.tsl.js */
function toSphere(u, v, out, o) {
  const y = 1 - Math.abs(u) - Math.abs(v), t = Math.max(0, -y), x = u - Math.sign(u) * t, z = v - Math.sign(v) * t, l = Math.hypot(x, y, z);
  out[o] = x / l; out[o + 1] = y / l; out[o + 2] = z / l;
}

/* A priority flood up from the seas, so all water ends in one */
function drain(height, salt) {
  const cells = GRID * GRID, at = new Float32Array(cells * 3), h = new Float32Array(cells), ground = new Float32Array(cells), area = new Float32Array(cells);
  for (let c = 0; c < cells; c++) {
    const jitter = cellHash(c, 1, 2, salt), i = c % GRID, j = Math.floor(c / GRID), o = c * 3;
    toSphere((i + 0.15 + 0.7 * (jitter & 1023) / 1023) * 2 / GRID - 1, (j + 0.15 + 0.7 * (jitter >>> 10 & 1023) / 1023) * 2 / GRID - 1, at, o);
    area[c] = (Math.abs(at[o]) + Math.abs(at[o + 1]) + Math.abs(at[o + 2])) ** 3 * 4 / cells;
    const x = at[o], y = at[o + 1], z = at[o + 2];
    ground[c] = height(x, y, z);
    /* On a smooth slope, streams run side by side and never join */
    h[c] = ground[c] + clamp01(Math.abs(ground[c]) / 0.12) * (0.08 * noise(x * 13, y * 13, z * 13, salt + 60) + 0.035 * noise(x * 31, y * 31, z * 31, salt + 61) + 0.02 * noise(x * 67, y * 67, z * 67, salt + 62));
  }
  const around = new Int32Array(cells * 8);
  for (let c = 0, n = 0; c < cells; c++) for (let dj = -1; dj < 2; dj++) for (let di = -1; di < 2; di++) if (di || dj) {
    let i = c % GRID + di, j = Math.floor(c / GRID) + dj;
    if (i < 0 || i === GRID) { i = i < 0 ? 0 : GRID - 1; j = GRID - 1 - j; }
    if (j < 0 || j >= GRID) { j = j < 0 ? 0 : GRID - 1; i = GRID - 1 - i; }
    around[n++] = j * GRID + i;
  }

  const pool = new Uint8Array(cells), seas = [];
  for (let c = 0; c < cells; c++) {
    if (h[c] >= 0 || pool[c]) continue;
    const members = [c];
    pool[c] = 1;
    let size = 0;
    for (let n = 0; n < members.length; n++) {
      size += area[members[n]];
      for (let k = 0; k < 8; k++) { const m = around[members[n] * 8 + k]; if (h[m] < 0 && !pool[m]) { pool[m] = 1; members.push(m); } }
    }
    seas.push({ size, members });
  }
  const largest = Math.max(0, ...seas.map((s) => s.size));

  const level = new Float32Array(cells).fill(Infinity), down = new Int32Array(cells).fill(-1), order = [], done = new Uint8Array(cells);
  const basin = new Int32Array(cells).fill(-1), basins = [];
  const heap = [];
  const push = (c) => { let n = heap.length; heap.push(c); while (n) { const up = n - 1 >> 1; if (level[heap[up]] <= level[c]) break; heap[n] = heap[up]; n = up; } heap[n] = c; };
  const pop = () => {
    const top = heap[0], c = heap.pop();
    if (heap.length) {
      let n = 0;
      for (;;) { let k = 2 * n + 1; if (k >= heap.length) break; if (k + 1 < heap.length && level[heap[k + 1]] < level[heap[k]]) k++; if (level[heap[k]] >= level[c]) break; heap[n] = heap[k]; n = k; }
      heap[n] = c;
    }
    return top;
  };
  for (const { size, members } of seas) if (size === largest || size > SEA_AREA) for (const c of members) { level[c] = -1; done[c] = 1; }
  for (let c = 0; c < cells; c++) if (done[c]) { for (let k = 0; k < 8; k++) if (!done[around[c * 8 + k]]) { push(c); break; } }
  while (heap.length) {
    const c = pop();
    if (done[c] !== 1) order.push(c);
    let steepest = 0;
    for (let k = 0; k < 8; k++) {
      const m = around[c * 8 + k];
      if (level[m] < level[c]) {
        const fall = (level[c] - level[m]) / Math.hypot(at[m * 3] - at[c * 3], at[m * 3 + 1] - at[c * 3 + 1], at[m * 3 + 2] - at[c * 3 + 2]);
        if (fall > steepest) { steepest = fall; down[c] = m; }
      }
      if (level[m] < Infinity) continue;
      level[m] = Math.max(h[m], level[c], 0);
      down[m] = c;
      if (level[m] > h[m]) {
        if (basin[c] < 0) basins.push({ level: level[m] - 0.012, depth: 0, size: 0 });
        const b = basins[basin[m] = basin[c] < 0 ? basins.length - 1 : basin[c]];
        b.depth = Math.max(b.depth, level[m] - h[m]);
        b.size += area[m];
      }
      push(m);
    }
  }
  /* The bare ground's rim can be lower than the rough ground's */
  for (const c of order) {
    const b = basins[basin[c]];
    if (b) for (let k = 0; k < 8; k++) { const m = around[c * 8 + k]; if (basins[basin[m]] !== b) b.level = Math.min(b.level, Math.max(ground[c], ground[m]) - 0.004); }
  }
  const surface = new Float32Array(cells), lake = new Float32Array(cells); // Height above the sea; basin steradians
  const water = new Int32Array(cells).fill(-1), sizes = [...seas, ...basins].map((w) => w.size); // water indexes sizes
  seas.forEach(({ members }, n) => { for (const c of members) water[c] = n; });
  for (const c of order) {
    const b = basins[basin[c]];
    if (b && b.depth > LAKE_DEPTH && b.size > LAKE_AREA && b.level > 0 && ground[c] < b.level) { lake[c] = b.size; surface[c] = b.level; water[c] = seas.length + basin[c]; }
  }
  return { at, h, ground, area, around, down, order, surface, lake, level, water, sizes };
}

const toHalf = (() => {
  const float = new Float32Array(1), bits = new Uint32Array(float.buffer);
  return (v) => { float[0] = v; const b = bits[0], e = (b >>> 23 & 255) - 112; return b >>> 16 & 0x8000 | (e <= 0 ? 0 : e << 10 | b >>> 13 & 1023); };
})();

/* Rows of [ x, y, z, half width, floodplain reach, floodplain strength, valley 0–1 ] */
function trace(height, amount, salt, { at, h, ground, area, around, down, order, surface, lake, level, water, sizes }) {
  const cells = down.length, flow = new Float32Array(cells), long = new Uint16Array(cells), stem = new Int32Array(cells).fill(-1);
  for (let n = order.length; n--;) {
    const c = order[n], d = down[c];
    flow[c] += area[c] * (0.3 + Math.min(1, Math.max(0, h[c])));
    flow[d] += flow[c];
    long[d] = Math.max(long[d], long[c] + 1);
    if (stem[d] < 0 || flow[c] > flow[stem[d]]) stem[d] = c;
  }

  /* The least flow that shows a side stream, and that reaches a shore */
  const branch = 0.02 * 0.025 ** amount, mouth = 0.035 * 0.06 ** amount, open = (c) => lake[c] || down[c] < 0;
  const shown = new Uint8Array(cells), rivers = [], ups = new Uint8Array(cells), since = new Uint8Array(cells).fill(9), feeder = new Int32Array(cells).fill(-1), mouths = [];
  const apart = (a, b) => Math.hypot(at[a * 3] - at[b * 3], at[a * 3 + 1] - at[b * 3 + 1], at[a * 3 + 2] - at[b * 3 + 2]);
  const brooks = new Set();
  /* A small lake or sea ringed with short brooks looks like it has legs */
  const crowds = (c) => {
    const w = water[down[c]];
    return sizes[w] < 0.05 && flow[c] < 12 * mouth && (long[c] < 40 || brooks.has(w) || !brooks.add(w));
  };
  /* Cells to the nearest lake along the stem */
  const near = new Uint8Array(cells).fill(99);
  for (let n = order.length; n--;) { const c = order[n]; if (!lake[c] && stem[c] >= 0) near[c] = lake[stem[c]] ? 0 : Math.min(99, near[stem[c]] + 1); }
  for (const c of order.filter((c) => !lake[c] && open(down[c]) && flow[c] > mouth && (long[c] > 14 || flow[c] > 3 * mouth)).sort((a, b) => flow[b] - flow[a])) {
    if ((flow[c] > 6 * mouth || mouths.every((m) => apart(c, m) > (lake[down[c]] ? 0.25 : 0.055))) && !crowds(c)) mouths.push(c);
  }
  for (const c of mouths) shown[c] = 1;
  const peak = new Float32Array(cells); // The highest ground on the way down
  for (const c of order) {
    peak[c] = lake[c] ? 0 : Math.max(ground[c], open(down[c]) ? 0 : peak[down[c]]);
    const d = down[c], x = at[c * 3], y = at[c * 3 + 1], z = at[c * 3 + 2];
    if (lake[c]) continue;
    if (open(d)) { if (!shown[c]) continue; if (lake[d]) near[c] = 0; }
    else {
      if (!shown[d]) continue;
      const local = branch * 2 ** Math.max(-1.5, Math.min(1.5, 3 * noise(x * 3, y * 3, z * 3, salt + 70) + 1.5 * noise(x * 7, y * 7, z * 7, salt + 71)));
      /* Side streams close together along a stem read as a comb */
      if (flow[c] < (c === stem[d] ? Math.min(branch, local) : Math.max(local, (since[d] < 9 ? 0.3 : 0.03) * flow[d], long[c] > 14 ? 0 : 1))) continue;
      near[c] = Math.min(near[c], near[d] + 1);
      if (c !== stem[d] && near[d] < 8 && flow[c] < 0.3 * flow[d]) continue;
      /* No stream climbs a range; a big river may cross a low pass */
      if (peak[d] - ground[c] > 0.07 + 0.2 * Math.min(1, flow[c] / 0.1)) continue;
      since[c] = Math.min(9, since[d] + 1);
      if (c !== stem[d]) since[d] = since[c] = 0;
      ups[d]++;
      if (feeder[d] < 0 || flow[c] > flow[feeder[d]]) feeder[d] = c;
    }
    shown[c] = 1;
    rivers.push(c);
  }
  const low = ground.slice(); // The lowest ground upstream along the stem
  for (let n = rivers.length; n--;) { const c = rivers[n], u = stem[c]; if (u >= 0 && shown[u] && !lake[u]) low[c] = Math.min(ground[c], low[u]); }
  const lead = (c) => stem[c] >= 0 && shown[stem[c]] ? stem[c] : -1, fed = (c) => stem[c] >= 0 && lake[stem[c]];

  /* Half width in radians; flat is 0–1; age is cells from the source */
  const width = new Float32Array(cells), flat = new Float32Array(cells), age = new Float32Array(cells);
  for (let n = rivers.length; n--;) {
    const c = rivers[n];
    age[c] = ups[c] > 1 || fed(c) ? 99 : ups[c] ? age[feeder[c]] + 1 : 0;
    width[c] = Math.min(0.042, (0.006 + 0.009 * amount) * (flow[c] / 0.05) ** 0.5) * (0.03 + 0.97 * cubic(clamp01(age[c] / (7 + 6 * (cellHash(c, 3, 4, salt) & 1023) / 1023))));
    let a = c, b = c;
    for (let k = 0; k < 4; k++) { if (lead(a) >= 0) a = lead(a); if (!open(down[b])) b = down[b]; }
    flat[c] = 1 - cubic(clamp01(((level[a] - level[b]) / Math.max(apart(a, b), 0.01) - 0.4) / 3));
  }

  for (let pass = 0; pass < 6; pass++) for (const c of rivers) if (!open(down[c])) flat[c] = (flat[c] + flat[down[c]]) / 2;

  const spot = at.slice();
  for (let pass = 0; pass < 14; pass++) {
    const from = spot.slice();
    /* A channel can't turn tighter than its width */
    for (const c of rivers) if (pass < 3 + width[c] * 700) { const u = lead(c) < 0 ? c : lead(c), d = down[c]; for (let a = 0; a < 3; a++) spot[c * 3 + a] = (from[u * 3 + a] + 2 * from[c * 3 + a] + from[d * 3 + a]) / 4; }
  }
  /* 1 for a big lowland river, which gets long bends along its stem */
  const major = (c) => flat[c] * cubic(clamp01((width[c] - 0.002) / 0.006)), straight = spot.slice();
  for (const c of rivers) {
    const o = c * 3, x = straight[o], y = straight[o + 1], z = straight[o + 2];
    const shift = [0, 1, 2].map((a) => (1 - 0.67 * major(c)) * (noise(x * 22 + 0.37, y * 22 + 0.71, z * 22 + 0.13, salt + 40 + a) * 0.024 + noise(x * 60, y * 60, z * 60, salt + 50 + a) * 0.008 * clamp01(1 - width[c] / 0.012)));
    const rise = height(x, y, z) + 0.03, free = height(x + shift[0], y + shift[1], z + shift[2]) < rise ? 1 : height(x + shift[0] / 3, y + shift[1] / 3, z + shift[2] / 3) < rise ? 0.33 : 0;
    for (let a = 0; a < 3; a++) spot[o + a] += shift[a] * free;
  }
  for (const start of rivers) {
    if (!open(down[start]) && lead(down[start]) === start) continue;
    const chain = [];
    for (let c = start; c >= 0; c = lead(c)) chain.push(c);
    let phase = (cellHash(start, 5, 6, salt) & 1023) / 163;
    for (let n = 1; n < chain.length - 1; n++) {
      const o = chain[n] * 3, p = chain[n - 1] * 3, q = chain[n + 1] * 3, w = width[chain[n]], tx = straight[p] - straight[q], ty = straight[p + 1] - straight[q + 1], tz = straight[p + 2] - straight[q + 2], l = Math.hypot(tx, ty, tz) || 1;
      phase += l / 2 * 6.283 / Math.max(0.045, 14 * w);
      const x = straight[o], y = straight[o + 1], z = straight[o + 2], ends = clamp01(Math.min(n, chain.length - 1 - n) / (0.15 * chain.length));
      let push = Math.sin(phase) * Math.min(0.018, 2.5 * w) * major(chain[n]) * ends / l;
      const side = [y * tz - z * ty, z * tx - x * tz, x * ty - y * tx], ground = height(x, y, z);
      for (let k = 0; k < 3 && height(x + side[0] * push, y + side[1] * push, z + side[2] * push) > ground + 0.05; k++) push /= 2;
      for (let a = 0; a < 3; a++) spot[o + a] += side[a] * push;
    }
  }

  const middle = (c, d) => [0, 1, 2].map((a) => (spot[c * 3 + a] + spot[d * 3 + a]) / 2), point = (c) => [0, 1, 2].map((a) => spot[c * 3 + a]);

  /* Deltas; a steep shore has no room for one */
  const fans = [], unit = (p) => { const l = Math.hypot(...p); return p.map((v) => v / l); };
  for (const c of mouths.filter((c) => flat[c] > 0.02 && width[c] > 0.005 && (!lake[down[c]] || lake[down[c]] > 0.05)).slice(0, Math.round(1 + 17 * amount))) {
    const shore = lake[down[c]] ? surface[down[c]] : 0, reach = 0.05 + 2.2 * width[c];
    let apex = c, seed = c;
    while (lead(apex) >= 0 && apart(apex, c) < reach) apex = lead(apex);
    if (apart(apex, c) < 0.6 * reach) continue;
    const random = () => (cellHash(seed++, 7, 8, salt) & 1023) / 1023, p = unit(point(apex)), far = point(c), along = p[0] * far[0] + p[1] * far[1] + p[2] * far[2];
    const out = unit(far.map((v, a) => v - p[a] * along)), turn = [0, 1, 2].map((a) => p[(a + 1) % 3] * out[(a + 2) % 3] - p[(a + 2) % 3] * out[(a + 1) % 3]);
    const at = (g, r) => unit(p.map((v, a) => v + (out[a] * Math.cos(g) + turn[a] * Math.sin(g)) * r)), spread = 0.7 + 0.5 * random(), tips = [];
    for (const lean of [-1.15, -0.75, -0.35, 0.35, 0.75, 1.15]) {
      const g = (lean + 0.25 * (random() - 0.5)) * spread;
      for (let r = 0.4 * reach; r < 2 * reach; r += 0.005) {
        const rise = height(...at(g, r)) - shore;
        if (rise > 0.25) break;
        if (rise < 0) { tips.push([g, r + 0.02]); break; }
      }
    }
    if (tips.length < 2) continue;
    fans.push({ c, at, tips, random, w: width[apex] });
    for (let a = c; a !== apex; a = lead(a)) { width[a] *= 0.55; flat[a] = 0; }
  }

  const steps = new Uint16Array(cells), braid = new Float32Array(cells), side = new Float32Array(cells * 3);
  for (const c of rivers) steps[c] = open(down[c]) || stem[down[c]] !== c ? 0 : steps[down[c]] + 1;
  for (let n = rivers.length, from = new Uint16Array(cells); n--;) {
    const c = rivers[n], o = c * 3;
    from[c] = lead(c) < 0 ? 0 : from[lead(c)] + 1;
    let a = c, b = c;
    for (let k = 0; k < 4; k++) { if (lead(a) >= 0) a = lead(a); if (!open(b)) b = down[b]; }
    const p = b * 3, q = a * 3;
    const x = spot[o], y = spot[o + 1], z = spot[o + 2], tx = spot[p] - spot[q], ty = spot[p + 1] - spot[q + 1], tz = spot[p + 2] - spot[q + 2], l = Math.hypot(tx, ty, tz) || 1;
    side[o] = (y * tz - z * ty) / l; side[o + 1] = (z * tx - x * tz) / l; side[o + 2] = (x * ty - y * tx) / l;
    braid[c] = cubic(clamp01((width[c] - 0.006) / 0.009)) * cubic(clamp01(flat[c] * 2.5)) * clamp01(steps[c] / 5) * clamp01(from[c] / 5) * cubic(clamp01(1.1 + 2.2 * noise(spot[o] * 7, spot[o + 1] * 7, spot[o + 2] * 7, salt + 74)));
  }
  const weave = (c, k, layer) => noise(spot[c * 3] * 17 + k * 5.31, spot[c * 3 + 1] * 17, spot[c * 3 + 2] * 17, salt + layer);
  const strand = (c, k) => { const off = braid[c] * (k ? [0, 2.4, -2.4, 0.6][k] + 5 * weave(c, k, 75) : 1.6 * weave(c, k, 75)) * width[c]; return [0, 1, 2].map((a) => spot[c * 3 + a] + side[c * 3 + a] * off); };
  const thick = (c, k) => width[c] * (k ? 0.42 * Math.min(1, 3 * braid[c]) * (1 + 1.2 * weave(c, k, 76)) : 1 - 0.5 * braid[c]);

  const curves = [], STEPS = 3;
  const run = (c, a, b, e, w0, w1, fan) => {
    const rows = [];
    for (let n = 0; n <= STEPS; n++) {
      const t = n / STEPS, p = [0, 1, 2].map((k) => a[k] * (1 - t) * (1 - t) + b[k] * 2 * t * (1 - t) + e[k] * t * t), l = Math.hypot(...p), x = p[0] / l, y = p[1] / l, z = p[2] / l;
      const w = (w0 + (w1 - w0) * t) * (1 + 0.4 * noise(x * 24, y * 24, z * 24, salt + 72));
      rows.push([x, y, z, w, (fan ?? Math.min(0.09, 0.008 + width[c] * (1 + 1.5 * flat[c] + 2 * braid[c]))) * (1 + 0.6 * noise(x * 16, y * 16, z * 16, salt + 73)),
        fan ? 1 : fan === 0 ? 0 : clamp01(w / 0.001) * (0.4 + 0.6 * flat[c] * cubic(clamp01((width[c] - 0.003) / 0.009))), fan >= 0 ? 0 : clamp01((ground[c] - low[c]) / 0.05 + (ground[c] - 0.35) * Math.max(0, width[c] - 0.003) / 0.001) * clamp01(w / 0.003)]);
    }
    curves.push(rows);
  };
  const fork = ({ c, at, random }, from, tips, w, start) => {
    if (!tips.length) return;
    const mean = (k) => tips.reduce((sum, tip) => sum + tip[k], 0) / tips.length, g = mean(0), r = mean(1), end = tips.length < 2 ? 1 : start + (1 - start) * (0.3 + 0.25 * random()), to = at(g, r * end);
    run(c, from, at(g + 0.5 * (random() - 0.5), r * (start + end) / 2), to, w, w * 0.85, 0.025 + 0.8 * w);
    if (tips.length < 2) return;
    const cut = 1 + Math.floor(random() * (tips.length - 1) * 0.99), share = 0.35 + 0.3 * random();
    fork({ c, at, random }, to, tips.slice(0, cut), w * share ** 0.6, end);
    fork({ c, at, random }, to, tips.slice(cut), w * (1 - share) ** 0.6, end);
  };
  for (const fan of fans) for (const half of [fan.tips.filter((tip) => tip[0] < 0), fan.tips.filter((tip) => tip[0] > 0)]) fork(fan, fan.at(0, 0), half, fan.w * 0.6, 0);
  const oxbow = (c) => {
    const roll = cellHash(c, 9, 10, salt), w = width[c];
    if (braid[c] < 0.3 || (roll & 15) > 1) return;
    const p = point(c), across = [0, 1, 2].map((a) => side[c * 3 + a] * (roll & 16 ? 1 : -1)), along = [0, 1, 2].map((a) => p[(a + 1) % 3] * across[(a + 2) % 3] - p[(a + 2) % 3] * across[(a + 1) % 3]), r = 0.006 + 0.25 * w, away = 2.6 * w + r;
    const at = (turn, size) => p.map((v, a) => v + across[a] * (away + r * size * Math.cos(turn)) + along[a] * r * size * Math.sin(turn));
    for (const [from, to, w0, w1] of [[-2.2, -0.9, 0, 1], [-0.9, 0.4, 1, 1], [0.4, 1.8, 1, 0]]) run(c, at(from, 1), at((from + to) / 2, 1.25), at(to, 1), 0.0035 * w0, 0.0035 * w1, 0);
  };
  const above = new Map();
  for (const c of rivers) if (!open(down[c])) above.set(down[c], [...above.get(down[c]) ?? [], c]);
  for (let n = rivers.length; n--;) {
    const c = rivers[n], d = down[c], end = middle(c, d), here = point(c);
    if (fed(c)) run(c, point(stem[c]), here, end, width[c], width[c]);
    else if (!ups[c]) run(c, here, here, end, width[c], width[c]);
    for (const u of above.get(c) ?? []) {
      if (u !== stem[c] || braid[u] + braid[c] + braid[d] === 0) { run(c, middle(u, c), here, end, width[u], u === stem[c] ? width[c] : width[u]); continue; }
      const half = (p, q) => p.map((v, a) => (v + q[a]) / 2);
      for (let k = 0; k < 4; k++) run(c, half(strand(u, k), strand(c, k)), strand(c, k), half(strand(c, k), open(d) ? point(d) : strand(d, k)), (thick(u, k) + thick(c, k)) / 2, open(d) ? thick(c, k) : (thick(c, k) + thick(d, k)) / 2, k ? 0 : undefined);
    }
    oxbow(c);
    if (!open(d)) continue;
    /* Runs past the shore, so no mouth stops short of the drawn one */
    let deep = d;
    for (let n = 0; n < 8; n++) for (let k = 0, from = deep; k < 8; k++) if (h[around[from * 8 + k]] < h[deep]) deep = around[from * 8 + k];
    run(c, end, point(d), point(deep), width[c], 0);
  }
  return curves;
}

function paint(map, a, b) {
  const { size, dir, bank, half, plain, valley } = map, last = size - 1;
  const ax = a[0], ay = a[1], az = a[2], wa = a[3], ex = b[0] - ax, ey = b[1] - ay, ez = b[2] - az, wide = b[3] - wa, ee = ex * ex + ey * ey + ez * ez + 1e-12;
  const pass = 0.016 + 2 * Math.max(wa, b[3]), cut = Math.max(a[6], b[6]) > 0.02, reach = Math.max(0.006 + Math.max(wa, b[3]), cut ? pass : 0, Math.max(a[5], b[5]) > 0.05 ? Math.max(wa + a[4], b[3] + b[4]) : 0), mx = ax + ex / 2, my = ay + ey / 2, mz = az + ez / 2, l = Math.abs(mx) + Math.abs(my) + Math.abs(mz), fold = Math.max(0, -my / l), side = (v) => (v < 0 ? -1 : 1);
  const u = mx / l + side(mx) * fold, v = mz / l + side(mz) * fold, ci = Math.round((u + 1) / 2 * last), cj = Math.round((v + 1) / 2 * last);
  /* Search radius in texels; the two axes swap in the square's folded half */
  const across = (p) => ((reach + Math.sqrt(ee) / 2) * Math.hypot(1 - Math.abs(p) / l, 1.415 * p / l) / l) * last / 2 * 1.1 + 1;
  const si = Math.ceil(across(my < 0 ? mz : mx)), sj = Math.ceil(across(my < 0 ? mx : mz));
  for (let dj = -sj; dj <= sj; dj++) for (let di = -si; di <= si; di++) {
    let i = ci + di, j = cj + dj;
    if (i < 0 || i > last) { i = i < 0 ? -i : 2 * last - i; j = last - j; }
    if (j < 0 || j > last) { j = j < 0 ? -j : 2 * last - j; i = last - i; }
    const n = j * size + i, qx = dir[n * 3] - ax, qy = dir[n * 3 + 1] - ay, qz = dir[n * 3 + 2] - az, t = Math.max(0, Math.min(1, (qx * ex + qy * ey + qz * ez) / ee));
    const rx = qx - ex * t, ry = qy - ey * t, rz = qz - ez * t, dd = rx * rx + ry * ry + rz * rz;
    if (dd > reach * reach) continue;
    const w = wa + wide * t, off = Math.sqrt(dd) - Math.max(w, 0.0009), up = Math.max(0, off), extent = a[4] + (b[4] - a[4]) * t;
    if (up < extent) plain[n] = Math.max(plain[n], (a[5] + (b[5] - a[5]) * t) * (1 - cubic(up / extent)));
    if (off < bank[n]) { bank[n] = off; half[n] = w; }
    if (cut && dd < pass * pass) valley[n] = Math.max(valley[n], (a[6] + (b[6] - a[6]) * t) * (1 - cubic(Math.sqrt(dd) / pass)));
  }
}

/* Four half floats per texel: radians to the bank (negative in water), half width, wet lowland 0–1, valley 0–1. A lake is a very wide river. */
export function buildRivers(terrain, size = MAP_SIZE) {
  const height = createHeight(terrain), salt = Math.trunc(terrain.terrainSeed), land = drain(height, salt), texels = size * size;
  const map = { size, dir: new Float32Array(texels * 3), bank: new Float32Array(texels).fill(FAR), half: new Float32Array(texels), plain: new Float32Array(texels), valley: new Float32Array(texels) }, { dir, bank, half, plain, valley } = map;
  for (let j = 0, n = 0; j < size; j++) for (let i = 0; i < size; i++, n += 3) toSphere(i * 2 / (size - 1) - 1, j * 2 / (size - 1) - 1, dir, n);
  for (const rows of trace(height, terrain.rivers, salt, land)) for (let r = 1; r < rows.length; r++) paint(map, rows[r - 1], rows[r]);

  /* Lake shores follow the ground at texel detail, so the basin and its neighbor cells need full heights */
  const { around, surface, lake } = land, shore = new Float32Array(GRID * GRID).fill(-1), heights = new Float32Array(texels).fill(NaN);
  for (let c = 0; c < shore.length; c++) if (lake[c]) { shore[c] = surface[c]; for (let k = 0; k < 8; k++) if (!lake[around[c * 8 + k]]) shore[around[c * 8 + k]] = surface[c]; }
  const shoreAt = (n) => shore[Math.floor((Math.floor(n / size) + 0.5) * GRID / size) * GRID + Math.floor((n % size + 0.5) * GRID / size)];
  for (let n = 0; n < texels; n++) {
    const level = shoreAt(n);
    if (level < 0) continue;
    heights[n] = height(dir[n * 3], dir[n * 3 + 1], dir[n * 3 + 2]) - level;
  }
  for (let n = 0; n < texels; n++) if (heights[n] === heights[n]) {
    const i = n % size, x = heights[i ? n - 1 : n + 1], y = heights[n < size ? n + size : n - size], steep = Math.hypot(heights[n] - x, heights[n] - y) * size / 3, beach = heights[n] / (steep > 0.5 ? steep : 0.5);
    if (beach < 0 || beach < bank[n]) { bank[n] = Math.min(bank[n], beach); half[n] = 0.1; }
  }
  /* Each point on the square's edge has two texels, and a river reaches only one */
  const last = size - 1;
  for (let k = 0; k < size; k++) for (const [n, m] of [[k, last - k], [last * size + k, last * size + last - k], [k * size, (last - k) * size], [k * size + last, (last - k) * size + last]]) {
    if (bank[m] < bank[n]) { bank[n] = bank[m]; half[n] = half[m]; }
    plain[n] = Math.max(plain[n], plain[m]);
    valley[n] = Math.max(valley[n], valley[m]);
  }
  const out = new Uint16Array(texels * 4);
  for (let n = 0; n < texels; n++) { out[n * 4] = toHalf(bank[n]); out[n * 4 + 1] = toHalf(half[n]); out[n * 4 + 2] = toHalf(plain[n]); out[n * 4 + 3] = toHalf(valley[n]); }
  return out;
}

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  self.onmessage = ({ data }) => { const map = buildRivers(data); self.postMessage(map, [map.buffer]); };
}
