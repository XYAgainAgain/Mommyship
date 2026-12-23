import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import {
  Fn, attribute, uniform, varying, float, vec3, vec4, sin, cos, abs, exp, fract, floor, max, mix, sqrt, step, clamp,
  smoothstep, dot, length, select, modelViewMatrix, cameraProjectionMatrix,
} from 'three/tsl';
import { createRng } from './station-tree.js';

const TAU = Math.PI * 2;
const SEGMENTS = 20, RINGS = 6, SPARKS = 9;
const STRANDS = 2, TURNS = 4;

// Every rate is a whole number of turns per loop, so the clock wraps without a jump and stays precise for hours.
const LOOP = 100; // s
const uLoop = uniform(0);
const spin = (turns) => uLoop.mul(turns).mul(TAU);
const cube = (x) => x.mul(x).mul(x);
const wave = (x) => clamp(x.mul(0.5).add(0.5), 0, 1);
const unit = (v) => v.div(max(length(v), 1e-6));

const uFade = uniform(1).onObjectUpdate(({ object }) => object.userData.stationFade ?? 1);

/* All pads in one geometry. aBeam is (around 0–1, v 0–1, seed, w), w = 0 on a funnel and −1 on the swirl disc,
   v = disc center → rim or funnel plate → mouth; a spark's is (corner x, corner y, seed, 1). */
export function createBeamGeometry(pads, { radius, flare, height, lift, spark }) {
  const rng = createRng(420);
  const position = [], normal = [], beam = [], index = [];
  const vert = (p, n, b) => { position.push(...p); normal.push(...n); beam.push(...b); };
  const strip = (rings, at) => {
    const base = position.length / 3, row = SEGMENTS + 1;
    for (let r = 0; r <= rings; r++) for (let s = 0; s <= SEGMENTS; s++) at(s / SEGMENTS, r / rings);
    for (let r = 0; r < rings; r++) for (let s = 0; s < SEGMENTS; s++) {
      const i = base + r * row + s;
      index.push(i, i + 1, i + row, i + 1, i + row + 1, i + row);
    }
  };
  for (const [x, y, z] of pads) for (const side of [1, -1]) {
    for (const size of [1, 0.55]) {
      const seed = rng.next();
      strip(RINGS, (u, v) => {
        const c = Math.cos(u * TAU), s = Math.sin(u * TAU), r = size * (radius + (flare - radius) * v);
        vert([x + c * r, y + side * (lift + height * v), z + s * r], [c, 0, s], [u, v, seed, 0]);
      });
    }
    const seed = rng.next();
    strip(2, (u, v) => {
      const r = radius * v;
      vert([x + Math.cos(u * TAU) * r, y + side * lift, z + Math.sin(u * TAU) * r], [0, side, 0], [u, v, seed, -1]);
    });
    for (let k = 0; k < SPARKS; k++) {
      const id = (k + rng.next()) / SPARKS, base = position.length / 3;
      // A spark's normal slot holds (start angle, side, radius as a fraction of the outer funnel's).
      const path = [rng.next() * TAU, side, 0.25 + 0.7 * rng.next()];
      for (const [cx, cy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) vert([x, y, z], path, [cx, cy, id, 1]);
      index.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  geo.setAttribute('aBeam', new THREE.Float32BufferAttribute(beam, 4));
  geo.setIndex(index);
  geo.computeBoundingSphere();
  geo.userData.shape = new THREE.Vector4(radius, flare - radius, height, spark);
  geo.userData.lift = lift;
  return geo;
}

function createMaterial() {
  const pos = attribute('position', 'vec3'), nrm = attribute('normal', 'vec3'), info = attribute('aBeam', 'vec4');
  const uShape = uniform(new THREE.Vector4()).onObjectUpdate(({ object }) => object.geometry.userData.shape);
  const uLift = uniform(0).onObjectUpdate(({ object }) => object.geometry.userData.lift);
  const isSpark = info.w.greaterThan(0.5);
  const sparkV = fract(info.z.sub(uLoop.mul(13)));

  const viewPos = Fn(() => {
    const angle = nrm.x.sub(sparkV.mul(TAU * TURNS / STRANDS));
    const r = uShape.x.add(uShape.y.mul(sparkV)).mul(nrm.z);
    const center = pos.add(vec3(cos(angle).mul(r), nrm.y.mul(uLift.add(uShape.z.mul(sparkV))), sin(angle).mul(r)));
    const p = modelViewMatrix.mul(vec4(select(isSpark, center, pos), 1)).xyz;
    const size = length(modelViewMatrix.mul(vec4(1, 0, 0, 0)).xyz).mul(uShape.w);
    return p.add(select(isSpark, vec3(info.xy.mul(size), 0), vec3(0)));
  })();
  const vPos = varying(viewPos), vNormal = varying(modelViewMatrix.mul(vec4(nrm, 0)).xyz);
  const vInfo = varying(info), vSparkV = varying(sparkV);

  const m = new MeshBasicNodeMaterial();
  m.vertexNode = cameraProjectionMatrix.mul(vec4(viewPos, 1));
  m.colorNode = Fn(() => {
    const seed = vInfo.z, a = vInfo.x.mul(TAU), v = vInfo.y;
    // The wave moves toward v = 0, so the wisps screw into the plate.
    const flow = v.mul(TAU * TURNS).add(spin(51)).add(seed.mul(TAU));
    const warp = sin(a.add(v.mul(7)).add(spin(18)).add(seed.mul(11))).mul(0.45);
    const crest = wave(cos(a.mul(STRANDS).add(flow).add(warp)));
    const ribbon = cube(crest).mul(crest).mul(crest);
    const torn = sin(a.mul(3).sub(v.mul(9)).sub(spin(27)).add(seed.mul(17))).mul(0.35).add(0.65);
    // Dimming the far wall keeps its wisps from crossing the near wall's into a lattice.
    const slope = dot(unit(vNormal), unit(vPos));
    const facing = smoothstep(0.05, 0.85, abs(slope)).mul(smoothstep(-0.3, 0.3, slope).oneMinus().mul(0.75).add(0.25));
    const plate = step(vInfo.w, -0.5), rest = clamp(v.oneMinus(), 0, 1), env = mix(rest.mul(sqrt(rest)), sqrt(rest), plate);
    const wisp = env.mul(facing).mul(ribbon.mul(torn).mul(0.75).add(mix(0.07, 0.3, plate)).add(exp(v.mul(-7)).mul(0.22)));

    const c = vInfo.xy, d = abs(c);
    const dotGlow = cube(max(float(1).sub(length(c)), 0));
    const along = max(float(1).sub(d), 0), across = max(float(1).sub(d.mul(9)), 0);
    const glint = along.x.mul(across.y).add(along.y.mul(across.x));
    const twinkle = cube(wave(sin(spin(floor(seed.mul(48).add(40))).add(seed.mul(97)))));
    const sparkEnv = smoothstep(0, 0.12, vSparkV).mul(smoothstep(0.6, 1, vSparkV).oneMinus());
    const spark = dotGlow.add(glint.mul(0.6)).mul(twinkle.mul(0.9).add(0.1)).mul(sparkEnv);

    const lit = select(vInfo.w.greaterThan(0.5), spark, wisp);
    const tint = mix(vec3(0.16, 0.45, 1.0), vec3(0.62, 0.9, 1.0), clamp(lit.mul(1.3), 0, 1));
    const glow = clamp(lit, 0, 1).mul(uFade);
    return vec4(tint.mul(glow), glow.mul(mix(0.5, 1, plate)));
  })();
  // Purely additive light disappears over a sunlit white pad, so the beam also covers part of what's behind it.
  m.blending = THREE.CustomBlending;
  m.blendSrc = THREE.OneFactor;
  m.blendDst = THREE.OneMinusSrcAlphaFactor;
  m.transparent = true;
  m.depthWrite = false;
  m.side = THREE.DoubleSide;
  return m;
}

let sharedMaterial = null;

export function createBeamMesh(geometry) {
  sharedMaterial ??= createMaterial();
  const mesh = new THREE.Mesh(geometry, sharedMaterial);
  mesh.renderOrder = 6;
  mesh.raycast = () => {};
  return mesh;
}

export function setBeamTime(t) {
  uLoop.value = THREE.MathUtils.euclideanModulo(t, LOOP) / LOOP;
}

export function disposeBeamMaterial() {
  sharedMaterial?.dispose();
  sharedMaterial = null;
}
