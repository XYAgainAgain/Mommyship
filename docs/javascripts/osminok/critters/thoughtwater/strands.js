/* Verlet tentacles and oral arms, adapted from Aurelia by Holtsetio (MIT), https://github.com/holtsetio/aurelia,
   src/physics/verletPhysics.js and src/medusaTentacles.js.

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
  Fn, If, Loop, abs, dot, floor, cameraPosition, cameraProjectionMatrix, cos, cross, exp, float, fract, instanceIndex, instancedArray,
  length, max, min, mix, positionLocal, screenSize, sin, smoothstep, step, storage, uint, uv, vec3, vec4,
} from 'three/tsl';
import { cycles, TAU } from '../../core/index.js';
import { makePose, normalizeSafe, rootLocal, toWorld } from './pose.js';

/* Points per strand; a frame runs ceil(dt × STEP_HZ) Verlet steps, so no step is longer than 1/STEP_HZ s */
export const N = 16;
export const STEP_HZ = 180;
/* Follow-the-leader velocity correction (Müller 2012, "Fast Simulation of Inextensible Hair and Fur"); it keeps tips from kinking */
const DFTL = 0.6;

/* One thread walks one strand root to tip, so each segment solves against its parent's new position in one pass.
   r184's WebGL2 compute is transform feedback (one write per invocation), so WebGL2 draws the analytic trail instead. */
export function createSim({ data, count, init, U, shared }) {
  const D = instancedArray(data, 'vec4');
  const R = instancedArray(init, 'vec4');
  const Ro = instancedArray(init.slice(), 'vec4');
  const read = storage(R.value, 'vec4', R.value.count).toReadOnly();
  const kernel = Fn(() => {
    const s = instanceIndex.add(uint(U.strandBase));
    If(float(s).lessThan(U.strandEnd), () => {
      const row = s.mul(6);
      const at = (k) => D.element(row.add(k));
      const F = at(5);
      const P = makePose({ A: at(0), B: at(1), C: at(2), D: at(3), E: at(4) }, U, shared);
      /* Not gated on P.on: band-faded jellies keep solving, so the CPU group ranges are the whole activity record */
      /* U.fresh limits a pass to strands at or above a tentacle rank, so a density raise settles only the new ones */
      If(F.w.lessThan(U.keepTent.sub(1e-4)).and(F.w.greaterThan(U.fresh.sub(1e-4))), () => {
        const base = s.mul(N);
        const root = toWorld(rootLocal(F, P), P);
        const prevRoot = R.element(base).xyz.toVar();
        const seg = F.y;
        const h = U.simDt.div(U.simSteps);
        /* The root's Ro.w holds the last step's h: p − po spans that step, so it rescales to this one */
        const hPrev = Ro.element(base).w;
        const carry = hPrev.greaterThan(0).select(h.div(hPrev.max(1e-6)), float(1)).toVar();
        const keep = exp(U.drag.mul(h).negate());
        const sag = vec3(0, U.sag.negate(), 0).mul(h).mul(h);
        /* U.bend is a rate (1/s) at which each joint relaxes toward straight */
        const bend = exp(U.bend.mul(F.z.mul(0.6).add(1)).mul(h).negate()).oneMinus();
        const jet = P.up.mul(P.eV.max(0).mul(P.R).mul(U.jet).negate());
        const radial = root.sub(P.up.mul(dot(root, P.up)));
        const lead = normalizeSafe(P.up.sub(normalizeSafe(radial).mul(U.fan.mul(F.z.oneMinus()))));
        /* w = 0 marks a strand never solved; it and any reset pass start as a straight line off the root */
        If(R.element(base).w.lessThan(0.5).or(U.reset.greaterThan(0.5)), () => {
          Loop({ start: 0, end: N, type: 'uint', condition: '<', name: 'r' }, ({ r }) => {
            const q = vec4(root.sub(lead.mul(seg.mul(float(r)))), 1);
            R.element(base.add(r)).assign(q);
            Ro.element(base.add(r)).assign(q);
          });
          prevRoot.assign(root);
        });
        Loop({ start: 0, end: U.simSteps, type: 'uint', condition: '<', name: 'k' }, ({ k }) => {
          const p0 = mix(prevRoot, root, float(k.add(1)).div(U.simSteps)).toVar();
          R.element(base).assign(vec4(p0, 1));
          const pm1 = p0.toVar(), pm2 = p0.add(lead.mul(seg)).toVar(), roPrev = p0.toVar(), shift = vec3(0, 0, 0).toVar();
          Loop({ start: 1, end: N, type: 'uint', condition: '<', name: 'j' }, ({ j }) => {
            const idx = base.add(j), fj = float(j);
            const p = R.element(idx).xyz.add(shift).toVar();
            const po = Ro.element(idx).xyz.add(shift);
            const swirl = vec3(
              sin(fract(cycles(0.11).add(fj.mul(0.13)).add(F.x.mul(0.7))).mul(TAU)),
              sin(fract(cycles(0.07).add(fj.mul(0.09)).add(F.x.mul(1.3))).mul(TAU)).mul(0.5),
              sin(fract(cycles(0.09).add(fj.mul(0.17)).add(F.x.mul(0.4))).mul(TAU)),
            ).mul(U.turb);
            const water = P.waterRel.add(jet.mul(exp(fj.mul(-0.35)))).add(swirl).mul(h);
            const pn = p.add(mix(water, p.sub(po).mul(carry), keep)).add(sag).toVar();
            /* The bend shifts p and po together, and the shift carries down to the tip, so it reshapes without adding speed.
               Any share left as speed (even via the length pull) rings like an undamped spring and whips the tip. */
            const cb = pm1.add(normalizeSafe(pm1.sub(pm2)).mul(seg)).sub(pn).mul(bend).toVar();
            pn.addAssign(cb);
            shift.addAssign(cb);
            const free = pn.toVar();
            const d = pn.sub(pm1);
            pn.assign(pm1.add(d.mul(seg.div(length(d).max(1e-5)))));
            Ro.element(idx.sub(1)).assign(vec4(roPrev.add(pn.sub(free).mul(DFTL)), 1));
            roPrev.assign(p.add(cb));
            Ro.element(idx).assign(vec4(roPrev, 1));
            R.element(idx).assign(vec4(pn, 1));
            pm2.assign(pm1);
            pm1.assign(pn);
          });
          carry.assign(1);
        });
        Ro.element(base).assign(vec4(root, h));
      });
    });
  })().compute(count);
  return {
    kernel, read,
    /* r184 has no public call that frees a storage buffer */
    dispose(renderer) { kernel.dispose(); for (const n of [D, R, Ro]) renderer?._attributes?.delete(n.value); },
  };
}

/* Drawn points per strand: two per particle span, through a Catmull-Rom spline */
const M = N * 2 - 1;

/* Strip of M points × 2 sides; position.x is the side, position.y the point index */
export function strandStrip() {
  const pos = [], uvs = [], index = [];
  for (let i = 0; i < M; i++) {
    for (const side of [-1, 1]) { pos.push(side, i, 0); uvs.push((side + 1) / 2, i / (M - 1)); }
    if (i < M - 1) { const a = i * 2; index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(index);
  return g;
}

function spline(read, fi) {
  const k = floor(fi).min(N - 2), f = fi.sub(k);
  const at = (o) => read.element(instanceIndex.mul(N).add(uint(k.add(o).clamp(0, N - 1)))).xyz;
  const p0 = at(-1), p1 = at(0), p2 = at(1), p3 = at(2);
  const b = p2.sub(p0), c = p0.mul(2).sub(p1.mul(5)).add(p2.mul(4)).sub(p3);
  const d = p1.sub(p2).mul(3).add(p3).sub(p0);
  const p = p1.mul(2).add(b.mul(f)).add(c.mul(f.mul(f))).add(d.mul(f.mul(f).mul(f))).mul(0.5);
  return { p, tangent: b.add(c.mul(f.mul(2))).add(d.mul(f.mul(f).mul(3))) };
}

/* Relative to the bell's center: a bent trail that streams with the water and ripples with each pulse */
function analyticPoint(i, F, P, U) {
  const t = i.div(N - 1);
  const L = F.y.mul(N - 1);
  const root = toWorld(rootLocal(F, P), P);
  const flow = normalizeSafe(P.waterRel.mul(0.5).sub(P.up.mul(0.1)).add(vec3(0, U.sag.div(U.drag).negate(), 0)));
  const out = normalizeSafe(root.sub(P.up.mul(dot(root, P.up)))).mul(U.fan.mul(F.z.oneMinus()));
  const mouth = root.sub(P.up.mul(L.mul(0.3))).add(out.mul(L.mul(0.15)));
  const tail = root.add(flow.mul(L.mul(0.9)));
  const u = t.oneMinus();
  const curve = root.mul(u.mul(u)).add(mouth.mul(u.mul(t).mul(2))).add(tail.mul(t.mul(t)));
  const w1 = sin(fract(P.pulse.sub(t.mul(1.3)).add(F.x.mul(0.5))).mul(TAU));
  const w2 = cos(fract(cycles(0.17).add(F.x.mul(0.31)).sub(t.mul(0.8))).mul(TAU));
  return curve.add(P.xh.mul(w1).add(P.zh.mul(w2)).mul(L.mul(0.04).mul(t)));
}

/* Faces the real view direction, so ribbons hold in the inspect orbit; cover is the share of a pixel the ribbon fills */
export function strandVertex({ P, F, U, read }) {
  const t = positionLocal.y.div(M - 1);
  const fi = t.mul(N - 1);
  const build = ({ p, tangent }, gate) => {
    const world = P.center.add(p);
    const view = normalizeSafe(cameraPosition.sub(world));
    const side = normalizeSafe(cross(normalizeSafe(tangent), view));
    const arm = F.z;
    const frill = sin(t.mul(41).add(F.x.mul(5))).mul(0.25).add(0.75);
    const twist = abs(cos(t.mul(7).add(F.x.mul(3)).add(P.spin))).mul(0.7).add(0.3);
    const hw = mix(t.mul(-0.75).add(1).mul(0.02), t.mul(-0.55).add(1).mul(0.1).mul(frill).mul(twist), arm).mul(P.R);
    const dist = length(world.sub(cameraPosition));
    const px = dist.mul(2).div(cameraProjectionMatrix.element(1).y.mul(screenSize.y));
    const hwE = max(hw, px.mul(0.6)).max(1e-6);
    const kept = P.on.mul(step(F.w, U.keepTent.sub(1e-4)));
    const keep = gate ? kept.mul(gate) : kept;
    return { pos: mix(P.center, world.add(side.mul(hwE).mul(positionLocal.x)), keep), cover: hw.div(hwE), dist, keep };
  };
  /* Storage strands hide until the first solve, so seed positions never draw */
  const gpu = build(spline(read, fi), U.solved);
  const ahead = analyticPoint(min(fi.add(0.5), N - 1), F, P, U), behind = analyticPoint(max(fi.sub(0.5), 0), F, P, U);
  const gl = build({ p: analyticPoint(fi, F, P, U), tangent: ahead.sub(behind) });
  const pick = (key) => Fn((b) => (b.isAvailable('storageBuffer') ? gpu[key] : gl[key]))();
  return { pos: pick('pos'), cover: pick('cover'), dist: pick('dist'), keep: pick('keep') };
}

/* Each pulse sends a glint from root to tip */
export function strandGlow({ t, pulse }) {
  const c = cos(fract(pulse.sub(t.mul(1.6))).mul(TAU)).mul(0.5).add(0.5).max(0);
  const c2 = c.mul(c), c4 = c2.mul(c2);
  return c4.mul(c2);
}

export const softAcross = () => {
  const x = uv().x.mul(2).sub(1);
  return x.mul(x).oneMinus().max(0);
};

export const edgeAcross = () => smoothstep(0.45, 1, uv().x.mul(2).sub(1).abs());
