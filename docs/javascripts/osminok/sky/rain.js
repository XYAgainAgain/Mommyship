import * as THREE from 'three/webgpu';
import { Fn, uniform, varying, vec2, vec3, vec4, uv, fract, floor, round, exp, max, min, sqrt, step, smoothstep, abs, normalize, positionLocal, length, cameraPosition, float } from 'three/tsl';
import {
  instancedQuads, slot, frustumDist, laps, uCycle, PERIOD, hash21, uTanHalf, uAspect, uTextDist, uViewM, PX_PER_M, billboard, tileNoise,
} from '../core/index.js';
import { hash } from './storm.js';
import { aboveLine } from './common.js';
import { lineAt } from './surface.js';

// Gunn–Kinzer terminal speed, m/s for diameter in mm (KELPII's sky.ts fit)
const fallSpeed = (mm) => 9.65 - 10.3 * Math.exp(-0.6 * mm);
const SMEAR_S = 0.035; // s of motion blur, about two frames
const CARRY = 0.6; // share of the wind the drops travel at
const LAMBDA = 2.4; // 1/mm, Marshall–Palmer slope near 10 mm/h
const DRIFT_WRAP = 2 ** 20; // m; float32 resolves the drift to 0.07 m or finer below this
const SHEET_M = 128; // m per sheet cell; DRIFT_WRAP is a whole number of 64-cell tiles
const GUST_S = 24; // s per downpour slot

/* 0–1 downpour over the steady rain: some slots burst for 6–14 s, eased in and out */
function gustAt(seed, t) {
  let g = 0;
  for (let o = -1; o <= 0; o++) {
    const j = Math.floor(t / GUST_S) + o;
    if (hash(seed, j, 707) > 0.55) continue;
    const p = (t - (j + 0.5 * hash(seed, j, 708)) * GUST_S) / (6 + 8 * hash(seed, j, 709));
    if (p > 0 && p < 1) g = Math.max(g, Math.sin(Math.PI * p) ** 2);
  }
  return g;
}

/* Streaks above the sea, most within 60 m so they cross the view fast, and stateless splashes on the wave line */
export function createRain(u, waves, { count, splashes, seed }) {
  // aA = (seed x, seed y, dist m, fall m/s), aB = (diameter mm, thinning rank 0–1, 0, 0)
  const geo = instancedQuads(count, ['aA', 'aB'], (rng, row) => {
    let mm;
    do mm = -(Math.log(1 - rng()) + Math.log(1 - rng()) + Math.log(1 - rng())) / LAMBDA;
    while (mm < 0.3);
    mm = Math.min(mm, 5.5);
    row[0] = [rng(), rng(), rng() < 0.7 ? frustumDist(rng, 3, 60) : frustumDist(rng, 60, 500), fallSpeed(mm)];
    row[1] = [mm, rng(), 0, 0];
  }, seed * 31 + 7);
  const A = slot('aA'), B = slot('aB');
  const halfH = A.z.mul(uTanHalf);
  const spanX = halfH.mul(uAspect).mul(2.3), spanY = halfH.mul(2.5);
  const drift = u.wind.mul(CARRY);
  // m blown downwind, integrated on the CPU so a wind change never teleports the streaks
  const uBlown = uniform(0);
  const uGust = uniform(0);
  const cam = cameraPosition;
  const y = cam.y.add(fract(A.y.sub(cam.y.div(spanY)).sub(laps(A.w, spanY))).sub(0.5).mul(spanY));
  const x = cam.x.add(fract(A.x.sub(cam.x.div(spanX)).add(uBlown.div(spanX))).sub(0.5).mul(spanX));
  const vel = normalize(vec2(drift, A.w.negate()));
  const pxM = A.z.div(uTextDist).div(PX_PER_M);
  const width = max(B.x.mul(0.002), pxM.mul(0.9));
  const len = max(length(vec2(drift, A.w)).mul(SMEAR_S), pxM.mul(7)).add(width);
  // Sheets of heavier rain ride the wind over a steady stream, and downpours fill the gaps; below the lowest
  // trough and past the rain's share by rank, drops collapse
  const sheet = smoothstep(0.45, 0.75, tileNoise(vec2(x.sub(uBlown).div(SHEET_M), A.z.div(300)), vec2(64, 64)));
  const share = u.rain.mul(sheet.mul(0.45).add(0.55).add(uGust.mul(0.4)));
  const live = step(waves.uniforms.reach.negate(), y).mul(step(B.y, share));
  const heavy = varying(sheet.mul(0.6).add(uGust.mul(0.5)).add(1));
  const pos = vec3(x, y, A.z.negate()).add(vec3(vel.mul(positionLocal.y.mul(len)).add(vec2(vel.y, vel.x.negate()).mul(positionLocal.x.mul(width))), 0).mul(live));
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide, forceSinglePass: true });
  material.blending = THREE.AdditiveBlending;
  material.positionNode = pos;
  material.colorNode = Fn(() => {
    const across = uv().x.sub(0.5).mul(2);
    const cover = min(B.x.mul(0.002).div(pxM.mul(0.9)), 1).mul(0.7).add(0.3);
    const lit = u.flash.mul(1.4).add(u.ambient.mul(0.5)).add(0.15);
    const k = exp(across.mul(across).mul(-3)).mul(cover).mul(lit).mul(exp(A.z.div(-700))).mul(heavy).mul(0.6);
    return vec4(vec3(0.62, 0.7, 0.8).mul(k).mul(aboveLine(lineAt(waves).x)), 1);
  })();
  const mesh = new THREE.Mesh(geo, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -13;
  mesh.name = 'osminok-sky-rain';

  // aS = (x 0–1 across the view, rate Hz, phase, size m)
  const sGeo = instancedQuads(splashes, ['aS'], (rng, row, i) => {
    row[0] = [(i + rng()) / splashes, 1.6 + 2.8 * rng(), rng(), 0.18 + 0.35 * rng() ** 2];
  }, seed * 17 + 3);
  const S = slot('aS');
  const sx = S.x.sub(0.5).mul(uViewM).mul(uAspect).mul(1.05);
  const turns = round(S.y.mul(PERIOD));
  const clock = uCycle.mul(turns).add(S.z);
  const life = fract(clock).div(S.y); // s since this cell's last drop
  // Drop ids wrap with uCycle, so the period's end changes no verdict
  const cell = floor(clock);
  const drop = cell.sub(turns.mul(floor(cell.add(0.5).div(turns))));
  const lands = step(hash21(vec2(drop, floor(S.x.mul(4096)))), u.rain.mul(0.85)).mul(step(life, 0.32));
  const sy = waves.cutWave(sx, uTextDist.negate()).x;
  const splash = varying(vec2(sy, life));
  const sMat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false });
  sMat.blending = THREE.AdditiveBlending;
  sMat.positionNode = billboard(vec3(sx, sy.add(S.w.mul(0.45)), uTextDist.negate()), S.w.mul(lands));
  sMat.colorNode = Fn(() => {
    const p = uv().sub(vec2(0.5, 0.1)).mul(2);
    const age = splash.y.div(0.32);
    const r = sqrt(age).mul(0.8).add(0.15);
    const ring = exp(abs(length(p.mul(vec2(1, 1.6))).sub(r)).mul(-14)).mul(step(0, p.y));
    const jet = exp(p.x.mul(p.x).mul(-60)).mul(smoothstep(0, 0.2, p.y)).mul(smoothstep(r.mul(1.2), r.mul(1.6), p.y).oneMinus());
    const fade = age.oneMinus();
    return vec4(u.foam.mul(ring.add(jet.mul(float(0.6)))).mul(fade).mul(u.flash.mul(1.5).add(u.ambient.mul(0.6))).mul(aboveLine(splash.x.sub(0.05))), 1);
  })();
  const splashMesh = new THREE.Mesh(sGeo, sMat);
  splashMesh.frustumCulled = false;
  splashMesh.renderOrder = 2;
  splashMesh.name = 'osminok-sky-splashes';

  return {
    mesh,
    splashMesh,
    update(dt, skyOnScreen, t) {
      uBlown.value = (uBlown.value + u.wind.value * CARRY * dt) % DRIFT_WRAP;
      uGust.value = gustAt(seed, t);
      mesh.visible = skyOnScreen && u.rain.value > 0.001;
      splashMesh.visible = mesh.visible;
    },
    dispose() {
      geo.dispose();
      material.dispose();
      sGeo.dispose();
      sMat.dispose();
    },
  };
}
