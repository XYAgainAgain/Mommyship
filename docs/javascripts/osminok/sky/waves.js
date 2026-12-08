import * as THREE from 'three/webgpu';
import { uniform, renderGroup, vec2, vec3, vec4, sin, cos, fract, dot, max, clamp, smoothstep, exp, float } from 'three/tsl';
import { TAU, uTextDist } from '../core/index.js';
import { hash } from './storm.js';

const G = 9.81;
/* Shares of the peak period and of amplitude, heading off +x (rad), and share of the crest-sharpening budget.
   The first two beat into wave groups; the last four are the wind sea's chop, stylized past steepness 0.4. */
const TRAINS = [
  { t: 1, h: 1, dir: 0, q: 0.24 },
  { t: 0.93, h: 0.85, dir: 0.07, q: 0.18 },
  { t: 0.72, h: 0.38, dir: 0.3, q: 0.14 },
  { t: 0.55, h: 0.26, dir: -0.25, q: 0.1 },
  { t: 0.37, h: 0.12, dir: 0.12, q: 0.1 },
  { t: 0.27, h: 0.07, dir: -0.2, q: 0.07 },
  { t: 0.19, h: 0.035, dir: 0.4, q: 0.05 },
  { t: 0.13, h: 0.018, dir: -0.05, q: 0.03 },
];
/* The cross band, as TRAINS but with `dir` off the band's wandering heading; at full strength the lead train
   rivals the swell's */
const CROSS = [
  { t: 0.88, h: 0.75, dir: 0, q: 0.14 },
  { t: 0.82, h: 0.55, dir: 0.1, q: 0.1 },
  { t: 0.5, h: 0.2, dir: -0.25, q: 0.06 },
  { t: 0.33, h: 0.09, dir: 0.3, q: 0.04 },
].map((w) => ({ ...w, cross: true }));
// Phone tiers keep the group pair, the cross band's lead, and the strongest chop: one vec4 group
const FEW = [TRAINS[0], TRAINS[1], CROSS[0], TRAINS[4]];
// Open sea only, m and rad
const RIPPLES = [
  { len: 14, dir: 0.15 }, { len: 8.5, dir: -0.6 }, { len: 5, dir: 1 }, { len: 2.9, dir: -0.3 },
];

const v4 = () => uniform(new THREE.Vector4());
// The summed Q·A·k·cos² cap: under 1, or the trochoid folds and the fixed-point solve diverges
const MAX_STEEP = 0.85;
// The swell's share of that cap when a cross band takes the rest
const MAIN_STEEP = 0.75;
// The cross band's wander as (share, period multiple, seeded phase lane) sines: strength, then heading
const GROW = [[0.6, 1, 21], [0.4, 1.37, 22]];
const TURN = [[0.65, 1, 23], [0.35, 1.618, 24]];
// dx/dx0 stays at least 1 − MAX_STEEP, so three Newton steps land within about 4 cm at Hs 60
const NEWTON = 3;
// Rogue groups: share of wave groups that focus, extra height on the group pair, width in group turns, and m
// from the cut's center over which one grows and dies
const ROGUE_ODDS = 0.45;
const ROGUE_GAIN = 0.9;
const ROGUE_WIDTH = 0.13;
const ROGUE_LIFE = 520;
// (share, wavelength m along z, phase) sines that bend the crests, eased in over BEND_IN m beyond the cut
const BENDS = [[0.6, 430, 1.3], [0.4, 170, 4.1]];
const BEND_IN = 80;

/* Phases advance on the CPU from dt × pace in turns; kx/kz are turns per m. `period` sets only the speed and
   `lengthPeriod` the deep-water wavelengths, since a live stretch would shift the far crests. */
export function createWaves({ height = 50, period = 11, lengthPeriod = period, pace = 3.5, chop = 1, ripple = 0.8, rogue = 1, trains = 8, seed = 1 } = {}) {
  const used = trains >= 8 ? [...TRAINS, ...CROSS] : FEW;
  const groups = Math.ceil(used.length / 4);
  // Strength wanders min–max as a share of the full band; heading is rad off +x; periods in s
  const cross = { min: 0.06, max: 1, angle: 2, swing: 0.75, cycle: 150, turn: 420, strength: 0, heading: 2 };
  const u = {
    height: uniform(height), // m, significant wave height of the sum
    period: uniform(period), // s, peak period
    lengthPeriod: uniform(lengthPeriod), // s, the period whose deep-water wavelengths the trains take
    pace: uniform(pace), // sea clock speed, stylized past deep-water physics
    chop: uniform(chop), // 0–1 crest sharpening
    ripple: uniform(ripple), // 0–1 wind ripple slope
    rogue: uniform(rogue), // multiple of ROGUE_GAIN, 0–2
    bend: uniform(28), // m the crests bend sideways along z, zero at the cut
    rkx: v4(), rkz: v4(), rdx: v4(), rdz: v4(), rslope: v4(), rphase: v4(), rlen: v4(),
    reach: uniform(1), // m, the highest a crest can stand, rogues included
    // Group pair's phase gradient (turns per m), then (center, gain, 1/width²) of the live rogue in group turns
    groupK: uniform(new THREE.Vector2()),
    rogueAt: uniform(new THREE.Vector3(0, 0, 1)),
  };
  const g = Array.from({ length: groups }, () => ({ kx: v4(), kz: v4(), kxr: v4(), kzr: v4(), amp: v4(), qax: v4(), omega: v4(), phase: v4(), len: v4() }));
  for (const v of [...Object.values(u), ...g.flatMap((x) => Object.values(x))]) v.setGroup(renderGroup);
  // Turns per s of the sea clock with pace included, and turns, one vec4 per group
  u.omega = g.map((x) => x.omega);
  u.phase = g.map((x) => x.phase);
  const n = groups * 4;
  const js = {
    kx: new Float64Array(n), kz: new Float64Array(n), amp: new Float64Array(n), qax: new Float64Array(n), omega: new Float64Array(n), phase: new Float64Array(n),
    romega: [0, 0, 0, 0], rphase: [0, 0, 0, 0], pair: 0, seed, rogue: [0, 0, 1], t: 0,
    // Per train: rad/m, amplitude m and Q·A·k at strength 1, and the remaining crest-sharpening budget
    k: new Float64Array(n), amp1: new Float64Array(n), qak1: new Float64Array(n), room: 0,
  };
  const crossLanes = used.flatMap((w, i) => (w.cross ? [i] : []));
  // The knobs may cross; the bounds and the wander always run from the smaller to the larger
  const lo = () => Math.min(cross.min, cross.max), hi = () => Math.max(cross.min, cross.max);
  const crossGroups = [...new Set(crossLanes.map((i) => i >> 2))];
  let key = '';

  function upload(j) {
    const x = g[j], s = (a) => Array.from(a.slice(j * 4, j * 4 + 4));
    x.kx.value.fromArray(s(js.kx));
    x.kz.value.fromArray(s(js.kz));
    x.kxr.value.fromArray(s(js.kx).map((v) => v * TAU));
    x.kzr.value.fromArray(s(js.kz).map((v) => v * TAU));
    x.amp.value.fromArray(s(js.amp));
    x.qax.value.fromArray(s(js.qax));
  }

  function configure() {
    const Hs = u.height.value, T = Math.max(1, u.lengthPeriod.value), C = u.chop.value;
    // Hs = 4σ, and σ² is half the summed squared amplitudes, with the cross band at its middle strength
    const mid = (lo() + hi()) / 2;
    const scale = Hs / (4 * Math.sqrt(used.reduce((s, w) => s + (w.cross ? mid * mid : 1) * w.h * w.h, 0) / 2));
    let reach = 0, steep = 0;
    used.forEach((w, i) => {
      const k = (TAU * TAU) / (G * (T * w.t) ** 2);
      js.k[i] = k;
      js.amp1[i] = scale * w.h;
      js.qak1[i] = C * w.q * Math.min(1, scale * w.h * k * 6) * 1.25;
      if (!w.cross) steep += js.qak1[i] * Math.cos(w.dir) ** 2;
      reach += js.amp1[i] * (w.cross ? hi() : 1);
    });
    const cap = crossLanes.length ? MAIN_STEEP : MAX_STEEP;
    const fit = Math.min(1, cap / Math.max(steep, 1e-6));
    js.room = MAX_STEEP - Math.min(steep, cap);
    used.forEach((w, i) => {
      if (w.cross) return;
      js.kx[i] = (js.k[i] * Math.cos(w.dir)) / TAU;
      js.kz[i] = (js.k[i] * Math.sin(w.dir)) / TAU;
      js.amp[i] = js.amp1[i];
      js.qax[i] = ((js.qak1[i] * fit) / js.k[i]) * Math.cos(w.dir);
    });
    orient(true);
    g.forEach((x, j) => {
      upload(j);
      x.len.value.fromArray(used.slice(j * 4, j * 4 + 4).map((_, i) => TAU / js.k[j * 4 + i]));
    });
    u.reach.value = reach + ROGUE_GAIN * u.rogue.value * (js.amp[0] + js.amp[1]);
    u.groupK.value.set(js.kx[0] - js.kx[1], js.kz[0] - js.kz[1]);
    const slope = 0.06 + 0.2 * u.ripple.value;
    RIPPLES.forEach((r, i) => {
      const kr = TAU / r.len;
      u.rkx.value.setComponent(i, (kr * Math.cos(r.dir)) / TAU);
      u.rkz.value.setComponent(i, (kr * Math.sin(r.dir)) / TAU);
      u.rdx.value.setComponent(i, Math.cos(r.dir));
      u.rdz.value.setComponent(i, Math.sin(r.dir));
      u.rslope.value.setComponent(i, slope * (1 - 0.15 * i));
      u.rlen.value.setComponent(i, r.len);
      js.romega[i] = Math.sqrt(G * kr) / TAU;
    });
  }

  /* Sets the cross band's strength and heading for js.t. The band turns about the cut's center, so near crests
     never slide sideways, and it sharpens only within the budget the swell leaves. */
  function orient(snap = false) {
    if (!crossLanes.length) return;
    const wander = (list, period) => list.reduce((s, [a, m, lane]) => s + a * Math.sin((TAU * js.t) / (period * m) + TAU * hash(js.seed, 5, lane)), 0);
    const w = Math.min(1, Math.max(0, 0.5 + 0.5 * wander(GROW, Math.max(cross.cycle, 1))));
    const s = lo() + (hi() - lo()) * w * w * (3 - 2 * w);
    const heading = cross.angle + cross.swing * wander(TURN, Math.max(cross.turn, 1));
    cross.strength = s;
    cross.heading = heading;
    let steep = 0;
    for (const i of crossLanes) steep += js.qak1[i] * s * Math.cos(heading + used[i].dir) ** 2;
    const fit = Math.min(1, js.room / Math.max(steep, 1e-6));
    const D = uTextDist.value;
    for (const i of crossLanes) {
      const a = heading + used[i].dir, k = js.k[i] / TAU;
      const kz = k * Math.sin(a);
      if (!snap) js.phase[i] = (((js.phase[i] - (kz - js.kz[i]) * D) % 1) + 1) % 1;
      js.kx[i] = k * Math.cos(a);
      js.kz[i] = kz;
      js.amp[i] = js.amp1[i] * s;
      js.qax[i] = ((js.qak1[i] * s * fit) / js.k[i]) * Math.cos(a);
    }
  }

  /* Group n peaks where groupK·(x, z) = n + pair; the seed marks some groups rogue, and the one nearest the
     cut's center wins, swelling as it nears x = 0 */
  function placeRogue() {
    const [dkx, dkz] = [js.kx[0] - js.kx[1], js.kz[0] - js.kz[1]];
    const D = uTextDist.value;
    const base = Math.round(-js.pair - D * dkz);
    let best = 0, center = 0;
    // Integer offsets, since base + 1 equals base past 2^53
    for (let o = -2; o <= 2; o++) {
      const m = base + o;
      if (hash(js.seed, m, 909) >= ROGUE_ODDS || Math.abs(dkx) < 1e-9) continue;
      const x = (m + js.pair + D * dkz) / dkx;
      const gain = ROGUE_GAIN * u.rogue.value * Math.exp(-((x / ROGUE_LIFE) ** 2));
      if (gain > best) { best = gain; center = m + js.pair; }
    }
    js.rogue = [center, best, 1 / (ROGUE_WIDTH * ROGUE_WIDTH)];
    u.rogueAt.value.set(js.rogue[0], js.rogue[1], js.rogue[2]);
  }

  function step(dt) {
    js.t += dt;
    const k = `${u.height.value}|${u.lengthPeriod.value}|${u.chop.value}|${u.ripple.value}|${u.rogue.value}|${cross.min}|${cross.max}`;
    if (k !== key) { key = k; configure(); } else if (crossLanes.length) {
      orient();
      for (const j of crossGroups) upload(j);
    }
    const T = Math.max(1, u.period.value);
    used.forEach((w, i) => { js.omega[i] = 1 / (T * w.t); });
    const pace = u.pace.value;
    for (let i = 0; i < n; i++) js.phase[i] = (js.phase[i] + js.omega[i] * pace * dt) % 1;
    for (let i = 0; i < 4; i++) js.rphase[i] = (js.rphase[i] + js.romega[i] * pace * dt) % 1;
    // Unwrapped, so group ids stay whole numbers while the phases wrap
    js.pair += (js.omega[0] - js.omega[1]) * pace * dt;
    g.forEach((x, j) => {
      x.phase.value.fromArray(js.phase, j * 4);
      x.omega.value.fromArray(js.omega, j * 4).multiplyScalar(pace);
    });
    u.rphase.value.fromArray(js.rphase);
    placeRogue();
  }

  const rogueJs = (x, z) => 1 + js.rogue[1] * Math.exp(-(((js.kx[0] - js.kx[1]) * x + (js.kz[0] - js.kz[1]) * z - js.rogue[0]) ** 2) * js.rogue[2]);

  /* Mirrors cutWave's height (m); z is negative ahead of the camera */
  function heightAt(x, z) {
    const th = (x0, i) => TAU * (js.kx[i] * x0 + js.kz[i] * z - js.phase[i]);
    let x0 = x;
    for (let it = 0; it < NEWTON; it++) {
      let d = 0, dd = 0;
      for (let i = 0; i < n; i++) {
        const t = th(x0, i);
        d += js.qax[i] * Math.sin(t);
        dd += js.qax[i] * js.kx[i] * TAU * Math.cos(t);
      }
      x0 -= (x0 - d - x) / (1 - dd);
    }
    const env = rogueJs(x0, z);
    let h = 0;
    for (let i = 0; i < n; i++) h += js.amp[i] * Math.cos(th(x0, i)) * (i < 2 ? env : 1);
    return h;
  }

  /* JS twin of bendAt's shift b (m) at rest z0 */
  const bendJs = (z0) => {
    const t = Math.min(1, Math.max(0, (-z0 - uTextDist.value) / BEND_IN));
    return t * t * (3 - 2 * t) * u.bend.value * BENDS.reduce((s, [a, len, p]) => s + a * Math.sin((z0 * TAU) / len + p), 0);
  };

  /* Height (m) of the drawn sea at world (x, z): the bend, and each train weighted as the mesh weights it, from
     `keep(len m)` 0–1. heightAt matches the cut line, which neither touches. */
  function surfaceAt(x, z, keep) {
    const f = used.map((_, i) => keep(TAU / js.k[i]));
    const b = bendJs(z);
    const th = (x0, i) => TAU * (js.kx[i] * (x0 + b) + js.kz[i] * z - js.phase[i]);
    let x0 = x;
    for (let it = 0; it < NEWTON; it++) {
      let d = 0, dd = 0;
      for (let i = 0; i < n; i++) {
        const t = th(x0, i);
        d += f[i] * js.qax[i] * Math.sin(t);
        dd += f[i] * js.qax[i] * js.kx[i] * TAU * Math.cos(t);
      }
      x0 -= (x0 - d - x) / (1 - dd);
    }
    const env = rogueJs(x0 + b, z);
    let h = 0;
    for (let i = 0; i < n; i++) h += f[i] * js.amp[i] * Math.cos(th(x0, i)) * (i < 2 ? env : 1);
    return h;
  }

  /* `ph` is one phase vec4 per group, or null for the current phases */
  const theta = (x, z, ph, j) => fract(g[j].kx.mul(x).add(g[j].kz.mul(z)).sub(ph ? ph[j] : g[j].phase)).mul(TAU);
  const sum = (f) => g.slice(1).reduce((s, _, j) => s.add(f(j + 1)), f(0));
  // Rogue swell on the group pair, which sit in the first group's x and y
  const rogueEnv = (x, z) => {
    const d = dot(u.groupK, vec2(x, z)).sub(u.rogueAt.x);
    return exp(d.mul(d).mul(u.rogueAt.z).negate()).mul(u.rogueAt.y).add(1);
  };
  const ampOf = (j, env) => (j === 0 ? g[0].amp.mul(vec4(env, env, 1, 1)) : g[j].amp);

  /* Gerstner cross-section solved for the rest x by Newton steps: (height m, dx/dx0 with 0 a breaking cusp,
     slope). No setLayout: in r184 a layout function reading these uniforms produced invalid WGSL. */
  const cutWave = (x, z, ph = null) => {
    let x0 = x;
    for (let it = 0; it < NEWTON; it++) {
      const t = g.map((_, j) => theta(x0, z, ph, j));
      const d = sum((j) => dot(g[j].qax, sin(t[j])));
      const dd = sum((j) => dot(g[j].qax.mul(g[j].kxr), cos(t[j])));
      x0 = x0.sub(x0.sub(d).sub(x).div(dd.oneMinus()));
    }
    const t = g.map((_, j) => theta(x0, z, ph, j));
    const env = rogueEnv(x0, z);
    const jac = sum((j) => dot(g[j].qax.mul(g[j].kxr), cos(t[j]))).oneMinus();
    const dh = sum((j) => dot(ampOf(j, env).mul(g[j].kxr), sin(t[j]))).negate();
    return vec3(sum((j) => dot(ampOf(j, env), cos(t[j]))), jac, dh.div(max(jac, 0.08)));
  };

  /* Launch-time phases for a particle `age` s old, for cutWave */
  const phaseAt = (age) => g.map((x) => x.phase.sub(x.omega.mul(age)));

  /* The sideways shift b (m) at rest z0 that bends the crests past the cut, and db/dz0. Zero at the cut, so the
     cut line, heightAt, and cutWave never see it. */
  const bendAt = (z0) => {
    const t = clamp(z0.negate().sub(uTextDist).div(BEND_IN), 0, 1);
    const w = t.mul(t).mul(t.mul(-2).add(3));
    const dw = t.mul(t.oneMinus()).mul(-6 / BEND_IN);
    let s = float(0), ds = float(0);
    for (const [a, len, p] of BENDS) {
      s = s.add(sin(z0.mul(TAU / len).add(p)).mul(a));
      ds = ds.add(cos(z0.mul(TAU / len).add(p)).mul(a * TAU / len));
    }
    return { b: w.mul(s).mul(u.bend), db: dw.mul(s).add(w.mul(ds)).mul(u.bend) };
  };

  /* The rest point (x0, z0) moved onto the sea: (x, height, z0) m. `fade(len)` scales each train by its
     wavelength (a vec4 of m), so trains too short for the mesh drop out; null keeps them all. `ph` as cutWave. */
  const displace = (x0, z0, fade = null, ph = null, bend = false) => {
    const xs = bend ? x0.add(bendAt(z0).b) : x0;
    const env = rogueEnv(xs, z0);
    let dx = float(0), h = float(0);
    g.forEach((w, j) => {
      const t = theta(xs, z0, ph, j);
      const f = fade ? fade(w.len) : null;
      dx = dx.add(dot(f ? w.qax.mul(f) : w.qax, sin(t)));
      h = h.add(dot(f ? ampOf(j, env).mul(f) : ampOf(j, env), cos(t)));
    });
    return vec3(x0.sub(dx), h, z0);
  };

  /* (dh/dx0, dh/dz0, dx/dx0, dx/dz0) at the rest point; trains shorter than about 4 `fp` (m, the pixel
     footprint) fade out, so the far sea never sparkles. `swell` is the first group's (dh/dx0, dh/dz0) alone.
     `keep(len)` weights trains as `fade` does in displace. */
  const slopeParts = (x0, z0, fp, keep = null, bend = false) => {
    const bz = bend ? bendAt(z0) : null;
    const xs = bz ? x0.add(bz.b) : x0;
    const env = rogueEnv(xs, z0);
    let hx = float(0), hz = float(0), jx = float(0), jz = float(0), swell = null;
    g.forEach((w, j) => {
      const t = theta(xs, z0, null, j);
      const seen = keep ? clamp(w.len.div(fp.mul(4)).sub(1), 0, 1).mul(keep(w.len)) : clamp(w.len.div(fp.mul(4)).sub(1), 0, 1);
      const a = ampOf(j, env).mul(seen);
      const s = sin(t), c = cos(t);
      hx = hx.sub(dot(a.mul(w.kxr), s));
      hz = hz.sub(dot(a.mul(w.kzr), s));
      if (j === 0) swell = vec2(hx, hz);
      const q = w.qax.mul(seen);
      jx = jx.add(dot(q.mul(w.kxr), c));
      jz = jz.add(dot(q.mul(w.kzr), c));
    });
    // Sampling at x0 + b(z0) adds b′ times the x derivatives to the z ones
    if (bz) return { slope: vec4(hx, hz.add(hx.mul(bz.db)), jx.oneMinus(), jz.add(jx.mul(bz.db)).negate()), swell: vec2(swell.x, swell.y.add(swell.x.mul(bz.db))) };
    return { slope: vec4(hx, hz, jx.oneMinus(), jz.negate()), swell };
  };

  /* dx/dx0 alone, at phases `ph` (as cutWave), for a cheap look back in time */
  const jacAt = (x0, z0, ph, fp, keep = null, bend = false) => {
    const xs = bend ? x0.add(bendAt(z0).b) : x0;
    let jx = float(0);
    g.forEach((w, j) => {
      const seen = clamp(w.len.div(fp.mul(4)).sub(1), 0, 1);
      jx = jx.add(dot(w.qax.mul(w.kxr).mul(keep ? seen.mul(keep(w.len)) : seen), cos(theta(xs, z0, ph, j))));
    });
    return jx.oneMinus();
  };
  const slopeAt = (x0, z0, fp) => slopeParts(x0, z0, fp).slope;

  /* The wind ripples' (dh/dx0, dh/dz0), faded by footprint like slopeAt. Four regular trains interfere in rings,
     so a tight specular lobe must leave them out. */
  const rippleAt = (x0, z0, fp) => {
    const rt = fract(u.rkx.mul(x0).add(u.rkz.mul(z0)).sub(u.rphase)).mul(TAU);
    const rs = cos(rt).mul(u.rslope).mul(clamp(u.rlen.div(fp.mul(4)).sub(1), 0, 1));
    return vec2(dot(rs, u.rdx), dot(rs, u.rdz));
  };

  /* 0–1 from cutWave's dx/dx0; crests break well before the true cusp, which never quite forms */
  const breakingOf = (jac) => smoothstep(0.3, 0.62, jac).oneMinus();

  return {
    uniforms: u,
    step,
    heightAt,
    surfaceAt,
    cutWave,
    phaseAt,
    displace,
    slopeAt,
    slopeParts,
    jacAt,
    rippleAt,
    breakingOf,
    trains: n,
    setSeed: (s) => { js.seed = s; },
    /* The clock's state, so a rebuilt sky carries on where the old one stood */
    get motion() { return { phase: new Map(used.map((w, i) => [w, js.phase[i]])), rphase: [...js.rphase], pair: js.pair, t: js.t }; },
    set motion(m) {
      // Keyed by train, since the tiers keep different sets; a train the old sky lacked keeps its own phase
      used.forEach((w, i) => { if (m.phase.has(w)) js.phase[i] = m.phase.get(w); });
      js.rphase = [...m.rphase];
      js.pair = m.pair;
      js.t = m.t;
      key = '';
      step(0);
    },
    /* The longest and shortest wavelengths in m */
    span: () => {
      const lens = g.flatMap((x) => x.len.value.toArray()).filter((v) => v < 1e5);
      return [Math.max(...lens), Math.min(...lens)];
    },
    /* 0–1: how fully the live rogue stands within `halfW` m of the cut's center, on the cut at z = −D */
    rogueNear: (halfW, D) => {
      const dkx = js.kx[0] - js.kx[1], dkz = js.kz[0] - js.kz[1];
      if (Math.abs(dkx) < 1e-9 || js.rogue[1] <= 0) return 0;
      const off = Math.max(Math.abs((js.rogue[0] + dkz * D) / dkx) - halfW, 0) * dkx;
      return Math.min(1, js.rogue[1] / (ROGUE_GAIN * Math.max(u.rogue.value, 1e-3))) * Math.exp(-off * off * js.rogue[2]);
    },
    /* m of x displacement the mesh must cover past the screen's edge, the cross band at full strength */
    sway: () => {
      let s = 0;
      for (let i = 0; i < n; i++) s += used[i].cross ? (js.qak1[i] * hi()) / js.k[i] : Math.abs(js.qax[i]);
      return s;
    },
    /* Cross band knobs (min, max, angle, swing, cycle, turn) and its live strength and heading */
    cross,
  };
}
