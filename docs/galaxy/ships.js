import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import {
  attribute, cameraPosition, cos, cross, Discard, dot, Fn, float, If, length, max, min, mix,
  normalize, positionLocal, sin, smoothstep, step, texture, uniform, uv, varying,
  varyingProperty, vec2, vec3, vec4
} from 'three/tsl';
import { createRng } from './rng.js';
import { uploadFirst } from './upload.js';

/* Atlas sets are numbered '', -1, -2…, and loading stops at the first missing meta */
const SHIPS_DIR = 'galaxy/textures/ships/';
const META_BASE = 'shipyard-atlas-meta';
const HULL_BASE = 'shipyard-hull-atlas';
const ENGINE_BASE = 'shipyard-engine-atlas';
const CUSTOM_MANIFEST = SHIPS_DIR + 'custom/manifest.json';
const MAX_SHEETS = 32;

const GLOBAL_RATE = 3.0;
const CLASS_MIX_CURVE = 0.15;
const JUMP_SHARPNESS = 9.0;
const FLASH_INTENSITY = 0.2;
const DWELL_MIN = 1.0, DWELL_MAX = 30.0;
const CUSTOM_RATE = 0.01;
const WORLD_SCALE = 0.2;    // shipyard lab px → world units
const SPEED_MIN = 50 * WORLD_SCALE, SPEED_MAX = 200 * WORLD_SCALE;
const LANE_HALF = (21 * WORLD_SCALE) / 2;
const LANE_SCATTER = 20 * WORLD_SCALE;         // sigma
const MAX_CORE_DIST = 420;                     // root stars reach ~390
const SHIP_PIXEL_SCALE = 0.015;                // atlas px → world units
const MAX_PER_LANE = 60;
const TRAFFIC_SEED = 0x5f3d;
const CLASS_IDS = ['C-0', 'C-I', 'C-II', 'C-III', 'C-IV', 'C-V'];

const SHEET_CAPACITY = 600;
const SHIP_STRETCH = 0.6;
const TRAIL_LEN = 6.0;         // sprite widths
const TRAIL_OPACITY = 0.85;
const STAR_MARKER_R = 2.5;     // mirrors MARKER_RADIUS in systems.js
const STAR_AVOID_K = 2.0;
const SHUTTLE_TRAFFIC_MIN = 0.05;
const DERELICT_SPIN_MIN = 0.03, DERELICT_SPIN_MAX = 0.1;  // rad/s
const UV_INSET = 0.5;          // texels, so NearestFilter can't grab a neighbor cell
const LIGHTMAP_STRENGTH = 0.5;
const ALPHA_CUTOFF = 0.35;

const SHUTTLE_POOL_SIZE = 36;
const SHUTTLE_TRAVEL_MIN = 6, SHUTTLE_TRAVEL_MAX = 14;   // s
const SHUTTLE_DWELL_MIN = 1, SHUTTLE_DWELL_MAX = 4;      // s
const SHUTTLE_EASE_K = 3.0;
const SHUTTLE_SEED = 0x53d1;

const TRADER_COUNT = 69;
const TRADER_SPEED_MIN = SPEED_MIN * 0.2, TRADER_SPEED_MAX = SPEED_MIN * 0.4;
const TRADER_DWELL_MIN = 20, TRADER_DWELL_MAX = 60;      // s
const TRADER_EASE_K = 6.0;
const TRADER_SEED = 0x7a1e;
/* BOW_SAFETY: a quadratic bezier reaches only about half its control point's offset */
const BOW_MARGIN = 40, BOW_FLAT = 15, BOW_SAFETY = 2.2;

const OFFLANE_RESERVE = SHUTTLE_POOL_SIZE + TRADER_COUNT;

/* Peak ds/du of easeJump at sharpness k */
const easePeak = (k) => (k < 0.05 ? 1 : k / (2 * Math.tanh(k * 0.5)));
const JUMP_PEAK = easePeak(JUMP_SHARPNESS);
const SHUTTLE_PEAK = easePeak(SHUTTLE_EASE_K);
const TRADER_PEAK = easePeak(TRADER_EASE_K);

const TAU = Math.PI * 2;
const DERELICTS_DIR = SHIPS_DIR + 'derelicts/';
const DERELICT_COUNT = 420;             // whatever isn't parked or orbiting drifts
const DERELICT_PARKED = 294;
const DERELICT_ORBITERS = 42;
const DERELICT_GREY_MIN = 0.35, DERELICT_GREY_MAX = 0.6;
const DERELICT_SCALE_MIN = 0.8, DERELICT_SCALE_MAX = 2;
const DERELICT_DETAIL_ALPHA = 0.3;
/* Mirrors INNER_R, OUTER_R, PEAK_LO, and PEAK_HI in asteroids.js */
const BELT_INNER = 100, BELT_OUTER = 220, BELT_PEAK_LO = 140, BELT_PEAK_HI = 180;
const PARK_DRIFT_AMP = 0.3;
const BH_EXCLUSION = 35;
const DRIFT_MIN_R = BH_EXCLUSION + 20, DRIFT_MAX_R = 400;
const ORBIT_R_MIN = 2, ORBIT_R_MAX = 5;

/* Uses 7 of WebGPU's 8 vertex buffers: position, uv, aPos [xyz, scale], aSprite [UV window], aTint [grey, isCustom, flash, aspect H/W],
   aMotion [direction, then speed 0–1, or spin in rad when direction is zero], aTrailV [nozzle V, or −1 to probe for it] */

const uLightmapStrength = uniform(float(LIGHTMAP_STRENGTH));

/* The fragment Fns are separate node graphs, so they must read these by name through varyingProperty */
const vSpriteUV = varying(vec2(), 'vShipSpriteUV');
const vWorldXZ = varying(vec2(), 'vShipWorldXZ');
const vGrey = varying(float(), 'vShipGrey');
const vFlags = varying(float(), 'vShipFlags');
const vFlash = varying(float(), 'vShipFlash');
const vTrail = varying(float(), 'vShipTrail');
const vTrailSpan = varying(float(), 'vShipTrailSpan');
const rSpriteUV = varyingProperty('vec2', 'vShipSpriteUV');
const rWorldXZ = varyingProperty('vec2', 'vShipWorldXZ');
const rGrey = varyingProperty('float', 'vShipGrey');
const rFlags = varyingProperty('float', 'vShipFlags');
const rFlash = varyingProperty('float', 'vShipFlash');
const rTrail = varyingProperty('float', 'vShipTrail');
const rTrailSpan = varyingProperty('float', 'vShipTrailSpan');

let shipGroup = null;
let hullMeshes = [];
let engineMeshes = [];
let instanceHandles = [];
const sharedPlane = new THREE.PlaneGeometry(1, 1);

let sysApi = null;
let trafficShips = [];
let trafficReady = false;
let shipsVisible = true;

/* Kept out of instanceHandles so buildTraffic never puts lane ships on them */
let derelictHandles = [];
let derelictShips = [];
let derelictReady = false;

/* Shuttles and traders share a reserved slot block on this one sheet */
let offLaneHandle = null;
let shuttlePool = [];
let shuttleBodyIds = [];
let shuttleFocusRoot = null;
let shuttleActive = false;
let traderShips = [];
let tradersReady = false;

/* Hull and engine must share this transform, or the detail layer detaches */
const shipVert = /*@__PURE__*/ Fn(() => {
  const aPos = attribute('aPos', 'vec4');
  const aSprite = attribute('aSprite', 'vec4');
  const aTint = attribute('aTint', 'vec4');
  const aMotion = attribute('aMotion', 'vec4');

  const worldPos = aPos.xyz.toVar();
  const scale = aPos.w;
  const aspect = aTint.w;
  /* Not normalize(): a zeroed slot can sit exactly at the camera, which gives NaN */
  const toCam = cameraPosition.sub(worldPos).toVar();
  const toCamera = toCam.div(max(length(toCam), 1e-5)).toVar();
  const camCross = cross(vec3(0, 1, 0), toCamera).toVar();
  const camRight = camCross.div(max(length(camCross), 1e-5)).toVar();
  const camUp = cross(toCamera, camRight);

  const p0 = vec2(positionLocal.x, positionLocal.y.mul(aspect)).toVar();

  /* Flying ships swivel only around their motion axis; derelicts (zero direction) face the camera */
  const m = aMotion.xyz.toVar();
  const mLen = length(m).toVar();
  const hasDir = smoothstep(0.1, 0.5, mLen).toVar();
  const axis = m.div(max(mLen, 1e-5)).toVar();
  const crossAT = cross(axis, toCam).toVar();
  const cLen = length(crossAT).toVar();
  const rightA = crossAT.div(max(cLen, 1e-5)).toVar();

  /* Seen head-on the swivel basis collapses, so blend to a world-up one */
  const axialOK = smoothstep(0.02, 0.08, cLen.div(max(length(toCam), 1e-5))).toVar();
  const rightUp = cross(axis, vec3(0.0, 1.0, 0.0)).toVar();
  const rightSafe = rightUp.div(max(length(rightUp), 1e-4)).toVar();
  /* Not normalize(): it gives NaN for derelicts, and so does mix(a, NaN, 0) */
  const rightMix = mix(rightSafe, rightA, axialOK).toVar();
  const rightUsed = rightMix.div(max(length(rightMix), 1e-5)).toVar();

  const speedN = aMotion.w.mul(hasDir).toVar();
  const stretch = speedN.mul(SHIP_STRETCH).add(1.0);
  const offAxial = rightUsed.mul(p0.x).add(axis.mul(p0.y.mul(stretch)));

  const ca = cos(aMotion.w), sa = sin(aMotion.w);
  const pSpin = vec2(p0.x.mul(ca).sub(p0.y.mul(sa)), p0.x.mul(sa).add(p0.y.mul(ca)));
  const offSpherical = camRight.mul(pSpin.x).add(camUp.mul(pSpin.y));

  const billboarded = worldPos.add(mix(offSpherical, offAxial, hasDir).mul(scale));

  vSpriteUV.assign(aSprite.xy.add(uv().mul(aSprite.zw)));
  vWorldXZ.assign(worldPos.xz);
  vGrey.assign(aTint.x);
  vFlags.assign(aTint.y);
  vFlash.assign(aTint.z);
  return billboarded;
});

const trailVert = /*@__PURE__*/ Fn(() => {
  const aPos = attribute('aPos', 'vec4');
  const aSprite = attribute('aSprite', 'vec4');
  const aTint = attribute('aTint', 'vec4');
  const aMotion = attribute('aMotion', 'vec4');

  const worldPos = aPos.xyz.toVar();
  const scale = aPos.w;
  const aspect = aTint.w;

  const m = aMotion.xyz.toVar();
  const mLen = length(m).toVar();
  const hasDir = smoothstep(0.1, 0.5, mLen).toVar();
  const axis = m.div(max(mLen, 1e-5)).toVar();
  const toCam = cameraPosition.sub(worldPos).toVar();
  const crossAT = cross(axis, toCam).toVar();
  const cLen = length(crossAT).toVar();
  const axialOK = smoothstep(0.02, 0.08, cLen.div(max(length(toCam), 1e-5))).toVar();
  const rightA = crossAT.div(max(cLen, 1e-5)).toVar();

  /* Shrinks head-on: blending bases as the hull does twists the ribbon */
  const sel = hasDir.mul(axialOK).toVar();
  const speedN = aMotion.w.mul(sel).toVar();
  const t = uv().y.oneMinus().toVar();   // 0 at the ship, 1 at the far end
  const tailStart = float(0.5).mul(aspect).mul(speedN.mul(SHIP_STRETCH).add(1.0)).mul(sel);
  const lenT = speedN.mul(TRAIL_LEN);
  const width = float(1.0).sub(t.mul(0.6)).mul(sel);

  const off = rightA.mul(positionLocal.x.mul(width))
    .sub(axis.mul(tailStart.add(t.mul(lenT))));
  const billboarded = worldPos.add(off.mul(scale));

  const aTrailV = attribute('aTrailV', 'float');
  const vBand = mix(aSprite.y.add(aSprite.w.mul(0.05)), aTrailV, step(0.0, aTrailV));
  vSpriteUV.assign(vec2(aSprite.x.add(uv().x.mul(aSprite.z)), vBand));
  vTrailSpan.assign(aSprite.w);
  vTrail.assign(t);
  return billboarded;
});

/* Probes upward past transparent and near-black outline pixels */
const trailFrag = /*@__PURE__*/ Fn(([engineTexNode]) => {
  const u = rSpriteUV.x;
  const v0 = rSpriteUV.y;
  const c = engineTexNode.sample(rSpriteUV).toVar();
  const dud = () => c.a.lessThan(ALPHA_CUTOFF).or(dot(c.rgb, vec3(1.0, 1.0, 1.0)).lessThan(0.25));
  If(dud(), () => { c.assign(engineTexNode.sample(vec2(u, v0.add(rTrailSpan.mul(0.09))))); });
  If(dud(), () => { c.assign(engineTexNode.sample(vec2(u, v0.add(rTrailSpan.mul(0.18))))); });
  If(dud(), () => { Discard(); });
  const fall = rTrail.oneMinus();
  return vec4(c.rgb.mul(fall.mul(fall)).mul(TRAIL_OPACITY), 1.0);
});

/* Custom ships (vFlags 1) only ever brighten */
const shipHullFrag = /*@__PURE__*/ Fn(([hullTexNode, lightmapNode]) => {
  const tex = hullTexNode.sample(rSpriteUV).toVar();
  If(tex.a.lessThan(ALPHA_CUTOFF), () => { Discard(); });

  const lmUV = rWorldXZ.div(1000.0).add(0.5);
  const illum = lightmapNode.sample(lmUV).rgb;
  const illumBright = dot(illum, vec3(0.299, 0.587, 0.114));
  const baseTint = vec3(rGrey, rGrey, rGrey);
  const litTint = mix(baseTint.mul(0.4), illum.add(baseTint.mul(0.15)), smoothstep(0.02, 0.15, illumBright));
  const regularTint = mix(baseTint, litTint, uLightmapStrength);
  const customTint = max(vec3(1.0, 1.0, 1.0), illum.add(0.15));
  const finalTint = mix(regularTint, customTint, rFlags);
  const lit = tex.rgb.mul(finalTint).add(vec3(rFlash, rFlash, rFlash));
  return vec4(lit, 1.0);
});

const shipEngineFrag = /*@__PURE__*/ Fn(([engineTexNode]) => {
  const tex = engineTexNode.sample(rSpriteUV).toVar();
  If(tex.a.lessThan(ALPHA_CUTOFF), () => { Discard(); });
  return vec4(tex.rgb, 1.0);
});

async function probeJSON(url) {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = url;
  });
}

function texFromImage(img) {
  const tex = new THREE.Texture(img);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/* Texture.flipY puts the image's top row at v = 1 */
function computeWindow(meta, size, classId, i) {
  const c = meta.classes[classId];
  const pad = meta.pad || 0;
  const px0 = pad + i * (c.shipW + pad);
  const py0 = c.rowY[0];
  const W = size.w, H = size.h;
  const uBase = (px0 + UV_INSET) / W;
  const uSpan = (c.shipW - 2 * UV_INSET) / W;
  const vTop = 1 - (py0 + UV_INSET) / H;
  const vBot = 1 - (py0 + c.shipH - UV_INSET) / H;
  return [uBase, vBot, uSpan, vTop - vBot];
}

async function loadCustomSheet() {
  const manifest = await probeJSON(CUSTOM_MANIFEST);
  const names = manifest?.ships;
  if (!Array.isArray(names) || names.length === 0) return null;

  const imgs = [];
  for (const name of names) {
    try { imgs.push(await loadImage(SHIPS_DIR + 'custom/' + name)); }
    catch { console.warn('ships: custom image failed to load:', name); }
  }
  if (imgs.length === 0) return null;

  const pad = 1;
  const H = imgs.reduce((m, im) => Math.max(m, im.height), 0) + pad * 2;
  const W = imgs.reduce((a, im) => a + im.width + pad, pad);
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const windows = [];
  let x = pad;
  for (const im of imgs) {
    ctx.drawImage(im, x, pad);
    const uBase = (x + UV_INSET) / W;
    const uSpan = (im.width - 2 * UV_INSET) / W;
    const vTop = 1 - (pad + UV_INSET) / H;
    const vBot = 1 - (pad + im.height - UV_INSET) / H;
    windows.push([uBase, vBot, uSpan, vTop - vBot]);
    x += im.width + pad;
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;

  return { hullTex: tex, engineTex: null, isCustom: true, size: { w: W, h: H }, customWindows: windows };
}

function buildInstancedGeometry() {
  const g = new THREE.InstancedBufferGeometry();
  g.index = sharedPlane.index;
  g.attributes.position = sharedPlane.attributes.position;
  g.attributes.uv = sharedPlane.attributes.uv;
  return g;
}

function buildSheetMeshes(sheet, lightmap) {
  const cap = SHEET_CAPACITY;
  const posArr = new Float32Array(cap * 4);
  const spriteArr = new Float32Array(cap * 4);
  const tintArr = new Float32Array(cap * 4);
  const motionArr = new Float32Array(cap * 4);
  const trailArr = new Float32Array(cap);
  trailArr.fill(-1);

  const mk = (arr, n) => new THREE.InstancedBufferAttribute(arr, n);
  const attrs = { aPos: mk(posArr, 4), aSprite: mk(spriteArr, 4), aTint: mk(tintArr, 4), aMotion: mk(motionArr, 4), aTrailV: mk(trailArr, 1) };
  const attach = (geo) => { for (const name in attrs) geo.setAttribute(name, attrs[name]); };

  const hullGeo = buildInstancedGeometry();
  attach(hullGeo);
  hullGeo.instanceCount = 0;

  const hullMat = new MeshBasicNodeMaterial();
  hullMat.positionNode = shipVert();
  hullMat.fragmentNode = shipHullFrag(texture(sheet.hullTex), texture(lightmap));
  hullMat.side = THREE.DoubleSide;
  hullMat.depthWrite = true;
  hullMat.depthTest = true;
  hullMat.transparent = false;
  hullMat.polygonOffset = true;
  hullMat.polygonOffsetFactor = 1;
  hullMat.polygonOffsetUnits = 1;

  const hullMesh = new THREE.Mesh(hullGeo, hullMat);
  hullMesh.frustumCulled = false;
  shipGroup.add(hullMesh);
  hullMeshes.push(hullMesh);

  let engineGeo = null;
  if (sheet.engineTex) {
    engineGeo = buildInstancedGeometry();
    attach(engineGeo);
    engineGeo.instanceCount = 0;

    const engineMat = new MeshBasicNodeMaterial();
    engineMat.positionNode = shipVert();
    engineMat.fragmentNode = shipEngineFrag(texture(sheet.engineTex));
    engineMat.side = THREE.DoubleSide;
    engineMat.forceSinglePass = true;
    engineMat.depthWrite = false;
    engineMat.depthTest = true;
    engineMat.transparent = true;
    engineMat.blending = THREE.AdditiveBlending;

    const engineMesh = new THREE.Mesh(engineGeo, engineMat);
    engineMesh.frustumCulled = false;
    shipGroup.add(engineMesh);
    engineMeshes.push(engineMesh);

    const trailGeo = buildInstancedGeometry();
    attach(trailGeo);
    trailGeo.instanceCount = 0;

    const trailMat = new MeshBasicNodeMaterial();
    trailMat.positionNode = trailVert();
    trailMat.fragmentNode = trailFrag(texture(sheet.engineTex));
    trailMat.side = THREE.DoubleSide;
    trailMat.forceSinglePass = true;
    trailMat.depthWrite = false;
    trailMat.depthTest = true;
    trailMat.transparent = true;
    trailMat.blending = THREE.AdditiveBlending;

    const trailMesh = new THREE.Mesh(trailGeo, trailMat);
    trailMesh.frustumCulled = false;
    shipGroup.add(trailMesh);
    engineMeshes.push(trailMesh);
    engineGeo.trailGeo = trailGeo;
  }

  const setCount = (n) => {
    hullGeo.instanceCount = n;
    if (engineGeo) {
      engineGeo.instanceCount = n;
      engineGeo.trailGeo.instanceCount = n;
    }
    /* Slots past the old count may hold data that was never sent */
    for (const name in attrs) mark(attrs[name]);
  };

  const mark = (a) => uploadFirst(a, hullGeo.instanceCount * a.itemSize);
  return {
    sheet, hullGeo, engineGeo, capacity: cap,
    posArr, spriteArr, tintArr, motionArr, trailArr, setCount,
    dirtyPos: () => mark(attrs.aPos),
    dirtySprite: () => { mark(attrs.aSprite); mark(attrs.aTrailV); },
    dirtyTint: () => mark(attrs.aTint),
    dirtyMotion: () => mark(attrs.aMotion)
  };
}

function nozzleV(meta, size, classId, shipIdx) {
  const eb = meta.classes[classId]?.engineBounds?.[shipIdx];
  if (!eb) return -1;
  return 1 - (eb.y + eb.h - 0.5) / size.h;
}

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const lerp = (a, b, t) => a + (b - a) * t;
function smoothstepCPU(e0, e1, x) {
  const t = clamp((x - e0) / (e1 - e0 || 1e-6), 0, 1);
  return t * t * (3 - 2 * t);
}

/* Scratch, overwritten by each call; v is ds/du */
const EASE = { s: 0, v: 1 };
const ROT = { x: 0, z: 0 };
const ANC1 = { x: 0, y: 0, z: 0 }, ANC2 = { x: 0, y: 0, z: 0 };
const TURN_RATE = 6;          // 1/s
let lastWt = 0;
let turnSmooth = 1;
function easeJump(u, k) {
  if (k < 0.05) { EASE.s = u; EASE.v = 1; return EASE; }
  const th = Math.tanh(k * 0.5), t = Math.tanh((u - 0.5) * k);
  EASE.s = 0.5 + t / (2 * th);
  EASE.v = k * (1 - t * t) / (2 * th);
  return EASE;
}

function pickClassIdx(laneBusy, rng) {
  const w = [];
  for (let c = 0; c < 6; c++) {
    const mix = lerp(1 - c / 5, c / 5, laneBusy);
    w[c] = Math.pow(Math.max(0.001, mix), CLASS_MIX_CURVE * 3 + 0.2);
  }
  const tot = w.reduce((a, b) => a + b, 0);
  let r = rng.next() * tot;
  for (let c = 0; c < 6; c++) { r -= w[c]; if (r <= 0) return c; }
  return 5;
}

function isGnG(id) {
  const b = sysApi.getData().bodies[id];
  return !!b && id.startsWith('gas-n-gripe') && b.type === 'station';
}

/* Map seconds per lap; ships visibly spin with a dock that laps faster */
const DOCK_LAP_MIN = 8, DOCK_LAP_FLOOR = 4;
const lapOf = (id) => sysApi.getBodyMeta(id)?.orbital?.period ?? Infinity;

/* Keyed by root id, except starAvoid, which is keyed by star id. Ships never dock at stars. */
let dockTarget = new Map();
let dockCount = new Map();
let starAvoid = new Map();
let xBoost = new Map();
function buildDockTargets() {
  const bodies = sysApi.getData().bodies;
  dockTarget = new Map();
  dockCount = new Map();
  starAvoid = new Map();
  xBoost = new Map();
  for (const id in bodies) {
    const b = bodies[id];
    if (b.class === 'X' || b.stats?.class === 'X') {
      const xr = rootOf(bodies, id);
      xBoost.set(xr, (xBoost.get(xr) || 0) + 1);
    }
    if (b.type === 'star') {
      const bm = sysApi.getBodyMeta(id);
      /* mkRadius is the size the star renders at */
      if (bm) starAvoid.set(id, STAR_MARKER_R * bm.instanceScale * (bm.mkRadius || 1) * STAR_AVOID_K);
      continue;
    }
    if (b.tags?.includes('destroyed')) continue;
    const dockable = b.type === 'station' || ((b.type === 'planet' || b.type === 'moon') && b.parentId);
    if (!dockable) continue;
    const r = rootOf(bodies, id);
    dockCount.set(r, (dockCount.get(r) || 0) + 1);
    const cur = dockTarget.get(r);
    // Stations win, then the slower lap up to the minimum, then the last declared
    const slowEnough = Math.min(lapOf(id), DOCK_LAP_MIN) >= Math.min(lapOf(cur), DOCK_LAP_MIN);
    if (!cur || b.type === 'station' || (bodies[cur].type !== 'station' && slowEnough)) dockTarget.set(r, id);
  }
}

function xMultOf(rootId) {
  return Math.pow(1.5, xBoost.get(rootId) || 0);
}

/* w must fade out at the route's ends, since docks can orbit inside the avoidance sphere */
function arcOverStar(pos, base, starId, w) {
  const avoidR = starAvoid.get(starId);
  if (!avoidR || w <= 0) return;
  const S = sysApi.getBodyWorldPos(starId);
  if (!S) return;
  const dx = pos[base] - S.x, dz = pos[base + 2] - S.z;
  const d = Math.hypot(dx, dz);
  if (d >= avoidR) return;
  const push = (avoidR - d) * w;
  if (d < 1e-3) { pos[base] += push; return; }
  pos[base] += (dx / d) * push;
  pos[base + 2] += (dz / d) * push;
}
function dockFor(id) {
  return dockTarget.get(rootOf(sysApi.getData().bodies, id)) || null;
}

function trafficMultOf(rootId) {
  const t = sysApi.getData().bodies[rootId]?.stats?.traffic;
  return t == null ? 1 : t;
}
/* Dockless systems anchor at the star's limb; a lone planet or moon takes traders only */
function laneDockValid(id) {
  const bodies = sysApi.getData().bodies;
  const root = rootOf(bodies, id);
  const d = dockTarget.get(root);
  if (!d) return starAvoid.has(root) ? { id: root, anchor: true } : null;
  if (bodies[d].type !== 'station' && (dockCount.get(root) || 0) < 2) return null;
  return { id: d, anchor: false };
}

function anchorInto(out, starId, tx, tz) {
  const S = sysApi.getBodyWorldPos(starId);
  if (!S) return null;
  const R = starAvoid.get(starId) || 3;
  const dx = tx - S.x, dz = tz - S.z;
  const d = Math.hypot(dx, dz) || 1;
  out.x = S.x + (dx / d) * R;
  out.y = S.y;
  out.z = S.z + (dz / d) * R;
  return out;
}

/* Takes both draws even when unused, so the rng stream never shifts */
function dwellFor(isGng, magDraw, gngDraw) {
  const base = lerp(DWELL_MIN, DWELL_MAX, magDraw);
  if (!isGng) return base;
  return gngDraw < 0.5 ? 0 : base * 0.1;
}

function rootOf(bodies, id) {
  const meta = sysApi.getBodyMeta(id, bodies);
  if (meta) return meta.rootId;
  let cur = id, guard = 0;
  while (bodies[cur] && bodies[cur].parentId && guard++ < 16) cur = bodies[cur].parentId;
  return cur;
}

let sysPopByRoot = new Map();
let sysMaxPop = 0;
function buildSystemList() {
  const bodies = sysApi.getData().bodies;
  sysPopByRoot = new Map();
  for (const id in bodies) {
    const p = bodies[id]?.stats?.population;
    if (p == null) continue;
    const r = rootOf(bodies, id);
    sysPopByRoot.set(r, (sysPopByRoot.get(r) || 0) + p);
  }
  sysMaxPop = 0;
  for (const v of sysPopByRoot.values()) if (v > sysMaxPop) sysMaxPop = v;
  const list = [];
  for (const id in bodies) {
    const b = bodies[id];
    if (!b.position || b.parentId || b.type !== 'star') continue;
    list.push({ x: b.position.x, z: b.position.z, pop: sysMaxPop > 0 ? (sysPopByRoot.get(id) || 0) / sysMaxPop : 0 });
  }
  return list;
}

function buildLaneDensity(sysList, snapshot) {
  const hyperlanes = Object.values(sysApi.getData().hyperlanes);
  const avgSpeed = Math.max(1, (SPEED_MIN + SPEED_MAX) / 2);
  const avgDwell = (DWELL_MIN + DWELL_MAX) / 2;
  const lanes = [];
  for (const hl of hyperlanes) {
    const dockA = laneDockValid(hl.fromId);
    const dockB = laneDockValid(hl.toId);
    if (!dockA || !dockB) continue;
    const a = snapshot.get(dockA.id);
    const b = snapshot.get(dockB.id);
    if (!a || !b) continue;
    const mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2;
    const near = sysList
      .map((s) => ({ d: (s.x - mx) * (s.x - mx) + (s.z - mz) * (s.z - mz), p: s.pop }))
      .sort((p, q) => p.d - q.d).slice(0, 3);
    const meanPop = near.reduce((s, o) => s + o.p, 0) / Math.max(1, near.length);
    const base = meanPop * GLOBAL_RATE;
    const dCore = Math.hypot(mx, mz);
    const mult = lerp(1.25, 0.75, smoothstepCPU(0, MAX_CORE_DIST, dCore));
    const rootA = rootOf(sysApi.getData().bodies, hl.fromId);
    const rootB = rootOf(sysApi.getData().bodies, hl.toId);
    const bods = sysApi.getData().bodies;
    const ghostA = bods[dockA.id].type !== 'station' && !sysPopByRoot.get(rootA) ? 0.2 : 1;
    const ghostB = bods[dockB.id].type !== 'station' && !sysPopByRoot.get(rootB) ? 0.2 : 1;
    const eff = base * mult * trafficMultOf(rootA) * trafficMultOf(rootB) * ghostA * ghostB
      * xMultOf(rootA) * xMultOf(rootB);
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    const count = clamp(Math.round(eff * (len / avgSpeed + avgDwell)), 0, MAX_PER_LANE);
    lanes.push({ dockA, dockB, rootA, rootB, len, eff, count });
  }
  return lanes;
}

function buildTraffic() {
  const regular = instanceHandles.filter((h) => !h.sheet.isCustom);
  const customHandle = instanceHandles.find((h) => h.sheet.isCustom) || null;
  if (regular.length === 0) return;

  const sysList = buildSystemList();
  if (sysList.length === 0) return;
  const snapshot = sysApi.flattenPositions(0);
  const lanes = buildLaneDensity(sysList, snapshot);
  const maxEff = Math.max(1e-6, ...lanes.map((l) => l.eff));

  const pending = [];
  lanes.forEach((lane, li) => {
    if (lane.count === 0) return;
    const laneBusy = clamp(lane.eff / maxEff, 0, 1);
    const gngA = isGnG(lane.dockA.id);
    const gngB = isGnG(lane.dockB.id);
    const rng = createRng((TRAFFIC_SEED ^ Math.imul(li + 1, 40503)) | 0);
    for (let k = 0; k < lane.count; k++) {
      const cidx = pickClassIdx(laneBusy, rng);
      const dir = rng.next() < 0.5 ? 1 : -1;
      const offBase = rng.gauss() * LANE_SCATTER;
      const grey = 0.55 + rng.next() * 0.45;
      const speed = lerp(SPEED_MIN, SPEED_MAX, rng.next());
      const dwellA = dwellFor(gngA, rng.next(), rng.next());
      const dwellB = dwellFor(gngB, rng.next(), rng.next());
      const customD = rng.next(), customPick = rng.next();
      const sheetDraw = rng.next(), shipDraw = rng.next();
      const phase = rng.next();

      let handle, win, isCustom, aspect, nozV = -1;
      if (customHandle && customD < CUSTOM_RATE) {
        const wins = customHandle.sheet.customWindows;
        const wi = Math.min(wins.length - 1, (customPick * wins.length) | 0);
        win = wins[wi];
        const size = customHandle.sheet.size;
        aspect = (win[3] * size.h) / Math.max(1e-3, win[2] * size.w);
        handle = customHandle; isCustom = 1;
      } else {
        handle = regular[Math.min(regular.length - 1, (sheetDraw * regular.length) | 0)];
        const meta = handle.sheet.meta;
        const keys = CLASS_IDS.filter((id) => meta.classes[id]);
        const classId = keys.length ? keys[Math.min(keys.length - 1, cidx)] : Object.keys(meta.classes)[0];
        const c = meta.classes[classId];
        const shipIdx = Math.min((c.count || 1) - 1, (shipDraw * (c.count || 1)) | 0);
        win = computeWindow(meta, handle.sheet.size, classId, shipIdx);
        aspect = c.shipH / Math.max(1, c.shipW);
        nozV = nozzleV(meta, handle.sheet.size, classId, shipIdx);
        isCustom = 0;
      }
      const worldWidth = win[2] * handle.sheet.size.w * SHIP_PIXEL_SCALE;
      pending.push({
        cidx, handle, nozV, fromDock: lane.dockA.id, toDock: lane.dockB.id,
        fromAnchor: lane.dockA.anchor, toAnchor: lane.dockB.anchor,
        starA: lane.rootA, starB: lane.rootB,
        dir, offBase, speed, travel: lane.len / speed, dwellA, dwellB, phase,
        scale: worldWidth, win, grey, isCustom, aspect
      });
    }
  });

  // Slot order is draw order, so the smallest ships land on top
  pending.sort((a, b) => b.cidx - a.cidx);

  const perSheet = new Map();
  if (offLaneHandle) perSheet.set(offLaneHandle, offLaneHandle.reserved || 0);
  for (const p of pending) {
    const h = p.handle;
    const used = perSheet.get(h) || 0;
    if (used >= h.capacity) continue;
    const slot = used; perSheet.set(h, used + 1);
    const base = slot * 4;
    h.posArr[base] = 0; h.posArr[base + 1] = 0; h.posArr[base + 2] = 0; h.posArr[base + 3] = 0;
    h.spriteArr.set(p.win, base);
    h.trailArr[slot] = p.nozV;
    h.tintArr[base] = p.grey; h.tintArr[base + 1] = p.isCustom;
    h.tintArr[base + 2] = 0; h.tintArr[base + 3] = p.aspect;
    trafficShips.push({
      handle: h, slot, fromDock: p.fromDock, toDock: p.toDock,
      fromAnchor: p.fromAnchor, toAnchor: p.toAnchor, starA: p.starA, starB: p.starB,
      dir: p.dir, offBase: p.offBase, travel: p.travel, dwellA: p.dwellA, dwellB: p.dwellB,
      phase: p.phase, scale: p.scale, lx: 0, ly: 0, lz: 0, sx: 0, sy: 0, sz: 0, hidden: true
    });
  }

  for (const [h, n] of perSheet) {
    h.setCount(n);
    h.dirtySprite(); h.dirtyTint(); h.dirtyPos();
  }
  trafficReady = trafficShips.length > 0;
}

function pickOffLaneHandle() {
  offLaneHandle = instanceHandles.find((h) => !h.sheet.isCustom) || null;
  if (offLaneHandle) offLaneHandle.reserved = OFFLANE_RESERVE;
}

function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

/* Returns the ship's world scale */
function packOffLaneSlot(slot, classPool, rng) {
  const meta = offLaneHandle.sheet.meta;
  const keys = classPool.filter((id) => meta.classes[id]);
  const pool = keys.length ? keys : Object.keys(meta.classes);
  const classId = pool[Math.min(pool.length - 1, (rng.next() * pool.length) | 0)];
  const c = meta.classes[classId];
  const shipIdx = Math.min((c.count || 1) - 1, (rng.next() * (c.count || 1)) | 0);
  const win = computeWindow(meta, offLaneHandle.sheet.size, classId, shipIdx);
  const base = slot * 4;
  offLaneHandle.spriteArr.set(win, base);
  offLaneHandle.trailArr[slot] = nozzleV(meta, offLaneHandle.sheet.size, classId, shipIdx);
  offLaneHandle.tintArr[base] = 0.55 + rng.next() * 0.45;
  offLaneHandle.tintArr[base + 1] = 0;
  offLaneHandle.tintArr[base + 3] = c.shipH / Math.max(1, c.shipW);
  return win[2] * offLaneHandle.sheet.size.w * SHIP_PIXEL_SCALE;
}

function getSystemBodyIds(rootId) {
  const bodies = sysApi.getData().bodies;
  const members = sysApi.getSystemMembers(rootId);
  // rootOf's walk stops at 16 parents, so its root may still have one
  if (members && rootOf(bodies, rootId) === rootId) {
    return members.filter(id => bodies[id].type !== 'star' && !bodies[id].tags?.includes('destroyed'));
  }
  const ids = [];
  for (const id in bodies) {
    if (bodies[id].type === 'star' || bodies[id].tags?.includes('destroyed')) continue;
    if (id === rootId || rootOf(bodies, id) === rootId) ids.push(id);
  }
  return ids;
}

function reseedShuttlePool(rootId) {
  const systemIds = getSystemBodyIds(rootId);
  shuttleBodyIds = [DOCK_LAP_MIN, DOCK_LAP_FLOOR]
    .map((lap) => systemIds.filter((id) => lapOf(id) >= lap))
    .find((ids) => ids.length > 1) ?? systemIds;
  shuttlePool = [];
  /* Before the early returns, or the previous system's ships stay frozen on screen */
  if (offLaneHandle) {
    for (let i = 0; i < SHUTTLE_POOL_SIZE; i++) offLaneHandle.posArr[i * 4 + 3] = 0;
    offLaneHandle.dirtyPos();
  }
  if (!offLaneHandle || shuttleBodyIds.length < 2 || trafficMultOf(rootId) < SHUTTLE_TRAFFIC_MIN) {
    shuttleActive = false;
    return;
  }

  const bodies = sysApi.getData().bodies;
  let occupied = 0;
  for (const id of systemIds) if (bodies[id]?.stats?.population > 0) occupied++;
  const popNorm = sysMaxPop > 0 ? (sysPopByRoot.get(rootId) || 0) / sysMaxPop : 0;
  const rp = bodies[rootId]?.position;
  const coreMult = lerp(1.25, 0.75, smoothstepCPU(0, MAX_CORE_DIST, rp ? Math.hypot(rp.x, rp.z) : MAX_CORE_DIST));
  const active = clamp(Math.round(
    SHUTTLE_POOL_SIZE * (coreMult / 1.25) * (0.2 + 0.8 * popNorm) * Math.min(1, occupied / 3)
    * trafficMultOf(rootId) * xMultOf(rootId)
  ), 0, SHUTTLE_POOL_SIZE);
  if (active === 0) { shuttleActive = false; return; }

  const rng = createRng((SHUTTLE_SEED ^ Math.imul(hashStr(rootId) + 1, 40503)) | 0);
  for (let i = 0; i < active; i++) {
    const scale = packOffLaneSlot(i, ['C-0', 'C-I'], rng);
    shuttlePool.push({
      slot: i,
      baseIdx: (rng.next() * shuttleBodyIds.length) | 0,
      travel: lerp(SHUTTLE_TRAVEL_MIN, SHUTTLE_TRAVEL_MAX, rng.next()),
      dwell: lerp(SHUTTLE_DWELL_MIN, SHUTTLE_DWELL_MAX, rng.next()),
      phase: rng.next(),
      scale, lx: 0, ly: 0, lz: 0, sx: 0, sy: 0, sz: 0, hidden: true
    });
  }
  offLaneHandle.dirtySprite();
  offLaneHandle.dirtyTint();
  shuttleActive = true;
}

function hideShuttlePool() {
  shuttleActive = false;
  shuttleBodyIds = [];
  shuttlePool = [];
  if (!offLaneHandle) return;
  for (let i = 0; i < SHUTTLE_POOL_SIZE; i++) offLaneHandle.posArr[i * 4 + 3] = 0;
  offLaneHandle.dirtyPos();
}

function updateShuttlePool(wt) {
  if (!offLaneHandle) return;
  const focusedId = sysApi.getFocusedSystemId ? sysApi.getFocusedSystemId() : null;
  const rootId = focusedId ? rootOf(sysApi.getData().bodies, focusedId) : null;
  if (rootId !== shuttleFocusRoot) {
    shuttleFocusRoot = rootId;
    if (rootId) reseedShuttlePool(rootId); else hideShuttlePool();
  }
  if (!shuttleActive) return;

  const pos = offLaneHandle.posArr;
  const n = shuttleBodyIds.length;
  for (let i = 0; i < shuttlePool.length; i++) {
    const o = shuttlePool[i];
    const period = 2 * o.travel + 2 * o.dwell;
    const ttTotal = wt + o.phase * period;
    const lap = Math.floor(ttTotal / period);
    const destIdx = (o.baseIdx + 1 + (lap % Math.max(1, n - 1))) % n;
    const A = sysApi.getBodyWorldPos(shuttleBodyIds[o.baseIdx]);
    const B = sysApi.getBodyWorldPos(shuttleBodyIds[destIdx]);
    const base = o.slot * 4;
    if (!A || !B) { pos[base + 3] = 0; o.hidden = true; continue; }

    const tt = ttTotal % period;
    let headingOut, ul;
    if (tt < o.travel) { headingOut = true; ul = tt / o.travel; }
    else if (tt < o.travel + o.dwell) { pos[base + 3] = 0; o.hidden = true; continue; }
    else if (tt < 2 * o.travel + o.dwell) { headingOut = false; ul = (tt - o.travel - o.dwell) / o.travel; }
    else { pos[base + 3] = 0; o.hidden = true; continue; }

    easeJump(ul, SHUTTLE_EASE_K);
    const u = headingOut ? EASE.s : 1 - EASE.s;
    pos[base] = A.x + (B.x - A.x) * u;
    pos[base + 1] = A.y + (B.y - A.y) * u;
    pos[base + 2] = A.z + (B.z - A.z) * u;
    pos[base + 3] = o.scale * smoothstepCPU(0, 0.06, ul) * (1 - smoothstepCPU(0.94, 1, ul));
    arcOverStar(pos, base, shuttleFocusRoot, smoothstepCPU(0, 0.2, ul) * (1 - smoothstepCPU(0.8, 1, ul)));

    const mot = offLaneHandle.motionArr;
    const mdx = pos[base] - o.lx, mdy = pos[base + 1] - o.ly, mdz = pos[base + 2] - o.lz;
    const md = Math.hypot(mdx, mdy, mdz);
    let tx3, ty3, tz3;
    if (!o.hidden && md > 1e-6) { tx3 = mdx / md; ty3 = mdy / md; tz3 = mdz / md; }
    else {
      const hx = B.x - A.x, hy = B.y - A.y, hz = B.z - A.z;
      const hl = Math.hypot(hx, hy, hz) || 1;
      const sgn = headingOut ? 1 : -1;
      tx3 = (hx / hl) * sgn; ty3 = (hy / hl) * sgn; tz3 = (hz / hl) * sgn;
    }
    if (o.hidden) { o.sx = tx3; o.sy = ty3; o.sz = tz3; }
    else {
      o.sx += (tx3 - o.sx) * turnSmooth;
      o.sy += (ty3 - o.sy) * turnSmooth;
      o.sz += (tz3 - o.sz) * turnSmooth;
      const sl = Math.hypot(o.sx, o.sy, o.sz);
      if (sl > 1e-4) { o.sx /= sl; o.sy /= sl; o.sz /= sl; }
      else { o.sx = tx3; o.sy = ty3; o.sz = tz3; }
    }
    mot[base] = o.sx; mot[base + 1] = o.sy; mot[base + 2] = o.sz;
    mot[base + 3] = Math.min(1, EASE.v / SHUTTLE_PEAK) * 0.4;
    o.lx = pos[base]; o.ly = pos[base + 1]; o.lz = pos[base + 2];
    o.hidden = false;
  }
  offLaneHandle.dirtyPos();
  offLaneHandle.dirtyMotion();
}

/* Bows away from the chord's closest approach to the black hole; the midpoint's bearing is unstable near the center */
function traderControlPoint(A, B) {
  const dx = B.x - A.x, dz = B.z - A.z, len2 = dx * dx + dz * dz;
  let t0 = len2 > 1e-9 ? -(A.x * dx + A.z * dz) / len2 : 0;
  t0 = clamp(t0, 0, 1);
  const px = A.x + t0 * dx, pz = A.z + t0 * dz;
  const d0 = Math.hypot(px, pz);
  let dirX, dirZ;
  if (d0 > 1e-3) { dirX = px / d0; dirZ = pz / d0; }
  else { const len = Math.sqrt(len2) || 1; dirX = -dz / len; dirZ = dx / len; }
  const shortfall = Math.max(0, (BH_EXCLUSION + BOW_MARGIN) - d0);
  const push = shortfall * BOW_SAFETY + BOW_FLAT;
  const mx = (A.x + B.x) / 2, mz = (A.z + B.z) / 2;
  return { x: mx + dirX * push, y: (A.y + B.y) / 2, z: mz + dirZ * push };
}

function bezierArcLength(A, C, B) {
  const STEPS = 16;
  let len = 0, px = A.x, py = A.y, pz = A.z;
  for (let i = 1; i <= STEPS; i++) {
    const t = i / STEPS, u = 1 - t;
    const x = u * u * A.x + 2 * u * t * C.x + t * t * B.x;
    const y = u * u * A.y + 2 * u * t * C.y + t * t * B.y;
    const z = u * u * A.z + 2 * u * t * C.z + t * t * B.z;
    len += Math.hypot(x - px, y - py, z - pz);
    px = x; py = y; pz = z;
  }
  return len;
}

function buildTraders() {
  traderShips = [];
  if (!offLaneHandle || !sysApi) return;
  const bodies = sysApi.getData().bodies;
  const roots = [];
  for (const id in bodies) {
    const b = bodies[id];
    if (b.type === 'star' && !b.parentId && b.position) roots.push(id);
  }
  if (roots.length < 2) return;

  const linked = new Set();
  for (const hl of Object.values(sysApi.getData().hyperlanes)) {
    const a = rootOf(bodies, hl.fromId), b = rootOf(bodies, hl.toId);
    linked.add(a + '|' + b); linked.add(b + '|' + a);
  }
  const candidates = [];
  for (let i = 0; i < roots.length; i++) {
    for (let j = i + 1; j < roots.length; j++) {
      if (linked.has(roots[i] + '|' + roots[j])) continue;
      if (!dockTarget.get(roots[i]) || !dockTarget.get(roots[j])) continue;
      candidates.push([roots[i], roots[j]]);
    }
  }
  if (candidates.length === 0) return;

  const rng = createRng(TRADER_SEED);
  for (let i = candidates.length - 1; i > 0; i--) {
    const j = (rng.next() * (i + 1)) | 0;
    const tmp = candidates[i]; candidates[i] = candidates[j]; candidates[j] = tmp;
  }
  const n = Math.min(TRADER_COUNT, candidates.length);

  for (let i = 0; i < n; i++) {
    const [fromRoot, toRoot] = candidates[i];
    const A = bodies[fromRoot].position, B = bodies[toRoot].position;
    const ctrl = traderControlPoint(A, B);
    const pathLen = bezierArcLength(A, ctrl, B);
    const speed = lerp(TRADER_SPEED_MIN, TRADER_SPEED_MAX, rng.next());
    const scale = packOffLaneSlot(SHUTTLE_POOL_SIZE + i, ['C-I', 'C-II', 'C-III'], rng);
    traderShips.push({
      slot: SHUTTLE_POOL_SIZE + i, fromDock: dockTarget.get(fromRoot), toDock: dockTarget.get(toRoot),
      starA: fromRoot, starB: toRoot, ctrl,
      travel: pathLen / Math.max(0.01, speed),
      dwellA: lerp(TRADER_DWELL_MIN, TRADER_DWELL_MAX, rng.next()),
      dwellB: lerp(TRADER_DWELL_MIN, TRADER_DWELL_MAX, rng.next()),
      dir: rng.next() < 0.5 ? 1 : -1,
      phase: rng.next(),
      scale, lx: 0, ly: 0, lz: 0, sx: 0, sy: 0, sz: 0, hidden: true
    });
  }
  offLaneHandle.dirtySprite();
  offLaneHandle.dirtyTint();
  tradersReady = traderShips.length > 0;
}

/* o.ctrl is canonical (unrotated), so it is rotated every frame to follow the endpoints */
function updateTraders(wt) {
  if (!tradersReady || !offLaneHandle) return;
  const pos = offLaneHandle.posArr;
  for (let i = 0; i < traderShips.length; i++) {
    const o = traderShips[i];
    const A = sysApi.getBodyWorldPos(o.fromDock);
    const B = sysApi.getBodyWorldPos(o.toDock);
    const base = o.slot * 4;
    if (!A || !B) { pos[base + 3] = 0; o.hidden = true; continue; }
    const ctrl = sysApi.canonicalToRotatedInto(ROT, o.ctrl.x, o.ctrl.z, wt);

    const period = 2 * o.travel + o.dwellA + o.dwellB;
    const startOff = o.dir < 0 ? o.travel + o.dwellB : 0;
    const tt = (startOff + o.phase * period + wt) % period;

    let headingAB, ul;
    if (tt < o.travel) { headingAB = true; ul = tt / o.travel; }
    else if (tt < o.travel + o.dwellB) { pos[base + 3] = 0; o.hidden = true; continue; }
    else if (tt < 2 * o.travel + o.dwellB) { headingAB = false; ul = (tt - o.travel - o.dwellB) / o.travel; }
    else { pos[base + 3] = 0; o.hidden = true; continue; }

    easeJump(ul, TRADER_EASE_K);
    const t = headingAB ? EASE.s : 1 - EASE.s;
    const u = 1 - t;
    pos[base] = u * u * A.x + 2 * u * t * ctrl.x + t * t * B.x;
    pos[base + 1] = u * u * A.y + 2 * u * t * o.ctrl.y + t * t * B.y;
    pos[base + 2] = u * u * A.z + 2 * u * t * ctrl.z + t * t * B.z;
    pos[base + 3] = o.scale * smoothstepCPU(0, 0.04, ul) * (1 - smoothstepCPU(0.96, 1, ul));
    const arcW = smoothstepCPU(0, 0.15, ul) * (1 - smoothstepCPU(0.85, 1, ul));
    arcOverStar(pos, base, o.starA, arcW);
    arcOverStar(pos, base, o.starB, arcW);

    const mot = offLaneHandle.motionArr;
    const mdx = pos[base] - o.lx, mdy = pos[base + 1] - o.ly, mdz = pos[base + 2] - o.lz;
    const md = Math.hypot(mdx, mdy, mdz);
    let tx3, ty3, tz3;
    if (!o.hidden && md > 1e-6) { tx3 = mdx / md; ty3 = mdy / md; tz3 = mdz / md; }
    else {
      const hx = B.x - A.x, hy = B.y - A.y, hz = B.z - A.z;
      const hl = Math.hypot(hx, hy, hz) || 1;
      const sgn = headingAB ? 1 : -1;
      tx3 = (hx / hl) * sgn; ty3 = (hy / hl) * sgn; tz3 = (hz / hl) * sgn;
    }
    if (o.hidden) { o.sx = tx3; o.sy = ty3; o.sz = tz3; }
    else {
      o.sx += (tx3 - o.sx) * turnSmooth;
      o.sy += (ty3 - o.sy) * turnSmooth;
      o.sz += (tz3 - o.sz) * turnSmooth;
      const sl = Math.hypot(o.sx, o.sy, o.sz);
      if (sl > 1e-4) { o.sx /= sl; o.sy /= sl; o.sz /= sl; }
      else { o.sx = tx3; o.sy = ty3; o.sz = tz3; }
    }
    mot[base] = o.sx; mot[base + 1] = o.sy; mot[base + 2] = o.sz;
    mot[base + 3] = Math.min(1, EASE.v / TRADER_PEAK) * 0.5;
    o.lx = pos[base]; o.ly = pos[base + 1]; o.lz = pos[base + 2];
    o.hidden = false;
  }
  offLaneHandle.dirtyPos();
  offLaneHandle.dirtyMotion();
}

/* Both atlases share one layout, so the detail image draws straight over the hull */
function compositeDerelictHull(hullImg, detailImg) {
  const canvas = document.createElement('canvas');
  canvas.width = hullImg.width; canvas.height = hullImg.height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(hullImg, 0, 0);
  ctx.globalAlpha = DERELICT_DETAIL_ALPHA;
  ctx.drawImage(detailImg, 0, 0);
  ctx.globalAlpha = 1;
  const tex = new THREE.CanvasTexture(canvas);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  return tex;
}

async function loadDerelictSheets() {
  const sheets = [];
  for (let i = 0; i < MAX_SHEETS; i++) {
    const suffix = i === 0 ? '' : '-' + i;
    const meta = await probeJSON(DERELICTS_DIR + META_BASE + suffix + '.json');
    if (!meta) break;
    try {
      const hullImg = await loadImage(DERELICTS_DIR + HULL_BASE + suffix + '.png');
      let detailImg = null;
      try { detailImg = await loadImage(DERELICTS_DIR + ENGINE_BASE + suffix + '.png'); } catch {}
      const hullTex = detailImg ? compositeDerelictHull(hullImg, detailImg) : texFromImage(hullImg);
      sheets.push({ hullTex, engineTex: null, isCustom: false, meta, size: { w: hullImg.width, h: hullImg.height } });
    } catch {
      console.warn('ships: derelict atlas trio incomplete for suffix', suffix || '(none)');
    }
  }
  return sheets;
}

function findIsolatedBodies(rng, want) {
  const bodies = sysApi.getData().bodies;
  const roots = [];
  for (const id in bodies) {
    const b = bodies[id];
    if (b.type === 'star' && !b.parentId && b.position) roots.push({ id, x: b.position.x, z: b.position.z, iso: Infinity });
  }
  for (const r of roots) {
    for (const o of roots) {
      if (o === r) continue;
      const dx = o.x - r.x, dz = o.z - r.z, d = dx * dx + dz * dz;
      if (d < r.iso) r.iso = d;
    }
  }
  roots.sort((a, b) => b.iso - a.iso);

  const result = [];
  for (const r of roots) {
    if (result.length >= want) break;
    const kids = [];
    for (const id in bodies) {
      const b = bodies[id];
      if (!b.parentId) continue;
      if (b.tags?.includes('destroyed')) continue;
      if (lapOf(id) < DOCK_LAP_FLOOR) continue;
      if (rootOf(bodies, id) === r.id && (b.type === 'planet' || b.type === 'moon')) kids.push(id);
    }
    if (kids.length === 0) continue;
    const parentId = kids[Math.min(kids.length - 1, (rng.next() * kids.length) | 0)];
    result.push({ parentId, fbx: r.x, fbz: r.z });
  }
  return result;
}

/* Unlike traffic, wrecks scatter differently on every load */
function buildDerelicts() {
  if (derelictHandles.length === 0) return;
  const rng = createRng((Math.floor(Math.random() * 0xffffffff)) | 0);
  const perSheet = new Map();

  const packDerelict = (motion) => {
    const handle = derelictHandles[Math.min(derelictHandles.length - 1, (rng.next() * derelictHandles.length) | 0)];
    const meta = handle.sheet.meta;
    const keys = CLASS_IDS.filter((id) => meta.classes[id]);
    const classId = keys.length ? keys[Math.min(keys.length - 1, (rng.next() * keys.length) | 0)] : Object.keys(meta.classes)[0];
    const c = meta.classes[classId];
    const shipIdx = Math.min((c.count || 1) - 1, (rng.next() * (c.count || 1)) | 0);
    const win = computeWindow(meta, handle.sheet.size, classId, shipIdx);
    const used = perSheet.get(handle) || 0;
    if (used >= handle.capacity) return;
    perSheet.set(handle, used + 1);
    const base = used * 4;
    handle.posArr[base] = 0; handle.posArr[base + 1] = 0; handle.posArr[base + 2] = 0; handle.posArr[base + 3] = 0;
    handle.spriteArr.set(win, base);
    handle.tintArr[base] = DERELICT_GREY_MIN + rng.next() * (DERELICT_GREY_MAX - DERELICT_GREY_MIN);
    handle.tintArr[base + 1] = 0; handle.tintArr[base + 2] = 0;
    handle.tintArr[base + 3] = c.shipH / Math.max(1, c.shipW);
    motion.handle = handle;
    motion.slot = used;
    motion.scale = win[2] * handle.sheet.size.w * SHIP_PIXEL_SCALE
      * lerp(DERELICT_SCALE_MIN, DERELICT_SCALE_MAX, rng.next());
    motion.sp = (rng.next() < 0.5 ? -1 : 1) * lerp(DERELICT_SPIN_MIN, DERELICT_SPIN_MAX, rng.next());
    motion.sph = rng.next() * TAU;
    derelictShips.push(motion);
  };

  /* Canon: a wreck always orbits among Blue Watcher's moons */
  let guaranteed = 0;
  const bodies = sysApi ? sysApi.getData().bodies : null;
  if (bodies && bodies['osminok-iv']) {
    const os = bodies['osminok'];
    packDerelict({
      mode: 'orbiter', parentId: 'osminok-iv',
      fbx: os?.position?.x || 0, fbz: os?.position?.z || 0,
      orbR: 4 + rng.next() * 4, orbW: 0.03 + rng.next() * 0.05,
      ph0: rng.next() * TAU, yOff: (rng.next() - 0.5) * 2
    });
    guaranteed = 1;
  }

  const iso = sysApi ? findIsolatedBodies(rng, DERELICT_ORBITERS) : [];
  const orbiterN = Math.min(DERELICT_ORBITERS, iso.length);
  const drifterN = DERELICT_COUNT - DERELICT_PARKED - orbiterN - guaranteed;

  for (let i = 0; i < DERELICT_PARKED; i++) {
    const r = BELT_INNER + (BELT_OUTER - BELT_INNER) * Math.pow(rng.next(), 0.7);
    const th = rng.next() * TAU;
    const rd = smoothstepCPU(BELT_INNER, BELT_PEAK_LO, r) * (1 - smoothstepCPU(BELT_PEAK_HI, BELT_OUTER, r));
    /* The rocks hide anything in their plane, so most wrecks float above or below it */
    const buried = rng.next() < 0.25;
    const y = buried
      ? rng.gauss() * (3 + 5 * rd)
      : (rng.next() < 0.5 ? -1 : 1) * (18 + rng.next() * 14) + rng.gauss() * 2;
    packDerelict({
      mode: 'parked', cx: r * Math.cos(th), cz: r * Math.sin(th), y,
      ph0: rng.next() * TAU, ph1: rng.next() * TAU, ph2: rng.next() * TAU
    });
  }

  for (let i = 0; i < drifterN; i++) {
    const r = DRIFT_MIN_R + (DRIFT_MAX_R - DRIFT_MIN_R) * Math.pow(rng.next(), 0.6);
    const th = rng.next() * TAU;
    const sp = 0.05 + rng.next() * 0.1, dth = rng.next() * TAU;
    packDerelict({
      mode: 'drifter', cx: r * Math.cos(th), cz: r * Math.sin(th), y: rng.gauss() * 4,
      vx: Math.cos(dth) * sp, vz: Math.sin(dth) * sp, vy: (rng.next() - 0.5) * 0.04
    });
  }

  for (let i = 0; i < orbiterN; i++) {
    packDerelict({
      mode: 'orbiter', parentId: iso[i].parentId, fbx: iso[i].fbx, fbz: iso[i].fbz,
      orbR: ORBIT_R_MIN + rng.next() * (ORBIT_R_MAX - ORBIT_R_MIN),
      orbW: 0.05 + rng.next() * 0.1, ph0: rng.next() * TAU, yOff: (rng.next() - 0.5) * 3
    });
  }

  for (const [h, n] of perSheet) {
    h.setCount(n);
    h.dirtySprite(); h.dirtyTint(); h.dirtyPos();
  }
  derelictReady = derelictShips.length > 0;
}

export async function init(lightmapTexture, systemsApi) {
  sysApi = systemsApi;
  shipGroup = new THREE.Group();
  shipGroup.renderOrder = 7; // above body detail (3–6) and the lines (6)
  systemsApi.markerScene.add(shipGroup);
  const found = [];

  for (let i = 0; i < MAX_SHEETS; i++) {
    const suffix = i === 0 ? '' : '-' + i;
    const meta = await probeJSON(SHIPS_DIR + META_BASE + suffix + '.json');
    if (!meta) break;
    try {
      const hullImg = await loadImage(SHIPS_DIR + HULL_BASE + suffix + '.png');
      const engineImg = await loadImage(SHIPS_DIR + ENGINE_BASE + suffix + '.png');
      found.push({
        hullTex: texFromImage(hullImg),
        engineTex: texFromImage(engineImg),
        isCustom: false,
        meta,
        size: { w: hullImg.width, h: hullImg.height }
      });
    } catch {
      console.warn('ships: atlas trio incomplete for suffix', suffix || '(none)');
    }
  }

  const custom = await loadCustomSheet();
  if (custom) found.push(custom);

  const derelictSheets = await loadDerelictSheets();
  if (found.length === 0 && derelictSheets.length === 0) return;

  for (const sheet of found) instanceHandles.push(buildSheetMeshes(sheet, lightmapTexture));
  pickOffLaneHandle();
  if (sysApi) buildDockTargets();
  if (sysApi) buildTraffic();
  if (sysApi) buildTraders();
  /* buildTraffic() can return before it claims the reserved slots */
  if (offLaneHandle && offLaneHandle.hullGeo.instanceCount < OFFLANE_RESERVE) {
    offLaneHandle.setCount(OFFLANE_RESERVE);
  }

  let wreckSheets = derelictSheets;
  if (wreckSheets.length === 0) {
    wreckSheets = found
      .filter((s) => !s.isCustom)
      .map((s) => ({ hullTex: s.hullTex, engineTex: null, isCustom: false, meta: s.meta, size: s.size }));
  }
  for (const sheet of wreckSheets) derelictHandles.push(buildSheetMeshes(sheet, lightmapTexture));
  if (sysApi) buildDerelicts();

  const total = found.filter((s) => !s.isCustom).length;
  console.log(`Ships: ${total} atlas + ${derelictSheets.length} derelict sheet(s)${custom ? ' + custom' : ''} loaded (fallback: ${derelictSheets.length === 0}), ${trafficShips.length} vessel(s), ${derelictShips.length} derelict(s), ${traderShips.length} trader(s)`);
}

export function update(elapsed, rotationTime) {
  if (instanceHandles.length === 0 && derelictHandles.length === 0) return;
  if (!shipsVisible) return;
  const wt = rotationTime || 0;
  const dtw = Math.min(Math.max(wt - lastWt, 0), 0.1);
  lastWt = wt;
  turnSmooth = 1 - Math.exp(-dtw * TURN_RATE);

  if (derelictReady) updateDerelicts(wt);
  updateShuttlePool(wt);
  updateTraders(wt);
  if (!trafficReady) return;

  for (let i = 0; i < trafficShips.length; i++) {
    const o = trafficShips[i];
    const base = o.slot * 4;
    const pos = o.handle.posArr, tint = o.handle.tintArr;
    let A = sysApi.getBodyWorldPos(o.fromDock);
    let B = sysApi.getBodyWorldPos(o.toDock);
    if (!A || !B) { pos[base + 3] = 0; o.hidden = true; continue; }
    if (o.fromAnchor) A = anchorInto(ANC1, o.fromDock, B.x, B.z) || A;
    if (o.toAnchor) B = anchorInto(ANC2, o.toDock, A.x, A.z) || B;

    const dx = B.x - A.x, dy = B.y - A.y, dz = B.z - A.z;
    const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (len < 1e-3) { pos[base + 3] = 0; o.hidden = true; continue; }

    /* Fixed at build time: live orbiting endpoints change the period every frame, and ships jitter */
    const travel = o.travel;
    const period = 2 * travel + o.dwellA + o.dwellB;
    const startOff = o.dir < 0 ? travel + o.dwellB : 0;
    const tt = (startOff + o.phase * period + wt) % period;

    let headingAB, ul;
    if (tt < travel) { headingAB = true; ul = tt / travel; }
    else if (tt < travel + o.dwellB) { pos[base + 3] = 0; o.hidden = true; continue; }
    else if (tt < 2 * travel + o.dwellB) { headingAB = false; ul = (tt - travel - o.dwellB) / travel; }
    else { pos[base + 3] = 0; o.hidden = true; continue; }

    easeJump(ul, JUMP_SHARPNESS);
    const u = headingAB ? EASE.s : 1 - EASE.s;
    const ux = dx / len, uy = dy / len, uz = dz / len;
    let px = -uz, pz = ux;
    let pl = Math.sqrt(px * px + pz * pz);
    if (pl < 1e-4) { px = 1; pz = 0; pl = 1; }
    px /= pl; pz /= pl;
    const taper = smoothstepCPU(0, 0.12, ul) * (1 - smoothstepCPU(0.88, 1, ul));
    const off = ((headingAB ? 1 : -1) * LANE_HALF + o.offBase) * taper;

    pos[base] = A.x + ux * len * u + px * off;
    pos[base + 1] = A.y + uy * len * u;
    pos[base + 2] = A.z + uz * len * u + pz * off;
    pos[base + 3] = o.scale * smoothstepCPU(0, 0.04, ul) * (1 - smoothstepCPU(0.96, 1, ul));
    const arcW = smoothstepCPU(0, 0.15, ul) * (1 - smoothstepCPU(0.85, 1, ul));
    arcOverStar(pos, base, o.starA, arcW);
    arcOverStar(pos, base, o.starB, arcW);

    /* The nose follows actual motion, since arcs and tapers leave the lane's direction */
    const mot = o.handle.motionArr;
    const mdx = pos[base] - o.lx, mdy = pos[base + 1] - o.ly, mdz = pos[base + 2] - o.lz;
    const md = Math.hypot(mdx, mdy, mdz);
    let tx3, ty3, tz3;
    if (!o.hidden && md > 1e-5) { tx3 = mdx / md; ty3 = mdy / md; tz3 = mdz / md; }
    else {
      const sgn = headingAB ? 1 : -1;
      tx3 = ux * sgn; ty3 = uy * sgn; tz3 = uz * sgn;
    }
    if (o.hidden) { o.sx = tx3; o.sy = ty3; o.sz = tz3; }
    else {
      o.sx += (tx3 - o.sx) * turnSmooth;
      o.sy += (ty3 - o.sy) * turnSmooth;
      o.sz += (tz3 - o.sz) * turnSmooth;
      const sl = Math.hypot(o.sx, o.sy, o.sz);
      if (sl > 1e-4) { o.sx /= sl; o.sy /= sl; o.sz /= sl; }
      else { o.sx = tx3; o.sy = ty3; o.sz = tz3; }
    }
    mot[base] = o.sx; mot[base + 1] = o.sy; mot[base + 2] = o.sz;
    mot[base + 3] = Math.min(1, EASE.v / JUMP_PEAK);
    o.lx = pos[base]; o.ly = pos[base + 1]; o.lz = pos[base + 2];
    o.hidden = false;

    if (FLASH_INTENSITY > 0) {
      const d1 = (ul - 0.1) / 0.03, d2 = (ul - 0.9) / 0.03;
      const fl = Math.exp(-d1 * d1) + Math.exp(-d2 * d2);
      tint[base + 2] = fl > 0.03 ? Math.min(1, fl * FLASH_INTENSITY) : 0;
    }
  }

  for (let s = 0; s < instanceHandles.length; s++) {
    instanceHandles[s].dirtyPos();
    instanceHandles[s].dirtyMotion();
    if (FLASH_INTENSITY > 0) instanceHandles[s].dirtyTint();
  }
}

function updateDerelicts(wt) {
  for (let i = 0; i < derelictShips.length; i++) {
    const o = derelictShips[i];
    const pos = o.handle.posArr;
    const base = o.slot * 4;
    let wx, wy, wz;

    if (o.mode === 'parked') {
      const rot = sysApi.canonicalToRotatedInto(ROT, o.cx, o.cz, wt);
      wx = rot.x + Math.sin(wt * 0.40 + o.ph0) * PARK_DRIFT_AMP;
      wy = o.y + Math.sin(wt * 0.30 + o.ph1) * PARK_DRIFT_AMP;
      wz = rot.z + Math.cos(wt * 0.35 + o.ph2) * PARK_DRIFT_AMP;
    } else if (o.mode === 'drifter') {
      const rot = sysApi.canonicalToRotatedInto(ROT, o.cx + o.vx * wt, o.cz + o.vz * wt, wt);
      wx = rot.x; wy = o.y + o.vy * wt; wz = rot.z;
    } else {
      const P = sysApi.getBodyWorldPos(o.parentId);
      if (P) {
        const a = wt * o.orbW + o.ph0;
        wx = P.x + Math.cos(a) * o.orbR; wy = P.y + o.yOff; wz = P.z + Math.sin(a) * o.orbR;
      } else {
        const rot = sysApi.canonicalToRotatedInto(ROT, o.fbx, o.fbz, wt);
        wx = rot.x; wy = o.yOff; wz = rot.z;
      }
    }

    pos[base] = wx; pos[base + 1] = wy; pos[base + 2] = wz; pos[base + 3] = o.scale;
    // Wrapped, since a growing angle loses float32 precision
    o.handle.motionArr[base + 3] = (wt * o.sp + o.sph) % TAU;
  }
  for (let h = 0; h < derelictHandles.length; h++) {
    derelictHandles[h].dirtyPos();
    derelictHandles[h].dirtyMotion();
  }
}

export function setVisible(v) {
  shipsVisible = v;
  for (const m of hullMeshes) m.visible = v;
  for (const m of engineMeshes) m.visible = v;
}

export function getInstanceArrays() {
  return instanceHandles;
}

export { computeWindow };

export function dispose() {
  for (const m of [...hullMeshes, ...engineMeshes]) {
    m.geometry.dispose();
    m.material.dispose();
  }
  shipGroup?.removeFromParent();
  shipGroup = null;
  hullMeshes = [];
  engineMeshes = [];
  instanceHandles = [];
  trafficShips = [];
  trafficReady = false;
  derelictHandles = [];
  derelictShips = [];
  derelictReady = false;
  offLaneHandle = null;
  shuttlePool = [];
  shuttleBodyIds = [];
  shuttleFocusRoot = null;
  shuttleActive = false;
  traderShips = [];
  tradersReady = false;
}
