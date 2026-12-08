import * as THREE from 'three/webgpu';
import {
  abs, atan, dot, exp, float, floor, fract, fwidth, length, max, mix, positionLocal, positionWorld, pow, screenCoordinate, sin, smoothstep, step, uniform, uv, vec2, vec3, vec4,
} from 'three/tsl';
import { WATER, PERIOD, uCycle, hash21, cycles, TAU, spriteMaterial, mulberry32 } from '../core/index.js';
import { pxAt, quadUV, disc, noise1, varyJS, rangeOf, glowMesh, clearOfMurk } from './common.js';
import { TUNING } from './tuning.js';

const BAND = [3500, 11000], DEEP = [9000, 11000];
const LURE = [170 / 255, 190 / 255, 210 / 255];
const X0 = -1.6, X1 = 1.1, Y0 = -1.2, Y1 = 1.2; // body quad in half-body units: tail behind, jaw ahead
const BODY_HZ = 0.05;
const CLEAR = 6; // m kept between the body and any hunter in depth

/* atan2 is undefined at (0, 0) in WGSL and GLSL; a signed nudge keeps x off zero */
const safeAtan = (y, x) => atan(y, x.add(step(0, x).mul(2e-5).sub(1e-5)));

/* CPU twins of the kit's waterAt() and haze(), for values that are constant across a mesh */
function waterAtCPU(depth, out) {
  if (depth < 0) { const c = WATER.sky.value; return out.set(c.r, c.g, c.b); }
  const s = WATER.surface.value, a = WATER.absorb.value, f = WATER.floor.value, [b0, b1] = WATER.black.value.toArray();
  const t = Math.min(1, Math.max(0, (depth - b0) / Math.max(b1 - b0, 1))), k = 1 - t * t * (3 - 2 * t);
  return out.set(s.r * Math.exp(-depth * a.x) + f.x, s.g * Math.exp(-depth * a.y) + f.y, s.b * Math.exp(-depth * a.z) + f.z).multiplyScalar(k);
}
const hazeCPU = (dist, out) => { const h = WATER.haze.value; return out.set(Math.exp(-h.x * dist), Math.exp(-h.y * dist), Math.exp(-h.z * dist)); };

const depthAlpha = (d, [a, b]) => {
  const ramp = (b - a) * 0.1;
  return d < a || d > b ? 0 : Math.min(1, (d - a) / ramp, (b - d) / ramp);
};

const mouthAt = (x) => x.sub(0.3).mul(-0.25).sub(0.05);
const gapeAt = (x) => smoothstep(0.3, 0.9, x).mul(0.09);
/* Body-local x span of the tooth rows; the lip wobble never reaches back past 0.9 */
const TEETH_X = [0.4, 0.86];
/* Pixel widths come from x and y, not the distance: k jumps at cell edges, and its derivative would draw seams */
const cover = (d, aa) => d.div(aa.max(1e-6)).mul(-1).add(0.5).clamp(0, 1);

/* Shape reads only body-local x, y and the per-maw seed, never light or time */
function jaw(x, y, seed, n, side, shift) {
  const w = (TEETH_X[1] - TEETH_X[0]) / n;
  const k0 = floor(x.sub(TEETH_X[0]).div(w).sub(shift));
  const lip = mouthAt(x).add(gapeAt(x).mul(side));
  const fx = fwidth(x), fy = fwidth(y);
  let cov = float(0), glint = float(0), shade = float(0);
  // A fang reaches at most 1.1 cells from its cell's center (jitter, curl, and width), so three cells cover every pixel
  for (const dk of [-1, 0, 1]) {
    const k = k0.add(dk);
    const h = hash21(vec2(k.add(side > 0 ? 4 : 54), seed));
    const h2 = fract(h.mul(7.13)), h3 = fract(h.mul(13.7)), h4 = fract(h.mul(29.3));
    const valid = step(0, k).mul(step(k, n - 1));
    const xc = k.add(0.5 + shift).add(h4.sub(0.5).mul(0.3)).mul(w).add(TEETH_X[0]);
    const len = gapeAt(xc).mul(mix(0.9, 2.3, h.mul(h))).mul(step(0.75, h2).mul(0.25).add(1));
    const halfW = h3.mul(0.07 * w).add(0.1 * w);
    const v = lip.sub(y).mul(side).div(len.max(1e-4));
    // Most fangs curl back toward the throat (−x); a few splay forward
    const u = x.sub(xc).add(mix(-0.8, 2.2, h2).mul(0.35 * w).mul(v.mul(v)));
    const taper = halfW.mul(pow(max(v.oneMinus(), 0), 1.5));
    const c = cover(abs(u).sub(taper), fx).mul(cover(v.negate(), fy.div(len.max(1e-4)))).mul(cover(v.sub(1).mul(len), fy)).mul(valid);
    const edge = taper.sub(u);
    const g = edge.div(fx.max(1e-6).mul(1.8)).oneMinus().clamp(0, 1).mul(step(0, u)).mul(smoothstep(0.08, 0.3, v));
    cov = max(cov, c);
    glint = max(glint, g.mul(c).mul(mix(0.5, 1, v)));
    shade = max(shade, c.mul(mix(0.5, 1, v)));
  }
  return { cov, glint, shade };
}

function bodyMaterial(U, lightBuffer) {
  const x = mix(X0, X1, uv().x), y = mix(Y0, Y1, uv().y);
  const phase = U.bodyPhase;
  const ang = safeAtan(y, x);
  const wob = sin(ang.mul(3).add(phase)).mul(0.06).add(sin(ang.mul(5).sub(phase.mul(2))).mul(0.04)).add(1);
  const r = length(vec2(x, y));
  const body = step(r, wob);
  const s = x.negate().sub(0.8).div(0.8);
  const flick = sin(phase.mul(3)).mul(0.1).mul(max(s, 0));
  const tailH = mix(0.5, 0.12, smoothstep(0, 0.6, s)).add(smoothstep(0.6, 1, s).mul(0.45));
  const tail = step(abs(y.sub(flick)), tailH).mul(step(0, s)).mul(step(s, 1));

  const inMouth = step(abs(y.sub(mouthAt(x))), gapeAt(x)).mul(step(x, wob));
  const top = jaw(x, y, U.toothSeed, 9, 1, 0), bottom = jaw(x, y, U.toothSeed, 8, -1, 0.5);
  const teeth = max(top.cov, bottom.cov), glint = max(top.glint, bottom.glint), shade = max(top.shade, bottom.shade);
  const shape = max(max(body, tail), teeth);
  const light = lightBuffer ? lightBuffer.lightAt() : vec3(0, 0, 0);
  // Darker than the water around it, so it reads only where it hides something brighter
  const skin = U.water.mul(U.skin).add(light.mul(U.sheen));
  // The lure lights its teeth directly, as a point light; the light buffer adds everyone else's glow
  const toLure = positionWorld.xy.sub(U.p3.xy).div(U.reach);
  const lureLit = vec3(...LURE).mul(U.lureAlpha).mul(U.lureTooth).div(dot(toLure, toLure).add(1));
  const bone = vec3(0.85, 0.82, 0.74).mul(light.mul(U.toothLight).add(lureLit).add(U.toothBase)).mul(shade.max(1e-3).div(teeth.max(1e-3)));
  const shine = vec3(...LURE).mul(lureLit.mul(0.6).add(U.toothBase)).mul(glint).mul(U.glint);
  const base = mix(mix(skin, vec3(0, 0, 0), inMouth), bone, teeth).add(shine);
  const rim = smoothstep(wob.sub(0.015), wob, r).mul(body).mul(step(0.4, x)).mul(U.rim).mul(U.alpha);
  const color = base.mul(U.haze).add(U.fog).add(vec3(...LURE).mul(U.haze).mul(rim));

  const material = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide });
  material.colorNode = color;
  // Opaque and depth-writing, so glows behind it fail the depth test; a stipple fades it in without blending
  material.opacityNode = shape.mul(U.alpha).greaterThan(hash21(floor(screenCoordinate.xy))).select(1, 0);
  material.alphaTest = 0.5;
  return material;
}

function stalkMaterial(U) {
  const u = uv().x;
  const k = u.oneMinus();
  const b = U.p0.mul(k.mul(k).mul(k)).add(U.p1.mul(k.mul(k).mul(u).mul(3))).add(U.p2.mul(k.mul(u).mul(u).mul(3))).add(U.p3.mul(u.mul(u).mul(u)));
  const d = U.p1.sub(U.p0).mul(k.mul(k).mul(3)).add(U.p2.sub(U.p1).mul(k.mul(u).mul(6))).add(U.p3.sub(U.p2).mul(u.mul(u).mul(3)));
  const nr = vec2(d.y.negate(), d.x), nl = nr.length();
  const n = nl.greaterThan(1e-6).select(nr.div(nl.max(1e-6)), vec2(0, 1));
  const pos = b.add(vec3(n.mul(positionLocal.y.mul(U.stalkW)), 0));
  const v = uv().y.mul(2).sub(1);
  return spriteMaterial(pos, vec4(vec3(...LURE).mul(U.haze).mul(exp(v.mul(v).mul(-4))).mul(U.alpha.mul(0.12)).mul(U.gain), 1));
}

function lureMaterials(U) {
  const q = quadUV().mul(vec2(4, 3));
  const e = (rx, ry) => length(q.div(vec2(rx, ry)));
  const halo = smoothstep(0.6, 1, e(4, 3)).oneMinus().mul(0.06);
  const mid = smoothstep(0.7, 1, e(2.2, 1.8)).oneMinus().mul(0.15);
  const ang = safeAtan(q.y, q.x), phase = fract(cycles(0.25)).mul(TAU);
  const wob = sin(ang.mul(3).add(phase)).mul(0.22).add(sin(ang.mul(2).sub(phase)).mul(0.12)).add(1);
  const rc = length(q.sub(vec2(0, 0.2)));
  const core = step(e(1, 1), wob);
  const coreCol = mix(mix(vec3(230 / 255, 240 / 255, 250 / 255), vec3(...LURE).mul(0.7), smoothstep(0, 0.5, rc)), vec3(...LURE).mul(0.2), smoothstep(0.5, 1, rc));
  const col = vec3(...LURE).mul(halo.add(mid)).add(coreCol.mul(core)).mul(U.haze).mul(U.lureAlpha).mul(U.gain);
  const size = vec2(U.lureW.mul(8), U.lureH.mul(6));
  const main = spriteMaterial(U.p3.add(vec3(positionLocal.xy.mul(size), 0)), vec4(col, 1));
  const light = spriteMaterial(U.p3.add(vec3(positionLocal.xy.mul(size.x.mul(U.lightSpread)), 0)), vec4(vec3(...LURE).mul(disc(3)).mul(U.haze).mul(U.lureAlpha).mul(U.lightGain), 1));
  return { main, light };
}

/* Knobs the materials read per maw, so each one can take a separate share of a range; size and speed vary on the CPU only */
const SHADED = ['skin', 'sheen', 'rim', 'glint', 'gain', 'lureTooth'];
const VARIED = [...SHADED, 'size', 'speed'];
const STAGE_MAX = 7;

export function create({ seed = 1, lightBuffer = null, shared = null } = {}) {
  const group = new THREE.Group(), lightGroup = new THREE.Group();
  group.name = 'critters-darkmaws';
  const rng = mulberry32(seed);
  const T = TUNING.darkmaws;
  const uniforms = Object.fromEntries(Object.entries(T.knobs).map(([k, v]) => [k, uniform(v)]));
  for (const k of VARIED) rangeOf(uniforms, k);
  for (const [k, [lo, hi]] of Object.entries(T.ranges)) rangeOf(uniforms, k).value.set(lo, hi, 1);
  const U = uniforms;
  const quad = new THREE.PlaneGeometry(1, 1), strip = new THREE.PlaneGeometry(1, 1, 24, 1);

  /* Per-maw state, resolved shaded knobs, and four meshes; the materials read these over the knob uniforms */
  const makeUnit = () => {
    const v3 = () => uniform(new THREE.Vector3());
    const R = {
      alpha: uniform(0), lureAlpha: uniform(0), lureW: uniform(1), lureH: uniform(1), dist: uniform(70), depth: uniform(5000), stalkW: uniform(0.2),
      reach: uniform(10), toothSeed: uniform(0), p0: v3(), p1: v3(), p2: v3(), p3: v3(), bodyPhase: uniform(0), water: v3(), haze: v3(), fog: v3(),
      ...Object.fromEntries(SHADED.map((k) => [k, uniform(U[k].value)])),
    };
    const M = { ...U, ...R };
    const body = new THREE.Mesh(quad, bodyMaterial(M, lightBuffer));
    const stalk = glowMesh(strip, stalkMaterial(M));
    stalk.material.side = THREE.DoubleSide;
    stalk.material.forceSinglePass = true;
    const lure = lureMaterials(M);
    const lureMesh = glowMesh(quad, lure.main), lureLight = new THREE.Mesh(quad, lure.light);
    const meshes = [body, stalk, lureMesh, lureLight];
    for (const m of meshes) m.frustumCulled = false;
    group.add(body, stalk, lureMesh);
    lightGroup.add(lureLight);
    return { R, body, meshes, show(on) { for (const m of meshes) m.visible = on; } };
  };
  const units = [makeUnit()];

  let maw = null, check = 2, time = 0, summoned = false, centered = false, forceDeep = null;
  let staged = [], stageRing = { dist: 90, dir: 1 };
  /* Distance span (m) of the hunters in view, which the flat, depth-writing body must never cut through */
  const span = (camera) => {
    let lo = Infinity, hi = -Infinity;
    for (const h of shared?.hunters ?? []) {
      if (!h.active) continue;
      for (let k = 0; k < h.n; k++) { const D = camera.position.z - h.pts[k * 3 + 2]; lo = Math.min(lo, D); hi = Math.max(hi, D); }
    }
    return lo <= hi ? [lo - CLEAR, hi + CLEAR] : null;
  };
  /* Moves the body in depth about the camera without changing its size or place on screen */
  const rescale = (m, dist, camera) => {
    const f = dist / m.dist, c = camera.position;
    m.bw *= f; m.bh *= f; m.stalk *= f; m.vx *= f;
    m.x = c.x + (m.x - c.x) * f; m.y0 = c.y + (m.y0 - c.y) * f;
    m.dist = dist;
  };
  const steer = (m, dt, camera) => {
    const S = span(camera);
    const side = (d) => (d <= S[0] ? -1 : d >= S[1] ? 1 : 0);
    let to;
    if (S && side(m.dist) === 0) to = S[0] >= 20 && m.dist - S[0] < S[1] - m.dist ? clearOfMurk(S[0], -1) : clearOfMurk(S[1], 1);
    else if (!S || side(m.base) === side(m.dist)) to = m.dist + (m.base - m.dist) * (1 - Math.exp(-dt * 0.5));
    // Held short of its base by a hunter, so it parks here: never on a murk slab, and never toward the hunters
    else to = clearOfMurk(m.dist, m.dist <= S[0] ? -1 : 1);
    if (Math.abs(to - m.dist) > 1e-3) rescale(m, to, camera);
  };

  /* Draws the shape and size a pass would give; r is the patrol rng or a stage rng */
  const makeMaw = (r, camera, deep, dir) => {
    const rr = (a, b) => a + (b - a) * r();
    const tanHalf = Math.tan((camera.fov * Math.PI) / 360), dist = deep ? clearOfMurk(110, 1) : clearOfMurk(70);
    const bwPx = deep ? rr(1400, 2400) : rr(700, 1200);
    dir ??= r() < 0.5 || deep ? 1 : -1;
    const bw = pxAt(bwPx, dist), stalkLen = bw * rr(0.5, 0.9), halfView = tanHalf * dist * camera.aspect;
    return {
      dist, dir, bw, bh: bw * rr(0.5, 0.6), stalk: stalkLen, aspect: rr(1.4, 1.8), seed: Math.floor(r() * 1000),
      x: camera.position.x - dir * (halfView + bw * 0.8 + stalkLen), y0: camera.position.y + rr(-0.35, 0.35) * tanHalf * dist * 2,
      vx: dir * pxAt(deep ? rr(30, 60) : rr(10, 30), dist), bob: r() * 100, alpha: 0, band: deep ? DEEP : BAND, base: dist,
    };
  };
  const spawn = (camera, deep) => { maw = makeMaw(rng, camera, deep); };

  /* m.seed is the id each knob's range hashes */
  const place = (unit, m, y, camera, key) => {
    const R = unit.R, f = m.dir, at = (k) => varyJS(U, k, m.seed);
    const s = at('size'), P = (px) => pxAt(px, m.pxDist ?? m.dist) * s;
    const bw = m.bw * s, bh = m.bh * s, stalkLen = m.stalk * s;
    unit.body.position.set(m.x + f * (bw / 2) * ((X0 + X1) / 2), y + (bh / 2) * ((Y0 + Y1) / 2), camera.position.z - m.dist);
    unit.body.scale.set(f * (bw / 2) * (X1 - X0), (bh / 2) * (Y1 - Y0), 1);
    const z = camera.position.z - m.dist + 0.05;
    const sway = noise1(time * 0.6, m.seed + 100) * P(18), wobY = noise1(time * 0.4, m.seed + 120) * P(12);
    const bx = m.x + f * bw * 0.4, by = y + bh * 0.1;
    const midX = bx + f * stalkLen * 0.5 + sway * 0.3, midY = by + stalkLen * 0.15;
    const lx = midX + f * stalkLen * 0.1 + sway + noise1(time * 4, m.seed + 200) * P(8);
    const ly = midY - stalkLen * 0.55 - wobY - noise1(time * 3.5, m.seed + 250) * P(6);
    R.p0.value.set(bx, by, z);
    R.p1.value.set(bx + f * stalkLen * 0.3, by + stalkLen * 0.2, z);
    R.p2.value.set(midX, midY, z);
    R.p3.value.set(lx, ly, z + 0.05);
    const v = Math.abs(m.vx * at('speed'));
    shared?.stirrers.push({ key: `maw${key}`, x: m.x + f * bw * 0.3, y, z: z - 0.05, r: P(40), v }, { key: `lure${key}`, x: lx, y: ly, z, r: P(30), v });
    const pulse = (noise1(time * 2.5, m.seed + 7) + 1) * 0.5;
    // A stipple threshold short of 1 leaves holes that crawl over a moving body
    R.alpha.value = m.alpha > 0.99 ? 1 : m.alpha;
    R.toothSeed.value = m.seed;
    R.lureAlpha.value = m.alpha * (0.4 + pulse * 0.6);
    R.lureW.value = P(10 + pulse * 8);
    R.lureH.value = R.lureW.value * m.aspect;
    R.stalkW.value = P(2);
    R.dist.value = m.dist;
    R.reach.value = bw * 0.35 * U.reachScale.value;
    R.depth.value = -y;
    R.bodyPhase.value = ((uCycle.value * Math.round(BODY_HZ * PERIOD)) % 1) * Math.PI * 2;
    for (const k of SHADED) R[k].value = at(k);
    const water = waterAtCPU(-y, R.water.value), hz = hazeCPU(m.dist, R.haze.value);
    R.fog.value.set(water.x * (1 - hz.x), water.y * (1 - hz.y), water.z * (1 - hz.z));
  };
  const showOnly = (n) => {
    units.forEach((u, i) => u.show(i < n));
    group.visible = lightGroup.visible = n > 0;
  };

  const api = {
    group, lightGroup, uniforms,
    stageInfo: { dist: 160, distRange: [30, 600], turntable: false, maxCount: STAGE_MAX },
    /* mode 'off' | 'single' | 'handful'; dist m; yaw in degrees picks the facing (cos ≥ 0 faces right); pitch is ignored */
    stage({ mode = 'off', count = 5, dist = 160, yaw = 0, seed = 1 } = {}) {
      if (mode === 'off') { staged = []; return; }
      const n = mode === 'single' ? 1 : Math.min(Math.max(Math.round(count), 1), STAGE_MAX);
      while (units.length < n) units.push(makeUnit());
      maw = null;
      const dir = Math.cos(THREE.MathUtils.degToRad(yaw)) >= 0 ? 1 : -1;
      stageRing = { dist, dir };
      // A separate rng per slot, so the patrol's rolls never shift
      const cam = { position: new THREE.Vector3(), fov: 50, aspect: 1 };
      staged = Array.from({ length: n }, (_, k) => {
        const r = mulberry32((Math.imul(seed >>> 0, 0x9E3779B1) + k * 0x85EBCA6B) >>> 0);
        const m = makeMaw(r, cam, r() < 0.3, dir);
        m.seed = Math.floor(r() * 1e6);
        // World size it would have at 70 m, so a deep one shows as much bigger on screen as it does in the dive
        const f = 70 / m.base;
        m.bw *= f; m.bh *= f; m.stalk *= f; m.vx *= f;
        m.pxDist = 70;
        return { m, k };
      });
    },
    setDensity() {},
    /* Starts a pass on the next update, from off screen or (for tuning) in view */
    summon(inView = false, deep = null) { summoned = true; centered = inView; forceDeep = deep; },
    peek() { api.summon(true); },
    /* At most one at a time, rolled every 5 s while the view is inside its band */
    update(dt, camera, frame) {
      time += dt;
      if (staged.length) {
        const n = staged.length, c = camera.position, tanHalf = Math.tan((camera.fov * Math.PI) / 360);
        let prev = -Infinity;
        for (const { m, k } of staged) {
          const ang = (k / n) * Math.PI * 2 + Math.PI / 2;
          // Each card a little farther than the last, since the bodies write depth, and none on a murk slab
          m.dist = prev = clearOfMurk(Math.max(stageRing.dist + k * 2, prev + 2), 1);
          const halfH = tanHalf * m.dist * (n > 1 ? 1 : 0);
          m.dir = stageRing.dir;
          m.alpha = 1;
          m.y0 = c.y + Math.sin(ang) * halfH * 0.45;
          // The body runs about 0.8 widths back of x and the lure about 0.85 ahead, so x is the animal's middle
          m.x = c.x + Math.cos(ang) * halfH * camera.aspect * 0.55;
          place(units[k], m, m.y0 + Math.sin(time * 0.3 + m.bob) * pxAt(50, m.pxDist) * varyJS(U, 'size', m.seed), camera, k + 1);
        }
        showOnly(n);
        return;
      }
      check -= dt;
      const all = shared?.showAll.value > 0;
      if (check <= 0 || summoned) {
        check = 5;
        const roll = summoned || rng() < U.chance.value;
        if (summoned) maw = null;
        summoned = false;
        if (!maw && (all || depthAlpha(frame.depth, BAND) > 0) && roll) spawn(camera, forceDeep ?? (depthAlpha(frame.depth, DEEP) > 0 && rng() < 0.4));
        if (maw && centered) { maw.x = camera.position.x - maw.dir * maw.bw * 0.3; maw.alpha = 1; }
        centered = false;
        forceDeep = null;
      }
      showOnly(maw ? 1 : 0);
      if (!maw) return;
      const m = maw, f = m.dir, s = varyJS(U, 'size', m.seed);
      steer(m, dt, camera);
      const target = all ? 1 : depthAlpha(frame.depth, m.band);
      m.alpha += (target - m.alpha) * (1 - Math.exp(-dt * 1.2));
      m.x += m.vx * varyJS(U, 'speed', m.seed) * dt;
      const y = m.y0 + Math.sin(time * 0.3 + m.bob) * pxAt(50, m.dist) * s;
      const halfView = Math.tan((camera.fov * Math.PI) / 360) * m.dist * camera.aspect;
      const past = (m.x - camera.position.x) * f > halfView + m.bw * s * 1.2 + m.stalk * s;
      if (past || (target === 0 && m.alpha < 0.01) || Math.abs(y - camera.position.y) > frame.viewM * 3) { maw = null; showOnly(0); return; }
      place(units[0], m, y, camera, '');
    },
    stats: () => (staged.length || (maw ? 1 : 0)),
    dispose() {
      quad.dispose(); strip.dispose();
      for (const u of units) for (const m of u.meshes) m.material.dispose();
    },
  };
  showOnly(0);
  return api;
}
