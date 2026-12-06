import * as THREE from 'three/webgpu';
import { Fn, uniform, varying, vec2, vec3, vec4, uv, fract, exp, max, min, step, smoothstep, abs, length, dot, sqrt, float, normalize, positionLocal } from 'three/tsl';
import {
  instancedQuads, slot, cycles, wave, uTextDist, uViewM, uAspect, uTanHalf, uCamDepth, ambientAt, billboard, frustumDist, disc,
} from '../core/index.js';
import { aboveLine, foamOf } from './common.js';
import { lineAt } from './surface.js';

const GRAVITY = 9.81 * 1.15; // Osminok Prime's surface gravity

const lightOf = (lightBuffer) => (lightBuffer ? lightBuffer.lightAt() : vec3(0));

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
  // A gale strips the tops of tall crests even where they are not breaking
  const crest = smoothstep(0.25, 0.6, w0.x.div(W.reach.max(0.5)));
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
  const torn = max(smoothstep(0.3, 0.6, P0.y.div(W.reach.max(0.5))), foam).mul(smoothstep(20, 50, u.wind)).mul(u.spindrift.min(1));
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

export function createPlunge(u, waves, { count, seed, lightBuffer }) {
  const uAge = uniform(99); // s since the plunge
  const uY = uniform(0); // world y of the whitewater
  // aA = (x 0–1, depth share 0–1, dist m, size m), aB = (rise m/s, wobble Hz, burst m/s, foam 0–1)
  const geo = instancedQuads(count, ['aA', 'aB'], (rng, row) => {
    const foam = rng() < 0.16 ? 1 : 0;
    const size = foam ? 1.5 + 3.5 * rng() : 0.05 + 0.4 * rng() ** 3;
    row[0] = [rng(), foam ? rng() * 0.15 : rng() ** 0.7, frustumDist(rng, 14, 90), size];
    row[1] = [0.25 + 2.2 * size + 0.4 * rng(), 0.6 + 1.6 * rng(), (rng() - 0.5) * 5, foam];
  }, seed * 29 + 11);
  const A = slot('aA'), B = slot('aB');
  const halfH = A.z.mul(uTanHalf);
  const x0 = A.x.sub(0.5).mul(halfH).mul(uAspect).mul(2.1);
  const y0 = uY.sub(A.y.mul(halfH).mul(1.7)).sub(B.w.mul(-1).add(1).mul(0.3));
  const spread = exp(uAge.mul(-2.2)).oneMinus().mul(0.45);
  const x = x0.add(B.z.mul(spread)).add(wave(B.y, A.x).mul(A.w.mul(0.6).add(0.05)).mul(B.w.oneMinus()));
  const y = min(y0.add(B.x.mul(uAge).mul(B.w.oneMinus())), uY);
  const env = smoothstep(0, 0.06, uAge).mul(smoothstep(1.2, 4.5, uAge.mul(A.x.mul(0.6).add(0.7))).oneMinus());
  const grow = B.w.mul(uAge.mul(0.8)).add(1);
  const alive = step(uAge, 6).mul(step(y, uY.sub(0.02).add(B.w.mul(0.1))));
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false });
  material.blending = THREE.AdditiveBlending;
  material.positionNode = billboard(vec3(x, y, A.z.negate()), A.w.mul(grow).mul(alive));
  material.colorNode = Fn(() => {
    const p = uv().sub(0.5).mul(2);
    const r = length(p);
    const rim = exp(abs(r.sub(0.78)).mul(-12)).mul(0.8).add(exp(dot(p.sub(vec2(-0.3, 0.32)), p.sub(vec2(-0.3, 0.32))).mul(-40)));
    const bubble = rim.add(0.08).mul(step(r, 1));
    const foam = exp(dot(p, p).mul(-2.2)).mul(smoothstep(0.6, 1, r).oneMinus()).mul(0.45);
    const shape = bubble.mul(B.w.oneMinus()).add(foam.mul(B.w));
    const lit = ambientAt(max(uCamDepth, 0)).mul(1.2).add(u.foam.mul(B.w.mul(0.3).add(0.15))).add(u.flash.mul(1.2)).add(lightOf(lightBuffer));
    return vec4(lit.mul(shape).mul(env).mul(exp(A.z.div(-70))).mul(aboveLine(lineAt(waves).x).oneMinus()), 1);
  })();
  const mesh = new THREE.Mesh(geo, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 4;
  mesh.visible = false;
  mesh.name = 'osminok-sky-plunge';
  let startedAt = -Infinity;
  return {
    mesh,
    uniforms: { age: uAge, y: uY },
    start(t) {
      startedAt = t;
    },
    update(t) {
      // A clock jumped back before the start cancels it, as if it never began
      if (t < startedAt) startedAt = -Infinity;
      uAge.value = Math.min(t - startedAt, 99);
      mesh.visible = uAge.value < 6;
    },
    dispose() {
      geo.dispose();
      material.dispose();
    },
  };
}
