import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import {
  Fn, attribute, uniform, float, max, dot, normalize, mix, step, fract, screenCoordinate, If, Discard, output,
} from 'three/tsl';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { DEFAULTS, ROLE_PART } from './station-tree.js';

// Raw /255 like station-material's hexToRgb, so both tiers start from the same palette.
function hexToRgb(hex, fallback) {
  const v = typeof hex === 'string' && /^#[0-9a-f]{6}$/i.test(hex) ? hex : fallback;
  const n = parseInt(v.slice(1), 16);
  return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255];
}

/* Diffuse-only tints need these gains to match the detail model's radiance (least-squares fit over eight lab views
   with the galaxy lights). A design's root `lodGain` trims the hull gain. */
const PAINTED_GAIN = { hull: 2.57, solar: 3.35 };

const mixRgb = (a, b, t) => a.map((x, i) => x + (b[i] - x) * t);
const scaleRgb = (a, k) => a.map((x) => x * k);

/* Flat diffuse albedo per part and style, averaged from station-material's hullColor and metalness.
   Alpha flags the tint: 1 emissive, -1 solar, 0 hull. */
function lodTint(part, style, pal) {
  if (part === ROLE_PART.engine) return [...scaleRgb(pal.eng, 1.6), 1];
  if (pal.painted && part === ROLE_PART.habitat) return [...scaleRgb(pal.win, style === 3 || style === 6 ? 0.4 : 0.75), 1];
  if (part === ROLE_PART.blinker) return [0.03, 0.03, 0.035, 0];
  if (part === ROLE_PART.solar) {
    const foil = mixRgb([0.7, 0.34, 0.05], [1.0, 0.68, 0.24], 0.3);
    return [...scaleRgb(foil, pal.painted ? 3.75 * 0.1 * PAINTED_GAIN.solar : 1.2 * 0.1), -1];
  }
  let albedo, metal = 0.35;
  if (part === ROLE_PART.accent) albedo = scaleRgb(pal.accent, 0.87);
  else if (style === 1) { albedo = mixRgb(pal.base, [0.93, 0.94, 0.97], 0.72); metal = 0.2; }
  else if (style === 2) albedo = scaleRgb(pal.base, 0.56);
  else if (style === 3) { albedo = [0.02, 0.03, 0.05]; metal = 0.05; }
  else if (style === 5) { albedo = mixRgb(mixRgb(pal.base, [0.93, 0.94, 0.97], 0.72), [0.3, 0.13, 0.05], 0.5); metal = 0.12; }
  else albedo = scaleRgb(pal.base, 0.9);
  if (pal.painted) { albedo = scaleRgb(albedo, 3.45 * PAINTED_GAIN.hull * pal.lodGain); metal = Math.max(metal, 0.69); }
  return [...scaleRgb(albedo, 1 - metal), 0];
}

/* Merges flattened groups into one geometry in the first group's frame. pose(group) returns a moving part's matrix
   in that frame, or a falsy value; posed lists those vertex ranges with unposed data for poseParts. */
export function buildLodGeometry(groups, { rootParams = DEFAULTS, pose = null } = {}) {
  if (!groups.length) return null;
  const posed = [];
  let start = 0;
  const pal = {
    base: hexToRgb(rootParams.hullBase, DEFAULTS.hullBase),
    accent: hexToRgb(rootParams.hullAccent, DEFAULTS.hullAccent),
    eng: hexToRgb(rootParams.engCol, DEFAULTS.engCol),
    win: hexToRgb(rootParams.winCol, DEFAULTS.winCol),
    painted: !!rootParams.painted,
    lodGain: rootParams.lodGain ?? 1,
  };
  const tints = new Map();
  const toBase = new THREE.Matrix4().fromArray(groups[0].matrix).invert();
  const parts = groups.map((g) => {
    const src = g.geometry;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', src.getAttribute('position').clone());
    geo.setAttribute('normal', src.getAttribute('normal').clone());
    const n = src.getAttribute('position').count;
    geo.setIndex(src.index ? Array.from(src.index.array) : Array.from({ length: n }, (_, i) => i));
    const info = src.getAttribute('aInfoA');
    const col = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      const part = Math.round(info.getX(i)), style = Math.round(info.getZ(i));
      const key = part * 16 + style;
      if (!tints.has(key)) tints.set(key, lodTint(part, style, pal));
      col.set(tints.get(key), i * 4);
    }
    geo.setAttribute('lodColor', new THREE.BufferAttribute(col, 4));
    const posedMatrix = pose?.(g);
    if (posedMatrix) {
      posed.push({ group: g, start, count: n, position: geo.getAttribute('position').array.slice(), normal: geo.getAttribute('normal').array.slice() });
    }
    geo.applyMatrix4(posedMatrix ?? toBase.clone().multiply(new THREE.Matrix4().fromArray(g.matrix)));
    start += n;
    return geo;
  });
  const geometry = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  geometry.computeBoundingSphere();
  return { geometry, posed };
}

const _pm = new THREE.Matrix4();
const _nm = new THREE.Matrix3();
const _pv = new THREE.Vector3();

/* Merges panel parts into one geometry for the detail model, unposed until poseParts runs. */
export function mergePanels(groups, radius) {
  if (!groups.length) return null;
  let start = 0;
  const posed = groups.map((group) => {
    const { position, normal } = group.geometry.attributes;
    const part = { group, start, count: position.count, position: position.array.slice(), normal: normal.array.slice() };
    start += position.count;
    return part;
  });
  const geometry = mergeGeometries(groups.map((g) => g.geometry), false);
  for (const g of groups) g.geometry.dispose();
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), radius);
  return { geometry, posed };
}

/* Rewrites posed vertex ranges in place; matrixFor(group) gives each part's matrix in the geometry's frame. */
export function poseParts(geometry, posed, matrixFor) {
  const pos = geometry.getAttribute('position'), nrm = geometry.getAttribute('normal');
  for (const attr of [pos, nrm]) attr.clearUpdateRanges();
  // Adjacent parts share one range, since each range is a separate GPU write.
  let from = 0, to = 0;
  const flush = () => { if (to > from) for (const attr of [pos, nrm]) attr.addUpdateRange(from * 3, (to - from) * 3); };
  for (const p of posed) {
    if (p.start !== to) { flush(); from = p.start; }
    to = p.start + p.count;
    _pm.copy(matrixFor(p.group));
    _nm.getNormalMatrix(_pm);
    for (let i = 0; i < p.count; i++) {
      _pv.fromArray(p.position, i * 3).applyMatrix4(_pm);
      pos.setXYZ(p.start + i, _pv.x, _pv.y, _pv.z);
      _pv.fromArray(p.normal, i * 3).applyMatrix3(_nm).normalize();
      nrm.setXYZ(p.start + i, _pv.x, _pv.y, _pv.z);
    }
  }
  flush();
  pos.needsUpdate = true;
  nrm.needsUpdate = true;
}

export const lodUniforms = {
  uAmbient: uniform(new THREE.Vector3(0.45, 0.45, 0.45)),
  uFill: uniform(new THREE.Vector3(0.12, 0.15, 0.27)),
  uKeyGain: uniform(2.0),
  uHullGain: uniform(1.0),
  uSolarGain: uniform(1.0),
};

/* Per instance: aLodSun = (sun dir, LOD fade), aLodFill = (fill dir, detail fade), aLodKey = key color. */
const lodColor = Fn(() => {
  const c = attribute('lodColor', 'vec4');
  const n = normalize(attribute('normal', 'vec3'));
  const sun = attribute('aLodSun', 'vec4');
  const fill = attribute('aLodFill', 'vec4');
  const key = attribute('aLodKey', 'vec3');
  const gain = mix(lodUniforms.uHullGain, lodUniforms.uSolarGain, step(c.w, float(-0.5)));
  const lit = lodUniforms.uAmbient
    .add(key.mul(lodUniforms.uKeyGain).mul(max(dot(n, sun.xyz), 0)))
    .add(lodUniforms.uFill.mul(max(dot(n, fill.xyz), 0)));
  const diffuse = c.xyz.mul(lit).mul(gain).mul(1 / Math.PI);
  return mix(diffuse, c.xyz, max(c.w, 0));
});

/* IGN matches the marker and detail dither: the LOD owns [detail fade, LOD fade). */
const lodOutput = Fn(() => {
  const ign = fract(float(52.9829189).mul(
    fract(float(0.06711056).mul(screenCoordinate.x)
      .add(float(0.00583715).mul(screenCoordinate.y)))
  ));
  If(ign.greaterThanEqual(attribute('aLodSun', 'vec4').w).or(ign.lessThan(attribute('aLodFill', 'vec4').w)), () => {
    Discard();
  });
  return output;
});

let sharedMaterial = null;

export function getStationLodMaterial() {
  if (!sharedMaterial) {
    const m = new MeshBasicNodeMaterial();
    m.colorNode = lodColor();
    m.outputNode = lodOutput();
    m.side = THREE.FrontSide;
    sharedMaterial = m;
  }
  return sharedMaterial;
}

export function disposeStationLodMaterial() {
  sharedMaterial?.dispose();
  sharedMaterial = null;
}

/* Instanced attributes live on a clone, so the template can be re-instanced at a larger capacity. */
export function createLodMesh(template, capacity) {
  const geo = template.clone();
  geo.setAttribute('aLodSun', new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4));
  geo.setAttribute('aLodFill', new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4));
  geo.setAttribute('aLodKey', new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3));
  const mesh = new THREE.InstancedMesh(geo, getStationLodMaterial(), capacity);
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.renderOrder = 5;
  mesh.raycast = () => {};
  return mesh;
}

const _invQ = new THREE.Quaternion();
const _v = new THREE.Vector3();

/* Light directions go in model space, so the shader needs no instance-normal transform. */
export function writeLodInstance(mesh, i, matrix, quat, sunWorld, fillWorld, keyColor, lodFade, detailFade) {
  mesh.setMatrixAt(i, matrix);
  const geo = mesh.geometry;
  _invQ.copy(quat).invert();
  const sun = geo.getAttribute('aLodSun'), fill = geo.getAttribute('aLodFill'), key = geo.getAttribute('aLodKey');
  _v.copy(sunWorld).applyQuaternion(_invQ);
  sun.setXYZW(i, _v.x, _v.y, _v.z, lodFade);
  _v.copy(fillWorld).applyQuaternion(_invQ);
  fill.setXYZW(i, _v.x, _v.y, _v.z, detailFade);
  key.setXYZ(i, keyColor.r, keyColor.g, keyColor.b);
}

export function commitLodInstances(mesh) {
  mesh.instanceMatrix.needsUpdate = true;
  const geo = mesh.geometry;
  geo.getAttribute('aLodSun').needsUpdate = true;
  geo.getAttribute('aLodFill').needsUpdate = true;
  geo.getAttribute('aLodKey').needsUpdate = true;
}
