import * as THREE from 'three/webgpu';
import {
  Fn, uniform, varying, vec2, vec3, vec4, uv, fract, exp, max, step, smoothstep, length, dot, sqrt, float, normalize, positionLocal, floor,
  mix, clamp, sin, atan,
} from 'three/tsl';
import {
  instancedQuads, slot, cycles, uTextDist, uViewM, uAspect, uTanHalf, uCamDepth, ambientAt, billboard, frustumDist, disc, hash21, PX_PER_M,
} from '../core/index.js';
import { aboveLine, foamOf } from './common.js';
import { lineAt } from './surface.js';

const GRAVITY = 9.81 * 1.15; // Osminok Prime's surface gravity

const lightOf = (lightBuffer) => (lightBuffer ? lightBuffer.lightAt() : vec3(0));
/* Crest height ÷ reach where tearing starts: 0.3 at spindrift 0.5, 0.1 from 1.5 up */
const tearFrom = (u) => u.spindrift.sub(0.5).clamp(0, 1).mul(-0.2).add(0.3);

/* Spindrift, droplets, and spume torn off the crests on the cut. Stateless: each particle replays a launch
   every `life` s from the wave as it stood then, and shows if that spot was breaking or, in a gale, a crest. */
export function createSpray(u, waves, { count, seed, lightBuffer }) {
  const W = waves.uniforms;
  // aA = (x 0–1, life s, phase, size m), aB = (share of wind, launch m/s up, kind: 0 drop, 1 spume, 2 drift, z offset m)
  const geo = instancedQuads(count, ['aA', 'aB'], (rng, row) => {
    const r = rng();
    const kind = r < 0.5 ? 2 : r < 0.75 ? 0 : 1;
    const life = [0.8 + 1.0 * rng(), 1.4 + 1.8 * rng(), 1.2 + 1.6 * rng()][kind];
    const size = [0.12 + 0.25 * rng() ** 2, 0.4 + 0.8 * rng(), 0.15 + 0.22 * rng()][kind];
    const share = [0.25 + 0.4 * rng(), 0.6 + 0.3 * rng(), 0.75 + 0.2 * rng()][kind];
    const lift = [1.5 + 5 * rng(), 0.4 + 1.5 * rng(), 0.3 + 2.5 * rng()][kind];
    row[0] = [rng(), life, rng(), size];
    row[1] = [share, lift, kind, (rng() - 0.5) * 8];
  }, seed * 13 + 5);
  const A = slot('aA'), B = slot('aB');
  const drop = step(B.z, 0.5), spume = step(0.5, B.z).mul(step(B.z, 1.5)), drift = step(1.5, B.z);
  const age = fract(cycles(float(1).div(A.y)).add(A.z)).mul(A.y);
  const x0 = A.x.sub(0.5).mul(uViewM).mul(uAspect).mul(1.3).sub(u.wind.mul(B.x).mul(A.y).mul(0.5));
  const w0 = waves.cutWave(x0, uTextDist.negate(), waves.phaseAt(age));
  const gale = smoothstep(20, 50, u.wind);
  // A gale strips the tops of tall crests even where they are not breaking, lower down as the spindrift thickens
  const crest = smoothstep(tearFrom(u), 0.55, w0.x.div(W.reach.max(0.5)));
  // Launches where the crest foam grows, on the sea's foam gate
  const torn = max(foamOf(u, w0.y), crest.mul(drift.add(spume.mul(0.6))).mul(gale)).mul(smoothstep(8, 20, u.wind)).mul(u.spindrift.min(1));
  const fall = drop.add(spume.mul(0.3)).add(drift.mul(0.12)).mul(GRAVITY);
  const vx = u.wind.mul(B.x), vy = B.y.sub(age.mul(fall));
  const x = x0.add(vx.mul(age));
  const y = w0.x.add(B.y.mul(age)).sub(age.mul(age).mul(fall).mul(0.5));
  const alive = step(w0.x.sub(0.6), y).mul(torn);
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide, forceSinglePass: true });
  material.blending = THREE.AdditiveBlending;
  // Stretched along the velocity over about two frames; size switches on with any tearing, brightness carries it.
  // The nudge keeps the apex in no wind off normalize(0).
  const along = normalize(vec2(vx, vy.add(1e-4)));
  const size = A.w.mul(step(0.05, alive)).mul(u.spindrift.max(0.5));
  const len = size.add(length(vec2(vx, vy)).mul(0.035).mul(drift.add(drop).add(spume.mul(0.3))));
  const off = along.mul(positionLocal.y.mul(len)).add(vec2(along.y, along.x.negate()).mul(positionLocal.x.mul(size)));
  material.positionNode = vec3(vec2(x, y).add(off), uTextDist.negate().add(B.w));
  // Per vertex, so the launch-time Gerstner solve never runs per fragment
  const glow = varying(sqrt(age.div(A.y).oneMinus().max(0)).mul(alive).mul(drop.mul(0.8).add(spume.mul(0.35)).add(drift.mul(0.7))));
  material.colorNode = Fn(() => {
    const lit = u.flash.mul(1.6).add(u.ambient.mul(0.9)).add(lightOf(lightBuffer));
    // Masked by the current wave too: drops blow downwind and crests rise under them
    return vec4(u.foam.mul(lit).mul(disc(3)).mul(glow).mul(aboveLine(lineAt(waves).x)), 1);
  })();
  const mesh = new THREE.Mesh(geo, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  mesh.name = 'osminok-sky-spray';
  return {
    mesh,
    dispose() {
      geo.dispose();
      material.dispose();
    },
  };
}

/* Spindrift torn off the crests of the open sea, 90–1400 m out, replaying launches like createSpray. Depth-tested,
   so a nearer crest hides it. */
export function createSeaSpray(u, waves, { count, seed, lightBuffer }) {
  const W = waves.uniforms;
  // aA = (across −1–1, dist m, life s, phase), aB = (share of wind, launch m/s up, size m, 0)
  const geo = instancedQuads(count, ['aA', 'aB'], (rng, row) => {
    row[0] = [rng() * 2 - 1, frustumDist(rng, 90, 1400), 1.2 + 1.6 * rng(), rng()];
    row[1] = [0.55 + 0.35 * rng(), 2 + 6 * rng(), 3 + 8 * rng() ** 2, 0];
  }, seed * 41 + 9);
  const A = slot('aA'), B = slot('aB');
  const age = fract(cycles(float(1).div(A.z)).add(A.w)).mul(A.z);
  const vx = u.wind.mul(B.x);
  // Launched upwind of its slot, so the plume crosses it
  const x0 = A.x.mul(A.y.mul(uTanHalf).mul(uAspect).add(40)).sub(vx.mul(A.z).mul(0.5));
  const ph = waves.phaseAt(age);
  const P0 = waves.displace(x0, A.y.negate(), null, ph, true);
  const foam = foamOf(u, waves.jacAt(x0, A.y.negate(), ph, A.y.mul(0.002), null, true));
  const torn = max(smoothstep(tearFrom(u).add(0.05), 0.55, P0.y.div(W.reach.max(0.5))), foam).mul(smoothstep(20, 50, u.wind)).mul(u.spindrift.min(1));
  const fall = float(GRAVITY * 0.12);
  const vy = B.y.sub(age.mul(fall));
  const along = normalize(vec2(vx, vy.add(1e-4)));
  const size = B.z.mul(age.div(A.z).mul(1.5).add(0.5)).mul(step(0.02, torn)).mul(u.spindrift.max(0.5));
  const len = size.add(vx.mul(0.3));
  const off = along.mul(positionLocal.y.mul(len)).add(vec2(along.y, along.x.negate()).mul(positionLocal.x.mul(size)));
  const pos = vec3(P0.x.add(vx.mul(age)), P0.y.add(B.y.mul(age)).sub(age.mul(age).mul(fall).mul(0.5)), A.y.negate());
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide, forceSinglePass: true });
  material.blending = THREE.AdditiveBlending;
  material.positionNode = pos.add(vec3(off, 0));
  const glow = varying(sqrt(age.div(A.z).oneMinus().max(0)).mul(torn).mul(exp(A.y.div(-1600))));
  material.colorNode = Fn(() => {
    const lit = u.flash.mul(1.6).add(u.ambient.mul(0.9)).add(lightOf(lightBuffer));
    return vec4(u.foam.mul(lit).mul(disc(2)).mul(glow).mul(0.9).mul(aboveLine(lineAt(waves).x)), 1);
  })();
  const mesh = new THREE.Mesh(geo, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -11;
  mesh.name = 'osminok-sky-sea-spray';
  return {
    mesh,
    dispose() {
      geo.dispose();
      material.dispose();
    },
  };
}

/* The plunge's bubble wall, after KELPII's bubble curtain (src/curtain.ts): it engulfs the view, rushes up past it
   as the view sinks, then a front sweeps across and pops it clear. Times in s, sizes in CSS px. */
const WALL = {
  hold: 0.45, sweep: 3.4, band: 1 / 3, tear: 0.05, pop: 0.28, grow: 0.55, surge: 2.5, push: 0.22,
  // Share of instances, radius px range, and rise px/s range per size class: fizz, small, medium, large
  kinds: [[0.886, 1.2, 2.6, 50, 125], [0.094, 5, 20, 70, 150], [0.0102, 25, 85, 90, 170], [0.0018, 80, 220, 110, 190]],
  // Depth layers: share, distance m range, and size and speed scale (KELPII's 8, 13, and 21 px tiers)
  tiers: [[0.4, 30, 42, 8 / 13], [0.4, 18, 30, 1], [0.2, 8, 18, 21 / 13]],
};
// m of camera depth over which the wall fades out, so a jump into the deep never brings it along
const WALL_DEEP = [150, 300];
/* s from the plunge until the last straggler has popped, for a sweep of `sweep` s */
const wallEnd = (sweep) => WALL.hold + sweep * (1 + WALL.push) + WALL.pop + 0.3;

export function createPlunge(u, waves, { count, seed, lightBuffer }) {
  const uAge = uniform(99); // s since the plunge
  const uY = uniform(0); // world y of the line at the plunge
  const uCam0 = uniform(0); // world y of the camera at the plunge, where the wall is anchored
  const uDir = uniform(1); // the sweep's direction along x, ±1
  const uKnob = { rise: uniform(1), size: uniform(1), sweep: uniform(WALL.sweep) };
  // aA = (x 0–1, y 0–1, dist m, radius px), aB = (rise px/s, phase, pop lag in bands, birth s), aC = (fizz, 0, 0, 0)
  const geo = instancedQuads(count, ['aA', 'aB', 'aC'], (rng, row, i) => {
    let at = (i + 0.5) / count, k = 0;
    while (k < WALL.kinds.length - 1 && at > WALL.kinds[k][0]) at -= WALL.kinds[k++][0];
    const [, r0, r1, v0, v1] = WALL.kinds[k];
    const t = rng(), tier = WALL.tiers[t < 0.4 ? 0 : t < 0.8 ? 1 : 2];
    const lag = rng() < 0.15 ? 1 + 0.6 * rng() : rng();
    row[0] = [rng(), rng(), tier[1] + (tier[2] - tier[1]) * rng(), (r0 + (r1 - r0) * rng() ** 2) * tier[3]];
    row[1] = [(v0 + (v1 - v0) * rng()) * tier[3], rng() * 100, lag, 0.35 * rng() ** 2];
    row[2] = [k === 0 ? 1 : 0, 0, 0, 0];
  }, seed * 29 + 11);
  const A = slot('aA'), B = slot('aB'), C = slot('aC');
  const sweep = max(uKnob.sweep, 0.1);
  // m per CSS px at this instance's distance
  const mPx = A.z.div(uTextDist.mul(PX_PER_M));
  const r = A.w.mul(mPx).mul(uKnob.size);
  const halfH = A.z.mul(uTanHalf);
  const spanY = halfH.mul(2.2).add(r.mul(2));
  // Rise in px, faster once the sweep begins, as KELPII's wall surges on its whoosh
  const surgeT = max(uAge.sub(WALL.hold), 0);
  const risePx = B.x.mul(uKnob.rise).mul(uAge.add(surgeT.mul(WALL.surge - 1)));
  const yAbs = uCam0.add(A.y.sub(0.5).mul(spanY)).add(risePx.mul(mPx));
  // World-anchored, so sinking sweeps the wall up past the view; each wrap respawns it below at a new x
  const lap = floor(yAbs.sub(uCamDepth.negate()).div(spanY).add(0.5));
  const y = yAbs.sub(lap.mul(spanY));
  const xs = fract(A.x.add(lap.mul(0.618034)));
  // The front in screen widths from the near edge; a passed bubble is pushed along and pops after its lag
  const travel = 1 + WALL.band + 2 * WALL.tear;
  const front = uAge.sub(WALL.hold).div(sweep).mul(travel).sub(WALL.tear);
  const near = mix(xs.oneMinus(), xs, uDir.mul(0.5).add(0.5));
  const passed = max(front.sub(near), 0);
  const reach = passed.mul(1 - WALL.push).div(WALL.band);
  const popRate = (travel * (1 - WALL.push)) / WALL.band;
  const life = clamp(reach.sub(B.z).div(sweep.reciprocal().mul(popRate * WALL.pop)).oneMinus(), 0, 1);
  const grown = smoothstep(0, WALL.grow, uAge.sub(B.w));
  const wobble = sin(uAge.mul(1.6).add(B.y)).mul(r.mul(0.05).add(mPx.mul(5)).min(mPx.mul(10)));
  const x = xs.sub(0.5).mul(halfH.mul(uAspect).mul(2.1)).add(passed.mul(WALL.push).mul(uDir).mul(halfH.mul(uAspect).mul(2))).add(wobble);
  const alive = step(0.001, life).mul(step(uAge, sweep.mul(1 + WALL.push).add(wallEnd(0))));
  // At least 3 px across, so the fizz never shimmers below a pixel
  const size = max(r.mul(grown).mul(life.oneMinus().mul(0.3).add(1)), mPx.mul(1.5)).mul(2).mul(alive);
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false });
  material.blending = THREE.AdditiveBlending;
  material.positionNode = billboard(vec3(x, y, A.z.negate()), size);
  const fade = varying(life.mul(grown.min(1)).mul(smoothstep(0, 0.08, uAge)).mul(exp(A.z.div(-90))));
  const vLife = varying(life);
  const vPx = varying(max(A.w.mul(uKnob.size).mul(grown), 1));
  material.colorNode = Fn(() => {
    const p = uv().sub(0.5).mul(2);
    const rr = length(p);
    const h = p.sub(vec2(-0.34, 0.34));
    // A popping ring loses its arc in pieces, by hash per piece against its remaining life
    const piece = hash21(vec2(floor(atan(p.y, p.x).mul(12 / Math.PI).add(12)), floor(B.y.mul(97))));
    // The rim stays 2–14 px wide at any radius, so a big bubble keeps a crisp edge
    const aa = vPx.reciprocal().mul(1.5);
    const rim = vPx.mul(0.05).add(2).min(14).div(vPx);
    const edge = smoothstep(aa.oneMinus(), 1, rr).oneMinus();
    const ring = smoothstep(rim.oneMinus().sub(aa), rim.oneMinus(), rr).mul(edge).mul(step(piece, vLife.mul(1.2).sub(0.1)));
    const glint = exp(dot(h, h).mul(vPx.mul(0.4).add(30).negate())).mul(1.3).mul(vLife);
    const bubble = ring.add(glint).add(edge.mul(0.03)).mul(vPx.div(25).add(1).reciprocal().mul(0.75).add(0.25));
    const fizz = exp(dot(p, p).mul(-3)).mul(0.7);
    const shape = mix(bubble, fizz, C.x);
    const lit = ambientAt(max(uCamDepth, 0)).mul(1.3).add(u.foam.mul(0.12)).add(u.flash.mul(0.9)).add(lightOf(lightBuffer));
    // Under the line only; past the line buffer's range the view is all water
    const wet = mix(float(1), aboveLine(lineAt(waves).x).oneMinus(), u.lineOn);
    const shallow = smoothstep(WALL_DEEP[0], WALL_DEEP[1], uCamDepth).oneMinus();
    return vec4(lit.mul(shape).mul(fade).mul(wet).mul(shallow), 1);
  })();
  const mesh = new THREE.Mesh(geo, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 4;
  mesh.visible = false;
  mesh.name = 'osminok-sky-plunge';
  let startedAt = -Infinity, n = 0;
  return {
    mesh,
    uniforms: { age: uAge, y: uY, cam: uCam0, dir: uDir, ...uKnob },
    /* `camY` (world m) anchors the wall */
    start(t, camY = 0) {
      startedAt = t;
      uCam0.value = camY;
      uDir.value = n++ % 2 === 0 ? 1 : -1;
    },
    update(t) {
      // A clock jumped back before the start cancels it, as if it never began
      if (t < startedAt) startedAt = -Infinity;
      uAge.value = Math.min(t - startedAt, 99);
      mesh.visible = uAge.value < wallEnd(Math.max(uKnob.sweep.value, 0.1)) && uCamDepth.value < WALL_DEEP[1];
    },
    dispose() {
      geo.dispose();
      material.dispose();
    },
  };
}
