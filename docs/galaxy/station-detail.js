import * as THREE from 'three';
import { lights } from 'three/tsl';
import { createRng, hashString } from './rng.js';
import { parseMK } from './star-params.js';
import { deserialize, resolve, SCHEMA_VERSION } from './foundry/station-tree.js';
import { flatten, isPanelPart } from './foundry/station-flatten.js';
import * as cholyokeHooks from './foundry/designs/cholyoke-station.hooks.js';
import * as pugiotHooks from './foundry/designs/pugiot-station.hooks.js';
import {
  getStationMaterial, setStationTime, writeStationSlot, disposeStationMaterial,
} from './foundry/station-material.js';
import {
  buildLodGeometry, createLodMesh, writeLodInstance, commitLodInstances, disposeStationLodMaterial, lodUniforms,
  mergePanels, poseParts,
} from './foundry/station-lod.js';
import { createBeamGeometry, createBeamMesh, setBeamTime, disposeBeamMaterial } from './foundry/tractor-beam.js';

const MARKER_RADIUS = 2.5;
const POOL_SIZE = 4;

/* Apparent-size bands (visualRadius/dist, radians) matching planet-detail hysteresis. */
export const SIZE_FULL = 0.0267;
export const SIZE_ACTIVATE = 0.0222;
export const SIZE_RELEASE = 0.0178;
/* Marker radius in drawing-buffer px where the far LOD dithers in over the sphere marker. */
export const LOD_PX_HIDE = 2.5;
export const LOD_PX_FULL = 3.5;

/* Model bounding radius sits just above the sphere marker so slender spines read clearly at system zoom. */
const STATION_SCALE_MUL = 1.15;
const DEFAULT_ROLL_SPEED = 0.05;
/* Local neighborhood cap prevents distant supergiants across the galaxy from outranking nearby suns. */
const SUN_MAX_RANGE_SQ = 120 * 120;

const Y_AXIS = new THREE.Vector3(0, 1, 0);
const AXIS_V = {
  x: new THREE.Vector3(1, 0, 0),
  y: new THREE.Vector3(0, 1, 0),
  z: new THREE.Vector3(0, 0, 1),
};
const KEY_BASE_COLOR = new THREE.Color(0xfff4e6);

const designHooks = new Map([
  ['cholyoke-station', {
    mountPetal: cholyokeHooks.mountPetal,
    trackSun: (group, sunDirWorld, rollingHull, dt) => {
      cholyokeHooks.pivotStation(group, group.quaternion, sunDirWorld, dt);
      cholyokeHooks.trackSun(rollingHull, sunDirWorld, dt);
    },
    pivot: cholyokeHooks.pivotStation,
  }],
  ['pugiot-station', pugiotHooks],
]);
export function registerStationHooks(designId, hooks) {
  if (designId && hooks) designHooks.set(designId, hooks);
}

function isGasNGripe(id, body) {
  return id.startsWith('gas-n-gripe') && body?.type === 'station';
}

function stationMarkerRadius(id, body, meta) {
  if (!meta) return MARKER_RADIUS * 0.24;
  return isGasNGripe(id, body) ? meta.instanceScale * 0.75 : MARKER_RADIUS * meta.instanceScale;
}

function stationGroupScale(markerR, body, design) {
  return markerR * STATION_SCALE_MUL * Math.max(body.visual?.stationScale ?? 1, 0.01) / design.boundingRadius;
}

/* Holds the far LOD's petals, spinners, and panels in the detail model's pose. Petals start aimed up the spine. */
function createLodRig(designId, groups) {
  if (!groups.length) return null;
  const hooks = designHooks.get(designId);
  const rig = {
    hull: new THREE.Object3D(), group: new THREE.Object3D(), petals: new Map(), spinners: new Map(),
    panels: new Set(), hooks, aim: { sun: new THREE.Vector3(0, 1, 0) }, base: groups[0], time: 0, trackTime: null, signature: NaN,
  };
  for (const g of groups.slice(1)) {
    if (g.spin.speed !== 0) rig.spinners.set(g, new THREE.Matrix4());
    if (hooks?.posePanel && isPanelPart(g)) rig.panels.add(g);
    if (g.spin.track !== 'sun' || !hooks?.mountPetal || !hooks.trackSun) continue;
    const petal = new THREE.Object3D();
    new THREE.Matrix4().fromArray(g.matrix).decompose(petal.position, petal.quaternion, petal.scale);
    hooks.mountPetal(rig.hull, petal, g.matrix);
    rig.petals.set(g, petal);
  }
  if (rig.petals.size > 0) hooks.trackSun(rig.group, Y_AXIS, rig.hull, -1);
  return rig.petals.size + rig.spinners.size + rig.panels.size > 0 ? rig : null;
}

const _spinMat = new THREE.Matrix4();
const _rigMat = new THREE.Matrix4();
const _panelMat = new THREE.Matrix4();

function spunMatrix(out, g, time) {
  return out.fromArray(g.matrix).multiply(_spinMat.makeRotationAxis(AXIS_V[g.spin.axis] || AXIS_V.y, g.spin.speed * time));
}

/* A part's matrix in the first group's frame, or null when it never moves. The caller must not keep it. */
function rigMatrix(rig, g) {
  const spinner = rig?.spinners.get(g);
  if (spinner) {
    // The LOD instance carries the first group's spin, which the detail model's other groups don't inherit.
    spunMatrix(spinner, rig.base, rig.time).invert();
    return spinner.multiply(spunMatrix(_rigMat, g, rig.time));
  }
  if (rig?.panels.has(g)) {
    return spunMatrix(_rigMat, rig.base, rig.time).invert().multiply(rig.hooks.posePanel(_panelMat, g, rig.aim, rig.time));
  }
  const petal = rig?.petals.get(g);
  if (!petal) return null;
  petal.updateMatrix();
  return petal.matrix;
}

function computeDesignRadius(groups) {
  const m = new THREE.Matrix4();
  const v = new THREE.Vector3();
  let maxSq = 0;
  for (const g of groups) {
    m.fromArray(g.matrix);
    const pos = g.geometry.getAttribute('position');
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(m);
      const dSq = v.lengthSq();
      if (dSq > maxSq) maxSq = dSq;
    }
  }
  return Math.max(Math.sqrt(maxSq), 0.5);
}

export async function createStationDetail(renderer, initialBodies = null, onAsyncReady = null) {
  const container = new THREE.Group();

  /* Star-tinted key, cool counter-fill for dark-side relief, and an ambient floor. */
  const keyLight = new THREE.DirectionalLight(0xfff4e6, 2.0);
  keyLight.position.set(60, 25, 80);
  const fillLight = new THREE.DirectionalLight(0x8fa2cc, 0.45);
  fillLight.position.set(-60, 20, -80);
  const ambLight = new THREE.AmbientLight(0xd8dce8, 0.45);
  container.add(keyLight, keyLight.target, fillLight, fillLight.target, ambLight);

  const hullMat = getStationMaterial(lights([keyLight, fillLight, ambLight]));
  lodUniforms.uAmbient.value.set(ambLight.color.r, ambLight.color.g, ambLight.color.b).multiplyScalar(ambLight.intensity);
  lodUniforms.uFill.value.set(fillLight.color.r, fillLight.color.g, fillLight.color.b).multiplyScalar(fillLight.intensity);
  lodUniforms.uKeyGain.value = keyLight.intensity;

  /* Minimal flattened box shares the exact 5-buffer layout so warmUpShaders compiles the real PSO. */
  const warmFlatten = flatten({
    schemaVersion: SCHEMA_VERSION,
    nodes: { root: { primitive: 'box', role: 'hull', parentId: null, params: { w: 0.1, h: 0.1, d: 0.1 } } },
  }, { slotId: 0 });
  const warmGeo = warmFlatten.groups[0].geometry;
  const warmMesh = new THREE.Mesh(warmGeo, hullMat);
  warmMesh.userData.stationSlot = 0;
  warmMesh.userData.stationFade = 1;
  warmMesh.scale.setScalar(0);
  warmMesh.frustumCulled = false;
  warmMesh.visible = false;
  warmMesh.raycast = () => {};
  container.add(warmMesh);

  const warmLodGeo = buildLodGeometry(warmFlatten.groups).geometry;
  const warmLodMesh = createLodMesh(warmLodGeo, 1);
  warmLodGeo.dispose();
  warmLodMesh.count = 1;
  warmLodMesh.setMatrixAt(0, new THREE.Matrix4().makeScale(0, 0, 0));
  warmLodMesh.geometry.getAttribute('aLodSun').setW(0, 1);
  warmLodMesh.visible = false;
  container.add(warmLodMesh);

  const warmBeamMesh = createBeamMesh(createBeamGeometry([[0, 0, 0]], { radius: 1, flare: 1, height: 1, lift: 0, spark: 1 }));
  warmBeamMesh.scale.setScalar(0);
  warmBeamMesh.frustumCulled = false;
  warmBeamMesh.visible = false;
  container.add(warmBeamMesh);

  const hitboxGeo = new THREE.SphereGeometry(1, 8, 6);
  const hitboxMat = new THREE.MeshBasicMaterial({ visible: false, depthWrite: false });

  const pool = [];
  for (let i = 0; i < POOL_SIZE; i++) {
    const group = new THREE.Group();
    group.visible = false;
    group.renderOrder = 5;

    const holder = new THREE.Group();
    const hitbox = new THREE.Mesh(hitboxGeo, hitboxMat);
    group.add(holder, hitbox);
    container.add(group);

    pool.push({
      slotIndex: i,
      group,
      holder,
      hitbox,
      bodyId: null,
      designId: null,
      mountedDesignId: null,
      design: null,
      meshes: [],
      spinParts: [],
      fallbackAxis: new THREE.Vector3(0, 1, 0),
      rollSpeed: DEFAULT_ROLL_SPEED,
      sunDirWorld: new THREE.Vector3(0, 0.3, 1).normalize(),
      sunStarId: null,
      aim: { sun: new THREE.Vector3(0, 1, 0) },
      trackTime: null,
      fade: 0,
    });
  }

  const designCache = new Map();
  const loadingDesigns = new Map();
  const failedDesigns = new Set();
  let disposed = false;

  async function loadDesign(designId) {
    if (disposed) return null;
    if (designCache.has(designId)) return designCache.get(designId);
    if (failedDesigns.has(designId)) return null;
    if (loadingDesigns.has(designId)) return loadingDesigns.get(designId);

    const promise = (async () => {
      try {
        const url = new URL('./foundry/designs/' + encodeURIComponent(designId) + '.design.json', import.meta.url);
        const resp = await fetch(url);
        if (!resp.ok) throw new Error('HTTP ' + resp.status + ' ' + resp.statusText);
        const raw = await resp.json();
        if (disposed) return null;
        const tree = deserialize(raw);
        const { groups, warnings } = flatten(tree, { slotId: 0 });
        if (groups.length === 0) throw new Error('Design has no visible geometry');
        for (const w of warnings) console.warn('[foundry:' + designId + ']', w);
        const boundingRadius = computeDesignRadius(groups);
        const buckets = groups.filter((g) => !isPanelPart(g)).map((g) => {
          const pos = new THREE.Vector3();
          const quat = new THREE.Quaternion();
          const scale = new THREE.Vector3();
          new THREE.Matrix4().fromArray(g.matrix).decompose(pos, quat, scale);
          return { geometry: g.geometry, spin: g.spin, matrix: g.matrix, pos, quat, scale };
        });
        const rootParams = resolve(tree, 'root');
        const lodFlat = flatten(tree, { slotId: 0, lod: true, lodRadius: boundingRadius });
        const lodRig = createLodRig(designId, lodFlat.groups);
        const lod = buildLodGeometry(lodFlat.groups, {
          rootParams, pose: (g) => rigMatrix(lodRig, g)?.clone(),
        });
        for (const g of lodFlat.groups) g.geometry.dispose();
        const beams = designHooks.get(designId)?.beams;
        const entry = {
          id: designId,
          tree,
          rootParams,
          buckets,
          panels: mergePanels(groups.filter(isPanelPart), boundingRadius),
          boundingRadius,
          lodGeometry: lod?.geometry ?? null,
          lodPosed: lod?.posed ?? [],
          lodRig,
          lodMesh: null,
          beamGeometry: beams ? createBeamGeometry(beams.pads.map((id) => tree.nodes[id].anchor.pos), beams) : null,
        };
        designCache.set(designId, entry);
        if (onAsyncReady) onAsyncReady();
        return entry;
      } catch (err) {
        if (disposed) return null;
        failedDesigns.add(designId);
        console.warn('Station design "' + designId + '" failed to load; falling back to marker:', err);
        return null;
      } finally {
        loadingDesigns.delete(designId);
      }
    })();

    loadingDesigns.set(designId, promise);
    return promise;
  }

  /* Preload designs referenced at boot so initial views and screenshot booth never wait on a late fetch. */
  if (initialBodies) {
    const ids = new Set();
    for (const body of Object.values(initialBodies)) {
      const did = body?.visual?.stationDesignId;
      if (typeof did === 'string' && did) ids.add(did);
    }
    if (ids.size > 0) await Promise.all([...ids].map((id) => loadDesign(id)));
  }

  let enabled = true;
  let cachedDesignedIds = null;
  const cachedDesignedCounts = new Map();
  let cachedStars = null;
  const activeIds = new Set();
  const lastAppSizes = new Map();
  const bodyFrames = new Map();
  const _candidates = [];
  const _desired = new Set();
  const _cinemaSystem = new Set();
  /* Marker fade per body (the larger of the LOD and detail fades); detail fade alone drives marker scale 0. */
  const _fadeMap = new Map();
  const _detailFadeMap = new Map();

  const _spineAxis = new THREE.Vector3();
  const _alignQuat = new THREE.Quaternion();
  const _rollQuat = new THREE.Quaternion();
  const _spinQuat = new THREE.Quaternion();
  const _starColor = new THREE.Color();
  const _bufSize = new THREE.Vector2();
  const _lodQuat = new THREE.Quaternion();
  const _lodLocal = new THREE.Quaternion();
  const _panelQuat = new THREE.Quaternion();
  const _lodMat = new THREE.Matrix4();
  const _lodLocalMat = new THREE.Matrix4();
  const _lodPos = new THREE.Vector3();
  const _lodScale = new THREE.Vector3();
  const _lodSun = new THREE.Vector3();
  const _lodFill = new THREE.Vector3();
  const _lodKey = new THREE.Color();

  function buildBodyCaches(bodies) {
    cachedDesignedIds = [];
    cachedDesignedCounts.clear();
    cachedStars = [];
    for (const id of Object.keys(bodies)) {
      const b = bodies[id];
      if (!b) continue;
      const did = b.visual?.stationDesignId;
      if (typeof did === 'string' && did.length > 0) {
        cachedDesignedIds.push(id);
        cachedDesignedCounts.set(did, (cachedDesignedCounts.get(did) ?? 0) + 1);
      }
      if (b.type === 'star') {
        const lum = (typeof b.luminosity === 'number' && b.luminosity > 0) ? b.luminosity : 1.0;
        const hex = b.visual?.spectralColor || parseMK(b.spectralClass, b.visual?.size).atmoColor || '#fff4e6';
        _starColor.set(hex);
        cachedStars.push({
          id,
          lum,
          r: _starColor.r,
          g: _starColor.g,
          b: _starColor.b,
        });
      }
    }
  }

  /* Per-body spine frame shared by the detail pool and the far LOD, so both tiers hold the same pose. */
  function bodyFrame(bodyId, body, design) {
    let frame = bodyFrames.get(bodyId);
    if (frame && frame.designId === design.id) return frame;
    const rng = createRng(hashString(bodyId) + 404);
    const tiltRad = ((body.axialTilt != null ? body.axialTilt : 8 + rng.next() * 20) * Math.PI) / 180;
    const az = rng.next() * Math.PI * 2;
    const hullSpin = design.buckets[0]?.spin;
    const defaultRoll = hullSpin?.axis === 'y' && hullSpin.speed !== 0 ? 0 : DEFAULT_ROLL_SPEED;
    frame = {
      designId: design.id,
      fallbackAxis: new THREE.Vector3(
        Math.sin(tiltRad) * Math.cos(az),
        Math.cos(tiltRad),
        Math.sin(tiltRad) * Math.sin(az)
      ).normalize(),
      rollSpeed: body.visual?.spinSpeed ?? defaultRoll,
      pivotNode: { quaternion: new THREE.Quaternion(), userData: {} },
    };
    bodyFrames.set(bodyId, frame);
    return frame;
  }

  /* stationFacing turns the design's +Z face toward that body, and its sway hook moves it from there. */
  function stationBaseQuat(out, body, wp, bodyWorldPos, fallbackAxis, rollSpeed, rotationTime) {
    const facingWp = body.visual?.stationFacing ? bodyWorldPos.get(body.visual.stationFacing) : null;
    if (facingWp) {
      out.setFromAxisAngle(Y_AXIS, Math.atan2(facingWp.x - wp.x, facingWp.z - wp.z));
      designHooks.get(body.visual.stationDesignId)?.sway?.(out, rotationTime);
      return out;
    }
    const towardId = body.visual?.stationAxisToward;
    const towardWp = towardId ? bodyWorldPos.get(towardId) : null;
    if (towardWp) {
      _spineAxis.set(towardWp.x - wp.x, towardWp.y - wp.y, towardWp.z - wp.z);
      if (_spineAxis.lengthSq() > 1e-8) _spineAxis.normalize();
      else _spineAxis.copy(fallbackAxis);
    } else {
      _spineAxis.copy(fallbackAxis);
    }
    _alignQuat.setFromUnitVectors(Y_AXIS, _spineAxis);
    _rollQuat.setFromAxisAngle(Y_AXIS, rollSpeed * rotationTime);
    return out.multiplyQuaternions(_alignQuat, _rollQuat);
  }

  function clearMountedMeshes(entry) {
    for (const mesh of entry.meshes) mesh.removeFromParent();
    entry.meshes.length = 0;
    entry.spinParts.length = 0;
    entry.mountedDesignId = null;
  }

  function mountDesign(entry, design) {
    if (entry.mountedDesignId === design.id) return;
    clearMountedMeshes(entry);
    const mountPetal = designHooks.get(design.id)?.mountPetal;
    for (const b of design.buckets) {
      const mesh = new THREE.Mesh(b.geometry, hullMat);
      mesh.position.copy(b.pos);
      mesh.quaternion.copy(b.quat);
      mesh.scale.copy(b.scale);
      mesh.userData.stationSlot = entry.slotIndex;
      mesh.userData.stationFade = 0;
      if (b.spin.speed !== 0) {
        entry.spinParts.push({
          mesh,
          baseQuat: b.quat,
          axis: AXIS_V[b.spin.axis] || AXIS_V.y,
          speed: b.spin.speed,
        });
      }
      const rollingHull = entry.meshes[0];
      if (b.spin.track === 'sun' && mountPetal && rollingHull) {
        mountPetal(rollingHull, mesh, b.matrix);
      } else {
        entry.holder.add(mesh);
      }
      entry.meshes.push(mesh);
    }
    if (design.beamGeometry) {
      const mesh = createBeamMesh(design.beamGeometry);
      mesh.userData.stationFade = 0;
      entry.spinParts[0].mesh.add(mesh);
      entry.meshes.push(mesh);
    }
    if (design.panels) {
      const mesh = new THREE.Mesh(design.panels.geometry, hullMat);
      mesh.userData.stationSlot = entry.slotIndex;
      mesh.userData.stationFade = 0;
      entry.holder.add(mesh);
      entry.meshes.push(mesh);
    }
    entry.mountedDesignId = design.id;
  }

  function activate(entry, bodyId, body, designId, design) {
    mountDesign(entry, design);
    const seed = hashString(bodyId);
    writeStationSlot(entry.slotIndex, {
      rootParams: design.rootParams,
      family: design.tree.family,
      jitterSeed: (seed ^ (design.tree.seed | 0)) | 0,
    });

    const frame = bodyFrame(bodyId, body, design);
    entry.fallbackAxis.copy(frame.fallbackAxis);
    entry.rollSpeed = frame.rollSpeed;

    entry.bodyId = bodyId;
    entry.designId = designId;
    entry.design = design;
    entry.trackTime = null;
    entry.fade = 0;
    entry.group.userData.bodyId = bodyId;
    entry.group.visible = true;
  }

  function deactivate(entry) {
    entry.bodyId = null;
    entry.designId = null;
    entry.design = null;
    entry.sunStarId = null;
    entry.fade = 0;
    entry.group.userData.bodyId = null;
    entry.group.visible = false;
  }

  function gatherCinemaSystem(trackedId, bodies) {
    const rootOf = (id) => {
      let a = id, guard = 0;
      while (bodies[a]?.parentId && bodies[bodies[a].parentId] && guard++ < 16) a = bodies[a].parentId;
      return a;
    };
    const root = rootOf(trackedId);
    _cinemaSystem.clear();
    for (const id of cachedDesignedIds) {
      if (rootOf(id) === root) _cinemaSystem.add(id);
    }
    return _cinemaSystem;
  }

  function findBrightestStar(wp, bodyWorldPos, outDir) {
    let bestStar = null;
    let bestWeight = -1;
    let nearestStar = null;
    let nearestDistSq = Infinity;

    for (let i = 0; i < cachedStars.length; i++) {
      const s = cachedStars[i];
      const swp = bodyWorldPos.get(s.id);
      if (!swp) continue;
      const dx = swp.x - wp.x, dy = swp.y - wp.y, dz = swp.z - wp.z;
      const distSq = dx * dx + dy * dy + dz * dz;
      if (distSq < 1e-8) continue;
      if (distSq < nearestDistSq) {
        nearestDistSq = distSq;
        nearestStar = s;
      }
      if (distSq <= SUN_MAX_RANGE_SQ) {
        const weight = s.lum / distSq;
        if (weight > bestWeight) {
          bestWeight = weight;
          bestStar = s;
        }
      }
    }

    const chosen = bestStar || nearestStar;
    if (!chosen) {
      outDir.set(0, 0.3, 1).normalize();
      return null;
    }
    const cwp = bodyWorldPos.get(chosen.id);
    outDir.set(cwp.x - wp.x, cwp.y - wp.y, cwp.z - wp.z).normalize();
    return chosen;
  }

  function pixelsPerRadian(camera) {
    const fov = camera?.isPerspectiveCamera ? camera.fov : 60;
    const height = renderer?.getDrawingBufferSize ? renderer.getDrawingBufferSize(_bufSize).y : 0;
    return (height || 1440) / (2 * Math.tan(THREE.MathUtils.degToRad(fov) / 2));
  }

  function hideLods() {
    for (const design of designCache.values()) {
      if (design.lodMesh) { design.lodMesh.count = 0; design.lodMesh.visible = false; }
    }
  }

  function ensureLodMesh(design, needed) {
    if (!design.lodGeometry) return null;
    if (design.lodMesh && design.lodMesh.instanceMatrix.count >= needed) return design.lodMesh;
    if (design.lodMesh) {
      design.lodMesh.removeFromParent();
      design.lodMesh.geometry.dispose();
    }
    design.lodMesh = createLodMesh(design.lodGeometry, Math.max(needed, 4));
    if (design.lodRig) design.lodRig.signature = NaN;
    container.add(design.lodMesh);
    return design.lodMesh;
  }

  /* Hooks ease on sim time; -1 snaps the pose on a fresh activation or when the clock is reset. */
  const trackStep = (last, now) => (last === null || now < last ? -1 : now - last);

  function applySunTracking(entry, sunDirWorld, rotationTime) {
    const dt = trackStep(entry.trackTime, rotationTime);
    entry.trackTime = rotationTime;
    const hooks = designHooks.get(entry.designId);
    hooks?.trackSun?.(entry.group, sunDirWorld, entry.meshes[0], dt);
    const { panels } = entry.design;
    if (!panels || !hooks?.posePanel) return;
    // Two stations with one design share this geometry, so the last one updated sets both poses.
    hooks.aimPanels(entry.aim, entry.group.quaternion, sunDirWorld, dt);
    poseParts(panels.geometry, panels.posed, (g) => hooks.posePanel(_panelMat, g, entry.aim, rotationTime));
  }

  function updatePool(trackedId, bodyWorldPos, bodies, rotationTime, bodyMeta, cinemaSystem, trackedHasDesign) {
    setStationTime(rotationTime);
    setBeamTime(rotationTime);

    _desired.clear();
    if (cinemaSystem && cinemaSystem.size > 0) {
      for (const id of cinemaSystem) {
        if (_desired.size >= POOL_SIZE) break;
        _desired.add(id);
      }
    } else {
      if (trackedHasDesign) _desired.add(trackedId);
      _candidates.sort((a, b) =>
        (lastAppSizes.get(b) ?? 0) * (activeIds.has(b) ? 1.15 : 1) -
        (lastAppSizes.get(a) ?? 0) * (activeIds.has(a) ? 1.15 : 1));
      for (const id of _candidates) {
        if (_desired.size >= POOL_SIZE) break;
        _desired.add(id);
      }
    }

    for (const entry of pool) {
      if (!entry.bodyId) continue;
      const curDesignId = bodies[entry.bodyId]?.visual?.stationDesignId;
      if (!_desired.has(entry.bodyId) || curDesignId !== entry.designId || failedDesigns.has(curDesignId)) {
        activeIds.delete(entry.bodyId);
        deactivate(entry);
      }
    }

    for (const id of _desired) {
      if (activeIds.has(id)) continue;
      const body = bodies[id];
      const designId = body?.visual?.stationDesignId;
      if (!designId || failedDesigns.has(designId)) continue;
      const design = designCache.get(designId);
      if (!design) {
        loadDesign(designId);
        continue;
      }
      const freeEntry = pool.find((e) => !e.bodyId);
      if (!freeEntry) break;
      activate(freeEntry, id, body, designId, design);
      activeIds.add(id);
    }

    let primaryEntry = null;
    let primaryScore = -1;

    for (const entry of pool) {
      if (!entry.bodyId) continue;
      const id = entry.bodyId;
      const body = bodies[id];
      const wp = bodyWorldPos.get(id);
      const meta = bodyMeta?.get(id);
      if (!body || !wp || !meta) {
        activeIds.delete(id);
        deactivate(entry);
        continue;
      }

      entry.group.position.set(wp.x, wp.y, wp.z);

      const markerR = stationMarkerRadius(id, body, meta);
      const groupScale = stationGroupScale(markerR, body, entry.design);
      entry.group.scale.setScalar(groupScale);
      entry.hitbox.scale.setScalar(markerR / groupScale);

      stationBaseQuat(entry.group.quaternion, body, wp, bodyWorldPos, entry.fallbackAxis, entry.rollSpeed, rotationTime);

      for (let i = 0; i < entry.spinParts.length; i++) {
        const sp = entry.spinParts[i];
        _spinQuat.setFromAxisAngle(sp.axis, sp.speed * rotationTime);
        sp.mesh.quaternion.multiplyQuaternions(sp.baseQuat, _spinQuat);
      }

      let fade;
      if (cinemaSystem && cinemaSystem.has(id)) {
        fade = 1.0;
      } else {
        const appSize = lastAppSizes.get(id) ?? 0;
        fade = Math.min(1, Math.max(0, (appSize - SIZE_ACTIVATE) / (SIZE_FULL - SIZE_ACTIVATE)));
      }
      entry.fade = fade;
      entry.holder.visible = fade > 0;
      for (let i = 0; i < entry.meshes.length; i++) {
        entry.meshes[i].userData.stationFade = fade;
      }
      if (fade > 0) _detailFadeMap.set(id, fade);

      const star = findBrightestStar(wp, bodyWorldPos, entry.sunDirWorld);
      entry.sunStarId = star;
      if (fade > 0) applySunTracking(entry, entry.sunDirWorld, rotationTime);
      else entry.trackTime = null;

      const score = (id === trackedId ? 1e6 : 0) + (lastAppSizes.get(id) ?? 0);
      if (score > primaryScore) {
        primaryScore = score;
        primaryEntry = entry;
      }
    }

    if (primaryEntry) {
      const sd = primaryEntry.sunDirWorld;
      keyLight.position.set(sd.x * 100, sd.y * 100, sd.z * 100);
      fillLight.position.set(-sd.x * 100, -sd.y * 40 + 35, -sd.z * 100);
      setKeyColor(keyLight.color, primaryEntry.sunStarId);
    }
  }

  function setKeyColor(out, star) {
    if (!star) return out.copy(KEY_BASE_COLOR);
    return out.setRGB(
      KEY_BASE_COLOR.r * 0.7 + star.r * 0.3,
      KEY_BASE_COLOR.g * 0.7 + star.g * 0.3,
      KEY_BASE_COLOR.b * 0.7 + star.b * 0.3
    );
  }

  /* Every designed station gets a far-LOD instance between the pixel floor and full detail. */
  function updateLods(bodies, bodyWorldPos, bodyMeta, rotationTime, pxPerRad) {
    for (const design of designCache.values()) if (design.lodMesh) design.lodMesh.count = 0;
    for (let i = 0; i < cachedDesignedIds.length; i++) {
      const id = cachedDesignedIds[i];
      const detailFade = _detailFadeMap.get(id) ?? 0;
      const appSize = lastAppSizes.get(id);
      const body = bodies[id];
      const designId = body?.visual?.stationDesignId;
      const design = designCache.get(designId);
      if (!design && appSize !== undefined && appSize * pxPerRad > LOD_PX_HIDE && !failedDesigns.has(designId)) loadDesign(designId);
      let lodFade = 0;
      if (appSize !== undefined && design?.lodGeometry) {
        lodFade = Math.min(1, Math.max(0, (appSize * pxPerRad - LOD_PX_HIDE) / (LOD_PX_FULL - LOD_PX_HIDE)));
      }
      const markerFade = Math.max(lodFade, detailFade);
      if (markerFade > 0) _fadeMap.set(id, markerFade);
      if (lodFade <= detailFade) continue;

      const mesh = ensureLodMesh(design, cachedDesignedCounts.get(design.id) ?? 1);
      const wp = bodyWorldPos.get(id);
      const frame = bodyFrame(id, body, design);
      const scale = stationGroupScale(stationMarkerRadius(id, body, bodyMeta.get(id)), body, design);
      stationBaseQuat(_lodQuat, body, wp, bodyWorldPos, frame.fallbackAxis, frame.rollSpeed, rotationTime);
      const star = findBrightestStar(wp, bodyWorldPos, _lodSun);
      const pivot = designHooks.get(design.id)?.pivot;
      if (pivot) {
        pivot(frame.pivotNode, _lodQuat, _lodSun, -1);
        _lodQuat.copy(frame.pivotNode.quaternion);
      }
      _lodMat.compose(_lodPos.set(wp.x, wp.y, wp.z), _lodQuat, _lodScale.setScalar(scale));
      const b0 = design.buckets[0];
      _lodLocal.copy(b0.quat);
      if (b0.spin.speed !== 0) _lodLocal.multiply(_spinQuat.setFromAxisAngle(AXIS_V[b0.spin.axis] || AXIS_V.y, b0.spin.speed * rotationTime));
      _lodMat.multiply(_lodLocalMat.compose(b0.pos, _lodLocal, b0.scale));
      _lodQuat.multiply(_lodLocal);
      _lodFill.set(-_lodSun.x, -_lodSun.y * 0.4 + 0.35, -_lodSun.z).normalize();
      writeLodInstance(mesh, mesh.count, _lodMat, _lodQuat, _lodSun, _lodFill, setKeyColor(_lodKey, star), lodFade, detailFade);
      if (mesh.count === 0 && design.lodRig) trackLodRig(design, mesh, rotationTime);
      mesh.count++;
    }
    for (const design of designCache.values()) {
      const mesh = design.lodMesh;
      if (!mesh) continue;
      mesh.visible = mesh.count > 0;
      if (mesh.visible) commitLodInstances(mesh);
      else if (design.lodRig) design.lodRig.trackTime = null;
    }
  }

  /* The rig follows a design's first LOD instance this frame; other instances of that design share its pose. */
  function trackLodRig(design, mesh, rotationTime) {
    const rig = design.lodRig;
    const dt = trackStep(rig.trackTime, rotationTime);
    rig.trackTime = rotationTime;
    rig.time = rotationTime;
    let signature = rig.spinners.size + rig.panels.size > 0 ? rotationTime : 0;
    if (rig.petals.size > 0) {
      rig.hull.quaternion.copy(_lodQuat);
      rig.group.quaternion.identity();
      designHooks.get(design.id).trackSun(rig.group, _lodSun, rig.hull, dt);
    }
    if (rig.panels.size > 0) {
      // _lodQuat includes the first group's pose; the panels aim in the station's frame.
      _panelQuat.copy(_lodLocal).invert().premultiply(_lodQuat);
      rig.hooks.aimPanels(rig.aim, _panelQuat, _lodSun, dt);
    }
    for (const petal of rig.petals.values()) signature += petal.rotation.x * 3.1 + petal.rotation.z * 7.3;
    if (dt >= 0 && signature === rig.signature) return;
    rig.signature = signature;
    poseParts(mesh.geometry, design.lodPosed, (g) => rigMatrix(rig, g));
  }

  function update(trackedId, cameraPos, bodyWorldPos, galaxyData, rotationTime, bodyMeta, cinemaMode, camera = null) {
    _fadeMap.clear();
    _detailFadeMap.clear();
    const bodies = galaxyData?.bodies;
    if (disposed || !bodies) return _fadeMap;
    if (!cachedDesignedIds) buildBodyCaches(bodies);

    if (!enabled || cachedDesignedIds.length === 0) {
      if (activeIds.size > 0) {
        for (const entry of pool) if (entry.bodyId) deactivate(entry);
        activeIds.clear();
      }
      hideLods();
      return _fadeMap;
    }

    lastAppSizes.clear();
    _candidates.length = 0;
    for (let i = 0; i < cachedDesignedIds.length; i++) {
      const id = cachedDesignedIds[i];
      const body = bodies[id];
      const designId = body?.visual?.stationDesignId;
      if (!designId || failedDesigns.has(designId)) continue;
      const wp = bodyWorldPos.get(id);
      const meta = bodyMeta?.get(id);
      if (!wp || !meta) continue;
      const dx = cameraPos.x - wp.x, dy = cameraPos.y - wp.y, dz = cameraPos.z - wp.z;
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-6;
      const visualRadius = stationMarkerRadius(id, body, meta);
      const appSize = visualRadius / dist;
      lastAppSizes.set(id, appSize);
      const threshold = activeIds.has(id) ? SIZE_RELEASE : SIZE_ACTIVATE;
      if (appSize > threshold) _candidates.push(id);
    }

    const trackedHasDesign = !!(trackedId && bodies[trackedId]?.visual?.stationDesignId
      && !failedDesigns.has(bodies[trackedId].visual.stationDesignId));
    const cinemaSystem = (cinemaMode && trackedId) ? gatherCinemaSystem(trackedId, bodies) : null;

    /* The pool idles with no designed station active or near activation; the far LOD still runs. */
    if (_candidates.length > 0 || activeIds.size > 0 || trackedHasDesign || (cinemaSystem && cinemaSystem.size > 0)) {
      updatePool(trackedId, bodyWorldPos, bodies, rotationTime, bodyMeta, cinemaSystem, trackedHasDesign);
    }
    updateLods(bodies, bodyWorldPos, bodyMeta, rotationTime, pixelsPerRadian(camera));
    return _fadeMap;
  }

  function setEnabled(v) {
    const next = !!v;
    if (enabled === next) return;
    enabled = next;
    if (!enabled) {
      if (activeIds.size > 0) {
        for (const entry of pool) if (entry.bodyId) deactivate(entry);
        activeIds.clear();
      }
      hideLods();
    }
  }

  function invalidateCaches() {
    cachedDesignedIds = null;
    cachedStars = null;
    failedDesigns.clear();
    bodyFrames.clear();
    for (const entry of pool) if (entry.bodyId) deactivate(entry);
    activeIds.clear();
    hideLods();
  }

  function invalidateBody(bodyId) {
    for (const entry of pool) {
      if (entry.bodyId === bodyId) { deactivate(entry); break; }
    }
    activeIds.delete(bodyId);
    bodyFrames.delete(bodyId);
    cachedDesignedIds = null;
    cachedStars = null;
    hideLods();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const entry of pool) {
      deactivate(entry);
      clearMountedMeshes(entry);
    }
    activeIds.clear();
    for (const design of designCache.values()) {
      for (const b of design.buckets) b.geometry.dispose();
      design.panels?.geometry.dispose();
      design.lodGeometry?.dispose();
      design.beamGeometry?.dispose();
      if (design.lodMesh) {
        design.lodMesh.removeFromParent();
        design.lodMesh.geometry.dispose();
        design.lodMesh = null;
      }
    }
    designCache.clear();
    warmGeo.dispose();
    warmLodMesh.removeFromParent();
    warmLodMesh.geometry.dispose();
    hitboxGeo.dispose();
    hitboxMat.dispose();
    disposeStationMaterial();
    disposeStationLodMaterial();
    warmBeamMesh.geometry.dispose();
    warmBeamMesh.removeFromParent();
    disposeBeamMaterial();
  }

  return {
    update,
    container,
    warmMesh,
    warmLodMesh,
    warmBeamMesh,
    detailFades: _detailFadeMap,
    setEnabled,
    isEnabled: () => enabled,
    registerHooks: registerStationHooks,
    invalidateCaches,
    invalidateBody,
    dispose,
  };
}
