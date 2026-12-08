import * as THREE from 'three/webgpu';
import {
  abs, cameraPosition, cos, dot, exp, float, int, ivec2, length, max, min, mix, normalize, positionLocal, round, sign, sin, smoothstep, step, textureLoad,
  uniform, uv, varying, vec2, vec3, vec4,
} from 'three/tsl';
import { haze, slot, wave, TAU, frustumDist, spriteMaterial, instancedMesh, mulberry32 } from '../core/index.js';
import { PALETTES, pxAt, rngKit, lane, bandFade, packInstances, setDensity, inView, faded, paleWithDepth, densityOf, noise1, glowMesh, residencyUniforms, residentCell, residentPitch, residentSalt, lanePassJS } from './common.js';

const SEGMENTS = 48;
const POINTS = SEGMENTS + 1;
const TICK = 1 / 90; // s; the body solve runs at a fixed rate and the render blends between solves
const TRAIL = 256;
const NODE = 0.1; // share of the length behind the snout where the wave envelope crosses zero
const F_IDLE = 0.6, F_K = 1.4; // tail beat: Hz at rest plus Hz per body length/s
const DAMP_PX = 360; // tails past this length (CSS px) swing less
const BOLT = 3; // a bolting mate's speed multiple; the shader's pRun runs at the same multiple
const eelPitch = (dist, len) => residentPitch(dist, typeof len === 'number' ? Math.fround(len * Math.fround(0.6)) : len.mul(0.6));
/* Sizes in CSS px and px/s; interval is the seconds between passes over one screen, shared by a tier's lanes */
const TIERS = [
  { band: [200, 1200], lanes: 5, len: [80, 150], w: [2, 4], speed: [150, 520], interval: [2.5, 5], pal: 'shallow' },
  { band: [800, 4500], lanes: 4, len: [250, 500], w: [3, 6], speed: [90, 380], interval: [6, 12], pal: 'twilight' },
  { band: [3500, 11000], lanes: 3, len: [600, 1400], w: [4, 10], speed: [60, 270], interval: [5, 12], pal: 'abyss' },
];
const SLOTS = ['aA', 'aB', 'aC', 'aD', 'aE'];

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const smooth = (a, b, x) => { if (b <= a) return x < a ? 0 : 1; const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const damp = (lenPx) => Math.min(1, Math.sqrt(DAMP_PX / lenPx));
/* Measured slip U/V: the body wave outruns the eel ~5× at a prowl, ~2× at a dash */
const slipFor = (u) => (u < 1 ? 0.18 + 0.32 * Math.max(0, (u - 0.2) / 0.8) : Math.min(0.63, 0.5 + 0.13 * (u - 1)));

/* aA seed xy, dist, coil radius per body length · aB length m, width m, speed m/s (signed), heading tilt · aC rgb, alpha
   aD gap m, band min, band max, unused · aE role (0 single, 1 lead, 2 mate), texture row */
function build(seed) {
  const { range, int: irange, pick, rng, sign: flip } = rngKit(seed);
  const pairs = [];
  for (const T of TIERS) {
    for (let l = 0; l < T.lanes; l++) {
      const dist = frustumDist(rng, 18, 95), dir = flip(), lenPx = range(...T.len), speedPx = range(...T.speed);
      const gapPx = Math.max(0, speedPx * range(...T.interval) * T.lanes - 2200 - lenPx * 1.2);
      const lane = {
        sx: rng(), sy: rng(), dist, len: pxAt(lenPx, dist), speed: dir * pxAt(speedPx, dist), gap: pxAt(gapPx, dist),
      };
      const w = pxAt(range(...T.w), dist), tilt = range(-0.45, 0.45), col = pick(PALETTES[T.pal]);
      const eel = (role) => ({
        row: [
          [lane.sx, lane.sy, dist, 0.1 * damp(lenPx)], [lane.len, w, lane.speed, tilt], [...col, range(0.65, 1)],
          [lane.gap, ...T.band, 0], [role, 0, 0, 0],
        ],
        swim: { len: lane.len, lenPx, speed: Math.abs(lane.speed), ampRatio: range(0.05, 0.07), seed: irange(1, 1e6), phase: rng() * TAU },
      });
      const mated = rng() < 0.4;
      const members = [eel(mated ? 1 : 0)];
      if (mated) members.push(eel(2));
      pairs.push({ members, lane, rngSeed: irange(1, 1e9), side: flip() });
    }
  }
  for (let i = pairs.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [pairs[i], pairs[j]] = [pairs[j], pairs[i]];
  }
  const rows = [], ends = [], groups = [];
  for (const p of pairs) {
    const swims = p.members.map((m) => {
      m.row[4][1] = rows.length;
      m.swim.row = rows.length;
      rows.push(m.row);
      return m.swim;
    });
    ends.push(rows.length);
    groups.push({ members: swims, lane: p.lane, seed: p.rngSeed, side: p.side, end: rows.length, pass: null, taken: 0, eatAt: 0.5 });
  }
  return { rows, ends, groups };
}

/* Lane-local water coordinates: s along the lane (m), lat across it (m) */
function makeSwimmer(m) {
  const e = {
    ...m, s: 0, lat: 0, theta: 0, wavePhase: m.phase, waveK: TAU / 0.7, anterior: 0.3, f: F_IDLE, ampTail: 0,
    trail: new Float64Array(TRAIL * 2), head: 0, count: 0, step: m.len / 100, bolt: null, boltK: 0, coilEnd: null,
    pts: new Float64Array(POINTS * 2), prev: new Float32Array(POINTS * 4), cur: new Float32Array(POINTS * 4),
  };
  // History straight back along the lane, so the first solve has a body to lay out
  for (let k = Math.ceil(1.5 * m.len / e.step); k >= 0; k--) pushTrail(e, -k * e.step, e.lat);
  return e;
}

function pushTrail(e, s, lat) {
  e.head = (e.head + 1) % TRAIL;
  e.trail[e.head * 2] = s;
  e.trail[e.head * 2 + 1] = lat;
  e.count = Math.min(e.count + 1, TRAIL);
}
const trailI = (e, k) => ((e.head - k + TRAIL) % TRAIL) * 2;

/* Tail beat is an output of speed; wavelength comes from measured slip, clamped to 0.58–0.85 L.
   A bolt (boltK 0–1) beats faster past the cruise cap, swings wider, and swings the whole body. */
function paceWave(e, U, dt) {
  const bl = e.v / e.len, k = e.boltK;
  // The slip fit covers ~1.5 L/s; the shallow tiers swim faster, so the beat saturates past it
  const sat = bl < 1.5 ? bl : 1.5 + (bl - 1.5) * 0.4;
  e.f = Math.min(8 + 6 * k, (F_IDLE + F_K * sat) * U.waveRate.value * (1 + 0.35 * k));
  e.wavePhase = (e.wavePhase + TAU * e.f * dt) % (TAU * 1000);
  const lambda = clamp(bl / Math.max(1e-6, slipFor(bl) * e.f), 0.58, 0.85);
  e.waveK = (TAU / lambda) * U.waves.value;
  const front = k > 0 ? 1 : 0.2 + 0.8 * Math.min(1, bl / 1.6);
  e.anterior += (front - e.anterior) * Math.min(1, dt * (3 + 9 * k));
  e.ampTail = e.len * e.ampRatio * damp(e.lenPx) * U.amp.value * (1 + 0.7 * k);
}

const wanderAt = (e, s, U) => 0.5 * e.len * damp(e.lenPx) * U.wander.value * noise1(s / (2.5 * e.len), e.seed);

/* The heading turns toward a target at a capped rate, so turns are carried down the body by the trail */
function steer(e, g, U, dt) {
  const lead = g.members[0], look = e.s + e.len * 0.6;
  // A coiled mate rides the lead's line and the helix splits them; a bolt jinks off it to one side
  let target = wanderAt(lead, look, U);
  if (e.bolt) target += g.side * 0.8 * e.len * damp(e.lenPx) * smooth(0, 0.25, e.bolt.t);
  const turnRate = clamp(5.5 * (250 / e.lenPx), 0.8, 6.5) * U.turn.value * (1 + 2 * e.boltK);
  const want = Math.atan2(target - e.lat, e.len * 0.6);
  const maxTurn = turnRate * dt;
  e.theta = clamp(e.theta + clamp((want - e.theta) * Math.min(1, dt * 9), -maxTurn, maxTurn), -1.1, 1.1);
  e.s += e.v * dt;
  // Snout yaw as the derivative of its lateral sine, so the head stays in phase with the body wave
  e.lat += e.v * Math.tan(e.theta) * dt + Math.cos(e.wavePhase) * e.ampTail * 0.2 * e.anterior * TAU * e.f * dt;
  if (e.s - e.trail[e.head * 2] > e.step) pushTrail(e, e.s, e.lat);
}

/* The body slides along the path the head took, then a backward-traveling wave bends it */
function followBody(e) {
  const P = e.pts, spacing = e.len / SEGMENTS, last = e.count - 1;
  P[0] = e.s; P[1] = e.lat;
  let seg = -1, ax = e.s, ay = e.lat, k = trailI(e, 0), bx = e.trail[k], by = e.trail[k + 1];
  let segLen = Math.hypot(bx - ax, by - ay), walked = 0, qx = e.s, qy = e.lat;
  for (let i = 1; i < POINTS; i++) {
    const want = i * spacing;
    while (walked + segLen < want && seg < last - 1) {
      walked += segLen; seg++;
      k = trailI(e, seg); ax = e.trail[k]; ay = e.trail[k + 1];
      k = trailI(e, seg + 1); bx = e.trail[k]; by = e.trail[k + 1];
      segLen = Math.hypot(bx - ax, by - ay);
    }
    let px, py;
    if (walked + segLen >= want && segLen > 1e-9) {
      const f = (want - walked) / segLen;
      px = ax + (bx - ax) * f; py = ay + (by - ay) * f;
    } else {
      let dx = bx - ax, dy = by - ay, d = Math.hypot(dx, dy);
      if (d < 1e-9) { dx = -1; dy = 0; d = 1; }
      px = bx + (dx / d) * (want - walked - segLen); py = by + (dy / d) * (want - walked - segLen);
    }
    const t = i / SEGMENTS;
    let env;
    if (t <= NODE) env = -0.2 * (1 - t / NODE); // slight counter-phase snout yaw ahead of the node
    else {
      // Concave growth keeps the mid-body calm
      const u = (t - NODE) / (1 - NODE);
      env = u ** 1.3 * (e.anterior + (1 - e.anterior) * Math.min(1, u * 2));
    }
    const amt = Math.sin(e.wavePhase - t * e.waveK) * e.ampTail * env;
    // Unbent-path normal: at 49 points the swing outgrows the spacing, and a bent neighbor's normal kinks
    const cx = qx - px, cy = qy - py, d = Math.hypot(cx, cy) || 1e-6;
    qx = px; qy = py;
    P[i * 2] = px - (cy / d) * amt;
    P[i * 2 + 1] = py + (cx / d) * amt;
  }
}

/* One texel per ribbon column: along from the head, lateral path, helix lateral, helix front (−1–1).
   The helix angle is a function of s, so the coil stays put in the water and both bodies swim through it. */
function writeShape(e, g, U, mate) {
  const P = e.pts, lead = g.members[0], paired = g.members.length > 1;
  const R = 0.1 * lead.len * damp(lead.lenPx) * U.braidR.value;
  const spin = (TAU * U.braidSpin.value) / lead.len, phi = mate ? Math.PI : 0, ramp = 0.3 * e.len;
  e.prev.set(e.cur);
  for (let i = 0; i < POINTS; i++) {
    const s = P[i * 2], th = spin * s + phi;
    const A = !paired ? 0 : e.coilEnd === null ? 1 : 1 - smooth(e.coilEnd, e.coilEnd + ramp, s);
    e.cur[i * 4] = s - e.s;
    e.cur[i * 4 + 1] = P[i * 2 + 1];
    e.cur[i * 4 + 2] = A * R * Math.sin(th);
    e.cur[i * 4 + 3] = A * Math.cos(th);
  }
}

/* A mate rejoins its lead off screen: same path, same stroke, back in the coil */
function recoil(g) {
  const [lead, mate] = g.members;
  for (const k of ['s', 'lat', 'theta', 'head', 'count', 'wavePhase', 'waveK', 'f', 'anterior', 'ampTail']) mate[k] = lead[k];
  mate.trail.set(lead.trail);
  mate.bolt = null; mate.boltK = 0; mate.coilEnd = null;
}

function tickGroup(g, U, dt) {
  const [lead, mate] = g.members;
  for (const e of g.members) e.v = e.speed * U.speed.value * (e.bolt ? BOLT : 1);
  for (const e of g.members) {
    if (e.bolt) { e.bolt.t += dt; e.boltK += (1 - e.boltK) * Math.min(1, dt * 8); }
    if (e === mate && !e.bolt) {
      // Locked to the lead's stroke, so the helix is the only difference between the strands
      for (const k of ['wavePhase', 'waveK', 'f', 'anterior', 'ampTail']) e[k] = lead[k];
    } else paceWave(e, U, dt);
    // Substepped, or a fast shallow eel at 3× covers a fifth of its length per tick and its path kinks
    const n = e.bolt ? BOLT : 1;
    for (let j = 0; j < n; j++) steer(e, g, U, dt / n);
    followBody(e);
    writeShape(e, g, U, e === mate);
  }
}

function passOf(g, cam, U, salt) {
  const L = g.lane, f = Math.fround;
  const lenMargin = f(f(L.len) * f(0.6));
  const gapMargin = f(f(f(L.gap) * f(U.gap.value)) * 0.5);
  return lanePassJS({
    seed: [L.sx, L.sy], pitch: eelPitch(f(L.dist), f(L.len)), salt,
    dist: L.dist, speed: f(f(L.speed) * f(U.speed.value)), marginX: f(lenMargin + gapMargin), cam,
  });
}

/* Only a pair's lead is ever taken, once per pass; its mate then bolts on the body solve */
function passGroup(g, cam, U, salt) {
  if (g.members.length < 2) return;
  const { cellY, lapX, id, p } = passOf(g, cam, U, salt);
  const mate = g.members[1];
  if (cellY !== g.cellY || lapX !== g.pass) {
    if (mate.bolt) recoil(g);
    g.cellY = cellY;
    g.pass = lapX;
    const r = mulberry32((g.seed ^ id ^ Math.imul(lapX, 0x9E3779B1)) >>> 0);
    g.taken = r() < U.eatChance.value ? 1 : 0;
    g.eatAt = 0.42 + 0.16 * r();
  }
  if (g.taken && p >= g.eatAt && !mate.bolt) {
    mate.bolt = { t: 0 };
    mate.coilEnd = mate.s;
    mate.theta = clamp(mate.theta + g.side * 0.5, -1.1, 1.1);
  }
}

function nodes(uniforms, shared, tex, salt) {
  const A = slot('aA'), B = slot('aB'), C = slot('aC'), D = slot('aD'), E = slot('aE');
  const resident = residentCell(A.xy, eelPitch(A.z, B.x), salt, uniforms);
  const lengthScale = resident.roll(5).mul(0.3).add(0.85);
  const len = B.x.mul(lengthScale);
  const width = B.y.mul(resident.roll(6).mul(0.4).add(0.8));
  const tilt = B.w.add(resident.roll(7).mul(0.3).sub(0.15)), role = E.x;
  const margin = B.x.mul(0.6);
  const at = lane({ seed: A.xy, dist: A.z, speed: B.z.mul(uniforms.speed), marginX: margin.add(D.x.mul(uniforms.gap).mul(0.5)), marginY: margin, resident });
  const dirSign = sign(B.z).mul(resident.direction);
  const p = mix(at.frac.oneMinus(), at.frac, step(0, dirSign));
  const row = int(E.y);

  // The CPU rolls each pass in the last column (taken, eat point), so its body solve can drive the bolt
  const pass = textureLoad(tex, ivec2(POINTS, row));
  const eatAt = pass.y;
  const fled = pass.x.mul(step(eatAt, p));
  const isMate = step(1.5, role);
  const pRun = mix(p, eatAt.add(p.sub(eatAt).mul(BOLT)), fled.mul(isMate));
  const gone = max(fled.mul(isMate.oneMinus()), step(1, pRun));

  // Phased by the pair's shared seed, so mates breathe together and their coil stays aligned
  const sc = wave(0.064, resident.roll(4)).mul(0.15).add(0.85);
  const cosT = cos(tilt), sinT = sin(tilt);
  const dir = vec2(dirSign.mul(cosT), sinT);
  const perp = vec2(dir.y.negate(), dir.x);
  const travel = pRun.sub(0.5).mul(at.spanX);
  const mid = vec2(cameraPosition.x.add(travel.mul(dirSign)), at.y.add(travel.mul(sinT).div(cosT)));
  const depth = mid.y.negate();
  const span = D.z.sub(D.y);
  const fade = faded(bandFade(depth, vec4(D.y, D.y.add(span.mul(0.1)), D.z.sub(span.mul(0.1)), D.z)), shared).mul(resident.fade);
  const on = fade.greaterThan(0.002).select(1, 0).mul(gone.oneMinus());

  // The CPU solve writes the body shape relative to the head, which the lane above places
  const u = uv().x;
  const colF = round(u.mul(SEGMENTS));
  const fetch = (c) => textureLoad(tex, ivec2(int(c), row));
  const here = fetch(colF), fore = fetch(max(colF.sub(1), 0)), aft = fetch(min(colF.add(1), SEGMENTS));
  const lat = here.y.add(here.z);
  const dLane = vec2(fore.x.sub(aft.x), fore.y.add(fore.z).sub(aft.y.add(aft.z)));
  const tangent = normalize(dir.mul(dLane.x).add(perp.mul(dLane.y)).add(dir.mul(1e-6)));
  const normal = vec2(tangent.y.negate(), tangent.x);
  const front = here.w;
  const lift = front.mul(len).mul(A.w).mul(uniforms.braidR).mul(0.6);

  const taper = u.mul(u).mul(-0.45).add(1);
  const body = (spread) => {
    const halfW = width.mul(2).mul(sc).mul(taper).mul(spread).mul(front.mul(0.15).add(1));
    const spine = dir.mul(B.x.mul(0.5).add(here.x)).add(perp.mul(lat)).mul(sc).mul(lengthScale);
    return vec3(mid.add(spine.add(normal.mul(positionLocal.y.mul(2).mul(halfW))).mul(on)), at.z.add(lift));
  };

  const color = C.xyz.mul(vec3(resident.roll(8), resident.roll(9), resident.roll(10)).mul(0.5).add(0.75));
  const col = varying(paleWithDepth(color, depth, vec3(210 / 255, 190 / 255, 200 / 255), vec3(0.6, 0.7, 0.5)).mul(haze(A.z)));
  const alpha = varying(C.w.mul(fade));
  const lit = varying(front.mul(0.35).add(1));
  const v = uv().y.mul(2).sub(1), av = abs(v);
  const tail = smoothstep(0.9, 1, u).oneMinus();
  const core = smoothstep(0.16, 0.32, av).oneMinus().mul(0.7);
  const halo = exp(v.mul(v).mul(-3)).mul(0.15);
  // The strip ends square at the snout, so a disc one half-width across rounds the head, with the eye at its middle
  const headR = width.mul(2).div(len.max(1e-4));
  const cap = smoothstep(0.7, 1, length(vec2(headR.sub(u).max(0).div(headR), v))).oneMinus();
  const eyeD = vec2(u.sub(headR).mul(len), v.mul(width).mul(2)).div(width.mul(0.8).max(0.001));
  const eye = exp(dot(eyeD, eyeD).negate()).mul(0.9);
  const glow = col.mul(core.add(halo).mul(tail)).add(col.add(60 / 255).mul(eye)).mul(alpha).mul(lit).mul(cap).mul(uniforms.gain);
  // Rescaled so the Gaussian reaches 0 at the strip edges; the light buffer amplifies any hard edge
  const ribbon = exp(v.mul(v).mul(-2.5)).sub(Math.exp(-2.5)).div(1 - Math.exp(-2.5)).max(0);
  const lightGlow = col.mul(ribbon.mul(tail).mul(smoothstep(0, 0.08, u))).mul(alpha).mul(lit).mul(uniforms.lightGain);
  return {
    main: spriteMaterial(body(float(1)), vec4(glow, 1)),
    light: spriteMaterial(body(uniforms.lightSpread), vec4(lightGlow, 1)),
    on,
  };
}

export function create({ seed = 1, quality = 'high', shared = null } = {}) {
  const group = new THREE.Group(), lightGroup = new THREE.Group();
  group.name = 'critters-eels';
  const salt = residentSalt(seed);
  const uniforms = {
    ...residencyUniforms(),
    gain: uniform(1.6), lightGain: uniform(0.4), lightSpread: uniform(5), speed: uniform(1), gap: uniform(0.6), eatChance: uniform(0.2),
    // Read on the CPU by the body solve; uniforms only so the lab's sliders can bind them
    amp: uniform(1), waves: uniform(1), waveRate: uniform(1), turn: uniform(1), wander: uniform(1),
    braidR: uniform(1), braidSpin: uniform(1.25),
  };
  const base = new THREE.PlaneGeometry(1, 1, SEGMENTS, 1);
  const { rows, ends, groups } = build(seed);
  const geo = packInstances(base, rows, SLOTS);
  const COLS = POINTS + 1;
  const data = new Float32Array(COLS * rows.length * 4);
  // Float32 is unfilterable in Firefox's WebGPU, so the shader reads it only through samplerless loads
  const tex = new THREE.DataTexture(data, COLS, rows.length, THREE.RGBAFormat, THREE.FloatType);
  tex.minFilter = tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  const n = nodes(uniforms, shared, tex, salt);
  const mesh = glowMesh(geo, n.main, n.on), lightMesh = instancedMesh(geo, n.light);
  // The body transform mirrors the strip, so its winding flips
  n.main.side = n.light.side = THREE.DoubleSide;
  // r184 splits a transparent DoubleSide draw into back and front passes, pipelines compileAsync never builds
  n.main.forceSinglePass = n.light.forceSinglePass = true;
  group.add(mesh);
  lightGroup.add(lightMesh);

  for (const g of groups) g.members = g.members.map(makeSwimmer);
  let liveN = -1, liveGroups = [];
  const live = () => {
    if (liveN !== geo.instanceCount) { liveN = geo.instanceCount; liveGroups = groups.filter((g) => g.end <= liveN); }
    return liveGroups;
  };
  let acc = 0;
  const solve = (dt) => {
    acc = clamp(acc + dt, 0, 0.25);
    const gs = live();
    while (acc >= TICK) { for (const g of gs) tickGroup(g, uniforms, TICK); acc -= TICK; }
    const a = acc / TICK;
    for (const g of gs) {
      for (const e of g.members) {
        const o = e.row * COLS * 4;
        for (let k = 0; k < POINTS * 4; k++) data[o + k] = e.prev[k] + (e.cur[k] - e.prev[k]) * a;
        data[o + POINTS * 4] = g.taken;
        data[o + POINTS * 4 + 1] = g.eatAt;
      }
    }
    tex.needsUpdate = true;
  };
  // A short head start, so a frozen clock shows a curved, waving body
  for (let k = 0; k < 4 / TICK; k++) for (const g of groups) tickGroup(g, uniforms, TICK);
  solve(0);

  const band = [200, 0, 0, 11000];
  const api = {
    group, lightGroup, uniforms,
    /* For headless measurement: groups hold the swimmers, texture is what the shader draws */
    probe: { groups, texture: tex },
    setDensity(f) { setDensity(geo, ends, f); },
    update(dt, camera, frame) {
      const vis = (shared?.showAll.value > 0 || inView(frame.depth, frame.viewM * 2, band)) && geo.instanceCount > 0;
      mesh.visible = lightMesh.visible = vis;
      if (!vis) return;
      for (const g of live()) passGroup(g, camera.position, uniforms, salt);
      solve(dt);
    },
    stats: () => geo.instanceCount,
    dispose() { geo.dispose(); base.dispose(); tex.dispose(); mesh.material.dispose(); lightMesh.material.dispose(); },
  };
  api.setDensity(densityOf(quality));
  return api;
}
