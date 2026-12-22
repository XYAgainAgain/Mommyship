/* Hybrid 3D and per-archetype impostor quad asteroid belt. */

import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { uniform, texture, float } from 'three/tsl';
import { createRng, hashString } from './rng.js';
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
// Must exceed the widest pair contact, 2 × 4.0 × BIG_COLL_R.
const COLL_GRID_SIZE = 4;
// Half the neighborhood, so each pair of cells meets once.
const COLL_NEIGHBORS = [[0, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];
const COLL_MAX_PER_FRAME = 4;
const MEGA_COLL_R = 0.47;
const BIG_COLL_R = 0.39;
const LIL_COLL_R = 0.29;
const COLL_RADIUS_MAP = { big: BIG_COLL_R, lil: LIL_COLL_R };
const MEGA_CLEAR_R = 0.56;
const STEER_REACH = 1.35;
const STEER_INTERVAL = 12;
const STEER_MIN_STEP = 0.02;
const ANIM_REVERSE_CHANCE_LIGHT = 0.6;
const ANIM_REVERSE_CHANCE_HEAVY = 0.3;
const COLLISION_COOLDOWN = 5.0;
const SPLIT_CHANCE = 0.4;
const SPLIT_MIN = 3;
const SPLIT_MAX = 5;
const LILGUY_SPARES = 200;
const SHARD_MAX_AGE = 28.0;
const SHARD_MAX_DIST = 130.0;
const SHARD_SCATTER = 1.8;
const SHARD_RESERVE = 25;

const ROCK_DENSITY = { big: 2.5, lil: 1.0 };

export const QUALITY_TIERS = {
  cinema: { limit: 500, allowLil: true },
  q0: { limit: 420, allowLil: true },
  q1: { limit: 240, allowLil: true },
  q2: { limit: 100, allowLil: false },
  q3: { limit: 0, allowLil: false },
};

const PROMOTION = {
  big: { promoR: 115, fullR: 85, sizeLo: 0.022, sizeHi: 0.052, weight: 1 },
  lil: { promoR: 55, fullR: 38, sizeLo: 0.016, sizeHi: 0.038, weight: 1.15 },
};
const NEARBY_MARGIN = 10;
const DRIFT_SLACK = 6; // Covers drift and steering between rebuilds
const BELT_SPEED = 14; // World units per unit of rotation time at the outer edge
// scale / distance × focal length: a big rock is about 70 and 100 px across at 1440p.
const MID_BELOW = 0.12;
const FULL_ABOVE = 0.17;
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
const spareIndices = [];
const spareSet = new Set();
let driftActive = false;
let rebuildCounter = 0;
let steerFrame = 0;

let qualityTier = 'q0';
let buildGen = 0;
let ready3D = false;
let lastRotationTime = 0;
let lastCameraPos = null;
const lastCamFwd = new THREE.Vector3(0, 0, -1);
let lastFocal = 1;
let viewCos = 0;
let viewSin = 1;
let bigFades = new Map();
let lilFades = new Map();
let smoothedCutScore = 0;
let lastLodMs = 0;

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
    offsetScaleAttr: new THREE.InstancedBufferAttribute(offsetScaleArr, 4),
    animParamsAttr: new THREE.InstancedBufferAttribute(animParamsArr, 4),
    detail: new Float32Array(total),
    nearby: { rocks: [], from: new THREE.Vector3(Infinity, 0, 0), time: 0 },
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

function createRockLod({ positions, surface, index }, material, maxInstances) {
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('surface', new THREE.BufferAttribute(surface, 4));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  geometry.instanceCount = 0;

  const instanced = (name, size) => {
    const attr = new THREE.InstancedBufferAttribute(new Float32Array(maxInstances * size), size);
    attr.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute(name, attr);
    return attr;
  };
  const attrs = [instanced('aOffsetScale', 4), instanced('aFadeSeed', 3), instanced('aSpinParams', 4)];

  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.visible = false;
  return { mesh, geometry, attrs, maxInstances, count: 0 };
}

function createRockEntry(rock, maxInstances, targetMeanRadius, look) {
  const shadowTexture = rock.shadow ? createShadowTexture(rock.shadow, rock.shadowSide) : null;
  const material = createRockMaterial({
    ...look,
    lightmap: lightmapRef,
    gritTexture,
    withShadow: Boolean(shadowTexture),
    shadowTexture,
    shadowSide: rock.shadowSide || 1,
    axis: rock.axis,
  });
  const lods = [createRockLod(rock, material, maxInstances)];
  if (rock.mid) lods.push(createRockLod(rock.mid, material, maxInstances));
  return {
    material,
    shadowTexture,
    lods,
    sizeScale: Math.min(targetMeanRadius / rock.meanRadius, rock.fit * 1.65),
  };
}

function disposeGroupEntries(group, entries) {
  for (const e of entries) {
    for (const lod of e.lods) {
      if (group) group.remove(lod.mesh);
      lod.geometry.dispose();
    }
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

async function buildAll3D() {
  const myGen = ++buildGen;
  const jobs = [
    ...MEGA_SEEDS.map((seed) => ({ spec: { seed, ...MEGA_SPEC }, grid: 64, withShadow: true })),
    ...BIG_SEEDS.map((seed) => ({ spec: { seed, ...CRAGGY_SPEC }, grid: 48, withMid: true })),
    ...LIL_SEEDS.map((seed) => ({ spec: { seed, ...CRAGGY_SPEC }, grid: 24 })),
  ];

  try {
    const { reqId, rocks } = await runWorkerJobs(jobs, myGen);
    if (reqId !== buildGen || !megaGroup || !bigGroup || !lilGroup) return;

    let cursor = 0;
    const fill = (group, entries, seeds, maxInstances, targetMeanRadius, lookOf) => {
      seeds.forEach((seed, i) => {
        const entry = createRockEntry(rocks[cursor++], maxInstances, targetMeanRadius, lookOf(seed, i));
        for (const lod of entry.lods) group.add(lod.mesh);
        entries.push(entry);
      });
    };
    fill(megaGroup, megaEntries, MEGA_SEEDS, 1, MEGA_MEAN_TARGET, (seed, i) => ({
      spinRate: 0.22,
      grainDistFar: 130.0,
      grainDistNear: 26.0,
      hashSeed: seed * 7919,
      gritBaseFreq: 3.4 + (i % 3) * 0.42,
    }));
    fill(bigGroup, bigEntries, BIG_SEEDS, MAX_CAP_BIG, BIG_MEAN_TARGET, (seed, i) => ({
      spinRate: (BIG_QUAD_FPS * Math.PI * 2) / QUAD_ATLAS.totalFrames,
      grainDistFar: 85.0,
      grainDistNear: 18.0,
      hashSeed: seed * 3571,
      gritBaseFreq: 2.3 + ((i * 3) % 8) * 0.13,
      impostorTumble: true,
      poseSeed: (seed * 0.6180339887) % 1,
    }));
    fill(lilGroup, lilEntries, LIL_SEEDS, MAX_CAP_LIL, LIL_MEAN_TARGET, (seed, i) => ({
      spinRate: (LIL_QUAD_FPS * Math.PI * 2) / QUAD_ATLAS.totalFrames,
      grainDistFar: 44.0,
      grainDistNear: 10.0,
      hashSeed: seed * 1237,
      gritBaseFreq: 1.9 + i * 0.20,
      impostorTumble: true,
      poseSeed: (seed * 0.6180339887) % 1,
    }));

    ready3D = true;
    refresh3DPromotion(lastCameraPos, lastRotationTime);
    // One instance per mesh lets the warm-up frames compile its pipeline; the next update resets the counts.
    for (const { lods } of [...megaEntries, ...bigEntries, ...lilEntries]) {
      for (const lod of lods) {
        lod.geometry.instanceCount = 1;
        lod.mesh.visible = true;
      }
    }
  } catch (err) {
    if (myGen !== buildGen) return;
    console.error('Failed building 3D asteroids:', err);
  }
}

export async function init(scene, data, lightmap) {
  spareIndices.length = 0;
  activeSet.clear();
  spareSet.clear();
  bigFades.clear();
  lilFades.clear();
  driftActive = false;
  rebuildCounter = 0;
  steerFrame = 0;
  smoothedCutScore = 0;
  lastLodMs = 0;
  ready3D = false;
  lastCameraPos = null;
  sceneRef = scene;
  lightmapRef = lightmap;

  initPerlin(42069);
  const exclusionZones = buildExclusionZones(data);

  const megaRng = createRng(hashString(MEGA.seed));
  const mega = createPopData(MEGA, megaRng, exclusionZones, true, 0, MEGA_SEEDS.length);
  populations.mega = mega;

  const bigRng = createRng(hashString(BIGBOI.seed));
  const big = createPopData(BIGBOI, bigRng, exclusionZones, false, 0, BIG_SEEDS.length);
  populations.big = big;

  const lilRng = createRng(LILGUY.seed);
  const lil = createPopData(LILGUY, lilRng, exclusionZones, false, LILGUY_SPARES, LIL_SEEDS.length);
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
  for (let m = 0; m < mega.count; m++) steerAroundMega(m, 0);

  megaGroup = new THREE.Group();
  bigGroup = new THREE.Group();
  lilGroup = new THREE.Group();
  scene.add(megaGroup, bigGroup, lilGroup);

  if (gritTexture) gritTexture.dispose();
  gritTexture = createRockGritTexture(THREE, 512, 69420);
  await buildAll3D();
}

const worldPos = { x: 0, y: 0, z: 0 };

// Returns one shared object, overwritten by the next call.
function worldOf(pop, index, rotationTime) {
  const os = pop.offsetScaleAttr.array;
  const cx = os[index * 4];
  const cz = os[index * 4 + 2];
  const angle = rotationTime * pop.angSpeedArr[index];
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);
  worldPos.x = cx * cosA - cz * sinA;
  worldPos.y = os[index * 4 + 1];
  worldPos.z = cx * sinA + cz * cosA;
  return worldPos;
}

function getCandidates(popKey, camX, camZ, rotationTime) {
  const pop = populations[popKey];
  const r2 = DRIFT_ACTIVATION_R * DRIFT_ACTIVATION_R;
  const candidates = [];
  for (let i = 0; i < pop.count; i++) {
    if (pop.scales[i] === 0) continue;
    const { x, z } = worldOf(pop, i, rotationTime);
    const d2 = (x - camX) ** 2 + (z - camZ) ** 2;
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
    radius: scale * COLL_RADIUS_MAP[popKey],
    mass: ROCK_DENSITY[popKey] * scale ** 3,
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
    ...getCandidates('big', camX, camZ, rotationTime),
    ...getCandidates('lil', camX, camZ, rotationTime),
  ];
  candidates.sort((a, b) => a.distSq - b.distSq);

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

function writePosition(pop, idx, x, y, z) {
  pop.offsetScaleAttr.setXYZ(idx, x, y, z);
  const qe = pop.quadEntries[pop.quadMeshIdx[idx]];
  qe.offsetScaleAttr.setXYZ(pop.quadSlot[idx], x, y, z);
  qe.offsetScaleAttr.needsUpdate = true;
}

function moveHome(popKey, idx, x, y, z) {
  const rec = activeSet.get(popKey + '-' + idx);
  if (rec) {
    rec.origX = x;
    rec.origY = y;
    rec.origZ = z;
    return;
  }
  const pop = populations[popKey];
  const os = pop.offsetScaleAttr;
  const step = Math.abs(os.getX(idx) - x) + Math.abs(os.getY(idx) - y) + Math.abs(os.getZ(idx) - z);
  if (step > STEER_MIN_STEP) writePosition(pop, idx, x, y, z);
}

// Inner radii orbit faster, so rocks slip past the Megas over time. Homes near one bend around its hull.
function steerAroundMega(m, rotationTime) {
  const mega = populations.mega;
  const mx = mega.offsetScaleAttr.getX(m);
  const my = mega.offsetScaleAttr.getY(m);
  const mz = mega.offsetScaleAttr.getZ(m);
  const orbitR = Math.hypot(mx, mz);
  for (const popKey of ['big', 'lil']) {
    const pop = populations[popKey];
    const { homes, steeredBy, scales, angSpeedArr } = pop;
    for (let i = 0; i < pop.count; i++) {
      if (scales[i] === 0) continue;
      const x = homes[i * 3];
      const y = homes[i * 3 + 1];
      const z = homes[i * 3 + 2];
      const clear = mega.scales[m] * MEGA_CLEAR_R + scales[i] * COLL_RADIUS_MAP[popKey];
      const reach = clear * STEER_REACH;
      let dist = Infinity;
      if (Math.abs(pop.animParamsAttr.getY(i) - orbitR) < reach && Math.abs(y - my) < reach) {
        const turn = rotationTime * (mega.angSpeedArr[m] - angSpeedArr[i]);
        const cosT = Math.cos(turn);
        const sinT = Math.sin(turn);
        const cx = mx * cosT - mz * sinT;
        const cz = mx * sinT + mz * cosT;
        dist = Math.max(1e-3, Math.hypot(x - cx, y - my, z - cz));
        if (dist < reach) {
          const push = (clear + dist * (1 - clear / reach)) / dist;
          steeredBy[i] = m + 1;
          moveHome(popKey, i, cx + (x - cx) * push, my + (y - my) * push, cz + (z - cz) * push);
        }
      }
      if (dist >= reach && steeredBy[i] === m + 1) {
        steeredBy[i] = 0;
        moveHome(popKey, i, x, y, z);
      }
    }
  }
}

function setShardScale(idx, scale) {
  const pop = populations.lil;
  pop.offsetScaleAttr.setW(idx, scale);
  pop.quadEntries[pop.quadMeshIdx[idx]].offsetScaleAttr.setW(pop.quadSlot[idx], scale);
}

function retireOldestShards(count, now) {
  const live = [...activeSet.values()].filter((r) => r.isSpare && !r.deactivating);
  live.sort((a, b) => a.spawnTime - b.spawnTime);
  for (const rec of live.slice(0, count)) {
    rec.deactivating = true;
    rec.deactivationTime = now;
  }
}

function returnSpareShard(idx) {
  const pop = populations.lil;
  const qe = pop.quadEntries[pop.quadMeshIdx[idx]];
  setShardScale(idx, 0);
  pop.scales[idx] = 0;
  qe.offsetScaleAttr.needsUpdate = true;
  qe.fadeAttr.setX(pop.quadSlot[idx], 0);
  qe.fadeAttr.needsUpdate = true;
  lilFades.delete(idx);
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

    const retire = rec.deactivating ? Math.min(1, (now - rec.deactivationTime) / DRIFT_EASE_OUT) : 0;
    if (retire > 0 && rec.isSpare) setShardScale(rec.index, rec.scale * (1 - easeInQuad(retire)));
    if (retire >= 1 && rec.isSpare) {
      keysToRemove.push(key);
      continue;
    }

    if (rec.deactivating && !rec.isSpare) {
      const e = Math.min(1, easeOutQuad(retire) * delta * 3);
      rec.x += (rec.origX - rec.x) * e;
      rec.y += (rec.origY - rec.y) * e;
      rec.z += (rec.origZ - rec.z) * e;
      rec.vx *= 0.9;
      rec.vy *= 0.9;
      rec.vz *= 0.9;
      const dx = rec.x - rec.origX;
      const dy = rec.y - rec.origY;
      const dz = rec.z - rec.origZ;
      if (retire >= 1 || dx * dx + dy * dy + dz * dz < 0.001) {
        rec.x = rec.origX;
        rec.y = rec.origY;
        rec.z = rec.origZ;
        keysToRemove.push(key);
        continue;
      }
    } else {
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
      writePosition(populations[rec.pop], rec.index, rec.origX, rec.origY, rec.origZ);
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

  if (spareIndices.length - available < SHARD_RESERVE) retireOldestShards(SPLIT_MAX, now);

  const bigPop = populations.big;
  bigPop.offsetScaleAttr.setW(rec.index, 0);
  const be = bigPop.quadEntries[bigPop.quadMeshIdx[rec.index]];
  be.offsetScaleAttr.setW(bigPop.quadSlot[rec.index], 0);
  be.offsetScaleAttr.needsUpdate = true;
  bigPop.scales[rec.index] = 0;

  const pop = populations.lil;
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
    const qe = pop.quadEntries[pop.quadMeshIdx[si]];
    const qs = pop.quadSlot[si];
    qe.offsetScaleAttr.setXYZW(qs, fx, fy, fz, fragScale);
    qe.offsetScaleAttr.needsUpdate = true;
    qe.animParamsAttr.setXYZW(qs, ap.getX(si), ap.getY(si), ap.getZ(si), ap.getW(si));
    qe.animParamsAttr.needsUpdate = true;
    spareSet.add(si);

    activeSet.set('lil-' + si, {
      pop: 'lil', index: si,
      origX: rec.x + (fx - rec.x) * SHARD_SCATTER,
      origY: rec.y + (fy - rec.y) * SHARD_SCATTER,
      origZ: rec.z + (fz - rec.z) * SHARD_SCATTER,
      origR: rec.origR || 160,
      x: fx, y: fy, z: fz,
      vx: Math.cos(angle) * speed * 1.4 + rec.vx * 0.5,
      vy: (Math.random() - 0.5) * speed * 0.6 + rec.vy * 0.5,
      vz: Math.sin(angle) * speed * 1.4 + rec.vz * 0.5,
      radius: fragScale * LIL_COLL_R,
      mass: ROCK_DENSITY.lil * fragScale ** 3,
      scale: fragScale,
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

  return true;
}

function flipAnimDir(popKey, index, rotationTime) {
  const pop = populations[popKey];
  const ap = pop.animParamsAttr;
  const newOffset = -2 * rotationTime - ap.getX(index);
  const newDir = -ap.getW(index);
  ap.setX(index, newOffset);
  ap.setW(index, newDir);
  const qe = pop.quadEntries[pop.quadMeshIdx[index]];
  const qs = pop.quadSlot[index];
  qe.animParamsAttr.setX(qs, newOffset);
  qe.animParamsAttr.setW(qs, newDir);
  qe.animParamsAttr.needsUpdate = true;
}

function turnRec(rec, cosT, sinT) {
  const { x, z, vx, vz } = rec;
  rec.x = x * cosT - z * sinT;
  rec.z = x * sinT + z * cosT;
  rec.vx = vx * cosT - vz * sinT;
  rec.vz = vx * sinT + vz * cosT;
}

function resolveCollisions(now, rotationTime) {
  const grid = new Map();
  const pendingSplits = [];
  const inv = 1 / COLL_GRID_SIZE;
  const megaPop = populations.mega;

  // Rocks at different radii only line up as drawn once turned into one shared rotating frame.
  const frameSpeed = asteroidAngularSpeed(Math.hypot(lastCameraPos.x, lastCameraPos.z));
  for (const rec of activeSet.values()) {
    const turn = rotationTime * (populations[rec.pop].angSpeedArr[rec.index] - frameSpeed);
    rec.cosT = Math.cos(turn);
    rec.sinT = Math.sin(turn);
    turnRec(rec, rec.cosT, rec.sinT);
  }

  // Uncapped, so drifting rocks always stay outside the Mega hulls.
  for (let m = 0; m < megaPop.count; m++) {
    const turn = rotationTime * (megaPop.angSpeedArr[m] - frameSpeed);
    const cosT = Math.cos(turn);
    const sinT = Math.sin(turn);
    const homeX = megaPop.offsetScaleAttr.getX(m);
    const homeZ = megaPop.offsetScaleAttr.getZ(m);
    const mx = homeX * cosT - homeZ * sinT;
    const my = megaPop.offsetScaleAttr.getY(m);
    const mz = homeX * sinT + homeZ * cosT;
    const megaR = megaPop.scales[m] * MEGA_COLL_R;
    for (const rec of activeSet.values()) {
      if (rec.deactivating) continue;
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

  for (const [, rec] of activeSet) {
    if (rec.deactivating || !rec.easeComplete) continue;
    const cellKey = (Math.floor(rec.x * inv) << 16) | (Math.floor(rec.z * inv) & 0xFFFF);
    if (!grid.has(cellKey)) grid.set(cellKey, []);
    grid.get(cellKey).push(rec);
  }

  for (const [cellKey, cell] of grid) {
    const cx = cellKey >> 16;
    const cz = (cellKey << 16) >> 16;
    for (const [dx, dz] of COLL_NEIGHBORS) {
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

          const total = a.mass + b.mass;
          const aS = b.mass / total;
          const bS = a.mass / total;
          a.x -= nx * overlap * aS; a.y -= ny * overlap * aS; a.z -= nz * overlap * aS;
          b.x += nx * overlap * bS; b.y += ny * overlap * bS; b.z += nz * overlap * bS;

          const relVn = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny + (a.vz - b.vz) * nz;
          if (relVn <= 0) { a.collisionsThisFrame++; b.collisionsThisFrame++; continue; }

          const impulse = relVn * (1 + COLL_RESTITUTION) / (1 / a.mass + 1 / b.mass);
          const kickA = impulse / a.mass;
          const kickB = impulse / b.mass;
          a.vx -= kickA * nx; a.vy -= kickA * ny; a.vz -= kickA * nz;
          b.vx += kickB * nx; b.vy += kickB * ny; b.vz += kickB * nz;
          a.collisionsThisFrame++;
          b.collisionsThisFrame++;

          const aReady = (now - a.lastCollisionTime) > COLLISION_COOLDOWN;
          const bReady = (now - b.lastCollisionTime) > COLLISION_COOLDOWN;
          if (!aReady && !bReady) continue;
          if (aReady) a.lastCollisionTime = now;
          if (bReady) b.lastCollisionTime = now;

          const aLighter = a.mass <= b.mass;
          if (aReady && Math.random() < (aLighter ? ANIM_REVERSE_CHANCE_LIGHT : ANIM_REVERSE_CHANCE_HEAVY)) {
            flipAnimDir(a.pop, a.index, rotationTime);
          }
          if (bReady && Math.random() < (aLighter ? ANIM_REVERSE_CHANCE_HEAVY : ANIM_REVERSE_CHANCE_LIGHT)) {
            flipAnimDir(b.pop, b.index, rotationTime);
          }
          if (a.pop === 'big' && aReady && Math.random() < SPLIT_CHANCE) pendingSplits.push(a);
          if (b.pop === 'big' && bReady && Math.random() < SPLIT_CHANCE) pendingSplits.push(b);
        }
      }
    }
  }

  for (const rec of activeSet.values()) turnRec(rec, rec.cosT, -rec.sinT);

  for (const rec of pendingSplits) {
    const key = 'big-' + rec.index;
    if (!activeSet.has(key)) continue;
    if (splitBigBoi(rec, now)) activeSet.delete(key);
  }
}

function flushBuffers() {
  for (const rec of activeSet.values()) writePosition(populations[rec.pop], rec.index, rec.x, rec.y, rec.z);
}

function syncPopFade(pop, prev, next) {
  const setFade = (idx, value) => {
    const qe = pop.quadEntries[pop.quadMeshIdx[idx]];
    qe.fadeAttr.setX(pop.quadSlot[idx], value);
    qe.fadeAttr.needsUpdate = true;
  };
  for (const idx of prev.keys()) if (!next.has(idx)) setFade(idx, 0);
  for (const [idx, value] of next) {
    if (Math.abs((prev.get(idx) ?? -1) - value) > 1e-4) setFade(idx, value);
  }
}

// Draws the dither range from–to, so meshes given touching ranges fill each other's holes.
function writeInstance(lod, sizeScale, pop, idx, from, to) {
  if (lod.count >= lod.maxInstances) return false;
  const slot = lod.count++;
  const os = pop.offsetScaleAttr;
  const ap = pop.animParamsAttr;
  const [offsetScale, fadeSeed, spin] = lod.attrs;
  offsetScale.setXYZW(slot, os.getX(idx), os.getY(idx), os.getZ(idx), os.getW(idx) * sizeScale);
  fadeSeed.setXYZ(slot, from, to >= 1 ? 2 : to, pop.seedHashArr[idx]);
  spin.setXYZW(slot, ap.getX(idx), ap.getY(idx), ap.getZ(idx), ap.getW(idx));
  return true;
}

function inView(pop, idx) {
  if (!lastCameraPos) return true;
  const at = worldOf(pop, idx, lastRotationTime);
  const dx = at.x - lastCameraPos.x;
  const dy = at.y - lastCameraPos.y;
  const dz = at.z - lastCameraPos.z;
  const ahead = dx * lastCamFwd.x + dy * lastCamFwd.y + dz * lastCamFwd.z;
  const aside = Math.sqrt(Math.max(0, dx * dx + dy * dy + dz * dz - ahead * ahead));
  return aside * viewCos - ahead * viewSin < pop.offsetScaleAttr.getW(idx);
}

// False only when the instance buffers are full. An off-screen rock counts as placed and keeps its fade.
function placeRock(entries, pop, idx, fade) {
  if (!inView(pop, idx)) return true;
  const { lods: [full, mid], sizeScale } = entries[pop.archetypeIdx[idx]];
  const split = mid ? fade * pop.detail[idx] : fade;
  if (split >= fade) return writeInstance(full, sizeScale, pop, idx, 0, fade);
  if (split > 0 && !writeInstance(full, sizeScale, pop, idx, 0, split)) return false;
  return writeInstance(mid, sizeScale, pop, idx, split, fade);
}

function clearCounts(entries) {
  for (const e of entries) for (const lod of e.lods) lod.count = 0;
}

function commitEntries(entries) {
  for (const e of entries) {
    for (const lod of e.lods) {
      lod.mesh.visible = lod.count > 0;
      if (lod.count === 0) continue;
      lod.geometry.instanceCount = lod.count;
      for (const attr of lod.attrs) attr.needsUpdate = true;
    }
  }
}

// Lists rocks a little past promotion range, reused until the camera or the belt has moved that margin.
function nearbyRocks(pop, promoR, cameraPos, rotationTime) {
  const { nearby } = pop;
  const moved = nearby.from.distanceTo(cameraPos) + Math.abs(rotationTime - nearby.time) * BELT_SPEED;
  if (moved < NEARBY_MARGIN) return nearby.rocks;
  nearby.from.copy(cameraPos);
  nearby.time = rotationTime;
  nearby.rocks.length = 0;
  const reach = promoR + NEARBY_MARGIN + DRIFT_SLACK;
  const camR = Math.hypot(cameraPos.x, cameraPos.z);
  for (let i = 0; i < pop.count; i++) {
    if (Math.abs(pop.animParamsAttr.getY(i) - camR) > reach + 14) continue;
    const { x, y, z } = worldOf(pop, i, rotationTime);
    const d2 = (x - cameraPos.x) ** 2 + (y - cameraPos.y) ** 2 + (z - cameraPos.z) ** 2;
    if (d2 < reach * reach) nearby.rocks.push(i);
  }
  return nearby.rocks;
}

function gatherRocks(popKey, cameraPos, rotationTime, out) {
  const pop = populations[popKey];
  const { promoR, fullR, sizeLo, sizeHi, weight } = PROMOTION[popKey];
  for (const i of nearbyRocks(pop, promoR, cameraPos, rotationTime)) {
    const scale = pop.scales[i];
    if (scale === 0) continue;
    const at = worldOf(pop, i, rotationTime);
    const dx = at.x - cameraPos.x;
    const dy = at.y - cameraPos.y;
    const dz = at.z - cameraPos.z;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > promoR * promoR) continue;
    const dist = Math.sqrt(d2);
    const cosAngle = (dx * lastCamFwd.x + dy * lastCamFwd.y + dz * lastCamFwd.z) / Math.max(dist, 0.001);
    const nearBlend = 1.0 - smoothstep(14, 26, dist);
    const coneBase = 0.22 + 0.78 * smoothstep(-0.20, 0.40, cosAngle);
    const coneWeight = coneBase + (1.0 - coneBase) * nearBlend;
    const appSize = scale / Math.max(dist, 0.5);
    const baseFade = Math.min(1.0 - smoothstep(fullR, promoR, dist), smoothstep(sizeLo, sizeHi, appSize));
    pop.detail[i] = smoothstep(MID_BELOW, FULL_ABOVE, appSize * lastFocal);
    out.push({ big: popKey === 'big', i, baseFade, score: appSize * weight * coneWeight, spare: false });
  }
}

function gatherShards(cameraPos, rotationTime, out) {
  const pop = populations.lil;
  for (const i of spareSet) {
    const scale = pop.offsetScaleAttr.getW(i);
    if (scale <= 0) continue;
    const at = worldOf(pop, i, rotationTime);
    const dist = Math.hypot(at.x - cameraPos.x, at.y - cameraPos.y, at.z - cameraPos.z);
    if (dist > LIL_SPARE_PROMO_R) continue;
    out.push({ big: false, i, baseFade: 1.0, score: 1000 + scale / Math.max(dist, 0.5), spare: true });
  }
}

// Uncapped by the tier limit, so demoted rocks never snap on fast camera pans.
function fadeOutRest(entries, pop, prev, next, step) {
  for (const [idx, cur] of prev) {
    const fade = cur - step;
    if (next.has(idx) || fade <= 0.001 || pop.offsetScaleAttr.getW(idx) <= 0) continue;
    if (placeRock(entries, pop, idx, fade)) next.set(idx, fade);
  }
}

function refresh3DPromotion(cameraPos, rotationTime) {
  if (!ready3D) return;
  const { mega: megaPop, big: bigPop, lil: lilPop } = populations;

  clearCounts(megaEntries);
  for (let i = 0; i < megaPop.count; i++) placeRock(megaEntries, megaPop, i, 1.0);
  commitEntries(megaEntries);

  clearCounts(bigEntries);
  clearCounts(lilEntries);
  const nextBig = new Map();
  const nextLil = new Map();
  const tier = QUALITY_TIERS[qualityTier];
  if (!cameraPos || tier.limit === 0) {
    smoothedCutScore = 0;
    lastLodMs = 0;
  } else {
    const nowMs = performance.now();
    const lodDt = lastLodMs > 0 ? Math.min(0.05, Math.max(0.001, (nowMs - lastLodMs) / 1000)) : 0.016;
    lastLodMs = nowMs;

    const candidates = [];
    gatherRocks('big', cameraPos, rotationTime, candidates);
    gatherShards(cameraPos, rotationTime, candidates);
    if (tier.allowLil) gatherRocks('lil', cameraPos, rotationTime, candidates);
    candidates.sort((a, b) => b.score - a.score);

    const cutLerp = 1 - Math.exp(-lodDt * 8);
    if (candidates.length > tier.limit) {
      const rawCut = candidates[tier.limit].score;
      smoothedCutScore = smoothedCutScore > 0
        ? smoothedCutScore + (rawCut - smoothedCutScore) * cutLerp
        : rawCut;
    } else {
      smoothedCutScore *= 1 - cutLerp;
    }

    let promoted = 0;
    for (const c of candidates) {
      if (promoted >= tier.limit) break;
      const cur = (c.big ? bigFades : lilFades).get(c.i) ?? 0;
      let next = 1.0;
      if (!c.spare) {
        const poolFade = smoothedCutScore > 1e-5
          ? smoothstep(smoothedCutScore * 0.94, smoothedCutScore * 1.55, c.score)
          : 1.0;
        const target = Math.min(c.baseFade, poolFade);
        if (cur <= 0 && target < 0.03) continue;
        next = cur + Math.max(-FADE_OUT_RATE * lodDt, Math.min(FADE_IN_RATE * lodDt, target - cur));
        if (next <= 0.001) continue;
      }
      if (!placeRock(c.big ? bigEntries : lilEntries, c.big ? bigPop : lilPop, c.i, next)) continue;
      (c.big ? nextBig : nextLil).set(c.i, next);
      promoted++;
    }

    fadeOutRest(bigEntries, bigPop, bigFades, nextBig, FADE_OUT_RATE * lodDt);
    fadeOutRest(lilEntries, lilPop, lilFades, nextLil, FADE_OUT_RATE * lodDt);
  }

  syncPopFade(bigPop, bigFades, nextBig);
  syncPopFade(lilPop, lilFades, nextLil);
  bigFades = nextBig;
  lilFades = nextLil;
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
    const p = camera.projectionMatrix.elements;
    lastFocal = p[5];
    // Half-angle of the cone through the screen corners.
    const corner = Math.atan(Math.hypot(1 / p[0], 1 / p[5]));
    viewCos = Math.cos(corner);
    viewSin = Math.sin(corner);
  }

  if (!populations.big) return;

  if (++steerFrame >= STEER_INTERVAL * populations.mega.count) steerFrame = 0;
  if (steerFrame % STEER_INTERVAL === 0) steerAroundMega(steerFrame / STEER_INTERVAL, rotationTime);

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
  bigFades.clear();
  lilFades.clear();
  activeSet.clear();
  spareSet.clear();
  spareIndices.length = 0;
  driftActive = false;
  rebuildCounter = 0;
  steerFrame = 0;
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
