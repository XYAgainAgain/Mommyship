/* Hybrid 3D and per-archetype impostor quad asteroid belt. */

import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { uniform, texture, float } from 'three/tsl';
import { createRng } from './rng.js';
import {
  main as asteroidVert,
  uTime as asteroidUTime,
  uCamRight as asteroidUCamRight,
  uCamUp as asteroidUCamUp,
} from './tsl/vert/asteroid.tsl.js';
import { main as asteroidFrag } from './tsl/frag/asteroid.tsl.js';
import { createRockMaterial, uRockTime } from './tsl/asteroid-rock.tsl.js';
import { buildBatch } from './rock-worker.js';
import { createRockGritTexture } from './rock-grit-bake.js';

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

function hashString(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) | 0;
  return h >>> 0;
}

function smoothstep(edge0, edge1, x) {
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

const DRIFT_ACTIVATION_R = 100;
const DRIFT_BELT_INNER = 80;
const DRIFT_BELT_OUTER = 240;
const DRIFT_MAX_ACTIVE = 500;
const DRIFT_SPEED_MIN = 0.03;
const DRIFT_SPEED_MAX = 0.15;
const DRIFT_RESTORE_K = 0.003;
const DRIFT_DAMPING = 0.97;
const DRIFT_MAX_VEL = 0.5;
const DRIFT_EASE_IN = 0.5;
const DRIFT_EASE_OUT = 2.0;
const DRIFT_REBUILD_INTERVAL = 30;
const COLL_RESTITUTION = 0.65;
const COLL_GRID_SIZE = 14;
const COLL_MAX_PER_FRAME = 4;
const MEGA_COLL_R = 0.47;
const BIG_COLL_R = 0.39;
const LIL_COLL_R = 0.29;
const COLL_RADIUS_MAP = { mega: MEGA_COLL_R, big: BIG_COLL_R, lil: LIL_COLL_R };
const ANIM_REVERSE_CHANCE_LIGHT = 0.6;
const ANIM_REVERSE_CHANCE_HEAVY = 0.3;
const COLLISION_COOLDOWN = 5.0;
const SPLIT_CHANCE = 0.4;
const SPLIT_MIN = 3;
const SPLIT_MAX = 5;
const LILGUY_SPARES = 200;
const SHARD_MAX_AGE = 28.0;
const SHARD_MAX_DIST = 130.0;

export const ASTEROID_MASS_MODEL = {
  lil: { density: 1.0, immovable: false },
  big: { density: 2.5, immovable: false },
  mega: { density: 12.0, immovable: true },
};

export function computeAsteroidMass(popKey, scale) {
  const tier = ASTEROID_MASS_MODEL[popKey] || ASTEROID_MASS_MODEL.lil;
  return tier.density * scale * scale * scale;
}

export const QUALITY_TIERS = {
  cinema: { limit: 500, allowLil: true },
  q0: { limit: 420, allowLil: true },
  q1: { limit: 240, allowLil: true },
  q2: { limit: 100, allowLil: false },
  q3: { limit: 0, allowLil: false },
};

const BIG_PROMO_R = 115;
const BIG_FULL_R = 85;
const LIL_PROMO_R = 55;
const LIL_FULL_R = 38;
const LIL_SPARE_PROMO_R = 85;
const FADE_IN_RATE = 2.8;
const FADE_OUT_RATE = 3.2;
const MEGA_MEAN_TARGET = 0.46;
const BIG_MEAN_TARGET = 0.39;
const LIL_MEAN_TARGET = 0.29;
const MAX_CAP_BIG = 250;
const MAX_CAP_LIL = 200;
const WORKER_TIMEOUT_MS = 20000;

const MEGA_SPEC = { scale: 0.85, detail: 3, craters: 1.4 };
const CRAGGY_SPEC = { scale: 0.85, detail: 0, craters: 1.4 };
const MEGA_SEEDS = [1, 3, 9, 16, 4];
const BIG_SEEDS = [69, 138, 207, 276, 345, 552, 621, 28980];
const LIL_SEEDS = [23, 4761, 414, 690];
const QUAD_ATLAS = { columns: 10, rows: 6, totalFrames: 60 };
const BIG_QUAD_SIZE = 1.40;
const BIG_QUAD_FPS = 6;
const LIL_QUAD_SIZE = 1.0;
const LIL_QUAD_FPS = 10;

const BIGBOI = {
  count: 4000,
  sizeMin: 1.5, sizeMax: 4.0,
  seed: 'nevertellmetheodds',
};

const LILGUY = {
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

function asteroidAngularSpeed(r) {
  return 0.06 + 0.008 / (r + 60.0) + 0.30 * Math.exp(-r * 0.05);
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

function clearMegaOverlaps(offsets, radii, scales, placed, megaSpheres, targetRadiusFactor) {
  if (!megaSpheres || megaSpheres.length === 0) return;
  for (let i = 0; i < placed; i++) {
    let x = offsets[i * 3];
    let y = offsets[i * 3 + 1];
    let z = offsets[i * 3 + 2];
    const rockR = scales[i] * targetRadiusFactor;
    let moved = false;
    for (const m of megaSpheres) {
      const dx = x - m.x;
      const dy = y - m.y;
      const dz = z - m.z;
      const minDist = m.r + rockR + 1.2;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 >= minDist * minDist) continue;
      const dist = Math.sqrt(d2);
      const nx = dist > 1e-4 ? dx / dist : 1;
      const ny = dist > 1e-4 ? dy / dist : 0;
      const nz = dist > 1e-4 ? dz / dist : 0;
      x = m.x + nx * minDist;
      y = m.y + ny * minDist;
      z = m.z + nz * minDist;
      moved = true;
    }
    if (moved) {
      offsets[i * 3] = x;
      offsets[i * 3 + 1] = y;
      offsets[i * 3 + 2] = z;
      radii[i] = Math.hypot(x, z);
    }
  }
}

let sceneRef = null;
let lightmapRef = null;
let gritTexture = null;
let megaGroup = null;
let bigGroup = null;
let lilGroup = null;
let bigQuadGroup = null;
let lilQuadGroup = null;
let megaEntries = [];
let bigEntries = [];
let lilEntries = [];

const populations = {};
const activeSet = new Map();
const deadSet = new Set();
const spareIndices = [];
const spareSet = new Set();
let driftActive = false;
let rebuildCounter = 0;

let qualityTier = 'q0';
let buildGen = 0;
let ready3D = false;
let lastRotationTime = 0;
let lastCameraPos = null;
const lastCamFwd = new THREE.Vector3(0, 0, -1);
let prevBigFades = new Map();
let prevLilFades = new Map();
let bigFadeState = new Map();
let lilFadeState = new Map();
let smoothedCutScore = 0;
let lastLodMs = 0;

function createPopData(cfg, rng, exclusionZones, megaMode, spareCount, archCount, megaSpheres, targetRadiusFactor) {
  const { offsets, radii, tints, timeOffsets, placed } = megaMode
    ? generateMegaPositions(cfg.count, rng, exclusionZones)
    : generatePositions(cfg.count, rng, exclusionZones);

  const total = placed + (spareCount || 0);
  const scaleArr = new Float32Array(total);
  for (let i = 0; i < placed; i++) {
    scaleArr[i] = cfg.sizeMin + (cfg.sizeMax - cfg.sizeMin) * rng.next();
  }
  if (!megaMode && megaSpheres) {
    clearMegaOverlaps(offsets, radii, scaleArr, placed, megaSpheres, targetRadiusFactor);
  }

  const offsetScaleArr = new Float32Array(total * 4);
  const animParamsArr = new Float32Array(total * 4);
  const fadeArr = new Float32Array(total);
  const angSpeedArr = new Float32Array(total);
  for (let i = 0; i < placed; i++) {
    offsetScaleArr[i * 4] = offsets[i * 3];
    offsetScaleArr[i * 4 + 1] = offsets[i * 3 + 1];
    offsetScaleArr[i * 4 + 2] = offsets[i * 3 + 2];
    offsetScaleArr[i * 4 + 3] = scaleArr[i];
    animParamsArr[i * 4] = timeOffsets[i];
    animParamsArr[i * 4 + 1] = radii[i];
    animParamsArr[i * 4 + 2] = tints[i];
    animParamsArr[i * 4 + 3] = 1.0;
    angSpeedArr[i] = asteroidAngularSpeed(radii[i]);
  }
  for (let i = placed; i < total; i++) {
    animParamsArr[i * 4] = rng.next() * 100.0;
    animParamsArr[i * 4 + 1] = 160;
    animParamsArr[i * 4 + 2] = 1.0;
    animParamsArr[i * 4 + 3] = 1.0;
    angSpeedArr[i] = asteroidAngularSpeed(160);
  }

  // Uniform scale keeps every 3D rock aligned with its baked archetype impostor.
  const archetypeIdx = new Uint8Array(total);
  const stretchArr = new Float32Array(total * 3);
  const seedHashArr = new Float32Array(total);
  const varRng = createRng((typeof cfg.seed === 'number' ? cfg.seed : hashString(cfg.seed)) ^ 0x51A7C31B);
  for (let i = 0; i < total; i++) {
    archetypeIdx[i] = megaMode ? i % archCount : Math.floor(varRng.next() * archCount);
    stretchArr[i * 3] = 1.0;
    stretchArr[i * 3 + 1] = 1.0;
    stretchArr[i * 3 + 2] = 1.0;
    seedHashArr[i] = varRng.next();
  }

  return {
    count: placed,
    scales: scaleArr,
    offsetScaleAttr: new THREE.InstancedBufferAttribute(offsetScaleArr, 4),
    animParamsAttr: new THREE.InstancedBufferAttribute(animParamsArr, 4),
    fadeAttr: new THREE.InstancedBufferAttribute(fadeArr, 1),
    angSpeedArr,
    archetypeIdx,
    stretchArr,
    seedHashArr,
    spareStart: placed,
    spareCount: spareCount || 0,
    quadEntries: null,
    quadMeshIdx: null,
    quadSlot: null,
  };
}

function createAsteroidQuadGroups(pop, { prefix, archCount, quadSize, fps, lightmap }) {
  const total = pop.offsetScaleAttr.count;
  const quadMeshIdx = new Uint8Array(total);
  const quadSlot = new Uint32Array(total);
  const counts = new Uint32Array(archCount);

  for (let i = 0; i < total; i++) {
    const m = pop.archetypeIdx[i] % archCount;
    quadMeshIdx[i] = m;
    quadSlot[i] = counts[m]++;
  }

  const group = new THREE.Group();
  const entries = [];
  const srcOS = pop.offsetScaleAttr.array;
  const srcAP = pop.animParamsAttr.array;
  const srcFade = pop.fadeAttr.array;

  for (let m = 0; m < archCount; m++) {
    const count = counts[m];
    const osArr = new Float32Array(count * 4);
    const apArr = new Float32Array(count * 4);
    const fadeArr = new Float32Array(count);

    const geo = new THREE.PlaneGeometry(quadSize, quadSize);
    const instGeo = new THREE.InstancedBufferGeometry();
    instGeo.index = geo.index;
    instGeo.attributes.position = geo.attributes.position;
    instGeo.attributes.uv = geo.attributes.uv;
    instGeo.instanceCount = count;

    const offsetScaleAttr = new THREE.InstancedBufferAttribute(osArr, 4);
    const animParamsAttr = new THREE.InstancedBufferAttribute(apArr, 4);
    const fadeAttr = new THREE.InstancedBufferAttribute(fadeArr, 1);
    instGeo.setAttribute('aOffsetScale', offsetScaleAttr);
    instGeo.setAttribute('aAnimParams', animParamsAttr);
    instGeo.setAttribute('aFade', fadeAttr);

    const url = `galaxy/textures/asteroids/${prefix}-${m}.webp`;
    const tex = new THREE.TextureLoader().load(url, undefined, undefined, () => {
      console.error('Asteroid sprite sheet failed to load:', url);
    });
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;

    const mat = new MeshBasicNodeMaterial();
    mat.positionNode = asteroidVert(
      uniform(float(QUAD_ATLAS.columns)),
      uniform(float(QUAD_ATLAS.rows)),
      uniform(float(QUAD_ATLAS.totalFrames)),
      uniform(float(fps)),
      texture(lightmap),
    );
    mat.fragmentNode = asteroidFrag(texture(tex));
    mat.side = THREE.DoubleSide;
    mat.depthWrite = true;
    mat.depthTest = true;
    mat.transparent = false;
    mat.polygonOffset = true;
    mat.polygonOffsetFactor = 1;
    mat.polygonOffsetUnits = 1;

    const mesh = new THREE.Mesh(instGeo, mat);
    mesh.frustumCulled = false;
    mesh.visible = count > 0;
    group.add(mesh);

    entries.push({ mesh, mat, tex, geo, offsetScaleAttr, animParamsAttr, fadeAttr, count });
  }

  for (let i = 0; i < total; i++) {
    const e = entries[quadMeshIdx[i]];
    const s = quadSlot[i];
    const osDst = e.offsetScaleAttr.array;
    const apDst = e.animParamsAttr.array;
    osDst[s * 4] = srcOS[i * 4];
    osDst[s * 4 + 1] = srcOS[i * 4 + 1];
    osDst[s * 4 + 2] = srcOS[i * 4 + 2];
    osDst[s * 4 + 3] = srcOS[i * 4 + 3];
    apDst[s * 4] = srcAP[i * 4];
    apDst[s * 4 + 1] = srcAP[i * 4 + 1];
    apDst[s * 4 + 2] = srcAP[i * 4 + 2];
    apDst[s * 4 + 3] = srcAP[i * 4 + 3];
    e.fadeAttr.array[s] = srcFade[i];
  }

  pop.quadEntries = entries;
  pop.quadMeshIdx = quadMeshIdx;
  pop.quadSlot = quadSlot;
  return group;
}

function disposeQuadEntries(group, pop) {
  if (!pop?.quadEntries) return;
  for (const e of pop.quadEntries) {
    if (group) group.remove(e.mesh);
    e.mesh.geometry.dispose();
    e.geo.dispose();
    e.mat.dispose();
    e.tex.dispose();
  }
  pop.quadEntries = null;
  pop.quadMeshIdx = null;
  pop.quadSlot = null;
}

function createShadowTexture(data, side) {
  const tex = new THREE.Data3DTexture(data, side, side, side);
  tex.format = THREE.RedFormat;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}

function createRockInstancedEntry(rock, maxInstances, {
  spinRate, grainDistFar, grainDistNear, withShadow, hashSeed, targetMeanRadius,
  gritBaseFreq, impostorTumble, poseSeed,
}) {
  const instGeo = new THREE.InstancedBufferGeometry();
  instGeo.setAttribute('position', new THREE.BufferAttribute(rock.positions, 3));
  instGeo.setAttribute('surface', new THREE.BufferAttribute(rock.surface, 4));
  instGeo.setIndex(new THREE.BufferAttribute(rock.index, 1));

  const offsetScaleAttr = new THREE.InstancedBufferAttribute(new Float32Array(maxInstances * 4), 4);
  const shapeScaleAttr = new THREE.InstancedBufferAttribute(new Float32Array(maxInstances * 4), 4);
  const spinParamsAttr = new THREE.InstancedBufferAttribute(new Float32Array(maxInstances * 4), 4);
  const tumbleAttr = new THREE.InstancedBufferAttribute(new Float32Array(maxInstances * 4), 4);
  offsetScaleAttr.setUsage(THREE.DynamicDrawUsage);
  shapeScaleAttr.setUsage(THREE.DynamicDrawUsage);
  spinParamsAttr.setUsage(THREE.DynamicDrawUsage);
  tumbleAttr.setUsage(THREE.DynamicDrawUsage);

  instGeo.setAttribute('aOffsetScale', offsetScaleAttr);
  instGeo.setAttribute('aShapeScale', shapeScaleAttr);
  instGeo.setAttribute('aSpinParams', spinParamsAttr);
  instGeo.setAttribute('aTumble', tumbleAttr);
  instGeo.instanceCount = 0;

  const shadowTexture = withShadow && rock.shadow ? createShadowTexture(rock.shadow, rock.shadowSide) : null;
  const { material } = createRockMaterial({
    lightmap: lightmapRef,
    gritTexture,
    gritBaseFreq,
    spinRate,
    grainDistFar,
    grainDistNear,
    withShadow: Boolean(shadowTexture),
    shadowTexture,
    shadowSide: rock.shadowSide || 1,
    hashSeed,
    impostorTumble,
    poseSeed,
  });

  const mesh = new THREE.Mesh(instGeo, material);
  mesh.frustumCulled = false;
  mesh.visible = false;

  const meanRadius = rock.meanRadius || (rock.reach * 0.72);
  const sizeScale = Math.min(targetMeanRadius / meanRadius, rock.fit * 1.65);

  return {
    mesh, instGeo, material, shadowTexture,
    offsetScaleAttr, shapeScaleAttr, spinParamsAttr, tumbleAttr,
    maxInstances,
    sizeScale,
    axis: rock.axis,
    count: 0,
  };
}

function disposeGroupEntries(group, entries) {
  for (const e of entries) {
    if (group) group.remove(e.mesh);
    e.instGeo.dispose();
    e.material.dispose();
    if (e.shadowTexture) e.shadowTexture.dispose();
  }
  entries.length = 0;
}

async function runWorkerJobs(jobs, reqId) {
  let worker;
  let timer;
  try {
    worker = new Worker(new URL('./rock-worker.js', import.meta.url), { type: 'module' });
    const rocks = await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Rock worker timeout')), WORKER_TIMEOUT_MS);
      worker.onmessage = (event) => {
        const data = event.data;
        if (!data || data.id !== reqId || !Array.isArray(data.rocks) || data.rocks.length !== jobs.length) {
          reject(new Error('Invalid rock worker reply'));
          return;
        }
        resolve(data.rocks);
      };
      worker.onerror = (event) => reject(event.error || new Error(event.message || 'Rock worker error'));
      worker.onmessageerror = () => reject(new Error('Rock worker message error'));
      worker.postMessage({ id: reqId, jobs });
    });
    return { reqId, rocks };
  } catch (err) {
    console.warn('Asteroid worker fell back to main thread:', err?.message || err);
    return { reqId, rocks: buildBatch(jobs) };
  } finally {
    clearTimeout(timer);
    worker?.terminate();
  }
}

async function buildAll3D(bigGrid) {
  if (!sceneRef || !lightmapRef) return;
  const myGen = ++buildGen;
  const jobs = [];
  for (const seed of MEGA_SEEDS) {
    jobs.push({ spec: { seed, ...MEGA_SPEC }, grid: 64, withShadow: true, tier: 'mega', seed });
  }
  for (const seed of BIG_SEEDS) {
    jobs.push({ spec: { seed, ...CRAGGY_SPEC }, grid: bigGrid, withShadow: false, tier: 'big', seed });
  }
  for (const seed of LIL_SEEDS) {
    jobs.push({ spec: { seed, ...CRAGGY_SPEC }, grid: 24, lowPoly: false, withShadow: false, tier: 'lil', seed });
  }

  try {
    const { reqId, rocks } = await runWorkerJobs(jobs, myGen);
    if (reqId !== buildGen || !megaGroup || !bigGroup || !lilGroup) return;

    let cursor = 0;
    disposeGroupEntries(megaGroup, megaEntries);
    for (let i = 0; i < MEGA_SEEDS.length; i++) {
      const entry = createRockInstancedEntry(rocks[cursor++], 1, {
        spinRate: 0.22,
        grainDistFar: 130.0,
        grainDistNear: 26.0,
        withShadow: true,
        hashSeed: MEGA_SEEDS[i] * 7919,
        targetMeanRadius: MEGA_MEAN_TARGET,
        gritBaseFreq: 3.4 + (i % 3) * 0.42,
        impostorTumble: false,
        poseSeed: 0,
      });
      megaGroup.add(entry.mesh);
      megaEntries.push(entry);
    }

    disposeGroupEntries(bigGroup, bigEntries);
    for (let i = 0; i < BIG_SEEDS.length; i++) {
      const entry = createRockInstancedEntry(rocks[cursor++], MAX_CAP_BIG, {
        spinRate: (BIG_QUAD_FPS * Math.PI * 2) / QUAD_ATLAS.totalFrames,
        grainDistFar: 85.0,
        grainDistNear: 18.0,
        withShadow: false,
        hashSeed: BIG_SEEDS[i] * 3571,
        targetMeanRadius: BIG_MEAN_TARGET,
        gritBaseFreq: 2.3 + ((i * 3) % 8) * 0.13,
        impostorTumble: true,
        poseSeed: (BIG_SEEDS[i] * 0.6180339887) % 1,
      });
      bigGroup.add(entry.mesh);
      bigEntries.push(entry);
    }

    disposeGroupEntries(lilGroup, lilEntries);
    for (let i = 0; i < LIL_SEEDS.length; i++) {
      const entry = createRockInstancedEntry(rocks[cursor++], MAX_CAP_LIL, {
        spinRate: (LIL_QUAD_FPS * Math.PI * 2) / QUAD_ATLAS.totalFrames,
        grainDistFar: 44.0,
        grainDistNear: 10.0,
        withShadow: false,
        hashSeed: LIL_SEEDS[i] * 1237,
        targetMeanRadius: LIL_MEAN_TARGET,
        gritBaseFreq: 1.9 + i * 0.20,
        impostorTumble: true,
        poseSeed: (LIL_SEEDS[i] * 0.6180339887) % 1,
      });
      lilGroup.add(entry.mesh);
      lilEntries.push(entry);
    }

    ready3D = megaEntries.length === MEGA_SEEDS.length && bigEntries.length === BIG_SEEDS.length;
    if (ready3D) refresh3DPromotion(lastCameraPos, lastRotationTime);
  } catch (err) {
    if (myGen !== buildGen) return;
    console.error('Failed building 3D asteroids:', err);
  }
}

export async function init(scene, data, lightmap) {
  spareIndices.length = 0;
  activeSet.clear();
  deadSet.clear();
  spareSet.clear();
  prevBigFades.clear();
  prevLilFades.clear();
  bigFadeState.clear();
  lilFadeState.clear();
  driftActive = false;
  rebuildCounter = 0;
  smoothedCutScore = 0;
  lastLodMs = 0;
  ready3D = false;
  lastCameraPos = null;
  sceneRef = scene;
  lightmapRef = lightmap;

  initPerlin(42069);
  const exclusionZones = buildExclusionZones(data);

  // Build Megas first so BigBoi and LilGuy spawns clear Mega spheres.
  const megaRng = createRng(hashString(MEGA.seed));
  const mega = createPopData(MEGA, megaRng, exclusionZones, true, 0, MEGA_SEEDS.length);
  populations.mega = mega;

  const megaSpheres = [];
  for (let i = 0; i < mega.count; i++) {
    megaSpheres.push({
      x: mega.offsetScaleAttr.getX(i),
      y: mega.offsetScaleAttr.getY(i),
      z: mega.offsetScaleAttr.getZ(i),
      r: mega.scales[i] * 0.56,
    });
  }

  const bigRng = createRng(hashString(BIGBOI.seed));
  const big = createPopData(BIGBOI, bigRng, exclusionZones, false, 0, BIG_SEEDS.length, megaSpheres, BIG_COLL_R);
  populations.big = big;

  const lilRng = createRng(LILGUY.seed);
  const lil = createPopData(LILGUY, lilRng, exclusionZones, false, LILGUY_SPARES, LIL_SEEDS.length, megaSpheres, LIL_COLL_R);
  populations.lil = lil;
  for (let i = lil.spareStart; i < lil.spareStart + lil.spareCount; i++) spareIndices.push(i);

  bigQuadGroup = createAsteroidQuadGroups(big, {
    prefix: 'big',
    archCount: BIG_SEEDS.length,
    quadSize: BIG_QUAD_SIZE,
    fps: BIG_QUAD_FPS,
    lightmap,
  });
  lilQuadGroup = createAsteroidQuadGroups(lil, {
    prefix: 'lil',
    archCount: LIL_SEEDS.length,
    quadSize: LIL_QUAD_SIZE,
    fps: LIL_QUAD_FPS,
    lightmap,
  });
  scene.add(bigQuadGroup, lilQuadGroup);

  megaGroup = new THREE.Group();
  bigGroup = new THREE.Group();
  lilGroup = new THREE.Group();
  scene.add(megaGroup, bigGroup, lilGroup);

  if (gritTexture) gritTexture.dispose();
  gritTexture = createRockGritTexture(THREE, 512, 69420);
  await buildAll3D(48);
}

function getWorldXZ(pop, index, rotationTime) {
  const os = pop.offsetScaleAttr;
  const ap = pop.animParamsAttr;
  const cx = os.getX(index);
  const cz = os.getZ(index);
  const speed = pop.angSpeedArr ? pop.angSpeedArr[index] : asteroidAngularSpeed(ap.getY(index));
  const angle = rotationTime * speed;
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);
  return [cx * cosA - cz * sinA, os.getY(index), cx * sinA + cz * cosA];
}

function getCandidates(popKey, camX, camZ, rotationTime) {
  const pop = populations[popKey];
  const r2 = DRIFT_ACTIVATION_R * DRIFT_ACTIVATION_R;
  const candidates = [];
  for (let i = 0; i < pop.count; i++) {
    if (popKey === 'big' && deadSet.has(i)) continue;
    const [wx, , wz] = getWorldXZ(pop, i, rotationTime);
    const dx = wx - camX;
    const dz = wz - camZ;
    const d2 = dx * dx + dz * dz;
    if (d2 < r2) candidates.push({ pop: popKey, index: i, distSq: d2 });
  }
  return candidates;
}

function ensureActiveRec(popKey, index, now) {
  const key = popKey + '-' + index;
  if (activeSet.has(key)) return activeSet.get(key);
  const pop = populations[popKey];
  const os = pop.offsetScaleAttr;
  const ap = pop.animParamsAttr;
  const scale = pop.scales[index];
  const rng = createRng(index * 7919 + popKey.charCodeAt(0));
  const speed = DRIFT_SPEED_MIN + (DRIFT_SPEED_MAX - DRIFT_SPEED_MIN) * rng.next();
  const angle = rng.next() * Math.PI * 2;
  const rec = {
    pop: popKey,
    index,
    origX: os.getX(index), origY: os.getY(index), origZ: os.getZ(index),
    origR: ap.getY(index),
    x: os.getX(index), y: os.getY(index), z: os.getZ(index),
    vx: Math.cos(angle) * speed,
    vy: (rng.next() - 0.5) * 0.6 * speed,
    vz: Math.sin(angle) * speed,
    radius: scale * (COLL_RADIUS_MAP[popKey] || LIL_COLL_R),
    mass: computeAsteroidMass(popKey, scale),
    immovable: Boolean(ASTEROID_MASS_MODEL[popKey]?.immovable),
    activationTime: now,
    lastCollisionTime: 0,
    easeComplete: false,
    deactivating: false,
    deactivationTime: 0,
    collisionsThisFrame: 0,
  };
  activeSet.set(key, rec);
  return rec;
}

function rebuildActiveSet(camX, camZ, now, rotationTime) {
  const candidates = [
    ...getCandidates('mega', camX, camZ, rotationTime),
    ...getCandidates('big', camX, camZ, rotationTime),
    ...getCandidates('lil', camX, camZ, rotationTime),
  ];
  candidates.sort((a, b) => {
    if (a.pop === 'mega' && b.pop !== 'mega') return -1;
    if (b.pop === 'mega' && a.pop !== 'mega') return 1;
    return a.distSq - b.distSq;
  });

  const desired = new Set();
  for (const c of candidates.slice(0, DRIFT_MAX_ACTIVE)) {
    const key = c.pop + '-' + c.index;
    desired.add(key);
    if (!activeSet.has(key)) ensureActiveRec(c.pop, c.index, now);
    else activeSet.get(key).deactivating = false;
  }

  for (const [key, rec] of activeSet) {
    if (!desired.has(key) && !rec.deactivating && !rec.isSpare) {
      rec.deactivating = true;
      rec.deactivationTime = now;
    }
  }
}

function returnSpareShard(idx) {
  const pop = populations.lil;
  if (pop) {
    pop.offsetScaleAttr.setW(idx, 0);
    pop.offsetScaleAttr.needsUpdate = true;
    pop.fadeAttr.setX(idx, 0);
    pop.fadeAttr.needsUpdate = true;
    pop.scales[idx] = 0;
    if (pop.quadEntries) {
      const qe = pop.quadEntries[pop.quadMeshIdx[idx]];
      const qs = pop.quadSlot[idx];
      qe.offsetScaleAttr.setW(qs, 0);
      qe.offsetScaleAttr.needsUpdate = true;
      qe.fadeAttr.setX(qs, 0);
      qe.fadeAttr.needsUpdate = true;
    }
  }
  prevLilFades.delete(idx);
  lilFadeState.delete(idx);
  spareSet.delete(idx);
  activeSet.delete('lil-' + idx);
  spareIndices.push(idx);
}

function easeInQuad(t) { return t * t; }
function easeOutQuad(t) { return t * (2 - t); }

function stepDrift(delta, now, rotationTime) {
  const dampFactor = Math.pow(DRIFT_DAMPING, delta * 60);
  const maxDistSq = SHARD_MAX_DIST * SHARD_MAX_DIST;
  const keysToRemove = [];

  for (const [key, rec] of activeSet) {
    rec.collisionsThisFrame = 0;

    if (rec.isSpare && !rec.deactivating) {
      let expired = (now - rec.spawnTime) > SHARD_MAX_AGE;
      if (!expired && lastCameraPos) {
        const angle = rotationTime * asteroidAngularSpeed(rec.origR || 160);
        const cosA = Math.cos(angle);
        const sinA = Math.sin(angle);
        const wx = rec.x * cosA - rec.z * sinA;
        const wz = rec.x * sinA + rec.z * cosA;
        const dx = wx - lastCameraPos.x;
        const dy = rec.y - lastCameraPos.y;
        const dz = wz - lastCameraPos.z;
        expired = (dx * dx + dy * dy + dz * dz) > maxDistSq;
      }
      if (expired) {
        rec.deactivating = true;
        rec.deactivationTime = now;
      }
    }

    if (rec.deactivating) {
      const t = Math.min(1, (now - rec.deactivationTime) / DRIFT_EASE_OUT);
      const e = Math.min(1, easeOutQuad(t) * delta * 3);
      rec.x += (rec.origX - rec.x) * e;
      rec.y += (rec.origY - rec.y) * e;
      rec.z += (rec.origZ - rec.z) * e;
      rec.vx *= 0.9;
      rec.vy *= 0.9;
      rec.vz *= 0.9;
      const dx = rec.x - rec.origX;
      const dy = rec.y - rec.origY;
      const dz = rec.z - rec.origZ;
      if (t >= 1 || (!rec.isSpare && (dx * dx + dy * dy + dz * dz) < 0.001)) {
        rec.x = rec.origX;
        rec.y = rec.origY;
        rec.z = rec.origZ;
        keysToRemove.push(key);
        continue;
      }
    } else if (!rec.immovable) {
      const springK = DRIFT_RESTORE_K * delta * 60;
      rec.vx -= (rec.x - rec.origX) * springK;
      rec.vy -= (rec.y - rec.origY) * springK;
      rec.vz -= (rec.z - rec.origZ) * springK;
      rec.vx *= dampFactor;
      rec.vy *= dampFactor;
      rec.vz *= dampFactor;
      const speed = Math.sqrt(rec.vx * rec.vx + rec.vy * rec.vy + rec.vz * rec.vz);
      if (speed > DRIFT_MAX_VEL) {
        const s = DRIFT_MAX_VEL / speed;
        rec.vx *= s;
        rec.vy *= s;
        rec.vz *= s;
      }
      rec.x += rec.vx * delta;
      rec.y += rec.vy * delta;
      rec.z += rec.vz * delta;
    }

    if (!rec.deactivating && !rec.easeComplete) {
      const t = Math.min(1, (now - rec.activationTime) / DRIFT_EASE_IN);
      if (t < 1) {
        const e = easeInQuad(t);
        rec.x = rec.origX + (rec.x - rec.origX) * e;
        rec.y = rec.origY + (rec.y - rec.origY) * e;
        rec.z = rec.origZ + (rec.z - rec.origZ) * e;
      } else {
        rec.easeComplete = true;
      }
    }
  }

  for (const key of keysToRemove) {
    const rec = activeSet.get(key);
    if (!rec) continue;
    if (rec.isSpare) {
      returnSpareShard(rec.index);
    } else {
      const pop = populations[rec.pop];
      pop.offsetScaleAttr.setXYZ(rec.index, rec.origX, rec.origY, rec.origZ);
      pop.offsetScaleAttr.needsUpdate = true;
      if (pop.quadEntries) {
        const qe = pop.quadEntries[pop.quadMeshIdx[rec.index]];
        qe.offsetScaleAttr.setXYZ(pop.quadSlot[rec.index], rec.origX, rec.origY, rec.origZ);
        qe.offsetScaleAttr.needsUpdate = true;
      }
      activeSet.delete(key);
    }
  }
}

function splitBigBoi(rec, now) {
  const count = SPLIT_MIN + Math.floor(Math.random() * (SPLIT_MAX - SPLIT_MIN + 1));
  if (spareIndices.length < count) {
    const liveSpares = [];
    for (const r of activeSet.values()) {
      if (r.isSpare) liveSpares.push(r);
    }
    liveSpares.sort((a, b) => a.spawnTime - b.spawnTime);
    for (const oldRec of liveSpares) {
      if (spareIndices.length >= count) break;
      returnSpareShard(oldRec.index);
    }
  }

  const available = Math.min(count, spareIndices.length);
  if (available === 0) return false;

  const bigPop = populations.big;
  bigPop.offsetScaleAttr.setW(rec.index, 0);
  bigPop.offsetScaleAttr.needsUpdate = true;
  if (bigPop.quadEntries) {
    const be = bigPop.quadEntries[bigPop.quadMeshIdx[rec.index]];
    be.offsetScaleAttr.setW(bigPop.quadSlot[rec.index], 0);
    be.offsetScaleAttr.needsUpdate = true;
  }
  bigPop.scales[rec.index] = 0;
  bigFadeState.delete(rec.index);
  deadSet.add(rec.index);

  const pop = populations.lil;
  const touchedLilQuads = new Set();
  for (let i = 0; i < available; i++) {
    const si = spareIndices.pop();
    const angle = (i / available) * Math.PI * 2 + Math.random() * 0.5;
    const spread = rec.radius * 0.5 + Math.random() * rec.radius * 0.3;
    const fragScale = LILGUY.sizeMin + Math.random() * (LILGUY.sizeMax - LILGUY.sizeMin);
    const speed = DRIFT_SPEED_MIN + (DRIFT_SPEED_MAX - DRIFT_SPEED_MIN) * Math.random();
    const fx = rec.x + Math.cos(angle) * spread;
    const fy = rec.y + (Math.random() - 0.5) * spread * 0.4;
    const fz = rec.z + Math.sin(angle) * spread;

    pop.offsetScaleAttr.setXYZW(si, fx, fy, fz, fragScale);
    pop.scales[si] = fragScale;
    const ap = pop.animParamsAttr;
    ap.setY(si, rec.origR || 160);
    ap.setZ(si, 0.7 + Math.random() * 0.3);
    ap.setW(si, Math.random() < 0.5 ? -1.0 : 1.0);
    pop.angSpeedArr[si] = asteroidAngularSpeed(rec.origR || 160);
    pop.fadeAttr.setX(si, 0);
    prevLilFades.delete(si);
    lilFadeState.delete(si);
    if (pop.quadEntries) {
      const qe = pop.quadEntries[pop.quadMeshIdx[si]];
      const qs = pop.quadSlot[si];
      qe.offsetScaleAttr.setXYZW(qs, fx, fy, fz, fragScale);
      qe.animParamsAttr.setXYZW(qs, ap.getX(si), ap.getY(si), ap.getZ(si), ap.getW(si));
      qe.fadeAttr.setX(qs, 0);
      touchedLilQuads.add(qe);
    }
    spareSet.add(si);

    activeSet.set('lil-' + si, {
      pop: 'lil', index: si,
      origX: rec.x, origY: rec.y, origZ: rec.z,
      origR: rec.origR || 160,
      x: fx, y: fy, z: fz,
      vx: Math.cos(angle) * speed * 1.4 + rec.vx * 0.5,
      vy: (Math.random() - 0.5) * speed * 0.6 + rec.vy * 0.5,
      vz: Math.sin(angle) * speed * 1.4 + rec.vz * 0.5,
      radius: fragScale * LIL_COLL_R,
      mass: computeAsteroidMass('lil', fragScale),
      immovable: false,
      activationTime: now,
      spawnTime: now,
      lastCollisionTime: 0,
      easeComplete: true,
      deactivating: false,
      deactivationTime: 0,
      collisionsThisFrame: 0,
      isSpare: true,
    });
  }

  pop.offsetScaleAttr.needsUpdate = true;
  pop.animParamsAttr.needsUpdate = true;
  pop.fadeAttr.needsUpdate = true;
  for (const qe of touchedLilQuads) {
    qe.offsetScaleAttr.needsUpdate = true;
    qe.animParamsAttr.needsUpdate = true;
    qe.fadeAttr.needsUpdate = true;
  }
  return true;
}

function flipAnimDir(popKey, index, rotationTime) {
  const pop = populations[popKey];
  const ap = pop.animParamsAttr;
  const newOffset = -2 * rotationTime - ap.getX(index);
  const newDir = -ap.getW(index);
  ap.setX(index, newOffset);
  ap.setW(index, newDir);
  ap.needsUpdate = true;
  if (pop.quadEntries) {
    const qe = pop.quadEntries[pop.quadMeshIdx[index]];
    const qs = pop.quadSlot[index];
    qe.animParamsAttr.setX(qs, newOffset);
    qe.animParamsAttr.setW(qs, newDir);
    qe.animParamsAttr.needsUpdate = true;
  }
}

function resolveCollisions(now, rotationTime) {
  const grid = new Map();
  const pendingSplits = [];
  const inv = 1 / COLL_GRID_SIZE;
  const megaPop = populations.mega;

  // Uncapped Mega collision pass keeps drifting rocks outside landmark hulls.
  if (megaPop) {
    for (const [, rec] of activeSet) {
      if (rec.immovable || rec.deactivating) continue;
      for (let m = 0; m < megaPop.count; m++) {
        const mx = megaPop.offsetScaleAttr.getX(m);
        const my = megaPop.offsetScaleAttr.getY(m);
        const mz = megaPop.offsetScaleAttr.getZ(m);
        const megaR = megaPop.scales[m] * MEGA_COLL_R;
        const ex = rec.x - mx;
        const ey = rec.y - my;
        const ez = rec.z - mz;
        const minDist = rec.radius + megaR;
        const distSq = ex * ex + ey * ey + ez * ez;
        if (distSq >= minDist * minDist) continue;
        const dist = Math.sqrt(distSq);
        const nx = dist > 1e-4 ? ex / dist : 1;
        const ny = dist > 1e-4 ? ey / dist : 0;
        const nz = dist > 1e-4 ? ez / dist : 0;
        const overlap = minDist - dist;
        rec.x += nx * overlap;
        rec.y += ny * overlap;
        rec.z += nz * overlap;
        const relVn = rec.vx * nx + rec.vy * ny + rec.vz * nz;
        if (relVn < 0) {
          rec.vx -= (1 + COLL_RESTITUTION) * relVn * nx;
          rec.vy -= (1 + COLL_RESTITUTION) * relVn * ny;
          rec.vz -= (1 + COLL_RESTITUTION) * relVn * nz;
        }
        if ((now - rec.lastCollisionTime) > COLLISION_COOLDOWN) {
          rec.lastCollisionTime = now;
          if (Math.random() < ANIM_REVERSE_CHANCE_LIGHT) flipAnimDir(rec.pop, rec.index, rotationTime);
          if (rec.pop === 'big' && Math.random() < SPLIT_CHANCE) pendingSplits.push(rec);
        }
      }
    }
  }

  for (const [, rec] of activeSet) {
    if (rec.immovable || rec.deactivating || !rec.easeComplete) continue;
    const cellKey = (Math.floor(rec.x * inv) << 16) | (Math.floor(rec.z * inv) & 0xFFFF);
    if (!grid.has(cellKey)) grid.set(cellKey, []);
    grid.get(cellKey).push(rec);
  }

  for (const [cellKey, cell] of grid) {
    const cx = cellKey >> 16;
    const cz = (cellKey << 16) >> 16;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const neighbor = grid.get(((cx + dx) << 16) | ((cz + dz) & 0xFFFF));
        if (!neighbor) continue;
        const isSelf = dx === 0 && dz === 0;
        for (let i = 0; i < cell.length; i++) {
          const a = cell[i];
          if (a.collisionsThisFrame >= COLL_MAX_PER_FRAME) continue;
          const jStart = isSelf ? i + 1 : 0;
          for (let j = jStart; j < neighbor.length; j++) {
            const b = neighbor[j];
            if (b.collisionsThisFrame >= COLL_MAX_PER_FRAME) continue;
            if (a.immovable && b.immovable) continue;
            const ex = b.x - a.x;
            const ey = b.y - a.y;
            const ez = b.z - a.z;
            const distSq = ex * ex + ey * ey + ez * ez;
            const minDist = a.radius + b.radius;
            if (distSq >= minDist * minDist || distSq < 0.0001) continue;

            const dist = Math.sqrt(distSq);
            const nx = ex / dist;
            const ny = ey / dist;
            const nz = ez / dist;
            const overlap = minDist - dist;

            if (a.immovable) {
              b.x += nx * overlap; b.y += ny * overlap; b.z += nz * overlap;
            } else if (b.immovable) {
              a.x -= nx * overlap; a.y -= ny * overlap; a.z -= nz * overlap;
            } else {
              const total = a.mass + b.mass;
              const aS = b.mass / total;
              const bS = a.mass / total;
              a.x -= nx * overlap * aS; a.y -= ny * overlap * aS; a.z -= nz * overlap * aS;
              b.x += nx * overlap * bS; b.y += ny * overlap * bS; b.z += nz * overlap * bS;
            }

            const relVn = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny + (a.vz - b.vz) * nz;
            if (relVn <= 0) { a.collisionsThisFrame++; b.collisionsThisFrame++; continue; }

            const invA = a.immovable ? 0 : 1 / a.mass;
            const invB = b.immovable ? 0 : 1 / b.mass;
            const impulse = relVn * (1 + COLL_RESTITUTION) / (invA + invB);
            if (!a.immovable) {
              a.vx -= impulse * invA * nx; a.vy -= impulse * invA * ny; a.vz -= impulse * invA * nz;
            }
            if (!b.immovable) {
              b.vx += impulse * invB * nx; b.vy += impulse * invB * ny; b.vz += impulse * invB * nz;
            }
            a.collisionsThisFrame++;
            b.collisionsThisFrame++;

            const aReady = (now - a.lastCollisionTime) > COLLISION_COOLDOWN;
            const bReady = (now - b.lastCollisionTime) > COLLISION_COOLDOWN;
            if (!aReady && !bReady) continue;
            if (aReady) a.lastCollisionTime = now;
            if (bReady) b.lastCollisionTime = now;

            const aLighter = a.mass <= b.mass;
            if (aReady && !a.immovable && Math.random() < (aLighter ? ANIM_REVERSE_CHANCE_LIGHT : ANIM_REVERSE_CHANCE_HEAVY)) {
              flipAnimDir(a.pop, a.index, rotationTime);
            }
            if (bReady && !b.immovable && Math.random() < (aLighter ? ANIM_REVERSE_CHANCE_HEAVY : ANIM_REVERSE_CHANCE_LIGHT)) {
              flipAnimDir(b.pop, b.index, rotationTime);
            }
            if (a.pop === 'big' && aReady && Math.random() < SPLIT_CHANCE) pendingSplits.push(a);
            if (b.pop === 'big' && bReady && Math.random() < SPLIT_CHANCE) pendingSplits.push(b);
          }
        }
      }
    }
  }

  for (const rec of pendingSplits) {
    const key = 'big-' + rec.index;
    if (!activeSet.has(key)) continue;
    if (splitBigBoi(rec, now)) activeSet.delete(key);
  }
}

function flushBuffers() {
  const dirty = { big: false, lil: false, mega: false };
  const dirtyQuads = new Set();
  for (const [, rec] of activeSet) {
    const pop = populations[rec.pop];
    pop.offsetScaleAttr.setXYZ(rec.index, rec.x, rec.y, rec.z);
    dirty[rec.pop] = true;
    if (pop.quadEntries) {
      const qe = pop.quadEntries[pop.quadMeshIdx[rec.index]];
      qe.offsetScaleAttr.setXYZ(pop.quadSlot[rec.index], rec.x, rec.y, rec.z);
      dirtyQuads.add(qe);
    }
  }
  for (const popKey of ['big', 'lil', 'mega']) {
    if (dirty[popKey]) populations[popKey].offsetScaleAttr.needsUpdate = true;
  }
  for (const qe of dirtyQuads) qe.offsetScaleAttr.needsUpdate = true;
}

function syncPopFade(pop, prevMap, nextMap) {
  let dirty = false;
  const dirtyQuads = new Set();
  const fadeAttr = pop.fadeAttr;
  const entries = pop.quadEntries;
  for (const idx of prevMap.keys()) {
    if (!nextMap.has(idx)) {
      fadeAttr.setX(idx, 0);
      dirty = true;
      if (entries) {
        const qe = entries[pop.quadMeshIdx[idx]];
        qe.fadeAttr.setX(pop.quadSlot[idx], 0);
        dirtyQuads.add(qe);
      }
    }
  }
  for (const [idx, nextVal] of nextMap) {
    const prevVal = prevMap.get(idx);
    if (prevVal === undefined || Math.abs(prevVal - nextVal) > 1e-4) {
      fadeAttr.setX(idx, nextVal);
      dirty = true;
      if (entries) {
        const qe = entries[pop.quadMeshIdx[idx]];
        qe.fadeAttr.setX(pop.quadSlot[idx], nextVal);
        dirtyQuads.add(qe);
      }
    }
  }
  if (dirty) fadeAttr.needsUpdate = true;
  for (const qe of dirtyQuads) qe.fadeAttr.needsUpdate = true;
}

function writeInstance(entry, slot, pop, idx, fadeVal) {
  const os = pop.offsetScaleAttr;
  const ap = pop.animParamsAttr;
  const baseScale = os.getW(idx);
  const s = baseScale * entry.sizeScale;
  entry.offsetScaleAttr.setXYZW(slot, os.getX(idx), os.getY(idx), os.getZ(idx), baseScale);
  entry.shapeScaleAttr.setXYZW(
    slot,
    s * pop.stretchArr[idx * 3],
    s * pop.stretchArr[idx * 3 + 1],
    s * pop.stretchArr[idx * 3 + 2],
    fadeVal,
  );
  entry.spinParamsAttr.setXYZW(slot, ap.getX(idx), ap.getY(idx), ap.getZ(idx), ap.getW(idx));
  entry.tumbleAttr.setXYZW(slot, entry.axis[0], entry.axis[1], entry.axis[2], pop.seedHashArr[idx]);
}

function commitEntries(entries) {
  for (const e of entries) {
    if (e.count > 0) {
      e.instGeo.instanceCount = e.count;
      e.offsetScaleAttr.needsUpdate = true;
      e.shapeScaleAttr.needsUpdate = true;
      e.spinParamsAttr.needsUpdate = true;
      e.tumbleAttr.needsUpdate = true;
      e.mesh.visible = true;
    } else {
      e.mesh.visible = false;
    }
  }
}

function refresh3DPromotion(cameraPos, rotationTime) {
  if (!ready3D || !populations.mega || !populations.big || !populations.lil) return;

  const megaPop = populations.mega;
  for (let i = 0; i < megaEntries.length; i++) {
    const e = megaEntries[i];
    if (i < megaPop.count) {
      writeInstance(e, 0, megaPop, i, 1.0);
      e.count = 1;
    } else {
      e.count = 0;
    }
  }
  commitEntries(megaEntries);

  const bigPop = populations.big;
  const lilPop = populations.lil;
  const nextBigFades = new Map();
  const nextLilFades = new Map();
  for (const e of bigEntries) e.count = 0;
  for (const e of lilEntries) e.count = 0;

  const tier = QUALITY_TIERS[qualityTier] || QUALITY_TIERS.q0;
  if (!cameraPos || tier.limit === 0) {
    bigFadeState.clear();
    lilFadeState.clear();
    smoothedCutScore = 0;
    lastLodMs = 0;
    syncPopFade(bigPop, prevBigFades, nextBigFades);
    syncPopFade(lilPop, prevLilFades, nextLilFades);
    prevBigFades = nextBigFades;
    prevLilFades = nextLilFades;
    commitEntries(bigEntries);
    commitEntries(lilEntries);
    return;
  }

  const nextBigState = new Map();
  const nextLilState = new Map();
  const selectedBig = new Set();
  const selectedLil = new Set();
  const nowMs = performance.now();
  const lodDt = lastLodMs > 0 ? Math.min(0.05, Math.max(0.001, (nowMs - lastLodMs) / 1000)) : 0.016;
  lastLodMs = nowMs;

  const candidates = [];
  const camR = Math.hypot(cameraPos.x, cameraPos.z);
  const fwdX = lastCamFwd.x;
  const fwdY = lastCamFwd.y;
  const fwdZ = lastCamFwd.z;

  const bigR2 = BIG_PROMO_R * BIG_PROMO_R;
  const bigOS = bigPop.offsetScaleAttr;
  const bigAP = bigPop.animParamsAttr;
  for (let i = 0; i < bigPop.count; i++) {
    if (deadSet.has(i)) continue;
    if (Math.abs(bigAP.getY(i) - camR) > BIG_PROMO_R + 24) continue;
    if (Math.abs(bigOS.getY(i) - cameraPos.y) > BIG_PROMO_R + 12) continue;
    const [wx, wy, wz] = getWorldXZ(bigPop, i, rotationTime);
    const dx = wx - cameraPos.x;
    const dy = wy - cameraPos.y;
    const dz = wz - cameraPos.z;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > bigR2) continue;
    const dist = Math.sqrt(d2);
    const scale = bigPop.scales[i];
    const cosAngle = (dx * fwdX + dy * fwdY + dz * fwdZ) / Math.max(dist, 0.001);
    const nearBlend = 1.0 - smoothstep(14, 26, dist);
    const coneBase = 0.22 + 0.78 * smoothstep(-0.20, 0.40, cosAngle);
    const coneWeight = coneBase + (1.0 - coneBase) * nearBlend;
    const appSize = scale / Math.max(dist, 0.5);
    const baseFade = Math.min(
      1.0 - smoothstep(BIG_FULL_R, BIG_PROMO_R, dist),
      smoothstep(0.022, 0.052, appSize),
    );
    candidates.push({ popKey: 'big', pop: bigPop, i, baseFade, score: appSize * coneWeight, spare: false });
  }

  const spareR2 = LIL_SPARE_PROMO_R * LIL_SPARE_PROMO_R;
  for (const si of spareSet) {
    const scale = lilPop.offsetScaleAttr.getW(si);
    if (scale <= 0) continue;
    const [wx, wy, wz] = getWorldXZ(lilPop, si, rotationTime);
    const dx = wx - cameraPos.x;
    const dy = wy - cameraPos.y;
    const dz = wz - cameraPos.z;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > spareR2) continue;
    const dist = Math.sqrt(d2);
    const appSize = scale / Math.max(dist, 0.5);
    candidates.push({ popKey: 'lil', pop: lilPop, i: si, baseFade: 1.0, score: 1000 + appSize, spare: true });
  }

  if (tier.allowLil && lilEntries.length > 0) {
    const lilR2 = LIL_PROMO_R * LIL_PROMO_R;
    const lilOS = lilPop.offsetScaleAttr;
    const lilAP = lilPop.animParamsAttr;
    for (let i = 0; i < lilPop.count; i++) {
      if (Math.abs(lilAP.getY(i) - camR) > LIL_PROMO_R + 24) continue;
      if (Math.abs(lilOS.getY(i) - cameraPos.y) > LIL_PROMO_R + 12) continue;
      const [wx, wy, wz] = getWorldXZ(lilPop, i, rotationTime);
      const dx = wx - cameraPos.x;
      const dy = wy - cameraPos.y;
      const dz = wz - cameraPos.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > lilR2) continue;
      const dist = Math.sqrt(d2);
      const scale = lilPop.scales[i];
      const cosAngle = (dx * fwdX + dy * fwdY + dz * fwdZ) / Math.max(dist, 0.001);
      const nearBlend = 1.0 - smoothstep(14, 26, dist);
      const coneBase = 0.22 + 0.78 * smoothstep(-0.20, 0.40, cosAngle);
      const coneWeight = coneBase + (1.0 - coneBase) * nearBlend;
      const appSize = scale / Math.max(dist, 0.5);
      const baseFade = Math.min(
        1.0 - smoothstep(LIL_FULL_R, LIL_PROMO_R, dist),
        smoothstep(0.016, 0.038, appSize),
      );
      candidates.push({ popKey: 'lil', pop: lilPop, i, baseFade, score: appSize * 1.15 * coneWeight, spare: false });
    }
  }

  candidates.sort((a, b) => b.score - a.score);

  const cutLerp = 1 - Math.exp(-lodDt * 8);
  if (candidates.length > tier.limit) {
    const rawCut = candidates[tier.limit].score;
    smoothedCutScore = smoothedCutScore > 0
      ? smoothedCutScore + (rawCut - smoothedCutScore) * cutLerp
      : rawCut;
  } else {
    smoothedCutScore *= Math.exp(-lodDt * 8);
  }

  let promoted = 0;
  for (const c of candidates) {
    if (promoted >= tier.limit) break;
    let targetFade;
    if (c.spare) {
      targetFade = 1.0;
    } else if (smoothedCutScore > 1e-5) {
      const poolFade = smoothstep(smoothedCutScore * 0.94, smoothedCutScore * 1.55, c.score);
      targetFade = Math.min(c.baseFade, poolFade);
    } else {
      targetFade = c.baseFade;
    }
    const state = c.popKey === 'big' ? bigFadeState : lilFadeState;
    const cur = state.get(c.i) ?? 0;
    if (cur <= 0 && !c.spare && targetFade < 0.03) continue;
    const next = c.spare
      ? 1.0
      : cur + Math.max(-FADE_OUT_RATE * lodDt, Math.min(FADE_IN_RATE * lodDt, targetFade - cur));
    if (next <= 0.001) continue;
    const entries = c.popKey === 'big' ? bigEntries : lilEntries;
    if (entries.length === 0) continue;
    const entry = entries[c.pop.archetypeIdx[c.i] % entries.length];
    if (entry.count >= entry.maxInstances) continue;
    writeInstance(entry, entry.count++, c.pop, c.i, next);
    if (c.popKey === 'big') {
      selectedBig.add(c.i);
      nextBigState.set(c.i, next);
      nextBigFades.set(c.i, next);
    } else {
      selectedLil.add(c.i);
      nextLilState.set(c.i, next);
      nextLilFades.set(c.i, next);
    }
    promoted++;
  }

  // Uncapped fade-out prevents demoted rocks from snapping on fast camera pans.
  for (const [idx, cur] of bigFadeState) {
    if (selectedBig.has(idx)) continue;
    if (deadSet.has(idx) || bigPop.scales[idx] <= 0) continue;
    const next = cur - FADE_OUT_RATE * lodDt;
    if (next <= 0.001 || bigEntries.length === 0) continue;
    const entry = bigEntries[bigPop.archetypeIdx[idx] % bigEntries.length];
    if (entry.count >= entry.maxInstances) continue;
    writeInstance(entry, entry.count++, bigPop, idx, next);
    nextBigState.set(idx, next);
    nextBigFades.set(idx, next);
  }
  for (const [idx, cur] of lilFadeState) {
    if (selectedLil.has(idx)) continue;
    if (lilPop.offsetScaleAttr.getW(idx) <= 0) continue;
    const next = cur - FADE_OUT_RATE * lodDt;
    if (next <= 0.001 || lilEntries.length === 0) continue;
    const entry = lilEntries[lilPop.archetypeIdx[idx] % lilEntries.length];
    if (entry.count >= entry.maxInstances) continue;
    writeInstance(entry, entry.count++, lilPop, idx, next);
    nextLilState.set(idx, next);
    nextLilFades.set(idx, next);
  }

  bigFadeState = nextBigState;
  lilFadeState = nextLilState;
  syncPopFade(bigPop, prevBigFades, nextBigFades);
  syncPopFade(lilPop, prevLilFades, nextLilFades);
  prevBigFades = nextBigFades;
  prevLilFades = nextLilFades;
  commitEntries(bigEntries);
  commitEntries(lilEntries);
}

export function update(delta, rotationTime, cameraPos, camera) {
  asteroidUTime.value = rotationTime;
  uRockTime.value = rotationTime;
  lastRotationTime = rotationTime;

  if (cameraPos) {
    lastCameraPos = lastCameraPos ? lastCameraPos.copy(cameraPos) : cameraPos.clone();
  } else {
    lastCameraPos = null;
  }

  if (camera && camera.matrixWorld) {
    camera.updateMatrixWorld();
    const m = camera.matrixWorld.elements;
    const rLen = Math.hypot(m[0], m[1], m[2]);
    if (rLen > 1e-6) asteroidUCamRight.value.set(m[0] / rLen, m[1] / rLen, m[2] / rLen);
    const uLen = Math.hypot(m[4], m[5], m[6]);
    if (uLen > 1e-6) asteroidUCamUp.value.set(m[4] / uLen, m[5] / uLen, m[6] / uLen);
    const fLen = Math.hypot(m[8], m[9], m[10]);
    if (fLen > 1e-6) lastCamFwd.set(-m[8] / fLen, -m[9] / fLen, -m[10] / fLen);
  }

  if (!populations.big) return;

  if (delta > 0 && cameraPos) {
    const camR = Math.sqrt(cameraPos.x * cameraPos.x + cameraPos.z * cameraPos.z);
    const inBelt = camR > DRIFT_BELT_INNER && camR < DRIFT_BELT_OUTER;
    const now = performance.now() / 1000;

    if (inBelt && !driftActive) {
      driftActive = true;
      rebuildActiveSet(cameraPos.x, cameraPos.z, now, rotationTime);
      rebuildCounter = 0;
    }
    if (!inBelt && driftActive && activeSet.size === 0) driftActive = false;

    if (driftActive || activeSet.size > 0) {
      if (driftActive) {
        if (++rebuildCounter >= DRIFT_REBUILD_INTERVAL) {
          rebuildCounter = 0;
          rebuildActiveSet(cameraPos.x, cameraPos.z, now, rotationTime);
        }
      } else {
        for (const [, rec] of activeSet) {
          if (!rec.deactivating) {
            rec.deactivating = true;
            rec.deactivationTime = now;
          }
        }
      }
      if (activeSet.size > 0) {
        stepDrift(delta, now, rotationTime);
        resolveCollisions(now, rotationTime);
        flushBuffers();
      }
    }
  }

  refresh3DPromotion(cameraPos, rotationTime);
}

export function setQualityTier(tierKey) {
  qualityTier = Object.prototype.hasOwnProperty.call(QUALITY_TIERS, tierKey) ? tierKey : 'q0';
  smoothedCutScore = 0;
  if (QUALITY_TIERS[qualityTier].limit === 0) {
    bigFadeState.clear();
    lilFadeState.clear();
  }
  refresh3DPromotion(lastCameraPos, lastRotationTime);
}

export function dispose() {
  buildGen++;
  disposeGroupEntries(megaGroup, megaEntries);
  disposeGroupEntries(bigGroup, bigEntries);
  disposeGroupEntries(lilGroup, lilEntries);
  disposeQuadEntries(bigQuadGroup, populations.big);
  disposeQuadEntries(lilQuadGroup, populations.lil);
  if (sceneRef) {
    for (const obj of [bigQuadGroup, lilQuadGroup, megaGroup, bigGroup, lilGroup]) {
      if (obj) sceneRef.remove(obj);
    }
  }
  if (gritTexture) {
    gritTexture.dispose();
    gritTexture = null;
  }
  for (const key of Object.keys(populations)) delete populations[key];
  prevBigFades.clear();
  prevLilFades.clear();
  bigFadeState.clear();
  lilFadeState.clear();
  activeSet.clear();
  deadSet.clear();
  spareSet.clear();
  spareIndices.length = 0;
  driftActive = false;
  rebuildCounter = 0;
  smoothedCutScore = 0;
  lastLodMs = 0;
  ready3D = false;
  lastCameraPos = null;
  sceneRef = null;
  lightmapRef = null;
  bigQuadGroup = null;
  lilQuadGroup = null;
  megaGroup = null;
  bigGroup = null;
  lilGroup = null;
}
