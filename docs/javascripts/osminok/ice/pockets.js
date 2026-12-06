import * as THREE from 'three/webgpu';
import {
  color, vec2, vec3, vec4, float, uv, positionLocal, cameraPosition, cos, sin, max, min, clamp, mix, smoothstep, step,
  length, fract, varying,
} from 'three/tsl';
import {
  mulberry32, instancedQuads, slot, instancedMesh, surgeAt, cycles, wave, fogMix, dither, PERIOD, TAU, SKYLIGHT,
} from '../core/index.js';
import { ICE_DEFAULTS, ICE_PALETTE, iceFogDepth } from './palette.js';
import { skyAt, flashAt, knee } from './storm.js';
import { swellAt } from './sway.js';

// m between ceiling samples when hunting hollows, and how many samples a hollow must out-top on each side
const STEP = 1.5;
const REACH = 2;
// m below the drawn underside, so a pocket never pokes through the ice; paths must track the ice closer than this
const GAP = 0.05;
// The lab's default lobe relief, for the sight and slope tests
const KEEL = 1.15;

/* Hz for a cycle of about `sec` s, rounded to whole turns per clock period so it wraps cleanly */
const hzOf = (sec) => Math.max(1, Math.round(PERIOD / sec)) / PERIOD;

/* Whether the view from the default camera reaches (x, y, z) under the ice, or a nearer keel hides it */
function inSight(ceilingAt, x, y, z) {
  const camY = -ICE_DEFAULTS.camDepth;
  for (let f = 0.3; f < 0.97; f += 0.03) {
    if (ceilingAt(x * f, z * f) * KEEL < camY + (y * KEEL - camY) * f + 0.08) return false;
  }
  return true;
}

/* Hollows of the drawn underside (local high points, away from the open leads) in sight, nearest first */
function findHollows(ceilingAt, leads, viewSpread, want) {
  const zs = [];
  // The default camera first sees the underside about 50 m out
  for (let z = -30; z >= -150; z -= STEP) zs.push(z);
  const halfX = (z) => -z * viewSpread * 0.95 + 6;
  const xMax = halfX(zs[zs.length - 1]);
  const xs = [];
  for (let x = -xMax; x <= xMax; x += STEP) xs.push(x);
  const h = zs.map((z) => xs.map((x) => ceilingAt(x, z)));
  const nearLead = (x, z) => leads.some((l) => Math.hypot(x - l.x, z - l.z) < l.radius * 2.2);
  const found = [];
  for (let j = REACH; j < zs.length - REACH; j++) {
    for (let i = REACH; i < xs.length - REACH; i++) {
      const x = xs[i];
      const z = zs[j];
      if (Math.abs(x) > halfX(z) || nearLead(x, z)) continue;
      const y = h[j][i];
      let top = true;
      let rim = Infinity;
      for (let dj = -REACH; dj <= REACH && top; dj++) {
        for (let di = -REACH; di <= REACH; di++) {
          if (!di && !dj) continue;
          const n = h[j + dj][i + di];
          if (n > y + 1e-4 || (n === y && (dj < 0 || (dj === 0 && di < 0)))) {
            top = false;
            break;
          }
          rim = Math.min(rim, n);
        }
      }
      // A plateau holds no pool; the hollow must dip away by a few cm
      if (top && y - rim > 0.04 && inSight(ceilingAt, x, y, z)) found.push({ x, z, y });
    }
  }
  const picked = [];
  for (const c of found.sort((a, b) => b.z - a.z)) {
    if (picked.every((p) => Math.hypot(p.x - c.x, p.z - c.z) > 8)) picked.push(c);
    if (picked.length >= want) break;
  }
  return picked;
}

// Heights the shader reads along each run, evenly spaced from start to end
const POINTS = 8;

/* A straight run along the drawn underside: its POINTS heights, the lowest point on it, and how far the line the
   shader draws through those heights strays from the ice */
function survey(ceilingAt, ax, az, bx, bz) {
  const at = (f) => ceilingAt(ax + (bx - ax) * f, az + (bz - az) * f);
  const hs = Array.from({ length: POINTS }, (_, k) => at(k / (POINTS - 1)));
  let lowest = Infinity;
  let err = 0;
  for (let k = 0; k <= 60; k++) {
    const f = k / 60;
    const y = at(f);
    const sp = Math.min(f * (POINTS - 1), POINTS - 1.001);
    const i = Math.floor(sp);
    lowest = Math.min(lowest, y);
    err = Math.max(err, Math.abs(y - (hs[i] + (hs[i + 1] - hs[i]) * (sp - i))) * KEEL);
  }
  return { hs, lowest, err };
}

/* Loose gas under the ice: pockets crawl up-slope to the high points, pool, and merge, and the surge knocks them back */
export function createPockets({ surfaces, uniforms, seed = ICE_DEFAULTS.seed, quality = 'desktop', leads, viewSpread = ICE_DEFAULTS.viewSpread }) {
  const rng = mulberry32((seed ^ 0x6A5B0BB1) >>> 0);
  const ceilingAt = surfaces.ceilingAt;
  const hollows = findHollows(ceilingAt, leads, viewSpread, quality === 'phone' ? 10 : 18);
  const pockets = [];
  // kind: 0 pooled, 1 crawling up to merge, 2 escaping to a higher hollow
  const add = (ax, az, bx, bz, hs, kind, r, cycleSec = 40) => {
    const p = { ax, az, bx, bz, hs, kind, r, hz: hzOf(cycleSec), phase: rng(), feedHz: 0, feedPhase: 0 };
    pockets.push(p);
    return p;
  };
  // A run gas can climb: never below its start, and close enough to the ice for the shader's four-point line
  const climbable = (ax, az, bx, bz) => {
    const s = survey(ceilingAt, ax, az, bx, bz);
    return s.lowest >= s.hs[0] - 0.03 && s.err < GAP * 0.8 ? s : null;
  };
  const still = (x, z) => Array(POINTS).fill(ceilingAt(x, z));
  for (const hl of hollows) {
    const main = add(hl.x, hl.z, hl.x, hl.z, still(hl.x, hl.z), 0, 1.2 + 1.6 * rng());
    for (let k = 1 + Math.floor(rng() * 3); k > 0; k--) {
      const a = rng() * TAU;
      const d = 2 + 2.4 * rng();
      const x = hl.x + Math.cos(a) * d;
      const z = hl.z + Math.sin(a) * d * 0.8;
      add(x, z, x, z, still(x, z), 0, 0.35 + 0.6 * rng());
    }
    // Crawlers start down-slope on runs they can climb all the way; the first feeds the pooled pocket's gulp
    let fed = false;
    for (let k = 2 + Math.floor(rng() * 2), tries = 0; k > 0 && tries < 12; tries++) {
      const a = rng() * TAU;
      const d = 3 + 5 * rng();
      const sx = hl.x + Math.cos(a) * d;
      const sz = hl.z + Math.sin(a) * d;
      const s = climbable(sx, sz, hl.x, hl.z);
      if (!s) continue;
      const c = add(sx, sz, hl.x, hl.z, s.hs, 1, 0.4 + 0.5 * rng(), 18 + 26 * rng());
      if (!fed) {
        main.feedHz = c.hz;
        main.feedPhase = c.phase;
        fed = true;
      }
      k--;
    }
  }
  for (const hl of hollows) {
    if (rng() > 0.75) continue;
    // Hollows part at a lower saddle; the surge can knock gas over a shallow one, and it rises from there
    const next = hollows.filter((o) => o !== hl && o.y >= hl.y - 0.1 && Math.hypot(o.x - hl.x, o.z - hl.z) < 25)
      .map((o) => ({ o, s: survey(ceilingAt, hl.x, hl.z, o.x, o.z) }))
      .filter(({ o, s }) => s.lowest > Math.min(hl.y, o.y) - 0.6 && s.err < GAP * 0.8);
    if (!next.length) continue;
    const { o, s } = next[Math.floor(rng() * next.length)];
    add(hl.x, hl.z, o.x, o.z, s.hs, 2, 0.5 + 0.5 * rng(), 35 + 40 * rng());
  }

  // aA = path (ax, az, bx, bz) m; aB, aE = the run's unscaled ceiling heights (POINTS)
  // aC = (radius m, kind, cycle Hz, phase); aD = (feeder Hz, feeder phase, heading, seed)
  const geo = instancedQuads(Math.max(1, pockets.length), ['aA', 'aB', 'aE', 'aC', 'aD'], (r, row, i) => {
    const p = pockets[i] ?? { ax: 0, az: 0, bx: 0, bz: 0, hs: Array(POINTS).fill(0), r: 0, kind: 0, hz: 0, phase: 0, feedHz: 0, feedPhase: 0 };
    row[0] = [p.ax, p.az, p.bx, p.bz];
    row[1] = p.hs.slice(0, 4);
    row[2] = p.hs.slice(4, 8);
    row[3] = [p.r, p.kind, p.hz, p.phase];
    row[4] = [p.feedHz, p.feedPhase, r() * TAU, r()];
  }, (seed ^ 0x0B0BB1E5) >>> 0);
  const aA = slot('aA');
  const hs = [...['x', 'y', 'z', 'w'].map((k) => slot('aB')[k]), ...['x', 'y', 'z', 'w'].map((k) => slot('aE')[k])];
  const aC = slot('aC');
  const aD = slot('aD');
  const kind = aC.y;
  const pathLen = max(length(vec2(aA.z.sub(aA.x), aA.w.sub(aA.y))), 0.5);

  // Crawlers climb over 0–0.75 of their cycle and merge by 0.85; escapers wait, slide over 0.1–0.6, merge by 0.72
  const phase = fract(cycles(aC.z).add(aC.w));
  const moving = step(0.5, kind);
  const isEscape = step(1.5, kind);
  const climb = mix(smoothstep(0.0, 0.75, phase), smoothstep(0.1, 0.6, phase), isEscape);
  const merge = mix(smoothstep(0.75, 0.85, phase), smoothstep(0.6, 0.72, phase), isEscape);
  const life = mix(float(1), smoothstep(0.0, 0.06, phase).mul(merge.oneMinus()), moving);
  const feed = fract(cycles(aD.x).add(aD.y));
  const gulp = smoothstep(0.75, 0.85, feed).mul(smoothstep(0.85, 0.99, feed).oneMinus()).mul(step(0.0001, aD.x)).mul(0.22).add(1);

  // Piecewise-linear through the run's heights, with no branches
  const yAt = (s) => {
    const sp = s.mul(POINTS - 1);
    let h = hs[0];
    for (let k = 1; k < POINTS; k++) h = h.add(hs[k].sub(hs[k - 1]).mul(clamp(sp.sub(k - 1), 0, 1)));
    // Path error grows with the relief, so the gap grows with it too and the survey's margin holds at any scale
    return h.mul(uniforms.keelScale).sub(max(uniforms.keelScale.div(KEEL), 1).mul(GAP));
  };
  // The surge's push along the run and the swell's lift knock a crawler back down-slope before the climb resumes
  const y0 = yAt(climb);
  const dirX = aA.z.sub(aA.x).div(pathLen);
  const knock = surgeAt(y0).mul(dirX).sub(swellAt(y0).abs().mul(0.8)).mul(0.7).div(pathLen);
  const s = clamp(climb.add(knock.mul(merge.oneMinus())), 0, 1).mul(moving);
  const y = yAt(s);
  // Held in a hollow a pocket only sways; one on the move rides the surge's share across the slope
  const slide = mix(float(0.12), float(0.3), moving).mul(dirX.abs().oneMinus().mul(moving).add(moving.oneMinus()));
  const shiverX = wave(2.3, aD.w).mul(0.03).add(wave(1.3, aD.w.add(0.31)).mul(0.02));
  const shiverZ = wave(1.7, aD.w.add(0.57)).mul(0.025);
  const center = vec3(
    mix(aA.x, aA.z, s).add(surgeAt(y).mul(slide)).add(shiverX),
    y,
    mix(aA.y, aA.w, s).add(shiverZ),
  );
  const radius = aC.x.mul(life).mul(gulp).mul(wave(0.7, aD.w).mul(0.06).add(1));
  // The quad runs −0.5–0.5
  const stretch = wave(1.1, aD.w.add(0.21)).mul(0.12);
  const head = aD.z.add(wave(0.23, aD.w).mul(0.4));
  const lx = positionLocal.x.mul(radius).mul(stretch.add(1).mul(2));
  const lz = positionLocal.y.mul(radius).mul(stretch.oneMinus().mul(1.6));
  const pos = center.add(vec3(lx.mul(cos(head)).sub(lz.mul(sin(head))), 0, lx.mul(sin(head)).add(lz.mul(cos(head)))));

  const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide });
  mat.positionNode = pos;

  // Irregular outline from cos 3θ and sin 5θ
  const p = uv().sub(0.5).mul(2);
  const r = max(length(p), 0.0001);
  const c = p.x.div(r);
  const sn = p.y.div(r);
  const wob = varying(wave(0.9, aD.w.add(0.13)));
  const lobes = c.mul(c).mul(4).sub(3).mul(c).mul(wob.mul(0.06).add(0.12))
    .add(sn.mul(sn).mul(16).sub(20).mul(sn.mul(sn)).add(5).mul(sn).mul(wob.mul(-0.05).add(0.07)));
  const edge = lobes.add(0.84);
  const cover = smoothstep(edge.sub(0.06), edge, r).oneMinus();
  // Total internal reflection: a bright flat face with a darker meniscus at its edge
  const rimDark = smoothstep(edge.mul(0.72), edge.mul(0.95), r);
  const band = smoothstep(0.0, 0.5, p.y.add(p.x.mul(0.4)).add(wob.mul(0.25)).abs()).oneMinus().mul(0.35);
  const g1 = vec2(wob.mul(0.25).sub(0.3), wave(0.8, aD.w.add(0.4)).mul(0.25).sub(0.2));
  const g2 = vec2(wave(0.6, aD.w.add(0.7)).mul(0.3).add(0.25), wob.mul(-0.2).add(0.15));
  const twinkle = (hz) => max(wave(hz, aD.w.mul(7.3)), 0).mul(max(wave(hz * 1.7, aD.w.mul(3.1)), 0));
  const glint = smoothstep(0.0, 0.14, length(p.sub(g1))).oneMinus().mul(twinkle(1.9))
    .add(smoothstep(0.0, 0.1, length(p.sub(g2))).oneMinus().mul(twinkle(2.6)));

  const dist = length(cameraPosition.sub(center));
  const sky = varying(skyAt(center.x));
  const flash = varying(flashAt(center.x));
  const silver = color(ICE_PALETTE.brinicleBright);
  const face = silver.mul(sky.mul(0.8).add(0.95)).mul(band.add(0.85)).mul(rimDark.mul(0.55).oneMinus());
  const sparkle = silver.mul(1.2).add(SKYLIGHT.flashColor.mul(flash.mul(2))).mul(glint);
  const col = face.add(sparkle).mul(uniforms.gasPockets);
  const alpha = cover.mul(min(uniforms.gasPockets, 1)).mul(0.95);
  mat.colorNode = vec4(fogMix(knee(col), dist, iceFogDepth()).add(dither()), alpha);

  const mesh = instancedMesh(geo, mat);
  mesh.name = 'ice-gas-pockets';
  mesh.renderOrder = 6;
  mesh.visible = pockets.length > 0;

  return {
    mesh,
    // Pockets of each kind, for lab checks
    counts: [0, 1, 2].map((k) => pockets.filter((q) => q.kind === k).length),
    dispose() {
      geo.dispose();
      mat.dispose();
    },
  };
}
