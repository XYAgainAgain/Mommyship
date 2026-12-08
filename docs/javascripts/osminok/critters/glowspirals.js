import * as THREE from 'three/webgpu';
import {
  Discard, Fn, If, abs, cameraPosition, cos, cross, exp, floor, fract, max, mix, normalize, positionLocal, pow, screenCoordinate, screenUV, select, sign, sin, smoothstep, step,
  uniform, uv, varying, vec2, vec3, vec4,
} from 'three/tsl';
import {
  haze, ambientAt, waterAt, slot, wave, cycles, TAU, frustumDist, spriteMaterial, instancedMesh, hash11, hash21, hash33, uAspect, uTanHalf, mulberry32,
} from '../core/index.js';
import { pxAt, rngKit, lane, bandFade, bandOf, disc, packInstances, setDensity, faded, densityOf, vary, rangeOf, glowMesh, residencyUniforms, residentCell, residentPitch, residentSalt } from './common.js';
import { createImpostor, safeAtan } from './impostor.js';
import { TUNING } from './tuning.js';

const BAND = bandOf(200, 1200);
const GROUPS = 14;
const SLOTS = ['aA', 'aB', 'aC', 'aD', 'aE', 'aF'];
const GROWTH = Math.log(3) / TAU; // whorl radius triples each turn
/* Jet stroke, per cycle: the push rises at JET_A, drag bleeds it at JET_D, and speed never drops below JET_FLOOR of the group's */
const JET_A = 40, JET_D = 2.5, JET_FLOOR = 0.2;
const JET_N = 1 / ((1 - Math.exp(-JET_D)) / JET_D - (1 - Math.exp(-JET_A - JET_D)) / (JET_A + JET_D));
/* Share of one cycle's travel made by phase ph */
const jetG = (ph) => JET_N * ((1 - Math.exp(-JET_D * ph)) / JET_D - (1 - Math.exp(-(JET_A + JET_D) * ph)) / (JET_A + JET_D));
/* Furthest a jet runs ahead of its anchor, as a share of one cycle's travel */
const JET_PEAK = (1 - JET_FLOOR) * Math.max(...Array.from({ length: 1001 }, (_, i) => jetG(i / 1000) - i / 1000));
const NEAR = 20; // m: closest any member comes to the camera
const RACER_HZ = 0.45, RACER_LAMPS = 40; // chaser pulses per s along the coil; lamps along the whole coil
const FEED_PX = 44; // CSS px: shells this big grow two long feeding tentacles
const FEED_LEN = 2.6; // model units, about twice the other tentacles
const STAGE_MAX = 7;
const STAGE_REF = 60; // m: staged animals take the world size they would have in a lane this far away

/* Nautilus in model units: the coil leads along +Z, the aperture sits low and opens toward −Z, tentacles trail */
export function nautilusParts() {
  const NT = 150, NP = 24, turns = 2.6;
  const pos = [], uvs = [], idx = [];
  const frameAt = (t) => {
    const R = Math.exp(GROWTH * t), a = -Math.PI / 2 - t;
    return { R, c: [R * Math.cos(a), R * Math.sin(a)], e: [Math.cos(a), Math.sin(a)] };
  };
  for (let i = 0; i <= NT; i++) {
    const t = -turns * TAU * (1 - i / NT);
    const { R, c, e } = frameAt(t);
    for (let j = 0; j <= NP; j++) {
      const phi = (j / NP - 0.5) * TAU;
      const rr = 0.52 * R * Math.cos(phi);
      pos.push(0.42 * R * Math.sin(phi), c[1] + e[1] * rr, c[0] + e[0] * rr);
      uvs.push(i / NT, j / NP);
    }
  }
  for (let i = 0; i < NT; i++) {
    for (let j = 0; j < NP; j++) {
      const a = i * (NP + 1) + j, b = a + NP + 1;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  const shell = new THREE.BufferGeometry();
  shell.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  shell.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  shell.setIndex(idx);
  shell.computeVertexNormals();
  shell.computeBoundingBox();

  // Aperture end at t = 0: center (z 0, y −1), growth tangent (−1, −GROWTH) in (z, y)
  const tan = new THREE.Vector3(0, -GROWTH, -1).normalize(), radial = new THREE.Vector3(0, -1, 0);
  const up = new THREE.Vector3().crossVectors(tan, new THREE.Vector3(1, 0, 0)).normalize();
  const mouth = new THREE.Vector3(0, -1, 0).addScaledVector(tan, -0.1);
  const hood = new THREE.SphereGeometry(1, 18, 12);
  hood.applyMatrix4(new THREE.Matrix4().makeBasis(new THREE.Vector3(1, 0, 0), up, tan).scale(new THREE.Vector3(0.36, 0.42, 0.22)).setPosition(mouth));

  const tentacles = [];
  for (let k = 0; k < 4; k++) {
    for (const side of [-1, 1]) {
      const a = (k / 3) * Math.PI * 0.85 + 0.25, len = 1.0 + 0.35 * Math.sin(k * 2.3) ** 2;
      const base = mouth.clone().addScaledVector(tan, 0.15).add(new THREE.Vector3(side * 0.22 * Math.sin(a), 0, 0)).addScaledVector(radial, 0.26 * Math.cos(a) - 0.05);
      const spread = new THREE.Vector3(side * 0.35 * Math.sin(a), 0, 0).addScaledVector(radial, 0.25 * Math.cos(a) + 0.15);
      const pts = [0, 0.5, 1].map((s) => base.clone().addScaledVector(tan, len * s).addScaledVector(spread, len * s * (0.6 + 0.4 * s)).add(new THREE.Vector3(0, -0.12 * s * s, 0)));
      tentacles.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 10, 0.05, 4));
    }
  }

  const sU = uv().x, phi = uv().y.sub(0.5).mul(TAU);
  const line = (k, w) => { const d = phi.sub(k).div(w); return exp(d.mul(d).negate()); };
  const flame = smoothstep(0.2, 0.75, sin(sU.mul(TAU * 13).add(cos(phi).mul(1.8)))).mul(smoothstep(0.72, 0.93, sU).oneMinus());
  const tentLight = smoothstep(0.7, 1, uv().x).mul(0.9).add(0.08);
  const parts = [
    {
      geometry: shell,
      albedo: mix(vec3(0.88, 0.82, 0.7), vec3(0.5, 0.25, 0.14), flame.mul(0.85)),
      emissive: line(0, 0.16).add(line(1.1, 0.13)).add(line(-1.1, 0.13)).add(smoothstep(0.955, 0.992, sU)).add(0.05).min(1),
      // Coil position for the racer lights, kept under 0.8 so 0 can mean "not the shell"
      extra: sU.mul(0.8),
    },
    { geometry: hood, albedo: vec3(0.42, 0.22, 0.15), emissive: 0.4 },
    ...tentacles.map((geometry) => ({ geometry, albedo: vec3(0.72, 0.56, 0.46), emissive: tentLight })),
  ];
  const sb = shell.boundingBox;
  const tipZ = Math.min(...tentacles.map((t) => { t.computeBoundingBox(); return t.boundingBox.min.z; }));
  return { parts, shellSize: Math.max(sb.max.y - sb.min.y, sb.max.z - sb.min.z), shellBackZ: sb.min.z, tipZ, mouth, tan };
}

/* aA seed xy, lane dist m, bob phase · aB offset along, lateral, vertical m, model scale m/unit · aC rgb, approach m
   aD speed m/s, member, members, group id · aE jet hz, jet phase, rock rad, approach hz
   aF approach phase, margin m, racer phase offset (+1 with feeding tentacles), tentacle length × */
function build(seed, shellSize) {
  const { range, rng, sign, pick } = rngKit(seed);
  const rows = [], ends = [];
  const sizes = [1, 1, 2, 2, 3, 3, 3, 4, 4, 5, 5, 6, 7];
  for (let g = 1; g <= GROUPS; g++) {
    const dist = frustumDist(rng, 30, 100), n = pick(sizes);
    const approachK = range(0.2, 0.5);
    const shellPx = range(26, 44), shellM = pxAt(shellPx, dist), sx = rng(), sy = rng();
    const speed = sign() * pxAt(range(15, 36), dist), fz = range(1 / 90, 1 / 40), zPhase = rng(), bob = rng();
    const kind = n === 1 ? 'lone' : pick(n === 2 ? ['string', 'clump', 'juveniles'] : ['string', 'vee', 'juveniles', 'clump', 'clump']);
    const bluer = rng() < 0.5;
    const tint = bluer ? [range(30, 65), range(200, 234), range(212, 240)] : [range(65, 100), range(234, 255), range(180, 212)];
    const gap = range(1.5, 2.4), placed = [];
    let slowestJet = Infinity;
    for (let s = 0; s < n; s++) {
      let off = [0, 0, 0], small = false;
      if (s > 0 && kind === 'string') off = [-s * gap + range(-0.3, 0.3), range(-0.5, 0.5), range(-0.4, 0.4) - 0.1 * s];
      else if (s > 0 && kind === 'vee') { const rank = Math.ceil(s / 2); off = [-rank * gap * 0.8, (s % 2 ? 1 : -1) * rank * range(1.1, 1.6), range(-0.4, 0.4)]; }
      else if (s > 0 && kind === 'juveniles') { small = true; off = [range(-2.4, -0.6), range(-1.4, 1.4), range(-0.9, 0.6)]; }
      else if (kind === 'clump') {
        const spread = 1.2 * Math.cbrt(n) + 0.6;
        for (let tries = 0; tries < 12; tries++) {
          off = [range(-1, 1) * spread, range(-1, 1) * spread, range(-0.7, 0.7) * spread];
          if (placed.every((p) => Math.hypot(p[0] - off[0], p[1] - off[1], p[2] - off[2]) > 1.2)) break;
        }
      }
      placed.push(off);
      const k = small ? range(0.38, 0.58) : kind === 'juveniles' ? range(1.05, 1.25) : range(0.82, 1.15);
      const scale = shellM * k, sizePx = shellPx * k;
      const jet = small ? range(0.36, 0.56) : range(0.16, 0.28);
      slowestJet = Math.min(slowestJet, jet);
      const hue = tint.map((c) => Math.min(255, c * range(0.92, 1.06)) / 255);
      rows.push([
        [sx, sy, dist, bob + s * 0.13],
        [off[0] * shellM, off[1] * shellM, off[2] * shellM, scale / shellSize],
        [...hue, 0],
        [speed, s, n, g],
        [jet, rng(), range(0.1, 0.22) * (small ? 1.4 : 1), fz],
        [zPhase, 0, ((s * 0.37 + g * 0.11) % 1) * 0.15 + (sizePx >= FEED_PX ? 1 : 0), 0.8 + 0.6 * Math.min(1, Math.max(0, (sizePx - 10) / 45))],
      ]);
    }
    const jetRun = JET_PEAK * Math.abs(speed) / slowestJet;
    const extent = Math.max(...placed.map((p) => Math.hypot(...p))) * shellM + 3 * shellM + jetRun;
    // Turning or receding swings the group's horizontal spread toward the camera
    const reach = Math.max(...placed.map((p) => Math.hypot(p[0], p[1]))) * shellM + jetRun;
    const approach = Math.max(0, Math.min(approachK * dist, dist - NEAR - reach));
    for (let r = rows.length - n; r < rows.length; r++) { rows[r][5][1] = extent; rows[r][2][3] = approach; }
    ends.push(rows.length);
  }
  return { rows, ends };
}

/* Rotates a color about the grey axis by t turns */
function hueTurn(c, t) {
  const a = t.mul(TAU), cs = cos(a);
  const grey = c.x.add(c.y).add(c.z).div(3);
  const k = vec3(c.z.sub(c.y), c.x.sub(c.z), c.y.sub(c.x)).mul(1 / Math.sqrt(3));
  return c.mul(cs).add(k.mul(sin(a))).add(vec3(grey, grey, grey).mul(cs.oneMinus())).max(0);
}

/* stage: { dist, yaw, pitch (rad), count } uniforms for the studio's rows, whose aA.x is the slot in the ring; null for the lane */
function nodes(uniforms, shared, lightBuffer, imp, model, salt, stage = null) {
  const A = slot('aA'), B = slot('aB'), C = slot('aC'), D = slot('aD'), E = slot('aE'), F = slot('aF');
  const resident = stage ? null : residentCell(A.xy, residentPitch(A.z, F.y), salt, uniforms);
  const groupId = resident?.id ?? D.w;
  const id = resident ? groupId.add(D.y.mul(104729)) : D.w.mul(16).add(D.y);
  const phase = (base, key) => resident ? base.add(resident.roll(key)) : base;
  const knob = (key, at = id) => vary(uniforms, key, at);
  const W = B.w.mul(knob('size'));
  const speed = D.x.mul(knob('speed', groupId)), speedAbs = abs(speed);

  // Mirrors jetG; the offset never runs backward
  const jetHz = E.x.mul(knob('jetRate'));
  const ph = fract(cycles(jetHz).add(phase(E.y, 4)));
  const ease = exp(ph.mul(-JET_D)).oneMinus().mul(JET_N / JET_D).sub(exp(ph.mul(-(JET_A + JET_D))).oneMinus().mul(JET_N / (JET_A + JET_D)));
  const jetOffset = ease.sub(ph).mul(speedAbs.mul(1 - JET_FLOOR).div(jetHz));
  const rock = E.z.mul(knob('rock')).mul(exp(ph.mul(-3))).mul(sin(ph.mul(TAU * 1.5)));
  const bob = wave(0.11, phase(A.w, 5)).mul(W.mul(0.25));

  let center, fwd, up, right, fade, on;
  if (stage) {
    const ang = A.x.div(stage.count).mul(TAU).add(Math.PI / 2);
    const halfH = stage.dist.mul(uTanHalf).mul(step(1.5, stage.count));
    const ring = vec2(cos(ang).mul(uAspect).mul(0.55), sin(ang).mul(0.45)).mul(halfH);
    const cp = cos(stage.pitch);
    fwd = vec3(cos(stage.yaw).mul(cp), sin(stage.pitch), sin(stage.yaw).mul(cp));
    right = vec3(fwd.z, 0, fwd.x.negate()).div(cp);
    up = cross(fwd, right);
    center = cameraPosition.add(vec3(ring.x, ring.y.add(bob), stage.dist.negate())).add(fwd.mul(jetOffset));
    on = imp.ready;
  } else {
    const at = lane({ seed: A.xy, dist: A.z, speed, marginX: F.y, marginY: F.y, resident });
    const dirSign = mix(-1, 1, step(0, speed)).mul(resident.direction);
    const p = mix(at.frac.oneMinus(), at.frac, step(0, dirSign));

    // Some passes turn around for no reason; some lose a member and bolt back the way they came
    const roll = hash33(vec3(at.lapX, resident.id, D.w));
    // A turned pass leaves at p = 2·eventAt, so eventAt stays under 0.5 to exit before the lane wraps
    const eventAt = roll.y.mul(0.16).add(0.3);
    const gobbled = step(roll.x, uniforms.gobbleChance), turned = step(roll.x, uniforms.gobbleChance.add(uniforms.turnChance)).sub(gobbled);
    const after = step(eventAt, p);
    const back = p.sub(eventAt).mul(mix(1, 3, gobbled));
    const pRun = mix(p, eventAt.sub(back), after.mul(gobbled.add(turned)));
    const victim = step(abs(D.y.sub(roll.z.mul(D.z).floor())), 0.5);
    const gone = max(step(pRun, 0), gobbled.mul(after).mul(victim));
    const turn = smoothstep(eventAt, eventAt.add(mix(0.03, 0.012, gobbled)), p).mul(gobbled.add(turned));

    // Only ever nearer than the lane distance, so the lane's wrap edge stays off screen
    const approachS = wave(E.w, phase(F.x, 6)), approachC = wave(E.w, phase(F.x, 6).add(0.25));
    const z = at.z.add(C.w.mul(approachC.oneMinus().mul(0.5)));
    const vz = C.w.mul(E.w).mul(Math.PI).mul(approachS);
    const vx = speedAbs.mul(dirSign).mul(mix(1, 3, gobbled.mul(turn)));
    const swing = sin(turn.mul(Math.PI)).mul(abs(vx)).mul(select(vz.greaterThanEqual(0), 1, -1));
    const heading = vec3(vx.mul(cos(turn.mul(Math.PI))), 0, vz.add(swing));
    fwd = heading.div(max(heading.length(), 1e-4));
    up = vec3(0, 1, 0);
    right = vec3(fwd.z, 0, fwd.x.negate());
    const anchor = vec3(cameraPosition.x.add(pRun.sub(0.5).mul(at.spanX).mul(dirSign)), at.y.add(bob), z);
    center = anchor.add(fwd.mul(B.x.add(jetOffset))).add(right.mul(B.y)).add(vec3(0, B.z.mul(resident.direction), 0));
    fade = faded(bandFade(center.y.negate(), uniforms.band), shared).mul(resident.fade);
    on = fade.greaterThan(0.002).select(1, 0).mul(gone.oneMinus()).mul(imp.ready);
  }
  const fwdR = fwd.mul(cos(rock)).add(up.mul(sin(rock)));
  const upR = up.mul(cos(rock)).sub(fwd.mul(sin(rock)));

  const toCam = cameraPosition.sub(center);
  const dist = toCam.length();
  const c = toCam.div(max(dist, 1e-3));
  const view = vec3(c.dot(right), c.dot(upR), c.dot(fwdR));
  const tilt = safeAtan(upR.x.negate(), upR.y);
  const edge = W.mul(imp.quadSize);
  const corner = positionLocal.xy.mul(edge).mul(on);
  const cr = cos(tilt), sr = sin(tilt);

  // Everything constant across a sprite rides varyings built from attributes and uniforms only
  const depth = center.y.negate(), t = haze(dist);
  const tint = hueTurn(C.xyz, knob('hue').add(resident ? resident.roll(7).mul(0.12).sub(0.06) : 0));
  const gain = knob('gain'), sway = knob('sway');
  const tr = imp.project(view, vec3(0, 0, -1)), tl = tr.length(), tlS = max(tl, 1e-3), tlK = smoothstep(0.05, 0.3, tl);
  const fv = varying(imp.frame(view));
  const trail = varying(vec4(tr.div(tlS), tlS.reciprocal().mul(imp.tileWorld), tlK.mul(tlK).mul(ph.mul(0.6).add(0.4)).mul(sway).mul(0.05)));
  const rollV = varying(vec2(cr, sr));
  const misc = varying(vec3(fade ?? on, edge.div(max(dist, 1).mul(uTanHalf).mul(2)), ph));
  const amb = varying(ambientAt(depth).mul(uniforms.ambient)), tV = varying(t), fog = varying(waterAt(depth).mul(t.oneMinus()));
  const glowV = varying(tint.mul(gain).mul(exp(ph.mul(-5)).mul(0.25).add(0.85)).mul(t));
  // Racer pulses share the group's clock, each member a little behind the one before
  const racer = varying(vec2(fract(cycles(RACER_HZ).add(hash11(D.w)).sub(fract(F.z))), F.w));

  const color = Fn(() => {
    // Tentacles sway past the shell's back edge, more in the coast than in the push
    // Bigger animals trail longer tentacles: past the shell's back edge the sample point slides toward it
    const uv0 = imp.flip(fv, uv());
    const dir = trail.xy;
    const s0 = uv0.sub(0.5).dot(dir).mul(trail.z);
    const s = s0.sub(s0.sub(model.swayFrom).max(0).mul(racer.y.reciprocal().oneMinus()));
    const uvB = uv0.sub(dir.mul(s0.sub(s).div(trail.z)));
    const w = smoothstep(model.swayFrom, model.swayTo, s);
    const ripple = sin(fract(s.mul(0.9).sub(cycles(0.6)).add(misc.z)).mul(TAU));
    const uvW = uvB.add(vec2(dir.y.negate(), dir.x).mul(w.mul(w).mul(ripple).mul(trail.w)));
    const sm = imp.sample(fv, uvW, true);
    // A stipple fades it at band edges, so its depth writes thin out with it
    If(sm.coverage.lessThan(0.4).or(misc.x.lessThanEqual(hash21(floor(screenCoordinate.xy)))), () => { Discard(); });

    const n = vec2(sm.normal.x.mul(rollV.x).sub(sm.normal.y.mul(rollV.y)), sm.normal.x.mul(rollV.y).add(sm.normal.y.mul(rollV.x)));
    const lit = lightBuffer
      ? lightBuffer.lightAt(screenUV.add(vec2(n.x.div(uAspect), n.y.negate()).mul(misc.y.mul(0.5)))).mul(uniforms.shellLight).mul(sm.normal.z.mul(0.45).add(0.55))
      : vec3(0, 0, 0);
    const body = sm.albedo.mul(amb.mul(mix(0.3, 1, n.y.mul(0.5).add(0.5))).add(lit)).mul(tV).add(fog.mul(sm.coverage));
    // Runway lamps along the coil's glowing lines
    const along = sm.extra.div(max(sm.coverage, 1e-3));
    const lamp = smoothstep(0.6, 0.95, cos(along.mul((TAU * RACER_LAMPS) / 0.8)).mul(0.5).add(0.5));
    const pulse = pow(fract(along.mul(2 / 0.8).sub(racer.x)), 6).mul(smoothstep(0.02, 0.05, along));
    return vec4(body.add(glowV.mul(sm.emissive).mul(lamp.mul(pulse).mul(2.5).add(1))), sm.coverage);
  })();

  const main = spriteMaterial(center.add(vec3(corner.x.mul(cr).sub(corner.y.mul(sr)), corner.x.mul(sr).add(corner.y.mul(cr)), 0)), color, THREE.CustomBlending);
  Object.assign(main, {
    depthWrite: true, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
  });
  const lightTint = varying(fade ? tint.mul(t).mul(fade) : tint.mul(t));
  const light = spriteMaterial(center.add(vec3(positionLocal.xy.mul(edge).mul(on).mul(uniforms.lightSpread), 0)), vec4(lightTint.mul(disc(3)).mul(uniforms.lightGain), 1));

  // Feeding tentacles: strips from the mouth, placed through the same view, mirror, and tilt as the baked sprite
  const mirror = imp.frame(view).z.mul(-2).add(1), side = sign(F.w), feed = step(1, F.z);
  const toScreen = (a) => {
    const q = imp.project(view, a), x = q.x.mul(mirror);
    return vec2(x.mul(cr).sub(q.y.mul(sr)), x.mul(sr).add(q.y.mul(cr))).mul(W);
  };
  const mo = model.mouth.clone().sub(imp.pivot);
  const root = toScreen(vec3(side.mul(0.05), mo.y, mo.z));
  const reach = toScreen(vec3(side.mul(0.1), model.tan.y - 0.25, model.tan.z)).mul(abs(F.w).mul(FEED_LEN / 1.4));
  const along = positionLocal.x.add(0.5);
  const across = normalize(vec2(reach.y.negate(), reach.x).add(vec2(1e-5, 0)));
  const curl = sin(fract(along.mul(1.3).sub(cycles(0.35)).add(side.mul(0.25))).mul(TAU)).mul(along.mul(along)).mul(sway).mul(W.mul(0.12));
  const club = smoothstep(0.82, 0.92, along).mul(smoothstep(0.97, 1, along).oneMinus());
  const halfW = W.mul(along.mul(-0.02).add(0.045).add(club.mul(0.05)));
  const strip = root.add(reach.mul(along)).add(across.mul(curl.add(positionLocal.y.mul(2).mul(halfW))));
  const tentCol = varying(ambientAt(depth).mul(uniforms.ambient).mul(vec3(0.72, 0.56, 0.46)).mul(t).add(waterAt(depth).mul(t.oneMinus())));
  const clubGlow = varying(tint.mul(gain).mul(t));
  const fu = uv().x, fv2 = uv().y.mul(2).sub(1);
  const fAlpha = smoothstep(0.35, 1, abs(fv2)).oneMinus().mul(smoothstep(0, 0.05, fu)).mul(misc.x);
  // Set back a little, so the depth the shell writes hides the roots behind it
  const feedMat = spriteMaterial(center.add(vec3(strip.mul(on).mul(feed), W.mul(-0.3))),
    vec4(tentCol.add(clubGlow.mul(smoothstep(0.85, 1, fu).mul(0.7).add(0.3))).mul(fAlpha), fAlpha), THREE.CustomBlending);
  Object.assign(feedMat, {
    blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    side: THREE.DoubleSide, forceSinglePass: true,
  });
  return { main, light, feed: feedMat, feedOn: on.mul(feed) };
}

/* Two strips per row, told apart by the sign of the tentacle length; only rows flagged for them draw */
const feedRows = (rows) => rows.flatMap((r) => [-1, 1].map((k) => [...r.slice(0, 5), [r[5][0], r[5][1], r[5][2], r[5][3] * k]]));

function writeRows(geo, rows) {
  SLOTS.forEach((name, s) => {
    const attr = geo.getAttribute(name);
    rows.forEach((row, i) => attr.array.set(row[s], i * 4));
    attr.needsUpdate = true;
  });
  geo.instanceCount = rows.length;
}

export function create({ seed = 1, quality = 'high', lightBuffer = null, shared = null } = {}) {
  const group = new THREE.Group(), lightGroup = new THREE.Group();
  group.name = 'critters-glowspirals';
  const T = TUNING.glowspirals;
  const uniforms = Object.fromEntries(Object.entries(T.knobs).map(([k, v]) => [k, uniform(v)]));
  Object.assign(uniforms, residencyUniforms());
  uniforms.band = uniform(new THREE.Vector4(...BAND));
  for (const [k, [lo, hi]] of Object.entries(T.ranges)) rangeOf(uniforms, k).value.set(lo, hi, 1);
  const model = nautilusParts();
  const imp = createImpostor({ parts: model.parts, yawSteps: 9, pitchSteps: 5, pitchRange: 40, tile: 96, gutter: 4, mirror: true });
  model.swayFrom = (imp.pivot.z - model.shellBackZ) + 0.05;
  model.swayTo = imp.pivot.z - model.tipZ;
  const base = new THREE.PlaneGeometry(1, 1), feedBase = new THREE.PlaneGeometry(1, 1, 14, 1);
  const { rows, ends } = build(seed, model.shellSize);
  const geo = packInstances(base, rows, SLOTS);
  const feedGeo = packInstances(feedBase, feedRows(rows), SLOTS);
  const n = nodes(uniforms, shared, lightBuffer, imp, model, residentSalt(seed));
  // Until the bake, a material that draws nothing stands in, so no shader samples the empty atlas
  const idle = spriteMaterial(positionLocal.mul(0), vec4(0, 0, 0, 0));
  const mesh = instancedMesh(geo, idle), lightMesh = instancedMesh(geo, n.light), feedMesh = glowMesh(feedGeo, n.feed, n.feedOn);
  mesh.renderOrder = -1;
  imp.watch(mesh);
  imp.watch(lightMesh);
  group.add(mesh, feedMesh);
  lightGroup.add(lightMesh);

  // Copies of a few rows on separate meshes, built on first use, so the lane's shaders never change
  const stageU = { dist: uniform(24), yaw: uniform(0), pitch: uniform(0), count: uniform(1) };
  let st = null, staging = false;
  const pick = (s, count) => {
    const first = Math.floor(mulberry32(s)() * rows.length);
    return Array.from({ length: count }, (_, k) => {
      const r = rows[(first + k) % rows.length].map((v) => [...v]);
      r[0][0] = k;
      // Scale and speed both grow with lane distance; speed sets how far a jet pushes
      r[1][3] *= STAGE_REF / r[0][2];
      r[3][0] *= STAGE_REF / r[0][2];
      return r;
    });
  };
  const ensureStage = () => {
    if (st) return st;
    const sBase = new THREE.PlaneGeometry(1, 1), sFeedBase = new THREE.PlaneGeometry(1, 1, 14, 1);
    const fill = pick(1, STAGE_MAX);
    const sGeo = packInstances(sBase, fill, SLOTS), sFeedGeo = packInstances(sFeedBase, feedRows(fill), SLOTS);
    const sn = nodes(uniforms, shared, lightBuffer, imp, model, null, stageU);
    const sMesh = instancedMesh(sGeo, idle), sLight = instancedMesh(sGeo, sn.light), sFeed = glowMesh(sFeedGeo, sn.feed, sn.feedOn);
    sMesh.renderOrder = -1;
    imp.watch(sMesh);
    group.add(sMesh, sFeed);
    lightGroup.add(sLight);
    st = { sBase, sFeedBase, sGeo, sFeedGeo, sn, sMesh, sLight, sFeed };
    return st;
  };

  const api = {
    group, lightGroup, uniforms, impostor: imp,
    stageInfo: { dist: 24, distRange: [4, 150], turntable: true, maxCount: STAGE_MAX, pitchMax: 40 },
    /* mode 'off' | 'single' | 'handful'; dist m; yaw and pitch in degrees (yaw 0 swims right, positive turns toward the camera) */
    stage({ mode = 'off', count = 5, dist = 24, yaw = 0, pitch = 0, seed = 1 } = {}) {
      staging = mode !== 'off';
      if (!staging) { if (st) st.sMesh.visible = st.sLight.visible = st.sFeed.visible = false; return; }
      const s = ensureStage();
      const k = mode === 'single' ? 1 : Math.min(Math.max(Math.round(count), 1), STAGE_MAX);
      const picked = pick(seed, k);
      writeRows(s.sGeo, picked);
      writeRows(s.sFeedGeo, feedRows(picked));
      stageU.count.value = k;
      stageU.dist.value = dist;
      stageU.yaw.value = THREE.MathUtils.degToRad(yaw);
      stageU.pitch.value = THREE.MathUtils.degToRad(Math.min(Math.max(pitch, -40), 40));
    },
    setDensity(f) { setDensity(geo, ends, f); feedGeo.instanceCount = geo.instanceCount * 2; },
    update(dt, camera, frame) {
      imp.tick();
      if (imp.baked && mesh.material === idle) mesh.material = n.main;
      if (st && imp.baked && st.sMesh.material === idle) st.sMesh.material = st.sn.main;
      const b = uniforms.band.value, reach = frame.viewM * 2;
      const near = shared?.showAll.value > 0 || (frame.depth + reach > b.x && frame.depth - reach < b.w);
      mesh.visible = lightMesh.visible = !staging && (near || !imp.baked) && geo.instanceCount > 0;
      feedMesh.visible = mesh.visible && imp.baked;
      if (st) {
        st.sMesh.visible = st.sLight.visible = staging;
        st.sFeed.visible = staging && imp.baked;
      }
    },
    stats: () => (staging ? st.sGeo.instanceCount : geo.instanceCount),
    dispose() {
      geo.dispose(); base.dispose(); feedGeo.dispose(); feedBase.dispose();
      idle.dispose(); n.main.dispose(); n.light.dispose(); n.feed.dispose(); imp.dispose();
      if (st) {
        for (const g of [st.sGeo, st.sFeedGeo, st.sBase, st.sFeedBase]) g.dispose();
        for (const m of [st.sn.main, st.sn.light, st.sn.feed]) m.dispose();
      }
    },
  };
  api.setDensity(densityOf(quality));
  return api;
}
