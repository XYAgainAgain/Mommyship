/* No Three.js here: the 2D map runs without it */
import { createRng, hashString } from './rng.js';
import { angularSpeed } from './orbital.js';

const PERM = new Uint8Array(512);
const GRAD3 = [
  [1, 1, 0], [-1, 1, 0], [1, -1, 0], [-1, -1, 0],
  [1, 0, 1], [-1, 0, 1], [1, 0, -1], [-1, 0, -1],
  [0, 1, 1], [0, -1, 1], [0, 1, -1], [0, -1, -1],
];

function initPerlin(seed) {
  const rng = createRng(seed);
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p[i] = i;
  for (let i = 255; i > 0; i--) {
    const j = (rng.next() * (i + 1)) | 0;
    const tmp = p[i];
    p[i] = p[j];
    p[j] = tmp;
  }
  for (let i = 0; i < 512; i++) PERM[i] = p[i & 255];
}

function fade(t) { return t * t * t * (t * (t * 6 - 15) + 10); }
function lerp(a, b, t) { return a + t * (b - a); }
function dot3(g, x, y, z) { return g[0] * x + g[1] * y + g[2] * z; }

function noise3d(x, y, z) {
  const X = Math.floor(x) & 255;
  const Y = Math.floor(y) & 255;
  const Z = Math.floor(z) & 255;
  x -= Math.floor(x);
  y -= Math.floor(y);
  z -= Math.floor(z);
  const u = fade(x);
  const v = fade(y);
  const w = fade(z);
  const A = PERM[X] + Y;
  const AA = PERM[A] + Z;
  const AB = PERM[A + 1] + Z;
  const B = PERM[X + 1] + Y;
  const BA = PERM[B] + Z;
  const BB = PERM[B + 1] + Z;
  return lerp(
    lerp(
      lerp(dot3(GRAD3[PERM[AA] % 12], x, y, z), dot3(GRAD3[PERM[BA] % 12], x - 1, y, z), u),
      lerp(dot3(GRAD3[PERM[AB] % 12], x, y - 1, z), dot3(GRAD3[PERM[BB] % 12], x - 1, y - 1, z), u),
      v,
    ),
    lerp(
      lerp(dot3(GRAD3[PERM[AA + 1] % 12], x, y, z - 1), dot3(GRAD3[PERM[BA + 1] % 12], x - 1, y, z - 1), u),
      lerp(dot3(GRAD3[PERM[AB + 1] % 12], x, y - 1, z - 1), dot3(GRAD3[PERM[BB + 1] % 12], x - 1, y - 1, z - 1), u),
      v,
    ),
    w,
  );
}

function noise2d(x, y) { return noise3d(x, y, 0); }

export function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

const INNER_R = 100;
const OUTER_R = 220;
const PEAK_LO = 140;
const PEAK_HI = 180;
const GAP_ANGLE = Math.atan2(125, 71);
const GAP_HALF_WIDTH = 0.35;
const GAP_MIN_DENSITY = 0.15;
const EXCLUSION_DEFAULT = 18;
const BODY_SCAN_INNER = 80;
const BODY_SCAN_OUTER = 250;
const HYPERLANE_HALF_WIDTH = 8;

export const MEGA_COLL_R = 0.47;
const BIG_COLL_R = 0.39;
export const LIL_COLL_R = 0.29;
export const COLL_RADIUS_MAP = { big: BIG_COLL_R, lil: LIL_COLL_R };
const MEGA_CLEAR_R = 0.56;
const STEER_REACH = 1.35;
const STEER_MIN_STEP = 0.02;

const LILGUY_SPARES = 200;

export const MEGA_SEEDS = [1, 3, 9, 16, 4];
export const BIG_SEEDS = [69, 138, 207, 276, 345, 552, 621, 28980];
export const LIL_SEEDS = [23, 4761, 414, 690];

const BIGBOI = {
  count: 4000,
  sizeMin: 1.5, sizeMax: 4.0,
  seed: 'nevertellmetheodds',
};

export const LILGUY = {
  count: 11000,
  sizeMin: 0.3, sizeMax: 1.2,
  seed: 372021,
};

const MEGA = {
  count: 5,
  sizeMin: 10.0, sizeMax: 18.0,
  seed: 'absoluteunit',
};

function radialDensity(r) {
  const rampUp = smoothstep(INNER_R, PEAK_LO, r);
  const rampDown = 1.0 - smoothstep(PEAK_HI, OUTER_R, r);
  return rampUp * rampDown;
}

function cowardGap(theta) {
  const diff = Math.atan2(Math.sin(theta - GAP_ANGLE), Math.cos(theta - GAP_ANGLE));
  const gapFactor = smoothstep(0.0, GAP_HALF_WIDTH, Math.abs(diff));
  return GAP_MIN_DENSITY + (1.0 - GAP_MIN_DENSITY) * gapFactor;
}

function distToSegmentSq(px, pz, ax, az, bx, bz) {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 0.001) return (px - ax) * (px - ax) + (pz - az) * (pz - az);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq));
  const projX = ax + t * dx;
  const projZ = az + t * dz;
  return (px - projX) * (px - projX) + (pz - projZ) * (pz - projZ);
}

function buildExclusionZones(data) {
  const circles = [];
  const segments = [];
  const bodies = data.bodies || {};

  const maxChildRadius = {};
  for (const [, body] of Object.entries(bodies)) {
    if (!body.parentId) continue;
    const a = body.orbital?.a || (body.orbital?.order || 1) * 2.0;
    maxChildRadius[body.parentId] = Math.max(maxChildRadius[body.parentId] || 0, a);
  }

  for (const [id, body] of Object.entries(bodies)) {
    if (!body.position) continue;
    const x = body.position.x;
    const z = body.position.z;
    const r = Math.sqrt(x * x + z * z);
    if (r < BODY_SCAN_INNER || r > BODY_SCAN_OUTER) continue;
    const radius = Math.max(EXCLUSION_DEFAULT, (maxChildRadius[id] || 0) + 8);
    circles.push({ x, z, r2: radius * radius });
  }

  const hyperlanes = data.hyperlanes || {};
  for (const [, hl] of Object.entries(hyperlanes)) {
    const from = bodies[hl.fromId];
    const to = bodies[hl.toId];
    if (!from?.position || !to?.position) continue;
    segments.push({
      ax: from.position.x, az: from.position.z,
      bx: to.position.x, bz: to.position.z,
    });
  }

  return { circles, segments };
}

function inExclusionZone(x, z, zones) {
  for (const c of zones.circles) {
    const dx = x - c.x;
    const dz = z - c.z;
    if (dx * dx + dz * dz < c.r2) return true;
  }
  const hw2 = HYPERLANE_HALF_WIDTH * HYPERLANE_HALF_WIDTH;
  for (const s of zones.segments) {
    if (distToSegmentSq(x, z, s.ax, s.az, s.bx, s.bz) < hw2) return true;
  }
  return false;
}

function generatePositions(count, rng, exclusionZones) {
  const offsets = new Float32Array(count * 3);
  const timeOffsets = new Float32Array(count);
  const radii = new Float32Array(count);
  const tints = new Float32Array(count);

  let placed = 0;
  let attempts = 0;
  const maxAttempts = count * 40;

  while (placed < count && attempts < maxAttempts) {
    attempts++;
    const r = INNER_R + (OUTER_R - INNER_R) * Math.pow(rng.next(), 0.7);
    const theta = rng.next() * Math.PI * 2;
    const x = r * Math.cos(theta);
    const z = r * Math.sin(theta);

    const rd = radialDensity(r);
    const edgeMod = 0.7 + 0.3 * (noise2d(theta * 2.0, r * 0.01) * 0.5 + 0.5);
    const clump = 0.25 + 0.75 * smoothstep(-0.2, 0.6, noise3d(x * 0.025, 0, z * 0.025));
    const gap = cowardGap(theta);
    if (rng.next() > rd * edgeMod * clump * gap) continue;
    if (inExclusionZone(x, z, exclusionZones)) continue;

    const sigma = 3.0 + 5.0 * rd;
    offsets[placed * 3] = x;
    offsets[placed * 3 + 1] = rng.gauss() * sigma;
    offsets[placed * 3 + 2] = z;
    radii[placed] = r;
    tints[placed] = 0.7 + rng.next() * 0.3;
    timeOffsets[placed] = rng.next() * 100.0;
    placed++;
  }

  return { offsets, radii, tints, timeOffsets, placed };
}

function generateMegaPositions(count, rng, exclusionZones) {
  const offsets = new Float32Array(count * 3);
  const timeOffsets = new Float32Array(count);
  const radii = new Float32Array(count);
  const tints = new Float32Array(count);
  const megaPositions = [];

  let placed = 0;
  let attempts = 0;
  const maxAttempts = count * 2000;
  const minMegaSpacing = 60;

  while (placed < count && attempts < maxAttempts) {
    attempts++;
    const r = INNER_R + (OUTER_R - INNER_R) * Math.pow(rng.next(), 0.5);
    const theta = rng.next() * Math.PI * 2;
    const x = r * Math.cos(theta);
    const z = r * Math.sin(theta);

    const rd = radialDensity(r);
    const clump = 0.25 + 0.75 * smoothstep(-0.2, 0.6, noise3d(x * 0.025, 0, z * 0.025));
    const gap = cowardGap(theta);
    if (rd * clump * gap < 0.65) continue;
    if (inExclusionZone(x, z, exclusionZones)) continue;

    let tooClose = false;
    for (const mp of megaPositions) {
      const dx = x - mp.x;
      const dz = z - mp.z;
      if (dx * dx + dz * dz < minMegaSpacing * minMegaSpacing) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;

    offsets[placed * 3] = x;
    offsets[placed * 3 + 1] = rng.gauss() * 2.0;
    offsets[placed * 3 + 2] = z;
    radii[placed] = r;
    tints[placed] = 0.6 + rng.next() * 0.2;
    timeOffsets[placed] = rng.next() * 100.0;
    megaPositions.push({ x, z });
    placed++;
  }

  return { offsets, radii, tints, timeOffsets, placed };
}

function createPopData(cfg, rng, exclusionZones, megaMode, spareCount, archCount) {
  const { offsets, radii, tints, timeOffsets, placed } = megaMode
    ? generateMegaPositions(cfg.count, rng, exclusionZones)
    : generatePositions(cfg.count, rng, exclusionZones);

  const total = placed + (spareCount || 0);
  const scaleArr = new Float32Array(total);
  for (let i = 0; i < placed; i++) {
    scaleArr[i] = cfg.sizeMin + (cfg.sizeMax - cfg.sizeMin) * rng.next();
  }

  const offsetScaleArr = new Float32Array(total * 4);
  const animParamsArr = new Float32Array(total * 4);
  const angSpeedArr = new Float32Array(total);
  for (let i = 0; i < placed; i++) {
    offsetScaleArr[i * 4] = offsets[i * 3];
    offsetScaleArr[i * 4 + 1] = offsets[i * 3 + 1];
    offsetScaleArr[i * 4 + 2] = offsets[i * 3 + 2];
    offsetScaleArr[i * 4 + 3] = scaleArr[i];
    animParamsArr[i * 4] = timeOffsets[i];
    animParamsArr[i * 4 + 1] = radii[i];
    animParamsArr[i * 4 + 2] = tints[i];
    /* The Megas' map sprites are baked spinning forward */
    animParamsArr[i * 4 + 3] = megaMode || i % 2 ? 1.0 : -1.0;
    angSpeedArr[i] = angularSpeed(radii[i]);
  }
  for (let i = placed; i < total; i++) {
    animParamsArr[i * 4] = rng.next() * 100.0;
    animParamsArr[i * 4 + 1] = 160;
    animParamsArr[i * 4 + 2] = 1.0;
    animParamsArr[i * 4 + 3] = i % 2 ? 1.0 : -1.0;
    angSpeedArr[i] = angularSpeed(160);
  }

  const archetypeIdx = new Uint8Array(total);
  const seedHashArr = new Float32Array(total);
  const varRng = createRng((typeof cfg.seed === 'number' ? cfg.seed : hashString(cfg.seed)) ^ 0x51A7C31B);
  for (let i = 0; i < total; i++) {
    archetypeIdx[i] = megaMode ? i % archCount : Math.floor(varRng.next() * archCount);
    seedHashArr[i] = varRng.next();
  }

  return {
    count: placed,
    homes: offsets,
    steeredBy: new Uint8Array(placed),
    scales: scaleArr,
    offsetScale: offsetScaleArr,
    animParams: animParamsArr,
    detail: new Float32Array(total),
    angSpeedArr,
    archetypeIdx,
    seedHashArr,
    spareStart: placed,
    spareCount: spareCount || 0,
    quadEntries: null,
    quadMeshIdx: null,
    quadSlot: null,
  };
}

export function placeBelt(data) {
  initPerlin(42069);
  const zones = buildExclusionZones(data);
  return {
    mega: createPopData(MEGA, createRng(hashString(MEGA.seed)), zones, true, 0, MEGA_SEEDS.length),
    big: createPopData(BIGBOI, createRng(hashString(BIGBOI.seed)), zones, false, 0, BIG_SEEDS.length),
    lil: createPopData(LILGUY, createRng(LILGUY.seed), zones, false, LILGUY_SPARES, LIL_SEEDS.length),
  };
}

export function shouldMove({ offsetScale: os }, idx, x, y, z) {
  return Math.abs(os[idx * 4] - x) + Math.abs(os[idx * 4 + 1] - y) + Math.abs(os[idx * 4 + 2] - z) > STEER_MIN_STEP;
}

/* Inner radii orbit faster, so rocks slip past the Megas. move(popKey, i, x, y, z) puts a rock where it steers to. */
export function steerAroundMega(belt, m, rotationTime, move) {
  const { mega } = belt;
  const mx = mega.offsetScale[m * 4];
  const my = mega.offsetScale[m * 4 + 1];
  const mz = mega.offsetScale[m * 4 + 2];
  const orbitR = Math.hypot(mx, mz);
  for (const popKey of ['big', 'lil']) {
    const pop = belt[popKey];
    const { homes, steeredBy, scales, angSpeedArr } = pop;
    for (let i = 0; i < pop.count; i++) {
      if (scales[i] === 0) continue;
      const x = homes[i * 3];
      const y = homes[i * 3 + 1];
      const z = homes[i * 3 + 2];
      const clear = mega.scales[m] * MEGA_CLEAR_R + scales[i] * COLL_RADIUS_MAP[popKey];
      const reach = clear * STEER_REACH;
      let dist = Infinity;
      if (Math.abs(pop.animParams[i * 4 + 1] - orbitR) < reach && Math.abs(y - my) < reach) {
        const turn = rotationTime * (mega.angSpeedArr[m] - angSpeedArr[i]);
        const cosT = Math.cos(turn);
        const sinT = Math.sin(turn);
        const cx = mx * cosT - mz * sinT;
        const cz = mx * sinT + mz * cosT;
        dist = Math.max(1e-3, Math.hypot(x - cx, y - my, z - cz));
        if (dist < reach) {
          const push = (clear + dist * (1 - clear / reach)) / dist;
          steeredBy[i] = m + 1;
          move(popKey, i, cx + (x - cx) * push, my + (y - my) * push, cz + (z - cz) * push);
        }
      }
      if (dist >= reach && steeredBy[i] === m + 1) {
        steeredBy[i] = 0;
        move(popKey, i, x, y, z);
      }
    }
  }
}

/* The belt at T=0 */
export function mapBelt(data) {
  const belt = placeBelt(data);
  for (let m = 0; m < belt.mega.count; m++) {
    steerAroundMega(belt, m, 0, (popKey, i, x, y, z) => {
      if (shouldMove(belt[popKey], i, x, y, z)) belt[popKey].offsetScale.set([x, y, z], i * 4);
    });
  }
  return belt;
}
