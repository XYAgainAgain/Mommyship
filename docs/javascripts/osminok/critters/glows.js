import * as THREE from 'three/webgpu';
import {
  Fn, If, Loop, abs, cameraPosition, dot, float, fract, length, mix, positionLocal, pow, smoothstep, sqrt, step, uniform, vec2, vec3, vec4, varying,
} from 'three/tsl';
import { haze, slot, wave, spriteMaterial, instancedMesh, uTextDist, PX_PER_M, currentVelocity, uCycle, mulberry32, TAU } from '../core/index.js';
import { pxAt, rngKit, densityOf, lane, bandFade, rot2, quadUV, disc, near, packInstances, setDensity, inView, faded, glowMesh, residencyUniforms, residentCell, residentPitch, residentSalt } from './common.js';

const KIND = { dot: 0, chain: 1, cluster: 2, dash: 3, bell: 4, lure: 5 };

/* The dive's bio layers at the high tier, sizes in CSS px at the text plane and counts per screen */
const LAYERS = [
  {
    id: 'shallow', band: [250, 400, 800, 1200], marginPx: 260,
    particles: { count: [50, 80], size: [2, 5], drift: [25, 50], alpha: [0.4, 0.8], blur: [2, 6], fast: true },
    chains: { count: [6, 10], dots: [6, 12], spacing: [15, 22], amp: [10, 25], wl: [25, 50], undul: [4, 10], dotSize: [1.5, 3], dotAlpha: [0.4, 0.8], fast: true },
    clusters: { count: [5, 8], dots: [5, 10], radius: 22, size: [2, 5], alpha: [0.4, 0.8], blur: [2, 7] },
    dashes: { count: [15, 25], w: [4, 10], h: [1, 2], alpha: [0.3, 0.6] },
  },
  {
    id: 'twilight', band: [800, 1500, 3000, 4500], marginPx: 480,
    particles: { count: [60, 100], size: [3, 6], drift: [30, 60], alpha: [0.5, 0.9], blur: [3, 9] },
    chains: { count: [6, 10], dots: [12, 24], spacing: [20, 35], amp: [20, 50], wl: [40, 80], undul: [8, 20], dotSize: [2, 4], dotAlpha: [0.5, 0.9] },
    clusters: { count: [5, 8], dots: [7, 16], radius: 38, size: [3, 7], alpha: [0.5, 0.9], blur: [4, 13] },
    dashes: { count: [16, 28], w: [8, 20], h: [1.5, 3], alpha: [0.35, 0.7] },
    bells: { count: [4, 7], size: [35, 70], alpha: [0.1, 0.28] },
  },
  {
    id: 'abyss', band: [3500, 5000, 10000, 12000], marginPx: 560,
    particles: { count: [18, 30], size: [4, 10], drift: [35, 80], alpha: [0.25, 0.65], blur: [5, 15] },
    chains: { count: [3, 5], dots: [20, 38], spacing: [12, 20], amp: [30, 70], wl: [60, 120], undul: [12, 28], dotSize: [2.5, 5], dotAlpha: [0.3, 0.7] },
    clusters: { count: [2, 4], dots: [12, 22], radius: 55, size: [4, 10], alpha: [0.3, 0.7], blur: [6, 18] },
    dashes: { count: [6, 12], w: [12, 30], h: [2, 4], alpha: [0.15, 0.45] },
    lures: { count: [2, 4], size: [6, 12], glow: [20, 40], alpha: [0.4, 0.8] },
    siphons: { count: [1, 3], dots: [40, 70], spacing: [8, 14], amp: [40, 90], wl: [80, 160], dotSize: [3, 7], dotAlpha: [0.35, 0.75] },
  },
];

/* A shade of each hue per layer; WEIGHTS sets how often each shows before the hue knobs scale it */
const HUES = ['teal', 'blue', 'violet', 'magenta', 'red', 'amber'];
const rgb = (list) => list.map((c) => c.map((v) => v / 255));
const COLORS = {
  shallow: rgb([[65, 234, 212], [100, 190, 240], [140, 110, 230], [200, 90, 200], [220, 80, 110], [240, 190, 90]]),
  twilight: rgb([[70, 210, 220], [100, 130, 255], [131, 50, 172], [180, 100, 220], [200, 50, 90], [250, 150, 60]]),
  abyss: rgb([[40, 190, 180], [40, 40, 220], [100, 20, 200], [200, 50, 180], [180, 30, 60], [255, 140, 40]]),
};
const WEIGHTS = { shallow: [1, 0.25, 0, 0, 0, 0], twilight: [0, 1.2, 1, 0.4, 0, 0], abyss: [0, 1, 1, 1, 1, 2] };

const frac = (x) => x - Math.floor(x);
const m = (px) => px / PX_PER_M; // CSS px at the text plane → m there; the shader scales by distance
const SLOTS = ['aA', 'aB', 'aC', 'aD', 'aE', 'aF'];
const WINDOW = 3; // screens the wrap window holds, margins included
const PUSH = 0.8; // share of the way out of the avoidance radius a glow is pushed
const BOKEH_T = [0.08, 0.42]; // share of the log distance range: fully blurred below, sharp above

/* aA seed xy, distance share, pulse phase · aB offset xy m, quad m, kind · aC hue roll, shade roll, 0, opacity low
   aD pulse Hz, drift Hz, drift m, rotation · aE undulation xy m, Hz, scale high · aF aspect (core share for lures), undulation phase, scale low, opacity high */
function buildLayer(L, seed) {
  const R = rngKit(seed);
  const { range, int, rng } = R;
  const groups = [];
  const anchor = () => ({ sx: rng(), sy: rng(), u: rng() });
  const count = (c) => Math.round(int(c[0], c[1]) * WINDOW);

  const p = L.particles;
  for (let i = count(p.count); i-- > 0;) {
    const a = anchor(), alpha = range(...p.alpha), size = range(...p.size), blur = range(...p.blur);
    const dur = p.fast ? range(6, 14) : range(12, 28), pulse = p.fast ? range(1.5, 3.5) : range(2.5, 5.5);
    groups.push([[
      [a.sx, a.sy, a.u, rng()], [0, 0, m(size + blur * 2) * 1.4, KIND.dot], [rng(), rng(), 0, alpha * 0.4],
      [1 / pulse, 1 / dur, m(range(...p.drift)) * 0.7, 0], [0, 0, 0, 1 + range(0.1, 0.4)], [1, 0, 0.8, Math.min(alpha * 1.5, 0.9)],
    ]]);
  }

  const chainish = (c, kind, twoTone) => {
    for (let j = count(c.count); j-- > 0;) {
      const a = anchor(), n = int(...c.dots), wl = range(...c.wl), amp = range(...c.amp), ang = range(0, Math.PI * 2);
      const spacing = range(...c.spacing), hueA = rng(), hueB = twoTone ? rng() : hueA, shade = rng();
      const dur = c.fast ? range(8, 16) : range(16, 30), drift = m(range(30, 60));
      const undHz = 1 / (c.fast ? range(1.5, 3) : range(2.5, 4.5)), pulseHz = 1 / (c.fast ? range(1.2, 2.5) : range(2, 3.5));
      const delay = range(0.15, 0.3), pulseDelay = range(0.1, 0.25), mid = (n - 1) * spacing * 0.5;
      const cs = Math.cos(ang), sn = Math.sin(ang), rows = [];
      for (let d = 0; d < n; d++) {
        const t = d * spacing - mid, wave0 = Math.sin(((d * spacing) / wl) * Math.PI * 2) * amp;
        const lx = t * cs - wave0 * sn, ly = t * sn + wave0 * cs;
        const ds = range(...c.dotSize), da = range(...c.dotAlpha), ua = range(...(c.undul ?? [10, 30]));
        rows.push([
          [a.sx, a.sy, a.u, frac(d * pulseDelay * pulseHz)], [m(lx), -m(ly), m(ds * 3.2), kind],
          [d % 2 ? hueB : hueA, shade, 0, da * 0.3], [pulseHz, 1 / dur, drift, 0],
          [m(-sn * ua), -m(cs * ua), undHz, 1.3], [1, frac(d * delay * undHz), 0.7, Math.min(da * 1.6, 0.95)],
        ]);
      }
      groups.push(rows);
    }
  };
  chainish(L.chains, KIND.chain, false);
  if (L.siphons) chainish(L.siphons, KIND.chain, true);

  const cl = L.clusters;
  for (let j = count(cl.count); j-- > 0;) {
    const a = anchor(), n = int(...cl.dots), hue = rng(), dur = range(10, 22), drift = m(range(25, 35)), rows = [];
    for (let d = 0; d < n; d++) {
      const r = range(0, cl.radius), th = range(0, Math.PI * 2), size = range(...cl.size), alpha = range(...cl.alpha), blur = range(...cl.blur);
      rows.push([
        [a.sx, a.sy, a.u, rng()], [m(Math.cos(th) * r), m(Math.sin(th) * r), m(size + blur) * 1.6, KIND.cluster],
        [hue, rng(), 0, alpha * 0.3], [1 / range(2, 5), 1 / dur, drift, 0], [0, 0, 0, 1 + range(0.2, 0.6)], [1, 0, 0.7, Math.min(alpha * 1.8, 1)],
      ]);
    }
    groups.push(rows);
  }

  const da = L.dashes;
  for (let i = count(da.count); i-- > 0;) {
    const a = anchor(), w = range(...da.w), h = range(...da.h), alpha = range(...da.alpha);
    groups.push([[
      [a.sx, a.sy, a.u, rng()], [0, 0, m(w), KIND.dash], [rng(), rng(), 0, alpha * 0.3],
      [1 / range(3, 7), 1 / range(8, 16), m(range(20, 50)) * 0.7, range(0, Math.PI * 2)], [0, 0, 0, 1], [Math.min((h * 3) / w, 1), 0, 1, alpha],
    ]]);
  }

  if (L.bells) {
    const b = L.bells;
    for (let i = count(b.count); i-- > 0;) {
      const a = anchor(), alpha = range(...b.alpha);
      groups.push([[
        [a.sx, a.sy, a.u, rng()], [0, 0, m(range(...b.size)), KIND.bell], [rng(), rng(), 0, alpha * 0.4],
        [1 / range(3, 5.5), 1 / range(18, 35), m(range(30, 70)) * 0.6, 0], [0, 0, 0, 1], [1, 0, 1, Math.min(alpha * 3, 0.4)],
      ]]);
    }
  }

  if (L.lures) {
    const l = L.lures;
    for (let i = count(l.count); i-- > 0;) {
      const a = anchor(), size = range(...l.size), glow = range(...l.glow), alpha = range(...l.alpha);
      groups.push([[
        [a.sx, a.sy, a.u, rng()], [0, 0, m(size + glow * 3), KIND.lure], [rng(), rng(), 0, alpha * 0.1],
        [1 / range(4, 8), 1 / range(8, 16), m(range(15, 40)) * 0.7, 0], [0, 0, 0, 1.5], [size / (size + glow * 3), 0, 0.8, Math.min(alpha * 1.2, 0.95)],
      ]]);
    }
  }

  for (let i = groups.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [groups[i], groups[j]] = [groups[j], groups[i]];
  }
  const rows = [], ends = [];
  for (const g of groups) { rows.push(...g); ends.push(rows.length); }
  return { rows, ends };
}

/* Cumulative hue thresholds (0–1) for a layer; an all-zero mix falls back to the layer's own */
function hueSteps(id, knobs) {
  let w = WEIGHTS[id].map((x, i) => x * knobs[i]);
  if (w.every((x) => x <= 0)) w = WEIGHTS[id];
  const sum = w.reduce((a, b) => a + b, 0);
  const out = [];
  for (let i = 0, acc = 0; i < 5; i++) { acc += w[i] / sum; out.push(acc); }
  return out;
}

/* Screen-space push away from the hunters' bodies (shared.avoid): xy in world m at distance d, z the share of light kept */
function avoidance(c, d, radius, shared) {
  return Fn(() => {
    const g = c.xy.sub(cameraPosition.xy).div(d).toVar();
    const best = float(0).toVar(), dir = vec2(0, 0).toVar(), gap = float(0).toVar();
    Loop({ start: 0, end: shared.avoidCount, type: 'int', condition: '<', name: 'av' }, ({ av }) => {
      const a = shared.avoid.element(av), b = shared.avoid.element(av.add(1));
      const ab = b.xy.sub(a.xy).mul(a.z);
      const h = dot(g.sub(a.xy), ab).div(dot(ab, ab).max(1e-12)).clamp(0, 1);
      const off = g.sub(a.xy.add(ab.mul(h)));
      const r = radius.div(mix(a.w, b.w, h.mul(a.z)).max(1));
      const dd = length(off);
      const depth = r.sub(dd).div(r.max(1e-6));
      If(depth.greaterThan(best), () => {
        best.assign(depth);
        dir.assign(off.div(dd.max(1e-6)));
        gap.assign(r.sub(dd));
      });
    });
    // A glow deep inside goes dark, so it never shows the jump as the body's centerline passes it
    return vec3(dir.mul(gap).mul(d).mul(PUSH), smoothstep(0.55, 0.85, best).oneMinus());
  })();
}

function layerNodes(L, U, shared, salt) {
  const A = slot('aA'), B = slot('aB'), C = slot('aC'), D = slot('aD'), E = slot('aE'), F = slot('aF');
  // sqrt leans the crowd toward the far end, so near and blurred glows stay few
  const t = sqrt(A.z);
  const far = U.far.max(U.near.add(1));
  const dist = U.near.mul(pow(far.div(U.near), t));
  const grow = dist.div(uTextDist).mul(mix(U.nearSize, U.farSize, t));
  const margin = grow.mul(m(L.marginPx)).mul(U.lightSpread.div(6).max(1));
  const resident = residentCell(A.xy, residentPitch(dist, margin), salt, U);
  const at = lane({ seed: A.xy, dist, marginX: margin, marginY: margin, resident });
  const groupPhase = resident.roll(4);
  const roll = resident.roll(5);
  const pulsePhase = A.w.add(resident.roll(6));
  const angle = resident.roll(7).mul(TAU);
  const detail = resident.roll(8);
  // Kind stays the slot's: its size and alpha ranges were built for it
  const kind = B.w;
  const hueRoll = fract(C.x.add(resident.roll(9)));
  const shade = fract(C.y.add(resident.roll(10)));
  const driftHz = D.y.mul(U.driftRate);
  const drift = vec2(wave(driftHz, groupPhase), wave(driftHz.mul(0.77), groupPhase.add(0.31))).mul(D.z);
  const undul = E.xy.mul(wave(E.z, F.y.add(groupPhase)));
  const fade = faded(bandFade(at.y.negate(), U.band), shared).mul(resident.fade);
  const hz = D.x.mul(U.pulseRate).mul(roll.sub(0.5).mul(2).mul(U.pulseVar).add(1)).max(0.01);
  const s = wave(hz, pulsePhase).mul(0.5).add(0.5);
  const lureS = s.mul(s).mul(s);
  const isBell = near(kind, KIND.bell), isLure = near(kind, KIND.lure), isDash = near(kind, KIND.dash);
  const pulseS = mix(s, lureS, isLure);
  const sc = mix(F.z, E.w, pulseS);
  const bellScale = vec2(mix(1, 1.1, s), mix(1, 0.65, s));
  const scale = mix(vec2(sc, sc), bellScale, isBell);
  const aspect = mix(1, F.x.mul(detail.mul(0.4).add(0.8)), isDash);
  const off = rot2(B.xy.add(undul), angle).add(drift).mul(grow);
  const base = vec3(at.x.add(off.x), at.y.add(off.y), at.z);
  const avoid = shared ? avoidance(base, dist, U.avoid, shared) : vec3(0, 0, 1);
  const center = vec3(base.xy.add(avoid.xy), base.z);
  const lit = fade.mul(avoid.z);
  const on = lit.greaterThan(0.002).select(1, 0);
  const size = B.z.mul(detail.mul(0.4).add(0.8));
  const local = (spread) => rot2(positionLocal.xy.mul(vec2(size, size.mul(aspect))).mul(scale).mul(grow).mul(spread), D.w.add(angle));

  const bright = pow(U.near.mul(far).sqrt().div(dist), U.falloff).min(1.6);
  const twinkle = wave(roll.mul(3.5).add(2.5), pulsePhase).mul(wave(fract(roll.mul(3.7)).mul(1.8).add(1.3), pulsePhase.add(0.37))).mul(U.twinkle).mul(0.8).add(1).max(0);
  const opacity = varying(mix(C.w, F.w, pulseS).mul(lit).mul(on).mul(bright).mul(twinkle));
  const hue = step(U.hueA.x, hueRoll).add(step(U.hueA.y, hueRoll)).add(step(U.hueA.z, hueRoll)).add(step(U.hueA.w, hueRoll)).add(step(U.hueB, hueRoll));
  const pal = COLORS[L.id];
  let col = vec3(...pal[0]).mul(near(hue, 0));
  for (let i = 1; i < pal.length; i++) col = col.add(vec3(...pal[i]).mul(near(hue, i)));
  col = mix(col, vec3(1, 1, 1), shade.mul(0.12)).mul(shade.mul(0.3).add(0.85));
  const tint = varying(col.mul(haze(dist)));
  const vKind = varying(kind), vCore = varying(fract(F.x.add(detail)).mul(0.2).add(0.12)), vSoft = varying(smoothstep(...BOKEH_T, t).oneMinus().mul(U.blur));

  const shape = Fn(() => {
    const p = quadUV().toVar(), r = p.length().toVar(), out = float(0).toVar();
    // Kind is constant per quad, so the branch is coherent and each pixel pays for one shape
    If(vKind.greaterThan(KIND.lure - 0.5), () => {
      out.assign(smoothstep(vCore.mul(0.7), vCore, r).oneMinus().add(disc(3, p).mul(0.4)).add(disc(10, p).mul(0.4)));
    }).ElseIf(vKind.greaterThan(KIND.bell - 0.5), () => {
      out.assign(mix(1, 0.3, smoothstep(0, 0.5, r)).mul(smoothstep(0.5, 0.72, r).oneMinus()));
    }).ElseIf(vKind.greaterThan(KIND.dash - 0.5), () => {
      out.assign(smoothstep(0.7, 1, abs(p.x)).oneMinus().mul(smoothstep(0.22, 0.36, abs(p.y)).oneMinus()));
    }).Else(() => {
      out.assign(smoothstep(0.2, 0.34, r).oneMinus().add(disc(5, p).mul(0.35)));
    });
    const bokeh = disc(1.2, p).mul(0.4).add(smoothstep(0.6, 0.85, r).mul(smoothstep(0.85, 1, r).oneMinus()).mul(0.22));
    return mix(out, bokeh, vSoft);
  })();
  const glowColor = vec4(tint.mul(shape).mul(opacity).mul(U.gain), 1);
  const lightColor = vec4(tint.mul(disc(3)).mul(opacity).mul(U.lightGain), 1);

  const main = spriteMaterial(center.add(vec3(local(1).mul(on), 0)), glowColor);
  const light = spriteMaterial(center.add(vec3(local(U.lightSpread).mul(on), 0)), lightColor);
  return { main, light, on };
}

const PREY = 8, PREY_PER = 4;
const EAT = { grab: 0.35, reel: 2.4, flare: 0.45, out: 0.9 }; // s for each step of being eaten
const ease = (x) => x * x * (3 - 2 * x);

/* Glows the CPU moves near the hunters, so one can wander too close and be caught; the field glows only part around them */
function createPrey(shared, U, seed) {
  const rng = mulberry32(seed);
  const range = (a, b) => a + (b - a) * rng();
  const base = new THREE.PlaneGeometry(1, 1);
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = base.index;
  geo.setAttribute('position', base.getAttribute('position'));
  geo.setAttribute('uv', base.getAttribute('uv'));
  const pA = new THREE.InstancedBufferAttribute(new Float32Array(PREY * 4), 4), pB = new THREE.InstancedBufferAttribute(new Float32Array(PREY * 4), 4);
  pA.setUsage(THREE.DynamicDrawUsage); pB.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('pA', pA); geo.setAttribute('pB', pB);
  geo.instanceCount = PREY;
  const a = slot('pA'), b = slot('pB');
  const tint = varying(b.xyz.mul(b.w).mul(haze(cameraPosition.z.sub(a.z))));
  const p = quadUV(), r = p.length();
  const main = spriteMaterial(vec3(a.xy.add(positionLocal.xy.mul(a.w)), a.z), vec4(tint.mul(smoothstep(0.2, 0.34, r).oneMinus().add(disc(5, p).mul(0.35))).mul(U.gain), 1));
  const light = spriteMaterial(vec3(a.xy.add(positionLocal.xy.mul(a.w.mul(U.lightSpread))), a.z), vec4(tint.mul(disc(3)).mul(U.lightGain), 1));
  const mesh = glowMesh(geo, main, a.w.greaterThan(0).select(1, 0)), lightMesh = instancedMesh(geo, light);

  const list = Array.from({ length: PREY }, () => ({
    mode: 'idle', h: -1, x: 0, y: 0, z: 0, vx: 0, vy: 0, tx: 0, ty: 0, tz: 0, retarget: 0, a: 0, size: 0.3, col: [1, 1, 1],
    rolled: false, flee: 0, t: 0, s: 0, sx: 0, sy: 0, sz: 0, flash: 0, wait: rng() * 2, told: false,
  }));
  const root = new THREE.Vector3(), tip = new THREE.Vector3(), q = new THREE.Vector3();
  let eats = 0;

  const pickColor = () => {
    const steps = hueSteps('abyss', HUES.map((k) => U[k].value)), x = rng();
    let i = 0;
    while (i < 5 && x >= steps[i]) i++;
    return COLORS.abyss[i];
  };
  /* Index and squared distance (m²) */
  const nearest = (h, x, y, z) => {
    let best = Infinity, bi = 0;
    for (let k = 0; k < h.n; k++) {
      const dx = h.pts[k * 3] - x, dy = h.pts[k * 3 + 1] - y, dz = h.pts[k * 3 + 2] - z, d = dx * dx + dy * dy + dz * dz;
      if (d < best) { best = d; bi = k; }
    }
    return [bi, best];
  };
  const aim = (o, h, R) => {
    const k = Math.floor(rng() * h.n), th = rng() * Math.PI * 2, rr = R * range(0.5, 1.8);
    o.tx = h.pts[k * 3] + Math.cos(th) * rr; o.ty = h.pts[k * 3 + 1] + Math.sin(th) * rr; o.tz = h.pts[k * 3 + 2] + range(-1, 1);
    o.retarget = range(6, 14);
  };
  const spawn = (o, h, camera) => {
    const R = U.avoid.value, k = Math.floor(rng() * h.n), th = rng() * Math.PI * 2, rr = Math.max(R, 2) * range(1.4, 2.4);
    o.x = h.pts[k * 3] + Math.cos(th) * rr; o.y = h.pts[k * 3 + 1] + Math.sin(th) * rr; o.z = h.pts[k * 3 + 2];
    o.vx = o.vy = 0; o.a = 0; o.h = h.id; o.mode = 'swim'; o.rolled = false; o.flee = 0; o.flash = 0;
    o.size = pxAt(range(16, 28), Math.max(camera.position.z - o.z, 4));
    o.col = pickColor();
    aim(o, h, R);
  };
  const seize = (o, h) => {
    const [k] = nearest(h, o.x, o.y, o.z);
    o.s = h.snap(h.ss[k]); o.mode = 'eaten'; o.t = 0; o.told = false;
    o.sx = o.x; o.sy = o.y; o.sz = o.z;
  };

  const step = (o, dt, camera) => {
    const h = o.h >= 0 ? shared.hunters[o.h] : null;
    if (o.mode === 'eaten') {
      if (!h?.active) { o.a -= dt * 2; if (o.a <= 0) { o.mode = 'idle'; o.wait = range(3, 6); } return; }
      o.t += dt;
      h.dangle(o.s, root, tip);
      const t1 = EAT.grab, t2 = t1 + EAT.reel, t3 = t2 + EAT.flare, t4 = t3 + EAT.out;
      o.flash = 0;
      if (o.t < t1) q.set(o.sx, o.sy, o.sz).lerp(tip, ease(o.t / t1));
      else if (o.t < t2) q.copy(tip).lerp(root, ease((o.t - t1) / EAT.reel));
      else q.copy(root);
      if (o.t >= t2 && o.t < t3) {
        o.flash = Math.sin((Math.PI * (o.t - t2)) / EAT.flare);
        if (!o.told) { o.told = true; eats++; shared.catches.push({ id: o.h, s: o.s }); }
      }
      o.a = o.t < t3 ? 1 : Math.max(0, 1 - (o.t - t3) / EAT.out);
      o.x = q.x; o.y = q.y; o.z = q.z;
      if (o.t >= t4) { o.mode = 'idle'; o.wait = range(4, 9); }
      return;
    }
    if (o.mode === 'idle') {
      o.a = 0;
      if ((o.wait -= dt) > 0) return;
      const free = shared.hunters.find((x) => x.active && list.filter((y) => y.mode !== 'idle' && y.h === x.id).length < PREY_PER);
      if (free) spawn(o, free, camera); else o.wait = 1;
      return;
    }
    if (!h?.active) { o.a -= dt * 0.8; if (o.a <= 0) { o.mode = 'idle'; o.wait = range(1, 3); } return; }
    const R = U.avoid.value, [k, d2] = nearest(h, o.x, o.y, o.z), d = Math.sqrt(d2);
    if (d < R) {
      if (!o.rolled) {
        o.rolled = true;
        if (rng() < U.eatChance.value) { seize(o, h); return; }
        o.flee = range(2, 4);
      }
    } else if (d > R * 1.3) o.rolled = false;
    let gx, gy, gz, speed;
    if (o.flee > 0) {
      o.flee -= dt;
      const px = h.pts[k * 3], py = h.pts[k * 3 + 1], l = Math.hypot(o.x - px, o.y - py) || 1;
      gx = o.x + ((o.x - px) / l) * R; gy = o.y + ((o.y - py) / l) * R; gz = o.z;
      speed = 1.6;
      if (o.flee <= 0) aim(o, h, R);
    } else {
      if ((o.retarget -= dt) <= 0 || Math.hypot(o.tx - o.x, o.ty - o.y) < 0.6) aim(o, h, R);
      gx = o.tx; gy = o.ty; gz = o.tz;
      speed = 0.5;
    }
    speed *= U.driftRate.value;
    const dx = gx - o.x, dy = gy - o.y, l = Math.hypot(dx, dy) || 1, ease1 = 1 - Math.exp(-dt * 1.5);
    o.vx += ((dx / l) * speed - o.vx) * ease1;
    o.vy += ((dy / l) * speed - o.vy) * ease1;
    o.x += (o.vx + currentVelocity(o.y, uCycle.value)) * dt;
    o.y += o.vy * dt;
    o.z += (gz - o.z) * (1 - Math.exp(-dt * 0.3));
    o.a += (1 - o.a) * (1 - Math.exp(-dt * 0.7));
  };

  return {
    mesh, lightMesh,
    eats: () => eats,
    state: () => list.map((o) => {
      const h = shared.hunters[o.h];
      return { mode: o.mode, d: o.mode === 'swim' && h?.active ? Math.sqrt(nearest(h, o.x, o.y, o.z)[1]) : null, a: o.a };
    }),
    /* Has one swimmer, or a new one beside the first hunter in view, caught at once */
    eat(camera) {
      let o = list.find((x) => x.mode === 'swim' && shared.hunters[x.h]?.active);
      if (!o) {
        const h = shared.hunters.find((x) => x.active);
        o = list.find((x) => x.mode === 'idle');
        if (!h || !o) return false;
        spawn(o, h, camera);
        o.a = 1;
      }
      seize(o, shared.hunters[o.h]);
      return true;
    },
    update(dt, camera) {
      let live = 0;
      const A = pA.array, B = pB.array;
      for (let i = 0; i < PREY; i++) {
        const o = list[i], k = i * 4;
        step(o, dt, camera);
        const on = o.mode !== 'idle' && o.a > 0.001;
        live += on ? 1 : 0;
        A[k] = o.x; A[k + 1] = o.y; A[k + 2] = o.z; A[k + 3] = on ? o.size * (1 + 1.4 * o.flash) : 0;
        B[k] = o.col[0]; B[k + 1] = o.col[1]; B[k + 2] = o.col[2]; B[k + 3] = on ? o.a * (0.9 + 5 * o.flash) : 0;
        if (on) shared.stirrers.push({ key: `prey${i}`, x: o.x, y: o.y, z: o.z, r: 1.2 });
      }
      if (live > 0) pA.needsUpdate = pB.needsUpdate = true;
      mesh.visible = lightMesh.visible = live > 0;
      return live;
    },
    dispose() { geo.dispose(); base.dispose(); main.dispose(); light.dispose(); },
  };
}

export function create({ seed = 1, quality = 'high', lightBuffer = null, shared = null } = {}) {
  const group = new THREE.Group(), lightGroup = new THREE.Group();
  group.name = 'critters-glows';
  const uniforms = {
    ...residencyUniforms(),
    gain: uniform(1.4), lightGain: uniform(0.3), lightSpread: uniform(6),
    near: uniform(5), far: uniform(160), nearSize: uniform(1.9), farSize: uniform(0.45), falloff: uniform(0.5), blur: uniform(1),
    pulseRate: uniform(1), pulseVar: uniform(0.35), twinkle: uniform(0.3), driftRate: uniform(1), avoid: uniform(8),
    ...Object.fromEntries(HUES.map((k) => [k, uniform(1)])),
    // Read on the CPU; uniforms only so the lab's sliders can bind them
    count: uniform(0.5), eatChance: uniform(0.35),
  };
  const base = new THREE.PlaneGeometry(1, 1);
  const layers = LAYERS.map((L, i) => {
    const band = uniform(new THREE.Vector4(...L.band)), hueA = uniform(new THREE.Vector4()), hueB = uniform(1);
    uniforms[`${L.id}Band`] = band;
    const { rows, ends } = buildLayer(L, (seed + i * 7919) >>> 0);
    const geo = packInstances(base, rows, SLOTS);
    const nodes = layerNodes(L, { ...uniforms, band, hueA, hueB }, shared, residentSalt((seed + i * 7919) >>> 0));
    const mesh = glowMesh(geo, nodes.main, nodes.on), lightMesh = instancedMesh(geo, nodes.light);
    group.add(mesh);
    lightGroup.add(lightMesh);
    return { L, band, hueA, hueB, geo, ends, mesh, lightMesh };
  });
  const prey = shared ? createPrey(shared, uniforms, (seed ^ 0x5bd1e995) >>> 0) : null;
  if (prey) { group.add(prey.mesh); lightGroup.add(prey.lightMesh); }

  let tier = densityOf(quality), count = -1, hueKey = '', live = 0, lastCamera = null;
  const applyDensity = () => { for (const l of layers) setDensity(l.geo, l.ends, tier * count); };
  const api = {
    group, lightGroup, uniforms,
    setDensity(f) { tier = f; applyDensity(); },
    update(dt, camera, frame) {
      lastCamera = camera;
      if (uniforms.count.value !== count) { count = uniforms.count.value; applyDensity(); }
      const knobs = HUES.map((k) => uniforms[k].value), key = knobs.join();
      if (key !== hueKey) {
        hueKey = key;
        for (const l of layers) { const t = hueSteps(l.L.id, knobs); l.hueA.value.set(t[0], t[1], t[2], t[3]); l.hueB.value = t[4]; }
      }
      const all = shared?.showAll.value > 0;
      for (const l of layers) {
        const b = l.band.value;
        const vis = all || inView(frame.depth, frame.viewM * 2, [b.x, b.y, b.z, b.w]);
        l.mesh.visible = l.lightMesh.visible = vis && l.geo.instanceCount > 0;
      }
      live = prey ? prey.update(dt, camera) : 0;
    },
    /* Lab and test hooks: catch one at once, count the catches, read each prey */
    eat: () => (prey && lastCamera ? prey.eat(lastCamera) : false),
    eats: () => prey?.eats() ?? 0,
    prey: () => prey?.state() ?? [],
    stats: () => layers.reduce((n, l) => n + l.geo.instanceCount, 0) + live,
    dispose() {
      for (const l of layers) { l.geo.dispose(); l.mesh.material.dispose(); l.lightMesh.material.dispose(); }
      base.dispose();
      prey?.dispose();
    },
  };
  count = uniforms.count.value;
  applyDensity();
  return api;
}

export { HUES };
