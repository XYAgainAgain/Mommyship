/* Thoughtwater bells, tentacles, and glow, adapted from Aurelia by Holtsetio (MIT), https://github.com/holtsetio/aurelia.

   MIT License

   Copyright (c) 2025 Holtsetio

   Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
   documentation files (the "Software"), to deal in the Software without restriction, including without limitation
   the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to
   permit persons to whom the Software is furnished to do so, subject to the following conditions:

   The above copyright notice and this permission notice shall be included in all copies or substantial portions of
   the Software.

   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO
   THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
   AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
   TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
   SOFTWARE. */
import * as THREE from 'three/webgpu';
import {
  Fn, abs, cameraPosition, cameraViewMatrix, cross, dot, exp, fract, fwidth, length, mix, positionLocal, sin,
  smoothstep, step, uniform, uv, varying, vec3, vec4,
} from 'three/tsl';
import { haze, slot, cycles, TAU, frustumDist, spriteMaterial, instancedMesh, swatch } from '../../core/index.js';
import { rngKit, bandOf, inView, packInstances, disc, densityOf, murkVeil, AFTER_MURK, compileCompute, residencyUniforms, residentCellIndexJS, residentPitch, residentSalt } from '../common.js';
import { makePose, bellLocal, toWorld, normalizeSafe } from './pose.js';
import { N, STEP_HZ, createSim, strandStrip, strandVertex, strandGlow, softAcross, edgeAcross } from './strands.js';

const BAND = bandOf(800, 4500);
const GROUPS = 12;
const JELLY = ['aA', 'aB', 'aC', 'aD', 'aE'];
const STRAND = [...JELLY, 'aF'];

/* Red warns, blue calms, purple confuses (docs/osminok/ecology.md); radii and lengths in m, pulse in Hz */
const KINDS = [
  { weight: 0.3, r: [0.09, 0.16], hz: [0.9, 1.3], tents: 9, arms: 3, tentLen: [8, 11], lobes: 3, bundle: 3, spread: 0.13 },
  { weight: 0.4, r: [0.12, 0.24], hz: [0.32, 0.5], tents: 12, arms: 4, tentLen: [12, 16], lobes: 6, bundle: 1, spread: 0 },
  { weight: 0.3, r: [0.1, 0.2], hz: [0.55, 0.8], tents: 8, arms: 2, tentLen: [9, 13], lobes: 4, bundle: 2, spread: 0.1 },
];

function pickKind(rng) {
  let x = rng();
  for (let k = 0; k < KINDS.length; k++) { x -= KINDS[k].weight; if (x <= 0) return k; }
  return KINDS.length - 1;
}

function build(seed) {
  const { rng, range, int, sign } = rngKit(seed);
  const jellies = [], strands = [], jellyEnds = [], strandEnds = [], groups = [];
  for (let g = 0; g < GROUPS; g++) {
    const kind = pickKind(rng), K = KINDS[kind], n = int(2, 6);
    const dist = frustumDist(rng, 4, 18), sx = rng(), sy = rng();
    const speed = sign() * range(0.04, 0.16), rise = range(-0.025, 0.025), sig = rng();
    const margin = 1.9 + K.r[1] * K.tentLen[1] * 0.6;
    for (let m = 0; m < n; m++) {
      const R = range(...K.r), amp = range(0.25, 0.7), tentLen = R * range(...K.tentLen);
      const row = [
        [sx, sy, dist, speed],
        [range(-1.3, 1.3), range(-1, 1), range(-1.6, 1.6), R],
        [rng(), rng(), rng(), rng()],
        [kind, range(...K.hz), g, sig - m * 0.035],
        [margin, amp, rng(), rise],
      ];
      jellies.push(row);
      const order = [...Array(K.tents).keys()];
      for (let i = order.length - 1; i > 0; i--) { const j = int(0, i); [order[i], order[j]] = [order[j], order[i]]; }
      for (let t = 0; t < K.tents; t++) {
        const lobe = Math.floor(t / K.bundle), within = (t % K.bundle) - (K.bundle - 1) / 2;
        const az = K.bundle > 1 ? (lobe / K.lobes) * TAU + within * K.spread : ((t + 0.5) / K.tents) * TAU;
        strands.push([...row, [az, tentLen / (N - 1), 0, order[t] / K.tents]]);
      }
      for (let a = 0; a < K.arms; a++) {
        const armLen = R * range(3.5, 5);
        strands.push([...row, [((a + rng() * 0.4) / K.arms) * TAU, armLen / (N - 1), 1, -1]]);
      }
    }
    const members = jellies.slice(jellies.length - n);
    const mid = [0, 1, 2].map((k) => members.reduce((sum, r) => sum + r[1][k], 0) / n);
    groups.push({ kind, size: n, mid });
    jellyEnds.push(jellies.length);
    strandEnds.push(strands.length);
  }
  return { jellies, strands, jellyEnds, strandEnds, groups };
}

/* Lat-long dome: uv.x is the azimuth in turns, uv.y the zenith from apex 0 to margin 1 */
function bellGrid(az = 28, rings = 12) {
  const pos = [], uvs = [], index = [];
  for (let r = 0; r <= rings; r++) {
    for (let a = 0; a <= az; a++) { pos.push(0, 0, 0); uvs.push(a / az, r / rings); }
  }
  for (let r = 0; r < rings; r++) {
    for (let a = 0; a < az; a++) {
      const i = r * (az + 1) + a, j = i + az + 1;
      index.push(i, j, i + 1, i + 1, j, j + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(index);
  return g;
}

const byKind = (k, red, blue, purple) => mix(mix(red, blue, step(0.5, k)), purple, step(1.5, k));

function materials(U, shared, lightBuffer, ctx) {
  const A = slot('aA'), B = slot('aB'), C = slot('aC'), D = slot('aD'), E = slot('aE'), F = slot('aF');
  const P = makePose({ A, B, C, D, E }, U, shared);
  const tint = byKind(P.kind, U.red, U.blue, U.purple);
  const core = byKind(P.kind, U.redCore, U.blueCore, U.purpleCore);
  const tintV = varying(tint), coreV = varying(core);
  const pulseV = varying(P.pulse), contractV = varying(P.e), flareV = varying(P.flare), fadeV = varying(P.fade);
  const purpleV = varying(P.purple), RV = varying(P.R), kindV = varying(P.kind);

  // Bell
  const a = uv().x.mul(TAU), z = uv().y;
  const local = bellLocal(z, a, P);
  const zc = z.max(0.03);
  const pc = bellLocal(zc, a, P);
  const nLocal = cross(bellLocal(zc.add(0.02), a, P).sub(pc), bellLocal(zc, a.add(0.02), P).sub(pc));
  const world = P.center.add(toWorld(local, P));
  const bellPos = Fn((b) => {
    ctx.renderer ??= b.renderer;
    ctx.gpu = b.isAvailable('storageBuffer');
    return mix(P.center, world, P.on);
  })();
  const nW = varying(normalizeSafe(toWorld(nLocal, P))), wP = varying(world);
  const coreP = varying(P.center.add(P.up.mul(P.R.mul(0.12))));
  const V = normalizeSafe(cameraPosition.sub(wP));
  const ndv = abs(dot(normalizeSafe(nW), V));
  const rimBase = ndv.oneMinus().max(0);
  const rim = rimBase.mul(rimBase).mul(rimBase.sqrt());
  const folds = byKind(kindV, 5, 9, 7);
  const x = uv().x.mul(TAU).mul(folds).add(sin(z.mul(8).add(uv().x.mul(TAU * 3))).mul(2.2)).add(z.mul(5));
  const gyri = smoothstep(0, fwidth(x).add(0.3), abs(sin(x))).oneMinus().mul(smoothstep(0.08, 0.3, z));
  const tb = z.sub(pulseV.mul(3.6).sub(0.15)).div(0.12);
  const wave = exp(tb.mul(tb).negate());
  const margin = smoothstep(0.82, 1, z);
  const cd = length(cross(V, coreP.sub(wP))).div(RV.mul(0.32));
  const coreGlow = exp(cd.mul(cd).negate());
  const flicker = sin(fract(cycles(2.3).add(z.mul(2))).mul(TAU)).mul(0.5).add(0.5);
  const furrow = mix(tintV, coreV, purpleV.mul(flicker));
  const glow = tintV.mul(rim.mul(0.55).add(margin.mul(0.35)))
    .add(furrow.mul(gyri).mul(wave.mul(1.4).add(0.18)))
    .add(coreV.mul(coreGlow).mul(contractV.mul(0.9).add(0.5)))
    .mul(U.gain).mul(flareV.mul(2.2).add(1));
  const lit = lightBuffer ? lightBuffer.lightAt().mul(U.bellLight).mul(rim.add(0.25)) : vec3(0, 0, 0);
  // The murk veil rides the haze varyings, which saves the bell an inter-stage variable
  const bellHaze = varying(haze(length(world.sub(cameraPosition))).mul(murkVeil(world, P.on)));
  const bell = spriteMaterial(bellPos, vec4(glow.add(lit).mul(bellHaze).mul(fadeV), 1));
  bell.side = THREE.DoubleSide;
  bell.forceSinglePass = true;

  // Strands
  const sv = strandVertex({ P, F, U, read: ctx.sim.read });
  const t = uv().y;
  const armV = varying(F.z), coverV = varying(sv.cover), strandHaze = varying(haze(sv.dist).mul(murkVeil(sv.pos, sv.keep)));
  const glint = strandGlow({ t, pulse: pulseV });
  const strandCol = mix(tintV, coreV, armV.mul(edgeAcross()).mul(0.6))
    .mul(glint.mul(U.tentGlow).mul(1.1).add(0.22).add(flareV.mul(0.8)));
  const strandA = softAcross().mul(coverV.sqrt()).mul(t.mul(-0.6).add(1)).mul(armV.mul(0.4).add(0.6));
  const strand = spriteMaterial(sv.pos, vec4(strandCol.mul(strandA).mul(U.gain).mul(strandHaze).mul(fadeV), 1));
  strand.side = THREE.DoubleSide;
  strand.forceSinglePass = true;

  // Light buffer halo, facing the real camera
  const right = vec3(cameraViewMatrix.element(0).x, cameraViewMatrix.element(1).x, cameraViewMatrix.element(2).x);
  const up = vec3(cameraViewMatrix.element(0).y, cameraViewMatrix.element(1).y, cameraViewMatrix.element(2).y);
  const size = P.R.mul(U.lightSpread).mul(P.on);
  const haloPos = P.center.add(right.mul(positionLocal.x).add(up.mul(positionLocal.y)).mul(size));
  const haloHaze = varying(haze(length(P.center.sub(cameraPosition))));
  const pulseLight = contractV.mul(0.7).add(0.3).add(flareV.mul(2.5));
  const halo = spriteMaterial(haloPos, vec4(tintV.mul(disc(3)).mul(pulseLight).mul(U.lightGain).mul(haloHaze).mul(fadeV), 1));
  return { bell, strand, halo };
}

export function create({ seed = 1, quality = 'high', lightBuffer = null, shared = null, renderer = null } = {}) {
  const group = new THREE.Group(), lightGroup = new THREE.Group();
  group.name = 'critters-thoughtwater';
  const uniforms = {
    ...residencyUniforms(), castSalt: uniform(residentSalt(seed)),
    gain: uniform(1.3), lightGain: uniform(0.6), lightSpread: uniform(8), bellLight: uniform(0.6),
    speed: uniform(1), pulseRate: uniform(1), tentGlow: uniform(1),
    drag: uniform(2.2), sag: uniform(0.18), bend: uniform(1.2), jet: uniform(1.2), follow: uniform(0.75), turb: uniform(0.12), fan: uniform(0.35),
    red: uniform(swatch(0xff3a5c)), blue: uniform(swatch(0x4f7cff)), purple: uniform(swatch(0xa64dff)),
    redCore: uniform(swatch(0xffb347)), blueCore: uniform(swatch(0xa8f4ff)), purpleCore: uniform(swatch(0x7dff9e)),
    band: uniform(new THREE.Vector4(...BAND)),
    inspect: uniform(-1), win: uniform(new THREE.Vector3()), cam: uniform(new THREE.Vector3()),
    simDt: uniform(1 / 60), simSteps: uniform(3), strandBase: uniform(0), strandEnd: uniform(0), keepTent: uniform(1), solved: uniform(0),
    reset: uniform(0), fresh: uniform(-2),
  };
  const { jellies, strands, jellyEnds, strandEnds, groups } = build(seed);
  const packed = new Float32Array(strands.length * 6 * 4);
  strands.forEach((row, s) => row.forEach((v, k) => packed.set(v, (s * 6 + k) * 4)));
  // The backend is final only after init, since a failed WebGPU init swaps in WebGL2
  const ctx = { renderer, gpu: renderer?._initialized === true ? renderer.backend.isWebGPUBackend === true : null };
  ctx.sim = createSim({ data: packed, count: strands.length, init: new Float32Array(strands.length * N * 4), U: uniforms, shared });

  const bellBase = bellGrid(), stripBase = strandStrip(), quad = new THREE.PlaneGeometry(1, 1);
  const bellGeo = packInstances(bellBase, jellies, JELLY);
  const haloGeo = packInstances(quad, jellies, JELLY);
  const strandGeo = packInstances(stripBase, strands, STRAND);
  const m = materials(uniforms, shared, lightBuffer, ctx);
  const bellMesh = instancedMesh(bellGeo, m.bell), strandMesh = instancedMesh(strandGeo, m.strand);
  const haloMesh = instancedMesh(haloGeo, m.halo);
  bellMesh.renderOrder = strandMesh.renderOrder = AFTER_MURK;
  group.add(strandMesh, bellMesh);
  lightGroup.add(haloMesh);
  /* Groups whose strands are solving in place; any other group's strands are stale until settled */
  const live = new Uint8Array(GROUPS);
  const cells = new Int32Array(GROUPS);
  const work = new Uint8Array(GROUPS);
  const settle = Array(89).fill(ctx.sim.kernel);
  let kept = 0, pendingFresh = null;
  const startOf = (g) => (g ? strandEnds[g - 1] : 0), jellyStart = (g) => (g ? jellyEnds[g - 1] : 0);
  const drawn = () => {
    const i = uniforms.inspect.value;
    const g = i >= 0 ? Math.max(kept, i + 1) : kept;
    bellGeo.instanceCount = haloGeo.instanceCount = jellyStart(g);
    strandGeo.instanceCount = startOf(g);
  };
  const solve = (g0, g1, steps, dt) => {
    uniforms.strandBase.value = startOf(g0);
    uniforms.strandEnd.value = startOf(g1);
    uniforms.simDt.value = dt;
    uniforms.simSteps.value = Math.min(Math.max(Math.ceil(dt * STEP_HZ - 0.01), 1), 9);
    ctx.renderer.compute(steps, startOf(g1) - startOf(g0));
  };
  /* One reset step lays strands straight off their roots, then the rest settle them; -2 is below every rank */
  const settleRun = (g0, g1, from) => {
    uniforms.fresh.value = from;
    uniforms.reset.value = 1;
    solve(g0, g1, ctx.sim.kernel, 1 / 60);
    uniforms.reset.value = 0;
    solve(g0, g1, settle, 1 / 60);
    uniforms.fresh.value = -2;
  };
  const api = {
    group, lightGroup, uniforms, groups,
    setDensity(f) {
      const want = Math.round(jellies.length * Math.min(Math.max(f, 0), 1));
      kept = 0;
      while (kept < jellyEnds.length && jellyEnds[kept] <= want) kept++;
      const keepTent = 0.4 + 0.6 * Math.min(Math.max((f - 0.3) / 0.7, 0), 1);
      const was = uniforms.keepTent.value;
      if (keepTent > was) pendingFresh = Math.min(pendingFresh ?? was, was);
      uniforms.keepTent.value = keepTent;
      drawn();
    },
    /* Pins one group at `center` (m) for the orbit view, drawn whatever the tier; -1 returns to the dive */
    inspect(groupIndex = -1, center = null) {
      const i = Number.isFinite(groupIndex) ? Math.min(Math.max(Math.trunc(groupIndex), -1), GROUPS - 1) : -1;
      const moved = i >= 0 && center && !center.equals(uniforms.win.value);
      if (i !== uniforms.inspect.value || moved) live.fill(0);
      uniforms.inspect.value = i;
      if (center) uniforms.win.value.copy(center);
      drawn();
    },
    update(dt, camera, frame) {
      uniforms.cam.value.copy(camera.position);
      const b = uniforms.band.value;
      const i = uniforms.inspect.value, inspecting = i >= 0;
      const visible = (inspecting || shared?.showAll.value > 0 || inView(frame.depth, frame.viewM * 2, [b.x, b.y, b.z, b.w])) && bellGeo.instanceCount > 0;
      bellMesh.visible = strandMesh.visible = haloMesh.visible = visible;
      if (!visible) { live.fill(0); pendingFresh = null; }
      if (!visible || !ctx.renderer || !ctx.gpu) return;
      const lo = inspecting ? i : 0, hi = inspecting ? i + 1 : kept;
      for (let g = 0; g < GROUPS; g++) if (g < lo || g >= hi) live[g] = 0;
      const fresh = pendingFresh;
      pendingFresh = null;
      for (let g = lo; g < hi; g++) {
        const [A, , , , E] = jellies[jellyStart(g)];
        const cell = inspecting ? 0 : residentCellIndexJS(A[1], residentPitch(A[2], E[0]), camera.position.y);
        work[g] = !live[g] ? 2 : Number(cells[g] !== cell);
        cells[g] = cell;
      }
      for (let start = lo; start < hi;) {
        const kind = work[start];
        let end = start + 1;
        while (end < hi && work[end] === kind) end++;
        if (kind === 2) settleRun(start, end, -2);
        else if (kind === 1) {
          // Start the incoming resident at its own root when the slot changes cells.
          uniforms.reset.value = 1;
          solve(start, end, ctx.sim.kernel, 1 / 60);
          uniforms.reset.value = 0;
        } else if (fresh !== null) settleRun(start, end, fresh);
        live.fill(1, start, end);
        start = end;
      }
      if (dt > 0 && hi > lo) solve(lo, hi, ctx.sim.kernel, Math.min(dt, 0.05));
      uniforms.solved.value = 1;
    },
    compile: (r) => {
      ctx.renderer ??= r;
      return r.backend.isWebGPUBackend === true ? compileCompute(r, ctx.sim.kernel) : Promise.resolve();
    },
    backend: () => (ctx.gpu === null ? 'pending' : ctx.gpu ? 'Verlet compute' : 'analytic trail'),
    stats: () => jellyStart(kept),
    dispose() {
      for (const g of [bellGeo, haloGeo, strandGeo, bellBase, stripBase, quad]) g.dispose();
      for (const mat of [m.bell, m.strand, m.halo]) mat.dispose();
      ctx.sim.dispose(ctx.renderer);
    },
  };
  api.setDensity(densityOf(quality));
  return api;
}
