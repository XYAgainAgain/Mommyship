import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import {
  attribute, cameraPosition, cos, cross, Discard, dot, Fn, float, If, length, max, min, mix,
  normalize, positionLocal, sin, smoothstep, step, texture, uniform, uv, varying,
  varyingProperty, vec2, vec3, vec4
} from 'three/tsl';
import { LIGHT_SPEED } from './orbital.js';
import { createShipPaths, loadShipSheets } from './ship-paths.js';
import { uploadFirst } from './upload.js';

const SHIP_STRETCH = 0.6;
const TRAIL_LEN = 6.0;         // sprite widths
const TRAIL_OPACITY = 0.85;
const LIGHTMAP_STRENGTH = 0.5;
const ALPHA_CUTOFF = 0.35;

/* Uses 7 of WebGPU's 8 vertex buffers: position, uv, and the five that makeSlots in ship-paths.js describes */

const uLightmapStrength = uniform(float(LIGHTMAP_STRENGTH));
/* Cosine, sine */
const uLightTurn = uniform(new THREE.Vector2(1, 0));

/* The fragment Fns are separate node graphs, so they must read these by name through varyingProperty */
const vSpriteUV = varying(vec2(), 'vShipSpriteUV');
const vLightXZ = varying(vec2(), 'vShipLightXZ');
const vGrey = varying(float(), 'vShipGrey');
const vFlags = varying(float(), 'vShipFlags');
const vFlash = varying(float(), 'vShipFlash');
const vTrail = varying(float(), 'vShipTrail');
const vTrailSpan = varying(float(), 'vShipTrailSpan');
const rSpriteUV = varyingProperty('vec2', 'vShipSpriteUV');
const rLightXZ = varyingProperty('vec2', 'vShipLightXZ');
const rGrey = varyingProperty('float', 'vShipGrey');
const rFlags = varyingProperty('float', 'vShipFlags');
const rFlash = varyingProperty('float', 'vShipFlash');
const rTrail = varyingProperty('float', 'vShipTrail');
const rTrailSpan = varyingProperty('float', 'vShipTrailSpan');

let shipGroup = null;
let hullMeshes = [];
let engineMeshes = [];
let fleetHandles = [];
let wreckHandles = [];
const sharedPlane = new THREE.PlaneGeometry(1, 1);

let sysApi = null;
let paths = null;
let looksSent = 0;
let shipsVisible = true;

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
  vLightXZ.assign(vec2(
    worldPos.x.mul(uLightTurn.x).add(worldPos.z.mul(uLightTurn.y)),
    worldPos.z.mul(uLightTurn.x).sub(worldPos.x.mul(uLightTurn.y))
  ));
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

  const lmUV = rLightXZ.div(1000.0).add(0.5);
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

function texFrom(img) {
  const tex = img instanceof HTMLCanvasElement ? new THREE.CanvasTexture(img) : new THREE.Texture(img);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

function buildInstancedGeometry() {
  const g = new THREE.InstancedBufferGeometry();
  g.index = sharedPlane.index;
  g.attributes.position = sharedPlane.attributes.position;
  g.attributes.uv = sharedPlane.attributes.uv;
  return g;
}

function buildSheetMeshes(slots, engineImg, lightmap) {
  const mk = (arr, n) => new THREE.InstancedBufferAttribute(arr, n);
  const attrs = { aPos: mk(slots.pos, 4), aSprite: mk(slots.sprite, 4), aTint: mk(slots.tint, 4), aMotion: mk(slots.motion, 4), aTrailV: mk(slots.trail, 1) };
  const attach = (geo) => { for (const name in attrs) geo.setAttribute(name, attrs[name]); };

  const hullGeo = buildInstancedGeometry();
  attach(hullGeo);

  const hullMat = new MeshBasicNodeMaterial();
  hullMat.positionNode = shipVert();
  hullMat.fragmentNode = shipHullFrag(texture(texFrom(slots.sheet.hull)), texture(lightmap));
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

  hullGeo.instanceCount = slots.count;

  if (engineImg) {
    const engineTex = texFrom(engineImg);
    const engineGeo = buildInstancedGeometry();
    attach(engineGeo);
    engineGeo.instanceCount = slots.count;

    const engineMat = new MeshBasicNodeMaterial();
    engineMat.positionNode = shipVert();
    engineMat.fragmentNode = shipEngineFrag(texture(engineTex));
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
    trailGeo.instanceCount = slots.count;

    const trailMat = new MeshBasicNodeMaterial();
    trailMat.positionNode = trailVert();
    trailMat.fragmentNode = trailFrag(texture(engineTex));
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
  }

  const send = (...names) => { for (const name of names) uploadFirst(attrs[name], slots.count * attrs[name].itemSize); };
  send(...Object.keys(attrs));
  return { send };
}

export async function init(lightmapTexture, systemsApi) {
  sysApi = systemsApi;
  shipGroup = new THREE.Group();
  shipGroup.renderOrder = 7; // above body detail (3–6) and the lines (6)
  systemsApi.markerScene.add(shipGroup);

  const sheets = await loadShipSheets();
  if (sheets.fleet.length === 0 && sheets.wrecks.length === 0) return;

  paths = createShipPaths({
    systems: systemsApi, sheets, where: systemsApi.getBodyWorldPos, turn: systemsApi.canonicalToRotatedInto
  });
  fleetHandles = paths.fleet.map((slots) => buildSheetMeshes(slots, slots.sheet.engine, lightmapTexture));
  wreckHandles = paths.wreckSlots.map((slots) => buildSheetMeshes(slots, null, lightmapTexture));

  const custom = sheets.fleet.some((s) => s.isCustom);
  console.log(`Ships: ${sheets.fleet.length - custom} atlas + ${sheets.wrecks.length} derelict sheet(s)${custom ? ' + custom' : ''} loaded (fallback: ${sheets.wrecks.length === 0}), ${paths.traffic.length} vessel(s), ${paths.wrecks.length} derelict(s), ${paths.traders.length} trader(s)`);
}

export function update(elapsed, rotationTime) {
  if (!paths || !shipsVisible) return;
  const wt = rotationTime || 0;
  uLightTurn.value.set(Math.cos(wt * LIGHT_SPEED), Math.sin(wt * LIGHT_SPEED));

  const focused = sysApi.getFocusedSystemId?.();
  paths.setClock(wt);
  paths.moveWrecks(wt);
  paths.moveShuttles(wt, focused ? paths.rootOf(focused) : null);
  paths.moveTraders(wt);
  paths.moveTraffic(wt);

  for (const h of wreckHandles) h.send('aPos', 'aMotion');
  for (const h of fleetHandles) h.send('aPos', 'aMotion', 'aTint');
  if (looksSent !== paths.looksRev) {
    looksSent = paths.looksRev;
    for (const h of fleetHandles) h.send('aSprite', 'aTrailV');
  }
}

export function setVisible(v) {
  shipsVisible = v;
  for (const m of hullMeshes) m.visible = v;
  for (const m of engineMeshes) m.visible = v;
}

export function dispose() {
  for (const m of [...hullMeshes, ...engineMeshes]) {
    m.geometry.dispose();
    m.material.dispose();
  }
  shipGroup?.removeFromParent();
  shipGroup = null;
  hullMeshes = [];
  engineMeshes = [];
  fleetHandles = [];
  wreckHandles = [];
  paths = null;
  looksSent = 0;
}
