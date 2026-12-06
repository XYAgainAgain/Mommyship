import * as THREE from 'three/webgpu';
import { abs, atan, asin, ceil, clamp, dFdx, dFdy, exp2, floor, fract, log2, max, min, mix, mrt, normalView, select, sqrt, step, texture, uniform, vec2, vec3, vec4 } from 'three/tsl';

/* Bakes a model once into an atlas of views; pitchRange in °, tile and gutter in px.
   parts: [{ geometry, albedo, emissive, extra }] in model space, +Z forward, +Y up; geometries are disposed after the bake. mirror bakes yaw 0–180° and flips the rest: x-symmetric models only.
   watch(mesh) and tick() bake outside a render pass; bake(renderer) when the host has one. Vertex: frame(view), project(view, axis). Fragment: flip(f, uv), sample(f, uv, blend).
   sample returns { albedo, coverage, normal, emissive, extra }, albedo and emissive premultiplied by coverage. */

const AXIS_Y = new THREE.Vector3(0, 1, 0);
const ORIGIN = new THREE.Vector3();
/* atan2 is undefined at (0, 0) in WGSL and GLSL; a signed nudge keeps x off zero */
export const safeAtan = (y, x) => atan(y, x.add(step(0, x).mul(2e-5).sub(1e-5)));

export function createImpostor({ parts, yawSteps = 9, pitchSteps = 5, pitchRange = 40, tile = 80, gutter = 3, mirror = true }) {
  const cols = yawSteps, rows = pitchSteps, P = THREE.MathUtils.degToRad(pitchRange);
  const box = new THREE.Box3();
  for (const p of parts) { p.geometry.computeBoundingBox(); box.union(p.geometry.boundingBox); }
  const pivot = box.getCenter(new THREE.Vector3());
  let radius = 0;
  for (const p of parts) {
    const pos = p.geometry.getAttribute('position');
    for (let i = 0; i < pos.count; i++) radius = Math.max(radius, Math.hypot(pos.getX(i) - pivot.x, pos.getY(i) - pivot.y, pos.getZ(i) - pivot.z));
  }
  const tileWorld = 2 * radius * tile / (tile - 2 * gutter);
  // Deepest mip whose texels stay inside one tile and whose filter never reaches past the empty gutter
  let maxLod = 0;
  while (maxLod < 6 && tile % 2 ** (maxLod + 1) === 0 && gutter >= 2 ** maxLod) maxLod++;
  const target = new THREE.RenderTarget(cols * tile, rows * tile, { count: 2, depthBuffer: true });
  target.textures[0].name = 'albedo';
  target.textures[1].name = 'shape';
  for (const t of target.textures) { t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; }
  const ready = uniform(0);
  let renderer = null, baked = false;

  const yawOf = (k) => (mirror ? (k * Math.PI) / Math.max(cols - 1, 1) : (k * 2 * Math.PI) / cols);
  const pitchOf = (j) => (rows > 1 ? -P + (j * 2 * P) / (rows - 1) : 0);

  function bake(r) {
    if (baked) return;
    baked = true;
    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(0, cols * tileWorld, rows * tileWorld, 0, 0.01, 4 * radius + 2);
    camera.position.set(0, 0, 2 * radius + 1);
    camera.updateMatrixWorld();
    const view = new THREE.Matrix4(), m = new THREE.Matrix4(), shift = new THREE.Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z);
    const dir = new THREE.Vector3();
    const meshes = parts.map((p) => {
      const mat = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide });
      mat.blending = THREE.NoBlending;
      const albedo = p.albedo?.isColor ? vec3(p.albedo.r, p.albedo.g, p.albedo.b) : (p.albedo ?? vec3(0.8, 0.8, 0.8));
      mat.mrtNode = mrt({
        albedo: vec4(albedo, 1),
        shape: vec4(normalView.xy.mul(0.5).add(0.5), p.emissive ?? 0, p.extra ?? 0),
      });
      const mesh = new THREE.InstancedMesh(p.geometry, mat, cols * rows);
      mesh.frustumCulled = false;
      for (let j = 0; j < rows; j++) {
        for (let k = 0; k < cols; k++) {
          const yaw = yawOf(k), pitch = pitchOf(j);
          dir.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
          view.lookAt(dir, ORIGIN, AXIS_Y).transpose();
          m.makeTranslation((k + 0.5) * tileWorld, (j + 0.5) * tileWorld, 0).multiply(view).multiply(shift);
          mesh.setMatrixAt(j * cols + k, m);
        }
      }
      scene.add(mesh);
      return mesh;
    });
    // r184 clears every MRT attachment after the first to (0, 0, 0, 1); empty texels need shape.w = 0 to filter cleanly
    const blank = new THREE.MeshBasicNodeMaterial({ depthWrite: false });
    blank.blending = THREE.NoBlending;
    blank.mrtNode = mrt({ albedo: vec4(0, 0, 0, 0), shape: vec4(0, 0, 0, 0) });
    const backdrop = new THREE.Mesh(new THREE.PlaneGeometry(cols * tileWorld, rows * tileWorld), blank);
    backdrop.position.set((cols * tileWorld) / 2, (rows * tileWorld) / 2, -2 * radius);
    backdrop.renderOrder = -1;
    backdrop.frustumCulled = false;
    scene.add(backdrop);
    const prevTarget = r.getRenderTarget(), prevMRT = r.getMRT(), prevAuto = r.autoClear;
    const prevColor = r.getClearColor(new THREE.Color()), prevAlpha = r.getClearAlpha();
    r.setMRT(null);
    r.setRenderTarget(target);
    r.setClearColor(0x000000, 0);
    r.autoClear = true;
    r.render(scene, camera);
    r.setRenderTarget(prevTarget);
    r.setMRT(prevMRT);
    r.setClearColor(prevColor, prevAlpha);
    r.autoClear = prevAuto;
    for (const mesh of meshes) { mesh.material.dispose(); mesh.dispose(); }
    backdrop.geometry.dispose();
    blank.dispose();
    for (const p of parts) p.geometry.dispose();
    ready.value = 1;
  }

  function frame(view) {
    const yaw = safeAtan(view.x, view.z);
    const flip = mirror ? step(yaw, 0) : 0;
    const yawPos = mirror ? abs(yaw).mul((cols - 1) / Math.PI) : fract(yaw.mul(1 / (2 * Math.PI))).mul(cols);
    const row = rows > 1 ? asin(clamp(view.y, -1, 1)).add(P).mul((rows - 1) / (2 * P)).clamp(0, rows - 1) : 0;
    return vec4(yawPos, row, flip, 0);
  }

  function project(view, axis) {
    const v = mirror ? vec3(abs(view.x), view.y, view.z) : view;
    const a = mirror ? vec3(axis.x.mul(select(view.x.lessThan(0), -1, 1)), axis.y, axis.z) : axis;
    const right = vec3(v.z, 0, v.x.negate()).div(max(vec2(v.z, v.x).length(), 1e-4));
    const up = v.cross(right);
    return vec2(a.dot(right), a.dot(up));
  }

  const flip = (f, uvq) => vec2(mix(uvq.x, uvq.x.oneMinus(), f.z), uvq.y);

  function sample(f, uvB, blend = true) {
    // r184 has no sampler LOD clamp, so the shader picks the mip from the tile uv, which never jumps at a column seam
    const dx = dFdx(uvB), dy = dFdy(uvB);
    const lod = clamp(log2(max(max(dx.dot(dx), dy.dot(dy)), 1e-12)).mul(0.5).add(Math.log2(tile)), 0, maxLod);
    const edge = exp2(ceil(lod)).mul(0.5 / tile);
    const inner = clamp(uvB, edge, edge.oneMinus());
    const c0 = mirror ? min(floor(f.x), cols - 1) : floor(f.x).mod(cols);
    // Sampling a render target reads it upside down on both r184 backends
    const at = (col, row) => { const q = vec2(col, row).add(inner).div(vec2(cols, rows)); return vec2(q.x, q.y.oneMinus()); };
    const look = (t, col, row) => texture(t, at(col, row)).level(lod);
    let A, S;
    if (blend) {
      const c1 = mirror ? min(c0.add(1), cols - 1) : c0.add(1).mod(cols);
      const w = fract(f.x);
      const r0 = rows > 1 ? min(floor(f.y), rows - 1) : 0, r1 = rows > 1 ? min(r0.add(1), rows - 1) : 0;
      const wr = rows > 1 ? f.y.sub(r0) : 0;
      const quad = (t) => mix(mix(look(t, c0, r0), look(t, c1, r0), w), mix(look(t, c0, r1), look(t, c1, r1), w), wr);
      A = quad(target.textures[0]);
      S = quad(target.textures[1]);
    } else {
      const r = rows > 1 ? f.y.round() : 0;
      A = look(target.textures[0], c0, r);
      S = look(target.textures[1], c0, r);
    }
    const coverage = A.a;
    const n2 = S.xy.div(max(coverage, 1e-3)).sub(0.5).mul(2).mul(vec2(f.z.mul(-2).add(1), 1));
    const nz = sqrt(max(n2.dot(n2).oneMinus(), 0));
    return { albedo: A.rgb, coverage, normal: vec3(n2, nz), emissive: S.z, extra: S.w };
  }

  return {
    ready, radius, pivot, tileWorld, quadSize: tileWorld, textures: target.textures, frame, project, flip, sample, bake,
    atlasBytes: Math.round(cols * tile * rows * tile * 4 * 2 * 4 / 3),
    watch(mesh) {
      const prev = mesh.onBeforeRender;
      mesh.onBeforeRender = (...args) => { renderer ??= args[0]; mesh.onBeforeRender = prev; prev.apply(mesh, args); };
    },
    tick() { if (!baked && renderer) bake(renderer); },
    get baked() { return baked; },
    dispose() {
      if (!baked) for (const p of parts) p.geometry.dispose();
      baked = true;
      renderer = null;
      target.dispose();
    },
  };
}
