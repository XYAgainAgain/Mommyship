/* Galaxy data + interactive layer — JSON persistence, markers, labels, raycasting */

import * as THREE from 'three';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { Line2 } from 'three/addons/lines/webgpu/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { NodeMaterial, Line2NodeMaterial, MeshBasicNodeMaterial } from 'three/webgpu';
import {
  uniform, Fn, float, int, vec3, mat3, uv, abs, mix,
  attribute, varying, fract, screenCoordinate, If, Discard, output,
} from 'three/tsl';
import { main as orbitVertFn } from './tsl/vert/orbit.tsl.js';
import { main as orbitFragFn } from './tsl/frag/orbit.tsl.js';
import { main as starAtlasVertFn, uVisualScale as starVisualScale } from './tsl/vert/star-atlas.tsl.js';
import { main as starAtlasFragFn, uAtlas as starUAtlas } from './tsl/frag/star-atlas.tsl.js';
import { main as planetAtlasVertFn, uVisualScale as planetVisualScale } from './tsl/vert/planet-atlas.tsl.js';
import { main as planetAtlasFragFn, uAtlas as planetUAtlas, uTime as planetAtlasUTime } from './tsl/frag/planet-atlas.tsl.js';
import { main as planetAtlasLiveFragFn, uParamTex as planetParamTex, uQuality as planetAtlasQuality } from './tsl/frag/planet-atlas-live.tsl.js';
import { main as torusVertFn, uTime as torusVertUTime } from './tsl/vert/pulsar-torus.tsl.js';
import { main as torusFragFn, uTime as torusFragUTime } from './tsl/frag/pulsar-torus.tsl.js';
import { createRng, hashString } from './rng.js';
import {
  TWO_PI, ORBIT_RADIUS, nudgeToResonance, generateOrbitalDefaults, solveKepler, orbitMatrix,
  pointSegDist, lineHitsSphere, orbitalOffsetInto, orbitalPointXZ, angularSpeed,
  canonicalToRotatedInto, canonicalToRotated, rotatedToCanonical,
} from './orbital.js';
import { bakeStarAtlas } from './star-bake.js';
import { createStarDetail } from './star-detail.js';
import { parseMK } from './star-params.js';
import { bakePlanetAtlas, buildParamTexture } from './planet-bake.js';
import { createPlanetDetail, SIZE_RELEASE as PLANET_SIZE_RELEASE, LOD_REF_RADIUS } from './planet-detail.js';
import { parsePlanetType, findParentStar } from './planet-params.js';
import { createStationDetail } from './station-detail.js';

const STORAGE_KEY = 'mommyship-galaxy-data';
/* Blocked storage throws on every touch — never let that reject createSystems and kill boot */
const lsGet = (k) => { try { return localStorage.getItem(k); } catch (e) { console.error('Galaxy read from localStorage failed:', e); return null; } };
const lsRemove = (k) => { try { localStorage.removeItem(k); } catch { } };
const MARKER_RADIUS = 2.5;
/* 24×16 keeps silhouettes round when the atlas mesh fills the screen mid-crossfade */
const MARKER_SEGMENTS = 24;
const MARKER_RINGS = 16;
/* Detail shell (0.95) over atlas visual scale (0.87) — instance scale lerps this in during fade */
const DETAIL_ATLAS_RATIO = 0.95 / 0.87;
/* Faction-to-texture crossfade bands in apparent size (visualRadius/dist):
   faction color below LOW, surface texture above HIGH. Matched to old distances. */
const STAR_CF_LOW = 0.0113, STAR_CF_HIGH = 0.0533;
const PLANET_CF_LOW = 0.005, PLANET_CF_HIGH = 0.0267;
const CLICK_THRESHOLD = 5;
/* [near, far] fade distances indexed by hierarchy depth */
const LABEL_FADE = [[200, 300], [60, 120], [25, 50]];
const LABEL_POOL_SIZE = 80;
const LABEL_REASSIGN_EVERY = 10;

/* Cube sizing: match sphere volume for visual consistency */
const SPHERE_VOL = (4 / 3) * Math.PI * Math.pow(MARKER_RADIUS, 3);
const CUBE_SMALL = Math.cbrt(SPHERE_VOL * 2 / 3);
const CUBE_FULL = Math.cbrt(SPHERE_VOL);

const LANDMARK_IDS = new Set(['smbh', 'broken-arm-nebula', 'gantropic-gulch']);
const FULL_SIZE_CUBES = new Set(['gas-n-gripe-alpha', 'gas-n-gripe-premium']);

function isGasNGripe(id, body) {
  return id.startsWith('gas-n-gripe') && body?.type === 'station';
}

/* Marker scale per depth: stars 80%, planets 30% of star, moons 25% of planet */
const DEPTH_SCALE = [0.8, 0.24, 0.06, 0.015];

/* Quick body radius lookup from T-shirt size for orbital spacing */
const SIZE_TO_RADIUS = { XXXS: 0.3, XXS: 0.5, XS: 0.7, S: 0.85, M: 1.0, L: 1.3, XL: 1.6, XXL: 2.0, XXXL: 3.0 };
function getBodyRadius(body) {
  const sz = body.stats?.size ?? body.visual?.size;
  if (typeof sz === 'string') return SIZE_TO_RADIUS[sz.toUpperCase()] ?? 1.0;
  if (typeof sz === 'number') return sz;
  return 1.0;
}

const _worldRot = { x: 0, z: 0 };
const _worldOff = { x: 0, y: 0, z: 0 };
const _flatOff = { x: 0, y: 0, z: 0 };

function smoothstep(lo, hi, x) {
  const t = Math.max(0, Math.min(1, (x - lo) / (hi - lo)));
  return t * t * (3 - 2 * t);
}

function createEmptyGalaxy() {
  return {
    meta: { version: '1.0.0', name: 'The Known Galaxy',
      lastModified: new Date().toISOString(), authors: ['Sam', 'Jaz'] },
    zones: {}, factions: {}, bodies: {}, hyperlanes: {}, regions: {}
  };
}

export async function createSystems(scene, camera, renderer) {

  /* CSS2D label renderer */
  const labelRenderer = new CSS2DRenderer();
  labelRenderer.setSize(window.innerWidth, window.innerHeight);
  labelRenderer.domElement.style.position = 'absolute';
  labelRenderer.domElement.style.top = '0';
  labelRenderer.domElement.style.left = '0';
  labelRenderer.domElement.style.pointerEvents = 'none';
  document.querySelector('.experience').appendChild(labelRenderer.domElement);

  /* Zone labels — faction-colored or turquoise, rotate with galaxy */
  const ZONE_FACTIONS = { 'cuck-core': 'cuck', 'neo-gio-core': '#6b8cbf', 'clp': 'comexo' };
  const ZONE_BREAKS = {
    'cuck-core': 'C.U.C.K.\nSpace',
    '1gwrz': 'First Galactic\nWar Ruin Zone',
    'dead-zone': 'Unexplained\nDead Zone',
    'unclaimed': 'Unclaimed\nTerritory',
    'neo-gio-core': 'Neo-Giovanni\nCore Worlds',
    'clp': 'Comexo\nLifestyle Planets',
    'fields': 'Sapphire\nFields',
    'smelt': 'Smelt\nWorlds'
  };
  const zoneLabels = [];

  /* Separate scene for markers — rendered post-compositor with depth occlusion */
  const markerScene = new THREE.Scene();

  /* Data state */
  let galaxyData = null;
  let selectedId = null;
  let hoveredId = null;
  let museActive = false;
  let lastRotationTime = 0;
  let cubeSpins = [];
  let labelsDirty = false;
  let needsLabelRender = false;
  let hlThrottle = 0;

  /* Hyperlane endpoint redirect: star → outermost orbiting station */
  const preferStation = new Map();

  /* Orbit path lines — visible only when tracking */
  const orbitLines = new Map();
  let orbitGeo = null;
  let wasPhotoMode = false;
  let trackedOrbitId = null;
  const ORBIT_LUCENCY = 0.85;
  const ORBIT_ATTENUATE = 0.69;

  const hyperlaneLines = [];
  const HL_OPACITY = 0.69;
  const HL_ORANGE = vec3(1.0, 0.6, 0.25);
  const HL_YELLOW = vec3(1.0, 0.82, 0.35);
  const laneColorNode = Fn(() => {
    const alongT = uv().y.mul(2.0).sub(1.0);
    const gT = float(1.0).sub(abs(alongT));
    return mix(HL_ORANGE, HL_YELLOW, gT);
  })();
  /* Per-lane material so occlusion fades each lane independently; the shared
     color node keeps every lane on one compiled pipeline. */
  function makeLaneMaterial() {
    /* transparent MUST stay false: Line2NodeMaterial forces NoBlending and, when transparent,
       replaces its output with a composite that samples a copy of the framebuffer. */
    const mat = new Line2NodeMaterial({
      color: 0xffffff, transparent: false, opacity: HL_OPACITY,
      depthWrite: false, worldUnits: true, linewidth: 0.8,
      alphaToCoverage: true
    });
    /* CustomBlending is the one mode WebGPU honors with transparent false, so the ribbon
       blends for real instead of overwriting. */
    mat.blending = THREE.CustomBlending;
    mat.blendEquation = THREE.AddEquation;
    mat.blendSrc = THREE.SrcAlphaFactor;
    mat.blendDst = THREE.OneMinusSrcAlphaFactor;
    mat.blendEquationAlpha = THREE.AddEquation;
    mat.blendSrcAlpha = THREE.OneFactor;
    mat.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
    mat.lineColorNode = laneColorNode;
    return mat;
  }

  /* Three InstancedMesh groups: stars (atlas shader), other spheres (basic), cubes (GnGs) */
  const starGeo = new THREE.SphereGeometry(MARKER_RADIUS, MARKER_SEGMENTS, MARKER_RINGS);
  const sphereGeo = new THREE.SphereGeometry(MARKER_RADIUS, MARKER_SEGMENTS, MARKER_RINGS);
  /* Separate geometry from planetMarkers so per-instance fade buffers match sphereIds.length */
  const markerSphereGeo = new THREE.SphereGeometry(MARKER_RADIUS, MARKER_SEGMENTS, MARKER_RINGS);
  const cubeGeo = new THREE.BoxGeometry(1, 1, 1);
  const markerMat = new MeshBasicNodeMaterial({ color: 0xffffff });
  const vMarkerDetailFade = varying(attribute('aDetailFade', 'float'), 'vMarkerDetailFade');
  markerMat.outputNode = Fn(() => {
    const ign = fract(float(52.9829189).mul(
      fract(float(0.06711056).mul(screenCoordinate.x)
        .add(float(0.00583715).mul(screenCoordinate.y)))
    ));
    If(ign.lessThan(vMarkerDetailFade), () => { Discard(); });
    return output;
  })();

  /* Muse gravitational color shift: faction markers redden as you pull out, blueshift as you fall
     in. Snapshot/lerp/restore the instanceColor buffers directly (sphere + cube markers). */
  const MUSE_RED = [0.85, 0.05, 0.05];
  const MUSE_BLUE = [0.45, 0.35, 1.0];
  const MUSE_SHIFT_STRENGTH = 0.9;
  let museBaseColors = null;
  let museShiftActive = false;

  function applyMuseShift() {
    const d = camera.position.length();
    const t = Math.min(1, Math.max(0, (d - 5) / 20));
    const shift = 1 - 2 * (t * t * (3 - 2 * t));
    const target = shift > 0 ? MUSE_BLUE : MUSE_RED;
    const amt = Math.abs(shift) * MUSE_SHIFT_STRENGTH;
    const lerp = (mesh, base) => {
      if (!mesh || !mesh.instanceColor || !base) return;
      const arr = mesh.instanceColor.array;
      const n = Math.min(mesh.count * 3, base.length);
      for (let i = 0; i < n; i += 3) {
        arr[i]     = base[i]     + (target[0] - base[i])     * amt;
        arr[i + 1] = base[i + 1] + (target[1] - base[i + 1]) * amt;
        arr[i + 2] = base[i + 2] + (target[2] - base[i + 2]) * amt;
      }
      mesh.instanceColor.needsUpdate = true;
    };
    lerp(sphereMarkers, museBaseColors.sphere);
    lerp(cubeMarkers, museBaseColors.cube);
  }

  function restoreMarkerColors() {
    /* The snapshot outlives edits that change instance count, so clamp like applyMuseShift. */
    const put = (mesh, base) => {
      if (!mesh || !mesh.instanceColor || !base) return;
      const arr = mesh.instanceColor.array;
      const n = Math.min(mesh.count * 3, base.length);
      for (let i = 0; i < n; i++) arr[i] = base[i];
      mesh.instanceColor.needsUpdate = true;
    };
    put(sphereMarkers, museBaseColors.sphere);
    put(cubeMarkers, museBaseColors.cube);
  }
  let starAtlasMat = null;
  let planetAtlasMat = null;
  let starMarkers = null, sphereMarkers = null, cubeMarkers = null, planetMarkers = null;
  let starIds = [], sphereIds = [], cubeIds = [];
  let starAtlasData = null;
  let planetAtlasData = null;
  let crossfadeAttr = null;
  let starFadeAttr = null;
  let planetPackedAttr = null;
  let planetLightDirAttr = null;
  let planetIds = [];
  let planetSpins = [];
  let starDetail = null;
  let planetDetail = null;
  let stationDetail = null;
  let detailActiveIds = new Set();
  let planetDetailActiveIds = new Map();
  let stationDetailActiveIds = new Map();
  let sphereFadeAttr = null;
  let cubeFadeAttr = null;
  let hadStationSphereFades = false;
  let hadStationCubeFades = false;
  let stationsDirty = false;
  const pulsarFarTori = [];
  let pulsarTorusGeoFar = null;
  let allPositionedIds = [];
  const _dummy = new THREE.Object3D();
  const _lightLocal = new THREE.Vector3();
  const _invSpin = new THREE.Quaternion();
  const _color = new THREE.Color();

  /* Hierarchy state for depth-ordered orbital computation */
  const bodyMeta = new Map();
  const systemMembers = new Map();
  let hierarchyBodies = null;
  const bodyWorldPos = new Map();
  const depthBuckets = [[], [], [], []];

  /* Label pool — fixed set of CSS2D objects, dynamically assigned to nearest bodies */
  const labelPool = [];
  let labelAssignFrame = 0;

  function initLabelPool() {
    for (let i = 0; i < LABEL_POOL_SIZE; i++) {
      const div = document.createElement('div');
      div.className = 'system-label';
      const obj = new CSS2DObject(div);
      obj.visible = false;
      scene.add(obj);
      labelPool.push({ css2d: obj, el: div, bodyId: null, labelColor: '#fff', factionColor: '#fff' });
    }
  }

  /* Landmark hitboxes (invisible, raycastable) */
  const LANDMARKS = [
    { bodyId: 'smbh', radius: 30 },
    { bodyId: 'gantropic-gulch', radius: 15 }
  ];
  const hitboxGeo = new THREE.SphereGeometry(1, 8, 6);
  const hitboxMat = new THREE.MeshBasicMaterial({ visible: false });
  const hitboxes = [];

  /* Raycaster */
  const raycaster = new THREE.Raycaster();
  const _mouse = new THREE.Vector2();
  const _placementPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const _planeHit = new THREE.Vector3();
  const _proj = new THREE.Vector3();

  /* Click detection state */
  let pointerDownPos = null;
  let clickDisabled = false;

  /* Data loading */

  /* Swap contents, never the object: galaxy-ui, ships, and asteroids each captured
     this reference at init, so rebinding it would orphan all of them */
  function adoptData(next) {
    if (!galaxyData) { galaxyData = next; return; }
    for (const k of Object.keys(galaxyData)) delete galaxyData[k];
    Object.assign(galaxyData, next);
  }

  async function loadData() {
    const saved = lsGet(STORAGE_KEY);
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        /* Detect garbled UTF-8 (double/triple encoded) — discard and re-fetch */
        if (!/\u00c3[\u0080-\u00bf]/.test(saved)) {
          if (parsed?.bodies) { adoptData(parsed); return; }
          console.error('Saved galaxy has no bodies — discarding it, re-fetching galaxy.json');
        }
        lsRemove(STORAGE_KEY);
      } catch (e) { console.error('Saved galaxy is unparseable, re-fetching:', e); }
    }
    let failure;
    try {
      const resp = await fetch('galaxy/galaxy.json');
      if (resp.ok) { adoptData(await resp.json()); return; }
      failure = 'HTTP ' + resp.status + ' ' + resp.statusText;
    } catch (e) { failure = e.message; }
    console.error('galaxy.json failed to load (' + failure + ') — rendering an EMPTY galaxy');
    adoptData(createEmptyGalaxy());
  }

  /* Every edit path ends in autosave() and/or rebuildMarkers(), so both announce the change
     to views with their own caches (the 2D map) */
  const dataListeners = [];
  function notifyDataChanged() {
    for (const fn of dataListeners) fn();
  }

  function autosave() {
    galaxyData.meta.lastModified = new Date().toISOString();
    /* A quota or blocked-storage throw must not break the caller's edit chain */
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(galaxyData)); }
    catch (e) { console.error('Galaxy autosave to localStorage failed:', e); }
    notifyDataChanged();
  }

  function exportJSON() {
    const blob = new Blob([JSON.stringify(galaxyData, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'galaxy-update.json'; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 500);
  }

  function importJSON(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = async (e) => {
        try {
          const next = JSON.parse(e.target.result);
          if (!next?.bodies) throw new Error('imported JSON has no bodies');
          adoptData(next);
          await rebakeStarAtlas();
          await rebakePlanetAtlas();
          rebuildMarkers();
          autosave();
          resolve(galaxyData);
        } catch (err) { reject(err); }
      };
      reader.onerror = reject;
      reader.readAsText(file);
    });
  }

  async function revertToSaved() {
    lsRemove(STORAGE_KEY);
    await loadData();
    await rebakeStarAtlas();
    await rebakePlanetAtlas();
    rebuildMarkers();
  }

  let planetAtlasLive = false;

  /* Idempotent baked→live frag swap — callable from init AND rebakes, so a
     failed first bake can still upgrade once params exist */
  function enableLivePlanetAtlas() {
    if (planetAtlasLive || !planetAtlasMat) return;
    if (!planetAtlasData?.paramsCache?.size || !planetAtlasData?.layerMap?.size) return;
    refreshPlanetParamTexture();
    planetAtlasMat.fragmentNode = planetAtlasLiveFragFn();
    planetAtlasMat.needsUpdate = true;
    planetAtlasLive = true;
  }

  /* (Re)build the live-atlas param texture from paramsCache, in layer order */
  function refreshPlanetParamTexture() {
    const lm = planetAtlasData?.layerMap;
    const pc = planetAtlasData?.paramsCache;
    if (!lm?.size || !pc) return;
    const idsByLayer = new Array(lm.size);
    for (const [id, i] of lm) idsByLayer[i] = id;
    const oldTex = planetParamTex.value;
    planetParamTex.value = buildParamTexture(idsByLayer, pc);
    if (oldTex) oldTex.dispose();
  }

  async function rebakePlanetAtlas() {
    if (!planetAtlasMat) return;
    try {
      const newData = await bakePlanetAtlas(renderer, galaxyData.bodies);
      if (newData.atlas) {
        const oldAtlas = planetAtlasData?.atlas;
        planetAtlasData = newData;
        planetUAtlas.value = newData.atlas;
        if (oldAtlas) oldAtlas.dispose();
        planetDetailActiveIds = new Map();
        if (planetDetail) {
          planetDetail.invalidateCaches();
          if (newData.paramsCache) planetDetail.setParamsCache(newData.paramsCache);
        }
        refreshPlanetParamTexture();
        enableLivePlanetAtlas();
      }
    } catch (e) {
      console.warn('Planet atlas re-bake failed:', e);
    }
  }

  /* Lightweight single-body rebake — invalidates detail mesh so it re-reads fresh params.
     Skips the full atlas rebuild (8–12s), detail mesh re-activates in ~1 frame. */
  function rebakeSinglePlanet(bodyId) {
    const body = galaxyData.bodies[bodyId];
    if (!body) return;
    if (stationDetail && (body.type === 'station' || body.visual?.stationDesignId)) {
      stationDetail.invalidateBody(bodyId);
      stationsDirty = true;
    }
    if (!planetDetail) return;
    const parentStar = findParentStar(bodyId, galaxyData.bodies);
    const params = parsePlanetType(body, bodyId, parentStar, galaxyData.bodies);
    /* Invalidate FIRST (deletes old cache entry), then write fresh params */
    planetDetail.invalidateBody(bodyId);
    if (planetAtlasData?.paramsCache) planetAtlasData.paramsCache.set(bodyId, params);
    if (planetAtlasData?.churnMap) planetAtlasData.churnMap.set(bodyId, params.churn || 0);
    refreshPlanetParamTexture();
  }

  function rebakeSingleStation(bodyId) {
    if (!stationDetail) return;
    stationDetail.invalidateBody(bodyId);
    stationsDirty = true;
  }

  /* Lightweight single-star rebake — same pattern as planets */
  function rebakeSingleStar(bodyId) {
    if (!starDetail) return;
    starDetail.invalidateBody(bodyId);
  }

  async function rebakeStarAtlas() {
    if (!starAtlasMat) return;
    try {
      /* Bake before swapping: markers keep sampling the old atlas across the
         bake's awaits, and a failed bake leaves it intact. */
      const newData = await bakeStarAtlas(renderer, galaxyData.bodies);
      if (newData.atlas) {
        const oldAtlas = starAtlasData?.atlas;
        starAtlasData = newData;
        starUAtlas.value = newData.atlas;
        if (oldAtlas) oldAtlas.dispose();
        if (starDetail) {
          starDetail.reset();
          detailActiveIds.clear();
        }
      }
    } catch (e) {
      console.warn('Star atlas re-bake failed:', e);
    }
  }

  function generateId(name) {
    const base = (name || 'unnamed-body')
      .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    if (!galaxyData.bodies[base]) return base;
    let n = 2;
    while (galaxyData.bodies[base + '-' + n]) n++;
    return base + '-' + n;
  }

  function getBodyColor(body) {
    if (body.visual?.color) return body.visual.color;
    if (body.factionId && galaxyData.factions[body.factionId])
      return galaxyData.factions[body.factionId].color;
    return '#ffffff';
  }

  /* Orbit color: faction color, walking up the parent chain if needed */
  const _orbitHSL = {};
  function getOrbitColor(id, body) {
    let hex;
    let cur = body;
    while (cur) {
      if (cur.factionId && galaxyData.factions[cur.factionId]) {
        hex = galaxyData.factions[cur.factionId].color;
        break;
      }
      cur = cur.parentId ? galaxyData.bodies[cur.parentId] : null;
    }
    if (!hex) hex = body.visual?.color || '#c0c0c8';
    /* Floor brightness so dark factions stay readable against deep space */
    _color.set(hex);
    _color.getHSL(_orbitHSL);
    if (_orbitHSL.l < 0.35) _color.setHSL(_orbitHSL.h, _orbitHSL.s, 0.35);
    return '#' + _color.getHexString();
  }

  /* White for GnGs + independents, lightened faction color for everyone else */
  function getLabelColor(id, body) {
    if (isGasNGripe(id, body)) return '#ffffff';
    if (body.factionId === 'independent') return '#ffffff';
    return lightenHex(getBodyColor(body), 0.45);
  }

  const _white = new THREE.Color('#ffffff');
  function lightenHex(hex, blend) {
    _color.set(hex);
    _color.lerp(_white, blend);
    return '#' + _color.getHexString();
  }

  function darkenHex(hex, factor) {
    _color.set(hex);
    _color.multiplyScalar(factor);
    return '#' + _color.getHexString();
  }

  /* Resolve parent→child chains, generate deterministic orbital params */
  function resolveHierarchy() {
    bodyMeta.clear();
    bodyWorldPos.clear();
    for (let d = 0; d < 4; d++) depthBuckets[d] = [];

    const bodies = galaxyData.bodies;
    const childrenOf = new Map();
    for (const [id, body] of Object.entries(bodies)) {
      if (body.parentId) {
        if (!childrenOf.has(body.parentId)) childrenOf.set(body.parentId, []);
        childrenOf.get(body.parentId).push(id);
      }
    }

    /* Depth 0: root bodies with galactic positions (skip bodies with parents — they orbit) */
    for (const [id, body] of Object.entries(galaxyData.bodies)) {
      if (!body.position || body.parentId) continue;
      const instanceScale = isGasNGripe(id, body)
        ? (FULL_SIZE_CUBES.has(id) ? CUBE_FULL : CUBE_SMALL) * DEPTH_SCALE[0] : DEPTH_SCALE[0];
      bodyMeta.set(id, {
        depth: 0, parentId: null, rootId: id, parentStarId: null, starRootId: id, orbital: null, instanceScale,
      });
      depthBuckets[0].push(id);
      bodyWorldPos.set(id, { x: 0, y: 0, z: 0 });
    }

    /* BFS: scatter children with collision-free 3D orbits */
    preferStation.clear();
    for (let depth = 1; depth < 4; depth++) {
      for (const parentId of depthBuckets[depth - 1]) {
        const childIds = (childrenOf.get(parentId) || []).filter(id => galaxyData.bodies[id]);
        if (childIds.length === 0) continue;

        /* Compute max child radius for spacing — larger bodies need more room */
        let maxChildRadius = 1.0;
        for (const cid of childIds) {
          const r = getBodyRadius(galaxyData.bodies[cid]);
          if (r > maxChildRadius) maxChildRadius = r;
        }
        /* Visual diameter in world units = MARKER_RADIUS × DEPTH_SCALE × radius × 2.
           Add 40% breathing room so orbits don't visually overlap. */
        const radiusPadding = MARKER_RADIUS * DEPTH_SCALE[Math.min(depth, 3)] * maxChildRadius * 2.8;

        let minR, spacing;
        if (depth === 1) {
          minR = ORBIT_RADIUS[1][0];
          spacing = Math.max(2.0, radiusPadding);
        } else {
          const parentA = bodyMeta.get(parentId)?.orbital?.a || 3;
          const maxR = parentA * 0.35;
          minR = maxR * 0.25;
          spacing = Math.max(radiusPadding, 0.15, (maxR - minR) / Math.max(childIds.length, 1));
        }

        /* Generate params; non-GnG sort by radius first, GnGs always outermost */
        const orbitals = childIds.map(id => {
          const body = galaxyData.bodies[id];
          const defaults = generateOrbitalDefaults(id, depth);
          return { id, orbital: body.orbital ? { ...defaults, ...body.orbital } : defaults };
        });
        /* Sort: explicit order → random a, stations always outermost */
        orbitals.sort((a, b) => {
          const aS = galaxyData.bodies[a.id]?.type === 'station' ? 1 : 0;
          const bS = galaxyData.bodies[b.id]?.type === 'station' ? 1 : 0;
          if (aS !== bS) return aS - bS;
          const aO = galaxyData.bodies[a.id]?.orbital?.order ?? a.orbital.a;
          const bO = galaxyData.bodies[b.id]?.orbital?.order ?? b.orbital.a;
          return aO - bO;
        });

        /* Even spacing with eccentricity cap — preserve explicit JSON overrides */
        for (let i = 0; i < orbitals.length; i++) {
          const src = galaxyData.bodies[orbitals[i].id]?.orbital;
          const hasExplicitA = src?.a != null;
          const a = hasExplicitA ? orbitals[i].orbital.a : minR + (i + 0.5) * spacing;
          orbitals[i].orbital.a = a;
          if (src?.e == null)
            orbitals[i].orbital.e = Math.min(orbitals[i].orbital.e, spacing / (2 * a + spacing));
        }

        /* Nudge adjacent period ratios toward integer resonances (Kepler T ∝ a^1.5).
           Weaker strength for crowded systems so compounding doesn't blow out outer orbits */
        const resStrength = orbitals.length <= 4 ? 0.6 : 0.3;
        for (let i = 1; i < orbitals.length; i++) {
          if (galaxyData.bodies[orbitals[i].id]?.orbital?.a != null) continue;
          const inner = orbitals[i - 1].orbital.a;
          const outer = orbitals[i].orbital.a;
          const ratio = Math.pow(outer / inner, 1.5);
          const resRng = createRng(hashString(orbitals[i].id) + 314);
          const nudged = nudgeToResonance(ratio, resRng, resStrength);
          if (nudged === ratio) continue;
          /* Clamp so nudging can't push beyond 1.5× the original spacing */
          const maxA = minR + (i + 0.5) * spacing * 1.5;
          const newA = Math.min(inner * Math.pow(nudged, 2 / 3), maxA);
          orbitals[i].orbital.a = newA;
          if (galaxyData.bodies[orbitals[i].id]?.orbital?.e == null)
            orbitals[i].orbital.e = Math.min(orbitals[i].orbital.e,
              spacing / (2 * newA + spacing));
        }

        /* Hyperlane endpoints redirect to the outermost station, so this has to
           run after explicit-a overrides and resonance nudging settle the radii */
        let outerStation = null, outerA = -Infinity;
        for (const o of orbitals) {
          if (galaxyData.bodies[o.id]?.type !== 'station') continue;
          if (o.orbital.a > outerA) { outerA = o.orbital.a; outerStation = o.id; }
        }
        if (outerStation) preferStation.set(parentId, outerStation);

        if (depth >= 2) {
          /* Moons: inherit parent's orbital plane + planet's own axial tilt */
          const parentOrb = bodyMeta.get(parentId)?.orbital;
          const poleRng = createRng(hashString(parentId) + 84);
          const baseTilt = (parentOrb?.incl || 0) + (10 + poleRng.next() * 20) * (Math.PI / 180);
          const baseAz = (parentOrb?.Omega || 0) + (poleRng.next() - 0.5) * 0.5;
          for (let i = 0; i < orbitals.length; i++) {
            const src = galaxyData.bodies[orbitals[i].id]?.orbital;
            const scatter = createRng(hashString(orbitals[i].id) + 199);
            if (src?.incl != null)
              orbitals[i].orbital.incl = src.incl * (Math.PI / 180);
            else
              orbitals[i].orbital.incl = Math.max(0, baseTilt + scatter.gauss() * 5 * (Math.PI / 180));
            if (src?.Omega != null)
              orbitals[i].orbital.Omega = src.Omega * (Math.PI / 180);
            else
              orbitals[i].orbital.Omega = baseAz + scatter.gauss() * 8 * (Math.PI / 180);
            if (src?.omega != null)
              orbitals[i].orbital.omega = src.omega * (Math.PI / 180);
            if (src?.M0 != null)
              orbitals[i].orbital.M0 = src.M0 * (Math.PI / 180);
          }
        } else {
          /* Planets: shared orbital plane from star's pole axis (overridable via poleAngle) */
          const poleRng = createRng(hashString(parentId) + 42);
          const parentBody = galaxyData.bodies[parentId];
          const poleTilt = parentBody?.poleAngle != null
            ? parentBody.poleAngle * (Math.PI / 180)
            : (15 + poleRng.next() * 35) * (Math.PI / 180);
          const poleAzimuth = poleRng.next() * TWO_PI;
          for (let i = 0; i < orbitals.length; i++) {
            const src = galaxyData.bodies[orbitals[i].id]?.orbital;
            const scatter = createRng(hashString(orbitals[i].id) + 99);
            if (src?.incl != null)
              orbitals[i].orbital.incl = src.incl * (Math.PI / 180);
            else
              orbitals[i].orbital.incl = Math.max(0, poleTilt + scatter.gauss() * 3 * (Math.PI / 180));
            if (src?.Omega != null)
              orbitals[i].orbital.Omega = src.Omega * (Math.PI / 180);
            else
              orbitals[i].orbital.Omega = poleAzimuth + scatter.gauss() * 2 * (Math.PI / 180);
            if (src?.omega != null)
              orbitals[i].orbital.omega = src.omega * (Math.PI / 180);
            if (src?.M0 != null)
              orbitals[i].orbital.M0 = src.M0 * (Math.PI / 180);
          }
        }

        const parentMeta = bodyMeta.get(parentId);
        const parentIsStar = bodies[parentId].type === 'star';
        const parentStarId = parentIsStar ? parentId : parentMeta.parentStarId;
        const depthFactor = DEPTH_SCALE[Math.min(depth, 3)];
        for (let oi = 0; oi < orbitals.length; oi++) {
          const o = orbitals[oi];
          const instanceScale = isGasNGripe(o.id, galaxyData.bodies[o.id])
            ? (FULL_SIZE_CUBES.has(o.id) ? CUBE_FULL : CUBE_SMALL) * depthFactor
            : depthFactor;
          bodyMeta.set(o.id, {
            depth, parentId, rootId: parentMeta.rootId, parentStarId,
            starRootId: parentIsStar ? parentMeta.starRootId : o.id,
            orbital: o.orbital, instanceScale, computedOrder: oi + 1,
          });
          depthBuckets[depth].push(o.id);
          bodyWorldPos.set(o.id, { x: 0, y: 0, z: 0 });
        }
      }
    }

    const starFamilies = new Map();
    for (const [id, meta] of bodyMeta) {
      if (bodies[id].type !== 'star') continue;
      const rootId = meta.starRootId;
      if (!starFamilies.has(rootId)) {
        // Pool priority follows breadth-first JSON order, including stars beyond the render depth.
        const family = [rootId];
        for (let i = 0; i < family.length; i++) {
          for (const childId of childrenOf.get(family[i]) || []) {
            if (bodies[childId].type === 'star') family.push(childId);
          }
        }
        starFamilies.set(rootId, family);
      }
      meta.starFamily = starFamilies.get(rootId);
    }

    systemMembers.clear();
    // Ship spawning depends on JSON body order and includes unpositioned bodies.
    for (const id in bodies) {
      const meta = bodyMeta.get(id);
      let rootId = meta?.rootId ?? id;
      if (!meta) {
        let guard = 0;
        while (bodies[rootId] && bodies[rootId].parentId && guard++ < 16) rootId = bodies[rootId].parentId;
      }
      if (!systemMembers.has(rootId)) systemMembers.set(rootId, []);
      systemMembers.get(rootId).push(id);
    }
    for (const ids of systemMembers.values()) Object.freeze(ids);
    hierarchyBodies = bodies;

    /* Only four depth buckets exist, so anything nested deeper silently never renders */
    const orphaned = depthBuckets[3].flatMap(id => childrenOf.get(id) || []);
    if (orphaned.length) {
      console.warn('Galaxy hierarchy deeper than 3 levels; not rendered: ' + orphaned.join(', '));
    }
  }

  function rebuildMarkers() {
    if (starMarkers) { markerScene.remove(starMarkers); starMarkers.dispose(); }
    if (sphereMarkers) { markerScene.remove(sphereMarkers); sphereMarkers.dispose(); }
    if (cubeMarkers) { markerScene.remove(cubeMarkers); cubeMarkers.dispose(); }
    if (planetMarkers) { markerScene.remove(planetMarkers); planetMarkers.dispose(); }
    for (const pt of pulsarFarTori) {
      markerScene.remove(pt.mesh);
      pt.mat.dispose();
    }
    pulsarFarTori.length = 0;
    starMarkers = null;
    sphereMarkers = null;
    cubeMarkers = null;
    planetMarkers = null;
    crossfadeAttr = null;
    starFadeAttr = null;
    sphereFadeAttr = null;
    cubeFadeAttr = null;
    hadStationSphereFades = false;
    hadStationCubeFades = false;
    planetPackedAttr = null;
    planetLightDirAttr = null;
    planetIds = [];
    planetSpins = [];
    hitboxes.forEach(hb => { if (hb.parent) hb.removeFromParent(); });
    hitboxes.length = 0;

    resolveHierarchy();

    starIds = [];
    sphereIds = [];
    cubeIds = [];
    cubeSpins = [];
    allPositionedIds = [];
    for (const [id] of bodyMeta) {
      allPositionedIds.push(id);
      if (LANDMARK_IDS.has(id)) continue;
      if (isGasNGripe(id, galaxyData.bodies[id])) cubeIds.push(id);
      else if (galaxyData.bodies[id].type === 'star') starIds.push(id);
      else if (planetAtlasData?.layerMap.has(id)) planetIds.push(id);
      else sphereIds.push(id);
    }

    /* Star InstancedMesh (textured via atlas shader) */
    if (starIds.length > 0 && starAtlasMat && starAtlasData) {
      starMarkers = new THREE.InstancedMesh(starGeo, starAtlasMat, starIds.length);
      starMarkers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      starMarkers.renderOrder = 5;
      /* Instances span the whole galaxy but the bounding sphere sits at the origin —
         culling the shared bounds blanks every body when the core leaves the frustum */
      starMarkers.frustumCulled = false;

      const layers = new Float32Array(starIds.length);
      const crossfades = new Float32Array(starIds.length);

      for (let i = 0; i < starIds.length; i++) {
        const id = starIds[i];
        const body = galaxyData.bodies[id];
        const meta = bodyMeta.get(id);
        const mkParams = parseMK(body.spectralClass, body.visual?.size);
        meta.mkRadius = mkParams.radius;
        const pos = body.position || { x: 0, y: 0, z: 0 };
        _dummy.position.set(pos.x, pos.y || 0, pos.z);
        _dummy.scale.setScalar(meta.instanceScale * mkParams.radius);
        _dummy.updateMatrix();
        starMarkers.setMatrixAt(i, _dummy.matrix);
        _color.set(getBodyColor(body));
        starMarkers.setColorAt(i, _color);
        layers[i] = starAtlasData.layerMap.get(id) ?? 0;
        crossfades[i] = 0;
      }

      const layerAttr = new THREE.InstancedBufferAttribute(layers, 1);
      crossfadeAttr = new THREE.InstancedBufferAttribute(crossfades, 1);
      crossfadeAttr.setUsage(THREE.DynamicDrawUsage);
      starFadeAttr = new THREE.InstancedBufferAttribute(new Float32Array(starIds.length), 1);
      starFadeAttr.setUsage(THREE.DynamicDrawUsage);
      starMarkers.geometry.setAttribute('aLayer', layerAttr);
      starMarkers.geometry.setAttribute('aCrossfade', crossfadeAttr);
      starMarkers.geometry.setAttribute('aDetailFade', starFadeAttr);

      starMarkers.instanceMatrix.needsUpdate = true;
      if (starMarkers.instanceColor) starMarkers.instanceColor.needsUpdate = true;
      markerScene.add(starMarkers);

      /* Pulsar far-LOD: low-poly torus with same TSL shader, crossfades to detail mesh */
      if (pulsarTorusGeoFar) {
        for (const id of starIds) {
          const body = galaxyData.bodies[id];
          if (body.subtype !== 'pulsar') continue;
          const seed = hashString(id);
          const params = parseMK(body.spectralClass, body.visual?.size);
          const pSeed = uniform(float(seed));
          const _pc = new THREE.Color(params.atmoColor);
          const pColor = uniform(vec3(_pc.r, _pc.g, _pc.b));
          const pIntensity = uniform(float(2.0));
          const mat = new NodeMaterial();
          mat.positionNode = torusVertFn(pSeed);
          mat.fragmentNode = torusFragFn(pSeed, pColor, pIntensity);
          mat.blending = THREE.AdditiveBlending;
          mat.depthWrite = false;
          mat.transparent = true;
          mat.side = THREE.DoubleSide;
          const mesh = new THREE.Mesh(pulsarTorusGeoFar, mat);
          mesh.rotation.x = Math.PI / 2;
          mesh.visible = false;
          mesh.renderOrder = 4;
          markerScene.add(mesh);
          pulsarFarTori.push({ id, mesh, mat, pIntensity });
        }
      }
    } else if (starIds.length > 0) {
      /* Fallback if atlas hasn't baked yet — use basic material */
      sphereIds = starIds.concat(sphereIds);
      starIds = [];
    }

    /* Non-star sphere InstancedMesh (planets, moons, stations) */
    if (sphereIds.length > 0) {
      sphereMarkers = new THREE.InstancedMesh(markerSphereGeo, markerMat, sphereIds.length);
      sphereMarkers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      sphereMarkers.renderOrder = 5;
      sphereMarkers.frustumCulled = false;

      for (let i = 0; i < sphereIds.length; i++) {
        const id = sphereIds[i];
        const body = galaxyData.bodies[id];
        const meta = bodyMeta.get(id);
        const pos = body.position || { x: 0, y: 0, z: 0 };
        _dummy.position.set(pos.x, pos.y || 0, pos.z);
        _dummy.scale.setScalar(meta.instanceScale);
        _dummy.updateMatrix();
        sphereMarkers.setMatrixAt(i, _dummy.matrix);
        _color.set(getBodyColor(body));
        sphereMarkers.setColorAt(i, _color);
      }
      sphereFadeAttr = new THREE.InstancedBufferAttribute(new Float32Array(sphereIds.length), 1);
      sphereFadeAttr.setUsage(THREE.DynamicDrawUsage);
      sphereMarkers.geometry.setAttribute('aDetailFade', sphereFadeAttr);
      sphereMarkers.instanceMatrix.needsUpdate = true;
      if (sphereMarkers.instanceColor) sphereMarkers.instanceColor.needsUpdate = true;
      markerScene.add(sphereMarkers);
    }

    /* Planet/moon InstancedMesh (textured via planet atlas shader) */
    if (planetIds.length > 0 && planetAtlasMat && planetAtlasData) {
      planetMarkers = new THREE.InstancedMesh(sphereGeo, planetAtlasMat, planetIds.length);
      planetMarkers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      planetMarkers.renderOrder = 5;
      planetMarkers.frustumCulled = false;

      const pLayers = new Float32Array(planetIds.length);
      const pCrossfades = new Float32Array(planetIds.length);
      const pLightDirs = new Float32Array(planetIds.length * 3);
      const pChurns = new Float32Array(planetIds.length);

      for (let i = 0; i < planetIds.length; i++) {
        const id = planetIds[i];
        const body = galaxyData.bodies[id];
        const meta = bodyMeta.get(id);
        const pcache = planetAtlasData.paramsCache?.get(id);
        /* Store planet radius on meta so detail mesh and render loop use the same scale */
        meta.planetRadius = pcache?.radius ?? 1;
        const pos = body.position || { x: 0, y: 0, z: 0 };
        _dummy.position.set(pos.x, pos.y || 0, pos.z);
        _dummy.scale.setScalar(meta.instanceScale * meta.planetRadius);
        _dummy.updateMatrix();
        planetMarkers.setMatrixAt(i, _dummy.matrix);
        _color.set(getBodyColor(body));
        planetMarkers.setColorAt(i, _color);
        pLayers[i] = planetAtlasData.layerMap.get(id) ?? 0;
        pCrossfades[i] = 0;
        /* Default light dir — updated per frame */
        pLightDirs[i * 3] = 1; pLightDirs[i * 3 + 1] = 0.3; pLightDirs[i * 3 + 2] = 0;
        pChurns[i] = planetAtlasData.churnMap?.get(id) ?? 0;

        /* Axial rotation — body.axialTilt overrides random tilt when set */
        const spinRng = createRng(hashString(id) + 333);
        const bodyObj = galaxyData.bodies[id];
        const tiltRad = bodyObj?.axialTilt != null
          ? bodyObj.axialTilt * (Math.PI / 180)
          : 0.15 + spinRng.next() * 0.4;
        const tiltAz = spinRng.next() * TWO_PI;
        const spinAxis = new THREE.Vector3(
          Math.sin(tiltRad) * Math.cos(tiltAz), Math.cos(tiltRad), Math.sin(tiltRad) * Math.sin(tiltAz)
        ).normalize();
        const autoSpinSpeed = (0.08 + spinRng.next() * 0.12) * (spinRng.next() > 0.5 ? 1 : -1);
        const spinSpeed = bodyObj?.visual?.spinSpeed ?? autoSpinSpeed;
        planetSpins.push({ axis: spinAxis, speed: spinSpeed });
        /* Store computed values for editor display */
        meta.computedAxialTilt = +(tiltRad * 180 / Math.PI).toFixed(1);
        meta.computedSpinSpeed = +autoSpinSpeed.toFixed(3);
      }

      /* Pack layer/crossfade/churn/detailFade into one vec4 — WebGPU maxVertexBuffers = 8 */
      const packedInfo = new Float32Array(planetIds.length * 4);
      for (let i = 0; i < planetIds.length; i++) {
        packedInfo[i * 4]     = pLayers[i];
        packedInfo[i * 4 + 1] = pCrossfades[i];
        packedInfo[i * 4 + 2] = pChurns[i];
        packedInfo[i * 4 + 3] = 0;
      }
      planetPackedAttr = new THREE.InstancedBufferAttribute(packedInfo, 4);
      planetPackedAttr.setUsage(THREE.DynamicDrawUsage);
      planetLightDirAttr = new THREE.InstancedBufferAttribute(pLightDirs, 3);
      planetLightDirAttr.setUsage(THREE.DynamicDrawUsage);
      planetMarkers.geometry.setAttribute('aPackedInfo', planetPackedAttr);
      planetMarkers.geometry.setAttribute('aLightDir', planetLightDirAttr);

      planetMarkers.instanceMatrix.needsUpdate = true;
      if (planetMarkers.instanceColor) planetMarkers.instanceColor.needsUpdate = true;
      markerScene.add(planetMarkers);
    } else if (planetIds.length > 0) {
      /* Fallback — put planets back into sphereIds for basic rendering */
      sphereIds = sphereIds.concat(planetIds);
      planetIds = [];
    }

    /* Cube InstancedMesh (Gas-n-Gripes) */
    if (cubeIds.length > 0) {
      cubeMarkers = new THREE.InstancedMesh(cubeGeo, markerMat, cubeIds.length);
      cubeMarkers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      cubeMarkers.renderOrder = 5;
      cubeMarkers.frustumCulled = false;

      for (let i = 0; i < cubeIds.length; i++) {
        const id = cubeIds[i];
        const body = galaxyData.bodies[id];
        const meta = bodyMeta.get(id);
        const pos = body.position || { x: 0, y: 0, z: 0 };
        _dummy.position.set(pos.x, pos.y || 0, pos.z);
        _dummy.scale.setScalar(meta.instanceScale);
        _dummy.updateMatrix();
        cubeMarkers.setMatrixAt(i, _dummy.matrix);
        _color.set(getBodyColor(body));
        cubeMarkers.setColorAt(i, _color);

        /* GnG spin: random axis tilt, core cubes spin faster */
        const spinRng = createRng(hashString(id) + 777);
        const tilt = 0.15;
        const axis = new THREE.Vector3(
          (spinRng.next() - 0.5) * tilt * 2, 1, (spinRng.next() - 0.5) * tilt * 2
        ).normalize();
        const r = body.position ? Math.sqrt(body.position.x ** 2 + body.position.z ** 2) : 200;
        const coreBoost = 1 + 0.3 / (1 + r * 0.005);
        const speed = (0.2 + spinRng.next() * 0.15) * (spinRng.next() > 0.5 ? 1 : -1) * coreBoost;
        cubeSpins.push({ axis, speed });
      }
      cubeFadeAttr = new THREE.InstancedBufferAttribute(new Float32Array(cubeIds.length), 1);
      cubeFadeAttr.setUsage(THREE.DynamicDrawUsage);
      cubeMarkers.geometry.setAttribute('aDetailFade', cubeFadeAttr);
      cubeMarkers.instanceMatrix.needsUpdate = true;
      if (cubeMarkers.instanceColor) cubeMarkers.instanceColor.needsUpdate = true;
      markerScene.add(cubeMarkers);
    }

    /* Landmark hitboxes (invisible geometry, still raycastable) */
    for (const lm of LANDMARKS) {
      const body = galaxyData.bodies[lm.bodyId];
      if (!body || !body.position) continue;
      const mesh = new THREE.Mesh(hitboxGeo, hitboxMat);
      mesh.position.set(body.position.x, body.position.y || 0, body.position.z);
      mesh.scale.setScalar(lm.radius);
      mesh.userData = { landmarkId: lm.bodyId };
      hitboxes.push(mesh);
    }

    /* Orbit path lines — GPU-computed Keplerian ellipses */
    for (const [, ol] of orbitLines) { markerScene.remove(ol.line); ol.mat.dispose(); }
    orbitLines.clear();
    if (!orbitGeo) {
      /* Shared parametric geometry: position.x = t ∈ [0, 511/512) */
      /* +1 vertex to close the loop — WebGPU has no line-loop primitive,
         so we use line-strip with a duplicate first point at the end */
      const ORBIT_VERTS = 512;
      const totalVerts = ORBIT_VERTS + 1;
      const verts = new Float32Array(totalVerts * 3);
      for (let i = 0; i < ORBIT_VERTS; i++) {
        verts[i * 3] = i / ORBIT_VERTS;
        verts[i * 3 + 1] = 0;
        verts[i * 3 + 2] = 0;
      }
      verts[ORBIT_VERTS * 3] = 0;
      verts[ORBIT_VERTS * 3 + 1] = 0;
      verts[ORBIT_VERTS * 3 + 2] = 0;
      orbitGeo = new THREE.BufferGeometry();
      orbitGeo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    }
    for (const [id, meta] of bodyMeta) {
      if (meta.depth === 0 || !meta.orbital) continue;
      const rootId = meta.rootId;
      const body = galaxyData.bodies[id];
      const color = getOrbitColor(id, body);

      /* Per-orbit uniform nodes */
      const pA = uniform(float(meta.orbital.a));
      const pE = uniform(float(meta.orbital.e));
      const pOrbitMat = uniform(mat3(orbitMatrix(meta.orbital.omega, meta.orbital.Omega, meta.orbital.incl)));
      const pTrailStart = uniform(float(0.0));
      const pTrailLength = uniform(float(0.95));
      const pAttenuate = uniform(float(ORBIT_ATTENUATE));
      const pLucency = uniform(float(ORBIT_LUCENCY));
      const pTracked = uniform(float(0.0));
      const _oc = new THREE.Color(color);
      const pColor = uniform(vec3(_oc.r, _oc.g, _oc.b));
      const pDashed = uniform(float(meta.depth >= 2 ? 1.0 : 0.0));

      const mat = new NodeMaterial();
      mat.positionNode = orbitVertFn(pA, pE, pOrbitMat, pTrailStart);
      mat.fragmentNode = orbitFragFn(pTrailLength, pAttenuate, pLucency, pTracked, pColor, pDashed);
      mat.transparent = true;
      mat.depthWrite = false;
      mat.blending = THREE.AdditiveBlending;

      const line = new THREE.Line(orbitGeo, mat);
      line.frustumCulled = false;
      line.renderOrder = 6;
      line.visible = false;
      markerScene.add(line);
      orbitLines.set(id, {
        line, mat, parentId: meta.parentId, rootId, orbital: meta.orbital,
        pTrailStart, pTracked, pAttenuate, pLucency
      });
    }

    /* Hyperlane lines (thick Line2 with orange→yellow→orange gradient) */
    for (const hl of hyperlaneLines) {
      markerScene.remove(hl.line);
      hl.line.geometry.dispose();
      hl.line.material.dispose();
    }
    hyperlaneLines.length = 0;
    for (const [, hl] of Object.entries(galaxyData.hyperlanes)) {
      if (!bodyMeta.has(hl.fromId) || !bodyMeta.has(hl.toId)) continue;
      const geo = new LineGeometry();
      geo.setPositions([0,0,0, 0,0,0]);
      const line = new Line2(geo, makeLaneMaterial());
      line.renderOrder = 6;
      line.frustumCulled = false;
      markerScene.add(line);
      const posBuffer = line.geometry.getAttribute('instanceStart').data;
      hyperlaneLines.push({ line, fromId: hl.fromId, toId: hl.toId, posBuffer, fade: 0, targetFade: 1 });
    }

    labelAssignFrame = LABEL_REASSIGN_EVERY;
    /* Pool only repaints a slot when its body changes, so force it — otherwise a
       rename/subtitle/destroyed edit never reaches the label */
    for (const entry of labelPool) entry.bodyId = null;
    labelsDirty = true;

    /* Every add/remove/edit funnels through here, so this is the one place the
       star caches must drop (a deleted star otherwise crashes the render loop) */
    if (starDetail) starDetail.invalidateCaches();
    if (stationDetail) {
      stationDetail.invalidateCaches();
      stationDetailActiveIds = new Map();
      stationsDirty = true;
    }

    /* Restore orbit visibility if a body was being tracked */
    if (trackedOrbitId) showOrbitsForBody(trackedOrbitId);
    notifyDataChanged();
  }

  /* Show orbit paths for a tracked body's entire system */
  function showOrbitsForBody(bodyId) {
    trackedOrbitId = bodyId;
    const trackedRoot = bodyMeta.get(bodyId)?.rootId ?? bodyId;

    for (const [id, ol] of orbitLines) {
      ol.line.visible = ol.rootId === trackedRoot;
    }
  }

  function hideOrbits() {
    trackedOrbitId = null;
    for (const [, ol] of orbitLines) ol.line.visible = false;
  }

  /* Assign pool labels to the nearest/most important bodies */
  function reassignLabels() {
    if (museActive) {
      for (const entry of labelPool) entry.css2d.visible = false;
      return;
    }

    const camPos = camera.position;
    const scored = [];

    for (const id of allPositionedIds) {
      const body = galaxyData.bodies[id];
      if (!body) continue;

      const wp = bodyWorldPos.get(id);
      if (!wp) continue;
      const dx = camPos.x - wp.x, dy = camPos.y - wp.y, dz = camPos.z - wp.z;
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);

      /* Landmarks: skip if camera is very close to them */
      if (body.tags?.includes('landmark') && id !== selectedId && id !== hoveredId) {
        if (dist < (id === 'smbh' ? 100 : 60)) continue;
      }
      const tier = getLabelTier(id);
      const depth = bodyMeta.get(id)?.depth || 0;
      const fadeFar = LABEL_FADE[Math.min(depth, 2)][1];

      if (tier === 2 && dist > fadeFar) continue;

      scored.push({ id, dist, tier });
    }

    /* Tier 1 first (landmarks, selected, hovered), then tier 2 by distance */
    scored.sort((a, b) => {
      if (a.tier !== b.tier) return a.tier - b.tier;
      return a.dist - b.dist;
    });

    for (let i = 0; i < LABEL_POOL_SIZE; i++) {
      const entry = labelPool[i];
      if (i < scored.length) {
        const { id } = scored[i];
        const body = galaxyData.bodies[id];
        if (entry.bodyId !== id) {
          entry.bodyId = id;
          entry.el.textContent = '';
          const isDestroyed = body.tags?.includes('destroyed');
          const nameSpan = document.createElement('span');
          nameSpan.textContent = body.name || id;
          if (isDestroyed) nameSpan.style.textDecoration = 'line-through';
          entry.el.appendChild(nameSpan);
          /* Class lives top-level on most stations but only under stats on some */
          const stationClass = body.class ?? body.stats?.class;
          if (body.type === 'station' && stationClass) {
            const sub = document.createElement('div');
            sub.className = 'label-class';
            sub.textContent = stationClass + '-Class';
            entry.el.appendChild(sub);
          } else if (body.subtitle) {
            const sub = document.createElement('div');
            sub.className = 'label-class';
            sub.textContent = '(' + body.subtitle + ')';
            entry.el.appendChild(sub);
          }
          entry.labelColor = getLabelColor(id, body);
          entry.factionColor = getBodyColor(body);
        }
        entry.css2d.visible = true;
      } else {
        entry.bodyId = null;
        entry.css2d.visible = false;
      }
    }
  }

  /* Per-frame pool update: positions, opacity, selected styling */
  function updatePool(rotationTime, bhNdcX, bhNdcY, bhScreenR) {
    const camPos = camera.position;
    for (const entry of labelPool) {
      if (!entry.bodyId || !entry.css2d.visible) continue;
      const wp = bodyWorldPos.get(entry.bodyId);
      if (!wp) continue;

      const meta = bodyMeta.get(entry.bodyId);
      const scale = DEPTH_SCALE[Math.min(meta?.depth || 0, 3)];
      entry.css2d.position.set(wp.x, wp.y + MARKER_RADIUS * scale + 0.5, wp.z);

      const el = entry.el;
      const isSelected = entry.bodyId === selectedId;
      let opacity;

      if (isSelected) {
        el.style.color = '#ffffff';
        const dark = darkenHex(entry.factionColor, 0.55);
        el.style.textShadow = '0 0 10px ' + dark + ', 0 0 20px ' + dark;
        el.classList.add('selected');
        el.classList.remove('label-landmark');
        opacity = 1;
      } else {
        el.style.color = entry.labelColor;
        el.style.textShadow = '';
        el.classList.remove('selected');

        const tier = getLabelTier(entry.bodyId);
        if (tier === 1) {
          const body = galaxyData.bodies[entry.bodyId];
          if (body?.tags?.includes('landmark')) {
            const dx2 = camPos.x - wp.x, dy2 = camPos.y - wp.y, dz2 = camPos.z - wp.z;
            const bodyDist = Math.sqrt(dx2 * dx2 + dy2 * dy2 + dz2 * dz2);
            const fadeStart = entry.bodyId === 'smbh' ? 100 : 60;
            const fadeEnd = entry.bodyId === 'smbh' ? 200 : 150;
            opacity = smoothstep(fadeStart, fadeEnd, bodyDist);
          } else {
            opacity = 1;
          }
          el.classList.add('label-landmark');
        } else {
          el.classList.remove('label-landmark');
          const dx = camPos.x - wp.x, dy = camPos.y - wp.y, dz = camPos.z - wp.z;
          const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
          const [fadeNear, fadeFar] = LABEL_FADE[Math.min(meta?.depth || 0, 2)];
          opacity = 1 - smoothstep(fadeNear, fadeFar, dist);
        }
      }

      /* Fade ALL labels (including selected) that overlap the BH's lensed disc */
      if (bhScreenR > 0) {
        _proj.set(wp.x, wp.y, wp.z).project(camera);
        const d = Math.hypot(_proj.x - bhNdcX, _proj.y - bhNdcY);
        opacity *= smoothstep(bhScreenR * 0.5, bhScreenR, d);
      }

      el.style.opacity = String(opacity);
    }
  }

  /* Cached BH screen-space values for label occlusion (persist across idle frames) */
  let cachedBhNdcX = 0, cachedBhNdcY = 0, cachedBhScreenR = 0;

  /* Per-frame update: rotate markers + labels to match galactic disk */
  function update(delta, rotationTime, lodFactor, worldDirty, trackedId, cinemaMode, camPos) {
    lastRotationTime = rotationTime;
    const hasStars = starMarkers && starIds.length > 0;
    const hasSpheres = sphereMarkers && sphereIds.length > 0;
    const hasCubes = cubeMarkers && cubeIds.length > 0;
    const hasPlanets = planetMarkers && planetIds.length > 0;

    if (!hasStars && !hasSpheres && !hasCubes) return;

    /* When nothing has moved, only refresh label styling if selection/hover changed */
    if (!worldDirty && !stationsDirty) {
      if (labelsDirty) {
        labelsDirty = false;
        needsLabelRender = true;
        reassignLabels();
        updatePool(rotationTime, cachedBhNdcX, cachedBhNdcY, cachedBhScreenR);
      }
      return;
    }
    stationsDirty = false;

    /* Compute world positions in depth order */
    for (const id of depthBuckets[0]) {
      const body = galaxyData.bodies[id];
      if (!body?.position) continue;
      const rot = canonicalToRotatedInto(_worldRot, body.position.x, body.position.z, rotationTime);
      const wp = bodyWorldPos.get(id);
      wp.x = rot.x; wp.y = body.position.y || 0; wp.z = rot.z;
    }
    for (let d = 1; d < 4; d++) {
      for (const id of depthBuckets[d]) {
        const meta = bodyMeta.get(id);
        const pw = bodyWorldPos.get(meta.parentId);
        const off = orbitalOffsetInto(meta.orbital, rotationTime, _worldOff);
        const wp = bodyWorldPos.get(id);
        wp.x = pw.x + off.x; wp.y = pw.y + off.y; wp.z = pw.z + off.z;
      }
    }

    /* Write star instance matrices + crossfade from faction color to atlas texture */
    if (hasStars) {
      /* Detail pool updates FIRST so the instance loop writes matching dither fades. */
      if (starDetail) {
        const bodies = galaxyData.bodies;
        const hierarchyCurrent = hierarchyBodies === bodies;
        let starTrackId = trackedId || null;
        if (starTrackId && bodies[starTrackId]?.type !== 'star') {
          const meta = hierarchyCurrent ? bodyMeta.get(starTrackId) : null;
          if (meta) {
            starTrackId = meta.parentStarId ?? starTrackId;
          } else {
            let cur = bodies[starTrackId]?.parentId, curGuard = 0;
            while (cur && bodies[cur]?.type !== 'star' && curGuard++ < 16) cur = bodies[cur]?.parentId;
            if (bodies[cur]?.type === 'star') starTrackId = cur;
          }
        }
        const starFamily = hierarchyCurrent ? bodyMeta.get(starTrackId)?.starFamily : null;
        detailActiveIds = starDetail.update(
          starTrackId, camera.position, bodyWorldPos, galaxyData, rotationTime, bodyMeta, cinemaMode, starFamily
        );
      }

      _dummy.quaternion.identity();
      const viewPos = camera.position;
      let cfDirty = false, fadeDirty = false;
      for (let i = 0; i < starIds.length; i++) {
        const id = starIds[i];
        const fade = detailActiveIds.has(id) ? (starDetail?.fades.get(id) ?? 1) : 0;
        if (starFadeAttr.array[i] !== fade) {
          starFadeAttr.array[i] = fade;
          fadeDirty = true;
        }
        /* Fully-faded stars must stay at scale 0 every frame to avoid one-frame ghost */
        if (fade >= 1) {
          _dummy.scale.setScalar(0); _dummy.updateMatrix();
          starMarkers.setMatrixAt(i, _dummy.matrix); continue;
        }
        const meta = bodyMeta.get(id);
        const wp = bodyWorldPos.get(id);
        _dummy.position.set(wp.x, wp.y, wp.z);
        _dummy.scale.setScalar(meta.instanceScale * (meta.mkRadius || 1));
        _dummy.updateMatrix();
        starMarkers.setMatrixAt(i, _dummy.matrix);
        const dx = viewPos.x - wp.x, dy = viewPos.y - wp.y, dz = viewPos.z - wp.z;
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-6;
        const appSize = MARKER_RADIUS * meta.instanceScale * (meta.mkRadius || 1) / dist;
        const cf = smoothstep(STAR_CF_LOW, STAR_CF_HIGH, appSize);
        if (crossfadeAttr.array[i] !== cf) {
          crossfadeAttr.array[i] = cf;
          cfDirty = true;
        }
      }
      starMarkers.instanceMatrix.needsUpdate = true;
      if (cfDirty) crossfadeAttr.needsUpdate = true;
      if (fadeDirty) starFadeAttr.needsUpdate = true;
    }

    /* Pulsar far-LOD tori: same shader as detail, crossfading as detail takes over.
       uTime is module-level shared — set once outside the loop (torusVertUTime/torusFragUTime). */
    torusVertUTime.value = rotationTime;
    torusFragUTime.value = rotationTime;
    if (pulsarFarTori.length > 0) {
      for (const pt of pulsarFarTori) {
        const wp = bodyWorldPos.get(pt.id);
        if (!wp) { pt.mesh.visible = false; continue; }
        const ptFade = detailActiveIds.has(pt.id) ? (starDetail?.fades.get(pt.id) ?? 1) : 0;
        if (ptFade >= 1) { pt.mesh.visible = false; continue; }
        pt.mesh.position.set(wp.x, wp.y, wp.z);
        /* Complementary to the detail torus's 2.0 × fade — the additive sum stays constant */
        pt.pIntensity.value = 2.0 * (1 - ptFade);
        /* Match detail torus orientation — gentle wobble, no mesh spin
           (the shader's time-based animation provides all the visual motion) */
        const wobble = Math.sin(rotationTime * 0.25) * 0.08;
        pt.mesh.rotation.set(Math.PI / 2, wobble, 0);
        /* Fixed world-space scale — torus geometry is already the right size */
        pt.mesh.visible = true;
      }
    }

    if (stationDetail) {
      stationDetailActiveIds = stationDetail.update(
        trackedId || null, camera.position, bodyWorldPos, galaxyData,
        rotationTime, bodyMeta, cinemaMode, camera
      );
    }
    /* Only the detail model zeroes a marker's scale; the far LOD dithers it out at full size, so picking still lands on it. */
    const hasStationFades = stationDetailActiveIds.size > 0;
    const stationDetailFades = stationDetail?.detailFades;

    /* Write non-star sphere instance matrices */
    if (hasSpheres) {
      _dummy.quaternion.identity();
      if (!hasStationFades && !hadStationSphereFades) {
        for (let i = 0; i < sphereIds.length; i++) {
          const wp = bodyWorldPos.get(sphereIds[i]);
          _dummy.position.set(wp.x, wp.y, wp.z);
          _dummy.scale.setScalar(bodyMeta.get(sphereIds[i]).instanceScale);
          _dummy.updateMatrix();
          sphereMarkers.setMatrixAt(i, _dummy.matrix);
        }
      } else {
        let sFadeDirty = false;
        for (let i = 0; i < sphereIds.length; i++) {
          const id = sphereIds[i];
          const fade = hasStationFades ? (stationDetailActiveIds.get(id) ?? 0) : 0;
          if (sphereFadeAttr.array[i] !== fade) {
            sphereFadeAttr.array[i] = fade;
            sFadeDirty = true;
          }
          if (fade >= 1 && stationDetailFades.get(id) >= 1) {
            _dummy.scale.setScalar(0);
            _dummy.updateMatrix();
            sphereMarkers.setMatrixAt(i, _dummy.matrix);
            continue;
          }
          const wp = bodyWorldPos.get(id);
          _dummy.position.set(wp.x, wp.y, wp.z);
          _dummy.scale.setScalar(bodyMeta.get(id).instanceScale);
          _dummy.updateMatrix();
          sphereMarkers.setMatrixAt(i, _dummy.matrix);
        }
        if (sFadeDirty) sphereFadeAttr.needsUpdate = true;
        hadStationSphereFades = hasStationFades;
      }
      sphereMarkers.instanceMatrix.needsUpdate = true;
    }

    /* Write planet/moon instance matrices + crossfade + light direction */
    planetAtlasUTime.value = rotationTime;
    if (hasPlanets) {
      const viewPos = camera.position;

      /* Detail update FIRST so planetDetailActiveIds is current before the instance loop */
      if (planetDetail) {
        planetDetailActiveIds = planetDetail.update(
          trackedId || null, viewPos, bodyWorldPos, galaxyData,
          rotationTime, bodyMeta, cinemaMode
        );
      }

      let pcfDirty = false, pldDirty = false;
      let minPlanetDist = Infinity;
      for (let i = 0; i < planetIds.length; i++) {
        const id = planetIds[i];

        const detailFade = planetDetailActiveIds.get(id);
        if (detailFade !== undefined && detailFade > 0.99) {
          minPlanetDist = 0;
          _dummy.scale.setScalar(0);
          _dummy.updateMatrix();
          planetMarkers.setMatrixAt(i, _dummy.matrix);
          continue;
        }

        const wp = bodyWorldPos.get(id);
        if (!wp) continue;
        const meta = bodyMeta.get(id);
        const fadeW = detailFade === undefined ? 0 : Math.min(1, detailFade);
        _dummy.position.set(wp.x, wp.y, wp.z);
        /* Grow toward the detail shell during the fade so the dither dissolves
           between coincident silhouettes instead of mismatched radii */
        _dummy.scale.setScalar(meta.instanceScale * (meta.planetRadius || 1)
          * (1 + (DETAIL_ATLAS_RATIO - 1) * fadeW));
        const spin = planetSpins[i];
        if (spin) _dummy.quaternion.setFromAxisAngle(spin.axis, spin.speed * rotationTime);
        else _dummy.quaternion.identity();
        _dummy.updateMatrix();
        planetMarkers.setMatrixAt(i, _dummy.matrix);

        /* Crossfade: big on screen = atlas texture, small = faction color */
        const dx = viewPos.x - wp.x, dy = viewPos.y - wp.y, dz = viewPos.z - wp.z;
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-6;
        const visualRadius = MARKER_RADIUS * meta.instanceScale * (meta.planetRadius || 1);
        const appSize = visualRadius / dist;
        /* Only visually significant bodies pull the live-atlas quality ramp, measured in the same
           size-normalized distance as the detail LOD so a giant isn't starved of octaves */
        const lodDist = dist * (LOD_REF_RADIUS / visualRadius);
        if (appSize > PLANET_SIZE_RELEASE && lodDist < minPlanetDist) minPlanetDist = lodDist;
        const cf = smoothstep(PLANET_CF_LOW, PLANET_CF_HIGH, appSize);
        if (planetPackedAttr.array[i * 4 + 1] !== cf) {
          planetPackedAttr.array[i * 4 + 1] = cf;
          pcfDirty = true;
        }
        if (planetPackedAttr.array[i * 4 + 3] !== fadeW) {
          planetPackedAttr.array[i * 4 + 3] = fadeW;
          pcfDirty = true;
        }

        const starId = meta.parentStarId;
        if (starId) {
          const starWp = bodyWorldPos.get(starId);
          if (starWp) {
            /* Light dir pre-rotated into instance-local space (inverse spin) so the
               atlas frag lights the local sphere normal without matrix work */
            _lightLocal.set(starWp.x - wp.x, starWp.y - wp.y, starWp.z - wp.z).normalize();
            if (spin) _lightLocal.applyQuaternion(_invSpin.copy(_dummy.quaternion).invert());
            const idx3 = i * 3;
            if (planetLightDirAttr.array[idx3] !== _lightLocal.x || planetLightDirAttr.array[idx3 + 1] !== _lightLocal.y) {
              planetLightDirAttr.array[idx3] = _lightLocal.x;
              planetLightDirAttr.array[idx3 + 1] = _lightLocal.y;
              planetLightDirAttr.array[idx3 + 2] = _lightLocal.z;
              pldDirty = true;
            }
          }
        }
      }
      planetMarkers.instanceMatrix.needsUpdate = true;
      if (pcfDirty) planetPackedAttr.needsUpdate = true;
      if (pldDirty) planetLightDirAttr.needsUpdate = true;

      /* Live-atlas quality: full octaves at activation range, 2 octaves at map scale */
      planetAtlasQuality.value = 1 - smoothstep(27, 147, minPlanetDist);
    }

    if (hasCubes) {
      if (!hasStationFades && !hadStationCubeFades) {
        for (let i = 0; i < cubeIds.length; i++) {
          const wp = bodyWorldPos.get(cubeIds[i]);
          _dummy.position.set(wp.x, wp.y, wp.z);
          _dummy.scale.setScalar(bodyMeta.get(cubeIds[i]).instanceScale);
          const spin = cubeSpins[i];
          if (spin) _dummy.quaternion.setFromAxisAngle(spin.axis, spin.speed * rotationTime);
          _dummy.updateMatrix();
          cubeMarkers.setMatrixAt(i, _dummy.matrix);
        }
      } else {
        let cFadeDirty = false;
        for (let i = 0; i < cubeIds.length; i++) {
          const id = cubeIds[i];
          const fade = hasStationFades ? (stationDetailActiveIds.get(id) ?? 0) : 0;
          if (cubeFadeAttr.array[i] !== fade) {
            cubeFadeAttr.array[i] = fade;
            cFadeDirty = true;
          }
          if (fade >= 1 && stationDetailFades.get(id) >= 1) {
            _dummy.scale.setScalar(0);
            _dummy.updateMatrix();
            cubeMarkers.setMatrixAt(i, _dummy.matrix);
            continue;
          }
          const wp = bodyWorldPos.get(id);
          _dummy.position.set(wp.x, wp.y, wp.z);
          _dummy.scale.setScalar(bodyMeta.get(id).instanceScale);
          const spin = cubeSpins[i];
          if (spin) _dummy.quaternion.setFromAxisAngle(spin.axis, spin.speed * rotationTime);
          _dummy.updateMatrix();
          cubeMarkers.setMatrixAt(i, _dummy.matrix);
        }
        if (cFadeDirty) cubeFadeAttr.needsUpdate = true;
        hadStationCubeFades = hasStationFades;
      }
      cubeMarkers.instanceMatrix.needsUpdate = true;
    }

    /* Hitboxes not in any scene — update matrices manually for raycasting */
    for (const hb of hitboxes) {
      const wp = bodyWorldPos.get(hb.userData.landmarkId);
      if (!wp) continue;
      hb.position.set(wp.x, wp.y, wp.z);
      hb.updateMatrixWorld(true);
    }

    /* Photo Mode (F2) — hide orbits and hyperlanes for clean captures */
    const photoMode = document.body.classList.contains('screenshot-active');

    if (photoMode) {
      for (const [, ol] of orbitLines) ol.line.visible = false;
    } else if (wasPhotoMode && trackedOrbitId) {
      showOrbitsForBody(trackedOrbitId);
    }
    wasPhotoMode = photoMode;

    for (const [id, ol] of orbitLines) {
      if (!ol.line.visible) continue;
      const pw = bodyWorldPos.get(ol.parentId);
      if (pw) ol.line.position.set(pw.x, pw.y, pw.z);
      const orb = ol.orbital;
      const M = orb.M0 + (TWO_PI / orb.period) * rotationTime;
      const E = solveKepler(M, orb.e);
      ol.pTrailStart.value = ((E % TWO_PI) + TWO_PI) % TWO_PI / TWO_PI;
      /* Highlight tracked and/or selected orbit (no double-up if both) */
      const highlighted = id === trackedOrbitId || id === selectedId;
      ol.pTracked.value = highlighted ? 1.0 : 0.0;
      ol.pAttenuate.value = highlighted ? ORBIT_ATTENUATE * 0.5 : ORBIT_ATTENUATE;
      ol.pLucency.value = highlighted ? ORBIT_LUCENCY * 2.0 : ORBIT_LUCENCY;
    }

    /* Hyperlane endpoints + throttled occlusion checks (eased fade, no snap) */
    const runOcclusion = (++hlThrottle % 4) === 0;
    const laneFadeK = 1 - Math.exp(-delta * 6);
    for (const hl of hyperlaneLines) {
      if (photoMode || museActive) { hl.fade = 0; hl.line.visible = false; continue; }
      const fromId = preferStation.get(hl.fromId) || hl.fromId;
      const toId = preferStation.get(hl.toId) || hl.toId;
      const from = bodyWorldPos.get(fromId);
      const to = bodyWorldPos.get(toId);
      if (!from || !to) { hl.fade = 0; hl.line.visible = false; continue; }

      /* Occlusion: check if lane passes through any body (throttled to every 4 frames). Only
         the RESOLVED endpoints are exempt now — a lane's root star must still fade it, or stationless-system lanes beam straight through their sun; stars use the same avoidance-sphere factor as ship traffic. */
      if (runOcclusion) {
        let blocked = false;
        for (const bid of depthBuckets[0]) {
          if (bid === fromId || bid === toId) continue;
          const bwp = bodyWorldPos.get(bid);
          const bm = bodyMeta.get(bid);
          if (!bwp || !bm) continue;
          const isStar = galaxyData.bodies[bid]?.type === 'star';
          const r = LANDMARK_IDS.has(bid) ? (bid === 'smbh' ? 15 : 0)
            : MARKER_RADIUS * bm.instanceScale * (isStar ? 2.0 : 1.5);
          if (r > 0 && lineHitsSphere(from, to, bwp, r)) { blocked = true; break; }
        }
        hl.targetFade = blocked ? 0 : 1;
      }
      // Camera proximity fades the lane out gradually, replacing hard near-plane truncation.
      if (camPos) {
        const dCam = pointSegDist(camPos, from, to);
        if (dCam < 25) hl.targetFade = Math.min(hl.targetFade, Math.max(0, (dCam - 8) / 17));
      }

      hl.fade += (hl.targetFade - hl.fade) * laneFadeK;
      if (Math.abs(hl.targetFade - hl.fade) < 0.02) hl.fade = hl.targetFade;
      hl.line.visible = hl.fade > 0.02;
      if (!hl.line.visible) continue;
      hl.line.material.opacity = HL_OPACITY * hl.fade;
      const arr = hl.posBuffer.array;
      arr[0] = from.x; arr[1] = from.y; arr[2] = from.z;
      arr[3] = to.x; arr[4] = to.y; arr[5] = to.z;
      hl.posBuffer.needsUpdate = true;
    }

    if (museActive) {
      if (!museShiftActive) {
        museBaseColors = {
          sphere: sphereMarkers?.instanceColor?.array.slice() || null,
          cube: cubeMarkers?.instanceColor?.array.slice() || null
        };
        museShiftActive = true;
      }
      applyMuseShift();
    } else if (museShiftActive) {
      restoreMarkerColors();
      museShiftActive = false;
    }

    /* Screen-space BH disc radius for hiding labels behind the lensing */
    cachedBhNdcX = 0; cachedBhNdcY = 0; cachedBhScreenR = 0;
    if (lodFactor > 0) {
      _proj.set(0, 0, 0).project(camera);
      cachedBhNdcX = _proj.x; cachedBhNdcY = _proj.y;
      _proj.setFromMatrixColumn(camera.matrixWorld, 0).normalize().multiplyScalar(60);
      _proj.project(camera);
      cachedBhScreenR = Math.hypot(_proj.x - cachedBhNdcX, _proj.y - cachedBhNdcY);
    }

    /* Zone labels rotate with galaxy, fade when close */
    const camDist = camera.position.length();
    const zoneFade = smoothstep(150, 350, camDist);
    for (const zl of zoneLabels) {
      const rot = canonicalToRotated(zl.cx, zl.cz, rotationTime);
      zl.css2d.position.set(rot.x, 0, rot.z);
      let opacity = zoneFade * 0.8;
      if (cachedBhScreenR > 0) {
        _proj.set(rot.x, 0, rot.z).project(camera);
        const d = Math.hypot(_proj.x - cachedBhNdcX, _proj.y - cachedBhNdcY);
        opacity *= smoothstep(cachedBhScreenR * 0.5, cachedBhScreenR, d);
      }
      zl.el.style.opacity = String(opacity);
    }

    /* Label pool: reassign every N frames, update positions every frame */
    if (++labelAssignFrame >= LABEL_REASSIGN_EVERY) {
      labelAssignFrame = 0;
      reassignLabels();
    }
    labelsDirty = false;
    updatePool(rotationTime, cachedBhNdcX, cachedBhNdcY, cachedBhScreenR);
  }

  /* Canonical-frame XZ for the 2D map: depth 0 skips galactic rotation (it can't turn the lightmap bitmap),
     and child offsets are unrotated in 3D too. Rewrites the caller's Map in place, so no per-frame garbage. */
  function flattenPositionsInto(out, rotationTime) {
    for (const id of depthBuckets[0]) {
      const p = galaxyData.bodies[id]?.position;
      if (!p) continue;
      const e = out.get(id);
      if (e) { e.x = p.x; e.z = p.z; } else out.set(id, { x: p.x, z: p.z });
    }
    for (let d = 1; d < 4; d++) {
      for (const id of depthBuckets[d]) {
        const meta = bodyMeta.get(id);
        const pw = out.get(meta.parentId);
        if (!pw) continue;
        const off = orbitalOffsetInto(meta.orbital, rotationTime, _flatOff);
        const e = out.get(id);
        if (e) { e.x = pw.x + off.x; e.z = pw.z + off.z; } else out.set(id, { x: pw.x + off.x, z: pw.z + off.z });
      }
    }
    return out;
  }

  const flattenPositions = (rotationTime) => flattenPositionsInto(new Map(), rotationTime);

  /* Closed XZ orbit polyline relative to the parent — rings pass through bodies by construction */
  function sampleOrbitXZ(id, count = 64) {
    const orb = bodyMeta.get(id)?.orbital;
    if (!orb) return null;
    const pts = new Float32Array((count + 1) * 2);
    for (let i = 0; i <= count; i++) {
      const p = orbitalPointXZ(orb, (i / count) * TWO_PI);
      pts[i * 2] = p.x;
      pts[i * 2 + 1] = p.z;
    }
    return pts;
  }

  function getLabelTier(bodyId) {
    if (bodyId === selectedId || bodyId === hoveredId) return 1;
    const body = galaxyData.bodies[bodyId];
    if (body?.tags?.includes('landmark')) return 1;
    if (body?.tags?.includes('capital')) return 1;
    return 2;
  }

  /* Click/selection handling */
  function handleClick(event, mode) {
    _mouse.set(
      (event.clientX / window.innerWidth) * 2 - 1,
      -(event.clientY / window.innerHeight) * 2 + 1
    );
    raycaster.setFromCamera(_mouse, camera);

    /* Bounding spheres are cached from first raycast — stale after rotation */
    if (starMarkers) starMarkers.computeBoundingSphere();
    if (sphereMarkers) sphereMarkers.computeBoundingSphere();
    if (cubeMarkers) cubeMarkers.computeBoundingSphere();
    if (planetMarkers) planetMarkers.computeBoundingSphere();

    if (mode === 'select' || mode === 'track' || !mode) {
      const allHits = [];
      /* Detail meshes cover stars — raycast all active pool entries */
      if (detailActiveIds.size > 0 && starDetail) {
        for (const child of starDetail.container.children) {
          if (!child.visible || !child.userData.bodyId) continue;
          for (const h of raycaster.intersectObject(child, true))
            allHits.push({ distance: h.distance, bodyId: child.userData.bodyId });
        }
      }
      /* Planet detail meshes — same pattern */
      if (planetDetailActiveIds.size > 0 && planetDetail) {
        for (const child of planetDetail.container.children) {
          if (!child.visible || !child.userData.bodyId) continue;
          for (const h of raycaster.intersectObject(child, true))
            allHits.push({ distance: h.distance, bodyId: child.userData.bodyId });
        }
      }
      if (stationDetailActiveIds.size > 0 && stationDetail) {
        for (const child of stationDetail.container.children) {
          if (!child.visible || !child.userData.bodyId) continue;
          for (const h of raycaster.intersectObject(child, true))
            allHits.push({ distance: h.distance, bodyId: child.userData.bodyId });
        }
      }
      if (starMarkers) {
        for (const h of raycaster.intersectObject(starMarkers))
          allHits.push({ distance: h.distance, bodyId: starIds[h.instanceId] });
      }
      if (sphereMarkers) {
        for (const h of raycaster.intersectObject(sphereMarkers))
          allHits.push({ distance: h.distance, bodyId: sphereIds[h.instanceId] });
      }
      if (cubeMarkers) {
        for (const h of raycaster.intersectObject(cubeMarkers))
          allHits.push({ distance: h.distance, bodyId: cubeIds[h.instanceId] });
      }
      if (planetMarkers) {
        for (const h of raycaster.intersectObject(planetMarkers))
          allHits.push({ distance: h.distance, bodyId: planetIds[h.instanceId] });
      }
      if (allHits.length > 0) {
        allHits.sort((a, b) => a.distance - b.distance);
        const hitId = allHits[0].bodyId;
        if (mode !== 'track') { selectedId = hitId; labelsDirty = true; reassignLabels(); }
        return { type: 'select', bodyId: hitId, body: galaxyData.bodies[hitId] };
      }

      /* Landmark hitboxes — skip any the camera is inside (they'd swallow all clicks) */
      if (hitboxes.length > 0) {
        /* Landmarks only clickable from galaxy overview distances */
        const farHitboxes = hitboxes.filter(hb => {
          const dx = camera.position.x - hb.position.x;
          const dy = camera.position.y - hb.position.y;
          const dz = camera.position.z - hb.position.z;
          return Math.sqrt(dx * dx + dy * dy + dz * dz) > Math.max(hb.scale.x * 8, 300);
        });
        const lmHits = raycaster.intersectObjects(farHitboxes);
        if (lmHits.length > 0) {
          lmHits.sort((a, b) => a.distance - b.distance);
          const lm = lmHits[0].object.userData;
          if (mode !== 'track') { selectedId = lm.landmarkId; labelsDirty = true; reassignLabels(); }
          return { type: 'select', bodyId: lm.landmarkId, body: galaxyData.bodies[lm.landmarkId] };
        }
      }
      if (mode !== 'track') { selectedId = null; labelsDirty = true; reassignLabels(); }
      return { type: 'deselect' };
    }

    if (mode === 'place') {
      const hit = raycaster.ray.intersectPlane(_placementPlane, _planeHit);
      if (hit) {
        return { type: 'place', position: { x: _planeHit.x, y: 0, z: _planeHit.z } };
      }
    }

    return null;
  }

  /* Pointer tracking for click-vs-drag detection */
  function initClickDetection(canvas, onAction) {
    canvas.addEventListener('contextmenu', e => e.preventDefault());

    canvas.addEventListener('pointerdown', (e) => {
      if (clickDisabled) return;
      pointerDownPos = { x: e.clientX, y: e.clientY, button: e.button };
    });

    canvas.addEventListener('pointerup', (e) => {
      if (!pointerDownPos) return;
      if (clickDisabled) { pointerDownPos = null; return; }
      if (e.button !== pointerDownPos.button) { pointerDownPos = null; return; }
      const dx = e.clientX - pointerDownPos.x;
      const dy = e.clientY - pointerDownPos.y;
      if (Math.sqrt(dx * dx + dy * dy) < CLICK_THRESHOLD) {
        const result = handleClick(e, e.button === 2 ? 'track' : 'select');
        if (result) result.button = e.button;
        if (onAction) onAction(result);
      }
      pointerDownPos = null;
    });
  }

  function resize() {
    labelRenderer.setSize(window.innerWidth, window.innerHeight);
    /* Far-LOD thresholds read drawing-buffer height, so a resize must re-evaluate them. */
    stationsDirty = true;
  }

  /* Body CRUD (triggers visual rebuild) */
  function addBody(id, body) {
    galaxyData.bodies[id] = body;
    rebuildMarkers();
    autosave();
  }

  function updateBody(id, changes) {
    if (!galaxyData.bodies[id]) return;
    Object.assign(galaxyData.bodies[id], changes);
    rebuildMarkers();
    autosave();
  }

  function removeBody(id) {
    /* Cascade the whole subtree — orphaned children vanish from the scene but
       linger in localStorage and exports as unreachable data */
    const doomed = new Set([id]);
    const queue = [id];
    while (queue.length > 0) {
      const parentId = queue.shift();
      for (const [cid, body] of Object.entries(galaxyData.bodies)) {
        if (body.parentId === parentId && !doomed.has(cid)) { doomed.add(cid); queue.push(cid); }
      }
    }
    /* Hand back everything removed so one undo entry can reinstate the whole cascade */
    const removed = { bodies: {}, lanes: {} };
    for (const doomedId of doomed) {
      removed.bodies[doomedId] = galaxyData.bodies[doomedId];
      delete galaxyData.bodies[doomedId];
    }
    for (const [hlId, hl] of Object.entries(galaxyData.hyperlanes)) {
      if (doomed.has(hl.fromId) || doomed.has(hl.toId)) {
        removed.lanes[hlId] = hl;
        delete galaxyData.hyperlanes[hlId];
      } else if (hl.via?.some(v => doomed.has(v))) {
        removed.lanes[hlId] = JSON.parse(JSON.stringify(hl));
        hl.via = hl.via.filter(v => !doomed.has(v));
      }
    }
    rebuildMarkers();
    autosave();
    return removed;
  }

  function initZoneLabels() {
    for (const [zid, zone] of Object.entries(galaxyData.zones)) {
      if (zid === 'core' || zid === 'a-b' || !zone.position) continue;
      const div = document.createElement('div');
      div.className = 'zone-label';
      const displayName = ZONE_BREAKS[zid] || zone.name;
      displayName.split('\n').forEach((line, i) => {
        if (i > 0) div.appendChild(document.createElement('br'));
        div.appendChild(document.createTextNode(line));
      });
      const fc = ZONE_FACTIONS[zid];
      if (fc) div.style.color = fc.startsWith('#') ? fc : (galaxyData.factions[fc]?.color || '#5ce1e6');
      const obj = new CSS2DObject(div);
      obj.position.set(zone.position.x, 0, zone.position.z);
      scene.add(obj);
      zoneLabels.push({ css2d: obj, el: div, cx: zone.position.x, cz: zone.position.z });
    }
  }

  /* Init */
  await loadData();

  /* Bake star atlas before first rebuild so stars get the textured material */
  try {
    starAtlasMat = new NodeMaterial();
    starAtlasMat.positionNode = starAtlasVertFn();
    starAtlasMat.fragmentNode = starAtlasFragFn();
    starVisualScale.value = 0.87;
    starAtlasData = await bakeStarAtlas(renderer, galaxyData.bodies);
    starUAtlas.value = starAtlasData.atlas;
    starDetail = await createStarDetail(renderer);
    markerScene.add(starDetail.container);
    pulsarTorusGeoFar = new THREE.TorusGeometry(4, 3.95, 16, 32);
  } catch (e) {
    console.warn('Star atlas bake failed, falling back to basic material:', e);
  }

  /* Orbit TSL modules are statically imported — no runtime shader loading needed */

  /* Planet atlas — same pattern, separate InstancedMesh */
  try {
    planetAtlasMat = new NodeMaterial();
    planetAtlasMat.positionNode = planetAtlasVertFn();
    planetAtlasMat.fragmentNode = planetAtlasFragFn();
    planetVisualScale.value = 0.87;
    planetAtlasData = await bakePlanetAtlas(renderer, galaxyData.bodies);
    if (planetAtlasData.atlas) {
      planetUAtlas.value = planetAtlasData.atlas;
    }
    /* Live procedural atlas replaces the baked lookup when params exist;
       baked frag stays as the fallback path */
    enableLivePlanetAtlas();
    planetDetail = await createPlanetDetail(renderer);
    if (planetAtlasData.paramsCache) planetDetail.setParamsCache(planetAtlasData.paramsCache);
    markerScene.add(planetDetail.container);
  } catch (e) {
    console.warn('Planet atlas bake failed, falling back to basic material:', e);
  }

  try {
    stationDetail = await createStationDetail(renderer, galaxyData.bodies, () => {
      stationsDirty = true;
    });
    markerScene.add(stationDetail.container);
  } catch (e) {
    console.warn('Station detail init failed, falling back to basic markers:', e);
  }

  initLabelPool();
  initZoneLabels();
  rebuildMarkers();

  return {
    update,
    resize,
    handleClick,
    initClickDetection,
    setClickDisabled: (v) => { clickDisabled = v; },
    setMuseActive: (v) => { museActive = v; labelsDirty = true; if (v) reassignLabels(); },
    getData: () => galaxyData,
    getSelectedId: () => selectedId,
    setSelectedId: (id) => { selectedId = id; labelsDirty = true; reassignLabels(); },
    setHoveredId: (id) => { hoveredId = id; labelsDirty = true; },
    addBody,
    updateBody,
    removeBody,
    generateId,
    exportJSON,
    importJSON,
    revertToSaved,
    rebuildMarkers,
    autosave,
    rebakePlanetAtlas,
    rebakeStarAtlas,
    rebakeSinglePlanet,
    rebakeSingleStar,
    rebakeSingleStation,
    setStations3DEnabled: (v) => {
      if (stationDetail) {
        stationDetail.setEnabled(v);
        stationsDirty = true;
      }
    },
    angularSpeed,
    canonicalToRotated,
    canonicalToRotatedInto,
    rotatedToCanonical,
    getBodyWorldPos: (id) => bodyWorldPos.get(id) || null,
    getBodyMeta: (id, bodies = hierarchyBodies) => bodies === hierarchyBodies ? bodyMeta.get(id) || null : null,
    getSystemMembers: (rootId) => hierarchyBodies === galaxyData.bodies ? systemMembers.get(rootId) ?? [] : null,
    flattenPositions,
    flattenPositionsInto,
    onDataChanged: (fn) => { dataListeners.push(fn); },
    sampleOrbitXZ,
    getPreferStation: (id) => preferStation.get(id) || id,
    /* Ships.js LOD hook: the star id currently anchoring the detail-mesh crossfade
       (camera-near or tracked), or null when nothing is close. Root-star id in practice. */
    getFocusedSystemId: () => { const it = detailActiveIds.values().next(); return it.done ? null : it.value; },
    showOrbitsForBody,
    hideOrbits,
    get needsLabelRender() { return needsLabelRender; },
    set needsLabelRender(v) { needsLabelRender = v; },
    labelRenderer,
    markerScene,
    /* Compiles the hidden detail shaders for the canvas and for rtTwin's target */
    async warmUpShaders(renderer, camera, rtTwin = null) {
      const targets = [];
      if (planetDetail) {
        for (const child of planetDetail.container.children) {
          if (!child.visible) { child.visible = true; targets.push(child); }
          for (const gc of child.children) {
            if (!gc.visible && !gc.userData.parked) { gc.visible = true; targets.push(gc); }
          }
        }
      }
      if (starDetail) {
        for (const child of starDetail.container.children) {
          if (!child.visible) { child.visible = true; targets.push(child); }
          for (const gc of child.children) {
            if (!gc.visible) { gc.visible = true; targets.push(gc); }
          }
        }
      }
      for (const warm of [stationDetail?.warmMesh, stationDetail?.warmLodMesh, stationDetail?.warmBeamMesh]) {
        if (warm && !warm.visible) { warm.visible = true; targets.push(warm); }
      }
      /* Orbit lines and pulsar far-tori start hidden — one visible instance per
         material compiles the pipeline all clones share */
      const firstOrbit = orbitLines.values().next().value;
      if (firstOrbit && !firstOrbit.line.visible) { firstOrbit.line.visible = true; targets.push(firstOrbit.line); }
      for (const pt of pulsarFarTori) {
        if (!pt.mesh.visible) { pt.mesh.visible = true; targets.push(pt.mesh); }
      }
      const draw = () => {
        renderer.render(markerScene, camera);
        if (!rtTwin) return;
        renderer.setRenderTarget(rtTwin);
        renderer.render(markerScene, camera);
        renderer.setRenderTarget(null);
      };
      const surface = planetDetail?.container.children[0]?.children[0];
      try {
        await renderer.compileAsync(markerScene, camera);
        /* compileAsync builds shader modules only; a real draw compiles the pipeline (PSO) */
        draw();
        /* Crystalline surfaces drop depthWrite mid-fade, a separate WebGPU pipeline */
        if (surface) {
          for (const t of targets) t.visible = t === surface.parent;
          surface.material.depthWrite = false;
          draw();
        }
      } finally {
        if (surface) surface.material.depthWrite = true;
        for (const t of targets) t.visible = false;
      }
    }
  };
}
