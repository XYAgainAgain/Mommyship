import {
  Fn, If, Loop, abs, atomicAdd, atomicLoad, atomicStore, clamp, cos, cross, dot, exp, float, floor, instanceIndex, instancedArray,
  int, length, min, mix, select, sign, sin, smoothstep, uint, vec2, vec3, vec4,
} from 'three/tsl';
import { hash33, uTanHalf, uAspect } from '../core/index.js';
import { compileCompute } from './common.js';

export const HIST = 16, HIST_STEP = 0.05; // pointer samples, s apart; entry 0 is now
const LAG = 0.15, RIPPLE = 600; // s before the nearest fish notice the pointer; CSS px/s the news spreads outward

/* The pointer as a fish at world Pw sees it, shared by the flock and the formula path. Each fish reads the pointer
   as it was LAG plus its distance over RIPPLE ago; U.mood scales the scatter (y) and its reach (z). */
export function pointerPush(U, Pw, partScale, trait) {
  const D = U.cam.z.sub(Pw.z).max(0.5);
  const ndc = vec2(Pw.x.sub(U.cam.x).div(D.mul(uTanHalf).mul(uAspect)), Pw.y.sub(U.cam.y).div(D.mul(uTanHalf)));
  const half = U.view.mul(0.5);
  const delay = length(ndc.sub(U.hist.element(0).xy).mul(half)).div(RIPPLE).add(LAG).min((HIST - 1) * HIST_STEP - 1e-3);
  const x = delay.div(HIST_STEP), j = floor(x).toInt();
  const seen = mix(U.hist.element(j), U.hist.element(j.add(1)), x.sub(floor(x)));
  const dpx = ndc.sub(seen.xy).mul(half);
  const d = length(dpx);
  const reach = U.part.mul(partScale).mul(U.mood.z).max(1);
  const k = clamp(d.div(reach).oneMinus(), 0, 1);
  const away = dpx.div(d.max(1e-3)), c = cos(trait.z), s = sin(trait.z);
  const bold = trait.y.mul(U.mood.x).mul(seen.z);
  // A bold fish closes on the pointer and stops short of it
  const nose = bold.mul(smoothstep(250, 450, d).oneMinus()).mul(smoothstep(25, 60, d));
  const mPerPx = D.mul(uTanHalf).mul(2).div(U.view.y);
  return {
    dir: vec2(away.x.mul(c).sub(away.y.mul(s)), away.x.mul(s).add(away.y.mul(c))),
    shove: k.mul(k).mul(trait.w).mul(seen.z).mul(U.mood.y).mul(bold.mul(-0.7).add(1)), reach, mPerPx,
    toward: vec3(dpx.negate(), 0).mul(mPerPx), nose,
  };
}

/* School-frame axes: x along the heading, z across it, both level; heading is (cos, sin) of yaw in world x–z */
export const toFrame = (p, h) => vec3(p.x.mul(h.x).add(p.z.mul(h.y)), p.y, p.z.mul(h.x).sub(p.x.mul(h.y)));

/* Cell ids wrap at 16 per axis, so each school owns a fixed 4096-cell block; fish 16 cells apart share a cell
   and the distance test drops them */
const K = 8; // fish kept per cell
const CELL = 1.9; // body lengths; cell edge and neighbor radius

/* Boids in school-local space (world = school center + local); each fish reads the 3 × 3 × 3 cells
   around its own, which hold every fish within CELL, so a step costs O(fish · 27 · K) */
export function createFlock({ count, schools, initPos, initVel, meta, traits, U }) {
  const TABLE = schools * 4096;
  const pos = instancedArray(initPos.slice(), 'vec4'); // local xyz m, w = tail-beat phase 0–1
  const vel = instancedArray(initVel.slice(), 'vec4'); // local xyz m/s, w = roll rad
  const next = instancedArray(count, 'vec4');
  const home = instancedArray(initPos, 'vec4');
  const homeVel = instancedArray(initVel, 'vec4');
  const cellCount = instancedArray(TABLE, 'uint').toAtomic();
  const cellSlots = instancedArray(TABLE * K, 'uint');
  const info = instancedArray(meta, 'vec2'); // school, rank in school 0–1
  const trait = instancedArray(traits, 'vec4'); // half side × (1 + straggle 0–1), boldness 0–1, scatter angle rad, scatter gain

  const schoolOf = (i) => info.element(i).x;
  const cellIdx = (c, si) => c.x.toInt().bitAnd(15)
    .bitOr(c.y.toInt().bitAnd(15).shiftLeft(4))
    .bitOr(c.z.toInt().bitAnd(15).shiftLeft(8))
    .bitOr(si.shiftLeft(12)).toUint();

  const clear = Fn(() => {
    atomicStore(cellCount.element(instanceIndex), uint(0));
  })().compute(TABLE);

  const bin = Fn(() => {
    const si = int(schoolOf(instanceIndex));
    If(info.element(instanceIndex).y.lessThan(U.center.element(si).w), () => {
      const cs = U.vel.element(si).w.mul(CELL);
      const idx = cellIdx(floor(pos.element(instanceIndex).xyz.div(cs)), si).toVar();
      const slot = atomicAdd(cellCount.element(idx), uint(1)).toVar();
      If(slot.lessThan(uint(K)), () => {
        cellSlots.element(idx.mul(uint(K)).add(slot)).assign(instanceIndex);
      });
    });
  })().compute(count);

  const steer = Fn(() => {
    const fi = float(instanceIndex);
    const s = schoolOf(instanceIndex);
    const si = int(s);
    const C = U.center.element(si), Vs = U.vel.element(si), A = U.acc.element(si), M = U.misc.element(si), H = U.shape.element(si);
    const u = Vs.w, R = M.z;
    const p = pos.element(instanceIndex).xyz.toVar();
    const v = vel.element(instanceIndex).toVar();
    const T = trait.element(instanceIndex);
    const loose = abs(T.x).sub(1), heading = vec2(cos(H.w), sin(H.w));
    const cs = u.mul(CELL), sepR = u.mul(1.8);
    const base = floor(p.div(cs)).toVar();
    const sep = vec3(0).toVar(), aliSum = vec3(0).toVar(), cohSum = vec3(0).toVar(), n = float(0).toVar();

    Loop({ start: 0, end: 27, type: 'int', name: 'c' }, ({ c }) => {
      const o = vec3(float(c.mod(3)), float(c.div(3).mod(3)), float(c.div(9))).sub(1);
      const idx = cellIdx(base.add(o), si).toVar();
      const cnt = int(min(atomicLoad(cellCount.element(idx)), uint(K))).toVar();
      Loop({ start: 0, end: cnt, type: 'int', name: 'k' }, ({ k }) => {
        const other = cellSlots.element(idx.mul(uint(K)).add(uint(k))).toVar();
        const dv = pos.element(other).xyz.sub(p).toVar();
        const d2 = dot(dv, dv);
        const same = schoolOf(other).equal(s).and(other.notEqual(instanceIndex));
        If(same.and(d2.lessThan(cs.mul(cs))), () => {
          const d = d2.sqrt().max(1e-4);
          const near = clamp(d.div(sepR).oneMinus(), 0, 1);
          sep.subAssign(dv.div(d).mul(near.mul(near)));
          aliSum.addAssign(vel.element(other).xyz);
          cohSum.addAssign(dv);
          n.addAssign(1);
        });
      });
    });

    const has = n.greaterThan(0), nn = n.max(1);
    const acc = sep.mul(u.mul(U.sep)).toVar();
    acc.addAssign(select(has, aliSum.div(nn).sub(v.xyz).mul(1.6), vec3(0)));
    acc.addAssign(select(has, cohSum.div(nn).mul(loose.mul(-0.25).add(0.35)).mul(M.w.mul(-0.6).add(1)), vec3(0)));
    const push = pointerPush(U, C.xyz.add(p), A.w, T);
    // Soft wall in the school's shape and heading, around this fish's half of a split; stragglers and bold fish roam past it
    const pr = p.sub(U.split.element(si).xyz.mul(sign(T.x)));
    const f = toFrame(pr, heading);
    const out = length(f.div(H.xyz.mul(R).mul(vec3(1, 0.55, 0.83)))).sub(loose.mul(0.9).add(1)).max(0);
    acc.subAssign(pr.mul(out.mul(2.5).add(loose.mul(-0.02).add(0.03))).mul(push.nose.oneMinus()));
    acc.subAssign(v.xyz.mul(0.35));
    // Fish at the back keep their old course longer, so a turn ripples from the head of the school to its tail
    const back = clamp(f.x.div(H.x.mul(R)).mul(-0.5).add(0.5), 0, 1);
    acc.subAssign(A.xyz.mul(back.mul(0.8).add(0.4)));
    acc.addAssign(push.toward.mul(push.nose.mul(2)));
    const jitter = hash33(vec3(fi, U.frame, s)).sub(0.5).mul(u.mul(5)).mul(push.shove.mul(4).add(1));
    acc.addAssign(jitter);

    const vw = v.xyz.add(Vs.xyz);
    acc.subAssign(vec3(0, v.y.mul(0.8), 0));

    acc.addAssign(vec3(push.dir, 0).mul(push.shove.mul(u.mul(55))));

    const up = vec3(p.x, p.y.add(R.mul(0.8)), p.z);
    acc.addAssign(up.div(length(up).max(1e-3)).mul(u.mul(25).mul(U.flee.min(1))));

    const nv = vw.add(acc.mul(U.dt)).toVar();
    const sp = length(nv);
    const top = u.mul(mix(5, 26, U.flee.min(1))).max(length(Vs.xyz).add(u.mul(3)));
    nv.assign(nv.div(sp.max(1e-4)).mul(clamp(sp, u.mul(0.8), top)));
    // Steepness is limited against the school, so a school that rises or sinks fast keeps its fish
    const loc = nv.sub(Vs.xyz).toVar();
    const lift = loc.length().mul(0.55);
    loc.assign(vec3(loc.x, clamp(loc.y, lift.negate(), lift), loc.z));
    next.element(instanceIndex).assign(vec4(loc, v.w));
  })().compute(count);

  const integrate = Fn(() => {
    const si = int(schoolOf(instanceIndex));
    const Vs = U.vel.element(si), A = U.acc.element(si);
    const u = Vs.w;
    const P = pos.element(instanceIndex), V = vel.element(instanceIndex);
    If(U.reset.greaterThan(0.5), () => {
      P.assign(home.element(instanceIndex));
      V.assign(homeVel.element(instanceIndex));
    }).Else(() => {
      const old = V.toVar(), nv = next.element(instanceIndex).xyz.toVar();
      const vw = nv.add(Vs.xyz);
      const speed = length(vw);
      const f = vw.div(speed.max(1e-4));
      const s0 = cross(f, vec3(0, 1, 0));
      const side = s0.div(length(s0).max(1e-4));
      const lateral = dot(nv.sub(old.xyz).div(U.dt.max(1e-4)).add(A.xyz), side);
      const target = clamp(lateral.div(u).mul(U.bank).mul(0.05), -0.75, 0.75);
      const roll = mix(old.w, target, exp(U.dt.mul(-6)).oneMinus());
      const beat = speed.div(u).mul(0.35).add(2.2).mul(U.dt); // 2.2 Hz plus 0.35 Hz per body length/s
      const ph = P.w.add(beat);
      P.assign(vec4(P.xyz.add(nv.mul(U.dt)), ph.sub(floor(ph))));
      V.assign(vec4(nv, roll));
    });
  })().compute(count);

  const passes = [clear, bin, steer, integrate];
  const moving = passes.slice(1);
  const buffers = [pos, vel, next, home, homeVel, cellCount, cellSlots, info, trait];
  return {
    pos, vel,
    /* Only the first `live` fish move; the rank sort keeps every school's share inside that slice. A reset
       sends every fish home, so a later tier raise finds none stranded. */
    step(renderer, live, reset = false) {
      // r184 bounds-checks each kernel against its `count` uniform and derives the dispatch from it
      if (reset) {
        integrate.count = count;
        renderer.compute(integrate);
        return;
      }
      bin.count = steer.count = integrate.count = live;
      renderer.compute(clear);
      renderer.compute(moving);
    },
    compile: (renderer) => compileCompute(renderer, passes),
    /* r184 has no public call that frees a storage buffer */
    dispose(renderer) {
      for (const p of passes) p.dispose();
      for (const b of buffers) renderer?._attributes?.delete(b.value);
    },
  };
}
