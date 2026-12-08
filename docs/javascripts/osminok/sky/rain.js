import * as THREE from 'three/webgpu';
import {
  Fn, If, uniform, renderGroup, varying, vec2, vec3, vec4, uv, fract, floor, round, exp, max, min, sqrt, step,
  smoothstep, abs, clamp, mix, dot, normalize, positionLocal, length, cameraPosition, float, sin,
} from 'three/tsl';
import {
  instancedQuads, slot, frustumDist, laps, uCycle, PERIOD, hash21, hash22, hash31, uTanHalf, uAspect, uTextDist,
  uViewM, PX_PER_M, billboard, tileNoise,
} from '../core/index.js';
import { hash } from './storm.js';
import { aboveLine, hazeColor, hazeAt, slotLight, softCap } from './common.js';
import { lineAt } from './surface.js';

// Gunn–Kinzer terminal speed, m/s for diameter in mm
const fallSpeed = (mm) => 9.65 - 10.3 * Math.exp(-0.6 * mm);
const SMEAR_S = 0.035; // s of motion blur, about two frames
const CARRY = 0.6; // share of wind speed drops travel at
const LAMBDA = 2.4; // 1/mm, Marshall–Palmer slope near 10 mm/h
const DRIFT_WRAP = 2 ** 20; // m; float32 resolves drift to 0.07 m or finer below this
const SHEET_M = 128; // m per sheet cell; DRIFT_WRAP is a whole number of 64-cell tiles
const GUST_S = 24; // s per downpour slot
// Whole number of 64-cell tiles per PERIOD so the veil texture wraps cleanly on uCycle
const VEIL_FALL_TILES = Math.round((0.45 * PERIOD) / 64) * 64;
const POCK_INV_2W2 = -0.5 / (0.036 * 0.036);
const POCK_SLOPE_K = -0.42 / 0.036;
const WIND_REF = 72; // m/s, the wind the splash shapes are tuned at
const BEAM_RAIN = 2; // the beacon field's brightness on lit rain, before its scattering

// Shared with sea.js through rainPocks(), since createSea() runs before createRain()
const uPockStrength = uniform(1).setGroup(renderGroup);
const uMess = uniform(1).setGroup(renderGroup);
const uSeethe = uniform(1).setGroup(renderGroup);
const uSpray = uniform(1).setGroup(renderGroup);
const uPockBlown = uniform(0).setGroup(renderGroup);

export const RAIN_KNOBS = [
  {
    title: 'Rain',
    open: false,
    items: [
      ['rainNearSize', 'Near drop size', 0.2, 3, 0.05],
      ['rainStreakLen', 'Streak length', 0.25, 3, 0.05],
      ['rainVeil', 'Far veil strength', 0, 2, 0.05],
      ['rainSheets', 'Sheet contrast', 0, 2, 0.05],
      ['rainGustTilt', 'Gust tilt', 0, 2, 0.05],
      ['rainImpacts', 'Sea impacts', 0, 2, 0.05],
      ['rainPocks', 'Pock strength', 0, 2, 0.05],
      ['rainSeethe', 'Seething patches', 0, 2, 0.05],
      ['rainMess', 'Splash raggedness', 0, 2, 0.05],
      ['rainSpray', 'Splash spray downwind', 0, 2, 0.05],
      ['rainFlash', 'Flash response', 0, 2.5, 0.05],
      ['rainBeam', 'Beacon beam response', 0, 3, 0.05],
    ],
  },
];

/* 0–1 downpour over steady rain: seeded slots burst for 6–14 s, eased in and out */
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

/* -1–1 around a unit direction `n`: two or three uneven lobes, set by a 0–1 seed pair. The sin arguments stay
   under 10 rad, where phone GPUs keep their precision. */
const lobes = (n, s) => sin(dot(n, vec2(3.1, 1.7)).add(s.x.mul(6.283))).mul(0.6)
  .add(sin(dot(n, vec2(-2.3, 4.6)).add(s.y.mul(6.283))).mul(0.4));

/* 0–2.2 share of drops landing, from the gust sheets: seething patches downwind of calm ones */
const clumpOf = (x, dist, blown) => {
  const sheet = smoothstep(0.32, 0.78, tileNoise(vec2(x.sub(blown).div(SHEET_M), dist.div(260)), vec2(64, 64)));
  return { sheet, k: clamp(sheet.sub(0.5).mul(uSeethe.mul(1.6)).add(1), 0.1, 2.2) };
};

/* Each landing picks a spot and size in the cell; rings stay inside it, so no neighbor loop is needed */
function pockLayer(xz, cellM, rateHz, gate, fp, fadeLo, fadeHi) {
  const q = xz.div(cellM);
  const id = floor(q);
  const f = fract(q);
  const h = hash22(id);
  const turns = Math.round(rateHz * PERIOD);
  const clock = uCycle.mul(turns).add(h.x.mul(17).add(h.y.mul(31)));
  const age = fract(clock);
  const cell = floor(clock);
  const drop = cell.sub(floor(cell.add(0.5).div(turns)).mul(turns));
  const hit = step(hash31(vec3(id.x, id.y, drop)), gate);
  const k = hash22(id.add(vec2(drop.mul(17), drop.mul(29).add(4099))));
  // Squeezed across the wind, so the rings run long downwind
  const d = f.sub(vec2(0.28, 0.28).add(k.mul(0.44))).mul(vec2(1, uSpray.mul(0.25).add(1)));
  const r = length(d);
  const dir = d.div(max(r, 1e-4));
  const rad = age.mul(k.y.mul(0.1).add(0.08)).add(0.02);
  const rw = fp ? max(fp.div(cellM).mul(0.75), 0.032) : null;
  // 0 where the footprint blurs a ring into a disc: its raggedness then reads as a pinwheel, and its light as a dot
  const res = rw ? smoothstep(0.6, 1.8, rad.div(rw)) : float(1);
  const mess = uMess.mul(res);
  const rr = r.mul(lobes(dir, k).mul(mess.mul(0.28)).add(1));
  const dr = rr.sub(rad);
  const env = rw ? exp(dr.mul(dr).div(rw.mul(rw).mul(-2))) : exp(dr.mul(dr).mul(POCK_INV_2W2));
  const broken = mix(float(1), smoothstep(-0.5, 0.3, lobes(dir, k.yx)), min(mess, 1).mul(0.7));
  // The impact's bright pit, gone before the ring has spread
  const pit = exp(r.mul(r).mul(-500)).mul(smoothstep(0, 0.25, age).oneMinus()).mul(res.mul(0.8));
  const edge = smoothstep(0, 0.07, min(min(f.x, f.y), min(f.x.oneMinus(), f.y.oneMinus())));
  const fade = smoothstep(0, 0.08, age).mul(age.oneMinus()).mul(age.oneMinus()).mul(edge).mul(res.mul(0.85).add(0.15));
  const gone = fp ? smoothstep(fadeLo, fadeHi, fp).oneMinus() : float(1);
  const w = env.mul(broken).add(pit).mul(fade).mul(hit).mul(gone);
  const slope = (rw ? dr.div(rw).mul(-0.42) : dr.mul(POCK_SLOPE_K)).mul(env.mul(broken).mul(fade).mul(hit).mul(gone));
  return vec3(dir.x.mul(slope), dir.y.mul(slope), w);
}

/* Procedural rain pocks on the sea surface at rest `xz` (m) and pixel footprint `fp` (m), with `layers` 1 or 2.
   Returns vec3(dh/dx, dh/dz, 0–1 ring brightness) for sea.js; call inside a Fn. */
export const rainPocks = (u, xz, fp = null, layers = 2) => {
  const out = vec3(0).toVar();
  const on = smoothstep(0.02, 0.15, u.rain).mul(uPockStrength);
  const seen = fp ? on.greaterThan(0).and(fp.lessThan(layers > 1 ? 3.4 : 1.5)) : on.greaterThan(0);
  If(seen, () => {
    const clump = clumpOf(xz.x, xz.y.negate(), uPockBlown);
    const gate = u.rain.mul(0.78).mul(clump.k);
    let sum = pockLayer(xz, 2.8, 1.35, gate, fp, 0.4, 1.5);
    if (layers > 1) sum = sum.add(pockLayer(xz.add(vec2(1.9, 2.3)), 5.4, 0.95, gate.mul(0.85), fp, 0.9, 3.4).mul(vec3(0.8, 0.8, 0.75)));
    if (fp) {
      // Past what a ring can resolve, the pitting reads as a rough sheen over the seething patches
      const far = smoothstep(0.25, 0.9, fp).mul(smoothstep(layers > 1 ? 2.4 : 1.0, layers > 1 ? 3.4 : 1.5, fp).oneMinus());
      const mottle = layers > 1 ? tileNoise(xz.div(3.2).add(vec2(uCycle.mul(64 * 40), 0)), vec2(64, 64)) : float(0.6);
      sum = sum.add(vec3(0, 0, far.mul(clump.sheet).mul(u.rain).mul(mottle).mul(uSeethe.min(1.5)).mul(0.35)));
    }
    out.assign(vec3(sum.x.mul(on), sum.y.mul(on), clamp(sum.z.mul(on), 0, 1)));
  });
  return out;
};

/* A crown splash at `pc` (units of its size, base at y = 0, up +y, downwind +x) at life 0–1: a ragged, broken rim,
   a jet, and droplets thrown out and smeared by the wind. `s` is the landing's 0–1 seed pair. */
function crownShape(pc, age, s, windK) {
  const blow = uSpray.mul(windK);
  const n = pc.div(max(length(pc), 1e-3));
  const rc = sqrt(age).mul(0.55).add(0.1);
  const rim = rc.mul(lobes(n, s).mul(uMess.mul(0.2)).add(1));
  const lean = pc.sub(vec2(pc.y.mul(age).mul(blow).mul(0.6), 0));
  const arc = exp(abs(length(lean.mul(vec2(1, 1.55))).sub(rim)).mul(-13)).mul(step(0, pc.y))
    .mul(mix(float(1), smoothstep(-0.45, 0.35, lobes(n, s.yx)), min(uMess, 1).mul(0.75)));
  const jx = pc.x.sub(pc.y.mul(blow).mul(0.45));
  const jet = exp(jx.mul(jx).mul(s.x.mul(50).add(35).negate())).mul(smoothstep(0, 0.18, pc.y))
    .mul(smoothstep(rc.mul(1.1), rc.mul(1.4).add(s.y.mul(0.35)), pc.y).oneMinus()).mul(step(s.y, 0.7));
  const t = age.mul(1.15).sub(0.15).max(0);
  let drops = float(0);
  for (let k = 0; k < 4; k++) {
    const vx = fract(s.x.mul(3.7 * k + 1.3).add(s.y.mul(1.9 * k + 0.7))).sub(0.5).mul(1.5);
    const vy = fract(s.y.mul(2.9 * k + 2.1).add(s.x.mul(0.6 * k + 0.3))).mul(0.8).add(0.55);
    const at = vec2(vx.mul(t).add(blow.mul(0.55).mul(t).mul(t)), vy.mul(t).sub(t.mul(t).mul(1.3)).add(0.08));
    const dd = pc.sub(at).div(vec2(blow.mul(t).mul(1.6).add(1), 1));
    drops = drops.add(exp(dot(dd, dd).mul(-450)).mul(step(-0.05, at.y)));
  }
  // Spray torn off the rim, a smear running downwind
  const mx = pc.x.sub(rc.mul(0.4).add(age.mul(0.45)).mul(blow)), my = pc.y.sub(rc.mul(0.85));
  const mist = exp(mx.mul(mx).mul(-7).sub(my.mul(my).mul(70))).mul(age).mul(blow).mul(0.35);
  return arc.add(jet.mul(0.6)).add(drops.mul(0.8)).add(mist);
}

/* The beacon's light at world point `p` (m), all its beams with their reach and spread, scattered toward the eye
   by a drop: forward-heavy, as rain scatters. Black with no beacon. */
function beamLight(beacon, response, p) {
  if (!beacon) return vec3(0);
  const fromLamp = normalize(p.sub(beacon.uniforms.lamp).add(vec3(0, 1e-4, 0)));
  const toCam = normalize(cameraPosition.sub(p).add(vec3(0, 0, 1e-4)));
  const fwd = max(dot(fromLamp, toCam), 0);
  const fwd2 = fwd.mul(fwd);
  const scatter = float(0.25).add(fwd2.mul(fwd2).mul(2.2));
  return beacon.lightAt(p).mul(scatter).mul(response).mul(BEAM_RAIN);
}

const uni = (x) => ({ get: () => x.value, set: (v) => { x.value = v; } });

/* Multi-depth streaks, sweeping far rain curtains, 3D sea-surface impacts, and cut-line splashes */
/* `beacon` is the beacon's beam api (lightAt and uniforms), or null */
export function createRain(u, waves, { count, splashes, seed, beacon = null }) {
  const uNearSize = uniform(1);
  const uStreakLen = uniform(1);
  const uVeilStrength = uniform(1);
  const uSheetContrast = uniform(1);
  const uGustTilt = uniform(1);
  const uSeaImpacts = uniform(1);
  const uFlashResp = uniform(1);
  // m blown downwind, integrated on the CPU so a wind change never teleports streaks or sheets
  const uBlown = uniform(0).setGroup(renderGroup);
  const uGust = uniform(0).setGroup(renderGroup);
  const uBeamResp = uniform(1);
  const beam = (p) => beamLight(beacon, uBeamResp, p);

  // aA = (seed x, seed y, dist m, fall m/s), aB = (diameter mm, thinning rank 0–1, 0, 0)
  const geo = instancedQuads(count, ['aA', 'aB'], (rng, row) => {
    let mm;
    do mm = -(Math.log(1 - rng()) + Math.log(1 - rng()) + Math.log(1 - rng())) / LAMBDA;
    while (mm < 0.3);
    mm = Math.min(mm, 5.5);
    const band = rng();
    const dist = band < 0.06 ? frustumDist(rng, 2.5, 14) : band < 0.64 ? frustumDist(rng, 14, 95) : frustumDist(rng, 95, 620);
    row[0] = [rng(), rng(), dist, fallSpeed(mm)];
    row[1] = [mm, rng(), 0, 0];
  }, seed * 31 + 7);
  const A = slot('aA'), B = slot('aB');
  const halfH = A.z.mul(uTanHalf);
  const spanX = halfH.mul(uAspect).mul(2.3), spanY = halfH.mul(2.5);
  const cam = cameraPosition;
  const y = cam.y.add(fract(A.y.sub(cam.y.div(spanY)).sub(laps(A.w, spanY))).sub(0.5).mul(spanY));
  const x = cam.x.add(fract(A.x.sub(cam.x.div(spanX)).add(uBlown.div(spanX))).sub(0.5).mul(spanX));
  const sxCoord = x.sub(uBlown).div(SHEET_M);
  const szCoord = A.z.div(260);
  const s1 = tileNoise(vec2(sxCoord, szCoord), vec2(64, 64));
  const s2 = tileNoise(vec2(sxCoord.mul(2).add(11), A.z.div(110).add(5)), vec2(64, 64));
  const sheet = smoothstep(0.32, 0.78, s1.mul(0.68).add(s2.mul(0.32)));
  // Gust front runs 0.3 cells ahead of the rain sheet that drives it
  const gustFront = smoothstep(0.4, 0.85, tileNoise(vec2(sxCoord.add(0.3), szCoord), vec2(64, 64)));
  const drift = u.wind.mul(CARRY).mul(gustFront.mul(0.65).add(uGust.mul(0.45)).mul(uGustTilt).add(1));
  const draft = A.w.mul(gustFront.sub(0.3).mul(0.25).mul(uGustTilt).add(1)).max(1.5);
  const vel = normalize(vec2(drift, draft.negate()));
  const pxM = A.z.div(uTextDist).div(PX_PER_M);
  const nearFocus = smoothstep(2.2, 20, A.z).oneMinus();
  const farFade = smoothstep(60, 480, A.z);
  const physW = B.x.mul(0.0025).add(nearFocus.mul(0.032)).mul(uNearSize);
  // A near-flat streak under about 1 px thick misses pixel centers and breaks into dashes
  const minPx = mix(float(1.5), float(1.2), farFade);
  const width = max(physW, pxM.mul(minPx));
  const smear = length(vec2(drift, draft)).mul(SMEAR_S).mul(uStreakLen);
  const len = max(smear, pxM.mul(mix(float(5.5), float(3), farFade))).add(width);
  const sheetMod = mix(float(1), sheet.mul(0.75).add(0.25), clamp(uSheetContrast, 0, 1));
  const share = u.rain.mul(sheetMod.add(uGust.mul(0.35)));
  const live = step(waves.uniforms.reach.negate(), y).mul(step(B.y, share));
  const center = vec3(x, y, A.z.negate());
  const pos = center.add(vec3(
    vel.mul(positionLocal.y.mul(len)).add(vec2(vel.y, vel.x.negate()).mul(positionLocal.x.mul(width))),
    0,
  ).mul(live));
  // A defocused drop spreads the same light over more pixels
  const cover = min(physW.div(pxM.mul(minPx)), 1).mul(0.68).add(0.32).mul(clamp(pxM.mul(1.4).div(width), 0.06, 1));
  const heavy = sheet.mul(0.85).mul(uSheetContrast).add(uGust.mul(0.55)).add(1);
  const hz = hazeAt(u, A.z);
  const tinted = mix(vec3(0.62, 0.7, 0.8), hazeColor(u).add(0.06), hz.mul(0.75));
  const localLit = softCap(slotLight(u, center), 1.6);
  const flashLit = u.flashTint.mul(u.flash.mul(0.85)).add(localLit.mul(1.15)).mul(uFlashResp).mul(mix(float(1), float(0.45), hz));
  const distK = exp(A.z.div(-550)).mul(nearFocus.mul(-0.35).add(1)).mul(farFade.mul(-0.35).add(1));
  const vColor = varying(tinted.mul(u.ambient.mul(0.52).add(0.14)).add(flashLit).add(beam(center)).mul(cover).mul(heavy).mul(distK).mul(0.62));
  const vSharp = varying(mix(float(3.4), float(1.6), nearFocus));
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide, forceSinglePass: true });
  material.blending = THREE.AdditiveBlending;
  material.positionNode = pos;
  material.colorNode = Fn(() => {
    const across = uv().x.sub(0.5).mul(2);
    const along = uv().y;
    const taper = smoothstep(0, 0.22, along).mul(smoothstep(0.78, 1, along).oneMinus());
    const shape = exp(across.mul(across).mul(vSharp.negate())).mul(taper);
    return vec4(vColor.mul(shape).mul(aboveLine(lineAt(waves).x)), 1);
  })();
  const mesh = new THREE.Mesh(geo, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -13;
  mesh.name = 'osminok-sky-rain';

  const veilCount = Math.max(8, Math.round(count / 200));
  // aA = (seed x, seed y, dist m, width m), aB = (height m, wind share, phase, opacity scale)
  const vGeo = instancedQuads(veilCount, ['aA', 'aB'], (rng, row) => {
    const dist = frustumDist(rng, 130, 1200);
    row[0] = [rng(), rng(), dist, (90 + 180 * rng()) * (dist / 350)];
    row[1] = [180 + 260 * rng(), 0.45 + 0.3 * rng(), rng(), 0.65 + 0.55 * rng()];
  }, seed * 47 + 19);
  const VA = slot('aA'), VB = slot('aB');
  const vSpanX = VA.z.mul(uTanHalf).mul(uAspect).mul(2.6).add(VA.w);
  const vx = cam.x.add(fract(VA.x.sub(cam.x.div(vSpanX)).add(uBlown.mul(VB.y).div(vSpanX))).sub(0.5).mul(vSpanX));
  const vy = VB.x.mul(0.42).sub(waves.uniforms.reach.mul(0.35)).add(VA.y.sub(0.5).mul(90));
  const vsx = vx.sub(uBlown).div(SHEET_M);
  const vsz = VA.z.div(260);
  const vSheet = smoothstep(0.28, 0.82, tileNoise(vec2(vsx, vsz), vec2(64, 64)));
  const vGust = smoothstep(0.35, 0.85, tileNoise(vec2(vsx.add(0.3), vsz), vec2(64, 64)));
  const vLean = clamp(u.wind.mul(CARRY).mul(vGust.mul(0.55).mul(uGustTilt).add(1)).div(26), 0, 3.2);
  const vCenter = vec3(vx, vy, VA.z.negate());
  const vPos = vCenter.add(vec3(
    positionLocal.x.mul(VA.w).sub(positionLocal.y.mul(VB.x).mul(vLean).mul(0.35)),
    positionLocal.y.mul(VB.x),
    0,
  ));
  const vHz = hazeAt(u, VA.z);
  const vBase = mix(vec3(0.42, 0.48, 0.56).mul(u.ambient.mul(0.5).add(0.12)), hazeColor(u).mul(1.15), vHz.mul(0.7).add(0.25));
  const vFlash = u.flashTint.mul(u.flash.mul(0.45)).add(softCap(slotLight(u, vCenter), 1.4).mul(0.75)).mul(uFlashResp);
  const vDens = u.rain.mul(uVeilStrength).mul(VB.w)
    .mul(mix(float(1), vSheet.mul(0.85).add(0.15), clamp(uSheetContrast, 0, 1)).add(uGust.mul(0.3)))
    .mul(smoothstep(110, 260, VA.z)).mul(exp(VA.z.div(-1100)));
  const vVeilCol = varying(vBase.add(vFlash).add(beam(vCenter)).mul(vDens).mul(0.16));
  const vVeilSeed = varying(VB.z);
  const vMat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide, forceSinglePass: true });
  vMat.blending = THREE.AdditiveBlending;
  vMat.positionNode = vPos;
  vMat.colorNode = Fn(() => {
    const p = uv().sub(0.5).mul(2);
    const edge = smoothstep(0.15, 1, abs(p.x)).oneMinus().mul(smoothstep(0.15, 1, abs(p.y)).oneMinus());
    const streak = tileNoise(vec2(uv().x.mul(9).add(vVeilSeed.mul(13)), uv().y.mul(2.2).add(uCycle.mul(VEIL_FALL_TILES))), vec2(64, 64)).mul(0.65).add(0.35);
    return vec4(vVeilCol.mul(edge).mul(streak).mul(aboveLine(lineAt(waves).x)), 1);
  })();
  const veilMesh = new THREE.Mesh(vGeo, vMat);
  veilMesh.frustumCulled = false;
  veilMesh.renderOrder = -14;
  veilMesh.name = 'osminok-sky-rain-veil';

  const impactCount = splashes;
  const windK = u.wind.div(WIND_REF);
  // aA = (x 0–1 across frustum, m past cut, rate Hz, phase), aB = (size m, 0, 0, 0)
  const iGeo = instancedQuads(impactCount, ['aA', 'aB'], (rng, row, i) => {
    const past = 4 + 320 * (rng() ** 1.7);
    row[0] = [(i + rng()) / impactCount, past, 1.4 + 2.4 * rng(), rng()];
    row[1] = [(0.6 + 1.2 * rng() ** 1.5) * (0.65 + 0.35 * (past / 180)), 0, 0, 0];
  }, seed * 53 + 11);
  const IA = slot('aA'), IB = slot('aB');
  const iTurns = round(IA.z.mul(PERIOD));
  const iClock = uCycle.mul(iTurns).add(IA.w);
  const iLife = fract(iClock).div(IA.z);
  const iCell = floor(iClock);
  const iDrop = iCell.sub(iTurns.mul(floor(iCell.add(0.5).div(iTurns))));
  const iId = floor(IA.x.mul(4096)).add(floor(IA.y.mul(16)));
  // Per landing: where in the instance's patch it falls, then its seed for size, kind, and shape
  const iSpot = hash22(vec2(iDrop.add(4099), iId));
  const iSeed = hash22(vec2(iDrop.add(8191), iId));
  const iDist = uTextDist.add(IA.y.mul(iSpot.y.mul(0.4).add(0.8)));
  const ix0 = IA.x.add(iSpot.x.sub(0.5).mul(0.08)).sub(0.5).mul(iDist.mul(uTanHalf).mul(uAspect).mul(2.15));
  const iz0 = iDist.negate();
  const iClump = clumpOf(ix0, iDist, uBlown);
  const isRing = step(iClump.sheet.mul(0.35).add(0.25), iSeed.y);
  const iMaxLife = mix(float(0.36), float(0.52), isRing);
  const iGate = u.rain.mul(iClump.k.mul(0.85).add(uGust.mul(0.25)));
  const iLands = step(hash21(vec2(iDrop, iId)), iGate).mul(step(iLife, iMaxLife));
  const iAge = clamp(iLife.div(iMaxLife), 0, 1);
  // Bent like the sea mesh, which cutWave() is not
  const iRest = waves.displace(ix0, iz0, null, null, true);
  // Pulled toward the eye along its ray, past the FFT chop that displace() leaves out; the screen spot holds
  const iP = iRest.add(normalize(cameraPosition.sub(iRest)).mul(iDist.mul(0.015).add(2.5)));
  const isl = waves.slopeParts(ix0, iz0, iDist.mul(0.002), null, true).slope;
  const iNrm = normalize(vec3(isl.x.negate(), isl.z, isl.w.mul(isl.x).sub(isl.y.mul(isl.z))));
  const iTx = normalize(vec3(isl.z, isl.x, 0));
  const iTz = normalize(vec3(
    iTx.y.mul(iNrm.z),
    iTx.x.mul(iNrm.z).negate(),
    iTx.x.mul(iNrm.y).sub(iTx.y.mul(iNrm.x)),
  ));
  // Sizes spread wide, and the seething patches land the big drops
  const iSz = IB.x.mul(iSeed.x.mul(iSeed.x).mul(1.3).add(0.45)).mul(iClump.sheet.mul(0.5).add(0.75))
    .mul(iLands).mul(min(uSeaImpacts, 1.5));
  const blowM = iLife.mul(u.wind).mul(uSpray).mul(0.12); // m the splash has drifted downwind
  const ringPos = iP.add(iTx.mul(positionLocal.x.mul(iSz).mul(windK.mul(uSpray).mul(0.35).add(1)).mul(1.9).add(blowM.mul(0.5))))
    .add(iTz.mul(positionLocal.y.mul(iSz).mul(1.9)));
  const crownPos = iP.add(vec3(positionLocal.x.mul(iSz).mul(1.6).add(blowM), positionLocal.y.mul(iSz).mul(1.4).add(iSz.mul(0.55)), 0));
  const iHz = hazeAt(u, iDist);
  const iLit = u.foam.mul(u.ambient.mul(0.65).add(0.12))
    .add(u.flashTint.mul(u.flash.mul(0.85)).add(softCap(slotLight(u, iP), 1.6).mul(1.1)).mul(uFlashResp))
    .add(beam(iP));
  const vImpCol = varying(mix(iLit, hazeColor(u).mul(0.4), iHz.mul(0.65)).mul(iHz.oneMinus().mul(1.2).add(0.2)).mul(uSeaImpacts));
  const vImpData = varying(vec4(iAge, isRing, iSeed));
  const iMat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide, forceSinglePass: true });
  iMat.blending = THREE.AdditiveBlending;
  iMat.positionNode = mix(crownPos, ringPos, isRing);
  iMat.colorNode = Fn(() => {
    const age = vImpData.x, sd = vImpData.zw;
    const p = uv().sub(0.5).mul(2);
    const r = length(p);
    const n = p.div(max(r, 1e-3));
    const rr = r.mul(lobes(n, sd).mul(uMess.mul(0.25)).add(1));
    const rad = sqrt(age).mul(0.7).add(0.12);
    const broken = mix(float(1), smoothstep(-0.5, 0.3, lobes(n, sd.yx)), min(uMess, 1).mul(0.7));
    const pit = exp(r.mul(r).mul(-60)).mul(smoothstep(0, 0.2, age).oneMinus()).mul(0.8);
    const ringShape = exp(abs(rr.sub(rad)).mul(-14)).mul(broken).add(exp(abs(rr.sub(rad.mul(0.6))).mul(-16)).mul(0.45)).add(pit)
      .mul(smoothstep(0.85, 1, r).oneMinus());
    const crown = crownShape(vec2(p.x.mul(0.8), uv().y.mul(1.4).sub(0.15)), age, sd, windK);
    const shape = mix(crown, ringShape, vImpData.y);
    const fade = smoothstep(0, 0.08, age).mul(age.oneMinus());
    return vec4(vImpCol.mul(shape).mul(fade).mul(aboveLine(lineAt(waves).x)), 1);
  })();
  const impactMesh = new THREE.Mesh(iGeo, iMat);
  impactMesh.frustumCulled = false;
  impactMesh.renderOrder = -10;
  impactMesh.name = 'osminok-sky-rain-impacts';

  // index.js adds only (rain.mesh, rain.splashMesh), so new meshes hang from mesh at identity transform
  mesh.add(veilMesh, impactMesh);

  // aS = (x 0–1 across view, rate Hz, phase, size m)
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
  const sGate = u.rain.mul(clumpOf(sx, uTextDist, uBlown).k.mul(0.85).add(uGust.mul(0.25)));
  const lands = step(hash21(vec2(drop, floor(S.x.mul(4096)))), sGate).mul(step(life, 0.32));
  const sSeed = hash22(vec2(drop.add(8191), floor(S.x.mul(4096))));
  const sSz = S.w.mul(sSeed.x.mul(sSeed.x).mul(1.3).add(0.45));
  const sy = waves.cutWave(sx, uTextDist.negate()).x;
  const sPos = vec3(sx, sy.add(sSz.mul(0.45)), uTextDist.negate());
  const splash = varying(vec4(sy, life, sSeed));
  const vSplashCol = varying(
    u.foam.mul(u.ambient.mul(0.6).add(0.1))
      .add(u.flashTint.mul(u.flash.mul(1.1)).add(softCap(slotLight(u, sPos), 1.6).mul(0.95)).mul(uFlashResp))
      .add(beam(sPos)),
  );
  const sMat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide, forceSinglePass: true });
  sMat.blending = THREE.AdditiveBlending;
  sMat.positionNode = billboard(sPos, sSz.mul(lands)).add(vec3(life.mul(u.wind).mul(uSpray).mul(0.12), 0, 0));
  sMat.colorNode = Fn(() => {
    const p = uv().sub(vec2(0.5, 0.1)).mul(2);
    const age = clamp(splash.y.div(0.32), 0, 1);
    const shape = crownShape(vec2(p.x.mul(0.8), p.y.mul(0.7)), age, splash.zw, windK);
    return vec4(vSplashCol.mul(shape).mul(age.oneMinus()).mul(aboveLine(splash.x.sub(0.05))), 1);
  })();
  const splashMesh = new THREE.Mesh(sGeo, sMat);
  splashMesh.frustumCulled = false;
  splashMesh.renderOrder = 2;
  splashMesh.name = 'osminok-sky-splashes';

  const knobs = {
    rainNearSize: uni(uNearSize),
    rainStreakLen: uni(uStreakLen),
    rainVeil: uni(uVeilStrength),
    rainSheets: uni(uSheetContrast),
    rainGustTilt: uni(uGustTilt),
    rainImpacts: uni(uSeaImpacts),
    rainPocks: uni(uPockStrength),
    rainSeethe: uni(uSeethe),
    rainMess: uni(uMess),
    rainSpray: uni(uSpray),
    rainFlash: uni(uFlashResp),
    rainBeam: uni(uBeamResp),
  };

  return {
    mesh,
    splashMesh,
    knobs,
    /* m blown downwind, so a rebuilt sky's rain carries on where the old one stood */
    get blown() { return uBlown.value; },
    set blown(v) { uBlown.value = v; },
    update(dt, skyOnScreen, t) {
      uBlown.value = (uBlown.value + u.wind.value * CARRY * dt) % DRIFT_WRAP;
      uPockBlown.value = uBlown.value;
      uGust.value = gustAt(seed, t);
      const on = skyOnScreen && u.rain.value > 0.001;
      mesh.visible = on;
      veilMesh.visible = on && uVeilStrength.value > 0.001;
      impactMesh.visible = on && uSeaImpacts.value > 0.001;
      splashMesh.visible = on;
    },
    dispose() {
      geo.dispose();
      material.dispose();
      vGeo.dispose();
      vMat.dispose();
      iGeo.dispose();
      iMat.dispose();
      sGeo.dispose();
      sMat.dispose();
    },
  };
}
