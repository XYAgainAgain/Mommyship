import * as THREE from 'three';
import { NodeMaterial, MeshBasicNodeMaterial } from 'three/webgpu';
import { uniform, float, vec3, Fn, length, exp, max, normalize, dot, Discard, If, varying, varyingProperty, positionLocal, texture, uv, vec2, vec4 } from 'three/tsl';
import { createPlanetDetailVert, craterVert, terrainMain as terrainVert, uTime as vertUTime } from './tsl/vert/planet-detail.tsl.js';
import { createPlanetDetailFrag, uTime as fragUTime } from './tsl/frag/planet-detail.tsl.js';
import { main as atmoVert } from './tsl/vert/planet-atmo.tsl.js';
import { main as atmoFrag, uTime as atmoUTime } from './tsl/frag/planet-atmo.tsl.js';
import { createRng } from './rng.js';
import { parsePlanetType, findParentStar, hashString } from './planet-params.js';
import { PLANET_SUBTYPES } from './planet-subtypes.js';
import { BARREN_MODE, bodyRadius, cloudLift, cloudShare, NO_RIVERS, setTerrainUniforms, TERRAIN_MODE } from './terrain.js';

const DETAIL_SEGMENTS = 48;
const DETAIL_ROWS = 32;
const TALL_RELIEF = 0.07; // peakHeight × rangeHeight; past it, the coarse mesh turns long slopes into spikes
const MARKER_RADIUS = 2.5;
const POOL_SIZE = 12;
/* Cinema grows the pool to fit a whole system */
const POOL_HARD_CAP = 40;
const MAX_ACTIVATE_PER_FRAME = 4;
const GLOW_SCALE = 1.8;

/* Apparent size: visualRadius / dist, in radians */
export const SIZE_FULL = 0.0267;
export const SIZE_ACTIVATE = 0.0222;
export const SIZE_RELEASE = 0.0178;
/* visualRadius of a depth-1, size-M planet, the one the shader's LOD distances are tuned on */
export const LOD_REF_RADIUS = 0.6;

const ATMO_BY_SUBTYPE = new Map(PLANET_SUBTYPES.map(s => [s.name, s]));
const DEFER_DEPTH_MODES = new Set(PLANET_SUBTYPES.filter(s => s.deferDepthWrite).map(s => s.mode));

/* [ mode, depthWrite ] */
const SURFACES = [
  ...PLANET_SUBTYPES.map(s => [s.mode, true]),
  ...PLANET_SUBTYPES.filter(s => s.deferDepthWrite).map(s => [s.mode, false])
];

/* [ type, default ]; a single number fills a whole vector */
const SURFACE_UNIFORMS = {
  pSeed: ['float', 0], pSlopeness: ['float', 1], pOceanLevel: ['float', 0.3], pTemperature: ['float', 0.5],
  pCraterDensity: ['float', 0], pSpecular: ['float', 0],
  pBaseColor1: ['vec3', 0], pBaseColor2: ['vec3', 0], pBaseColor3: ['vec3', 0],
  pAtmoIntensity: ['float', 0.2], pAtmoTint: ['vec3', 0],
  pBandCount: ['float', 8], pWarpStrength: ['float', 0], pStormSize: ['float', 0],
  pCrackScale: ['float', 5], pSubsurfaceColor: ['vec3', 0], pEmissiveIntensity: ['float', 0],
  pEmissiveColor: ['vec3', 0], pBulbosity: ['float', 0],
  pRoughness: ['float', 0.7], pMetalness: ['float', 0], pCrystalMetric: ['int', 0],
  pMoistureOffset: ['float', 0], pBiomeCount: ['float', 0.5],
  pRotation: ['mat3'], pLightDir: ['vec3', 0, 1, 0], pLodDist: ['float', 18], pFadeIn: ['float', 1], pOpacity: ['float', -1],
  pCloudCover: ['float', 0], pCloudColor: ['vec3', 1], pStorminess: ['float', 0],
  pTerrainType: ['int', 1], pCrackPattern: ['int', 0],
  pDisplacementAmp: ['float', 0.03], pLumpiness: ['float', 0], pWobble: ['float', 0],
  pLand: ['vec4', 1], pRange: ['vec4', 1], pGround: ['vec4', 0], pClimate: ['vec3', 0]
};
const ATMO_UNIFORMS = {
  pAtmoTintA: ['vec3', 0], pAtmoIntensityA: ['float', 0.2], pAtmoLightDir: ['vec3', 0, 1, 0], pAtmoFadeIn: ['float', 1],
  pAtmoCloudCover: ['float', 0], pAtmoCloudColor: ['vec3', 1], pAtmoStorminess: ['float', 0],
  pAtmoSeed: ['float', 0], pAtmoPlanetMode: ['int', 0], pAtmoBandCount: ['float', 8], pCloudRotation: ['mat3']
};

function defaultValue([type, x, y = x, z = x]) {
  return type === 'mat3' ? new THREE.Matrix3() : type === 'vec4' ? new THREE.Vector4(x, x, x, x) : type === 'vec2' ? new THREE.Vector2(x, x) : type === 'vec3' ? new THREE.Vector3(x, y, z) : x;
}

/* One set of nodes for the whole pool; each reads its value off the mesh being drawn */
function poolUniforms(spec) {
  const nodes = {};
  for (const key in spec) {
    nodes[key] = uniform(defaultValue(spec[key]), spec[key][0]).onObjectUpdate(({ object }) => object.userData.uniforms[key].value);
  }
  return nodes;
}

function uniformValues(spec) {
  const values = {};
  for (const key in spec) values[key] = { value: defaultValue(spec[key]) };
  return values;
}

function computeAtmoDensity(params) {
  if (params.atmosphereIntensity < 0.1) return 1.0;
  const sub = ATMO_BY_SUBTYPE.get(params.subtype);
  if (!sub || !sub.atmoCoeff) return sub ? sub.atmoBase : 1.02;
  return sub.atmoBase + params.atmosphereIntensity * sub.atmoCoeff;
}

/* Not a literal: Firefox's Naga rejects mix(2, 4, q) when q is an inlined 1.0 */
const uDetailQuality = uniform(float(1.0));

const vGlowUv = varying(vec2(), 'vGlowUv');
/* Must return a position, or TSL emits invalid WGSL. Has no billboarding yet. */
const glowVertNode = /*@__PURE__*/ Fn(() => {
  vGlowUv.assign(uv().mul(2.0).sub(1.0));
  return positionLocal;
});
const vGlowUvRead = varyingProperty('vec2', 'vGlowUv');

function createGlowFragFn(pGlowColor, pGlowIntensity, pGlowLightDir, pGlowFadeIn) {
  return /*@__PURE__*/ Fn(() => {
    const r = length(vGlowUvRead);
    If(r.greaterThan(1.0), () => { Discard(); });
    const glow = exp(r.mul(r).mul(-3.5)).mul(0.6).add(exp(r.mul(r).mul(-1.2)).mul(0.2));
    const L = normalize(pGlowLightDir);
    const lightBias = max(0.0, dot(vGlowUvRead, L.xy).mul(0.4).add(0.6));
    const scaledGlow = glow.mul(lightBias).mul(pGlowIntensity).mul(pGlowFadeIn);
    return vec4(pGlowColor.mul(scaledGlow), 1.0);
  });
}

/* axialTilt is in degrees; only terrestrial and barren params carry it and spinSpeed */
export function detailSpin({ seed, lumpiness, axialTilt, spinSpeed }) {
  const rng = createRng(seed + 777);
  const isLumpy = (lumpiness || 0) > 0.05;
  const autoTilt = isLumpy ? 15 + rng.next() * 75 : 5 + rng.next() * 25;
  const tiltRad = (axialTilt ?? autoTilt) * Math.PI / 180;
  const azimuth = rng.next() * Math.PI * 2;
  const axis = new THREE.Vector3(
    Math.sin(tiltRad) * Math.cos(azimuth),
    Math.cos(tiltRad),
    Math.sin(tiltRad) * Math.sin(azimuth)
  ).normalize();
  const autoSpeed = isLumpy ? 0.06 + rng.next() * 0.18 : 0.03 + rng.next() * 0.08;
  return { axis, speed: spinSpeed ?? autoSpeed, autoTilt, autoSpeed };
}

/* needRivers(bodyId) runs when a close-up opens without its river map */
export async function createPlanetDetail(renderer, needRivers) {
  const surfaceGeo = new THREE.SphereGeometry(MARKER_RADIUS, DETAIL_SEGMENTS, DETAIL_ROWS);
  const tallGeo = new THREE.SphereGeometry(MARKER_RADIUS, DETAIL_SEGMENTS * 2, DETAIL_ROWS * 2);
  tallGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), MARKER_RADIUS * 1.4); // Culling can't see vertex displacement
  const craterGeo = new THREE.SphereGeometry(MARKER_RADIUS, DETAIL_SEGMENTS * 3, DETAIL_ROWS * 3);
  craterGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), MARKER_RADIUS * 4.9); // Every noise at its peak, with lumps at 2 and relief at 3
  const atmoGeo = new THREE.SphereGeometry(MARKER_RADIUS, DETAIL_SEGMENTS, DETAIL_ROWS);

  const surfaceGeometry = p => p.mode === BARREN_MODE ? craterGeo : p.mode === TERRAIN_MODE && p.peakHeight * p.rangeHeight > TALL_RELIEF ? tallGeo : surfaceGeo;

  const pool = [];
  const container = new THREE.Group();

  const s = poolUniforms(SURFACE_UNIFORMS);
  s.pRiverMap = texture(NO_RIVERS).onObjectUpdate(({ object }) => object.userData.uniforms.pRiverMap.value);
  const surfaceValues = () => ({ ...uniformValues(SURFACE_UNIFORMS), pRiverMap: { value: NO_RIVERS } });
  const surfaceMats = new Map();

  function surfaceMaterial(mode, depthWrite) {
    const key = depthWrite ? mode : ~mode;
    let mat = surfaceMats.get(key);
    if (mat) return mat;
    mat = new NodeMaterial();
    mat.positionNode = mode === TERRAIN_MODE ? terrainVert(s.pSeed, s.pLand, s.pRange, s.pGround, s.pRotation, s.pFadeIn)
      : mode === BARREN_MODE ? craterVert(s.pSeed, s.pLand, s.pRange, s.pGround, s.pRotation, s.pFadeIn)
      : createPlanetDetailVert(mode)(s.pSeed, s.pDisplacementAmp, s.pLumpiness, s.pRotation, s.pFadeIn, s.pWobble);
    mat.fragmentNode = createPlanetDetailFrag(mode)(
      s.pSeed, s.pSlopeness, s.pOceanLevel, s.pTemperature, s.pCraterDensity, s.pSpecular,
      s.pBaseColor1, s.pBaseColor2, s.pBaseColor3, s.pAtmoIntensity, s.pAtmoTint,
      s.pBandCount, s.pWarpStrength, s.pStormSize,
      s.pCrackScale, s.pSubsurfaceColor, s.pEmissiveIntensity, s.pEmissiveColor, s.pBulbosity,
      s.pRoughness, s.pMetalness, s.pCrystalMetric, s.pMoistureOffset, s.pBiomeCount,
      s.pRotation, s.pLightDir, s.pLodDist, s.pFadeIn, s.pOpacity,
      s.pCloudCover, s.pCloudColor, s.pStorminess, uDetailQuality, s.pTerrainType, s.pCrackPattern,
      s.pLand, s.pRange, s.pGround, s.pClimate, s.pRiverMap
    );
    mat.transparent = true;
    /* The dithered crossfade keeps pixels opaque, so depth is valid mid-fade */
    mat.depthWrite = depthWrite;
    surfaceMats.set(key, mat);
    return mat;
  }

  const a = poolUniforms(ATMO_UNIFORMS);
  const atmoMat = new NodeMaterial();
  atmoMat.positionNode = atmoVert(a.pCloudRotation);
  atmoMat.fragmentNode = atmoFrag(
    a.pAtmoTintA, a.pAtmoIntensityA, a.pAtmoLightDir, a.pAtmoFadeIn,
    a.pAtmoCloudCover, a.pAtmoCloudColor, a.pAtmoStorminess,
    a.pAtmoSeed, a.pAtmoPlanetMode, a.pAtmoBandCount
  );
  atmoMat.transparent = true;
  atmoMat.blending = THREE.CustomBlending;
  atmoMat.blendSrc = THREE.OneFactor;
  atmoMat.blendDst = THREE.OneMinusSrcAlphaFactor;
  atmoMat.blendSrcAlpha = THREE.OneFactor;
  atmoMat.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
  atmoMat.depthWrite = false;
  atmoMat.depthTest = true;
  atmoMat.side = THREE.DoubleSide;

  function makePoolEntry() {
    /* The warm-up needs every material on the idle pool: POOL_SIZE ≥ SURFACES.length */
    const mesh = new THREE.Mesh(surfaceGeo, surfaceMaterial(...SURFACES[pool.length % SURFACES.length]));
    const surface = mesh.userData.uniforms = surfaceValues();
    mesh.scale.setScalar(0.95);

    const hitboxGeo = new THREE.SphereGeometry(MARKER_RADIUS, 24, 16);
    const hitbox = new THREE.Mesh(hitboxGeo, new THREE.MeshBasicMaterial({
      visible: false, depthWrite: false,
    }));

    const atmoMesh = new THREE.Mesh(atmoGeo, atmoMat);
    const atmo = atmoMesh.userData.uniforms = uniformValues(ATMO_UNIFORMS);
    atmoMesh.renderOrder = 6;
    atmoMesh.visible = false;
    atmoMesh.raycast = () => {};

    const pGlowColor = uniform(vec3(0, 0, 0));
    const pGlowIntensity = uniform(float(0.3));
    const pGlowLightDir = uniform(new THREE.Vector3(0, 1, 0));
    const pGlowFadeIn = uniform(float(1.0));

    const glowMat = new MeshBasicNodeMaterial();
    glowMat.positionNode = glowVertNode();
    glowMat.fragmentNode = createGlowFragFn(pGlowColor, pGlowIntensity, pGlowLightDir, pGlowFadeIn)();
    glowMat.transparent = true;
    glowMat.blending = THREE.AdditiveBlending;
    glowMat.depthWrite = false;
    glowMat.depthTest = false;

    const glowPlane = new THREE.PlaneGeometry(1, 1);
    const glowMesh = new THREE.Mesh(glowPlane, glowMat);
    glowMesh.renderOrder = 4;
    glowMesh.visible = false;
    glowMesh.userData.parked = true;
    glowMesh.raycast = () => {};

    const group = new THREE.Group();
    group.add(mesh);
    group.add(atmoMesh);
    group.add(glowMesh);
    group.add(hitbox);
    group.visible = false;
    group.renderOrder = 5;

    const entry = {
      group, mesh, hitbox, atmoMesh, glowMat, glowMesh,
      bodyId: null, parentStarId: null, params: null, radius: 1.0, mode: 0, cloudCover: 0,
      atmoDensity: 1.03,
      rotAxis: new THREE.Vector3(0, 1, 0), rotSpeed: 0.1,
      ...surface, ...atmo,
      pGlowColor, pGlowIntensity, pGlowLightDir, pGlowFadeIn,
    };
    pool.push(entry);
    container.add(entry.group);
    return entry;
  }

  for (let p = 0; p < POOL_SIZE; p++) makePoolEntry();

  const _rotQuat = new THREE.Quaternion();
  const _rotMat3 = new THREE.Matrix3();
  const _rotMat4 = new THREE.Matrix4();
  const _lightDir = new THREE.Vector3();
  const _normal = new THREE.Vector3();
  const _color = new THREE.Color();

  let cachedPlanetIds = null;
  let paramsCache = null;
  const activeIds = new Set();
  const activationQueue = [];
  const lastAppSizes = new Map();

  function setParamsCache(cache) { paramsCache = cache; }

  function activate(entry, bodyId, body, bodies) {
    const cached = paramsCache?.get(bodyId);
    const params = cached || parsePlanetType(body, bodyId, findParentStar(bodyId, bodies), bodies);
    const seed = hashString(bodyId);

    entry.pSeed.value              = seed;
    entry.pSlopeness.value         = params.slopeness;
    entry.pOceanLevel.value        = params.oceanLevel;
    entry.pTemperature.value       = params.temperature;
    entry.pCraterDensity.value     = params.craterDensity;
    entry.pSpecular.value          = params.specular;
    _color.set(params.baseColor1);
    entry.pBaseColor1.value.set(_color.r, _color.g, _color.b);
    _color.set(params.baseColor2);
    entry.pBaseColor2.value.set(_color.r, _color.g, _color.b);
    _color.set(params.baseColor3);
    entry.pBaseColor3.value.set(_color.r, _color.g, _color.b);
    entry.pAtmoIntensity.value     = params.atmosphereIntensity;
    _color.set(params.atmosphereTint);
    entry.pAtmoTint.value.set(_color.r, _color.g, _color.b);
    entry.pCloudCover.value        = params.cloudCover ?? 0;
    _color.set(params.cloudColor ?? '#ffffff');
    entry.pCloudColor.value.set(_color.r, _color.g, _color.b);
    entry.pStorminess.value        = params.storminess ?? 0;
    entry.pBandCount.value         = params.bandCount;
    entry.pWarpStrength.value      = params.warpStrength;
    entry.pStormSize.value         = params.stormSize;
    entry.pCrackScale.value        = params.crackScale;
    _color.set(params.subsurfaceColor);
    entry.pSubsurfaceColor.value.set(_color.r, _color.g, _color.b);
    entry.pEmissiveIntensity.value = params.emissiveIntensity;
    _color.set(params.emissiveColor);
    entry.pEmissiveColor.value.set(_color.r, _color.g, _color.b);
    entry.pBulbosity.value         = params.bulbosity;
    entry.pDisplacementAmp.value   = params.displacementAmp;
    entry.pLumpiness.value         = params.lumpiness || 0.0;
    entry.pWobble.value            = params.wobble;
    entry.pRoughness.value         = params.roughness ?? 0.7;
    entry.pMetalness.value         = params.metalness ?? 0.0;
    entry.pCrystalMetric.value     = params.crystalMetric ?? 0;
    entry.pMoistureOffset.value    = params.moistureOffset ?? 0.0;
    entry.pBiomeCount.value        = params.biomeCount ?? 0.5;
    entry.pTerrainType.value       = params.terrainType ?? 1;
    entry.pCrackPattern.value      = params.crackPattern ?? 0;
    entry.pOpacity.value           = params.opacity ?? 1.0;
    setSurface(entry, params);

    if (params.rivers > 0 && entry.pRiverMap.value === NO_RIVERS) needRivers(bodyId);

    entry.radius = params.radius;

    const ad = computeAtmoDensity(params);
    entry.atmoDensity = ad;
    _color.set(params.atmosphereTint);
    entry.pAtmoTintA.value.set(_color.r, _color.g, _color.b);
    entry.pAtmoIntensityA.value = params.atmosphereIntensity;
    entry.cloudCover = params.cloudCover ?? 0;
    _color.set(params.cloudColor ?? '#ffffff');
    entry.pAtmoCloudColor.value.set(_color.r, _color.g, _color.b);
    entry.pAtmoStorminess.value = params.storminess ?? 0;
    entry.pAtmoSeed.value = hashString(bodyId);
    entry.pAtmoPlanetMode.value = params.mode;
    entry.pAtmoBandCount.value = params.bandCount;
    entry.atmoMesh.visible = params.atmosphereIntensity >= 0.1 || (params.cloudCover ?? 0) > 0.01;

    /* Disabled: it shows through the planet on WebGPU */
    entry.glowMesh.visible = false;

    entry.mode = params.mode;
    entry.params = params;

    let sid = bodies[bodyId]?.parentId, sidGuard = 0;
    while (sid && bodies[sid]?.type !== 'star' && sidGuard++ < 16) sid = bodies[sid]?.parentId;
    entry.parentStarId = bodies[sid]?.type === 'star' ? sid : null;

    const spin = detailSpin(params);
    entry.rotAxis.copy(spin.axis);
    entry.rotSpeed = spin.speed;

    entry.bodyId = bodyId;
    entry.group.userData.bodyId = bodyId;
    entry.group.visible = true;
  }

  function deactivate(entry) {
    entry.bodyId = null;
    entry.parentStarId = null;
    entry.group.userData.bodyId = null;
    entry.group.visible = false;
    entry.atmoMesh.visible = false;
    entry.glowMesh.visible = false;
  }

  function gatherCinemaSystem(trackedId, bodies) {
    const rootOf = (id) => {
      let a = id, guard = 0;
      while (bodies[a]?.parentId && bodies[bodies[a].parentId] && guard++ < 16) a = bodies[a].parentId;
      return a;
    };
    const root = rootOf(trackedId);
    if (!cachedPlanetIds) {
      cachedPlanetIds = Object.keys(bodies).filter(id => {
        const t = bodies[id].type;
        return t === 'planet' || t === 'moon';
      });
    }
    _cinemaSystem.clear();
    for (const id of cachedPlanetIds) {
      if (rootOf(id) === root) _cinemaSystem.add(id);
    }
    return _cinemaSystem;
  }

  const _candidates = [];
  const _desired = new Set();
  const _fadeMap = new Map();
  const _cinemaSystem = new Set();

  /* Returns bodyId → fade, 0–1, in a Map the next call reuses */
  function update(trackedId, cameraPos, bodyWorldPos, galaxyData, rotationTime, bodyMeta, cinemaMode) {
    vertUTime.value = rotationTime;
    fragUTime.value = rotationTime;
    atmoUTime.value = rotationTime;

    const bodies = galaxyData.bodies;
    if (!cachedPlanetIds) {
      cachedPlanetIds = Object.keys(bodies).filter(id => {
        const t = bodies[id].type;
        return t === 'planet' || t === 'moon';
      });
    }

    lastAppSizes.clear();
    _candidates.length = 0;
    for (const id of cachedPlanetIds) {
      const wp = bodyWorldPos.get(id);
      if (!wp) continue;
      const meta = bodyMeta?.get(id);
      if (!meta) continue;
      const dx = cameraPos.x - wp.x, dy = cameraPos.y - wp.y, dz = cameraPos.z - wp.z;
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-6;
      const visualRadius = MARKER_RADIUS * meta.instanceScale * (meta.planetRadius || 1);
      const appSize = visualRadius / dist;
      lastAppSizes.set(id, appSize);
      const threshold = activeIds.has(id) ? SIZE_RELEASE : SIZE_ACTIVATE;
      if (appSize > threshold) _candidates.push(id);
    }

    const cinemaSystem = (cinemaMode && trackedId) ? gatherCinemaSystem(trackedId, bodies) : null;

    _desired.clear();
    const desired = _desired;
    if (cinemaSystem) {
      for (const id of cinemaSystem) desired.add(id);
    } else {
      const tt = bodies[trackedId]?.type;
      if (trackedId && (tt === 'planet' || tt === 'moon')) desired.add(trackedId);
      /* The bonus for actives keeps near ties from thrashing the pool */
      _candidates.sort((a, b) =>
        lastAppSizes.get(b) * (activeIds.has(b) ? 1.15 : 1) -
        lastAppSizes.get(a) * (activeIds.has(a) ? 1.15 : 1));
      for (const id of _candidates) {
        if (desired.size >= POOL_SIZE) break;
        desired.add(id);
      }
    }

    const budget = cinemaSystem ? MAX_ACTIVATE_PER_FRAME * 2 : MAX_ACTIVATE_PER_FRAME;

    /* Budgeted, so graph builds spread across frames */
    if (cinemaSystem) {
      let grown = 0;
      while (pool.length < desired.size && pool.length < POOL_HARD_CAP && grown < budget) {
        makePoolEntry();
        grown++;
      }
    }

    for (const entry of pool) {
      if (entry.bodyId && !desired.has(entry.bodyId)) {
        activeIds.delete(entry.bodyId);
        deactivate(entry);
      }
    }

    for (let i = activationQueue.length - 1; i >= 0; i--) {
      if (!desired.has(activationQueue[i])) activationQueue.splice(i, 1);
    }

    for (const id of desired) {
      if (activeIds.has(id) || activationQueue.includes(id)) continue;
      activationQueue.push(id);
    }

    let activated = 0;
    while (activationQueue.length > 0 && activated < budget) {
      const id = activationQueue.shift();
      if (activeIds.has(id)) continue;
      const freeEntry = pool.find(e => !e.bodyId);
      if (!freeEntry) break;
      activate(freeEntry, id, bodies[id], bodies);
      activeIds.add(id);
      activated++;
    }

    for (const entry of pool) {
      if (!entry.bodyId) continue;
      const wp = bodyWorldPos.get(entry.bodyId);
      if (!wp) { activeIds.delete(entry.bodyId); deactivate(entry); continue; }

      entry.group.position.set(wp.x, wp.y, wp.z);
      const meta = bodyMeta?.get(entry.bodyId);
      if (meta) entry.group.scale.setScalar(meta.instanceScale * entry.radius);

      const dx = cameraPos.x - wp.x, dy = cameraPos.y - wp.y, dz = cameraPos.z - wp.z;
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const visualRadius = meta ? MARKER_RADIUS * meta.instanceScale * (meta.planetRadius || 1) : LOD_REF_RADIUS;
      entry.pLodDist.value = dist * (LOD_REF_RADIUS / visualRadius);
      let fade;
      if (cinemaSystem && cinemaSystem.has(entry.bodyId)) {
        fade = 1.0;
      } else {
        const appSize = lastAppSizes.get(entry.bodyId) ?? 0;
        fade = Math.min(1, Math.max(0, (appSize - SIZE_ACTIVATE) / (SIZE_FULL - SIZE_ACTIVATE)));
      }
      entry.pFadeIn.value = fade;
      /* Deferred modes have real alpha, so they write no depth until faded in */
      entry.mesh.material = surfaceMaterial(entry.mode, !DEFER_DEPTH_MODES.has(entry.mode) || fade > 0.99);

      _rotQuat.setFromAxisAngle(entry.rotAxis, entry.rotSpeed * rotationTime);
      _rotMat4.makeRotationFromQuaternion(_rotQuat);
      _rotMat3.setFromMatrix4(_rotMat4);
      entry.pRotation.value.copy(_rotMat3);
      entry.hitbox.quaternion.copy(_rotQuat);

      if (entry.parentStarId) {
        const starWp = bodyWorldPos.get(entry.parentStarId);
        if (starWp) {
          _lightDir.set(starWp.x - wp.x, starWp.y - wp.y, starWp.z - wp.z).normalize();
          entry.pLightDir.value.copy(_lightDir);
          if (entry.atmoMesh.visible)
            entry.pAtmoLightDir.value.copy(_lightDir);
          if (entry.glowMesh.visible)
            entry.pGlowLightDir.value.copy(_lightDir);
        }
      }

      if (entry.atmoMesh.visible) {
        entry.atmoMesh.scale.setScalar(0.95 * entry.atmoDensity * cloudLift(entry.params));
        entry.pAtmoFadeIn.value = fade;
        entry.pAtmoCloudCover.value = entry.cloudCover * cloudShare(entry.params);
        /* Negative, because the cloud shader rotates its sample point: on screen, clouds outrun the surface */
        _rotQuat.setFromAxisAngle(entry.rotAxis, entry.rotSpeed * -1.3 * rotationTime);
        _rotMat4.makeRotationFromQuaternion(_rotQuat);
        _rotMat3.setFromMatrix4(_rotMat4);
        entry.pCloudRotation.value.copy(_rotMat3);
      }
      if (entry.glowMesh.visible) {
        entry.glowMesh.scale.setScalar(MARKER_RADIUS * 2.0 * GLOW_SCALE);
        entry.pGlowFadeIn.value = fade;
      }
    }

    _fadeMap.clear();
    for (const entry of pool) {
      if (entry.bodyId) _fadeMap.set(entry.bodyId, entry.pFadeIn.value);
    }
    return _fadeMap;
  }

  function invalidateCaches() {
    cachedPlanetIds = null;
    paramsCache = null;
    activationQueue.length = 0;
    for (const entry of pool) {
      if (entry.bodyId) deactivate(entry);
    }
    activeIds.clear();
  }

  function invalidateBody(bodyId) {
    if (paramsCache) paramsCache.delete(bodyId);
    for (const entry of pool) {
      if (entry.bodyId === bodyId) { deactivate(entry); break; }
    }
    activeIds.delete(bodyId);
    cachedPlanetIds = null;
  }

  function shapeHitbox(geometry, radius) {
    const { position, normal } = geometry.attributes;
    for (let i = 0; i < normal.count; i++) {
      _normal.fromBufferAttribute(normal, i);
      _normal.multiplyScalar(MARKER_RADIUS * radius(_normal.x, _normal.y, _normal.z));
      position.setXYZ(i, _normal.x, _normal.y, _normal.z);
    }
    geometry.computeBoundingSphere();
  }

  function setSurface(entry, params) {
    entry.mesh.geometry = surfaceGeometry(params);
    setTerrainUniforms(params, entry.pSeed, entry.pLand, entry.pRange, entry.pGround, entry.pClimate, entry.pRiverMap);
    shapeHitbox(entry.hitbox.geometry, params.mode === BARREN_MODE ? bodyRadius(params) : () => 1);
  }

  /* Doesn't restart the fade */
  function refreshTerrain(bodyId) {
    const entry = pool.find(e => e.bodyId === bodyId);
    if (!entry) return;
    entry.pSeed.value = entry.params.seed;
    setSurface(entry, entry.params);
  }

  const showsMap = map => pool.some(e => e.bodyId && e.pRiverMap.value === map);

  function dispose() {
    surfaceGeo.dispose();
    tallGeo.dispose();
    craterGeo.dispose();
    atmoGeo.dispose();
    atmoMat.dispose();
    for (const mat of surfaceMats.values()) mat.dispose();
    for (const entry of pool) {
      entry.glowMat.dispose();
      entry.glowMesh.geometry.dispose();
      entry.hitbox.geometry.dispose();
      entry.hitbox.material.dispose();
    }
  }

  return { update, container, dispose, setParamsCache, invalidateCaches, invalidateBody, refreshTerrain, showsMap };
}
