import * as THREE from 'three/webgpu';
import {
  Fn, abs, attribute, clamp, cos, cross, dot, fract, length, mix, normalLocal, pow, positionLocal,
  sign, sin, smoothstep, step, uniform, uniformArray, varying, vec2, vec3,
} from 'three/tsl';
import { PERIOD, TAU, ambientAt, cycles, fogMix, haze, mulberry32, currentVelocity, uCycle, swatch } from '../core/index.js';
import { densityOf } from './common.js';
import { fishGeometry } from './shimmerfish-mesh.js';
import { createFlock, pointerPush, HIST, HIST_STEP } from './shimmerfish-flock.js';

/* unit is body length (m). shape stretches a flattened ball along the heading, up, and across; loose (0–1) weakens
   the pull together; a pair stays split in two; the curious school comes to look at the pointer. */
const SCHOOLS = [
  { dist: 54, count: 330, unit: 0.62, shape: [1.25, 1.2, 1.2], loose: 0.6 },
  { dist: 38, count: 190, unit: 0.55, shape: [3, 0.45, 0.55], loose: 0.15 },
  { dist: 28, count: 220, unit: 0.5, shape: [1, 1.1, 1], loose: 0 },
  { dist: 44, count: 110, unit: 0.55, shape: [1.1, 0.9, 1], loose: 0.2, pair: true },
  { dist: 15, count: 70, unit: 0.42, shape: [1.3, 0.9, 1], loose: 0.3, curious: true },
];
const MILL = 1.8; // body lengths/s around the school's middle
const EPS = 0.15; // s; finite-difference step for heading and turning on the flow path
const FILL = 2.5; // s for an empty school to fill
const SUB = 1 / 60; // s; longest step of the school spring
const FOLLOW_LAG = 0.35; // s the curious school runs behind the pointer
const STARTLE_PX = 1400; // CSS px/s: a pointer moving faster than this scatters the fish
const BORED = [4, 7]; // s of a still pointer over which interest fades
const RING = 256; // raw pointer samples kept for the history
const NO_POINTER = { active: false };

const radiusOf = (s) => s.unit * 1.6 * Math.cbrt(s.count);

/* The flow path draws fish from this plan; the flock path starts from it. Fish sort by their rank within
   their school, so any leading slice holds the same share of every school and a tier cut is one count. */
function plan(seed) {
  const fish = [];
  SCHOOLS.forEach((S, si) => {
    const rng = mulberry32((seed + si * 7919) >>> 0);
    const R = radiusOf(S), dir = rng() < 0.5 ? -1 : 1;
    for (let k = 0; k < S.count; k++) {
      // Stragglers are wider, slower, and further behind than the rest
      const loose = rng() < 0.12 ? 0.5 + 0.5 * rng() : 0;
      // Bold fish go and look at the pointer
      const trait = [(rng() < 0.45 ? -1 : 1) * (1 + loose), rng() < 0.1 ? 0.6 + 0.4 * rng() : 0, (rng() * 2 - 1) * 0.9, 0.6 + rng()];
      const r = R * Math.sqrt(0.06 + 0.94 * rng()) * (1 + 0.7 * loose);
      const turns = dir * Math.max(1, Math.round(((MILL * S.unit) / (TAU * r)) * PERIOD));
      const y = R * 0.55 * (rng() * 2 - 1) * Math.sqrt(Math.max(0.2, 1 - 0.8 * (r / R) ** 2));
      const phase = rng(), lag = rng() * 0.6 + loose * 0.8, zs = 0.65 + 0.2 * rng();
      const beat = Math.round((2.2 + 1.4 * rng()) * PERIOD), bob = R * 0.06 * rng();
      const rank = (k + 0.5) / S.count;
      const th = phase * TAU, w = (TAU * turns) / PERIOD;
      fish.push({
        rank, fish: [0.8 + 0.4 * rng(), rng(), rank, si], flow: [r, turns, y, phase], flow2: [lag, zs, beat, bob], trait,
        init: [r * Math.cos(th), y + bob * Math.sin(2 * th), r * Math.sin(th) * zs, rng()],
        vel: [-r * Math.sin(th) * w, 2 * bob * Math.cos(2 * th) * w, r * Math.cos(th) * zs * w, 0],
      });
    }
  });
  fish.sort((a, b) => a.rank - b.rank);
  const pack = (key) => new Float32Array(fish.flatMap((f) => f[key]));
  return { rows: fish, init: pack('init'), initVel: pack('vel'), traits: pack('trait'), meta: new Float32Array(fish.flatMap((f) => [f.fish[3], f.rank])) };
}

export function create({ seed = 1, quality = 'high', lightBuffer = null, renderer = null, shared = null } = {}) {
  const group = new THREE.Group(), lightGroup = new THREE.Group();
  group.name = 'critters-shimmerfish';
  const uniforms = {
    gain: uniform(1.6), alpha: uniform(1), shine: uniform(0.8), speed: uniform(1), part: uniform(170),
    flash: uniform(1), bank: uniform(1), swing: uniform(1), glow: uniform(0.45), sep: uniform(18),
  };
  const { rows, init, initVel, meta, traits } = plan(seed);
  const total = rows.length;
  const vec4s = () => SCHOOLS.map(() => new THREE.Vector4());
  const U = {
    center: uniformArray(vec4s(), 'vec4'), // world xyz m, live share 0–1
    vel: uniformArray(vec4s(), 'vec4'), // swim velocity m/s, body length m
    acc: uniformArray(vec4s(), 'vec4'), // acceleration m/s², part-radius scale
    misc: uniformArray(vec4s(), 'vec4'), // fish count, flow cycle 0–1, radius m, looseness 0–1
    split: uniformArray(vec4s(), 'vec4'), // offset m of each half's middle (× the fish's side), unused
    shape: uniformArray(vec4s(), 'vec4'), // stretch along the heading, up, across; heading yaw rad in world x–z
    mood: uniform(new THREE.Vector4(0, 1, 1, 0)), // interest 0–1, scatter gain, scatter reach ×, unused
    hist: uniformArray(Array.from({ length: HIST }, () => new THREE.Vector4()), 'vec4'), // pointer ndc xy, on 0–1, unused
    cam: uniform(new THREE.Vector3()), view: uniform(new THREE.Vector2(1, 1)),
    dt: uniform(0), frame: uniform(0), reset: uniform(0), flee: uniform(0), fade: uniform(0),
    part: uniforms.part, bank: uniforms.bank, sep: uniforms.sep,
  };

  const base = fishGeometry();
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', base.getAttribute('position'));
  geo.setAttribute('normal', base.getAttribute('normal'));
  for (const [name, key] of [['aFish', 'fish'], ['aFlow', 'flow'], ['aFlow2', 'flow2'], ['aTrait', 'trait']]) {
    geo.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(rows.flatMap((r) => r[key])), 4));
  }
  geo.instanceCount = total;

  let flock = null;
  const aFish = attribute('aFish', 'vec4');


  /* Each fish mills around its school's middle, trails as the school speeds up, and swerves around the pointer.
     Heading and turning are finite differences along that path, since nothing is stored between frames. */
  const flowState = () => {
    const F = attribute('aFlow', 'vec4'), F2 = attribute('aFlow2', 'vec4'), T = attribute('aTrait', 'vec4');
    const si = aFish.w.toInt();
    const C = U.center.element(si), Vs = U.vel.element(si), A = U.acc.element(si), M = U.misc.element(si), H = U.shape.element(si);
    const half = U.split.element(si).xyz.mul(sign(T.x)), h = vec2(cos(H.w), sin(H.w));
    const flee = U.flee.min(1).mul(2);
    const trail = Vs.xyz.mul(Vs.w.mul(6).div(length(Vs.xyz).max(1e-4)).min(1)); // capped at 6 body lengths/s
    const th = fract(M.y.mul(F.y).add(F.w)).mul(TAU);
    const dth = F.y.mul((TAU * EPS) / PERIOD);
    const at = (t) => {
      // The mill runs in the school's frame (x along its heading), stretched to its shape
      const f = vec3(F.x.mul(cos(t)), F.z.add(F2.w.mul(sin(t.mul(2)))), F.x.mul(sin(t)).mul(F2.y)).mul(H.xyz);
      const off = vec3(f.x.mul(h.x).sub(f.z.mul(h.y)), f.y, f.x.mul(h.y).add(f.z.mul(h.x)));
      const lifted = off.mul(flee.add(1)).add(vec3(0, M.z.mul(flee).mul(0.75), 0));
      // Mirrors the turn ripple in shimmerfish-flock.js
      const back = clamp(f.x.div(H.x.mul(M.z)).mul(-0.5).add(0.5), 0, 1);
      const P = C.xyz.add(half).add(lifted).sub(trail.mul(F2.x)).sub(A.xyz.mul(back.mul(0.25).add(0.08)));
      const push = pointerPush(U, P, A.w, T);
      // Bold fish stop short of the pointer and drift around it
      const close = push.nose.mul(push.mPerPx.mul(45).div(push.toward.length().max(1e-3)).oneMinus().max(0)).mul(sin(t.mul(2)).mul(0.2).add(0.8));
      return P.add(vec3(push.dir.mul(push.reach.mul(push.shove).mul(push.mPerPx).mul(0.9)), 0)).add(push.toward.mul(close));
    };
    const P0 = at(th), Pa = at(th.add(dth)), Pb = at(th.sub(dth));
    const Vw = Pa.sub(Pb).div(2 * EPS).add(Vs.xyz);
    const s0 = cross(Vw.div(length(Vw).max(1e-4)), vec3(0, 1, 0));
    const lateral = dot(Pa.add(Pb).sub(P0.mul(2)).div(EPS * EPS).add(A.xyz), s0.div(length(s0).max(1e-4)));
    const roll = clamp(lateral.div(Vs.w).mul(uniforms.bank).mul(0.05), -0.75, 0.75);
    const beat = fract(M.y.mul(F2.z).add(aFish.z));
    return { P: P0, Vw, roll, beat, si };
  };

  const makeFlock = () => {
    flock ??= createFlock({ count: total, schools: SCHOOLS.length, initPos: init, initVel, meta, traits, U });
    return flock;
  };
  const flockState = () => {
    makeFlock();
    const p = flock.pos.toAttribute(), v = flock.vel.toAttribute();
    const si = aFish.w.toInt();
    return { P: U.center.element(si).xyz.add(p.xyz), Vw: v.xyz.add(U.vel.element(si).xyz), roll: v.w, beat: p.w, si };
  };

  const silver = uniform(swatch(0xc8dce6)), skin = uniform(swatch(0x7fb8b0)), skin2 = uniform(swatch(0x9cc4d6));
  const glowTint = uniform(swatch(0x41ead4));
  let built = null;
  const build = (gpu) => {
    const st = gpu ? flockState() : flowState();
    const C = U.center.element(st.si), Vs = U.vel.element(st.si), M = U.misc.element(st.si);
    const L = Vs.w.mul(aFish.x);
    const live = clamp(C.w.sub(aFish.z).mul(M.x).add(0.5), 0, 1).mul(U.fade.oneMinus());

    const f = st.Vw.div(length(st.Vw).max(1e-4));
    // The small +z term keeps the side defined for a fish that points straight up or down
    const sRaw = cross(f, vec3(0, 1, 0)).add(cross(f, vec3(0, 0, 1)).mul(0.05));
    const s0 = sRaw.div(length(sRaw).max(1e-4));
    const upN = cross(s0, f);
    const up = upN.mul(cos(st.roll)).add(s0.mul(sin(st.roll)));
    const side = cross(f, up);

    const q = positionLocal;
    const tail = clamp(q.x.oneMinus().sub(0.5), 0, 1);
    const pace = clamp(length(st.Vw).div(L).div(8), 0, 1);
    const swing = sin(fract(st.beat.sub(tail.mul(0.85))).mul(TAU)).mul(tail.mul(tail)).mul(pace.mul(0.08).add(0.07)).mul(uniforms.swing);
    const body = f.mul(q.x).add(up.mul(q.y)).add(side.mul(q.z.add(swing)));
    const position = st.P.add(body.mul(L.mul(step(0.002, live))));

    const n = f.mul(normalLocal.x).add(up.mul(normalLocal.y)).add(side.mul(normalLocal.z));
    const depth = st.P.y.negate();
    const amb = ambientAt(depth);
    const toCam = U.cam.sub(st.P);
    const view = toCam.div(length(toCam).max(1e-4));
    // Level fish mirror the water beside them and vanish; a roll tips the flank up into the light from above
    const mirror = smoothstep(0.35, 0.75, abs(normalLocal.y)).oneMinus();
    const reflectY = view.y.negate().add(n.y.mul(dot(n, view).mul(2)));
    const glint = mirror.mul(pow(clamp(reflectY, 0, 1), 1.3).add(abs(st.roll).mul(0.25))).mul(uniforms.flash);
    const tint = mix(skin, skin2, aFish.y);
    const lambert = clamp(n.y.mul(0.5).add(0.5), 0, 1).mul(0.75).add(0.25);
    const flank = amb.mul(silver).mul(glint.mul(5).add(1.15));
    const lit = mix(amb.mul(tint).mul(lambert), flank, mirror.mul(0.85));
    // One ripple of light runs across each school
    const across = dot(st.P.sub(C.xyz), vec3(0.8, 0.35, 0.5)).div(M.z.max(0.1));
    const ripple = pow(clamp(sin(fract(cycles(0.3).sub(across.mul(0.4)).add(aFish.z.mul(0.15))).mul(TAU)).mul(0.5).add(0.5), 0, 1), 6);
    const dist = U.cam.z.sub(st.P.z).max(0);
    const glow = glowTint.mul(ripple.add(0.2).mul(uniforms.glow)).mul(haze(dist));
    const color = fogMix(lit, dist, depth).mul(uniforms.gain).add(glow);
    const opacity = clamp(glint.mul(1.2).add(ripple.mul(uniforms.glow)).add(0.6), 0, 1).mul(uniforms.alpha).mul(live);
    return {
      position,
      color: varying(color, 'vShimmerColor'),
      opacity: varying(opacity.min(1), 'vShimmerAlpha'),
      shine: varying(uniforms.shine.mul(glint.add(0.3)), 'vShimmerShine'),
    };
  };
  const state = (builder) => (built ??= build(builder.renderer.backend.isWebGPUBackend === true));

  // Schools interleave in the one draw, so depth, not draw order, keeps far fish behind near ones
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: true });
  material.positionNode = Fn((builder) => state(builder).position)();
  material.colorNode = Fn((builder) => {
    const s = state(builder);
    return lightBuffer ? s.color.add(lightBuffer.lightAt().mul(s.shine)) : s.color;
  })();
  material.opacityNode = Fn((builder) => state(builder).opacity)();
  const mesh = new THREE.Mesh(geo, material);
  mesh.frustumCulled = false;
  mesh.visible = false;
  group.add(mesh);

  const schools = SCHOOLS.map((S, i) => {
    const rng = mulberry32((seed ^ (i * 104729)) >>> 0);
    return {
      ...S, R: radiusOf(S), C: new THREE.Vector3(), V: new THREE.Vector3(), A: new THREE.Vector3(),
      clock: rng() * 1000, flow: 0, live: 0, density: 1, placed: false, phase: rng() * TAU,
      rng, splitDir: new THREE.Vector3(1, 0, 0), splitAmt: 0, splitWant: 0, splitAt: S.pair ? 0 : 8 + 20 * rng(),
      goal: new THREE.Vector3(), goalAt: 0, sprint: 0, yaw: rng() * TAU, orbit: rng() * TAU,
    };
  });
  schools.forEach((s, i) => {
    U.vel.array[i].set(0, 0, 0, s.unit);
    U.acc.array[i].set(0, 0, 0, s.curious ? 0.3 : 1);
    U.misc.array[i].set(s.count, 0, s.R, s.loose);
  });
  let interest = 0, startle = 0, stillFor = 0;
  const sampleA = new THREE.Vector4(), sampleB = new THREE.Vector4();
  let ptrOn = 0, fleeAmt = 0, fade = 0, frameNo = 0, pending = 0;
  const T = new THREE.Vector3(), prevV = new THREE.Vector3(), pull = new THREE.Vector3();
  // Raw pointer samples (s, ndc x, ndc y, on); the shaders read it resampled into U.hist
  const ring = new Float64Array(RING * 4), ptrNdc = new THREE.Vector2(), seen = new THREE.Vector4();
  let ringHead = 0, ringN = 0, ptrClock = 0;
  const pointerAt = (ago, out) => {
    const t = ptrClock - ago;
    let b = ringHead * 4;
    for (let k = 0; k < ringN - 1; k++) {
      const a = b;
      b = ((ringHead - k - 1 + RING) % RING) * 4;
      if (ring[b] <= t) {
        const f = ring[a] > ring[b] ? (t - ring[b]) / (ring[a] - ring[b]) : 1;
        return out.set(ring[b + 1] + (ring[a + 1] - ring[b + 1]) * f, ring[b + 2] + (ring[a + 2] - ring[b + 2]) * f, ring[b + 3] + (ring[a + 3] - ring[b + 3]) * f, 0);
      }
    }
    return out.set(ring[b + 1], ring[b + 2], ring[b + 3], 0);
  };
  /* At random intervals a school parts into two halves that drift apart, hold, then swim back together */
  const splitStep = (s, dt) => {
    s.splitAt -= dt;
    if (s.splitAt <= 0) {
      if (s.splitWant > 0 && !s.pair) { s.splitWant = 0; s.splitAt = 15 + 25 * s.rng(); } else {
        const a = s.rng() * TAU;
        s.splitDir.set(Math.cos(a), (s.rng() - 0.5) * 0.5, Math.sin(a) * 0.6).normalize();
        s.splitWant = s.R * (1 + 0.7 * s.rng());
        s.splitAt = s.pair ? 15 + 15 * s.rng() : 5 + 7 * s.rng();
      }
    }
    s.splitAmt += (s.splitWant - s.splitAmt) * (1 - Math.exp(-dt * 0.5));
  };

  // The backend is final only after init, since a failed WebGPU init swaps in WebGL2
  if (renderer?._initialized === true && renderer.backend.isWebGPUBackend === true) {
    U.reset.value = 1;
    makeFlock().step(renderer, total, true);
    U.reset.value = 0;
  } else if (!renderer) mesh.onBeforeRender = (r) => { renderer = r; };

  const api = {
    group, lightGroup, uniforms,
    /* For headless measurement */
    probe: { schools, U, flock: () => flock },
    setDensity(f) {
      const d = Math.min(Math.max(f, 0), 1);
      for (const s of schools) s.density = d;
      geo.instanceCount = Math.min(total, Math.ceil(total * d) + SCHOOLS.length);
    },
    update(dt, camera, frame) {
      const cam = camera.position, depth = frame.depth, all = shared?.showAll.value > 0;
      const tanHalf = Math.tan((camera.fov * Math.PI) / 360), aspect = camera.aspect;
      const simDt = dt * uniforms.speed.value;
      const p = frame.pointer ?? NO_POINTER;
      U.cam.value.copy(cam);
      U.view.value.set(Math.max(frame.viewW, 1), Math.max(frame.viewH, 1));
      ptrOn += ((p.active ? 1 : 0) - ptrOn) * (1 - Math.exp(-dt * 8));
      if (p.active) ptrNdc.set((p.x / U.view.value.x) * 2 - 1, 1 - (p.y / U.view.value.y) * 2);
      // Real time; samples closer than 4 ms merge, so the ring always spans a second
      ptrClock += dt;
      if (ringN === 0 || ptrClock - ring[ringHead * 4] >= 0.004) { ringHead = (ringHead + 1) % RING; ringN = Math.min(ringN + 1, RING); }
      const o = ringHead * 4;
      ring[o] = ptrClock; ring[o + 1] = ptrNdc.x; ring[o + 2] = ptrNdc.y; ring[o + 3] = ptrOn;
      for (let j = 0; j < HIST; j++) pointerAt(j * HIST_STEP, U.hist.array[j]);
      const lagged = pointerAt(FOLLOW_LAG, seen);
      // Interest builds while the pointer drifts, fades while it sits still, and a fast move startles
      pointerAt(0.15, sampleA);
      pointerAt(0.25, sampleB);
      const ptrSpeed = Math.hypot((sampleA.x - sampleB.x) * U.view.value.x, (sampleA.y - sampleB.y) * U.view.value.y) * 5;
      const noticed = sampleA.z > 0.5;
      // Both samples on, or the jump to where a new pointer lands reads as a flick
      if (noticed && sampleB.z > 0.5 && ptrSpeed > STARTLE_PX) startle = 1;
      startle *= Math.exp(-dt * 1.2);
      stillFor = noticed && ptrSpeed < 40 ? stillFor + dt : Math.max(0, stillFor - dt * 3);
      const bored = Math.min(1, Math.max(0, (stillFor - BORED[0]) / (BORED[1] - BORED[0])));
      const wantInterest = noticed ? (1 - 0.8 * bored) * (1 - startle) : 0;
      interest += (wantInterest - interest) * (1 - Math.exp(-dt * 0.6));
      U.mood.value.set(interest, 0.35 + 1.4 * startle, 0.5 + 0.8 * startle, 0);

      const deep = !all && depth >= 3000;
      const ramp = all ? 1 : depth < 200 ? 0 : Math.min((depth - 200) / 300, 1);
      if (deep) {
        fleeAmt = Math.min(fleeAmt + dt, 3);
        fade = Math.min(fade + dt * 0.6, 1);
      } else {
        if (fade >= 1) {
          pending = 1;
          fleeAmt = 0;
          for (const s of schools) { s.live = 0; s.placed = false; s.V.set(0, 0, 0); }
        }
        fleeAmt = Math.max(fleeAmt - dt * 2, 0);
        fade = Math.max(fade - dt * 1.2, 0);
      }
      U.flee.value = fleeAmt;
      U.fade.value = fade;
      U.reset.value = pending;

      let any = false;
      for (let i = 0; i < schools.length; i++) {
        const s = schools[i];
        const d = Math.max(cam.z - s.C.z, 1);
        const halfH = tanHalf * (s.placed ? d : s.dist), halfW = halfH * aspect;
        s.clock = (s.clock + simDt) % 100000;
        s.flow = (s.flow + simDt) % PERIOD;
        s.goalAt -= simDt;
        s.sprint = Math.max(0, s.sprint - simDt);
        if (s.goalAt <= 0) {
          s.goal.set((s.rng() * 2 - 1) * 0.75, (s.rng() * 2 - 1) * 0.65, s.rng() * 2 - 1);
          s.goalAt = 3 + 6 * s.rng();
          if (s.rng() < 0.25) s.sprint = 1 + s.rng();
        }
        T.set(cam.x + s.goal.x * halfW, cam.y + s.goal.y * halfH, cam.z - s.dist * (1 + 0.15 * s.goal.z));
        // The curious school hangs back from the pointer and circles it, edging in by fits and starts
        const look = s.curious ? interest * Math.min(1, lagged.z * 2) : 0;
        const hesitate = 0.25 + 0.75 * (0.5 + 0.5 * Math.sin(s.clock * 1.3 + 2 * Math.sin(s.clock * 0.47))) ** 2;
        if (look > 0.01) {
          s.orbit += simDt * 0.3;
          const sx = cam.x + lagged.x * halfW + Math.cos(s.orbit) * s.R * 1.6, sy = cam.y + lagged.y * halfH + Math.sin(s.orbit) * s.R * 0.8;
          T.x += (sx - T.x) * look; T.y += (sy - T.y) * look;
        }
        const first = !s.placed;
        if (first) { s.C.copy(T); s.placed = true; }
        const k = 0.35 + 0.6 * hesitate * look, c = 1.1;
        const vmax = s.unit * (s.sprint > 0 ? 5 : 2.2 + 1.5 * hesitate * look);
        const h = Math.min(simDt, 0.25), n = Math.ceil(h / SUB), sub = n > 0 ? h / n : 0;
        prevV.copy(s.V);
        for (let j = 0; j < n; j++) {
          s.V.addScaledVector(pull.copy(T).sub(s.C).multiplyScalar(k).addScaledVector(s.V, -c), sub).clampLength(0, vmax);
          s.C.addScaledVector(s.V, sub);
        }
        // The school's frame turns toward where it swims, slowly enough that the turn reads
        const vh = Math.hypot(s.V.x, s.V.z);
        if (vh > s.unit * 0.3) {
          const dYaw = Math.atan2(s.V.z, s.V.x) - s.yaw;
          s.yaw += Math.atan2(Math.sin(dYaw), Math.cos(dYaw)) * (1 - Math.exp(-simDt * 0.8));
        }
        s.C.x += currentVelocity(s.C.y, uCycle.value) * dt;
        const a = h > 0 ? prevV.sub(s.V).multiplyScalar(-1 / h) : prevV.set(0, 0, 0);
        s.A.lerp(a.clampLength(0, s.unit * 8), 1 - Math.exp(-dt * 10));
        splitStep(s, simDt);
        // Wraps one view plus one school (and its split) wide, so a school jumps only out of sight
        const pad = s.R * 1.5 * Math.max(...s.shape) + s.splitAmt;
        const spanX = 2 * (halfW * 1.15 + pad), spanY = 2 * (halfH * 1.15 + pad);
        s.C.x -= spanX * Math.round((s.C.x - cam.x) / spanX);
        s.C.y -= spanY * Math.round((s.C.y - cam.y) / spanY);

        const want = s.count * s.density * ramp;
        if (first) s.live = want;
        s.live += Math.sign(want - s.live) * Math.min(Math.abs(want - s.live), (s.count / FILL) * dt * (s.live < want ? 1 : 4));
        U.center.array[i].set(s.C.x, s.C.y, s.C.z, s.live / s.count);
        U.vel.array[i].set(s.V.x, s.V.y, s.V.z, s.unit);
        U.acc.array[i].set(s.A.x, s.A.y, s.A.z, s.curious ? 0.3 : 1);
        U.misc.array[i].set(s.count, s.flow / PERIOD, s.R, s.loose);
        U.shape.array[i].set(...s.shape, s.yaw);
        U.split.array[i].set(s.splitDir.x * s.splitAmt, s.splitDir.y * s.splitAmt, s.splitDir.z * s.splitAmt, 0);
        if (s.live > 0.01) any = true;
      }

      any &&= fade < 1;
      mesh.visible = any;
      if (flock && renderer && any) {
        U.dt.value = Math.min(simDt, 1 / 30);
        U.frame.value = frameNo = (frameNo + 1) % 65536;
        flock.step(renderer, geo.instanceCount, pending === 1);
        pending = 0;
      }
    },
    compile: (r) => {
      renderer ??= r;
      return r.backend.isWebGPUBackend === true ? makeFlock().compile(r) : Promise.resolve();
    },
    stats: () => Math.round(schools.reduce((n, s) => n + s.live, 0) * (1 - fade)),
    dispose() {
      geo.dispose();
      base.dispose();
      material.dispose();
      flock?.dispose(renderer);
      delete mesh.onBeforeRender;
      flock = renderer = built = null;
    },
  };
  api.setDensity(densityOf(quality));
  return api;
}
