import * as THREE from 'three';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { LineSegments2 } from 'three/addons/lines/webgpu/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { NodeMaterial, Line2NodeMaterial, MeshBasicNodeMaterial } from 'three/webgpu';
import {
  uniform, Fn, float, int, vec3, mat3, uv, abs, mix,
  attribute, varying, fract, screenCoordinate, If, Discard, output,
} from 'three/tsl';
import { main as orbitVertFn } from './tsl/vert/orbit.tsl.js';
import { main as orbitFragFn } from './tsl/frag/orbit.tsl.js';
import { main as starAtlasVertFn } from './tsl/vert/star-atlas.tsl.js';
import { main as starAtlasFragFn, uAtlas as starUAtlas } from './tsl/frag/star-atlas.tsl.js';
import { main as planetAtlasVertFn } from './tsl/vert/planet-atlas.tsl.js';
import { main as planetAtlasFragFn, uAtlas as planetUAtlas, uTime as planetAtlasUTime } from './tsl/frag/planet-atlas.tsl.js';
import { main as planetAtlasLiveFragFn, uParamTex as planetParamTex, uQuality as planetAtlasQuality } from './tsl/frag/planet-atlas-live.tsl.js';
import { main as torusVertFn, uTime as torusVertUTime } from './tsl/vert/pulsar-torus.tsl.js';
import { main as torusFragFn, uTime as torusFragUTime } from './tsl/frag/pulsar-torus.tsl.js';
import { createRng, hashString } from './rng.js';
import {
  TWO_PI, ORBIT_RADIUS, nudgeToResonance, generateOrbitalDefaults, solveKepler, orbitMatrix,
  pointSegDist, lineHitsSphere, orbitalOffsetInto, orbitalPointXZ, angularSpeed,
  canonicalToRotatedInto, canonicalToRotated, rotatedToCanonical,
  compareOrbits, realOrbitKm, keplerPeriod, logSpread, spaceOrbits,
} from './orbital.js';
import { bakeStarAtlas } from './star-bake.js';
import { createStarDetail, PULSAR_VISUAL_RADIUS } from './star-detail.js';
import { parseMK } from './star-params.js';
import { bakePlanetAtlas, buildParamTexture, rebakePlanetLayers, warmPlanetLayer } from './planet-bake.js';
import { createTerrainTweak, drawRivers, hasLandmarks, keepRivers } from './terrain.js';
import { createPlanetDetail, detailSpin, SIZE_RELEASE as PLANET_SIZE_RELEASE, LOD_REF_RADIUS } from './planet-detail.js';
import { parsePlanetType, findParentStar } from './planet-params.js';
import { createStationDetail } from './station-detail.js';
import { uploadFirst } from './upload.js';
import * as mapFilter from './map-filter.js';

const STORAGE_KEY = 'mommyship-galaxy-data';
const lsGet = (k) => { try { return localStorage.getItem(k); } catch (e) { console.error('Galaxy read from localStorage failed:', e); return null; } };
const lsRemove = (k) => { try { localStorage.removeItem(k); } catch { } };
const MARKER_RADIUS = 2.5;
/* Enough to look round when a marker fills the screen mid-crossfade */
const MARKER_SEGMENTS = 24;
const MARKER_RINGS = 16;
/* Textured markers draw at this fraction of their click radius */
const ATLAS_SHELL = 0.87;
/* 0.95 mirrors the surface mesh scale in planet-detail.js */
const DETAIL_ATLAS_RATIO = 0.95 / ATLAS_SHELL;
/* Apparent size (radius/distance): faction color below LOW, surface texture above HIGH */
const STAR_CF_LOW = 0.0113, STAR_CF_HIGH = 0.0533;
const PLANET_CF_LOW = 0.005, PLANET_CF_HIGH = 0.0267;
const CLICK_THRESHOLD = 5;
/* Body labels while faction colors are hidden */
const PLAIN_LABEL = '#fffaff';
/* [near, far] by hierarchy depth */
const LABEL_FADE = [[200, 300], [60, 120], [25, 50]];
const LABEL_POOL_SIZE = 80;
const LABEL_REASSIGN_EVERY = 10;

const SPHERE_VOL = (4 / 3) * Math.PI * Math.pow(MARKER_RADIUS, 3);
const CUBE_SMALL = Math.cbrt(SPHERE_VOL * 2 / 3);
const CUBE_FULL = Math.cbrt(SPHERE_VOL);
/* Mirrors stationMarkerRadius in station-detail.js */
const CUBE_REACH = 0.75;

const LANDMARK_IDS = new Set(['smbh', 'broken-arm-nebula', 'gantropic-gulch']);
const FULL_SIZE_CUBES = new Set(['gas-n-gripe-alpha', 'gas-n-gripe-premium']);

function isGasNGripe(id, body) {
  return id.startsWith('gas-n-gripe') && body?.type === 'station';
}

/* By hierarchy depth */
const DEPTH_SCALE = [0.8, 0.24, 0.06, 0.015];

/* For crowded systems: the share of its distance a moon keeps, and the widest drawn eccentricity */
const MOON_PULL = 0.475;
const ELLIPSE_MAX = 0.276;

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

/* All three may be null, but then update(), picking, and selection don't work */
export async function createSystems(scene, camera, renderer) {

  const labelRenderer = renderer ? new CSS2DRenderer() : null;
  if (labelRenderer) {
    labelRenderer.setSize(window.innerWidth, window.innerHeight);
    labelRenderer.domElement.style.position = 'absolute';
    labelRenderer.domElement.style.top = '0';
    labelRenderer.domElement.style.left = '0';
    labelRenderer.domElement.style.pointerEvents = 'none';
    document.querySelector('.experience').appendChild(labelRenderer.domElement);
  }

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

  /* Drawn after the main scene, against its depth */
  const markerScene = new THREE.Scene();

  let galaxyData = null;
  let selectedId = null;
  let hoveredId = null;
  let museActive = false;
  let lastRotationTime = 0;
  let cubeSpins = [];
  let labelsDirty = false;
  let needsLabelRender = false;
  let hlThrottle = 0;

  /* Body id → its outermost station, where its hyperlanes end */
  const preferStation = new Map();

  const orbitLines = new Map();
  let orbitGeo = null;
  let wasPhotoMode = false;
  let trackedOrbitId = null;
  const ORBIT_LUCENCY = 0.85;
  const ORBIT_ATTENUATE = 0.69;

  const hyperlaneLines = [];
  /* One mesh for every lane; the first instanceCount segments are the visible ones */
  let laneMesh = null;
  const HL_OPACITY = 0.69;
  const HL_ORANGE = vec3(1.0, 0.6, 0.25);
  const HL_YELLOW = vec3(1.0, 0.82, 0.35);
  const laneColorNode = Fn(() => {
    const alongT = uv().y.mul(2.0).sub(1.0);
    const gT = float(1.0).sub(abs(alongT));
    return mix(HL_ORANGE, HL_YELLOW, gT);
  })();
  function makeLaneMaterial() {
    /* transparent must stay false, or Line2NodeMaterial composites over a sampled copy of the framebuffer */
    const mat = new Line2NodeMaterial({
      color: 0xffffff, transparent: false,
      depthWrite: false, worldUnits: true, linewidth: 0.8,
      alphaToCoverage: true
    });
    /* The one blending mode WebGPURenderer honors when transparent is false */
    mat.blending = THREE.CustomBlending;
    mat.blendEquation = THREE.AddEquation;
    mat.blendSrc = THREE.SrcAlphaFactor;
    mat.blendDst = THREE.OneMinusSrcAlphaFactor;
    mat.blendEquationAlpha = THREE.AddEquation;
    mat.blendSrcAlpha = THREE.OneFactor;
    mat.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
    mat.colorNode = laneColorNode;
    mat.opacityNode = attribute('aFade', 'float').mul(HL_OPACITY);
    return mat;
  }

  const starGeo = new THREE.SphereGeometry(MARKER_RADIUS * ATLAS_SHELL, MARKER_SEGMENTS, MARKER_RINGS);
  const sphereGeo = new THREE.SphereGeometry(MARKER_RADIUS * ATLAS_SHELL, MARKER_SEGMENTS, MARKER_RINGS);
  const hitGeo = new THREE.SphereGeometry(MARKER_RADIUS, MARKER_SEGMENTS, MARKER_RINGS);
  /* Rebuilds the bounds per click, since cached ones go stale as the galaxy turns */
  function raycastFullSize(raycaster, hits) {
    const { geometry, boundingSphere } = this;
    this.geometry = hitGeo;
    this.boundingSphere = null;
    try {
      THREE.InstancedMesh.prototype.raycast.call(this, raycaster, hits);
    } finally {
      this.geometry = geometry;
      this.boundingSphere = boundingSphere;
    }
  }
  /* Not shared with planetMarkers: per-instance attributes must match each mesh's count */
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
    /* An edit can change the instance count after the snapshot */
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

  /* While Muse runs, it derives the drawn colors from its snapshot, so paint that instead */
  const _steel = new THREE.Color(mapFilter.STEEL);
  let paintedPlain = 0;
  function paintMarkers(plain) {
    paintedPlain = plain;
    for (const [mesh, ids, key] of [[sphereMarkers, sphereIds, 'sphere'], [cubeMarkers, cubeIds, 'cube']]) {
      if (!mesh?.instanceColor) continue;
      const colors = museShiftActive ? museBaseColors[key] : mesh.instanceColor.array;
      if (!colors) continue;
      for (let i = 0; i < ids.length; i++) {
        const body = galaxyData.bodies[ids[i]];
        if (body) _color.set(getBodyColor(body)).lerp(_steel, plain).toArray(colors, i * 3);
      }
      mesh.instanceColor.needsUpdate = true;
    }
  }

  let filterRev = 0;
  /* radius is the marker's at instanceScale 1 */
  function markerReveal(id, wp, radius) {
    if (mapFilter.alpha(id) >= 1) return 1;
    const { instanceScale, planetRadius = 1 } = bodyMeta.get(id);
    const dist = Math.hypot(camera.position.x - wp.x, camera.position.y - wp.y, camera.position.z - wp.z) || 1e-6;
    return mapFilter.reveal(id, radius * instanceScale * planetRadius / dist, mapFilter.BODY_REVEAL);
  }

  /* Cinema loads detail at any distance, so filtered-out models must shrink like their markers */
  function revealDetails(container) {
    if (!mapFilter.isOn() && !mapFilter.animating()) return;
    for (const { visible, userData, position, scale } of container.children) {
      if (visible && userData.bodyId) scale.multiplyScalar(markerReveal(userData.bodyId, position, MARKER_RADIUS));
    }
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

  const bodyMeta = new Map();
  const systemMembers = new Map();
  let hierarchyBodies = null;
  const bodyWorldPos = new Map();
  const depthBuckets = [[], [], [], []];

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

  const LANDMARKS = [
    { bodyId: 'smbh', radius: 30 },
    { bodyId: 'gantropic-gulch', radius: 15 }
  ];
  const hitboxGeo = new THREE.SphereGeometry(1, 8, 6);
  const hitboxMat = new THREE.MeshBasicMaterial({ visible: false });
  const hitboxes = [];

  const raycaster = new THREE.Raycaster();
  const _mouse = new THREE.Vector2();
  const _placementPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const _planeHit = new THREE.Vector3();
  const _proj = new THREE.Vector3();

  let pointerDownPos = null;
  let clickDisabled = false;

  /* Swaps the contents, because galaxy-ui, ships, and asteroids hold this object */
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
        /* Matches double-encoded UTF-8 */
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

  /* Every edit ends in autosave() or rebuildMarkers(), so both must notify */
  const dataListeners = [];
  function notifyDataChanged() {
    for (const fn of dataListeners) fn();
  }

  function autosave() {
    galaxyData.meta.lastModified = new Date().toISOString();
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

  /* Rebakes call this too, so a failed first bake can recover */
  function enableLivePlanetAtlas() {
    if (planetAtlasLive || !planetAtlasMat) return;
    if (!planetAtlasData?.paramsCache?.size || !planetAtlasData?.layerMap?.size) return;
    refreshPlanetParamTexture();
    planetAtlasMat.fragmentNode = planetAtlasLiveFragFn();
    planetAtlasMat.needsUpdate = true;
    planetAtlasLive = true;
  }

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
        keepRivers(new Set([...newData.paramsCache.values()].map(p => p.seed)));
        planetDetailActiveIds = new Map();
        if (planetDetail) {
          planetDetail.invalidateCaches();
          if (newData.paramsCache) planetDetail.setParamsCache(newData.paramsCache);
        }
        refreshPlanetParamTexture();
        enableLivePlanetAtlas();
        addRivers(terrainWorlds());
      }
    } catch (e) {
      console.warn('Planet atlas re-bake failed:', e);
    }
  }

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
    const old = planetAtlasData?.paramsCache?.get(bodyId);
    /* Deletes the old cache entry, so it must run before the write */
    planetDetail.invalidateBody(bodyId);
    if (planetAtlasData?.paramsCache) planetAtlasData.paramsCache.set(bodyId, params);
    if (planetAtlasData?.churnMap) planetAtlasData.churnMap.set(bodyId, params.churn || 0);
    if (hasLandmarks(old) || hasLandmarks(params)) redrawLayers([bodyId]);
    else refreshPlanetParamTexture();
  }

  const terrainWorlds = () => [...planetAtlasData?.layerMap?.keys() ?? []].filter(id => hasLandmarks(planetAtlasData.paramsCache.get(id)));

  async function redrawLayers(ids) {
    if (!planetAtlasData?.target) return;
    for (const id of ids) planetDetail?.refreshTerrain(id);
    const modes = new Set(ids.map(id => planetAtlasData.paramsCache.get(id)).filter(Boolean).map(p => p.mode));
    await Promise.all([...modes].map(mode => warmPlanetLayer(renderer, planetAtlasData.target, mode)));
    const { target, layerMap, paramsCache } = planetAtlasData;
    rebakePlanetLayers(renderer, target, ids.filter(id => layerMap.has(id)).map(id => [layerMap.get(id), paramsCache.get(id)]));
    refreshPlanetParamTexture();
    /* A paused map skips clean frames */
    stationsDirty = true;
    addRivers(ids);
  }

  let riversOpen = false;
  function addRivers(ids) {
    if (!riversOpen) return;
    for (const id of ids) {
      const p = planetAtlasData.paramsCache.get(id);
      if (p) drawRivers(p, { redraw: () => redrawLayers([id]), shown: map => planetDetail?.showsMap(map) });
    }
  }

  /* A river map that lands in the first seconds on screen stalls Firefox for a second */
  function startRivers() {
    if (planetAtlasData?.target) setTimeout(() => { riversOpen = true; addRivers(terrainWorlds()); }, 4000);
  }

  window.terrainTweak = createTerrainTweak({
    worlds: terrainWorlds,
    params: id => planetAtlasData?.paramsCache?.get(id),
    apply: redrawLayers,
    touch: id => { planetDetail?.refreshTerrain(id); stationsDirty = true; }
  });

  function rebakeSingleStation(bodyId) {
    if (!stationDetail) return;
    stationDetail.invalidateBody(bodyId);
    stationsDirty = true;
  }

  function rebakeSingleStar(bodyId) {
    if (!starDetail) return;
    starDetail.invalidateBody(bodyId);
  }

  async function rebakeStarAtlas() {
    if (!starAtlasMat) return;
    try {
      /* Markers sample the old atlas until the bake finishes, and keep it if the bake fails */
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
    _color.set(hex);
    _color.getHSL(_orbitHSL);
    if (_orbitHSL.l < 0.35) _color.setHSL(_orbitHSL.h, _orbitHSL.s, 0.35);
    return '#' + _color.getHexString();
  }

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

  const _mixTo = new THREE.Color();
  const mixHex = (hex, to, t) => t <= 0 ? hex : t >= 1 ? to
    : '#' + _color.set(hex).lerp(_mixTo.set(to), t).getHexString();

  function darkenHex(hex, factor) {
    _color.set(hex);
    _color.multiplyScalar(factor);
    return '#' + _color.getHexString();
  }

  /* A cube counts to its corners */
  function drawnRadius(id) {
    const body = galaxyData.bodies[id];
    const { instanceScale } = bodyMeta.get(id);
    if (isGasNGripe(id, body)) return instanceScale * Math.sqrt(3) / 2;
    if (body.type === 'star') return MARKER_RADIUS * instanceScale * parseMK(body.spectralClass, body.visual?.size).radius;
    return MARKER_RADIUS * instanceScale * (body.type === 'station' ? 1 : getBodyRadius(body));
  }

  /* Deepest first, so planets make room for their moons */
  function placeRealOrbits(childrenOf) {
    const bodies = galaxyData.bodies;
    const reach = new Map();
    for (let depth = 3; depth > 0; depth--) {
      for (const parentId of depthBuckets[depth - 1]) {
        const { orbitScale } = bodies[bodyMeta.get(parentId).rootId];
        const crowded = orbitScale > 0;
        const scale = !crowded ? 1 : depth > 1 ? MOON_PULL : orbitScale;
        const margin = MARKER_RADIUS * DEPTH_SCALE[depth] * (crowded && depth === 1 ? Math.max(0.5, scale) : 0.5);
        const parentRadius = drawnRadius(parentId);
        const family = (childrenOf.get(parentId) || []).map(id => {
          const { orbital } = bodyMeta.get(id);
          const km = realOrbitKm(bodies[id], bodies[parentId]);
          const { a, e } = bodies[id].orbital ?? {};
          /* A hand-set distance may lie inside the parent, as Amary's does */
          const inside = a != null && a < parentRadius + drawnRadius(id);
          const fixed = inside || (km === null && !crowded);
          const wanted = e ?? generateOrbitalDefaults(id, depth).e;
          return { id, orbital, km, inside, fixed, a: orbital.a, wide: crowded && e != null,
            radius: Math.max(drawnRadius(id), reach.get(id) ?? 0),
            e: fixed ? orbital.e : crowded ? Math.min(wanted, ELLIPSE_MAX) : wanted };
        });
        for (const o of family) {
          if (o.km !== null) o.orbital.period = keplerPeriod(o.km, bodies[o.id], bodies[parentId]);
        }
        const real = family.filter(o => o.km !== null);
        if (real.length || (crowded && family.length)) {
          const layout = real.map(o => o.a);
          const lo = Math.min(...layout) * (depth > 1 ? (1 + scale) / 2 : scale);
          const spread = logSpread(real.map(o => o.km), lo, Math.max(lo, Math.max(...layout) * scale));
          for (const o of family) {
            if (!o.fixed) o.a = o.km === null ? o.a * scale : spread[real.indexOf(o)];
          }
          family.sort((x, y) => x.a - y.a);

          /* Hand-set ellipses get room, except in a big swarm of moons, whose orbits may cross */
          const swarm = depth > 1 && family.filter(o => o.wide).length > 3;
          const row = o => ({ a: o.a, fixed: o.fixed, size: o.radius + (o.fixed || (o.wide && !swarm) ? o.a * o.e : 0) });
          const rows = family.map(row);
          if (!family[0].inside) rows.unshift({ a: 0, size: parentRadius, fixed: true });
          const first = rows.length - family.length;
          let placed;
          /* A kept ellipse widens with distance, so the spacing has to iterate */
          for (let pass = crowded ? 40 : 1; pass > 0; pass--) {
            placed = spaceOrbits(rows, margin);
            family.forEach((o, i) => { rows[i + first].size = row({ ...o, a: placed[i + first] }).size; });
          }

          family.forEach((o, i) => {
            if (o.fixed) return;
            const at = i + first;
            /* Neighbors split the free space between them */
            const room = j => (Math.abs(placed[at] - placed[j]) - rows[at].size - rows[j].size - margin / 2) / 2;
            const free = Math.min(at > 0 ? room(at - 1) : Infinity, at < rows.length - 1 ? room(at + 1) : Infinity);
            o.orbital.e = o.wide ? o.e : Math.max(0, Math.min(o.e, free / placed[at]));
            o.orbital.a = placed[at];
          });
          family.forEach((o, i) => { bodyMeta.get(o.id).computedOrder = i + 1; });
        }
        reach.set(parentId, Math.max(0, ...family.map(o => o.orbital.a * (1 + o.orbital.e) + o.radius)));
      }
    }
  }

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

    preferStation.clear();
    for (let depth = 1; depth < 4; depth++) {
      for (const parentId of depthBuckets[depth - 1]) {
        const childIds = (childrenOf.get(parentId) || []).filter(id => galaxyData.bodies[id]);
        if (childIds.length === 0) continue;

        let maxChildRadius = 1.0;
        for (const cid of childIds) {
          const r = getBodyRadius(galaxyData.bodies[cid]);
          if (r > maxChildRadius) maxChildRadius = r;
        }
        /* 2.8 is the diameter plus 40% */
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

        const orbitals = childIds.map(id => {
          const body = galaxyData.bodies[id];
          const defaults = generateOrbitalDefaults(id, depth);
          return { id, orbital: body.orbital ? { ...defaults, ...body.orbital } : defaults };
        });
        orbitals.sort(compareOrbits(bodies));

        for (let i = 0; i < orbitals.length; i++) {
          const src = galaxyData.bodies[orbitals[i].id]?.orbital;
          const hasExplicitA = src?.a != null;
          const a = hasExplicitA ? orbitals[i].orbital.a : minR + (i + 0.5) * spacing;
          orbitals[i].orbital.a = a;
          if (src?.e == null)
            orbitals[i].orbital.e = Math.min(orbitals[i].orbital.e, spacing / (2 * a + spacing));
        }

        /* Weaker in big families, because the nudges compound outward */
        const resStrength = orbitals.length <= 4 ? 0.6 : 0.3;
        for (let i = 1; i < orbitals.length; i++) {
          if (galaxyData.bodies[orbitals[i].id]?.orbital?.a != null) continue;
          const inner = orbitals[i - 1].orbital.a;
          const outer = orbitals[i].orbital.a;
          const ratio = Math.pow(outer / inner, 1.5);
          const resRng = createRng(hashString(orbitals[i].id) + 314);
          const nudged = nudgeToResonance(ratio, resRng, resStrength);
          if (nudged === ratio) continue;
          const maxA = minR + (i + 0.5) * spacing * 1.5;
          const newA = Math.min(inner * Math.pow(nudged, 2 / 3), maxA);
          orbitals[i].orbital.a = newA;
          if (galaxyData.bodies[orbitals[i].id]?.orbital?.e == null)
            orbitals[i].orbital.e = Math.min(orbitals[i].orbital.e,
              spacing / (2 * newA + spacing));
        }

        /* Must run after the nudges above settle the radii */
        let outerStation = null, outerA = -Infinity;
        for (const o of orbitals) {
          if (galaxyData.bodies[o.id]?.type !== 'station') continue;
          if (o.orbital.a > outerA) { outerA = o.orbital.a; outerStation = o.id; }
        }
        if (outerStation) preferStation.set(parentId, outerStation);

        if (depth >= 2) {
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

    placeRealOrbits(childrenOf);

    const starFamilies = new Map();
    for (const [id, meta] of bodyMeta) {
      if (bodies[id].type !== 'star') continue;
      const rootId = meta.starRootId;
      if (!starFamilies.has(rootId)) {
        // Breadth-first JSON order sets pool priority, even for stars past the render depth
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
    // Ship spawning depends on JSON order and needs unpositioned bodies too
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
    paintedPlain = 0;
    hitboxes.forEach(hb => { if (hb.parent) hb.removeFromParent(); });
    hitboxes.length = 0;

    resolveHierarchy();
    if (!renderer) { notifyDataChanged(); return; }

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

    if (starIds.length > 0 && starAtlasMat && starAtlasData) {
      starMarkers = new THREE.InstancedMesh(starGeo, starAtlasMat, starIds.length);
      starMarkers.raycast = raycastFullSize;
      starMarkers.renderOrder = 5;
      /* Culling uses cached bounds, which go stale as the instances move */
      starMarkers.frustumCulled = false;

      const layers = new Float32Array(starIds.length);
      const crossfades = new Float32Array(starIds.length);

      for (let i = 0; i < starIds.length; i++) {
        const id = starIds[i];
        const body = galaxyData.bodies[id];
        const meta = bodyMeta.get(id);
        const mkParams = parseMK(body.spectralClass, body.visual?.size);
        meta.mkRadius = mkParams.radius;
        meta.revealRadius = Math.max(MARKER_RADIUS * meta.instanceScale * mkParams.radius, mkParams.isPulsar ? PULSAR_VISUAL_RADIUS : 0);
        meta.revealBand = mkParams.isPulsar ? mapFilter.PULSAR_REVEAL : mapFilter.STAR_REVEAL;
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
      starFadeAttr = new THREE.InstancedBufferAttribute(new Float32Array(starIds.length), 1);
      starMarkers.geometry.setAttribute('aLayer', layerAttr);
      starMarkers.geometry.setAttribute('aCrossfade', crossfadeAttr);
      starMarkers.geometry.setAttribute('aDetailFade', starFadeAttr);

      starMarkers.instanceMatrix.needsUpdate = true;
      if (starMarkers.instanceColor) starMarkers.instanceColor.needsUpdate = true;
      markerScene.add(starMarkers);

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
          mat.forceSinglePass = true;
          const mesh = new THREE.Mesh(pulsarTorusGeoFar, mat);
          mesh.rotation.x = Math.PI / 2;
          mesh.visible = false;
          mesh.renderOrder = 4;
          markerScene.add(mesh);
          pulsarFarTori.push({ id, mesh, mat, pIntensity });
        }
      }
    } else if (starIds.length > 0) {
      sphereIds = starIds.concat(sphereIds);
      starIds = [];
    }

    if (sphereIds.length > 0) {
      sphereMarkers = new THREE.InstancedMesh(markerSphereGeo, markerMat, sphereIds.length);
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
      sphereMarkers.geometry.setAttribute('aDetailFade', sphereFadeAttr);
      sphereMarkers.instanceMatrix.needsUpdate = true;
      if (sphereMarkers.instanceColor) sphereMarkers.instanceColor.needsUpdate = true;
      markerScene.add(sphereMarkers);
    }

    if (planetIds.length > 0 && planetAtlasMat && planetAtlasData) {
      planetMarkers = new THREE.InstancedMesh(sphereGeo, planetAtlasMat, planetIds.length);
      planetMarkers.raycast = raycastFullSize;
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
        pLightDirs[i * 3] = 1; pLightDirs[i * 3 + 1] = 0.3; pLightDirs[i * 3 + 2] = 0;
        pChurns[i] = planetAtlasData.churnMap?.get(id) ?? 0;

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
        const spin = hasLandmarks(pcache) ? detailSpin(pcache) : { axis: spinAxis, speed: spinSpeed, autoTilt: tiltRad * 180 / Math.PI, autoSpeed: autoSpinSpeed };
        planetSpins.push(spin);
        /* Shown by the editor */
        meta.computedAxialTilt = +spin.autoTilt.toFixed(1);
        meta.computedSpinSpeed = +spin.autoSpeed.toFixed(3);
      }

      /* [layer, crossfade, churn, detail fade], packed because WebGPU guarantees only 8 vertex buffers */
      const packedInfo = new Float32Array(planetIds.length * 4);
      for (let i = 0; i < planetIds.length; i++) {
        packedInfo[i * 4]     = pLayers[i];
        packedInfo[i * 4 + 1] = pCrossfades[i];
        packedInfo[i * 4 + 2] = pChurns[i];
        packedInfo[i * 4 + 3] = 0;
      }
      planetPackedAttr = new THREE.InstancedBufferAttribute(packedInfo, 4);
      planetLightDirAttr = new THREE.InstancedBufferAttribute(pLightDirs, 3);
      planetMarkers.geometry.setAttribute('aPackedInfo', planetPackedAttr);
      planetMarkers.geometry.setAttribute('aLightDir', planetLightDirAttr);

      planetMarkers.instanceMatrix.needsUpdate = true;
      if (planetMarkers.instanceColor) planetMarkers.instanceColor.needsUpdate = true;
      markerScene.add(planetMarkers);
    } else if (planetIds.length > 0) {
      sphereIds = sphereIds.concat(planetIds);
      planetIds = [];
    }

    if (cubeIds.length > 0) {
      cubeMarkers = new THREE.InstancedMesh(cubeGeo, markerMat, cubeIds.length);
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
      cubeMarkers.geometry.setAttribute('aDetailFade', cubeFadeAttr);
      cubeMarkers.instanceMatrix.needsUpdate = true;
      if (cubeMarkers.instanceColor) cubeMarkers.instanceColor.needsUpdate = true;
      markerScene.add(cubeMarkers);
    }

    for (const lm of LANDMARKS) {
      const body = galaxyData.bodies[lm.bodyId];
      if (!body || !body.position) continue;
      const mesh = new THREE.Mesh(hitboxGeo, hitboxMat);
      mesh.position.set(body.position.x, body.position.y || 0, body.position.z);
      mesh.scale.setScalar(lm.radius);
      mesh.userData = { landmarkId: lm.bodyId };
      hitboxes.push(mesh);
    }

    for (const [, ol] of orbitLines) { markerScene.remove(ol.line); ol.mat.dispose(); }
    orbitLines.clear();
    if (!orbitGeo) {
      /* position.x is the curve parameter; the last vertex repeats the first, since WebGPU has no line loop */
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

    if (laneMesh) {
      markerScene.remove(laneMesh);
      laneMesh.geometry.dispose();
      laneMesh.material.dispose();
      laneMesh = null;
    }
    hyperlaneLines.length = 0;
    for (const [, hl] of Object.entries(galaxyData.hyperlanes)) {
      if (!bodyMeta.has(hl.fromId) || !bodyMeta.has(hl.toId)) continue;
      hyperlaneLines.push({ fromId: hl.fromId, toId: hl.toId, fade: 0, targetFade: 1 });
    }
    if (hyperlaneLines.length > 0) {
      const geo = new LineSegmentsGeometry();
      geo.setPositions(new Float32Array(hyperlaneLines.length * 6));
      geo.setAttribute('aFade', new THREE.InstancedBufferAttribute(new Float32Array(hyperlaneLines.length), 1));
      laneMesh = new LineSegments2(geo, makeLaneMaterial());
      laneMesh.renderOrder = 6;
      laneMesh.frustumCulled = false;
      markerScene.add(laneMesh);
    }

    labelAssignFrame = LABEL_REASSIGN_EVERY;
    /* A slot repaints only when its body changes, so clear them for renames and the like */
    for (const entry of labelPool) entry.bodyId = null;
    labelsDirty = true;

    /* A deleted star left in the cache crashes the render loop */
    if (starDetail) starDetail.invalidateCaches();
    if (stationDetail) {
      stationDetail.invalidateCaches();
      stationDetailActiveIds = new Map();
      stationsDirty = true;
    }

    if (trackedOrbitId) showOrbitsForBody(trackedOrbitId);
    notifyDataChanged();
  }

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

  function reassignLabels() {
    if (museActive) {
      for (const entry of labelPool) entry.css2d.visible = false;
      return;
    }

    const camPos = camera.position;
    const scored = [];

    for (const id of allPositionedIds) {
      const body = galaxyData.bodies[id];
      if (!body || mapFilter.alpha(id) <= 0) continue;

      const wp = bodyWorldPos.get(id);
      if (!wp) continue;
      const dx = camPos.x - wp.x, dy = camPos.y - wp.y, dz = camPos.z - wp.z;
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);

      if (body.tags?.includes('landmark') && id !== selectedId && id !== hoveredId) {
        if (dist < (id === 'smbh' ? 100 : 60)) continue;
      }
      const tier = getLabelTier(id);
      const depth = bodyMeta.get(id)?.depth || 0;
      const fadeFar = LABEL_FADE[Math.min(depth, 2)][1];

      if (tier === 2 && dist > fadeFar) continue;

      scored.push({ id, dist, tier });
    }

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
          /* Some stations carry it only under stats */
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

  function updatePool(rotationTime, bhNdcX, bhNdcY, bhScreenR) {
    const camPos = camera.position;
    const plain = mapFilter.plain();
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
        const dark = mixHex(darkenHex(entry.factionColor, 0.55), '#000000', plain);
        el.style.textShadow = '0 0 10px ' + dark + ', 0 0 20px ' + dark;
        el.classList.add('selected');
        el.classList.remove('label-landmark');
        opacity = 1;
      } else {
        el.style.color = mixHex(entry.labelColor, PLAIN_LABEL, plain);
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

      if (bhScreenR > 0) {
        _proj.set(wp.x, wp.y, wp.z).project(camera);
        const d = Math.hypot(_proj.x - bhNdcX, _proj.y - bhNdcY);
        opacity *= smoothstep(bhScreenR * 0.5, bhScreenR, d);
      }

      el.style.opacity = String(opacity * mapFilter.alpha(entry.bodyId));
    }
  }

  /* Kept for idle frames, which only refresh the labels */
  let cachedBhNdcX = 0, cachedBhNdcY = 0, cachedBhScreenR = 0;

  function update(delta, rotationTime, lodFactor, worldDirty, trackedId, cinemaMode, camPos) {
    lastRotationTime = rotationTime;
    const hasStars = starMarkers && starIds.length > 0;
    const hasSpheres = sphereMarkers && sphereIds.length > 0;
    const hasCubes = cubeMarkers && cubeIds.length > 0;
    const hasPlanets = planetMarkers && planetIds.length > 0;

    if (!hasStars && !hasSpheres && !hasCubes) return;

    const rev = mapFilter.step();
    const filterMoved = rev !== filterRev;
    if (filterMoved) {
      filterRev = rev;
      labelAssignFrame = LABEL_REASSIGN_EVERY;
      needsLabelRender = true;
    }

    const photoMode = document.body.classList.contains('screenshot-active');
    if (!worldDirty && !stationsDirty && !filterMoved && photoMode === wasPhotoMode) {
      if (labelsDirty) {
        labelsDirty = false;
        needsLabelRender = true;
        reassignLabels();
        updatePool(rotationTime, cachedBhNdcX, cachedBhNdcY, cachedBhScreenR);
      }
      return;
    }
    stationsDirty = false;
    const plain = mapFilter.plain();
    if (plain !== paintedPlain) paintMarkers(plain);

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

    if (hasStars) {
      /* Detail updates first, so the markers get matching dither fades */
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
        /* Written every frame, or a faded-out marker ghosts for one */
        if (fade >= 1) {
          _dummy.scale.setScalar(0); _dummy.updateMatrix();
          starMarkers.setMatrixAt(i, _dummy.matrix); continue;
        }
        const meta = bodyMeta.get(id);
        const wp = bodyWorldPos.get(id);
        const dx = viewPos.x - wp.x, dy = viewPos.y - wp.y, dz = viewPos.z - wp.z;
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-6;
        _dummy.position.set(wp.x, wp.y, wp.z);
        _dummy.scale.setScalar(meta.instanceScale * (meta.mkRadius || 1)
          * mapFilter.reveal(id, meta.revealRadius / dist, meta.revealBand));
        _dummy.updateMatrix();
        starMarkers.setMatrixAt(i, _dummy.matrix);
        const appSize = MARKER_RADIUS * meta.instanceScale * (meta.mkRadius || 1) / dist;
        /* A filtered-out body has no faction marker, so whatever shows of it is surface */
        const cf = Math.max(smoothstep(STAR_CF_LOW, STAR_CF_HIGH, appSize), plain, 1 - mapFilter.alpha(id));
        if (crossfadeAttr.array[i] !== cf) {
          crossfadeAttr.array[i] = cf;
          cfDirty = true;
        }
      }
      starMarkers.instanceMatrix.needsUpdate = true;
      if (cfDirty) crossfadeAttr.needsUpdate = true;
      if (fadeDirty) starFadeAttr.needsUpdate = true;
    }

    torusVertUTime.value = rotationTime;
    torusFragUTime.value = rotationTime;
    if (pulsarFarTori.length > 0) {
      for (const pt of pulsarFarTori) {
        const wp = bodyWorldPos.get(pt.id);
        if (!wp) { pt.mesh.visible = false; continue; }
        const ptFade = detailActiveIds.has(pt.id) ? (starDetail?.fades.get(pt.id) ?? 1) : 0;
        if (ptFade >= 1) { pt.mesh.visible = false; continue; }
        pt.mesh.position.set(wp.x, wp.y, wp.z);
        /* Sums to a constant with the 2.0 × fade in star-detail.js, whose wobble this mirrors too */
        pt.pIntensity.value = 2.0 * (1 - ptFade);
        const wobble = Math.sin(rotationTime * 0.25) * 0.08;
        pt.mesh.rotation.set(Math.PI / 2, wobble, 0);
        /* The geometry is at world size, so only the filter scales it */
        const { revealRadius, revealBand } = bodyMeta.get(pt.id);
        const size = mapFilter.reveal(pt.id, revealRadius / camera.position.distanceTo(pt.mesh.position), revealBand);
        pt.mesh.scale.setScalar(size);
        pt.mesh.visible = size > 0;
      }
    }

    if (stationDetail) {
      stationDetailActiveIds = stationDetail.update(
        trackedId || null, camera.position, bodyWorldPos, galaxyData,
        rotationTime, bodyMeta, cinemaMode, camera
      );
      revealDetails(stationDetail.container);
    }
    /* Only the detail model zeroes a marker; under the far LOD it keeps full size, so clicks land */
    const hasStationFades = stationDetailActiveIds.size > 0;
    const stationDetailFades = stationDetail?.detailFades;

    if (hasSpheres) {
      _dummy.quaternion.identity();
      if (!hasStationFades && !hadStationSphereFades) {
        for (let i = 0; i < sphereIds.length; i++) {
          const wp = bodyWorldPos.get(sphereIds[i]);
          _dummy.position.set(wp.x, wp.y, wp.z);
          _dummy.scale.setScalar(bodyMeta.get(sphereIds[i]).instanceScale * markerReveal(sphereIds[i], wp, MARKER_RADIUS));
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
          _dummy.scale.setScalar(bodyMeta.get(id).instanceScale * markerReveal(id, wp, MARKER_RADIUS));
          _dummy.updateMatrix();
          sphereMarkers.setMatrixAt(i, _dummy.matrix);
        }
        if (sFadeDirty) sphereFadeAttr.needsUpdate = true;
        hadStationSphereFades = hasStationFades;
      }
      sphereMarkers.instanceMatrix.needsUpdate = true;
    }

    planetAtlasUTime.value = rotationTime;
    if (hasPlanets) {
      const viewPos = camera.position;

      if (planetDetail) {
        planetDetailActiveIds = planetDetail.update(
          trackedId || null, viewPos, bodyWorldPos, galaxyData,
          rotationTime, bodyMeta, cinemaMode
        );
        revealDetails(planetDetail.container);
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
        const dx = viewPos.x - wp.x, dy = viewPos.y - wp.y, dz = viewPos.z - wp.z;
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-6;
        const visualRadius = MARKER_RADIUS * meta.instanceScale * (meta.planetRadius || 1);
        const appSize = visualRadius / dist;
        /* Grows to the detail shell's size, so the silhouettes match while dithering */
        _dummy.scale.setScalar(meta.instanceScale * (meta.planetRadius || 1)
          * (1 + (DETAIL_ATLAS_RATIO - 1) * fadeW) * mapFilter.reveal(id, appSize, mapFilter.BODY_REVEAL));
        const spin = planetSpins[i];
        if (spin) _dummy.quaternion.setFromAxisAngle(spin.axis, spin.speed * rotationTime);
        else _dummy.quaternion.identity();
        _dummy.updateMatrix();
        planetMarkers.setMatrixAt(i, _dummy.matrix);

        /* The detail LOD's size-normalized distance, so giants get their octaves in time */
        const lodDist = dist * (LOD_REF_RADIUS / visualRadius);
        if (appSize > PLANET_SIZE_RELEASE && lodDist < minPlanetDist) minPlanetDist = lodDist;
        const cf = Math.max(smoothstep(PLANET_CF_LOW, PLANET_CF_HIGH, appSize), plain, 1 - mapFilter.alpha(id));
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
            /* In instance-local space, because the atlas shader lights the unrotated normal */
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

      planetAtlasQuality.value = 1 - smoothstep(27, 147, minPlanetDist);
    }

    if (hasCubes) {
      if (!hasStationFades && !hadStationCubeFades) {
        for (let i = 0; i < cubeIds.length; i++) {
          const wp = bodyWorldPos.get(cubeIds[i]);
          _dummy.position.set(wp.x, wp.y, wp.z);
          _dummy.scale.setScalar(bodyMeta.get(cubeIds[i]).instanceScale * markerReveal(cubeIds[i], wp, CUBE_REACH));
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
          _dummy.scale.setScalar(bodyMeta.get(id).instanceScale * markerReveal(id, wp, CUBE_REACH));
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

    /* In no scene, so nothing else updates their matrices */
    for (const hb of hitboxes) {
      const wp = bodyWorldPos.get(hb.userData.landmarkId);
      if (!wp) continue;
      hb.position.set(wp.x, wp.y, wp.z);
      hb.updateMatrixWorld(true);
    }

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
      const highlighted = id === trackedOrbitId || id === selectedId;
      ol.pTracked.value = highlighted ? 1.0 : 0.0;
      ol.pAttenuate.value = highlighted ? ORBIT_ATTENUATE * 0.5 : ORBIT_ATTENUATE;
      ol.pLucency.value = (highlighted ? ORBIT_LUCENCY * 2.0 : ORBIT_LUCENCY) * mapFilter.alpha(id);
    }

    const runOcclusion = (++hlThrottle % 4) === 0;
    const laneFadeK = 1 - Math.exp(-delta * 6);
    const laneEnds = laneMesh?.geometry.attributes.instanceStart.data;
    const laneFades = laneMesh?.geometry.attributes.aFade;
    let lanesDrawn = 0;
    for (const hl of hyperlaneLines) {
      if (photoMode || museActive) { hl.fade = 0; continue; }
      const fromId = preferStation.get(hl.fromId) || hl.fromId;
      const toId = preferStation.get(hl.toId) || hl.toId;
      const from = bodyWorldPos.get(fromId);
      const to = bodyWorldPos.get(toId);
      if (!from || !to) { hl.fade = 0; continue; }

      /* Only the resolved endpoints are exempt, so a lane fades where it crosses its root star */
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
      if (camPos) {
        const dCam = pointSegDist(camPos, from, to);
        if (dCam < 25) hl.targetFade = Math.min(hl.targetFade, Math.max(0, (dCam - 8) / 17));
      }

      hl.fade += (hl.targetFade - hl.fade) * laneFadeK;
      if (Math.abs(hl.targetFade - hl.fade) < 0.02) hl.fade = hl.targetFade;
      if (hl.fade <= 0.02) continue;
      const arr = laneEnds.array, o = lanesDrawn * 6;
      arr[o] = from.x; arr[o + 1] = from.y; arr[o + 2] = from.z;
      arr[o + 3] = to.x; arr[o + 4] = to.y; arr[o + 5] = to.z;
      laneFades.array[lanesDrawn++] = hl.fade;
    }
    if (laneMesh) {
      laneMesh.visible = lanesDrawn > 0;
      laneMesh.geometry.instanceCount = lanesDrawn;
      uploadFirst(laneEnds, lanesDrawn * 6);
      uploadFirst(laneFades, lanesDrawn);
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

    cachedBhNdcX = 0; cachedBhNdcY = 0; cachedBhScreenR = 0;
    if (lodFactor > 0) {
      _proj.set(0, 0, 0).project(camera);
      cachedBhNdcX = _proj.x; cachedBhNdcY = _proj.y;
      _proj.setFromMatrixColumn(camera.matrixWorld, 0).normalize().multiplyScalar(60);
      _proj.project(camera);
      cachedBhScreenR = Math.hypot(_proj.x - cachedBhNdcX, _proj.y - cachedBhNdcY);
    }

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

    if (++labelAssignFrame >= LABEL_REASSIGN_EVERY) {
      labelAssignFrame = 0;
      reassignLabels();
    }
    labelsDirty = false;
    updatePool(rotationTime, cachedBhNdcX, cachedBhNdcY, cachedBhScreenR);
  }

  /* Roots skip galactic rotation, since the 2D map can't turn its lightmap. Reuses out's entries. */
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

  /* A closed loop of [x, z] pairs relative to the parent */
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

  function handleClick(event, mode) {
    _mouse.set(
      (event.clientX / window.innerWidth) * 2 - 1,
      -(event.clientY / window.innerHeight) * 2 + 1
    );
    raycaster.setFromCamera(_mouse, camera);

    if (sphereMarkers) sphereMarkers.computeBoundingSphere();
    if (cubeMarkers) cubeMarkers.computeBoundingSphere();

    if (mode === 'select' || mode === 'track' || !mode) {
      const allHits = [];
      /* Tracking preloads detail meshes at zero fade; the markers take those clicks */
      const isDrawn = (fades, id) => fades.get(id) > 0.01;
      if (detailActiveIds.size > 0 && starDetail) {
        for (const child of starDetail.container.children) {
          if (!child.visible || !isDrawn(starDetail.fades, child.userData.bodyId)) continue;
          for (const h of raycaster.intersectObject(child, true))
            allHits.push({ distance: h.distance, bodyId: child.userData.bodyId });
        }
      }
      if (planetDetailActiveIds.size > 0 && planetDetail) {
        for (const child of planetDetail.container.children) {
          if (!child.visible || !isDrawn(planetDetailActiveIds, child.userData.bodyId)) continue;
          for (const h of raycaster.intersectObject(child, true))
            allHits.push({ distance: h.distance, bodyId: child.userData.bodyId });
        }
      }
      if (stationDetailActiveIds.size > 0 && stationDetail) {
        for (const child of stationDetail.container.children) {
          if (!child.visible || !isDrawn(stationDetail.detailFades, child.userData.bodyId)) continue;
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

      if (hitboxes.length > 0) {
        /* Only from far away, because a hitbox around the camera takes every click */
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
    /* Far-LOD thresholds depend on the drawing buffer's height */
    stationsDirty = true;
  }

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

  /* Takes the whole subtree, and returns everything removed so one undo can restore it */
  function removeBody(id) {
    const doomed = new Set([id]);
    const queue = [id];
    while (queue.length > 0) {
      const parentId = queue.shift();
      for (const [cid, body] of Object.entries(galaxyData.bodies)) {
        if (body.parentId === parentId && !doomed.has(cid)) { doomed.add(cid); queue.push(cid); }
      }
    }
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

  await loadData();

  if (renderer) try {
    starAtlasMat = new NodeMaterial();
    starAtlasMat.positionNode = starAtlasVertFn();
    starAtlasMat.fragmentNode = starAtlasFragFn();
    starAtlasData = await bakeStarAtlas(renderer, galaxyData.bodies);
    starUAtlas.value = starAtlasData.atlas;
    starDetail = await createStarDetail(renderer);
    markerScene.add(starDetail.container);
    pulsarTorusGeoFar = new THREE.TorusGeometry(4, 3.95, 16, 32);
  } catch (e) {
    console.warn('Star atlas bake failed, falling back to basic material:', e);
  }

  if (renderer) try {
    planetAtlasMat = new NodeMaterial();
    planetAtlasMat.positionNode = planetAtlasVertFn();
    planetAtlasMat.fragmentNode = planetAtlasFragFn();
    planetAtlasData = await bakePlanetAtlas(renderer, galaxyData.bodies);
    if (planetAtlasData.atlas) {
      planetUAtlas.value = planetAtlasData.atlas;
    }
    enableLivePlanetAtlas();
    planetDetail = await createPlanetDetail(renderer, id => addRivers([id]));
    if (planetAtlasData.paramsCache) planetDetail.setParamsCache(planetAtlasData.paramsCache);
    markerScene.add(planetDetail.container);
  } catch (e) {
    console.warn('Planet atlas bake failed, falling back to basic material:', e);
  }

  if (renderer) try {
    stationDetail = await createStationDetail(renderer, galaxyData.bodies, () => {
      stationsDirty = true;
    });
    markerScene.add(stationDetail.container);
  } catch (e) {
    console.warn('Station detail init failed, falling back to basic markers:', e);
  }

  if (renderer) {
    initLabelPool();
    initZoneLabels();
  }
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
    startRivers,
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
    /* A star whose detail mesh is active, or null */
    getFocusedSystemId: () => { const it = detailActiveIds.values().next(); return it.done ? null : it.value; },
    showOrbitsForBody,
    hideOrbits,
    get needsLabelRender() { return needsLabelRender; },
    set needsLabelRender(v) { needsLabelRender = v; },
    labelRenderer,
    markerScene,
    async warmUpShaders(renderer, camera, target) {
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
      /* One visible orbit line compiles the pipeline they all share */
      const firstOrbit = orbitLines.values().next().value;
      if (firstOrbit && !firstOrbit.line.visible) { firstOrbit.line.visible = true; targets.push(firstOrbit.line); }
      for (const pt of pulsarFarTori) {
        if (!pt.mesh.visible) { pt.mesh.visible = true; targets.push(pt.mesh); }
      }
      try {
        renderer.setRenderTarget(target);
        const compiled = renderer.compileAsync(markerScene, camera);
        renderer.setRenderTarget(null);
        await compiled;
        /* compileAsync can miss pipelines; a real draw forces the rest */
        renderer.setRenderTarget(target);
        renderer.render(markerScene, camera);
        renderer.setRenderTarget(null);
      } finally {
        for (const t of targets) t.visible = false;
      }
    }
  };
}
