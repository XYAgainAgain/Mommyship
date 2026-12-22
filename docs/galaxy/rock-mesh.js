/* Surface-nets 3D asteroid mesh builder and shadow SDF baker. */

import {
  CAVITY_RADIUS,
  FILL,
  GRID_FILL,
  bakeCavity,
  bakeField,
  createRock,
  fillCrossedFaces,
  resize,
  sample,
} from './rock-field.js';

export const SHADOW_BAND = 0.3;

const buildMesh = (field, n) => {
  const cavity = bakeCavity(field, n, CAVITY_RADIUS * n / 2, 1 / n);
  const n2 = n * n;
  const corners = [0, 1, n, n + 1, n2, n2 + 1, n2 + n, n2 + n + 1];
  const edges = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
  const vertexOf = new Int32Array(field.length).fill(-1);
  const positions = [];
  const surface = [];
  const scale = 1 / (n - 1);
  for (let z = 0; z < n - 1; z += 1) {
    for (let y = 0; y < n - 1; y += 1) {
      for (let x = 0; x < n - 1; x += 1) {
        const at = (z * n + y) * n + x;
        let mask = 0;
        for (let c = 0; c < 8; c += 1) if (field[at + corners[c]] > 0) mask |= 1 << c;
        if (mask === 0 || mask === 255) continue;
        let px = 0;
        let py = 0;
        let pz = 0;
        let count = 0;
        for (const [a, b] of edges) {
          if (((mask >> a) & 1) === ((mask >> b) & 1)) continue;
          const va = field[at + corners[a]];
          const t = va / (va - field[at + corners[b]]);
          px += (a & 1) + ((b & 1) - (a & 1)) * t;
          py += ((a >> 1) & 1) + (((b >> 1) & 1) - ((a >> 1) & 1)) * t;
          pz += (a >> 2) + ((b >> 2) - (a >> 2)) * t;
          count += 1;
        }
        px = x + px / count;
        py = y + py / count;
        pz = z + pz / count;
        const nx = sample(field, n, px - 1, py, pz) - sample(field, n, px + 1, py, pz);
        const ny = sample(field, n, px, py - 1, pz) - sample(field, n, px, py + 1, pz);
        const nz = sample(field, n, px, py, pz - 1) - sample(field, n, px, py, pz + 1);
        const length = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
        vertexOf[at] = positions.length / 3;
        positions.push(px * scale - 0.5, py * scale - 0.5, pz * scale - 0.5);
        surface.push(nx / length, ny / length, nz / length, sample(cavity, n, px, py, pz));
      }
    }
  }
  const index = [];
  const steps = [1, n, n2];
  for (let at = n2 + n + 1; at < field.length - n2 - n - 1; at += 1) {
    const solid = field[at] > 0;
    for (let axis = 0; axis < 3; axis += 1) {
      if (solid === (field[at + steps[axis]] > 0)) continue;
      const u = steps[(axis + 1) % 3];
      const v = steps[(axis + 2) % 3];
      const a = vertexOf[at - u - v];
      const b = vertexOf[at - v];
      const c = vertexOf[at];
      const d = vertexOf[at - u];
      if (solid) index.push(a, b, c, a, c, d);
      else index.push(a, c, b, a, d, c);
    }
  }
  let furthest = 0;
  let sumR = 0;
  const vertCount = positions.length / 3;
  for (let i = 0; i < positions.length; i += 3) {
    const d2 = positions[i] * positions[i] + positions[i + 1] * positions[i + 1] + positions[i + 2] * positions[i + 2];
    if (d2 > furthest) furthest = d2;
    sumR += Math.sqrt(d2);
  }
  return {
    positions: new Float32Array(positions),
    surface: new Float32Array(surface),
    index: new Uint32Array(index),
    reach: Math.sqrt(furthest),
    meanRadius: vertCount > 0 ? sumR / vertCount : 0.3,
  };
};

const bakeShadow = (field, n) => {
  const m = n >> 1;
  const data = new Uint8Array(m * m * m);
  for (let z = 0, at = 0; z < m; z += 1) {
    for (let y = 0; y < m; y += 1) {
      for (let x = 0; x < m; x += 1, at += 1) {
        const value = field[((z * 2 + 1) * n + y * 2 + 1) * n + x * 2 + 1] / SHADOW_BAND * 0.5 + 0.5;
        data[at] = value <= 0 ? 0 : value >= 1 ? 255 : Math.round(value * 255);
      }
    }
  }
  return data;
};

const CUT_REACH = 0.465;

export const buildRock = (spec, { grid = 32, withShadow = false } = {}) => {
  const bake = (rock) => {
    const baked = bakeField(rock, grid);
    fillCrossedFaces(baked, grid);
    return baked;
  };
  let rock = createRock(spec);
  let field = bake(rock);
  let mesh = buildMesh(field, grid);
  while (mesh.reach > CUT_REACH) {
    rock = resize(rock, GRID_FILL / 0.5);
    field = bake(rock);
    mesh = buildMesh(field, grid);
  }
  return {
    ...mesh,
    axis: rock.axis,
    fit: FILL / mesh.reach,
    meanRadius: mesh.meanRadius,
    kind: rock.kind,
    shadow: withShadow ? bakeShadow(field, grid) : null,
    shadowSide: withShadow ? grid >> 1 : 0,
  };
};
