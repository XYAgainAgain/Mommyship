import * as THREE from 'three/webgpu';
import {
  color, vec2, vec3, vec4, float, uniform, attribute, uv, texture, positionLocal, positionWorld,
  normalWorld, cameraPosition, normalize, dot, max, min, clamp, saturate, mix, smoothstep,
  step, pow, exp, length, abs, round, sin, cos, fract, Fn, If, Discard, varying,
} from 'three/tsl';
import {
  mulberry32, fogMix, haze, dither, tileNoise, uCycle, wave, PERIOD, TAU, createShimmer, disc, CURRENT, SKYLIGHT,
} from '../core/index.js';
import { ICE_DEFAULTS, ICE_PALETTE, iceFogDepth } from './palette.js';
import { traceDownhillPath } from './bake.js';
import { rootShade } from './roots.js';
import { skyAt, flashAt, knee } from './storm.js';
import { surgePull, surgeJS } from './sway.js';

// m above the drawn ceiling for a root's top ring, so its open edge hides inside the ice
const ROOT_EMBED = 0.35;
const clampJS = (x, a, b) => (x < a ? a : x > b ? b : x);
const smoothstepJS = (a, b, x) => {
  const t = clampJS((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
// Mirrors `grow` in createBrinicleMaterial
const rootGrowJS = (tubeProgress) => smoothstepJS(0.0, 0.45, tubeProgress);

/* Seeded centerline wander and lean parameters shared by GPU positionNode and CPU tip/foot tracking */
function makeMeanderParams(seed, scale = 1.0) {
  const rng = mulberry32((seed ^ 0x5C1B0B1E) >>> 0);
  const sgnX = rng() < 0.5 ? -1 : 1;
  const sgnZ = rng() < 0.5 ? -1 : 1;
  return {
    leanX: sgnX * (1.2 + rng() * 2.1) * scale,
    leanZ: sgnZ * (0.6 + rng() * 1.4) * scale,
    ampX1: (1.1 + rng() * 1.2) * scale * (rng() < 0.5 ? -1 : 1),
    ampX2: (0.42 + rng() * 0.55) * scale * (rng() < 0.5 ? -1 : 1),
    ampZ1: (0.65 + rng() * 0.75) * scale * (rng() < 0.5 ? -1 : 1),
    ampZ2: (0.28 + rng() * 0.35) * scale * (rng() < 0.5 ? -1 : 1),
    freq1: 4.2 + rng() * 1.8,
    freq2: 8.6 + rng() * 3.0,
    freq1Z: 3.8 + rng() * 1.8,
    freq2Z: 7.8 + rng() * 2.8,
    ph1: rng() * TAU,
    ph2: rng() * TAU,
    ph3: rng() * TAU,
    ph4: rng() * TAU,
    twistTurns: (5.8 + rng() * 3.8) * (rng() < 0.5 ? 1 : -1),
  };
}

/* Per-brinicle offsets around the global knobs, each the share a knob moves at variation 1. A separate
   RNG stream, so the jitter moves no placement drawn from the others. */
function makeJitter(seed) {
  const rng = mulberry32((seed ^ 0x7A12D0E5) >>> 0);
  const j = (amp) => (rng() * 2 - 1) * amp;
  return { meander: j(0.25), twist: j(0.3), fringe: j(0.3), riverW: j(0.18), riverL: j(0.22), inner: j(0.45), sheet: rng() };
}
const NO_JITTER = { meander: 0, twist: 0, fringe: 0, riverW: 0, riverL: 0, inner: 0, sheet: 0 };

/* A knob's effective value for one brinicle; the TSL twin is jitterK */
const jitterJS = (knob, variation, j) => knob * Math.max(0, 1 + variation * j);
const jitterK = (uniforms, j) => max(uniforms.variation.mul(j).add(1), 0);

function meanderOffsetJS(t, mp, meanderAmount) {
  const ramp = smoothstepJS(0.0, 0.16, t);
  const sx = mp.ampX1 * Math.sin(t * mp.freq1 + mp.ph1) + mp.ampX2 * Math.sin(t * mp.freq2 + mp.ph2);
  const sz = mp.ampZ1 * Math.sin(t * mp.freq1Z + mp.ph3) + mp.ampZ2 * Math.sin(t * mp.freq2Z + mp.ph4);
  return {
    ox: (mp.leanX * t + sx * ramp) * meanderAmount,
    oz: (mp.leanZ * t + sz * ramp) * meanderAmount,
  };
}

/* Per-brinicle numbers as uniforms, so every tube compiles to one shared shader */
function mpNodes(mp) {
  const a = uniform(new THREE.Vector4(mp.leanX, mp.leanZ, mp.ampX1, mp.ampX2));
  const b = uniform(new THREE.Vector4(mp.ampZ1, mp.ampZ2, mp.freq1, mp.freq2));
  const c = uniform(new THREE.Vector4(mp.freq1Z, mp.freq2Z, mp.ph1, mp.ph2));
  const d = uniform(new THREE.Vector4(mp.ph3, mp.ph4, mp.twistTurns, 0));
  return {
    leanX: a.x, leanZ: a.y, ampX1: a.z, ampX2: a.w, ampZ1: b.x, ampZ2: b.y, freq1: b.z, freq2: b.w,
    freq1Z: c.x, freq2Z: c.y, ph1: c.z, ph2: c.w, ph3: d.x, ph4: d.y, twistTurns: d.z,
  };
}

function meanderOffsetTSL(tNode, mp, uMeanderAmount) {
  const ramp = smoothstep(0.0, 0.16, tNode);
  const sx = sin(tNode.mul(mp.freq1).add(mp.ph1)).mul(mp.ampX1)
    .add(sin(tNode.mul(mp.freq2).add(mp.ph2)).mul(mp.ampX2));
  const sz = sin(tNode.mul(mp.freq1Z).add(mp.ph3)).mul(mp.ampZ1)
    .add(sin(tNode.mul(mp.freq2Z).add(mp.ph4)).mul(mp.ampZ2));
  const ox = tNode.mul(mp.leanX).add(sx.mul(ramp)).mul(uMeanderAmount);
  const oz = tNode.mul(mp.leanZ).add(sz.mul(ramp)).mul(uMeanderAmount);
  return { ox, oz };
}

/* Feeder ridges where a brinicle grows out of the sheet. An arm whose tip would land well inside a lead's
   opening turns away from it, and shortens only when no nearby heading is clear. */
function makeRootSpec({ x, z, seed, shaftRadius, reachScale, rings, segs, ceilingAt, leads }) {
  const rng = mulberry32((seed ^ 0x2007ED15) >>> 0);
  const count = 2 + Math.floor(rng() * 3);
  const base = rng() * TAU;
  const segAngle = TAU / segs;
  const joinR = shaftRadius * 1.6;
  const leadDist = (px, pz) => Math.min(...leads.map((l) => Math.hypot((px - l.x) * 0.65, (pz - l.z) * 1.1) / l.radius));
  // In lead radii; an opening is mostly clear water inside about 0.8
  const floorDist = Math.min(0.8, leadDist(x, z) * 0.9);
  const lobes = [];
  for (let k = 0; k < count; k++) {
    // On a vertex column, and at least two columns wide, so no ridge aliases into a flat strip
    const want = Math.round((base + (k + (rng() - 0.5) * 0.55) * (TAU / count)) / segAngle) * segAngle;
    const full = (2.4 + rng() * 2.6) * reachScale;
    const tipAt = (a, r) => leadDist(x + Math.cos(a) * (joinR + r), z + Math.sin(a) * (joinR + r));
    let ang = want;
    let reach = 0;
    for (const step of [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5]) {
      const a = want + step * segAngle;
      let r = full;
      while (r > 0.8 && tipAt(a, r) < floorDist) r *= 0.8;
      if (r > reach + 1e-6) {
        ang = a;
        reach = r;
      }
      if (r === full) break;
    }
    lobes.push({ ang, reach, width: Math.max(1.8 * segAngle, 0.3 + rng() * 0.16) });
  }
  return {
    rings,
    depth: 1.7 + rng() * 0.9,
    flare: shaftRadius * (0.35 + rng() * 0.25),
    lobes,
    cx: x,
    cz: z,
    ceilingAt,
    // Halo radius; the arms fade out inside it
    radius: joinR + Math.max(...lobes.map((l) => l.reach)) + 1.0,
  };
}

/* Meander and twist live in positionNode. With `root`, the top rings flare and split into
   feeder ridges whose heights come from the drawn ceiling per vertex (aRoot), so tube and sheet join. */
function buildBrinicleGeometry({ seed, length, shaftRadius, rings, segs, broken = false, root = null }) {
  const rng = mulberry32((seed ^ 0xB8141C1E) >>> 0);
  const rootRings = root ? root.rings : 0;
  const t0 = root ? root.depth / length : 0;
  const rows = rootRings + rings + 1;
  const vertCount = rows * (segs + 1);
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const meta = new Float32Array(vertCount * 4); // (t, ridge, rootW, u)
  const rootAttr = new Float32Array(vertCount * 4); // (unscaled ceiling y, hang m, arm reach 0–1, 0)
  const indices = [];

  const phA = rng() * TAU;
  const phB = rng() * TAU;
  const phC = rng() * TAU;
  const phD = rng() * TAU;
  const fluteFreq = 3 + Math.floor(rng() * 3);
  const snapPhase = rng() * TAU;
  const ceilCenter = root ? root.ceilingAt(root.cx, root.cz) : 0;

  const wobbleAt = (t) => 1.0 + 0.15 * Math.sin(t * 15.0 + phC) + 0.10 * Math.sin(t * 31.0 + phD) + 0.06 * Math.cos(t * 53.0 + phA);
  const fluteAt = (theta) => 1.0 + 0.13 * Math.sin(theta * fluteFreq + phB) + 0.08 * Math.cos(theta * (fluteFreq + 2) + phC);
  const trunkR = (t, theta) => {
    const up = root ? 0.6 * (1 - smoothstepJS(t0, t0 + 0.14, t)) ** 2 : 0;
    return Math.max(0.14, shaftRadius * (1 + up) * wobbleAt(t) * fluteAt(theta));
  };
  const lobeAt = (theta) => {
    let L = 0;
    for (const lb of root.lobes) {
      const d = Math.atan2(Math.sin(theta - lb.ang), Math.cos(theta - lb.ang)) / lb.width;
      L = Math.max(L, Math.exp(-d * d) * lb.reach);
    }
    return L;
  };

  const put = (vi, x, y, z, u, t, ridge, rootW, ceilY, hang, arm) => {
    positions[vi * 3] = x;
    positions[vi * 3 + 1] = y;
    positions[vi * 3 + 2] = z;
    uvs[vi * 2] = u;
    uvs[vi * 2 + 1] = t;
    meta.set([t, ridge, rootW, u], vi * 4);
    rootAttr.set([ceilY, hang, arm, 0], vi * 4);
  };

  let armMax = 1e-6;
  for (let iy = 0; iy < rootRings; iy++) {
    const s = iy / rootRings;
    const e = 1 - s;
    const sink = root.depth * s ** 0.8;
    const rootW = 1 - smoothstepJS(0.6, 1.0, s);
    for (let ix = 0; ix <= segs; ix++) {
      const u = ix / segs;
      const theta = u * TAU;
      const joinR = trunkR(t0, theta);
      const rho = joinR + root.flare * e * e + lobeAt(theta) * e ** 1.2;
      const bead = 1 + 0.12 * e * Math.sin(rho * 2.6 + theta * 3.0 + phC);
      const hang = sink * bead - ROOT_EMBED * e ** 8;
      const x = Math.cos(theta) * rho;
      const z = Math.sin(theta) * rho;
      const vi = iy * (segs + 1) + ix;
      put(vi, x, -hang, z, u, sink / length, 0.5, rootW, root.ceilingAt(root.cx + x, root.cz + z), hang, rho - joinR);
      armMax = Math.max(armMax, rho - joinR);
    }
  }
  for (let vi = 0; vi < rootRings * (segs + 1); vi++) rootAttr[vi * 4 + 2] /= armMax;

  for (let k = 0; k <= rings; k++) {
    const t = t0 + (1 - t0) * (k / rings);
    for (let ix = 0; ix <= segs; ix++) {
      const u = ix / segs;
      const theta = u * TAU;
      let r = trunkR(t, theta);
      let yPos = -t * length;
      if (broken && t > 0.86) {
        const bFrac = (t - 0.86) / 0.14;
        const jag = 0.5 + 0.5 * Math.sin(theta * 3.0 + snapPhase) * Math.cos(theta * 5.0 - snapPhase);
        yPos += bFrac * (0.65 * jag - 0.25) * (length * 0.07);
        r *= 1.0 - bFrac * 0.18 * (1 - jag);
      }
      const ridge = clampJS((wobbleAt(t) * fluteAt(theta) - 0.72) / 0.58, 0, 1);
      put((rootRings + k) * (segs + 1) + ix, Math.cos(theta) * r, yPos, Math.sin(theta) * r, u, t, ridge, 0,
        ceilCenter, t * length, 0);
    }
  }

  for (let iy = 0; iy < rows - 1; iy++) {
    for (let ix = 0; ix < segs; ix++) {
      const a = iy * (segs + 1) + ix;
      const b = a + 1;
      const c = a + (segs + 1);
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setAttribute('aMeta', new THREE.BufferAttribute(meta, 4));
  geo.setAttribute('aRoot', new THREE.BufferAttribute(rootAttr, 4));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/* With hasRoot, root rings hang from the drawn ceiling (uMeshY and uInvScaleY undo the mesh transform) and fade into rootShade */
function createBrinicleMaterial({
  baked, uniforms, mp, jitter = NO_JITTER, uTubeProgress, uLength, uCanGround, uKeepBottom, uAgeFade, uFade = uniform(1),
  doubleSided = false, applyDeform = true, lightBuffer = null, lightGain = 0.35, hasRoot = false, uMeshY = null,
  uInvScaleY = null, rootRadius = 1, rootT0 = 0, rootX = 0, // rootT0: tube t where root meets shaft; rootX: m
}) {
  const mat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: true,
    side: doubleSided ? THREE.DoubleSide : THREE.FrontSide,
  });

  const jit = uniform(new THREE.Vector4(jitter.twist, jitter.meander, jitter.inner, jitter.sheet));
  const uRoot = uniform(new THREE.Vector4(rootRadius, rootT0, lightGain, rootX));
  const mpN = applyDeform ? mpNodes(mp) : null;
  const aMeta = attribute('aMeta', 'vec4');
  const t = aMeta.x;
  const ridge = aMeta.y;
  const rootW = aMeta.z;
  const twistK = uniforms.twistAmount.mul(jitterK(uniforms, jit.x));
  const meanderK = uniforms.meanderAmount.mul(jitterK(uniforms, jit.y));

  const tipT = clamp(uTubeProgress, 0.0, 1.0);
  const yFloor = tipT.mul(uLength).add(uKeepBottom.mul(2.0)).negate();
  const yPos = max(positionLocal.y, yFloor);
  const tEff = mix(min(t, tipT), t, uKeepBottom);

  const aboveTip = max(tipT.sub(t), 0.0);
  const bulbU = clamp(aboveTip.div(0.058), 0.0, 1.0);
  const revealed = max(step(0.0001, aboveTip), uKeepBottom);
  const bulbCurve = pow(max(bulbU.mul(float(2.0).sub(bulbU)), 0.0001), 0.5).mul(step(0.0001, aboveTip));
  const grounded = smoothstep(0.93, 1.0, tipT).mul(uCanGround);
  const footFlare = grounded.mul(smoothstep(0.84, 1.0, t)).mul(0.45);
  const keepFootRing = max(revealed, step(0.995, tipT).mul(uCanGround));
  const radScale = mix(max(bulbCurve, uKeepBottom), float(1.0).add(footFlare), grounded).mul(keepFootRing);

  let rad = radScale;
  let yOut = yPos;
  let tBend = tEff;
  let rootHang = null;
  let reveal = null;
  // Rises once the tip has cleared the root, so nothing bright shows on the ice before the shaft does
  const cleared = hasRoot ? smoothstep(uRoot.y.mul(0.8), uRoot.y.mul(1.4), tipT) : float(1);
  if (hasRoot) {
    const aRoot = attribute('aRoot', 'vec4');
    // Roots spread over the first part of the descent, so older tubes show theirs at their age
    const grow = smoothstep(0.0, 0.45, tipT);
    // Emerges from the ice as growth starts, so the first frame shows no full-width plug
    const emerge = smoothstep(0.0, 0.04, tipT);
    const hangScale = grow.mul(0.5).add(0.5).mul(emerge);
    // Arms fade in outward from the trunk; xz never moves, so every vertex keeps its sampled ceiling height
    const front = mix(0.1, 1.2, grow);
    reveal = mix(1.0, smoothstep(front.sub(0.2), front, aRoot.z).oneMinus(), rootW);
    rootHang = aRoot.y.mul(hangScale);
    const yRoot = aRoot.x.mul(uniforms.keelScale).sub(rootHang).sub(uMeshY).mul(uInvScaleY);
    rad = mix(radScale, 1.0, rootW);
    // Never below the tip, or early root rings fold under a shaft that isn't there yet
    yOut = max(mix(yPos, yRoot, rootW), yFloor);
    // Root rings stay where their ceiling heights were sampled
    tBend = tEff.mul(rootW.oneMinus());
  }

  if (applyDeform) {
    const twistAngle = tBend.mul(twistK).mul(mpN.twistTurns);
    const cT = cos(twistAngle);
    const sT = sin(twistAngle);
    const rx0 = positionLocal.x.mul(rad);
    const rz0 = positionLocal.z.mul(rad);
    const rx = rx0.mul(cT).sub(rz0.mul(sT));
    const rz = rx0.mul(sT).add(rz0.mul(cT));

    const { ox, oz } = meanderOffsetTSL(tBend, mpN, meanderK);
    mat.positionNode = vec3(rx.add(ox), yOut, rz.add(oz));
  } else {
    mat.positionNode = vec3(positionLocal.x.mul(rad), yOut, positionLocal.z.mul(rad));
  }

  const wPos = positionWorld;
  const toCam = cameraPosition.sub(wPos);
  const dist = length(toCam);
  const V = toCam.div(max(dist, 0.001));
  const localUV = uv();

  const nBase = normalize(normalWorld);
  let N = nBase;
  if (applyDeform) {
    const fTwist = min(localUV.y, tipT).mul(twistK).mul(mpN.twistTurns);
    const fcT = cos(fTwist);
    const fsT = sin(fTwist);
    N = normalize(vec3(nBase.x.mul(fcT).sub(nBase.z.mul(fsT)), nBase.y, nBase.x.mul(fsT).add(nBase.z.mul(fcT))));
  }
  const facing = abs(dot(N, V));

  // Whole repeats around the tube (u wraps 0 → 1), or the twist spirals a seam across it
  const twistU = localUV.x.mul(2).add(localUV.y.mul(twistK).mul(applyDeform ? 1.35 : 0.4));
  const fibUV = vec2(twistU, localUV.y.mul(5.2));
  const fib1 = texture(baked.frostFiberTex, fibUV);
  const fib2 = texture(baked.frostFiberTex, fibUV.mul(vec2(2, 1.45)).add(vec2(0.31, 0.17)));
  const strands = fib1.r.mul(0.62).add(fib2.g.mul(0.38));

  const colBright = color(ICE_PALETTE.brinicleBright);
  const colPale = color(ICE_PALETTE.briniclePale);
  const colShade = color(ICE_PALETTE.brinicleShade);

  const sky = skyAt(wPos.x);
  const topLight = clamp(N.y.mul(0.24).add(0.86), 0.68, 1.15);

  // Lit gently from outside; most of a strike's light runs down the inside (piped, below)
  const outside = skyAt(wPos.x, 0.45);
  let col = mix(colPale.mul(0.88), colBright, clamp(strands.mul(0.68).add(ridge.mul(0.34)), 0.0, 1.0));
  col = col.mul(topLight).mul(outside.mul(0.7).add(0.62));

  const innerMask = pow(max(facing, 0.0001), 1.65).mul(smoothstep(0.06, 0.20, localUV.y)).mul(uAgeFade);
  const innerBlend = clamp(innerMask.mul(uniforms.coreDarkness).mul(jitterK(uniforms, jit.z)).mul(0.42), 0.0, 0.36);
  col = mix(col, colShade, innerBlend);

  const rim = pow(max(facing.oneMinus(), 0.0001), 1.7);
  const backLight = normalize(N.mul(0.30).sub(vec3(0, 1, 0)));
  const sss = pow(max(saturate(dot(V, backLight)), 0.0001), 2.2).mul(0.35).add(rim.mul(0.62));
  col = col.add(colBright.mul(sss).mul(uniforms.brinicleGlow).mul(outside.mul(0.6).add(0.2)));

  const bulbGlow = smoothstep(tipT.sub(0.085), tipT, localUV.y)
    .mul(smoothstep(0.94, 1.0, tipT).oneMinus())
    .mul(uCanGround)
    .mul(rootW.oneMinus())
    .mul(cleared);
  col = col.add(colBright.mul(bulbGlow).mul(0.28).mul(uniforms.brinicleGlow));

  const sheetNear = smoothstep(35.0, 95.0, dist).oneMinus().mul(rootW.oneMinus());
  // Wobbled by a channel that tiles in v: fibUV wraps several times down the tube
  const su = localUV.x.add(localUV.y.mul(jit.w.mul(0.8).sub(0.4))).add(fib1.g.sub(0.5).mul(0.06));
  const edgeD = (phase) => abs(fract(su.add(0.5 - phase).sub(jit.w)).sub(0.5));
  const d1 = edgeD(0);
  const d2 = edgeD(0.41);
  const lineW = dist.mul(0.00035).add(0.01);
  const sheetLine = smoothstep(lineW.mul(0.3), lineW, d1).oneMinus()
    .add(smoothstep(lineW.mul(0.3), lineW, d2).oneMinus().mul(0.5));
  col = col.add(colBright.mul(sheetLine).mul(sheetNear).mul(0.3));
  const sheetThin = smoothstep(0.04, 0.2, min(d1, d2)).mul(sheetNear).mul(0.1);

  col = mix(col.mul(0.82), col, uAgeFade);

  // Near the sheet the root takes the ceiling's frost color, then fades out where it meets the ice
  let junction = float(0);
  let rootAlpha = float(1);
  if (hasRoot) {
    junction = mix(float(1), smoothstep(0.05, 0.8, rootHang).oneMinus().mul(rootW), cleared);
    // Arms thin out where the ceiling's halo does, so they fade into the frosted underside
    const armFade = smoothstep(uRoot.x.mul(0.45), uRoot.x.mul(0.9), length(positionLocal.xz)).mul(rootW).oneMinus();
    rootAlpha = smoothstep(0.0, 0.3, rootHang).mul(armFade).mul(reveal).mul(smoothstep(0.0, uRoot.y, tipT));
    col = mix(col, rootShade(V, texture(baked.surfaceTex, wPos.xz.mul(1 / 38)), uniforms, sky), junction);

    // Lightning piped from the root down three spiraling brine channels and the lapped edges, strongest through the core
    const cc = fract(twistU.mul(1.5).add(fib1.g.mul(0.25)));
    const channel = smoothstep(0.3, 0.5, cc).mul(smoothstep(0.5, 0.7, cc).oneMinus());
    const streak = channel.mul(0.9).add(sheetLine.mul(0.8)).add(sheetThin.mul(3)).add(0.2);
    const down = exp(max(t.sub(uRoot.y), 0).mul(-1.8));
    const core = pow(max(facing, 0.0001), 1.2).mul(0.7).add(0.3);
    const tip = bulbGlow.mul(0.8).add(1);
    const piped = flashAt(uRoot.w).mul(down).mul(core).mul(streak).mul(tip).mul(uniforms.pipeLight)
      .mul(cleared).mul(junction.oneMinus()).mul(uAgeFade.mul(0.5).add(0.5));
    col = mix(col, SKYLIGHT.flashColor.mul(1.15), clamp(piped.mul(1.1), 0, 0.8));
  }

  if (lightBuffer) {
    col = col.add(lightBuffer.lightAt().mul(hasRoot ? junction.oneMinus().mul(uRoot.z) : uRoot.z));
  }

  const depth = iceFogDepth();
  // Kneed after the root blend, like the ceiling, so root and sheet match where they meet
  const finalCol = fogMix(knee(col), dist, depth).add(dither());
  const edgeAlpha = clamp(facing.mul(1.45).add(strands.mul(0.45)).add(0.48), 0.68, 0.99);
  let alpha = mix(edgeAlpha.sub(sheetThin), 0.97, junction).mul(rootAlpha);
  // The rope writes depth, so an alpha-only fade hides what lies behind it; discarded pixels don't
  let cut = strands.mul(0.6).add(fib1.a.mul(0.4)).greaterThan(uFade);
  alpha = alpha.mul(uFade);
  if (hasRoot) cut = cut.or(rootAlpha.lessThan(0.02));
  mat.colorNode = Fn(() => {
    If(cut, () => {
      Discard();
    });
    return vec4(finalCol, alpha);
  })();

  return mat;
}

/* uJitter is the fringe jitter of the brinicle it rides, set by the caller */
function createGrowthFringe({ baked, uniforms, seed, uJitter }) {
  const rng = mulberry32((seed ^ 0xF8146E) >>> 0);
  const segs = 22;
  const rings = 5;
  const positions = [];
  const uvs = [];
  const spikeAttr = []; // (downFrac, phase, isThreadFin, 0)
  const indices = [];

  const spikeLens = Array.from({ length: segs + 1 }, (_, i) => {
    const a = (i / segs) * TAU;
    return 0.72 + 0.55 * Math.abs(Math.sin(a * 4.0 + rng() * 0.4)) + 0.35 * rng();
  });
  spikeLens[segs] = spikeLens[0];

  const baseH = 2.35;
  for (let iy = 0; iy <= rings; iy++) {
    const v = 1 - iy / rings; // 1 at top collar, 0 at dangling spike tips
    const down = 1 - v;
    for (let ix = 0; ix <= segs; ix++) {
      const u = ix / segs;
      const theta = u * TAU;
      const ruffle = 1.0 + down * (0.24 * Math.sin(theta * 6.0) + 0.16 * Math.cos(theta * 9.0 + 1.2));
      const r = (0.48 + down * 0.44) * ruffle;
      const y = -down * baseH * (0.55 + 0.45 * spikeLens[ix] * down);
      positions.push(Math.cos(theta) * r, y, Math.sin(theta) * r);
      uvs.push(u, v);
      spikeAttr.push(down, u, 0, 0);
    }
  }
  for (let iy = 0; iy < rings; iy++) {
    for (let ix = 0; ix < segs; ix++) {
      const a = iy * (segs + 1) + ix;
      const b = a + 1;
      const c = a + (segs + 1);
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }

  for (let f = 0; f < 2; f++) {
    const ang = f * Math.PI * 0.5 + 0.35;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    const baseV = positions.length / 3;
    const finW = 0.88;
    const finH = 3.2;
    const cols = 4;
    const rows = 4;
    for (let ry = 0; ry <= rows; ry++) {
      const v = 1 - ry / rows;
      const down = 1 - v;
      for (let rx = 0; rx <= cols; rx++) {
        const u = rx / cols;
        const side = (u - 0.5) * 2.0 * finW * (0.65 + 0.45 * down);
        positions.push(ca * side, -down * finH, sa * side);
        uvs.push(u, v);
        spikeAttr.push(down, u * 0.7 + f * 0.3, 1, f * 0.41);
      }
    }
    for (let ry = 0; ry < rows; ry++) {
      for (let rx = 0; rx < cols; rx++) {
        const a = baseV + ry * (cols + 1) + rx;
        const b = a + 1;
        const c = a + (cols + 1);
        const d = c + 1;
        indices.push(a, b, c, b, d, c);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('aSpike', new THREE.Float32BufferAttribute(spikeAttr, 4));
  geo.setIndex(indices);

  const mat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const aSpike = attribute('aSpike', 'vec4');
  const downF = aSpike.x;
  const sPhase = aSpike.y;
  const isFin = aSpike.z;
  const uvShift = aSpike.w;
  const sz = uniforms.fringeSize.mul(jitterK(uniforms, uJitter));

  const uFade = uniform(1);
  const uY = uniform(-10);
  const quiver = wave(0.55, sPhase).mul(0.06).mul(downF).mul(sz);
  // Loose threads trail the surge; the collar stays on the rigid tip
  const trail = CURRENT.surge.mul(surgePull(uY)).mul(downF.mul(downF)).mul(0.55);
  mat.positionNode = vec3(
    positionLocal.x.mul(mix(float(1.0), sz, downF)).add(quiver).add(trail),
    positionLocal.y.mul(sz),
    positionLocal.z.mul(mix(float(1.0), sz, downF)).add(quiver.mul(0.6)),
  );

  const localUV = uv();
  const wPos = positionWorld;
  const dist = length(cameraPosition.sub(wPos));

  const needleFlow = uCycle.mul(round(uniforms.plumeSpeed.mul(PERIOD / 32))).mul(32);
  const fUV = vec2(localUV.x.mul(3).add(uvShift), localUV.y.mul(1.2));
  const fib = texture(baked.frostFiberTex, fUV);
  const fibFine = texture(baked.frostFiberTex, vec2(localUV.x.mul(6).add(uvShift), localUV.y.mul(2.2).add(needleFlow.mul(0.25))));

  const topFade = smoothstep(0.86, 1.0, localUV.y).oneMinus();
  const botFade = smoothstep(0.0, 0.14, localUV.y);
  const curtainAlpha = fib.b.mul(0.65).add(fib.g.mul(0.35)).mul(smoothstep(0.28, 0.72, localUV.y));
  const threadsAlpha = pow(max(fibFine.r, 0.0001), 3.0).mul(smoothstep(0.02, 0.45, localUV.y)).mul(smoothstep(0.45, 0.82, localUV.y).oneMinus()).mul(0.85);
  const finEdge = smoothstep(0.02, 0.22, localUV.x).mul(smoothstep(0.78, 0.98, localUV.x).oneMinus());
  const sideMask = mix(float(1.0), finEdge, isFin);
  const alpha = clamp(curtainAlpha.add(threadsAlpha).mul(topFade).mul(botFade).mul(sideMask).mul(1.25), 0.0, 0.92).mul(uFade);

  const colBright = color(ICE_PALETTE.brinicleBright);
  const colPale = color(ICE_PALETTE.briniclePale);
  const crystalCol = mix(colPale, colBright, fib.g.mul(0.65).add(fibFine.a.mul(0.35)))
    .mul(uniforms.brinicleGlow.mul(0.35).add(0.75));
  const fogged = fogMix(knee(crystalCol.mul(skyAt(wPos.x).mul(0.7).add(0.62))), dist, iceFogDepth()).add(dither());

  mat.colorNode = vec4(fogged, alpha);

  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = 32;
  mesh.frustumCulled = false;
  return {
    mesh,
    uFade,
    uY,
    dispose() {
      geo.dispose();
      mat.dispose();
    },
  };
}

function createTipHaze({ uniforms }) {
  const geo = new THREE.PlaneGeometry(2.1, 3.2, 1, 1);
  const mat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
    side: THREE.DoubleSide,
  });

  const localUV = uv();
  const wPos = positionWorld;
  const dist = length(cameraPosition.sub(wPos));

  // Each noise scrolls whole multiples of its period per clock PERIOD, so the wrap never jumps
  const flow1 = uCycle.mul(round(uniforms.plumeSpeed.mul(0.75 * PERIOD / 16))).mul(16);
  const flow2 = uCycle.mul(round(uniforms.plumeSpeed.mul(1.9 * PERIOD / 32))).mul(32);
  const n1 = tileNoise(vec2(localUV.x.mul(3.0), localUV.y.mul(4.0).add(flow1)), vec2(16, 16));
  const n2 = tileNoise(vec2(localUV.x.mul(6.0).add(5.1), localUV.y.mul(8.0).add(flow2)), vec2(32, 32));
  const smoke = smoothstep(0.28, 0.84, n1.mul(0.6).add(n2.mul(0.4)));

  const dx = abs(localUV.x.sub(0.5)).mul(2.0);
  const radial = smoothstep(0.05, 0.92, dx).oneMinus();
  const topFade = smoothstep(0.84, 1.0, localUV.y).oneMinus();
  const botFade = smoothstep(0.0, 0.72, localUV.y);
  const alpha = smoke.mul(radial).mul(topFade).mul(botFade).mul(uniforms.plumeWispAlpha).mul(haze(dist).g);

  const hazeCol = mix(color(ICE_PALETTE.brinicleShade), color(ICE_PALETTE.briniclePale), smoke.mul(0.55))
    .mul(skyAt(wPos.x).mul(0.7).add(0.62));
  mat.colorNode = vec4(hazeCol, clamp(alpha, 0.0, 0.42));

  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = 38;
  return {
    mesh,
    dispose() {
      geo.dispose();
      mat.dispose();
    },
  };
}

/* Frost river ribbon buffers along a traced path, set 0.12 m over the drawn floor */
function buildRiverGeometry({ floorAt, path, baseLength, baseHalfWidth, widthFactor }) {
  const pts = path.points;
  const widthSegs = 8;

  // Prepend 3 splash-apron rows behind s=0 so the brinicle foot sits inside a snowy frost pool
  const p0 = pts[0];
  const apronPts = [-2.4, -1.5, -0.7].map((backS) => ({
    x: p0.x + p0.dirX * backS,
    z: p0.z + p0.dirZ * backS,
    dirX: p0.dirX,
    dirZ: p0.dirZ,
    nx: p0.nx,
    nz: p0.nz,
    s: backS,
    widthMult: 0.55 + 0.35 * smoothstepJS(-2.4, 0, backS),
  }));
  const allPts = apronPts.concat(pts);
  const rows = allPts.length;
  const cols = widthSegs + 1;
  const vertCount = rows * cols;
  const positions = new Float32Array(vertCount * 3);
  const riverAttr = new Float32Array(vertCount * 4); // (sNorm, sideNorm, edgeJitter, apronMask)
  const indices = [];

  for (let r = 0; r < rows; r++) {
    const pt = allPts[r];
    const sNorm = pt.s / baseLength;
    const growWide = 1.0 + 0.28 * smoothstepJS(0.0, 1.0, sNorm);
    const halfW = baseHalfWidth * pt.widthMult * growWide;
    for (let c = 0; c < cols; c++) {
      const f = (c / widthSegs) * 2 - 1; // −1–1
      const sideNorm = f * widthFactor;
      const wx = pt.x + pt.nx * (sideNorm * halfW);
      const wz = pt.z + pt.nz * (sideNorm * halfW);
      const vi = r * cols + c;
      positions[vi * 3] = wx;
      positions[vi * 3 + 1] = floorAt(wx, wz) + 0.12;
      positions[vi * 3 + 2] = wz;
      riverAttr[vi * 4] = sNorm;
      riverAttr[vi * 4 + 1] = sideNorm;
      riverAttr[vi * 4 + 2] = Math.sin(pt.s * 0.7 + f * 3.1) * 0.5 + 0.5;
      riverAttr[vi * 4 + 3] = pt.s < 0 ? clampJS(1 + pt.s / 2.6, 0, 1) : 1.0;
    }
  }

  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < widthSegs; c++) {
      const a = r * cols + c;
      const b = a + 1;
      const cIdx = a + cols;
      const d = cIdx + 1;
      indices.push(a, cIdx, b, b, cIdx, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aRiver', new THREE.BufferAttribute(riverAttr, 4));
  geo.setIndex(indices);
  return geo;
}

/* widthFactor is the built half-width in units
   of the river's half-width; rwMax caps the riverWidth knob so the fray never reaches the built edge. */
function createFrostRiver({
  baked, floorAt, path, baseLength, baseHalfWidth, uRiverProgress, uniforms,
  aged = false, lightBuffer = null, widthFactor = 1.95, rwMax = widthFactor / 1.45, uFade = uniform(1), jitter = NO_JITTER,
}) {
  const shape = { floorAt, baseLength, baseHalfWidth, widthFactor };
  const endOf = (p) => clampJS(p.totalLength / baseLength, 0.2, 1.56);
  const uEnd = uniform(endOf(path));
  // (length jitter, width jitter, brightness, alpha cap); uniforms, so every river shares one shader
  const uR = uniform(new THREE.Vector4(jitter.riverL, jitter.riverW, aged ? 0.84 : 1, aged ? 0.84 : 0.95));
  const uLightGain = uniform(aged ? 0 : 0.45);

  const mat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });

  const aRiver = attribute('aRiver', 'vec4');
  const sNorm = aRiver.x;
  const sideNorm = aRiver.y;
  const apronMask = aRiver.w;

  const wPos = positionWorld;
  const dist = length(cameraPosition.sub(wPos));

  // World-space rock height, so the frost fills cracks first and climbs over the plates
  const cobSample = texture(baked.rockTex, wPos.xz.mul(1 / 7.5));
  const cobH = cobSample.r;
  const fib1 = texture(baked.frostFiberTex, wPos.xz.mul(1 / 4.0));
  const fib2 = texture(baked.frostFiberTex, wPos.xz.mul(1 / 1.65).add(vec2(0.27, 0.43)));
  const fibers = fib1.r.mul(0.55).add(fib2.r.mul(0.45));
  const tufts = fib1.g.mul(0.58).add(fib2.g.mul(0.42));
  const sparkle = fib2.a;

  const reach = uRiverProgress.mul(uniforms.riverLength).mul(jitterK(uniforms, uR.x));
  const absSide = abs(sideNorm);
  // Jitter first, then the cap, so no width reaches the built edge
  const rw = clamp(uniforms.riverWidth.mul(jitterK(uniforms, uR.y)), 0.25, rwMax);
  const crossNorm = absSide.div(rw);

  const edgeMetric = crossNorm
    .add(tufts.sub(0.5).mul(0.56))
    .add(cobH.sub(0.45).mul(0.32))
    .sub(fibers.mul(0.16));
  const crossMask = smoothstep(0.62, 1.10, edgeMetric).oneMinus();

  const localArrival = max(sNorm, float(-0.04))
    .add(crossNorm.mul(0.08))
    .add(cobH.mul(0.065))
    .sub(tufts.mul(0.095));
  const advanced = smoothstep(localArrival.sub(0.055), localArrival.add(0.028), reach);
  const leadFront = smoothstep(localArrival.sub(0.085), localArrival.sub(0.008), reach)
    .mul(smoothstep(localArrival.add(0.008), localArrival.add(0.085), reach).oneMinus());

  const backFade = smoothstep(0.02, 0.42, apronMask);
  const tailFade = smoothstep(uEnd.sub(0.18), uEnd, sNorm).oneMinus();
  const sideTaper = smoothstep(widthFactor - 0.15, widthFactor, absSide).oneMinus();

  const colRiverWhite = color(ICE_PALETTE.frostRiver);
  const colRiverCyan = color(ICE_PALETTE.briniclePale);
  const centerChannel = smoothstep(0.15, 0.78, crossNorm).oneMinus();
  let col = mix(colRiverWhite, colRiverCyan, centerChannel.mul(0.28).mul(tufts.oneMinus()));
  col = col.add(colRiverWhite.mul(fibers.mul(0.18).add(sparkle.mul(0.10)).add(leadFront.mul(0.35))));
  col = col.mul(uR.z).mul(skyAt(wPos.x).mul(0.5).add(0.55));
  if (lightBuffer) {
    col = col.add(lightBuffer.lightAt().mul(uLightGain));
  }

  const rockPoke = smoothstep(0.58, 0.90, cobH).mul(smoothstep(0.25, 0.85, crossNorm)).mul(0.48);
  const matDensity = clamp(tufts.mul(0.42).add(fibers.mul(0.32)).add(0.48).sub(rockPoke), 0.0, 1.0);
  const alpha = advanced.mul(crossMask).mul(backFade).mul(tailFade).mul(sideTaper).mul(matDensity)
    .mul(smoothstep(0.0, 0.015, uRiverProgress)).mul(uFade);

  // Texture-free bounds where alpha is exactly 0: past the widest fray (texture terms reach −0.584),
  // ahead of the earliest possible front, or past the path's end
  const cull = crossNorm.greaterThan(1.69)
    .or(reach.lessThan(max(sNorm, float(-0.04)).add(crossNorm.mul(0.08)).sub(0.15)))
    .or(sNorm.greaterThan(uEnd));
  const fogged = fogMix(knee(col), dist, iceFogDepth()).add(dither());
  mat.colorNode = Fn(() => {
    If(cull, () => {
      Discard();
    });
    return vec4(fogged, clamp(alpha, 0.0, uR.w));
  })();

  const mesh = new THREE.Mesh(buildRiverGeometry({ ...shape, path }), mat);
  mesh.renderOrder = 7;
  mesh.frustumCulled = false;
  return {
    mesh,
    uEnd,
    rebuild(nextPath) {
      const old = mesh.geometry;
      mesh.geometry = buildRiverGeometry({ ...shape, path: nextPath });
      old.dispose();
      uEnd.value = endOf(nextPath);
    },
    dispose() {
      mesh.geometry.dispose();
      mat.dispose();
    },
  };
}

/* Dorsal shading packs into aArm.w, so no normal buffer is needed */
function buildCrawlerGeometry() {
  const positions = [];
  const armAttr = []; // (radialNorm, armPhase, spotMask, dorsalLight)
  const indices = [];
  const arms = 5;
  const segsPerArm = 7;

  positions.push(0, 0.34, 0);
  armAttr.push(0, 0, 1, 1.0);

  const ringStart = 1;
  const ringCount = arms * 2;
  for (let i = 0; i < ringCount; i++) {
    const a = (i / ringCount) * TAU;
    const isRoot = i % 2 === 0;
    const r = isRoot ? 0.42 : 0.27;
    positions.push(Math.cos(a) * r, isRoot ? 0.22 : 0.14, Math.sin(a) * r);
    armAttr.push(0.20, Math.floor(i / 2) / arms, isRoot ? 0.82 : 0.22, isRoot ? 0.88 : 0.62);
  }
  for (let i = 0; i < ringCount; i++) {
    const next = (i + 1) % ringCount;
    indices.push(0, ringStart + next, ringStart + i);
  }

  for (let arm = 0; arm < arms; arm++) {
    const baseAngle = (arm / arms) * TAU;
    const armPhase = arm / arms;
    const baseVert = positions.length / 3;
    const ca = Math.cos(baseAngle);
    const sa = Math.sin(baseAngle);
    const px = -sa;
    const pz = ca;

    for (let s = 0; s <= segsPerArm; s++) {
      const f = s / segsPerArm;
      const dist = 0.30 + f * 0.96;
      const halfW = (1 - f) * 0.165 + 0.024;
      const h = (1 - f) * 0.21 + 0.03;
      const cx = ca * dist;
      const cz = sa * dist;
      const spot = s % 2 === 1 && f < 0.82 ? 1.0 : 0.0;

      positions.push(cx - px * halfW, 0.03, cz - pz * halfW);
      armAttr.push(f, armPhase, 0, 0.48);
      positions.push(cx, h, cz);
      armAttr.push(f, armPhase, spot, 0.96 - f * 0.15);
      positions.push(cx + px * halfW, 0.03, cz + pz * halfW);
      armAttr.push(f, armPhase, 0, 0.48);
    }

    for (let s = 0; s < segsPerArm; s++) {
      const r0 = baseVert + s * 3;
      const r1 = r0 + 3;
      indices.push(r0, r0 + 1, r1, r0 + 1, r1 + 1, r1);
      indices.push(r0 + 1, r0 + 2, r1 + 1, r0 + 2, r1 + 2, r1 + 1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('aArm', new THREE.Float32BufferAttribute(armAttr, 4));
  geo.setIndex(indices);
  return geo;
}

function projectOntoRiver(wx, wz, path, baseLength, baseHalfWidth) {
  const pts = path.points;
  let bestD2 = 1e9;
  let bestS = 0;
  let bestHalfW = baseHalfWidth;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const dx = wx - p.x;
    const dz = wz - p.z;
    const d2 = dx * dx + dz * dz;
    if (d2 < bestD2) {
      bestD2 = d2;
      bestS = p.s;
      const sNorm = p.s / baseLength;
      bestHalfW = baseHalfWidth * p.widthMult * (1.0 + 0.28 * smoothstepJS(0.0, 1.0, sNorm));
    }
  }
  const dist = Math.sqrt(bestD2);
  return {
    sNorm: bestS / baseLength,
    crossNorm: dist / Math.max(bestHalfW, 0.5),
  };
}

/* Instanced clumps of glowing bottom crawlers: 1 draw call, 6 vertex buffers (WebGPU allows 8) */
function createCrawlerField({ floorAt, heroSites, oldRivers, uniforms, seed, quality, viewSpread, widthFactor = 1.95, rwMax = widthFactor / 1.45 }) {
  const rng = mulberry32((seed ^ 0xC8A01E85) >>> 0);
  const totalCount = quality === 'phone' ? 80 : 156;
  const glowCount = Math.min(totalCount, quality === 'phone' ? 38 : 74);

  const clumps = [];
  for (let h = 0; h < heroSites.length; h++) {
    const pts = heroSites[h].riverPath.points;
    const picks = h === 0 ? [0.05, 0.24, 0.46, 0.68, 0.88] : [0.12, 0.42, 0.74];
    for (let k = 0; k < picks.length; k++) {
      const pi = Math.min(pts.length - 1, Math.floor(picks[k] * (pts.length - 1)));
      const pt = pts[pi];
      const lateral = (rng() - 0.5) * 4.2;
      clumps.push({
        x: pt.x + pt.nx * lateral,
        z: pt.z + pt.nz * lateral,
        spread: 2.2 + rng() * 2.2,
        weight: h === 0 ? 1.8 : 1.0,
      });
    }
  }
  for (let o = 0; o < oldRivers.length; o++) {
    const pts = oldRivers[o].path.points;
    const pt = pts[Math.floor(pts.length * 0.35)];
    if (pt) clumps.push({ x: pt.x, z: pt.z, spread: 3.4, weight: 0.7 });
  }
  for (let i = 0; i < 12; i++) {
    const f = (rng() - 0.5) * 1.8;
    const z = -16 - rng() * 82;
    clumps.push({ x: f * -z * viewSpread, z, spread: 2.8 + rng() * 3.8, weight: 0.85 });
  }

  const totalW = clumps.reduce((acc, c) => acc + c.weight, 0);
  const pickClump = () => {
    let r = rng() * totalW;
    for (let i = 0; i < clumps.length; i++) {
      r -= clumps[i].weight;
      if (r <= 0) return clumps[i];
    }
    return clumps[clumps.length - 1];
  };

  // Heroes first, then old trails; riverIdx counts heroes, then old rivers (−1 is none)
  const rivers = [
    ...heroSites.map((h) => ({ get path() { return h.riverPath; }, baseLen: h.riverBaseLen, halfW: h.riverHalfW,
      uProg: h.uRiverProgress, uFade: h.uFade, uEnd: h.river.uEnd, jit: h.jit })),
    ...oldRivers.map((o) => ({ get path() { return o.path; }, baseLen: o.baseLen, halfW: o.halfW,
      uProg: o.uProgress, uFade: null, uEnd: o.river.uEnd, jit: o.jit })),
  ];
  // Outside these bounds no knob setting can freeze a crawler: the ribbon's built edge and longest path end
  function matchRiver(wx, wz) {
    let riverIdx = -1;
    let sNorm = 2.0;
    let crossNorm = 9.0;
    for (const [from, to] of [[0, heroSites.length], [heroSites.length, rivers.length]]) {
      for (let r = from; r < to; r++) {
        const rv = rivers[r];
        const proj = projectOntoRiver(wx, wz, rv.path, rv.baseLen, rv.halfW);
        if (proj.crossNorm < widthFactor && proj.sNorm < 1.56 && proj.crossNorm < crossNorm) {
          riverIdx = r;
          sNorm = proj.sNorm;
          crossNorm = proj.crossNorm;
        }
      }
      if (riverIdx >= 0) break;
    }
    const siteIdx = riverIdx < 0 ? -2 : riverIdx < heroSites.length ? riverIdx : -1;
    return { siteIdx, riverIdx, sNorm, crossNorm, freezeWeight: riverIdx < 0 ? 0.0 : 1.0 };
  }

  const instPos = new Float32Array(totalCount * 4);    // (x, y, z, scale)
  const instMeta = new Float32Array(totalCount * 4);   // (rotY, hueShift, phase, riverIdx)
  const instFreeze = new Float32Array(totalCount * 4); // (sNorm, crossNorm, freezeWeight, curlBias)
  const instTilt = new Float32Array(totalCount * 4);   // (dy/dx, dy/dz, 0, 0) of the drawn floor
  const records = [];

  for (let i = 0; i < totalCount; i++) {
    const cl = pickClump();
    const ang = rng() * TAU;
    const rad = Math.sqrt(rng()) * cl.spread;
    const wx = cl.x + Math.cos(ang) * rad;
    const wz = cl.z + Math.sin(ang) * rad;
    const scale = 0.42 + rng() * 0.52;
    const rotY = rng() * TAU;
    const hueShift = rng();
    const phase = rng();

    // Shear the body onto the local floor plane, then lift it until no arm (mid or tip) dips under the mesh
    const reachR = 1.26 * scale;
    const y0 = floorAt(wx, wz);
    const slopeX = (floorAt(wx + reachR, wz) - floorAt(wx - reachR, wz)) / (2 * reachR);
    const slopeZ = (floorAt(wx, wz + reachR) - floorAt(wx, wz - reachR)) / (2 * reachR);
    let lift = 0;
    for (let a = 0; a < 5; a++) {
      const armAng = (a / 5) * TAU + rotY;
      for (let f = 0.5; f <= 1; f += 0.5) {
        const ox = Math.cos(armAng) * reachR * f;
        const oz = Math.sin(armAng) * reachR * f;
        lift = Math.max(lift, floorAt(wx + ox, wz + oz) - (y0 + slopeX * ox + slopeZ * oz));
      }
    }

    const rec = matchRiver(wx, wz);

    instPos[i * 4] = wx;
    instPos[i * 4 + 1] = y0 + lift + 0.05;
    instPos[i * 4 + 2] = wz;
    instPos[i * 4 + 3] = scale;

    instMeta[i * 4] = rotY;
    instMeta[i * 4 + 1] = hueShift;
    instMeta[i * 4 + 2] = phase;
    instMeta[i * 4 + 3] = rec.riverIdx;

    instFreeze[i * 4] = rec.sNorm;
    instFreeze[i * 4 + 1] = rec.crossNorm;
    instFreeze[i * 4 + 2] = rec.freezeWeight;
    instFreeze[i * 4 + 3] = rng();

    instTilt[i * 4] = slopeX;
    instTilt[i * 4 + 1] = slopeZ;

    records.push(rec);
  }

  const baseGeo = buildCrawlerGeometry();
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = baseGeo.index;
  geo.setAttribute('position', baseGeo.getAttribute('position'));
  geo.setAttribute('aArm', baseGeo.getAttribute('aArm'));
  geo.setAttribute('aInstPos', new THREE.InstancedBufferAttribute(instPos, 4));
  geo.setAttribute('aInstMeta', new THREE.InstancedBufferAttribute(instMeta, 4));
  geo.setAttribute('aInstFreeze', new THREE.InstancedBufferAttribute(instFreeze, 4));
  geo.setAttribute('aInstTilt', new THREE.InstancedBufferAttribute(instTilt, 4));
  geo.instanceCount = totalCount;

  // Each river's live reach and width, exactly as its ribbon draws them
  const liveRW = (rv) => {
    return clamp(uniforms.riverWidth.mul(jitterK(uniforms, rv.jit.riverW)), 0.25, rwMax);
  };
  const liveReach = (rv) => rv.uProg.mul(uniforms.riverLength).mul(jitterK(uniforms, rv.jit.riverL));

  // Mirrored by frozenAmountJS below; change both together
  const evalFrozen = (aMeta, aFreeze) => {
    const rIdx = aMeta.w;
    const sNorm = aFreeze.x;
    const crossNorm = aFreeze.y;
    let reach = float(0);
    let prog = float(0);
    let rw = float(1);
    let fade = float(0);
    let end = float(0);
    for (let r = 0; r < rivers.length; r++) {
      const rv = rivers[r];
      const sel = step(r - 0.5, rIdx).mul(step(rIdx, r + 0.5));
      reach = reach.add(sel.mul(liveReach(rv)));
      prog = prog.add(sel.mul(rv.uProg));
      rw = mix(rw, liveRW(rv), sel);
      fade = fade.add(rv.uFade ? sel.mul(rv.uFade) : sel);
      end = end.add(sel.mul(rv.uEnd));
    }
    const inWidth = smoothstep(rw.mul(0.82), rw.mul(1.12), crossNorm).oneMinus();
    const sideTaper = smoothstep(widthFactor - 0.15, widthFactor, crossNorm).oneMinus();
    const inLength = smoothstep(end.sub(0.18), end, sNorm).oneMinus();
    // Gated like the ribbon's alpha, so nothing freezes before its river shows
    const reached = smoothstep(sNorm.sub(0.03), sNorm.add(0.08), reach).mul(smoothstep(0.0, 0.015, prog));
    return clamp(reached.mul(inWidth).mul(sideTaper).mul(inLength).mul(fade).mul(aFreeze.z), 0.0, 1.0);
  };

  function frozenAmountJS(rec, prog, fade) {
    if (rec.riverIdx < 0) return 0;
    const rv = rivers[rec.riverIdx];
    const v = uniforms.variation.value;
    const rw = clampJS(jitterJS(uniforms.riverWidth.value, v, rv.jit.riverW), 0.25, rwMax);
    const inWidth = 1 - smoothstepJS(rw * 0.82, rw * 1.12, rec.crossNorm);
    const sideTaper = 1 - smoothstepJS(widthFactor - 0.15, widthFactor, rec.crossNorm);
    const end = rv.uEnd.value;
    const inLength = 1 - smoothstepJS(end - 0.18, end, rec.sNorm);
    const reached = smoothstepJS(rec.sNorm - 0.03, rec.sNorm + 0.08, prog * jitterJS(uniforms.riverLength.value, v, rv.jit.riverL))
      * smoothstepJS(0, 0.015, prog);
    return clampJS(reached * inWidth * sideTaper * inLength * fade * rec.freezeWeight, 0, 1);
  }

  const mat = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide });
  const aArm = attribute('aArm', 'vec4');
  const aPos = attribute('aInstPos', 'vec4');
  const aMeta = attribute('aInstMeta', 'vec4');
  const aFreeze = attribute('aInstFreeze', 'vec4');
  const aTilt = attribute('aInstTilt', 'vec4');

  const radF = aArm.x;
  const armPhase = aArm.y;
  const spotMask = aArm.z;
  const dorsal = aArm.w;

  const frozen = evalFrozen(aMeta, aFreeze);
  const alive = frozen.oneMinus();

  const instPhase = aMeta.z;
  const sway = wave(0.28, armPhase.add(instPhase)).mul(radF).mul(alive);
  const crawlLift = max(wave(0.56, armPhase.add(instPhase).add(0.25)).mul(0.07).mul(radF).mul(alive), 0.0);
  const curlUp = pow(max(radF, 0.001), 1.6).mul(float(0.46).add(aFreeze.w.mul(0.24))).mul(frozen);
  const curlIn = float(1.0).sub(pow(max(radF, 0.001), 1.75).mul(0.28).mul(frozen));

  const lx = positionLocal.x.mul(curlIn).add(sway.mul(0.08));
  const ly = positionLocal.y.add(crawlLift).add(curlUp);
  const lz = positionLocal.z.mul(curlIn).add(sway.mul(0.08));

  const rotY = aMeta.x;
  const cR = cos(rotY);
  const sR = sin(rotY);
  const rx = lx.mul(cR).sub(lz.mul(sR)).mul(aPos.w);
  const rz = lx.mul(sR).add(lz.mul(cR)).mul(aPos.w);
  const ry = ly.mul(aPos.w).add(aTilt.x.mul(rx)).add(aTilt.y.mul(rz));
  mat.positionNode = vec3(aPos.x.add(rx), aPos.y.add(ry), aPos.z.add(rz));

  const wPos = positionWorld;
  const dist = length(cameraPosition.sub(wPos));

  const colMint = color(ICE_PALETTE.critterMint);
  const colPink = color(ICE_PALETTE.critterPink);
  const colViolet = color(ICE_PALETTE.critterViolet);
  const colFrost = color(ICE_PALETTE.frostRiver);

  const hueShift = aMeta.y;
  const bodyTint = mix(mix(colMint, colViolet, smoothstep(0.15, 0.65, hueShift)), colPink, smoothstep(0.55, 0.95, hueShift));
  const accentTint = mix(colPink, colMint, smoothstep(0.35, 0.85, hueShift));
  // Per-instance, so fragments never rerun the river loop
  const fFrozen = varying(frozen);
  const pulse = varying(wave(0.19, instPhase).mul(0.18).add(0.88));
  const bioCol = mix(bodyTint.mul(0.76), accentTint.mul(1.12), spotMask).mul(dorsal.mul(0.55).add(0.45)).mul(pulse);
  const aliveGlow = bioCol.mul(mix(float(0.05), float(1.08), fFrozen.oneMinus()));
  const frostCoat = colFrost.mul(dorsal.mul(0.35).add(0.62)).mul(skyAt(aPos.x).mul(0.5).add(0.55));
  const surfaceCol = mix(aliveGlow, frostCoat, fFrozen.mul(0.86));

  mat.colorNode = vec4(fogMix(surfaceCol, dist, iceFogDepth()), 1);

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'bottom-crawlers';
  mesh.frustumCulled = false;

  // Hero-river and foreground crawlers get the light-buffer glows first, so freezing visibly puts them out
  const glowOrder = Array.from({ length: totalCount }, (_, i) => i).sort((a, b) => {
    const scoreA = (records[a].siteIdx >= 0 ? -100 : 0) - instPos[a * 4 + 2];
    const scoreB = (records[b].siteIdx >= 0 ? -100 : 0) - instPos[b * 4 + 2];
    return scoreA - scoreB;
  });
  const glowPosArr = new Float32Array(glowCount * 4);
  const glowMetaArr = new Float32Array(glowCount * 4);
  const glowFreezeArr = new Float32Array(glowCount * 4);
  function copyGlows() {
    for (let i = 0; i < glowCount; i++) {
      const src = glowOrder[i] * 4;
      const dst = i * 4;
      for (let k = 0; k < 4; k++) {
        glowPosArr[dst + k] = instPos[src + k];
        glowMetaArr[dst + k] = instMeta[src + k];
        glowFreezeArr[dst + k] = instFreeze[src + k];
      }
    }
  }
  copyGlows();

  const quad = new THREE.PlaneGeometry(1, 1);
  const glowGeo = new THREE.InstancedBufferGeometry();
  glowGeo.index = quad.index;
  glowGeo.setAttribute('position', quad.getAttribute('position'));
  glowGeo.setAttribute('uv', quad.getAttribute('uv'));
  glowGeo.setAttribute('aInstPos', new THREE.InstancedBufferAttribute(glowPosArr, 4));
  glowGeo.setAttribute('aInstMeta', new THREE.InstancedBufferAttribute(glowMetaArr, 4));
  glowGeo.setAttribute('aInstFreeze', new THREE.InstancedBufferAttribute(glowFreezeArr, 4));
  glowGeo.instanceCount = glowCount;

  const glowMat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const gPos = attribute('aInstPos', 'vec4');
  const gMeta = attribute('aInstMeta', 'vec4');
  const gFreeze = attribute('aInstFreeze', 'vec4');
  const gFrozen = evalFrozen(gMeta, gFreeze);
  const gAlive = gFrozen.oneMinus();
  const gSize = gPos.w.mul(4.8);
  glowMat.positionNode = vec3(
    gPos.x.add(positionLocal.x.mul(gSize)),
    gPos.y.add(0.45).add(positionLocal.y.mul(gSize)),
    gPos.z,
  );
  const gHue = gMeta.y;
  const gCol = mix(mix(colMint, colViolet, smoothstep(0.15, 0.65, gHue)), colPink, smoothstep(0.55, 0.95, gHue));
  const gPulse = wave(0.19, gMeta.z).mul(0.18).add(0.88);
  const gStrength = mix(float(0.01), float(0.42), gAlive).mul(gPulse);
  // Constant across the quad, so the river loop runs per vertex
  const gTint = varying(gCol.mul(gStrength));
  glowMat.colorNode = vec4(gTint.mul(disc(3.2)), 1);

  const glowMesh = new THREE.Mesh(glowGeo, glowMat);
  glowMesh.name = 'bottom-crawler-glows';
  glowMesh.frustumCulled = false;

  /* Same 0.5 cut on the shader's freeze amount; a site's total is everything its full river catches */
  function countFrozenForSite(siteIndex, riverProg, siteFade) {
    let totalOnSite = 0;
    let frozenOnSite = 0;
    for (let i = 0; i < records.length; i++) {
      const rec = records[i];
      if (rec.siteIdx !== siteIndex || frozenAmountJS(rec, 1, 1) < 0.5) continue;
      totalOnSite += 1;
      if (frozenAmountJS(rec, riverProg, siteFade) >= 0.5) frozenOnSite += 1;
    }
    return { frozenOnSite, totalOnSite };
  }

  /* Re-matches every crawler after the rivers are re-traced; crawlers stay where they are */
  function refreshFreeze() {
    for (let i = 0; i < totalCount; i++) {
      const rec = matchRiver(instPos[i * 4], instPos[i * 4 + 2]);
      records[i] = rec;
      instMeta[i * 4 + 3] = rec.riverIdx;
      instFreeze[i * 4] = rec.sNorm;
      instFreeze[i * 4 + 1] = rec.crossNorm;
      instFreeze[i * 4 + 2] = rec.freezeWeight;
    }
    copyGlows();
    for (const g of [geo, glowGeo]) {
      g.getAttribute('aInstMeta').needsUpdate = true;
      g.getAttribute('aInstFreeze').needsUpdate = true;
    }
  }

  return {
    mesh,
    glowMesh,
    countFrozenForSite,
    refreshFreeze,
    dispose() {
      baseGeo.dispose();
      geo.dispose();
      mat.dispose();
      quad.dispose();
      glowGeo.dispose();
      glowMat.dispose();
    },
  };
}

/* Placements follow the drawn surfaces: surfaces.floorAt, and surfaces.ceilingAt times keelScale. */
export function createBrinicleSystem({ baked, surfaces, uniforms, seed = ICE_DEFAULTS.seed, quality = 'desktop', lightBuffer = null, viewSpread = ICE_DEFAULTS.viewSpread }) {
  const group = new THREE.Group();
  group.name = 'ice-brinicles';
  const lightGroup = new THREE.Group();
  lightGroup.name = 'ice-brinicle-lights';

  const rng = mulberry32((seed ^ 0x991C1E5) >>> 0);
  const rings = quality === 'phone' ? 46 : 72;
  const segs = quality === 'phone' ? 24 : 36;
  const rootRings = quality === 'phone' ? 8 : 12;
  const disposables = [];
  const { floorAt } = surfaces;
  const ceilAt = (x, z) => surfaces.ceilingAt(x, z) * uniforms.keelScale.value;
  // The fray reaches 1.45× the river half-width, so the riverWidth cap keeps it inside the built ribbon
  const widthFactor = quality === 'phone' ? 1.45 : 1.95;
  const riverShape = { widthFactor, rwMax: widthFactor / 1.45 };
  // Turn limit from the desktop ribbon's widest half-width, so both qualities trace the same rivers
  const halfWidthMaxOf = (halfW) => halfW * 1.2 * 1.28 * 1.95;
  const meander0 = uniforms.meanderAmount.value;
  const variation0 = uniforms.variation.value;
  // Past the ceiling's ROOT_SLOTS a tube draws without a frost patch
  const rootSlotAt = (i) => surfaces.roots[i] ?? { value: new THREE.Vector4() };
  const rootSpec = (x, z, rootSeed, shaftRadius, reachScale, ringCount, segCount) => makeRootSpec({
    x, z, seed: rootSeed, shaftRadius, reachScale, rings: ringCount, segs: segCount, ceilingAt: surfaces.ceilingAt, leads: baked.leads,
  });

  // f is a share of the screen's half-width at the site's distance, so sites spread across any viewport
  const xLimit = ICE_DEFAULTS.spanX / 2 - 40;
  const across = (f, z) => clampJS(f * -z * viewSpread, -xLimit, xLimit);
  const heroDefs = [
    { f: 0.34 + (rng() - 0.5) * 0.08, z: -41 + (rng() - 0.5) * 2.8, riverBaseLen: 29, riverHalfW: 2.35 },
    { f: -0.5 + (rng() - 0.5) * 0.08, z: -51 + (rng() - 0.5) * 3.6, riverBaseLen: 30, riverHalfW: 2.45 },
    { f: 0.66 + (rng() - 0.5) * 0.08, z: -59 + (rng() - 0.5) * 3.8, riverBaseLen: 31, riverHalfW: 2.50 },
  ].map((d) => ({ ...d, x: across(d.f, d.z) }));

  const heroSites = heroDefs.map((def, idx) => {
    const mp = makeMeanderParams(seed + idx * 193 + 17, 1.0);
    const jit = makeJitter(seed + idx * 193 + 17);
    const foot = meanderOffsetJS(1.0, mp, jitterJS(meander0, variation0, jit.meander));
    const footX = def.x + foot.ox;
    const footZ = def.z + foot.oz;
    const ceilY = ceilAt(def.x, def.z);
    const floorY = floorAt(footX, footZ);
    const spanLen = Math.max(8, ceilY - floorY + 0.1);
    const reachRoll = rng();
    const shaftRadius = 0.64 + rng() * 0.16;
    const root = rootSpec(def.x, def.z, seed + idx * 57 + 3, shaftRadius, 0.85 + reachRoll * 0.3, rootRings, segs);
    const uMeshY = uniform(ceilY);
    const uInvScaleY = uniform(1);

    const uTubeProgress = uniform(0);
    const uLength = uniform(spanLen);
    const uCanGround = uniform(1);
    const uKeepBottom = uniform(0);
    const uAgeFade = uniform(1);
    const uRiverProgress = uniform(0);
    const uFade = uniform(1);

    const tubeGeo = buildBrinicleGeometry({
      seed: seed + idx * 131 + 7,
      length: spanLen,
      shaftRadius,
      rings,
      segs,
      broken: false,
      root,
    });
    const tubeMat = createBrinicleMaterial({
      baked, uniforms, mp, jitter: jit, uTubeProgress, uLength, uCanGround, uKeepBottom, uAgeFade, uFade,
      doubleSided: false, applyDeform: true, lightBuffer, hasRoot: true, uMeshY, uInvScaleY, rootRadius: root.radius,
      rootT0: root.depth / spanLen, rootX: def.x,
    });
    const tubeMesh = new THREE.Mesh(tubeGeo, tubeMat);
    tubeMesh.frustumCulled = false;
    group.add(tubeMesh);
    disposables.push(tubeGeo, tubeMat);

    // Traced on the analytic floor so both quality grids give one course; ribbon heights come from the drawn mesh
    const traceOpts = {
      maxLength: def.riverBaseLen * 1.56,
      stepLen: 0.9,
      fallbackAngle: idx === 0 ? Math.PI * 0.82 : Math.PI * (0.65 + idx * 0.25),
      halfWidthMax: halfWidthMaxOf(def.riverHalfW),
    };
    const traceSeed = seed + idx * 311 + 5;
    const riverPath = traceDownhillPath(footX, footZ, baked.floorFlowAt, traceSeed, traceOpts);
    const river = createFrostRiver({
      baked,
      floorAt,
      path: riverPath,
      baseLength: def.riverBaseLen,
      baseHalfWidth: def.riverHalfW,
      uRiverProgress,
      uniforms,
      aged: false,
      lightBuffer,
      uFade,
      jitter: jit,
      ...riverShape,
    });
    group.add(river.mesh);
    disposables.push(river);

    return {
      x: def.x,
      z: def.z,
      mp,
      jit,
      rootSlot: rootSlotAt(idx),
      rootRadius: root.radius,
      rootT0: root.depth / spanLen,
      uMeshY,
      uInvScaleY,
      tubeLen: spanLen,
      footX,
      footZ,
      ceilY,
      floorY,
      spanLen,
      riverBaseLen: def.riverBaseLen,
      riverHalfW: def.riverHalfW,
      riverPath,
      riverFootX: footX,
      riverFootZ: footZ,
      traceSeed,
      traceOpts,
      river,
      uTubeProgress,
      uRiverProgress,
      uFade,
      tubeMesh,
      riverMesh: river.mesh,
      progress: 0,
      finished: false,
    };
  });

  const uActiveFringeJ = uniform(0);
  const activeFringe = createGrowthFringe({ baked, uniforms, seed: seed + 701, uJitter: uActiveFringeJ });
  group.add(activeFringe.mesh);
  disposables.push(activeFringe);

  const shimmerGeoW = 6.5;
  const shimmerGeoH = 3.5;
  const shimmer = createShimmer({
    width: shimmerGeoW,
    height: shimmerGeoH,
    dir: -1,
    strength: uniforms.plumeShimmer.value,
    scale: 2.0,
    speed: uniforms.plumeSpeed.value,
  });
  group.add(shimmer.mesh);
  disposables.push(shimmer);

  const tipHaze = createTipHaze({ uniforms });
  group.add(tipHaze.mesh);
  disposables.push(tipHaze);

  const bgSpecs = [
    { f: -0.22, z: -74, kind: 'grounded' },
    { f: 0.86, z: -84, kind: 'dripping', age: 0.66 },
    { f: -0.82, z: -96, kind: 'broken', age: 0.54 },
    { f: 0.12, z: -112, kind: 'grounded' },
    { f: -0.48, z: -128, kind: 'dripping', age: 0.45 },
    { f: 0.5, z: -138, kind: 'broken', age: 0.40 },
    { f: -0.95, z: -154, kind: 'grounded' },
    { f: 0.92, z: -172, kind: 'dripping', age: 0.76 },
  ].map((s) => ({ ...s, x: across(s.f, s.z) }));

  const bgTubes = [];
  const bgDrippers = [];
  const oldRivers = [];
  for (let i = 0; i < bgSpecs.length; i++) {
    const s = bgSpecs[i];
    const bx = s.x + (rng() - 0.5) * 5.0;
    const bz = s.z + (rng() - 0.5) * 6.0;
    const mp = makeMeanderParams(seed + 400 + i * 97, 0.95);
    const jit = makeJitter(seed + 400 + i * 97);
    const footOff = meanderOffsetJS(1.0, mp, jitterJS(meander0, variation0, jit.meander));
    const ceilY = ceilAt(bx, bz);
    const floorY = floorAt(bx + footOff.ox, bz + footOff.oz);
    const fullSpan = Math.max(10, ceilY - floorY + 0.1);
    const broken = s.kind === 'broken';
    const len = broken ? fullSpan * s.age : fullSpan;
    const dripping = s.kind === 'dripping';

    const uProg = uniform(s.kind === 'grounded' ? 1.0 : broken ? 1.0 : s.age);
    const uLen = uniform(len);
    const uCanG = uniform(s.kind === 'grounded' ? 1.0 : 0.0);
    const uKeepB = uniform(broken ? 1.0 : 0.0);
    const uAge = uniform(s.kind === 'grounded' ? 0.65 : broken ? 0.55 : 0.92);
    const uFade = dripping ? uniform(1) : null;
    const uMeshY = uniform(ceilY);
    const uInvScaleY = uniform(1);

    const reachRoll = rng();
    const shaftRadius = 0.58 + rng() * 0.24;
    const root = rootSpec(bx, bz, seed + 600 + i * 61, shaftRadius, 0.8 + reachRoll * 0.3, Math.round(rootRings * 0.7), Math.round(segs * 0.75));
    const geo = buildBrinicleGeometry({
      seed: seed + 500 + i * 73,
      length: len,
      shaftRadius,
      rings: Math.round(rings * 0.65),
      segs: Math.round(segs * 0.75),
      broken,
      root,
    });
    const mat = createBrinicleMaterial({
      baked, uniforms, mp, jitter: jit, uTubeProgress: uProg, uLength: uLen, uCanGround: uCanG,
      uKeepBottom: uKeepB, uAgeFade: uAge, uFade: uFade ?? uniform(1), doubleSided: broken, applyDeform: true,
      // Read at zero gain, so background tubes share the heroes' shader
      lightBuffer, lightGain: 0, hasRoot: true, uMeshY, uInvScaleY, rootRadius: root.radius, rootT0: root.depth / len, rootX: bx,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    group.add(mesh);
    disposables.push(geo, mat);
    const rootSlot = rootSlotAt(heroSites.length + i);
    rootSlot.value.set(bx, bz, root.radius, dripping ? 0 : 1);
    const tube = {
      mesh, x: bx, z: bz, mp, jit, kind: s.kind, tubeLen: len, lenShare: broken ? s.age : 1, span: fullSpan, ceilY,
      oldRiver: null, uMeshY, uInvScaleY, rootSlot, rootRadius: root.radius, rootT0: root.depth / len,
    };
    bgTubes.push(tube);

    if (s.kind === 'grounded') {
      const oldLen = 22 + rng() * 10;
      const oldHalfW = 2.0 + rng() * 0.7;
      const footX = bx + footOff.ox;
      const footZ = bz + footOff.oz;
      const traceOpts = { maxLength: oldLen * 1.4, stepLen: 1.1, fallbackAngle: rng() * TAU, halfWidthMax: halfWidthMaxOf(oldHalfW) };
      const traceSeed = seed + 800 + i * 53;
      const oldPath = traceDownhillPath(footX, footZ, baked.floorFlowAt, traceSeed, traceOpts);
      const uProgress = uniform(0.88 + rng() * 0.12);
      const river = createFrostRiver({
        baked,
        floorAt,
        path: oldPath,
        baseLength: oldLen,
        baseHalfWidth: oldHalfW,
        uRiverProgress: uProgress,
        uniforms,
        aged: true,
        lightBuffer,
        jitter: jit,
        ...riverShape,
      });
      group.add(river.mesh);
      disposables.push(river);
      const old = {
        path: oldPath, baseLen: oldLen, halfW: oldHalfW, river, uProgress, jit, traceSeed, traceOpts, riverFootX: footX, riverFootZ: footZ,
      };
      oldRivers.push(old);
      tube.oldRiver = old;
    } else if (dripping) {
      const bgHaze = createTipHaze({ uniforms });
      const bgFringe = createGrowthFringe({ baked, uniforms, seed: seed + 1100 + i * 41, uJitter: uniform(jit.fringe) });
      group.add(bgFringe.mesh);
      group.add(bgHaze.mesh);
      disposables.push(bgFringe, bgHaze);
      bgDrippers.push({ tube, uProg, uFade, mp, jit, haze: bgHaze, fringe: bgFringe, cycle: s.age });
    } else if (broken) {
      const stubLen = 2.8 + rng() * 2.4;
      const stubMp = makeMeanderParams(seed + 920 + i * 37, 0);
      const stubGeo = buildBrinicleGeometry({
        seed: seed + 900 + i * 37,
        length: stubLen,
        shaftRadius: 0.44,
        rings: 12,
        segs: 12,
        broken: true,
      });
      const stubMat = createBrinicleMaterial({
        baked, uniforms, mp: stubMp, uTubeProgress: uniform(1.0), uLength: uniform(stubLen),
        uCanGround: uniform(0), uKeepBottom: uniform(1), uAgeFade: uniform(0.5),
        doubleSided: true, applyDeform: false, lightBuffer: null,
      });
      const stub = new THREE.Mesh(stubGeo, stubMat);
      const sx = bx + footOff.ox * 0.5 + (rng() - 0.5) * 3.0;
      const sz = bz + footOff.oz * 0.5 + (rng() - 0.5) * 2.4;
      stub.rotation.set(Math.PI * 0.46, rng() * TAU, (rng() - 0.5) * 0.3);
      // Re-pitch the axis to follow the drawn floor between both ends, keeping its heading and spin
      const axis = new THREE.Vector3(0, -stubLen, 0).applyEuler(stub.rotation);
      const fA = floorAt(sx, sz);
      const fB = floorAt(sx + axis.x, sz + axis.z);
      const want = new THREE.Vector3(axis.x, fB - fA, axis.z).normalize();
      stub.quaternion.premultiply(new THREE.Quaternion().setFromUnitVectors(axis.normalize(), want));
      stub.position.set(sx, fA + 0.28, sz);
      group.add(stub);
      disposables.push(stubGeo, stubMat);
    }
  }

  const crawlers = createCrawlerField({ floorAt, heroSites, oldRivers, uniforms, seed, quality, viewSpread, ...riverShape });
  group.add(crawlers.mesh);
  lightGroup.add(crawlers.glowMesh);
  disposables.push(crawlers);

  /* Roots hang from the drawn ceiling and grounded feet stand on the drawn floor; tubes stretch in y to span them */
  function layoutAll() {
    const mAmt = uniforms.meanderAmount.value;
    const v = uniforms.variation.value;
    for (const site of heroSites) {
      const foot = meanderOffsetJS(1.0, site.mp, jitterJS(mAmt, v, site.jit.meander));
      site.footX = site.x + foot.ox;
      site.footZ = site.z + foot.oz;
      site.ceilY = ceilAt(site.x, site.z);
      site.floorY = floorAt(site.footX, site.footZ);
      site.spanLen = Math.max(8, site.ceilY - site.floorY + 0.1);
      site.tubeMesh.position.set(site.x, site.ceilY, site.z);
      site.tubeMesh.scale.y = site.spanLen / site.tubeLen;
      site.uMeshY.value = site.ceilY;
      site.uInvScaleY.value = 1 / site.tubeMesh.scale.y;
      // Until the debounced re-trace, the river slides with the foot
      site.riverMesh.position.set(site.footX - site.riverFootX, 0, site.footZ - site.riverFootZ);
    }
    for (const t of bgTubes) {
      t.ceilY = ceilAt(t.x, t.z);
      t.mesh.position.set(t.x, t.ceilY, t.z);
      const foot = meanderOffsetJS(1.0, t.mp, jitterJS(mAmt, v, t.jit.meander));
      t.footX = t.x + foot.ox;
      t.footZ = t.z + foot.oz;
      t.span = Math.max(10, t.ceilY - floorAt(t.footX, t.footZ) + 0.1);
      t.mesh.scale.y = (t.span * t.lenShare) / t.tubeLen;
      t.uMeshY.value = t.ceilY;
      t.uInvScaleY.value = 1 / t.mesh.scale.y;
      if (t.kind === 'grounded') t.oldRiver.river.mesh.position.set(t.footX - t.oldRiver.riverFootX, 0, t.footZ - t.oldRiver.riverFootZ);
    }
  }

  function retraceRivers() {
    for (const site of heroSites) {
      site.riverPath = traceDownhillPath(site.footX, site.footZ, baked.floorFlowAt, site.traceSeed, site.traceOpts);
      site.river.rebuild(site.riverPath);
      site.riverFootX = site.footX;
      site.riverFootZ = site.footZ;
      site.riverMesh.position.set(0, 0, 0);
    }
    for (const t of bgTubes) {
      if (t.kind !== 'grounded') continue;
      const old = t.oldRiver;
      old.path = traceDownhillPath(t.footX, t.footZ, baked.floorFlowAt, old.traceSeed, old.traceOpts);
      old.river.rebuild(old.path);
      old.riverFootX = t.footX;
      old.riverFootZ = t.footZ;
      old.river.mesh.position.set(0, 0, 0);
    }
    crawlers.refreshFreeze();
  }

  let layoutKeel = uniforms.keelScale.value;
  let layoutMeander = meander0;
  let layoutVariation = variation0;
  let meanderMovedAt = -1;
  layoutAll();

  // Rivers re-trace only once the meander and variation knobs rest 0.25 s, never mid-drag
  function syncLayout() {
    const ks = uniforms.keelScale.value;
    const m = uniforms.meanderAmount.value;
    const v = uniforms.variation.value;
    if (ks !== layoutKeel || m !== layoutMeander || v !== layoutVariation) {
      if (m !== layoutMeander || v !== layoutVariation) meanderMovedAt = performance.now();
      layoutKeel = ks;
      layoutMeander = m;
      layoutVariation = v;
      layoutAll();
    }
    if (meanderMovedAt >= 0 && performance.now() - meanderMovedAt >= 250) {
      meanderMovedAt = -1;
      retraceRivers();
    }
  }

  let activeIdx = 0;
  const state = {
    activeSite: 0,
    progress: 0,
    beat: 'descending',
    tubeProgress: 0,
    webProgress: 0,
    riverProgress: 0,
    critterFrozen: 0,
    frozenCount: 0,
    completedCount: 0,
  };

  function resetSite(site) {
    site.progress = 0;
    site.finished = false;
    site.uTubeProgress.value = 0;
    site.uRiverProgress.value = 0;
    site.uFade.value = 1;
  }

  function decodeBeats(p) {
    const tEnd = ICE_DEFAULTS.tubePhaseEnd;
    const tcEnd = ICE_DEFAULTS.touchPhaseEnd;
    const rEnd = ICE_DEFAULTS.riverPhaseEnd;
    const tubeP = clampJS(p / tEnd, 0, 1);
    const touchP = clampJS((p - tEnd) / (tcEnd - tEnd), 0, 1);
    let riverP = 0;
    if (p > tEnd) {
      if (p <= tcEnd) {
        riverP = touchP * 0.06;
      } else {
        riverP = 0.06 + 0.94 * clampJS((p - tcEnd) / (rEnd - tcEnd), 0, 1);
      }
    }
    const beat = p < tEnd ? 'descending' : p < tcEnd ? 'touchdown' : p < rEnd ? 'frost river' : 'holding';
    return { tubeP, touchP, riverP, beat };
  }

  function applySiteProgress(site) {
    const beats = decodeBeats(site.progress);
    site.uTubeProgress.value = beats.tubeP;
    site.uRiverProgress.value = beats.riverP;
    return beats;
  }

  /* The finished slot that grows next dissolves (crawlers thaw with it) across the active site's hold beat,
     so it is gone when its growth restarts; derived from progress, so scrubbing and pausing stay consistent */
  function syncFades() {
    const active = heroSites[activeIdx];
    const next = heroSites[(activeIdx + 1) % heroSites.length];
    for (const site of heroSites) {
      site.uFade.value = site === next && site.finished ? 1 - smoothstepJS(0.9, 1.0, active.progress) : 1;
      const shown = site.uFade.value > 0.001;
      site.tubeMesh.visible = shown && site.progress > 0.001;
      site.riverMesh.visible = shown && site.uRiverProgress.value > 0.001;
      site.rootSlot.value.set(site.x, site.z, site.rootRadius,
        site.tubeMesh.visible ? site.uFade.value * rootGrowJS(site.uTubeProgress.value) : 0);
    }
  }

  /* Brine leaving a fixed tip is carried off by the water: what sits h m below has sunk for h / fall s, so it has
     drifted by the surge now minus the surge then. A quad hung from (x, top) leans to match at its bottom edge. */
  function hangInSurge(mesh, x, top, z, h) {
    const fall = 0.45 + 0.55 * uniforms.plumeSpeed.value;
    const yMid = top - h * 0.5;
    // Capped under half a surge period: a whole period's lag would cancel and freeze a tall plume
    const ago = Math.min(h / fall, 0.35 / CURRENT.surgeHz.value);
    const drift = surgeJS(yMid) - surgeJS(yMid, ago);
    const lean = Math.asin(clampJS(drift / Math.max(h, 0.1), -0.5, 0.5));
    mesh.rotation.z = lean;
    mesh.position.set(x + Math.sin(lean) * h * 0.5, top - Math.cos(lean) * h * 0.5, z);
  }

  function updatePlumeAndFringe(site, tubeP, touchP, riverP) {
    const mAmt = jitterJS(uniforms.meanderAmount.value, uniforms.variation.value, site.jit.meander);
    const tipOff = meanderOffsetJS(tubeP, site.mp, mAmt);
    uActiveFringeJ.value = site.jit.fringe;
    const tipX = site.x + tipOff.ox;
    const tipZ = site.z + tipOff.oz;
    const tipY = site.ceilY - tubeP * site.spanLen;
    const availH = Math.max(0, tipY - site.floorY);

    const showFringe = site.progress > 0.012 && tubeP < 0.995 && uniforms.fringeSize.value > 0.01;
    activeFringe.mesh.visible = showFringe;
    if (showFringe) {
      // Grows in only once the tip has cleared the root
      const fIn = smoothstepJS(site.rootT0, site.rootT0 + 0.07, tubeP);
      const fFade = fIn * (1 - smoothstepJS(0.90, 0.995, tubeP));
      activeFringe.uFade.value = fIn;
      activeFringe.mesh.visible = fFade > 0.001;
      activeFringe.mesh.scale.setScalar(Math.max(fFade, 0.001));
      activeFringe.mesh.position.set(tipX, tipY + 0.22, tipZ);
      activeFringe.uY.value = tipY;
    }

    shimmer.uniforms.strength.value = uniforms.plumeShimmer.value;
    shimmer.uniforms.speed.value = uniforms.plumeSpeed.value;

    const showPlume = site.progress > 0.01 && tubeP < 0.995 && availH > 0.5;
    if (showPlume) {
      const worldH = Math.min(13.5, availH + 0.9);
      const worldW = 2.4;
      shimmer.mesh.visible = uniforms.plumeShimmer.value > 0.0001;
      shimmer.mesh.scale.set(worldW / shimmerGeoW, worldH / shimmerGeoH, 1);
      hangInSurge(shimmer.mesh, tipX, tipY, tipZ + 0.6, worldH * 0.96);

      tipHaze.mesh.visible = uniforms.plumeWispAlpha.value > 0.002;
      const hScale = clampJS(availH / 3.4, 0.3, 1.0);
      tipHaze.mesh.scale.set(1.0, hScale, 1.0);
      hangInSurge(tipHaze.mesh, tipX, tipY + 0.25 * hScale, tipZ + 0.42, 3.2 * hScale);
    } else if (riverP > 0 && riverP < 0.78) {
      const fade = 1 - riverP / 0.78;
      shimmer.uniforms.strength.value = uniforms.plumeShimmer.value * 0.48 * fade;
      shimmer.mesh.visible = shimmer.uniforms.strength.value > 0.0002;
      shimmer.mesh.scale.set(3.4 / shimmerGeoW, 2.8 / shimmerGeoH, 1);
      hangInSurge(shimmer.mesh, tipX, site.floorY + 2.75, tipZ + 0.65, 2.8);
      tipHaze.mesh.visible = touchP < 0.85 && uniforms.plumeWispAlpha.value > 0.002;
      if (tipHaze.mesh.visible) {
        const tFade = Math.max(0.15, 1 - touchP);
        tipHaze.mesh.scale.set(1.15, 0.5 * tFade, 1);
        hangInSurge(tipHaze.mesh, tipX, site.floorY + 0.75 + 0.8 * tFade, tipZ + 0.45, 1.6 * tFade);
      }
    } else {
      shimmer.mesh.visible = false;
      tipHaze.mesh.visible = false;
    }
  }

  function syncState(site, beats) {
    const counts = crawlers.countFrozenForSite(activeIdx, beats.riverP, site.uFade.value);
    state.activeSite = activeIdx;
    state.progress = site.progress;
    state.beat = beats.beat;
    state.tubeProgress = beats.tubeP;
    state.webProgress = beats.riverP;
    state.riverProgress = beats.riverP;
    state.frozenCount = counts.frozenOnSite;
    state.critterFrozen = counts.totalOnSite > 0 ? counts.frozenOnSite / counts.totalOnSite : beats.riverP;
  }

  function refreshActive() {
    const site = heroSites[activeIdx];
    const beats = applySiteProgress(site);
    syncFades();
    updatePlumeAndFringe(site, beats.tubeP, beats.touchP, beats.riverP);
    syncState(site, beats);
  }

  function setProgress(p) {
    syncLayout();
    heroSites[activeIdx].progress = clampJS(p, 0, 1);
    refreshActive();
  }

  function restartGrowth(initialProgress = 0) {
    activeIdx = 0;
    state.completedCount = 0;
    for (let i = 0; i < heroSites.length; i++) resetSite(heroSites[i]);
    setProgress(initialProgress);
  }

  // Start site 0 partway down so the first frame shows a rope
  restartGrowth(0.34);

  const DRIP_RESTART = 0.26;
  const DRIP_HOLD = 0.94;

  function update(dt, effectiveSpeed) {
    syncLayout();
    const site = heroSites[activeIdx];
    const rate = (ICE_DEFAULTS.tubePhaseEnd / ICE_DEFAULTS.tubeReachSeconds) * Math.max(0, effectiveSpeed);
    const advance = dt * rate;

    if (site.progress < 1) {
      site.progress = Math.min(1, site.progress + advance);
    } else if (advance > 0) {
      site.finished = true;
      state.completedCount += 1;
      activeIdx = (activeIdx + 1) % heroSites.length;
      resetSite(heroSites[activeIdx]);
    }
    refreshActive();
    updateDrippers(advance);
  }

  function updateDrippers(advance) {
    for (let i = 0; i < bgDrippers.length; i++) {
      const d = bgDrippers[i];
      const mAmt = jitterJS(uniforms.meanderAmount.value, uniforms.variation.value, d.jit.meander);
      d.cycle += advance * 0.14;
      if (d.cycle >= 1) d.cycle = DRIP_RESTART + (d.cycle - 1);
      const age = Math.min(d.cycle, DRIP_HOLD);
      const fade = smoothstepJS(DRIP_RESTART, DRIP_RESTART + 0.03, d.cycle) * (1 - smoothstepJS(DRIP_HOLD, DRIP_HOLD + 0.04, d.cycle));
      d.uProg.value = age;
      d.uFade.value = fade;
      d.tube.mesh.visible = fade > 0.001;
      d.tube.rootSlot.value.w = fade * rootGrowJS(age);
      const tipOff = meanderOffsetJS(age, d.mp, mAmt);
      const tipY = d.tube.ceilY - d.tube.span * age;
      const fFade = fade * smoothstepJS(d.tube.rootT0, d.tube.rootT0 + 0.07, age);
      d.fringe.uFade.value = fFade;
      d.fringe.mesh.visible = fFade > 0.001 && uniforms.fringeSize.value > 0.01;
      d.fringe.mesh.scale.setScalar(0.82 * Math.max(fFade, 0.001));
      d.fringe.mesh.position.set(d.tube.x + tipOff.ox, tipY + 0.15, d.tube.z + tipOff.oz);
      d.fringe.uY.value = tipY;
      d.haze.mesh.visible = fade > 0.001 && uniforms.plumeWispAlpha.value > 0.002;
      d.haze.mesh.scale.set(0.85 * fade, 0.85 * fade, 1);
      hangInSurge(d.haze.mesh, d.tube.x + tipOff.ox, tipY - 1.25 + 1.36 * fade, d.tube.z + tipOff.oz + 0.35, 2.72 * fade);
    }
  }
  updateDrippers(0);

  return {
    group,
    lightGroup,
    state,
    update,
    restartGrowth,
    setProgress,
    riverWidthMax: riverShape.rwMax,
    // m of traced path per river, heroes first, for lab checks
    riverLengths: () => [...heroSites.map((h) => h.riverPath.totalLength), ...oldRivers.map((o) => o.path.totalLength)],
    dispose() {
      for (let i = 0; i < disposables.length; i++) disposables[i].dispose();
    },
  };
}
