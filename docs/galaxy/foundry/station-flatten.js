import * as THREE from 'three';
import { mergeGeometries, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { resolve, childrenOf, validate, clampParams, createRng, ROLE_PART, VALID_STYLES } from './station-tree.js';

const TAU = Math.PI * 2;
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const STRUT_EPS = 0.04;
const MAX_SPIN_GROUPS = 8;
const TRI_BUDGET = 7000;
/* Far-LOD limits: fractions of the design radius, about 31 px at the detail handoff */
const LOD_DROP_ROLES = new Set(['dock', 'blinker', 'sensor']);
const LOD_MIN_SIZE = 0.06;
const LOD_MIN_THICK = 0.04;
const LOD_TOLERANCE = 0.03;
const MESH_CREASE = 0.7; // rad
const clampJS = (x, a, b) => (x < a ? a : x > b ? b : x);
const lerp = (a, b, t) => a + (b - a) * t;
const fin = (x, def) => (typeof x === 'number' && isFinite(x) ? x : def);

function sweepSections(p, panel) {
  const centers = p.path.map(([x, y, z]) => new THREE.Vector3(x, y, z));
  const sections = [];
  let across = new THREE.Vector3(1, 0, 0);
  for (let i = 0; i < centers.length; i++) {
    const center = centers[i], radius = p.path[i][3];
    const tangent = centers[Math.min(i + 1, centers.length - 1)].clone().sub(centers[Math.max(i - 1, 0)]);
    if (!tangent.lengthSq()) tangent.copy(center).sub(centers[i - 1]);
    tangent.normalize();
    if (panel) {
      across.set(1, 0, 0);
    } else {
      // Parallel transport avoids twists around vertical bends
      if (Math.abs(across.dot(tangent)) > 0.999) {
        across.set(0, 0, 1);
        if (Math.abs(tangent.z) > 0.9) across.set(1, 0, 0);
      }
      across.addScaledVector(tangent, -across.dot(tangent)).normalize();
    }
    const up = new THREE.Vector3().crossVectors(tangent, across).normalize();
    const ring = [];
    for (let j = 0; j < (panel ? 4 : p.seg); j++) {
      const x = panel ? [1, -1, -1, 1][j] : Math.cos(TAU * j / p.seg);
      const y = panel ? (j < 2 ? 1 : -1) * p.thickness / 2 : radius * Math.sin(TAU * j / p.seg);
      ring.push(center.clone().addScaledVector(across, x * radius).addScaledVector(up, y));
    }
    sections.push(ring);
  }
  return sections;
}

function sweepGeometry(p, panel) {
  const rings = sweepSections(p, panel);
  const sides = rings[0].length, last = rings.length - 1;
  const pos = [], uv = [], index = [];
  function vertex(i, j) {
    pos.push(...rings[i][j % sides].toArray());
    uv.push(j / sides, i / last);
    return pos.length / 3 - 1;
  }
  const sheet = panel && p.lodSheet;
  for (let i = 0; i <= last; i++) {
    const stride = panel ? (sheet ? sides : sides * 2) : sides;
    for (let j = 0; j < sides; j++) {
      if (sheet && j % 2) continue;
      const a = vertex(i, j);
      const b = panel ? vertex(i, j + 1) : i * stride + (j + 1) % sides;
      if (i) index.push(a - stride, b - stride, a, a, b - stride, b);
    }
  }
  for (const i of sheet ? [] : [0, last]) {
    const a = vertex(i, 0);
    for (let j = 1; j < sides; j++) {
      const b = vertex(i, j);
      if (j > 1) index.push(a, i ? b - 1 : b, i ? b : b - 1);
    }
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geom.setIndex(index);
  geom.computeVertexNormals();
  return geom;
}

// Gives the closing strip its U = 1 column while keeping normals smooth across the wrap
function splitTubeSeam(geom, sides, rows) {
  const idx = geom.index.array;
  const start = geom.attributes.position.count;
  for (const [name, attr] of Object.entries(geom.attributes)) {
    const size = attr.itemSize;
    const data = new Float32Array(attr.array.length + rows * size);
    data.set(attr.array);
    for (let i = 0; i < rows; i++) {
      const offset = i * sides * size;
      data.set(attr.array.subarray(offset, offset + size), (start + i) * size);
      if (name === 'uv') data[(start + i) * size] = 1;
    }
    geom.setAttribute(name, new THREE.BufferAttribute(data, size));
  }
  for (let i = 1; i < rows; i++) {
    const end = i * sides * 6;
    for (let k = end - 6; k < end; k++) {
      if (idx[k] % sides === 0) idx[k] = start + idx[k] / sides;
    }
  }
}

export const METRIC_PLATE = 0.61;
const plates = (len) => Math.max(1, Math.round(len / METRIC_PLATE));
// c is in [-D/2, D/2]; stretches D to whole plates
const snapPlates = (c, D) => (c + D / 2) * plates(D) * METRIC_PLATE / Math.max(D, 1e-6);

// Non-indexed so each band snaps to whole plates
function mapLathe(geom, p) {
  const faces = geom.index ? geom.toNonIndexed() : geom;
  const { uv } = faces.attributes;
  const prof = p.profile, last = prof.length - 1;
  const chord = 2 * Math.sin(Math.PI / p.seg), apothem = p.faceted ? Math.cos(Math.PI / p.seg) : 1;
  const start = [0], cols = [];
  for (let i = 0; i < last; i++) {
    const a = prof[i], b = prof[i + 1];
    start.push(start[i] + plates(Math.hypot((b.r - a.r) * apothem, b.y - a.y)) * METRIC_PLATE);
    const wa = chord * a.r, wb = chord * b.r;
    // One plate per facet on tapered bands: affine UVs kink interior seams across the quad diagonal
    cols.push(Math.min(wa, wb) < 0.85 * Math.max(wa, wb) ? 1 : plates((wa + wb) / 2));
  }
  for (let t = 0; t < uv.count; t += 3) {
    const rows = [0, 1, 2].map(k => Math.round(uv.getY(t + k) * last));
    const band = Math.min(...rows);
    for (let k = 0; k < 3; k++) uv.setXY(t + k, uv.getX(t + k) * p.seg * cols[band] * METRIC_PLATE, start[rows[k]]);
  }
  if (faces !== geom) faces.setIndex(Array.from({ length: uv.count }, (_, i) => i));
  return faces;
}

// Axis picked per face, since smoothed vertex normals can disagree within one triangle
function mapMesh(geom) {
  const { position, uv } = geom.attributes;
  const tri = new THREE.Triangle(), n = new THREE.Vector3();
  for (let t = 0; t < position.count; t += 3) {
    tri.setFromAttributeAndIndices(position, t, t + 1, t + 2).getNormal(n);
    const x = Math.abs(n.x), y = Math.abs(n.y), z = Math.abs(n.z);
    const ax = x > y && x > z ? 2 : 0, ay = y >= x && y >= z ? 2 : 1;
    for (let k = t; k < t + 3; k++) uv.setXY(k, position.getComponent(k, ax), position.getComponent(k, ay));
  }
  return geom;
}

function mapSurface(geom, primitive, p) {
  if (primitive === 'lathe') return mapLathe(geom, p);
  if (primitive === 'mesh') return mapMesh(geom);
  if (primitive === 'tube') splitTubeSeam(geom, p.seg, p.path.length);
  const { position, normal, uv } = geom.attributes;
  const profile = p.path;
  const distance = [0];
  for (let i = 1; i < (profile?.length ?? 0); i++) {
    const a = profile[i - 1], b = profile[i];
    distance.push(distance[i - 1] + Math.hypot(a[0]-b[0], a[1]-b[1], a[2]-b[2]));
  }
  const chord = 2 * Math.sin(Math.PI / p.seg);
  const total = distance.at(-1) || 1;
  const tubeCols = primitive === 'tube' ? plates(chord * profile.reduce((sum, row) => sum + row[3], 0) / profile.length) : 0;
  const cylCols = primitive === 'cyl' ? plates(chord * (p.r0 + p.r1) / 2) : 0;
  const rMax = Math.max(p.r0 ?? 0, p.r1 ?? 0);
  const extent = primitive === 'box' ? [p.w, p.h, p.d] : primitive === 'cyl' ? [2 * rMax, p.h, 2 * rMax] : null;
  for (let i = 0; i < position.count; i++) {
    const c = [position.getX(i), position.getY(i), position.getZ(i)];
    const u = uv.getX(i), v = uv.getY(i);
    const row = Math.round(v * (distance.length - 1));
    if (primitive === 'tube') {
      uv.setXY(i, u * p.seg * tubeCols * METRIC_PLATE, distance[row] * plates(total) * METRIC_PLATE / total);
    } else if (primitive === 'cyl' && Math.abs(normal.getY(i)) < 0.999) {
      uv.setXY(i, u * p.seg * cylCols * METRIC_PLATE, snapPlates(c[1], p.h));
    } else {
      const nx = Math.abs(normal.getX(i)), ny = Math.abs(normal.getY(i)), nz = Math.abs(normal.getZ(i));
      const ax = nx > ny && nx > nz ? 2 : 0, ay = ny >= nx && ny >= nz ? 2 : 1;
      uv.setXY(i, extent ? snapPlates(c[ax], extent[ax]) : c[ax], extent ? snapPlates(c[ay], extent[ay]) : c[ay]);
    }
  }
  return geom;
}

// Ramer–Douglas–Peucker
function simplifyRows(rows, tol, coords) {
  if (!Array.isArray(rows) || rows.length <= 2) return rows;
  const pts = rows.map(coords);
  const keep = new Uint8Array(rows.length);
  keep[0] = keep[rows.length - 1] = 1;
  const stack = [[0, rows.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let best = tol, pick = -1;
    for (let i = a + 1; i < b; i++) {
      const d = segmentDistance(pts[i], pts[a], pts[b]);
      if (d > best) { best = d; pick = i; }
    }
    if (pick >= 0) { keep[pick] = 1; stack.push([a, pick], [pick, b]); }
  }
  return rows.filter((_, i) => keep[i]);
}

function segmentDistance(p, a, b) {
  let ab = 0, ap = 0;
  for (let k = 0; k < p.length; k++) { ab += (b[k] - a[k]) ** 2; ap += (p[k] - a[k]) * (b[k] - a[k]); }
  const t = ab > 0 ? clampJS(ap / ab, 0, 1) : 0;
  let d = 0;
  for (let k = 0; k < p.length; k++) d += (p[k] - a[k] - t * (b[k] - a[k])) ** 2;
  return Math.sqrt(d);
}

function lodParams(primitive, raw, R) {
  const out = { ...raw };
  const tol = raw.lod === true ? 0 : LOD_TOLERANCE * R;
  const cut = (n, def, min) => {
    const v = Math.round(fin(n, def));
    return v > 8 ? Math.max(min, Math.round(v * 0.35)) : v;
  };
  if (primitive === 'lathe') {
    out.seg = cut(raw.seg, 12, 6);
    out.profile = simplifyRows(raw.profile, tol, (q) => [fin(q?.r, 0), fin(q?.y, 0)]);
  } else if (primitive === 'cyl' || primitive === 'cone') {
    out.seg = cut(raw.seg, 16, 6);
  } else if (primitive === 'sphere') {
    out.wSeg = cut(raw.wSeg, 24, 6);
    out.hSeg = cut(raw.hSeg, 16, 4);
  } else if (primitive === 'torus') {
    out.seg = cut(raw.seg, 20, 6);
    out.tubeSeg = Math.max(3, Math.round(fin(raw.tubeSeg, 10) * 0.4));
  } else if (primitive === 'tube' || primitive === 'panel') {
    // Panel outlines carry the silhouette and cost little as sheets
    const pathTol = primitive === 'panel' ? tol / 3 : tol;
    out.path = simplifyRows(raw.path, pathTol, (row) => (Array.isArray(row) ? row.slice(0, 4).map((x) => fin(x, 0)) : [0, 0, 0, 0]));
    if (primitive === 'tube') out.seg = Math.max(3, Math.ceil(fin(raw.seg, 6) / 2));
    else out.lodSheet = fin(raw.thickness, 0.05) < LOD_MIN_THICK * R;
  }
  return out;
}

function lodThickness(primitive, p, extent) {
  if (primitive === 'tube') return 2 * Math.max(...p.path.map((row) => row[3]));
  if (primitive === 'cyl' && p.open) return p.h;
  return extent[1];
}

// Axes match surfaceAt: cyl and cone run along +Y, torus lies in XY
function buildGeometry(primitive, rawParams) {
  const p = clampParams(primitive, rawParams);
  switch (primitive) {
    case 'tube':
    case 'panel':
      return sweepGeometry(p, primitive === 'panel');
    case 'box':
      return new THREE.BoxGeometry(p.w, p.h, p.d);
    case 'cyl': {
      const cyl = new THREE.CylinderGeometry(p.r1, p.r0, p.h, p.seg, 1,
        !!rawParams.open, rawParams.thetaStart ?? 0, p.thetaLength ?? TAU);
      if (p.omitBase && !p.open) cyl.setIndex(Array.from(cyl.index.array.slice(0, -3 * p.seg)));
      return cyl;
    }
    case 'cone':
      return new THREE.ConeGeometry(p.r, p.h, p.seg);
    case 'sphere':
      return new THREE.SphereGeometry(p.r, p.wSeg, p.hSeg,
        rawParams.phiStart ?? 0, rawParams.phiLength ?? TAU,
        rawParams.thetaStart ?? 0, rawParams.thetaLength ?? Math.PI);
    case 'torus':
      return new THREE.TorusGeometry(p.R, p.tube, p.tubeSeg, p.seg,
        rawParams.arc ?? TAU);
    case 'mesh': {
      const mesh = new THREE.BufferGeometry();
      mesh.setAttribute('position', new THREE.Float32BufferAttribute(p.pos, 3));
      mesh.setIndex(p.idx);
      const faces = toCreasedNormals(mesh, rawParams.crease ?? MESH_CREASE);
      const count = faces.attributes.position.count;
      faces.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
      faces.setIndex(Array.from({ length: count }, (_, i) => i));
      return faces;
    }
    case 'lathe': {
      const lathe = new THREE.LatheGeometry(p.profile.map((q) => new THREE.Vector2(q.r, q.y)), p.seg, fin(p.thetaStart, 0));
      if (!p.faceted) return lathe;
      const faces = lathe.toNonIndexed();
      faces.computeVertexNormals();
      faces.setIndex(Array.from({ length: faces.attributes.position.count }, (_, i) => i));
      return faces;
    }
    default:
      return new THREE.BoxGeometry(1, 1, 1);
  }
}

/* Primitive-local point and normal; axes match buildGeometry */
function surfaceAt(primitive, rawParams, along, t, angle) {
  const p = clampParams(primitive, rawParams);
  const c = Math.cos(angle), s = Math.sin(angle);
  switch (primitive) {
    case 'tube':
    case 'panel': {
      const rings = sweepSections(p, primitive === 'panel');
      const f = t * (rings.length - 1), i = Math.min(Math.floor(f), rings.length - 2);
      const n = rings[0].length, u = ((angle / TAU % 1 + 1) % 1) * n;
      const j = Math.floor(u), k = (j + 1) % n;
      const a = rings[i][j].clone().lerp(rings[i + 1][j], f - i);
      const b = rings[i][k].clone().lerp(rings[i + 1][k], f - i);
      const normal = b.clone().sub(a).cross(rings[i + 1][j].clone().sub(rings[i][j])).normalize();
      return { point: a.lerp(b, u - j).toArray(), normal: normal.toArray() };
    }
    case 'box': return boxSurface(p, along, t, c, s);
    case 'cyl': return coneSurface(p.r0, p.r1, p.h, t, c, s);
    case 'cone': return coneSurface(p.r, 0, p.h, t, c, s);
    case 'sphere': {
      const phi = t * Math.PI, sp = Math.sin(phi), cp = Math.cos(phi);
      const pt = [p.r * sp * c, p.r * cp, p.r * sp * s];
      return { point: pt, normal: norm3(pt) };
    }
    case 'torus': {
      const v = t * TAU, cv = Math.cos(v), sv = Math.sin(v);
      const rr = p.R + p.tube * cv;
      return { point: [rr * c, rr * s, p.tube * sv], normal: [cv * c, cv * s, sv] };
    }
    case 'lathe': return latheSurface(p.profile, t, c, s);
    default: return { point: [0, 0, 0], normal: [0, 1, 0] };
  }
}

function boxSurface(p, along, t, c, s) {
  const half = { x: p.w / 2, y: p.h / 2, z: p.d / 2 };
  const axis = (along === 'x' || along === 'z') ? along : 'y';
  const cross = axis === 'y' ? ['x', 'z'] : axis === 'x' ? ['y', 'z'] : ['x', 'y'];
  const ha = half[cross[0]], hb = half[cross[1]];
  const scale = 1 / Math.max(Math.abs(c) / ha, Math.abs(s) / hb, 1e-6);
  const pt = { x: 0, y: 0, z: 0 }, n = { x: 0, y: 0, z: 0 };
  pt[axis] = (t - 0.5) * 2 * half[axis];
  pt[cross[0]] = c * scale; pt[cross[1]] = s * scale;
  if (Math.abs(c) / ha >= Math.abs(s) / hb) n[cross[0]] = Math.sign(c) || 1;
  else n[cross[1]] = Math.sign(s) || 1;
  return { point: [pt.x, pt.y, pt.z], normal: [n.x, n.y, n.z] };
}

function coneSurface(r0, r1, h, t, c, s) {
  const y = (t - 0.5) * h;
  const r = lerp(r0, r1, t);
  const drdy = (r1 - r0) / h;
  return { point: [r * c, y, r * s], normal: norm3([c, -drdy, s]) };
}

function latheSurface(profile, t, c, s) {
  const n = profile.length;
  const f = clampJS(t, 0, 1) * (n - 1);
  const i = Math.min(n - 2, Math.floor(f));
  const fr = f - i;
  const p0 = profile[i], p1 = profile[i + 1];
  const y = lerp(p0.y, p1.y, fr), r = lerp(p0.r, p1.r, fr);
  const dy = p1.y - p0.y, dr = p1.r - p0.r;
  let nrm = norm3([dy * c, -dr, dy * s]);
  if (nrm[0] * c + nrm[2] * s < 0) nrm = [-nrm[0], -nrm[1], -nrm[2]];
  return { point: [r * c, y, r * s], normal: nrm };
}

function norm3(v) {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

function anchorMatrix(node, parentNode) {
  const m = new THREE.Matrix4();
  const a = node.anchor;
  if (!a || a.type === 'free' || !parentNode) {
    const pos = (a?.pos || [0, 0, 0]).map((v) => fin(v, 0));
    const q = new THREE.Quaternion();
    if (a?.dir) {
      const d = new THREE.Vector3(...a.dir.map((v) => fin(v, 0)));
      if (d.lengthSq() > 1e-9) q.setFromUnitVectors(Y_AXIS, d.normalize());
    } else if (a?.rot) q.setFromEuler(new THREE.Euler(fin(a.rot[0], 0), fin(a.rot[1], 0), fin(a.rot[2], 0)));
    /* Free anchors roll about the parent's up axis, after dir */
    const rollFree = fin(a?.roll, 0);
    if (rollFree) q.premultiply(new THREE.Quaternion().setFromAxisAngle(Y_AXIS, rollFree));
    m.compose(new THREE.Vector3(...pos), q, new THREE.Vector3(1, 1, 1));
    return { matrix: m, strut: null };
  }
  const along = a.along || 'y';
  const t = clampJS(fin(a.t, 0.5), 0, 1), angle = fin(a.angle, 0);
  let point, normal;
  if (a.type === 'stack') {
    const half = axisHalfLength(parentNode, along);
    point = axisVec(along, (t - 0.5) * 2 * half);
    normal = axisVec(along, t < 0.5 ? -1 : 1);
  } else {
    const sa = surfaceAt(parentNode.primitive, parentNode.params, along, t, angle);
    point = sa.point; normal = sa.normal;
  }
  const nv = new THREE.Vector3(...normal);
  const nrm = nv.lengthSq() > 1e-9 ? nv.normalize() : new THREE.Vector3(0, 1, 0);
  const net = clampJS(fin(a.offset, 0), 0, 60) - clampJS(fin(a.embed, 0), 0, 60);
  const pos = new THREE.Vector3(...point).addScaledVector(nrm, net);
  const q = new THREE.Quaternion().setFromUnitVectors(Y_AXIS, nrm);
  const roll = fin(a.roll, 0);
  if (roll) q.multiply(new THREE.Quaternion().setFromAxisAngle(Y_AXIS, roll));
  m.compose(pos, q, new THREE.Vector3(1, 1, 1));
  const wantStrut = a.strut !== false && net > STRUT_EPS;
  return { matrix: m, strut: wantStrut ? { from: point, to: pos.toArray(), r: strutRadius(net) } : null };
}

function axisHalfLength(node, along) {
  const p = clampParams(node.primitive, node.params);
  if (node.primitive === 'box') return (along === 'x' ? p.w : along === 'z' ? p.d : p.h) / 2;
  if (node.primitive === 'cyl' || node.primitive === 'cone') return p.h / 2;
  if (node.primitive === 'sphere') return p.r;
  return 1;
}
function axisVec(along, v) {
  return along === 'x' ? [v, 0, 0] : along === 'z' ? [0, 0, v] : [0, v, 0];
}
function strutRadius(len) { return clampJS(len * 0.06, 0.03, 0.14); }

function symMatrix(sym, i) {
  const m = new THREE.Matrix4();
  if (!sym || i === 0) return m;
  const axis = new THREE.Vector3(...axisVec(sym.axis || 'y', 1));
  if (sym.op === 'mirror') return m.makeScale(...axisVec(sym.axis || 'x', -2).map((v) => (v ? -1 : 1)));
  const count = Math.max(1, Math.min(64, sym.count || 1));
  return m.makeRotationAxis(axis.normalize(), (i / count) * TAU);
}
function symCount(sym) {
  if (!sym || !sym.op) return 1;
  if (sym.op === 'mirror') return 2;
  return Math.max(1, Math.min(64, sym.count || 1));
}

/* Edge is proximity to the local bounding box's rims, so this runs before the transform */
function localEdge(geom) {
  const pos = geom.getAttribute('position');
  const n = pos.count;
  geom.computeBoundingBox();
  const bb = geom.boundingBox;
  const sx = Math.max(bb.max.x - bb.min.x, 1e-3);
  const sy = Math.max(bb.max.y - bb.min.y, 1e-3);
  const sz = Math.max(bb.max.z - bb.min.z, 1e-3);
  const bx = sx * 0.16, by = sy * 0.16, bz = sz * 0.16;
  const edge = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const nx = 1 - clampJS(Math.min(x - bb.min.x, bb.max.x - x) / bx, 0, 1);
    const ny = 1 - clampJS(Math.min(y - bb.min.y, bb.max.y - y) / by, 0, 1);
    const nz = 1 - clampJS(Math.min(z - bb.min.z, bb.max.z - z) / bz, 0, 1);
    edge[i] = clampJS(nx + ny + nz - Math.max(nx, ny, nz), 0, 1);
  }
  const smallBias = clampJS(1 - Math.min(sx, sy, sz) / 1.2, 0, 1);
  const partSize = clampJS(Math.max(sx, sy, sz) / 6, 0, 1);
  return { edge, smallBias, partSize };
}

function authoredEdge(node, geom) {
  const scale = node.params.wear ?? 1;
  const { idx, edge } = node.primitive === 'mesh' ? clampParams('mesh', node.params) : {};
  if (!edge && scale === 1) return null;
  const data = localEdge(geom);
  // Mesh geometry is unrolled in index order.
  data.edge = data.edge.map((e, i) => (edge ? edge[idx[i]] : e) * scale);
  return data;
}

/* A mirrored transform reverses winding. Runs last so every attribute swaps together. */
function flipWinding(geom) {
  if (geom.index) {
    const idx = geom.index.array;
    for (let i = 0; i < idx.length; i += 3) { const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t; }
    return;
  }
  for (const attr of Object.values(geom.attributes)) {
    const a = attr.array, s = attr.itemSize;
    for (let v = 0; v + 2 < attr.count; v += 3) {
      for (let k = 0; k < s; k++) {
        const t = a[(v + 1) * s + k]; a[(v + 1) * s + k] = a[(v + 2) * s + k]; a[(v + 2) * s + k] = t;
      }
    }
  }
}

function emitGeometry(geom, localMatrix, partId, meta, style, partSizeOverride, slotId, bucket, edgeData, litCap = false) {
  const { edge, smallBias, partSize } = edgeData || localEdge(geom);
  const capNormals = litCap ? geom.attributes.normal.clone() : null;
  geom.applyMatrix4(localMatrix);
  const nrm = geom.getAttribute('normal');
  const n = geom.getAttribute('position').count;
  const wearMul = 0.65 + (meta < 0 ? 0.5 : meta) * 0.7;
  const size = partSizeOverride != null ? partSizeOverride : partSize;
  const A = new Float32Array(n * 4), B = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const down = clampJS(-nrm.getY(i), 0, 1);
    const cav = clampJS(down * 0.6 + smallBias * 0.5, 0, 1) * (1 - 0.5 * edge[i]);
    A[i * 4] = capNormals?.getY(i) > 0.999 ? ROLE_PART.engine : partId; A[i * 4 + 1] = meta; A[i * 4 + 2] = style; A[i * 4 + 3] = edge[i];
    B[i * 4] = cav; B[i * 4 + 1] = wearMul; B[i * 4 + 2] = size; B[i * 4 + 3] = slotId;
  }
  geom.setAttribute('aInfoA', new THREE.BufferAttribute(A, 4));
  geom.setAttribute('aInfoB', new THREE.BufferAttribute(B, 4));
  if (localMatrix.determinant() < 0) flipWinding(geom);
  bucket.geoms.push(geom);
}

// Codes read by hullEmissive in station-material.js: (-2, -1] chases by station azimuth, -3 alternates colors
function blinkerMeta(node, resolved, world) {
  if (node.role !== 'blinker') return null;
  if (resolved.alternate) return -3;
  if (!resolved.chase) return null;
  const phase = Math.atan2(world.elements[12], world.elements[14]) / TAU;
  return -1 - (phase + 1) % 1;
}

/* Panel parts share one draw and are posed on the CPU */
export const isPanelPart = (group) => !!group.spin.track?.startsWith('panel');

function newBucket(spin, worldMatrix) {
  return { spin: { axis: spin.axis || 'y', speed: spin.speed || 0, ...(spin.track ? { track: spin.track } : {}) }, matrix: worldMatrix, geoms: [] };
}

export function flatten(tree, opts = {}) {
  const v = validate(tree);
  if (!v.ok) throw new Error('flatten: invalid tree — ' + v.errors.join('; '));
  const kids = childrenOf(tree);
  const slotId = opts.slotId ?? tree.slot ?? 0;
  const lod = !!opts.lod;
  const lodRadius = lod ? (opts.lodRadius ?? flattenRadius(flatten(tree, { slotId }).groups)) : 0;
  const dropped = new Set();
  const warnings = [...v.warnings];
  const buckets = [];
  const root = tree.nodes.root;
  const rootBucket = newBucket(root.spin || { axis: 'y', speed: 0 }, new THREE.Matrix4());
  buckets.push(rootBucket);

  const emit = (id, parentWorld, parentBucket, metaOffset) => {
    const node = tree.nodes[id];
    if (!node || node.suppressed) return;
    const parentNode = node.parentId != null ? tree.nodes[node.parentId] : null;
    const resolved = resolve(tree, id);
    const style = VALID_STYLES.has(resolved.style) ? resolved.style : 0;
    const partId = ROLE_PART[node.role] ?? 0;
    const { matrix: localToParent, strut } = anchorMatrix(node, parentNode);
    const copies = symCount(node.symmetry);
    for (let i = 0; i < copies; i++) {
      const world = new THREE.Matrix4()
        .multiplyMatrices(parentWorld, symMatrix(node.symmetry, i))
        .multiply(localToParent);
      const off = metaOffset + (node.symmetry?.vary ? i : 0);
      let bucket = parentBucket;
      if (node.spin?.speed || node.spin?.track) {
        bucket = newBucket(node.spin, world.clone());
        buckets.push(bucket);
      }
      const bucketLocal = new THREE.Matrix4().copy(bucket.matrix).invert().multiply(world);
      const meta = blinkerMeta(node, resolved, world) ?? createRng((node.seed + off) | 0).next();
      if (node.primitive !== 'group' && (lod || node.params.lod !== 'only')) {
        const params = lod ? lodParams(node.primitive, node.params, lodRadius) : node.params;
        const geom = buildGeometry(node.primitive, params);
        const mapped = resolved.metricUV ? mapSurface(geom, node.primitive, clampParams(node.primitive, params)) : geom;
        if (lod && lodDrops(node, clampParams(node.primitive, params), mapped, lodRadius)) {
          mapped.dispose();
          dropped.add(id);
        } else {
          emitGeometry(mapped, bucketLocal, partId, meta, style, null, slotId, bucket, authoredEdge(node, mapped), resolved.litCap);
        }
      }
      if (strut && !(lod && 2 * strut.r < LOD_MIN_THICK * lodRadius)) emitStrut(strut, parentWorld, node.symmetry, i, bucket, meta, style, slotId);
      for (const c of kids[id]) emit(c, world, bucket, off);
    }
  };
  emit('root', new THREE.Matrix4(), rootBucket, 0);

  let tris = 0;
  const groups = [];
  for (const b of buckets) {
    if (!b.geoms.length) continue;
    const geometry = mergeGeometries(b.geoms, false);
    for (const g of b.geoms) g.dispose();
    const idx = geometry.index;
    tris += (idx ? idx.count : geometry.getAttribute('position').count) / 3;
    groups.push({ geometry, spin: b.spin, matrix: b.matrix.toArray() });
  }
  const draws = groups.filter((g) => !isPanelPart(g)).length + (groups.some(isPanelPart) ? 1 : 0);
  if (draws > MAX_SPIN_GROUPS) warnings.push(`${draws} spin groups (> ${MAX_SPIN_GROUPS} draw calls)`);
  if (tris > TRI_BUDGET) warnings.push(`${Math.round(tris)} tris (> ${TRI_BUDGET} budget)`);
  return lod ? { groups, warnings, dropped: [...dropped] } : { groups, warnings };
}

// Engines stay however small: their glow reads at any size
function lodDrops(node, p, geom, R) {
  if (node.params.lod != null) return node.params.lod === false;
  if (LOD_DROP_ROLES.has(node.role)) return true;
  geom.computeBoundingBox();
  const extent = geom.boundingBox.getSize(new THREE.Vector3()).toArray().sort((a, b) => b - a);
  if (node.role === 'engine') return false;
  return extent[0] < LOD_MIN_SIZE * R || lodThickness(node.primitive, p, extent) < LOD_MIN_THICK * R;
}

export function flattenRadius(groups) {
  const v = new THREE.Vector3(), m = new THREE.Matrix4();
  let maxSq = 0;
  for (const g of groups) {
    m.fromArray(g.matrix);
    const pos = g.geometry.getAttribute('position');
    for (let i = 0; i < pos.count; i++) maxSq = Math.max(maxSq, v.fromBufferAttribute(pos, i).applyMatrix4(m).lengthSq());
  }
  return Math.max(Math.sqrt(maxSq), 0.5);
}

function emitStrut(strut, parentWorld, sym, i, bucket, meta, style, slotId) {
  const from = new THREE.Vector3(...strut.from);
  const to = new THREE.Vector3(...strut.to);
  const dir = new THREE.Vector3().subVectors(to, from);
  const len = dir.length();
  if (len < 1e-4) return;
  const mid = new THREE.Vector3().addVectors(from, to).multiplyScalar(0.5);
  const q = new THREE.Quaternion().setFromUnitVectors(Y_AXIS, dir.clone().normalize());
  const local = new THREE.Matrix4().compose(mid, q, new THREE.Vector3(1, 1, 1));
  const world = new THREE.Matrix4().multiplyMatrices(parentWorld, symMatrix(sym, i)).multiply(local);
  const bucketLocal = new THREE.Matrix4().copy(bucket.matrix).invert().multiply(world);
  const geom = new THREE.CylinderGeometry(strut.r, strut.r, len, 8);
  emitGeometry(geom, bucketLocal, 0, meta, style, 0.05, slotId, bucket);
}
