import * as THREE from 'three/webgpu';
import {
  abs, cameraPosition, cos, dot, exp, fract, length, mix, positionLocal, sin, smoothstep, sqrt, step, uniform, uv, varying, vec2, vec3, vec4,
} from 'three/tsl';
import { haze, slot, wave, TAU, spriteMaterial, instancedMesh, currentVelocity, uCycle } from '../core/index.js';
import { PALETTES, rngKit, packInstances, densityOf, quadUV, disc, near, noise1, AVOID_MAX, glowMesh } from './common.js';

const BAND = [3500, 11500];
const LENGTH = [180, 320]; // m, past any real one, so a body never fits on screen
const YAW = 0.2; // rad either way; more turns the body end-on and pushes it back, so it shrinks on screen
const MIN_DIST = 10; // m from the camera to the nearest point of a body
const SAMPLES = 24;
const DENSE = AVOID_MAX / 2; // shared.avoid points per animal, packed over the part in view
const KIND = { stem: 0, bell: 1, gastro: 2, bract: 3, tentacle: 4, palpon: 5 };
const NAMES = ['rx', 'ry', 'rz', 'shape', 'wave', 'bend', 'spiral', 'pulse', 'pulseI', 'colA', 'colB', 'catchP'];
/* A catch: the pulse runs out both ways at PULSE_V m/s; the coil follows inward from each end, FRONT m of s per m of pulse */
const CATCH = { PULSE_V: 45, FRONT: 0.5, RAMP: 0.8, WIDTH: 5, LIGHT: 1.8 }; // RAMP: share of the body the coil front spans

/* Every seeded roll for a dive, before any geometry; the coil rolls once per dive */
export function plan(seed) {
  const { rng, range, int, pick, sign } = rngKit(seed);
  const n = rng() < 0.5 ? 1 : 2;
  const coilAt = rng() < 0.18 ? int(0, n - 1) : -1;
  const pal = PALETTES.abyss;
  const animals = [];
  for (let i = 0; i < n; i++) {
    const colA = pick(pal);
    // Near pairs (blue and violet, orange and amber) hide the second color of every third group
    const colB = pick(pal.filter((c) => Math.hypot(c[0] - colA[0], c[1] - colA[1], c[2] - colA[2]) > 0.45));
    const len = range(...LENGTH), grow = Math.sqrt(len / 80);
    animals.push({
      depth: range(4000, 11000), len, dist: range(25, 35), x: range(-20, 20), flip: rng() < 0.5,
      yaw: range(-YAW, YAW), pitch: range(-0.15, 0.15), speed: range(0.04, 0.12),
      k1: TAU / (range(22, 45) * grow), k2: TAU / (range(30, 60) * grow), a1: range(1.5, 3.2), a2: range(2, 4.5), bend: range(4, 12) * sign(),
      b: range(2.8, 4) / TAU, r0: 1.5, roll: range(1, 1.25), spin: rng() * TAU, ph1: rng() * TAU, ph2: rng() * TAU, bendPh: rng() * TAU,
      colA, colB, groupGap: range(1.3, 1.8), bells: int(8, 14), seed: int(1, 1e6), coil: i === coilAt,
    });
  }
  return animals;
}

/* Stem, bells, and zooid groups for one animal, each with a detail rank; tiers keep ranks below their density */
function rowsFor(a, idx, seed) {
  const { rng, range } = rngKit(seed);
  const out = [];
  const add = (rank, kind, s, off, size, aux, sel) => out.push({ rank, row: [[idx, s, kind, 0], [...off, size], [aux, sel, rng(), range(0.08, 0.3)]] });
  const necto = a.bells * 0.55;
  for (let s = -necto - 0.6; s < a.len; s += 1) add(0, KIND.stem, s, [0, 0, 0], 0.22, Math.min(1, a.len - s), 0);
  add(0, KIND.palpon, -necto - 0.8, [0, 0.15, 0], 0.9, 0, 1);
  for (let j = 0; j < a.bells; j++) {
    const side = j % 2 ? 1 : -1;
    add(j < 6 ? 0 : 0.4, KIND.bell, -0.3 - j * 0.55, [range(-0.15, 0.15), side * range(0.35, 0.55), range(-0.3, 0.3)], range(1.6, 2.4), 0, 0);
  }
  for (let j = 0, s = 0.8; s < a.len; j++, s += a.groupGap) {
    const sel = j % 3 === 2 ? 1 : 0;
    add(0, KIND.gastro, s, [range(-0.2, 0.2), range(-0.9, -0.5), range(-0.3, 0.3)], range(0.9, 1.3), 0, sel);
    add(0.35, KIND.bract, s + 0.3, [range(-0.3, 0.3), range(0.2, 0.6), range(-0.4, 0.4)], range(1.2, 1.8), 0, sel);
    add(0.5, KIND.palpon, s + 0.6, [range(-0.4, 0.4), range(-0.4, 0.1), range(-0.3, 0.3)], range(0.4, 0.65), 0, 1 - sel);
    dangleRows(add, s, sel, j, range);
  }
  return out;
}

/* The dangling parts, one tentacle per zooid group. A new tentacle replaces DANGLE, dangleRows, dangleNodes, and dangleTip together. */
const DANGLE = { root: -0.8, len: 7 }; // m: root below the stem, mean length
const GRAB_RANK = 0.6; // detail rank of the tentacles that catch prey

function dangleRows(add, s, sel, j, range) {
  add(j % 2 ? 0.85 : GRAB_RANK, KIND.tentacle, s, [range(-0.1, 0.1), DANGLE.root, range(-0.2, 0.2)], 0.16, range(DANGLE.len - 3, DANGLE.len + 3), sel);
}

function dangleNodes(top, sB, sC, grow) {
  const tu = positionLocal.y.negate().add(0.5);
  const tlen = sC.x.mul(grow);
  const swayT = wave(sC.w, sC.z).mul(tlen).mul(0.18).mul(tu.mul(tu));
  const pos = top.add(vec3(positionLocal.x.mul(sB.w).add(swayT), tu.mul(tlen).negate(), 0));
  const tx = uv().x.mul(2).sub(1), tv = uv().y.oneMinus();
  const beads = smoothstep(0.7, 0.95, fract(tv.mul(sC.x).mul(1.2))).mul(0.6).add(0.4);
  return { pos, shape: exp(tx.mul(tx).mul(-5)).mul(tv.oneMinus()).mul(beads) };
}

/* CPU twin of an average tentacle below stem point `p`, without its sway; g mirrors growAt */
function dangleTip(p, s, len, root, tip) {
  const g = Math.sin(Math.min(Math.max(s / len, 0), 1) * Math.PI) * 0.45 + 0.55;
  root.set(p.x, p.y + DANGLE.root * g, p.z);
  tip.set(p.x, root.y - DANGLE.len * g, p.z);
}

/* Share coiled at s: all at once, or after a catch, from each end inward over any partial coil. Mirrors coilNode. */
function coilAt(a, s) {
  if (!a.mode) return a.coil;
  return Math.max(a.coilBase, rampAt(a, s));
}

function rampAt(a, s) {
  const s0 = -a.bells * 0.55, L = a.len;
  const arr = Math.min(a.catchS - s0 + (s - s0) * CATCH.FRONT, L - a.catchS + (L - s) * CATCH.FRONT);
  return Math.min(Math.max((a.catchR - arr) / ((L - s0) * CATCH.RAMP * CATCH.FRONT), 0), 1);
}

/* Pulse travel (m) at which a catch coil is whole */
function coilDone(a) {
  const s0 = -a.bells * 0.55, L = a.len;
  return (L - s0) * ((1 + CATCH.FRONT) / 2 + CATCH.RAMP * CATCH.FRONT);
}

const coilNode = (s, U) => {
  const L = U.shape.x, sc = U.catchP.x, s0 = U.catchP.w;
  const arr = sc.sub(s0).add(s.sub(s0).mul(CATCH.FRONT)).min(L.sub(sc).add(L.sub(s).mul(CATCH.FRONT)));
  return mix(U.shape.y, U.catchP.y.sub(arr).div(L.sub(s0).mul(CATCH.RAMP * CATCH.FRONT)).clamp(0, 1).max(U.shape.y), U.spiral.w);
};

/* +x is forward, the head sits at the origin, and s (m) runs back from it. Mirrors curveNode. */
function localAt(a, s, out) {
  const L = a.len, env = Math.min(Math.max(s / L, 0), 1) * 0.7 + 0.3;
  const sy = Math.sin(s * a.k1 - a.ph1) * a.A1 * env;
  const sz = Math.sin(s * a.k2 - a.ph2) * a.A2 * env + Math.sin((s / L) * Math.PI + a.bendPh) * a.bend;
  const sIn = Math.max(L - s, 0);
  const th = (Math.sqrt(a.r0 * a.r0 + 2 * a.b * sIn) - a.r0) / a.b, r = a.r0 + a.b * th, ang = a.spin - th;
  const cx = r * Math.cos(ang) - a.hsx, cy = r * Math.sin(ang) - a.hsy, cz = Math.sin(s * a.k2 - a.ph2) * 0.4;
  const c = coilAt(a, s);
  return out.set(-s + (cx + s) * c, sy + (cy - sy) * c, sz + (cz - sz) * c);
}

/* Mirrors localAt, then turns the body into the world by its rotation columns */
function curveNode(s, U) {
  const L = U.shape.x, coil = coilNode(s, U);
  const env = s.div(L).clamp(0, 1).mul(0.7).add(0.3);
  const sy = sin(s.mul(U.wave.x).sub(U.shape.z)).mul(U.wave.z).mul(env);
  const w2 = sin(s.mul(U.wave.y).sub(U.shape.w));
  const sz = w2.mul(U.wave.w).mul(env).add(sin(s.div(L).mul(Math.PI).add(U.bend.y)).mul(U.bend.x));
  const b = U.bend.z, r0 = U.bend.w;
  const sIn = L.sub(s).max(0);
  const th = sqrt(r0.mul(r0).add(sIn.mul(b).mul(2)).max(0)).sub(r0).div(b);
  const r = r0.add(b.mul(th)), ang = U.spiral.x.sub(th);
  const lx = mix(s.negate(), r.mul(cos(ang)).sub(U.spiral.y), coil);
  const ly = mix(sy, r.mul(sin(ang)).sub(U.spiral.z), coil);
  const lz = mix(sz, w2.mul(0.4), coil);
  return U.rx.xyz.mul(lx).add(U.ry.xyz.mul(ly)).add(U.rz.xyz.mul(lz)).add(vec3(U.rx.w, U.ry.w, U.rz.w));
}

const pulseAt = (s, U) => {
  const d1 = s.sub(U.pulse.x).div(U.pulse.z), d2 = s.sub(U.pulse.y).div(U.pulse.w);
  const dc = abs(s.sub(U.catchP.x)).sub(U.catchP.y).div(CATCH.WIDTH);
  return exp(d1.mul(d1).negate()).mul(U.pulseI.x).add(exp(d2.mul(d2).negate()).mul(U.pulseI.y)).add(exp(dc.mul(dc).negate()).mul(U.catchP.z));
};

/* Zooids are largest mid-body */
const growAt = (s, L) => sin(s.div(L).clamp(0, 1).mul(Math.PI)).mul(0.45).add(0.55);

function pickAll(A, idx) {
  const one = idx.greaterThan(0.5);
  return Object.fromEntries(NAMES.map((k) => [k, one.select(A[1][k], A[0][k])]));
}

function bodyMaterial(A, G, lightBuffer) {
  const sA = slot('aA'), sB = slot('aB'), sC = slot('aC');
  const s = sA.y, kind = sA.z;
  const U = pickAll(A, sA.x);
  const L = U.shape.x, alpha = U.pulseI.z;
  const isStem = near(kind, KIND.stem), isTent = near(kind, KIND.tentacle), isGas = near(kind, KIND.gastro), isBell = near(kind, KIND.bell);
  const P = curveNode(s, U);
  const grow = growAt(s, L);

  // Stem strips run along the 3D tangent and widen across its screen direction, which is zero end-on
  const P2 = curveNode(s.add(sC.x), U);
  const T = P2.sub(P), X = P.sub(cameraPosition), D = X.z.negate();
  const st = vec2(T.x.mul(D).add(X.x.mul(T.z)), T.y.mul(D).add(X.y.mul(T.z)));
  const stl = length(st);
  const side = stl.greaterThan(1e-5).select(vec2(st.y.negate(), st.x).div(stl.max(1e-5)), vec2(0, 1));
  const stemPos = mix(P, P2, positionLocal.x.add(0.5)).add(vec3(side.mul(positionLocal.y.mul(sB.w).mul(grow)), 0));

  const top = P.add(sB.xyz.mul(grow));
  const dangle = dangleNodes(top, sB, sC, grow);

  const size = sB.w.mul(grow);
  const breathe = wave(0.25, sC.z).mul(0.06).mul(isBell).add(1);
  const ax = isGas.mul(-0.4).add(1).mul(breathe), ay = isGas.mul(0.3).add(1).div(breathe);
  const billPos = top.add(vec3(positionLocal.x.mul(size).mul(ax), positionLocal.y.mul(size).mul(ay), 0));

  const pos = stemPos.mul(isStem).add(dangle.pos.mul(isTent)).add(billPos.mul(isStem.add(isTent).oneMinus()));
  const col = mix(U.colA.xyz, U.colB.xyz, sC.y);
  const twinkle = wave(sC.w, sC.z).mul(0.3).add(0.7);
  const emit = varying(col.mul(twinkle.mul(0.6).add(pulseAt(s.add(sC.x.mul(0.5).mul(isStem)), U).mul(2.5))).mul(alpha).mul(G.gain));
  const tint = varying(mix(vec3(1, 1, 1), col, 0.5).mul(alpha).mul(G.bodyLight));
  const hz = varying(haze(cameraPosition.z.sub(P.z)));

  const p = quadUV(), r2 = dot(p, p), r = sqrt(r2);
  const across = uv().y.mul(2).sub(1);
  const stemS = exp(across.mul(across).mul(-5));
  const tentS = dangle.shape;
  const rim = smoothstep(0.55, 0.9, r).mul(smoothstep(0.9, 1, r).oneMinus());
  const fill = r2.oneMinus().max(0);
  const body = disc(2.2, p);
  const tp = p.sub(vec2(0, -0.65));
  const tip = exp(dot(tp, tp).mul(-14));
  const leaf = abs(p.x).mul(1.25).add(p.y.mul(p.y));
  const leafS = smoothstep(0.75, 1, leaf).oneMinus();
  const edge = leafS.mul(smoothstep(0.5, 0.95, leaf));
  const pal = disc(5, p);
  const k = (id) => near(kind, id);
  const glow = stemS.mul(0.25).mul(isStem).add(rim.mul(0.5).add(fill.mul(0.25)).mul(isBell)).add(body.mul(0.35).add(tip.mul(1.4)).mul(isGas))
    .add(edge.mul(0.25).mul(k(KIND.bract))).add(tentS.mul(0.3).mul(isTent)).add(pal.mul(1.2).mul(k(KIND.palpon)));
  const gel = stemS.mul(0.4).mul(isStem).add(rim.mul(1.2).add(fill.mul(0.4)).mul(isBell)).add(body.mul(0.8).mul(isGas))
    .add(leafS.mul(0.35).add(edge.mul(0.8)).mul(k(KIND.bract))).add(tentS.mul(0.5).mul(isTent)).add(pal.mul(0.6).mul(k(KIND.palpon)));
  const light = lightBuffer ? lightBuffer.lightAt() : vec3(0, 0, 0);
  const color = emit.mul(glow).add(light.mul(tint).mul(gel)).mul(hz);

  const on = step(0.001, alpha);
  const material = spriteMaterial(mix(P, pos, on), vec4(color, 1));
  // The coil turns stem strips through a full circle, mirroring half of them
  material.side = THREE.DoubleSide;
  material.forceSinglePass = true;
  return { material, on };
}

function lightMaterial(A, G) {
  const lA = slot('lA');
  const s = lA.y;
  const U = pickAll(A, lA.x);
  const alpha = U.pulseI.z;
  const P = curveNode(s, U);
  const size = lA.z.mul(growAt(s, U.shape.x)).mul(G.lightSpread);
  const col = mix(U.colA.xyz, U.colB.xyz, lA.w);
  const pos = mix(P, P.add(vec3(positionLocal.xy.mul(size), 0)), step(0.001, alpha));
  const tint = varying(col.mul(pulseAt(s, U).mul(1.5).add(0.12)).mul(haze(cameraPosition.z.sub(P.z))).mul(alpha).mul(G.lightGain));
  return spriteMaterial(pos, vec4(tint.mul(disc(3)), 1));
}

function rotation(yaw, pitch, roll, M = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]) {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch), cr = Math.cos(roll), sr = Math.sin(roll);
  M[0][0] = cy * cp; M[0][1] = sp; M[0][2] = -sy * cp;
  M[1][0] = -cy * sp * cr + sy * sr; M[1][1] = cp * cr; M[1][2] = sy * sp * cr + cy * sr;
  M[2][0] = cy * sp * sr + sy * cr; M[2][1] = -cp * sr; M[2][2] = -sy * sp * sr + cy * cr;
  return M;
}

export function create({ seed = 1, quality = 'high', lightBuffer = null, shared = null } = {}) {
  const group = new THREE.Group(), lightGroup = new THREE.Group();
  group.name = 'critters-siphonophores';
  const uniforms = {
    gain: uniform(2), lightGain: uniform(0.6), lightSpread: uniform(3), bodyLight: uniform(1.2),
    // Read on the CPU; uniforms only so the lab's sliders can bind them
    speed: uniform(1), sway: uniform(2.75), pulseRate: uniform(1), coilEvery: uniform(60), coilHold: uniform(20),
  };
  const A = [0, 1].map(() => Object.fromEntries(NAMES.map((k) => [k, uniform(new THREE.Vector4())])));
  const animals = plan(seed).map((p, i) => ({
    ...p, A1: p.a1, A2: p.a2, hsx: 0, hsy: 0, coil: p.coil ? 1 : 0, coilT: p.coil ? 1 : 0, alpha: 1, rollNow: 0,
    hx: p.x, hy: -p.depth, hz: -p.dist, M: rotation(0, 0, 0), visible: false,
    pulses: [0, 1].map((slow) => ({ slow, p: 0, v: 1, w: 1, i: 0, wait: 0 })), rng: rngKit(p.seed ^ (i + 1)), hold: 0, coilWait: 0, hunter: null,
    mode: 0, coilBase: 0, catchS: 0, catchR: 0, catchI: 0, digest: false,
  }));
  const rollWait = (a) => uniforms.coilEvery.value * a.rng.range(0.5, 1.5);
  const coilUp = (a, hold) => { a.coilT = 1; a.hold = Math.max(a.hold, hold); };
  const caught = (a, s) => {
    // Mid-coil, a second catch only lengthens the hold: restarting the pulse would unroll the ends
    if (!a.mode) { a.catchS = s; a.catchR = 0; a.catchI = CATCH.LIGHT; }
    a.digest = true;
    if (!a.mode && a.coil < 0.98) { a.mode = 1; a.coilBase = a.coil; }
    coilUp(a, uniforms.coilHold.value * a.rng.range(0.8, 1.4));
  };
  for (const a of animals) {
    a.coilWait = rollWait(a) * a.rng.range(0.2, 0.6);
    if (a.coil) a.hold = uniforms.coilHold.value * a.rng.range(1, 2);
  }
  const startPulse = (a, q) => {
    const R = a.rng;
    q.v = q.slow ? R.range(2.5, 7) : R.range(12, 35);
    q.w = q.slow ? R.range(4, 8) : R.range(2, 4);
    q.i = R.range(0.7, 1.2);
    q.p = -a.bells * 0.55 - 2 * q.w;
  };
  for (const a of animals) for (const q of a.pulses) { startPulse(a, q); q.p = a.rng.rng() * a.len; }

  const rows = animals.flatMap((a, i) => rowsFor(a, i, a.seed)).sort((x, y) => x.rank - y.rank);
  const ranks = rows.map((r) => r.rank);
  const quad = new THREE.PlaneGeometry(1, 1);
  const geo = packInstances(quad, rows.map((r) => r.row), ['aA', 'aB', 'aC']);
  const lightRows = animals.flatMap((a, i) => {
    const out = [[[i, -a.bells * 0.3, 2.6, 0]]];
    for (let s = 2; s < a.len; s += 4) out.push([[i, s, a.rng.range(1.6, 2.4), Math.floor(s / 4) % 3 === 2 ? 1 : 0]]);
    return out;
  });
  const lightGeo = packInstances(quad, lightRows, ['lA']);
  const body = bodyMaterial(A, uniforms, lightBuffer);
  const mesh = glowMesh(geo, body.material, body.on);
  const lightMesh = instancedMesh(lightGeo, lightMaterial(A, uniforms));
  group.add(mesh);
  lightGroup.add(lightMesh);

  const v = new THREE.Vector3(), lo = new THREE.Vector3(), hi = new THREE.Vector3();
  const toWorld = (a, s) => {
    localAt(a, s, v);
    const M = a.M;
    return v.set(M[0][0] * v.x + M[1][0] * v.y + M[2][0] * v.z, M[0][1] * v.x + M[1][1] * v.y + M[2][1] * v.z, M[0][2] * v.x + M[1][2] * v.y + M[2][2] * v.z);
  };
  /* Relative to the head, from a few samples along the body */
  const bounds = (a) => {
    lo.set(Infinity, Infinity, Infinity); hi.set(-Infinity, -Infinity, -Infinity);
    const s0 = -a.bells * 0.55;
    for (let k = 0; k < SAMPLES; k++) {
      toWorld(a, s0 + ((a.len - s0) * k) / (SAMPLES - 1));
      lo.min(v); hi.max(v);
    }
  };

  const worldAt = (a, s, out) => { toWorld(a, s); return out.set(v.x + a.hx, v.y + a.hy, v.z + a.hz); };

  const pose = (a, time) => {
    const yaw = Math.max(-YAW - 0.1, Math.min(YAW + 0.1, a.yaw + 0.1 * noise1(time * 0.02, a.seed)));
    const pitch = a.pitch + 0.1 * noise1(time * 0.03, a.seed + 5);
    a.rollNow = 0.15 * noise1(time * 0.025, a.seed + 9) * (1 - a.coil) + a.roll * a.coil;
    rotation(yaw + (a.flip ? Math.PI : 0), pitch, a.rollNow, a.M);
    a.A1 = a.a1 * uniforms.sway.value;
    a.A2 = a.a2 * uniforms.sway.value;
    const thL = (Math.sqrt(a.r0 * a.r0 + 2 * a.b * a.len) - a.r0) / a.b, rL = a.r0 + a.b * thL;
    a.hsx = rL * Math.cos(a.spin - thL);
    a.hsy = rL * Math.sin(a.spin - thL);
  };

  let time = 0, nextSlot = 0, want = null, lastAll = 0, tentacles = true;
  const place = (a, camera, frame, dt) => {
    pose(a, time);
    bounds(a);
    a.hx = camera.position.x - (lo.x + hi.x) / 2;
    a.hy = camera.position.y + (a.rng.rng() - 0.5) * 0.2 * frame.viewM - (lo.y + hi.y) / 2;
    a.alpha = dt > 0 ? 0 : 1;
  };

  const step1 = (a, dt, camera, frame) => {
    const R = uniforms.pulseRate.value;
    // Timers run only in view, so a coil never starts and ends unseen
    if (a.visible && a.hold > 0 && !a.mode) {
      a.hold -= dt;
      if (a.hold <= 0) { a.hold = 0; a.coilT = 0; a.digest = false; a.coilWait = rollWait(a); }
    } else if (a.visible && a.coilT < 0.5 && (a.coilWait -= dt) <= 0) coilUp(a, uniforms.coilHold.value * a.rng.range(0.7, 1.3));
    if (a.catchI > 0 || a.mode) {
      a.catchR += CATCH.PULSE_V * dt;
      const far = Math.max(a.catchS + a.bells * 0.55, a.len - a.catchS);
      a.catchI = CATCH.LIGHT * Math.min(Math.max((far + 30 - a.catchR) / 30, 0), 1);
    }
    // Curling keeps the body's middle in place, not the head
    const curling = (a.mode || Math.abs(a.coilT - a.coil) > 1e-4) && dt > 0;
    let cx = 0, cy = 0;
    if (curling) { bounds(a); cx = (lo.x + hi.x) / 2; cy = (lo.y + hi.y) / 2; }
    if (a.mode) {
      a.coil = Math.max(a.coilBase, Math.min(a.catchR / coilDone(a), 1));
      if (a.catchR >= coilDone(a)) { a.mode = 0; a.coil = 1; }
    } else a.coil += (a.coilT - a.coil) * (1 - Math.exp(-dt * (a.coilT < a.coil ? 0.07 : a.digest ? 1.1 : 0.35)));
    a.alpha += (1 - a.alpha) * (1 - Math.exp(-dt * 0.8));
    const swim = a.speed * uniforms.speed.value * (1 - a.coil);
    a.ph1 = (a.ph1 + dt * (a.k1 * swim + 0.06)) % TAU;
    a.ph2 = (a.ph2 + dt * (a.k2 * swim + 0.045)) % TAU;
    a.bendPh = (a.bendPh + dt * 0.01) % TAU;
    a.spin = (a.spin + dt * 0.02) % TAU;
    for (const q of a.pulses) {
      if (q.wait > 0) { q.wait -= dt * R; continue; }
      q.p += q.v * dt * R;
      if (q.p > a.len + 3 * q.w) { startPulse(a, q); q.wait = q.slow ? a.rng.range(3, 10) : a.rng.range(1, 6); }
    }
    pose(a, time);
    if (curling) { bounds(a); a.hx += cx - (lo.x + hi.x) / 2; a.hy += cy - (lo.y + hi.y) / 2; }
    const fwd = a.M[0];
    a.hx += (fwd[0] * swim + currentVelocity(a.hy, uCycle.value)) * dt;
    a.hy += fwd[1] * swim * dt;

    const cam = camera.position, tanHalf = Math.tan((camera.fov * Math.PI) / 360);
    a.visible = false;
    if (Math.abs(a.hy - cam.y) > a.len + frame.viewM * 2 + 40) return;
    bounds(a);
    const dMid = Math.max(a.dist, MIN_DIST + (hi.z - lo.z) / 2);
    a.hz = cam.z - dMid - (lo.z + hi.z) / 2;
    const halfW = (dMid + (hi.z - lo.z) / 2) * tanHalf * camera.aspect;
    const minX = a.hx + lo.x, maxX = a.hx + hi.x;
    // Wraps only while fully off screen, to just past the other edge (inside the 30 m trigger) so it drifts back in
    if (minX > cam.x + halfW + 30) a.hx += cam.x - halfW - 25 - maxX;
    else if (maxX < cam.x - halfW - 30) a.hx += cam.x + halfW + 25 - minX;
    const pad = 14;
    for (let k = 0; k < SAMPLES && !a.visible; k++) {
      const s0 = -a.bells * 0.55;
      toWorld(a, s0 + ((a.len - s0) * k) / (SAMPLES - 1));
      const D = cam.z - (a.hz + v.z), hh = D * tanHalf;
      a.visible = Math.abs(a.hx + v.x - cam.x) < hh * camera.aspect + pad && Math.abs(a.hy + v.y - cam.y) < hh + pad;
    }
  };

  const sync = (a, U) => {
    const M = a.M, q = a.pulses;
    U.rx.value.set(M[0][0], M[0][1], M[0][2], a.hx);
    U.ry.value.set(M[1][0], M[1][1], M[1][2], a.hy);
    U.rz.value.set(M[2][0], M[2][1], M[2][2], a.hz);
    U.shape.value.set(a.len, a.mode ? a.coilBase : a.coil, a.ph1, a.ph2);
    U.wave.value.set(a.k1, a.k2, a.A1, a.A2);
    U.bend.value.set(a.bend, a.bendPh, a.b, a.r0);
    U.spiral.value.set(a.spin, a.hsx, a.hsy, a.mode);
    U.catchP.value.set(a.catchS, a.catchR, a.catchI, -a.bells * 0.55);
    U.pulse.value.set(q[0].p, q[1].p, q[0].w, q[1].w);
    U.pulseI.value.set(q[0].wait > 0 ? 0 : q[0].i, q[1].wait > 0 ? 0 : q[1].i, a.visible ? a.alpha : 0, 0);
    U.colA.value.set(...a.colA, 0);
    U.colB.value.set(...a.colB, 0);
  };

  const w = new THREE.Vector3(), stem = new THREE.Vector3();
  if (shared) {
    animals.forEach((a, i) => {
      a.hunter = {
        id: i, active: false, n: 0, pts: new Float32Array(DENSE * 3), ss: new Float32Array(DENSE),
        at: (s, out) => worldAt(a, s, out),
        // Even groups only: their tentacles outlast the medium tier's cut
        snap: (s) => 0.8 + 2 * Math.min(Math.max(0, Math.round((s - 0.8) / (2 * a.groupGap))), Math.floor((a.len - 0.8) / (2 * a.groupGap))) * a.groupGap,
        // With the tentacles cut by the tier, the zooid takes prey at the root
        dangle: (s, root, tip) => { dangleTip(worldAt(a, s, stem), s, a.len, root, tip); if (!tentacles) tip.copy(root); },
      };
      shared.hunters.push(a.hunter);
    });
  }
  /* Packs DENSE points over the part of the body in view, so the glows' avoidance never has gaps wider than a few m */
  const fillAvoid = (a, camera) => {
    if (!a.visible || a.alpha < 0.3) return;
    const cam = camera.position, tanHalf = Math.tan((camera.fov * Math.PI) / 360);
    const limY = tanHalf * 1.3, limX = limY * camera.aspect, s0 = -a.bells * 0.55, n = 64;
    let lo = Infinity, hi = -Infinity;
    for (let k = 0; k < n; k++) {
      const s = s0 + ((a.len - s0) * k) / (n - 1);
      worldAt(a, s, w);
      const D = cam.z - w.z;
      if (D > 1 && Math.abs(w.x - cam.x) < limX * D && Math.abs(w.y - cam.y) < limY * D) { lo = Math.min(lo, s); hi = Math.max(hi, s); }
    }
    const start = shared.avoidCount.value, m = Math.min(DENSE, AVOID_MAX - start);
    if (lo > hi || m < 2) return;
    for (let k = Math.ceil(lo / 16); k * 16 <= hi; k++) {
      worldAt(a, k * 16, w);
      shared.stirrers.push({ key: `siph${a.hunter.id}-${k}`, x: w.x, y: w.y, z: w.z, r: 2, gain: 0.35 });
    }
    const step = (a.len - s0) / (n - 1);
    lo = Math.max(s0, lo - step); hi = Math.min(a.len, hi + step);
    const h = a.hunter, P = shared.avoid.array;
    for (let k = 0; k < m; k++) {
      const s = lo + ((hi - lo) * k) / (m - 1);
      worldAt(a, s, w);
      const D = Math.max(cam.z - w.z, 1);
      P[start + k].set((w.x - cam.x) / D, (w.y - cam.y) / D, k < m - 1 ? 1 : 0, D);
      h.pts[k * 3] = w.x; h.pts[k * 3 + 1] = w.y; h.pts[k * 3 + 2] = w.z;
      h.ss[k] = s;
    }
    shared.avoidCount.value = start + m;
    h.n = m;
    h.active = true;
  };

  const api = {
    group, lightGroup, uniforms,
    /* Seeded placements, for tests: depth (m), length (m), coiled */
    animals: animals.map((a) => ({ depth: a.depth, len: a.len, coil: a.coil > 0 })),
    /* Live coil state, for tests */
    coils: () => animals.map((a) => {
      const s0 = -a.bells * 0.55, p = new THREE.Vector3(), q = new THREE.Vector3();
      let step = 0;
      for (let s = s0; s < a.len - 1; s += 1) { localAt(a, s, p); localAt(a, s + 1, q); step = Math.max(step, p.distanceTo(q)); }
      return { coil: a.coil, target: a.coilT, mode: a.mode, pulse: a.catchR, hold: a.hold, wait: a.coilWait, visible: a.visible, maxStemStep: step };
    }),
    setDensity(f) {
      const keep = Math.min(Math.max(f, 0), 1);
      let n = ranks.findIndex((r) => r >= keep);
      if (n < 0) n = ranks.length;
      geo.instanceCount = n;
      tentacles = GRAB_RANK < keep;
    },
    summon() { want = { coil: false }; },
    /* Curls or uncurls the first one in view, or brings in a coiled one */
    coil() { want = { coil: true }; },
    update(dt, camera, frame) {
      time += dt;
      const all = shared?.showAll.value ?? 0;
      if (all > 0 && lastAll === 0 && !want) want = { coil: false };
      lastAll = all;
      if (want) {
        const shown = want.coil ? animals.find((a) => a.visible) : null;
        // A coil from the button holds until the button uncurls it
        if (shown) {
          if (shown.coilT > 0.5 && !shown.mode) { shown.coilT = 0; shown.hold = 0; shown.digest = false; shown.coilWait = rollWait(shown); } else coilUp(shown, Infinity);
          if (dt === 0) shown.coil = shown.coilT;
        } else {
          const a = animals[nextSlot++ % animals.length];
          a.coil = a.coilT = want.coil ? 1 : 0;
          a.hold = want.coil ? Infinity : 0;
          a.mode = 0; a.digest = false;
          a.coilWait = rollWait(a) * a.rng.range(0.15, 0.35);
          place(a, camera, frame, dt);
        }
        want = null;
      }
      if (shared) {
        for (const c of shared.catches) if (animals[c.id]) caught(animals[c.id], c.s);
        shared.catches.length = 0;
      }
      for (const a of animals) step1(a, dt, camera, frame);
      // A tier with no body left keeps no light, avoidance, or prey
      const drawn = geo.instanceCount > 0;
      if (shared && drawn) for (const a of animals) fillAvoid(a, camera);
      let any = false;
      for (let i = 0; i < animals.length; i++) { sync(animals[i], A[i]); any ||= animals[i].visible; }
      mesh.visible = lightMesh.visible = any && drawn;
    },
    stats: () => (mesh.visible ? geo.instanceCount : 0),
    dispose() { geo.dispose(); lightGeo.dispose(); quad.dispose(); mesh.material.dispose(); lightMesh.material.dispose(); },
  };
  api.setDensity(densityOf(quality));
  mesh.visible = lightMesh.visible = false;
  return api;
}

export { BAND };
