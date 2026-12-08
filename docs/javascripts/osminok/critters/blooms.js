import * as THREE from 'three/webgpu';
import {
  Fn, If, Loop, atan, cameraPosition, cos, dot, exp, float, floor, fract, length, mix, positionLocal, positionWorld, sin, smoothstep, sqrt, step, uniform,
  uniformArray, varying, vec2, vec3, vec4,
} from 'three/tsl';
import { haze, slot, wave, frustumDist, spriteMaterial, instancedMesh, hash33, tileNoise, churnAt, laps, uTextDist, PX_PER_M, TAU } from '../core/index.js';
import { PALETTES, pxAt, rngKit, lane, bandFade, quadUV, disc, packInstances, setDensity, inView, faded, paleWithDepth, densityOf, glowMesh, rot2, residencyUniforms, residentCell, residentPitch, residentSalt } from './common.js';

const TIERS = [
  { band: [200, 1200], blooms: 5, size: [80, 140], lobes: [6, 9], pal: 'shallow', speed: [10, 25], drift: 0.5 },
  { band: [800, 4500], blooms: 5, size: [120, 200], lobes: [7, 10], pal: 'twilight', speed: [8, 18], drift: 0.35 },
  { band: [3500, 11000], blooms: 5, size: [150, 260], lobes: [8, 12], pal: 'abyss', speed: [5, 12], drift: 0.25 },
];
const SLOTS = ['aA', 'aB', 'aC', 'aD', 'aE'];
const LIGHT_K = 2.5; // disc() falloff of the light quads
const PULSE_R2 = 1 + 0.35 ** 2 / 2; // mean of (1 + 0.35·sin)², the lobe radius pulse squared
const STIR = 64; // trail points kept for the flares
const GATE = 25; // m in depth over which a stir fades, so a far critter never flares a near bloom
const FIL_N = 18; // filament cells around a bloom
const SWIRL = { size: 8, tile: 32 }; // m across a swirl cell; cells per tile, rolled whole per clock period

/* aA seed xy, dist, lobe phase · aB offset xy m, radius m, drift Hz · aC rgb, alpha
   aD speed m/s, bloom size m, band min, band max · aE drift phases xy, radius phase, grain seed */
function build(seed) {
  const { range, int, pick, rng, sign } = rngKit(seed);
  const groups = [];
  for (const T of TIERS) {
    for (let b = 0; b < T.blooms; b++) {
      const dist = frustumDist(rng, 30, 110), sx = rng(), sy = rng(), size = range(...T.size), col = pick(PALETTES[T.pal]);
      const speed = sign() * pxAt(range(...T.speed), dist), grain = (groups.length + 1) * 1024;
      const rows = [];
      for (let l = int(...T.lobes); l > 0; l--) {
        rows.push([
          [sx, sy, dist, rng()], [pxAt(range(-0.4, 0.4) * size, dist), pxAt(range(-0.3, 0.3) * size, dist), pxAt(range(0.3, 0.7) * size, dist), T.drift * range(0.25, 0.4)],
          [...col, range(0.03, 0.1)], [speed, pxAt(size, dist), ...T.band], [rng(), rng(), rng(), grain],
        ]);
      }
      groups.push(rows);
    }
  }
  for (let i = groups.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [groups[i], groups[j]] = [groups[j], groups[i]];
  }
  const rows = [], ends = [], lights = [];
  for (const g of groups) { rows.push(...g); ends.push(rows.length); lights.push(groupLight(g)); }
  return { rows, ends, lights };
}

/* One light quad per bloom, a Gaussian with the lobes' combined light and spread (weights are alpha × radius²)
   aA seed xy, dist · aB centroid xy m, mean radius² m², offset variance m² · aC rgb, light · aD as the lobes' */
function groupLight(g) {
  let W = 0, cx = 0, cy = 0, r2 = 0;
  for (const [, b, c] of g) { const w = c[3] * b[2] * b[2]; W += w; cx += w * b[0]; cy += w * b[1]; r2 += w * b[2] * b[2]; }
  cx /= W; cy /= W; r2 /= W;
  let v = 0;
  for (const [, b, c] of g) v += c[3] * b[2] * b[2] * ((b[0] - cx) ** 2 + (b[1] - cy) ** 2);
  const [a, , c, d] = g[0];
  return [[a[0], a[1], a[2], 0], [cx, cy, r2 * PULSE_R2, v / W], [c[0], c[1], c[2], W * PULSE_R2], d];
}

/* Lane, band fade, and tint shared by the lobes and their group light */
const bloomResident = (A, D, U, salt) => residentCell(A.xy, residentPitch(A.z, D.y.mul(1.9 * 1.3)), salt, U);

function placed(A, C, D, offset, uniforms, shared, grow, resident) {
  // Covers the farthest lobe's reach (offset plus drift), which grows with wander and the filaments' larger quad
  const margin = D.y.mul(uniforms.wander.mul(0.5).add(1.4)).mul(grow);
  const at = lane({ seed: A.xy, dist: A.z, speed: D.x.mul(uniforms.speed), marginX: margin, marginY: margin, resident });
  const center = vec3(at.x.add(offset.x), at.y.add(offset.y), at.z);
  const depth = center.y.negate();
  const span = D.w.sub(D.z);
  const fade = faded(bandFade(depth, vec4(D.z, D.z.add(span.mul(0.1)), D.w.sub(span.mul(0.1)), D.w)), shared).mul(resident.fade);
  const on = fade.greaterThan(0.002).select(1, 0);
  const depthFrac = depth.sub(200).div(10800).clamp(0, 1);
  const color = C.xyz.mul(vec3(resident.roll(8), resident.roll(9), resident.roll(10)).mul(0.5).add(0.75));
  const tint = varying(paleWithDepth(color, depth, vec3(220 / 255, 225 / 255, 230 / 255), 0.7).mul(haze(A.z)));
  return { center, anchor: vec2(at.x, at.y), on, tint, dim: fade.mul(depthFrac.mul(-0.3).add(0.6)) };
}

/* Mirrors safeAtan in darkmaws.js */
const safeAtan = (y, x) => atan(y, x.add(step(0, x).mul(2e-5).sub(1e-5)));

/* Sum of the trail's Gaussians at world xy `p` seen from `dist` m; pad (screen-angle units) widens each one for the vertex test */
function stirAt(p, dist, stir, U, pad = null) {
  return Fn(() => {
    const sum = float(0).toVar();
    Loop({ start: 0, end: stir.count, type: 'int', condition: '<', name: 'st' }, ({ st }) => {
      const s = stir.pts.element(st);
      const D = s.z.abs().max(1);
      // A negative distance marks a screen-space stir (the pointer): it reaches every bloom under it
      const g = s.z.sub(dist).div(GATE);
      const gate = s.z.lessThan(0).select(1, exp(g.mul(g).negate()));
      const q = p.sub(cameraPosition.xy).div(dist).sub(s.xy.sub(cameraPosition.xy).div(D));
      const reach = s.w.div(D).mul(U.stirReach).max(1e-6);
      if (pad) sum.addAssign(step(length(q), reach.mul(2.5).add(pad)).mul(step(0.05, gate)));
      else {
        const k = length(q).div(reach);
        sum.addAssign(exp(k.mul(k).negate()).mul(stir.strength.element(st)).mul(gate));
      }
    });
    return sum;
  })();
}

function nodes(uniforms, shared, stir, salt) {
  const A = slot('aA'), B = slot('aB'), C = slot('aC'), D = slot('aD'), E = slot('aE');
  const U = uniforms;
  const size = D.y;
  const resident = bloomResident(A, D, U, salt);
  const drift = vec2(wave(B.w, E.x.add(resident.roll(4))).mul(0.5), wave(B.w.mul(0.8), E.y.add(resident.roll(5))).mul(0.4)).mul(size).mul(U.wander);
  const offset = rot2(B.xy.add(drift), resident.roll(6).mul(TAU));
  // Filaments reach past the lobe disc, so the quad grows while they are on
  const grow = step(0.001, U.filaments).mul(0.3).add(1);
  const { center, anchor, on, tint, dim } = placed(A, C, D, offset, U, shared, grow, resident);
  const radius = B.z.mul(wave(0.05, E.z.add(resident.roll(7))).mul(0.35).add(1));
  const corner = positionLocal.xy.mul(radius.mul(2).mul(grow));
  // Anchor-relative m stay small numbers at any depth, so the grain never loses bits
  const rel = varying(offset.add(corner));
  const vLobe = varying(offset);
  // Scalars share vec4 varyings: WebGL2 guarantees only 15 inter-stage vectors
  const vA = varying(vec4(size, grow, A.z, A.z.div(uTextDist).mul(U.grainSize.div(PX_PER_M))));
  const vB = varying(vec4(C.w.mul(dim), floor(resident.roll(11).mul(65536)).add(0.5), stir ? stirAt(center.xy, A.z, stir, U, radius.mul(grow).div(A.z)) : 0, 0));
  // A 16-bit seed centered in its integer, so interpolation drift can't change hash33's truncation
  const vSize = vA.x, vGrow = vA.y, vDist = vA.z, vCell = vA.w, alpha = vB.x, vSeed = vB.y, vStirred = vB.z;
  // One sample at the anchor moves every lobe of a bloom together; the churn varies over tens of m
  const vChurn = varying(churnAt(anchor));

  const pq = quadUV().length(), rl = pq.mul(vGrow);
  const lobe = mix(mix(0.7, 0.3, smoothstep(0, 0.35, rl)), 0, smoothstep(0.35, 1, rl));

  // Particles ride a rolling swirl, so the grain drifts and never re-rolls. Swirl ≫ its cell size ÷ 2π stretches the grain into streaks.
  const roll = (k) => laps(U.swirlRate.mul(k), SWIRL.tile).mul(SWIRL.tile);
  const turn = tileNoise(rel.div(SWIRL.size).add(vec2(roll(1), roll(-0.7))), vec2(SWIRL.tile, SWIRL.tile)).mul(TAU);
  const q = rel.add(vChurn).add(vec2(cos(turn), sin(turn)).mul(U.swirl)).div(vCell);
  // Value noise with a separate hash per channel: a blend of four uniform rolls is close to Gaussian, with no lattice of dots
  const i = floor(q), f = fract(q), w = f.mul(f).mul(f.mul(-2).add(3));
  const roll3 = (x, y) => hash33(vec3(i.x.add(8192 + x), i.y.add(8192 + y), vSeed));
  const n = mix(mix(roll3(0, 0), roll3(1, 0), w.x), mix(roll3(0, 1), roll3(1, 1), w.x), w.y).sub(0.5);
  const luma = n.x.add(n.y).add(n.z).div(3);
  const grain = vec3(luma, luma, luma).add(n.sub(luma).mul(0.5)).mul(U.grain.mul(3)).add(1).max(0);

  // Lobes cannot see each other, so a bloom's rim is each lobe's side facing away from the anchor
  const rad = length(rel).div(vSize);
  const away = rel.sub(vLobe);
  const outward = dot(away, rel).div(length(away).mul(length(rel)).max(1e-6));
  const fringe = smoothstep(0.45, 0.75, rl).mul(smoothstep(0.75, 1, rl).oneMinus());
  const edge = fringe.mul(smoothstep(0, 0.6, outward)).mul(smoothstep(0.3, 0.6, rad)).mul(U.edge);
  const around = safeAtan(rel.y, rel.x).div(TAU).add(0.5);
  const wisp = tileNoise(vec2(around.mul(FIL_N), rad.mul(6)), vec2(FIL_N, 4096));
  const strands = smoothstep(0.64, 0.8, wisp).mul(smoothstep(0.4, 0.7, rad)).mul(smoothstep(0.8, 1.4, rad).oneMinus())
    .mul(smoothstep(0.2, 0.7, outward)).mul(smoothstep(0.8, 1, pq).oneMinus()).mul(U.filaments);

  const body = lobe.add(edge.mul(1.5)).add(strands.mul(1.2)).mul(alpha).mul(U.gain);
  let color = tint.mul(body);
  if (stir) {
    const flare = Fn(() => {
      const fl = float(0).toVar();
      // Stirred is set per lobe in the vertex stage, so the loop runs only on lobes a trail touches
      If(vStirred.greaterThan(0.5), () => { fl.assign(stirAt(positionWorld.xy, vDist, stir, U)); });
      return fl;
    })();
    const sparks = lobe.add(edge).mul(flare.min(1.2)).mul(U.flare).mul(0.25);
    color = color.add(tint.mul(sparks)).add(vec3(0.2, 0.3, 0.35).mul(sparks));
  }
  color = color.mul(grain);
  return { material: spriteMaterial(center.add(vec3(corner.mul(on), 0)), vec4(color, 1)), on };
}

function lightNodes(uniforms, shared, salt) {
  const A = slot('aA'), B = slot('aB'), C = slot('aC'), D = slot('aD');
  const resident = bloomResident(A, D, uniforms, salt);
  const grow = step(0.001, uniforms.filaments).mul(0.3).add(1);
  const offset = rot2(B.xy, resident.roll(6).mul(TAU));
  const { center, on, tint, dim } = placed(A, C, D, offset, uniforms, shared, grow, resident);
  // Lobe drift spreads the light by its mean square: (0.5² + 0.4²) / 2 of size² × wander²
  const drift2 = D.y.mul(D.y).mul(uniforms.wander.mul(uniforms.wander)).mul(0.205);
  const s2 = uniforms.lightSpread.mul(uniforms.lightSpread);
  const h2 = s2.mul(B.z).add(B.w.add(drift2).mul(2 * LIGHT_K));
  const alpha = varying(s2.mul(C.w).div(h2).mul(dim));
  return spriteMaterial(center.add(vec3(positionLocal.xy.mul(sqrt(h2).mul(2)).mul(on), 0)), vec4(tint.mul(disc(LIGHT_K)).mul(alpha).mul(uniforms.lightGain), 1));
}

/* Stirs from shared.stirrers and the pointer: a live point on each stirrer, plus points dropped behind it that fade over stirFade s.
   A stir is as strong as its stirrer is fast, so a still critter leaves the cells dark. */
function createTrail(shared, U) {
  const pts = uniformArray(Array.from({ length: STIR }, () => new THREE.Vector4()), 'vec4');
  const strength = uniformArray(new Array(STIR).fill(0), 'float');
  const count = uniform(0, 'int');
  const trail = [], keys = new Map();
  let live = [];
  // v (m/s) stands in for motion that is not swimming, as the darkmaw's depth steering is; gain scales a stirrer that has many points
  const add = (key, x, y, D, r, v, gain, dt, seen) => {
    seen.add(key);
    let k = keys.get(key);
    if (!k) keys.set(key, (k = { x, y, travel: 0, speed: 0, since: 0 }));
    const step = Math.hypot(x - k.x, y - k.y);
    // A jump past the stirrer's reach in one frame is a wrap or a respawn, not a swim
    if (step > Math.max(r * 2, 3)) k.speed = 0;
    else if (dt > 0) k.speed += ((v ?? step / dt) - k.speed) * Math.min(dt * 4, 1);
    k.x = x; k.y = y;
    k.travel += k.speed * dt;
    k.since += dt;
    const s = Math.min(1, Math.sqrt((k.speed * 0.5) / Math.max(r, 0.1))) * (gain ?? 1);
    live.push({ x, y, D, r, s });
    // At most one dropped point per stirrer every 0.15 s, so a fast sweep cannot fill the whole trail
    if (k.travel < Math.max(r * 1.2, 0.3) || k.since < 0.15) return;
    k.travel = 0; k.since = 0;
    trail.push({ x, y, D, r, s, age: 0 });
  };
  return {
    pts, strength, count,
    size: () => count.value,
    update(dt, camera, frame) {
      const seen = new Set(), cam = camera.position;
      live = [];
      for (const s of shared.stirrers) add(s.key, s.x, s.y, cam.z - s.z, s.r, s.v, s.gain, dt, seen);
      const p = frame.pointer;
      // The pointer lies on the text plane
      if (p?.active) add('pointer', cam.x + (p.x - frame.viewW / 2) / PX_PER_M, cam.y - (p.y - frame.viewH / 2) / PX_PER_M, -uTextDist.value, 1.6, undefined, 1, dt, seen);
      for (const k of keys.keys()) if (!seen.has(k)) keys.delete(k);
      const fade = Math.max(U.stirFade.value, 0.05);
      for (const t of trail) t.age += dt;
      while (trail.length && (trail[0].age > fade || trail.length > STIR)) trail.shift();
      let n = 0;
      const put = (t, w) => { if (n < STIR && w > 0.01) { pts.array[n].set(t.x, t.y, t.D, t.r); strength.array[n++] = w; } };
      for (const t of live) put(t, t.s);
      for (let i = trail.length - 1; i >= 0; i--) put(trail[i], trail[i].s * (1 - trail[i].age / fade) ** 2);
      count.value = n;
    },
  };
}

export function create({ seed = 1, quality = 'high', shared = null } = {}) {
  const group = new THREE.Group(), lightGroup = new THREE.Group();
  group.name = 'critters-blooms';
  const uniforms = {
    ...residencyUniforms(),
    gain: uniform(2), lightGain: uniform(0.6), lightSpread: uniform(2.5), speed: uniform(1), wander: uniform(1),
    grain: uniform(0.35), grainSize: uniform(2), swirl: uniform(0.35), swirlRate: uniform(0.12), edge: uniform(1), filaments: uniform(1), flare: uniform(4), stirReach: uniform(1.3),
    // Read on the CPU; a uniform only so the lab's slider can bind it
    stirFade: uniform(3),
  };
  // A lobe spans one to two murk cells, so it samples the veil on a grid, not just at its corners
  const base = new THREE.PlaneGeometry(1, 1, 4, 4), lightBase = new THREE.PlaneGeometry(1, 1);
  const { rows, ends, lights } = build(seed);
  const trail = shared ? createTrail(shared, uniforms) : null;
  const geo = packInstances(base, rows, SLOTS), lightGeo = packInstances(lightBase, lights, SLOTS.slice(0, 4));
  const lobes = nodes(uniforms, shared, trail, residentSalt(seed));
  const mesh = glowMesh(geo, lobes.material, lobes.on), lightMesh = instancedMesh(lightGeo, lightNodes(uniforms, shared, residentSalt(seed)));
  group.add(mesh);
  lightGroup.add(lightMesh);
  const band = [200, 0, 0, 11000];
  const api = {
    group, lightGroup, uniforms,
    setDensity(f) {
      setDensity(geo, ends, f);
      lightGeo.instanceCount = ends.filter((e) => e <= geo.instanceCount).length;
    },
    update(dt, camera, frame) {
      trail?.update(dt, camera, frame);
      mesh.visible = lightMesh.visible = (shared?.showAll.value > 0 || inView(frame.depth, frame.viewM * 2, band)) && geo.instanceCount > 0;
    },
    /* Live trail points, for tests */
    stirs: () => trail?.size() ?? 0,
    stats: () => geo.instanceCount,
    dispose() { geo.dispose(); lightGeo.dispose(); base.dispose(); lightBase.dispose(); mesh.material.dispose(); lightMesh.material.dispose(); },
  };
  api.setDensity(densityOf(quality));
  return api;
}
