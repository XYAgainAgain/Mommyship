import * as THREE from 'three/webgpu';
import {
  Fn, attribute, uniform, varyingProperty, positionLocal, uv, instanceIndex, texture,
  vec2, vec3, vec4, float, sin, cos, atan, mix, clamp, smoothstep, min, max, abs, fract, floor, pow, sqrt, length, dot,
  Break, Discard, If, Loop, select, mx_noise_float,
} from 'three/tsl';
import { JUMP, GALAXY, createLever } from './jump/lever.js';
import { hermite } from './jump/hermite.js';

const TAU = Math.PI * 2;
const NEBULA_SEED = crypto.getRandomValues(new Uint32Array(1))[0];
const GALACTICITY_KEY = 'mommyship-galacticity';
const COARSE = matchMedia('(pointer: coarse)').matches;
const PHONE = COARSE && Math.min(screen.width, screen.height) < 600;
const GALACTICITY_DEFAULT = PHONE ? 0 : COARSE ? 10 : 40;
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const PARAMS = new URLSearchParams(location.search);
/* ?warpdebug=nostars,nogal,noneb,nodark,nocore hides layers */
const WARP_DEBUG = new Set((PARAMS.get('warpdebug') || '').split(','));

const clampJS = (x, a, b) => x < a ? a : x > b ? b : x;
const lerp = (a, b, t) => a + (b - a) * t;
function smoothJS(a, b, x) { const t = clampJS((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }
function mulberry32(seed) {
  let s = seed >>> 0;
  return function () {
    s |= 0; s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const STAR_PALETTE = [
  { r: 255, g: 255, b: 255, w: 5 }, { r: 220, g: 230, b: 255, w: 2 }, { r: 170, g: 191, b: 255, w: 1 },
  { r: 255, g: 244, b: 232, w: 2 }, { r: 255, g: 237, b: 151, w: 1.5 }, { r: 255, g: 196, b: 107, w: 1 },
  { r: 255, g: 154, b: 92, w: 0.5 },
];
const PALETTE_TOTAL = STAR_PALETTE.reduce((a, p) => a + p.w, 0);
function pickStarColor(rng) {
  let roll = rng() * PALETTE_TOTAL, c = 0;
  for (const p of STAR_PALETTE) { c += p.w; if (roll <= c) return p; }
  return STAR_PALETTE[0];
}
const GALAXY_TINTS = [[150, 180, 255], [255, 225, 170], [255, 180, 220], [200, 255, 240], [190, 200, 255]];
const LAYER_PAR = [0.7, 1.0, 1.6];
const LAYER_SIZE = [1.0, 1.5, 2.3];

const C = {
  seed: 6942069,
  starCount: 2500, flySpeed: 0.005, depthExp: 1, starSize: 2, brightness: 1.3,
  colorMix: 0.6, twinkle: 0.8, twinkleRate: 1.5, plateauFade: 0.15,
  warpPush: 1.5, streakLen: 500, streakGlowWidth: 6, streakCoreWidth: 1.5, warpSpeedMult: 20,
  galWarpBright: 0.1, galStreakGlowBright: 0.1, galStreakCoreBright: 0.75,
  nebWarpBlur: 2.5, nebWarpTwist: 1.5, nebTwistSpeed: -0.02,
  nebTwistSnap: 1, nebTwistFalloff: 2.5, nebWarpCondense: 0, nebWarpStretch: 4.35, nebWarpOctDrop: 2,
  nebWarpBright: 1.5, nebWarpSaturation: 1.5, nebSpiralArms: 1,
  jumpDuration: 10, warpAttack: 0.15, warpRelease: 0.13, depthEnvDip: 0.12,
  galCount: 10, galParticles: 420, galSpiralTurns: 1, galArms: 3, galDrift: 0.008, galSize: 50, galBright: 0.7, galSpin: 0.2,
  nebCount: 20, nebSize: 1200, nebBright: 0.5,
  coreGlow: 0.06, coreBlend: 'multiply', darkWarpAbsorb: 1,
};
const SPEEDS = { flySpeed: C.flySpeed, galDrift: C.galDrift, galSpin: C.galSpin, nebTwistSpeed: C.nebTwistSpeed };
function setSpeeds() { for (const k in SPEEDS) C[k] = reduced.matches ? 0 : SPEEDS[k]; }
setSpeeds();
if (PHONE) { C.nebCount = 8; C.galCount = 5; }
/* On a narrow screen the dark cards' grey multiply mutes the JUMP tube's blue */
if (PHONE) { C.nebTwistFalloff = 1.5; C.nebWarpStretch = 7; C.darkWarpAbsorb = 0.25; }
const PHONE_JUMP_THIN = 0.75;

const CORE_BLENDS = {
  add:      { kind: 0, pma: false, apply: (m) => { m.blending = THREE.AdditiveBlending; } },
  normal:   { kind: 0, pma: false, apply: (m) => { m.blending = THREE.NormalBlending; } },
  screen:   { kind: 1, pma: false, apply: (m) => { m.blending = THREE.CustomBlending; m.blendEquation = THREE.AddEquation; m.blendSrc = THREE.OneFactor; m.blendDst = THREE.OneMinusSrcColorFactor; } },
  subtract: { kind: 1, pma: true, apply: (m) => { m.blending = THREE.SubtractiveBlending; } },
  multiply: { kind: 2, pma: true, apply: (m) => { m.blending = THREE.MultiplyBlending; } },
};

const U = {
  uFly: uniform(0), uGalPhase: uniform(0), uWarp: uniform(0), uNebWarp: uniform(0), uNebOctShift: uniform(0),
  /* Phases stay bounded: WGSL only guarantees sin/cos precision below |x| ≈ 65536 */
  uTwinklePhase: uniform(0), uGalSpinPhase: uniform(0), uNebTwistT: uniform(0),
  uMaxR: uniform(800), uDepthExp: uniform(C.depthExp), uGlowDiam: uniform(2000),
};

const NEB_OCTAVES = 4.25, NEB_CONTRAST = 4.2;

/* Literals, not uniforms: WGSL folds them, and any math they zero out */
const K = {
  starSize: float(C.starSize), bright: float(C.brightness), colorMix: float(C.colorMix),
  twinkle: float(reduced.matches ? 0 : C.twinkle), plateau: float(C.plateauFade),
  streakLen: float(C.streakLen), streakGlowW: float(C.streakGlowWidth), streakCoreW: float(C.streakCoreWidth),
  warpPush: float(C.warpPush),
  galWarpBright: float(C.galWarpBright), galStreakGlowBright: float(C.galStreakGlowBright),
  galStreakCoreBright: float(C.galStreakCoreBright),
  galSize: float(C.galSize), galBright: float(C.galBright),
  nebSize: float(C.nebSize), nebBright: float(C.nebBright),
  nebWarpBlur: float(C.nebWarpBlur), nebWarpTwist: float(C.nebWarpTwist),
  nebTwistSnap: float(C.nebTwistSnap),
  nebTwistFalloff: float(C.nebTwistFalloff), nebWarpCondense: float(C.nebWarpCondense),
  nebWarpStretch: float(C.nebWarpStretch), darkWarpAbsorb: float(C.darkWarpAbsorb),
  nebWarpBright: float(C.nebWarpBright), nebWarpSaturation: float(C.nebWarpSaturation),
  nebSpiralArms: float(C.nebSpiralArms),
  nmsNebs: float(1),
  nebRes1: float(1.75), nebRes2: float(1.45), nebResMix: float(1),
  nebDomainWarp: float(0.3), nebOctaves: float(NEB_OCTAVES),
  nebContrast: float(NEB_CONTRAST), nebContrastInv: float(1 / NEB_CONTRAST),
  nebColA: vec3(0.051, 0.051, 0.102),
  nebColB: vec3(0.275, 0.086, 0.663),
  nebColC: vec3(0.851, 0.263, 0.549),
  nebColD: vec3(0.122, 0.349, 0.502),
  coreGlow: float(C.coreGlow), coreBlendKind: float((CORE_BLENDS[C.coreBlend] || CORE_BLENDS.add).kind),
};

/* Atlas rgba: c1, c3, bright density, dark density */
const NEB_CORE_RES = 512, NEB_PAD_RES = 32, NEB_PAD_SPAN = 0.32;
const NEB_BAKE_RES = NEB_CORE_RES + 2 * NEB_PAD_RES;
/* The pad ends at ±1.32, past NEB_REACH, so warped reads need no clamp */
const NEB_TILE_CORE = NEB_CORE_RES / NEB_BAKE_RES, NEB_TILE_PAD = (1 - NEB_TILE_CORE) / NEB_PAD_SPAN;
const NEB_REACH = 1.28; // the bakes' edge term is 0 past here for any c1
const NEB_COLS = Math.ceil(Math.sqrt(C.nebCount)), NEB_ROWS = Math.ceil(C.nebCount / NEB_COLS);
/* Below this the warp branch matches the idle fetch, which skips its trig */
const NEB_WARP_MIN = 0.0005;
/* Half float: densities reach ~2, and 8 bits band the dim cloud edges */
const nebBakeRT = new THREE.RenderTarget(NEB_COLS * NEB_BAKE_RES, NEB_ROWS * NEB_BAKE_RES, {
  type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: false,
  minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
});

// vec4s, because WebGPU caps a pipeline at 8 vertex buffers, one per attribute
const aData0 = attribute('aData0', 'vec4');  // dir.xy, z0, par
const aData1 = attribute('aData1', 'vec4');  // size, bright, tw, _
const aColor = attribute('aColor', 'vec3');
const g0 = attribute('g0', 'vec4');          // dir.xy, z0, incl
const g1 = attribute('g1', 'vec4');          // lr, spinDir, phase, gB
const g2 = attribute('g2', 'vec4');          // cos(la)·lr, sin(la)·lr, cosRot, sinRot
const aGColor = attribute('aGColor', 'vec3');
const n0 = attribute('n0', 'vec4');             // dir.xy, z0, stretch
const n1 = attribute('n1', 'vec4');             // phase, bright, sizeVar, _

const vLocal = varyingProperty('vec2', 'vLocal'), vHalfLen = varyingProperty('float', 'vHalfLen');
const vRadGlow = varyingProperty('float', 'vRadGlow'), vRadCore = varyingProperty('float', 'vRadCore');
const vAlpha = varyingProperty('float', 'vAlpha'), vColor = varyingProperty('vec3', 'vColor');
const vGLocal = varyingProperty('vec2', 'vGLocal'), vGHalfLen = varyingProperty('float', 'vGHalfLen');
const vGRadGlow = varyingProperty('float', 'vGRadGlow'), vGRadCore = varyingProperty('float', 'vGRadCore');
const vGPointRad = varyingProperty('float', 'vGPointRad');
const vGAlpha = varyingProperty('float', 'vGAlpha'), vGColor = varyingProperty('vec3', 'vGColor');
const vNAlpha = varyingProperty('float', 'vNAlpha'), vNPhase = varyingProperty('float', 'vNPhase');
const vNTubePos = varyingProperty('vec2', 'vNTubePos');
const vNCosSin = varyingProperty('vec2', 'vNCosSin'), vNJitter = varyingProperty('float', 'vNJitter');
const vNTile = varyingProperty('vec2', 'vNTile');

/* Only the page jump passes a tint(color, r) */
const makeStarVert = (tint) => Fn(() => {
  const dir = aData0.xy, z0 = aData0.z, par = aData0.w;
  const sizeBase = aData1.x, brightV = aData1.y, twV = aData1.z;
  const zc = fract(z0.add(U.uFly.mul(par)));
  const r = U.uMaxR.mul(pow(zc, U.uDepthExp)).mul(float(1).add(U.uWarp.mul(K.warpPush).mul(0.5)));
  const streak = K.streakLen.mul(U.uWarp).mul(zc.mul(0.85).add(0.15));
  const tailR = max(r.sub(streak), float(0));
  const halfLen = r.sub(tailR).mul(0.5);
  const center = dir.mul(r.add(tailR).mul(0.5));
  const size = sizeBase.mul(K.starSize).mul(zc.mul(0.55).add(0.45));
  const radGlow = min(size.mul(K.streakGlowW), float(26)).mul(0.5);
  const radCore = max(size.mul(K.streakCoreW).mul(0.5), float(0.6));
  let along = positionLocal.x.mul(halfLen.add(radGlow).mul(2));
  let perp = positionLocal.y.mul(radGlow.mul(2));
  /* JUMP streaks pile into a white blob on phones, so PHONE_JUMP_THIN of the stars fade out */
  const hash = fract(float(instanceIndex).mul(0.6180339887)), thinAt = hash.mul(0.6 / PHONE_JUMP_THIN);
  const thin = PHONE ? select(hash.lessThan(PHONE_JUMP_THIN), smoothstep(thinAt, thinAt.add(0.4), U.uWarp), float(0)) : null;
  if (thin) {
    /* Zero area, so faded stars cost no fragments */
    const keepQuad = select(thin.lessThan(1), float(1), float(0));
    along = along.mul(keepQuad); perp = perp.mul(keepQuad);
  }
  const perpDir = vec2(dir.y.negate(), dir.x);
  const pos2 = center.add(dir.mul(along)).add(perpDir.mul(perp));

  vLocal.assign(vec2(along, perp));
  vHalfLen.assign(halfLen);
  vRadGlow.assign(radGlow);
  vRadCore.assign(radCore);

  const fadeIn = smoothstep(float(0), K.plateau, zc);
  const fadeOut = float(1).sub(smoothstep(float(1).sub(K.plateau), float(1), zc));
  const radial = smoothstep(float(0), float(50), r);
  const twRaw = float(0.5).add(float(0.5).mul(sin(U.uTwinklePhase.add(twV.mul(6.2831853)))));
  const tw = mix(float(1), twRaw, K.twinkle.mul(float(1).sub(U.uWarp)));
  const alpha = brightV.mul(K.bright).mul(fadeIn).mul(fadeOut).mul(radial).mul(tw);
  vAlpha.assign(thin ? alpha.mul(float(1).sub(thin)) : alpha);
  const color = mix(vec3(1, 1, 1), aColor, K.colorMix);
  vColor.assign(tint ? tint(color, r) : color);

  return vec3(pos2.x, pos2.y, float(0));
});
const starVert = makeStarVert(null);

const starFrag = Fn(() => {
  const cxp = clamp(vLocal.x, vHalfLen.negate(), vHalfLen);
  const d = length(vec2(vLocal.x.sub(cxp), vLocal.y));
  const glow = float(1).sub(smoothstep(float(0), vRadGlow, d));
  const core = float(1).sub(smoothstep(float(0), vRadCore, d));
  const a = clamp(glow.mul(0.18).add(core).mul(vAlpha), float(0), float(1));
  return vec4(vColor, a);
});

/* trim cuts each quad to where its glow still changes an 8-bit pixel */
const makeGalVert = (tint, trim) => Fn(() => {
  const gDir = g0.xy, gz0 = g0.z, gIncl = g0.w;
  const lr = g1.x, gSpinDir = g1.y, gPhase = g1.z, gB = g1.w;
  const gz = fract(gz0.add(U.uGalPhase));
  const center = gDir.mul(U.uMaxR.mul(gz));
  const gsize = K.galSize.mul(gz.mul(0.7).add(0.3));
  const spin = U.uGalSpinPhase.mul(gSpinDir).add(gPhase);
  const cs = cos(spin), sn = sin(spin), cr = g2.z, sr = g2.w;
  const ax = g2.x, ay = g2.y.mul(gIncl);
  const sx = ax.mul(cs).sub(ay.mul(sn)), sy = ax.mul(sn).add(ay.mul(cs));
  const wx = sx.mul(cr).sub(sy.mul(sr)), wy = sx.mul(sr).add(sy.mul(cr));
  const ppos = center.add(vec2(wx, wy).mul(gsize));
  const psize = max(gsize.mul(0.02).mul(float(1.3).sub(lr)), float(1.5));
  const streak = K.streakLen.mul(U.uWarp).mul(gz.mul(0.85).add(0.15));
  const halfLen = min(streak, length(ppos)).mul(0.5);
  const streakCenter = ppos.sub(gDir.mul(halfLen));
  const warpRad = min(psize.mul(K.streakGlowW), float(26)).mul(0.5);
  const radGlow = mix(psize, warpRad, U.uWarp);
  const radCore = max(psize.mul(K.streakCoreW).mul(0.5), float(0.6));
  const fadeIn = smoothstep(float(0), float(0.14), gz);
  const fadeOut = float(1).sub(smoothstep(float(0.86), float(1), gz));
  const lit = K.galBright.mul(fadeIn).mul(fadeOut).mul(gB);
  let reach = radGlow;
  if (trim) {
    /* The glow is 3u² − 2u³ at a depth u into its edge, so it is invisible up to u = √(least / 3) */
    const least = float(0.5 / 255 / 1.3).div(max(K.galStreakGlowBright.mul(K.galWarpBright).mul(U.uWarp).mul(lit), float(0.000001)));
    reach = min(radGlow, max(max(psize, radCore), select(least.lessThan(1), radGlow.mul(float(1).sub(sqrt(least.div(3)))), float(0))));
  }
  const along = positionLocal.x.mul(halfLen.add(reach).mul(2));
  const perp = positionLocal.y.mul(reach.mul(2));
  const perpDir = vec2(gDir.y.negate(), gDir.x);
  const pos2 = streakCenter.add(gDir.mul(along)).add(perpDir.mul(perp));

  vGLocal.assign(vec2(along, perp));
  vGHalfLen.assign(halfLen);
  vGRadGlow.assign(radGlow);
  vGRadCore.assign(radCore);
  vGPointRad.assign(psize);

  vGAlpha.assign(lit);
  vGColor.assign(tint ? tint(aGColor, length(ppos)) : aGColor);
  return vec3(pos2.x, pos2.y, float(0));
});
const galVert = makeGalVert(null);

const galFrag = Fn(() => {
  const cxp = clamp(vGLocal.x, vGHalfLen.negate(), vGHalfLen);
  const d = length(vec2(vGLocal.x.sub(cxp), vGLocal.y));
  const point = float(1).sub(smoothstep(float(0), vGPointRad, d));
  const glow = float(1).sub(smoothstep(float(0), vGRadGlow, d));
  const core = float(1).sub(smoothstep(float(0), vGRadCore, d));
  const capsule = glow.mul(K.galStreakGlowBright).add(core.mul(K.galStreakCoreBright)).mul(K.galWarpBright);
  const a = clamp(mix(point, capsule, U.uWarp).mul(vGAlpha), float(0), float(1));
  return vec4(vGColor, a);
});

const nebulaCloud = Fn(([p, seed]) => {
  const n = mx_noise_float(p.add(seed));
  return sin(n.mul(7)).mul(0.5).add(0.5);
});

const nebulaCloudNoise = Fn(([pos, frq, seed, oct]) => {
  const n = float(0).toVar();
  const gain = float(1).toVar();
  Loop({ start: 0, end: 8 }, ({ i }) => {
    If(float(i).greaterThanEqual(oct), () => { Break(); });
    const octWeight = clamp(oct.sub(float(i)), float(0), float(1));
    n.addAssign(nebulaCloud(pos.mul(gain).div(frq), seed.add(float(i).mul(10))).mul(float(0.5).div(gain)).mul(octWeight));
    gain.mulAssign(2);
  });
  return n;
});

const nmsRamp = Fn(([t]) => {
  const color = mix(vec3(0.0235, 0.0275, 0.0745), vec3(0.0667, 0.0824, 0.1843), smoothstep(0, 0.2, t)).toVar();
  color.assign(mix(color, vec3(0.1137, 0.2471, 0.5529), smoothstep(0.2, 0.4, t)));
  color.assign(mix(color, vec3(0.4392, 0.2941, 0.6667), smoothstep(0.4, 0.6, t)));
  color.assign(mix(color, vec3(0.6353, 0.3490, 0.8392), smoothstep(0.6, 0.8, t)));
  color.assign(mix(color, vec3(1, 0.3608, 0.5490), smoothstep(0.8, 1, t)));
  return color;
});

/* Mirrored by quickSwirl in page-warp.js */
const nebulaSwirl = Fn(([tubePos]) => {
  const gateBase = smoothstep(float(0), K.nebTwistSnap, U.uNebWarp);
  const gate = smoothstep(float(0), float(1), gateBase);
  const radius = clamp(length(tubePos), float(0), float(1));
  const radialWarp = pow(float(1).sub(radius), K.nebTwistFalloff);
  const theta = atan(tubePos.y, tubePos.x.add(0.000001));
  const turns = K.nebWarpTwist.add(U.uNebTwistT);
  const armPhase = theta.mul(K.nebSpiralArms).sub(radius.mul(9)).add(U.uNebTwistT.mul(6.2831853));
  const armWave = sin(armPhase).mul(0.5).add(0.5);
  const angle = turns.mul(gate).mul(float(0.25).add(radialWarp.mul(0.75))).mul(float(0.55).add(armWave.mul(0.45))).mul(6.2831853);
  const cs = cos(angle), sn = sin(angle);
  const warpedTube = vec2(tubePos.x.mul(cs).sub(tubePos.y.mul(sn)), tubePos.x.mul(sn).add(tubePos.y.mul(cs)));
  return warpedTube.sub(tubePos).mul(2.2);
});

/* The +0.5 keeps the floor exact under WGSL's approximate division */
const nebulaTile = Fn(() => {
  const idx = float(instanceIndex);
  const row = floor(idx.add(0.5).div(NEB_COLS));
  return vec2(idx.sub(row.mul(NEB_COLS)), row);
});

const nebulaVert = Fn(() => {
  const baseDir = n0.xy, nz0 = n0.z, stretch = n0.w;
  const nz = fract(nz0.add(U.uGalPhase));
  const nebWarp = smoothstep(float(0), float(1), U.uNebWarp);
  const center = baseDir.mul(U.uMaxR.mul(nz));
  const size = K.nebSize.mul(n1.z).mul(nz.mul(0.7).add(0.3)).mul(mix(float(1), K.nebWarpStretch, nebWarp));
  const streak = K.streakLen.mul(nebWarp).mul(nz.mul(0.85).add(0.15)).mul(K.nebWarpBlur);
  const halfLen = min(streak, length(center)).mul(0.5);
  const streakCenter = center.sub(baseDir.mul(halfLen));
  const along = positionLocal.x.mul(halfLen.add(size).mul(2));
  const perp = positionLocal.y.mul(size.mul(stretch).mul(2));
  const perpDir = vec2(baseDir.y.negate(), baseDir.x);
  const pos2 = streakCenter.add(baseDir.mul(along)).add(perpDir.mul(perp));

  const fadeIn = smoothstep(float(0), float(0.18), nz);
  const fadeOut = float(1).sub(smoothstep(float(0.78), float(1), nz));
  vNAlpha.assign(K.nebBright.mul(n1.y).mul(fadeIn).mul(fadeOut));
  vNPhase.assign(n1.x);
  vNCosSin.assign(vec2(cos(n1.x), sin(n1.x)));
  vNJitter.assign(fract(sin(n1.x.mul(12.9898)).mul(43758.5453)));
  vNTubePos.assign(pos2.div(U.uMaxR));
  vNTile.assign(nebulaTile());
  return vec3(pos2.x, pos2.y, float(0));
});

/* In atlas-cell units, like bakeNebulae's camera */
const nebulaBakeVert = Fn(() => {
  vNPhase.assign(n1.x);
  vNCosSin.assign(vec2(cos(n1.x), sin(n1.x)));
  const cell = nebulaTile().add(positionLocal.xy).add(0.5);
  return vec3(cell.x, cell.y, float(0));
});

const rotateCard = Fn(([p]) => {
  const cs = vNCosSin.x, sn = vNCosSin.y;
  return vec2(p.x.mul(cs).sub(p.y.mul(sn)), p.x.mul(sn).add(p.y.mul(cs)));
});
const unrotateCard = Fn(([p]) => {
  const cs = vNCosSin.x, sn = vNCosSin.y;
  return vec2(p.x.mul(cs).add(p.y.mul(sn)), p.y.mul(cs).sub(p.x.mul(sn)));
});

/* xy: unrotated card coords, ±1 at the border; z: border fade */
const nebulaCard = Fn(() => {
  const p = uv().sub(vec2(0.5)).mul(2);
  const cardRadius = max(abs(p.x), abs(p.y));
  const cardGuard = float(1).sub(smoothstep(float(0.78), float(0.98), cardRadius));
  If(cardGuard.lessThan(float(0.005)), () => { Discard(); });
  return vec3(p, cardGuard);
});

/* Render-target v runs top-down on both backends; explicit LOD 0 keeps the fetch legal after Discard */
const nebulaAtlas = Fn(([p]) => {
  const core = clamp(p, vec2(-1), vec2(1));
  const local = core.mul(NEB_TILE_CORE).add(p.sub(core).mul(NEB_TILE_PAD)).mul(0.5).add(0.5);
  const cell = vNTile.add(local).div(vec2(NEB_COLS, NEB_ROWS));
  return texture(nebBakeRT.texture, vec2(cell.x, float(1).sub(cell.y)), float(0));
});

const makeWarpedCard = (swirl) => Fn(([p]) => {
  const rp = rotateCard(p).add(swirl(vNTubePos));
  If(length(rp).greaterThanEqual(float(NEB_REACH)), () => { Discard(); });
  return unrotateCard(rp);
});

/* Density is scale·edge²·c2^K, so c2 shifts in its K-th root: exact only where edge is 1 */
const nebulaShiftDensity = Fn(([d, scale]) => {
  const root = pow(d.div(scale), K.nebContrastInv).sub(U.uNebOctShift);
  return pow(max(root, float(0)), K.nebContrast).mul(scale);
});

/* Inverts nebulaAtlas's core/pad mapping */
const nebulaBakeCard = Fn(() => {
  const t = uv().sub(vec2(0.5)).mul(2);
  const core = clamp(t, vec2(-NEB_TILE_CORE), vec2(NEB_TILE_CORE));
  return rotateCard(core.mul(1 / NEB_TILE_CORE).add(t.sub(core).mul(1 / NEB_TILE_PAD)));
});

/* No card fade: the pad lies outside the card */
const nebulaBakeFrag = Fn(() => {
  const rp = nebulaBakeCard();
  const pN = vec3(rp.x, rp.y, vNPhase.mul(0.13));
  const seed = vec3(vNPhase);
  const c1 = nebulaCloudNoise(pN, K.nebRes1, seed, K.nebOctaves);
  const warpedDist = length(rp).add(c1.sub(0.5).mul(0.32));
  const edge = float(1).sub(smoothstep(float(0.58), float(1.12), warpedDist));
  const c2 = nebulaCloudNoise(pN.add(vec3(c1.mul(K.nebDomainWarp))), K.nebRes2, seed.add(310.4), K.nebOctaves);
  const c3 = nebulaCloudNoise(pN, K.nebResMix, seed.add(661.384), K.nebOctaves);
  return vec4(c1, c3, pow(c2, K.nebContrast).mul(2).mul(edge.mul(edge)), 0);
});

const nebulaDarkBakeFrag = Fn(() => {
  const rp = nebulaBakeCard();
  const pN = vec3(rp.x, rp.y, vNPhase.mul(0.13));
  const seed = vec3(vNPhase);
  const c1 = nebulaCloudNoise(pN, K.nebRes1, seed, K.nebOctaves);
  const warpedDist = length(rp).add(c1.sub(0.5).mul(0.32));
  const edge = float(1).sub(smoothstep(float(0.52), float(1.08), warpedDist));
  const c2 = nebulaCloudNoise(pN.add(vec3(c1.mul(K.nebDomainWarp))), K.nebRes2, seed.add(310.4), K.nebOctaves);
  return vec4(0, 0, 0, edge.mul(edge).mul(2.1).mul(pow(c2, K.nebContrast)));
});

const nebulaRamp = Fn(([c1, c3]) => mix(mix(K.nebColA, K.nebColB, c3), mix(K.nebColC, K.nebColD, c3), c1));

/* Discards here and in makeNebulaWarpFrag stay under half an 8-bit step */
const nebulaIdleFrag = Fn(() => {
  const card = nebulaCard();
  const f = nebulaAtlas(card.xy);
  const color = nebulaRamp(f.r, f.g).mul(f.b).mul(card.z.mul(vNAlpha));
  If(max(color.r, max(color.g, color.b)).lessThan(float(0.001)), () => { Discard(); });
  return vec4(color, 1);
});

const makeNebulaWarpFrag = (warpedCard) => Fn(() => {
  const card = nebulaCard();
  const f = nebulaAtlas(warpedCard(card.xy));
  const c1 = max(f.r.sub(U.uNebOctShift), float(0)), c3 = max(f.g.sub(U.uNebOctShift), float(0));
  const warpGate = smoothstep(float(0), float(1), U.uNebWarp);
  const strength = nebulaShiftDensity(f.b, float(2)).mul(mix(float(1), K.nebWarpBright, warpGate)).mul(card.z.mul(vNAlpha));
  If(strength.lessThan(float(0.001)), () => { Discard(); });
  const jitter = vNJitter.sub(0.5).mul(0.12);
  const nmsColor = nmsRamp(clamp(c3.mul(0.55).add(c1.mul(0.45)).add(jitter), float(0), float(1)));
  const mixed = mix(nebulaRamp(c1, c3), nmsColor, warpGate.mul(K.nmsNebs));
  const luminance = dot(mixed, vec3(0.2126, 0.7152, 0.0722));
  const color = mix(vec3(luminance), mixed, mix(float(1), K.nebWarpSaturation, warpGate));
  return vec4(color.mul(strength), 1);
});

const makeNebulaFrag = (warpedCard, warpFrag = makeNebulaWarpFrag(warpedCard)) => Fn(() => {
  const out = vec4(0).toVar();
  If(U.uNebWarp.greaterThan(float(NEB_WARP_MIN)), () => { out.assign(warpFrag()); })
    .Else(() => { out.assign(nebulaIdleFrag()); });
  return out;
});

const NEB_DARK_IDLE = vec3(0.035, 0.025, 0.085);
const nebulaDarkColor = Fn(() => mix(NEB_DARK_IDLE, vec3(0.0235, 0.0275, 0.0745), smoothstep(float(0), float(1), U.uNebWarp).mul(K.nmsNebs)));
/* Multiply-blended: white is a no-op */
const makeNebulaDarkFrag = (warpedCard) => Fn(() => {
  const out = vec4(1).toVar();
  const card = nebulaCard();
  If(U.uNebWarp.greaterThan(float(NEB_WARP_MIN)), () => {
    const d = nebulaShiftDensity(nebulaAtlas(warpedCard(card.xy)).a, float(2.1));
    const warpGate = smoothstep(float(0), float(1), U.uNebWarp);
    const absorption = clamp(d.mul(card.z).mul(vNAlpha).mul(mix(float(1), K.darkWarpAbsorb, warpGate)), float(0), float(0.72));
    If(absorption.lessThan(float(0.001)), () => { Discard(); });
    out.assign(vec4(mix(vec3(1), nebulaDarkColor(), absorption), 1));
  }).Else(() => {
    const absorption = clamp(nebulaAtlas(card.xy).a.mul(card.z).mul(vNAlpha), float(0), float(0.72));
    If(absorption.lessThan(float(0.001)), () => { Discard(); });
    out.assign(vec4(mix(vec3(1), NEB_DARK_IDLE, absorption), 1));
  });
  return out;
});
const makeNebulaMaterials = (swirl) => {
  const warpedCard = makeWarpedCard(swirl);
  return { bright: screenQuadMaterial(nebulaVert(), makeNebulaFrag(warpedCard)()), dark: multiplyQuadMaterial(nebulaVert(), makeNebulaDarkFrag(warpedCard)()) };
};

const coreVert = Fn(() => vec3(positionLocal.x.mul(U.uGlowDiam), positionLocal.y.mul(U.uGlowDiam), float(0)));
const coreFrag = Fn(() => {
  const d = length(uv().sub(vec2(0.5, 0.5))).mul(2);
  const fall = float(1).sub(smoothstep(float(0), float(1), d));
  const inten = K.coreGlow.mul(float(0.5).add(U.uWarp.mul(0.5)));
  const s = clamp(fall.mul(fall).mul(inten), float(0), float(1));
  const color = vec3(0.46, 0.5, 0.78);
  /* kind: 0 alpha blends (add, normal), 1 premultiplied (screen, subtract), 2 multiply */
  const out = vec4(color, s).toVar();
  If(K.coreBlendKind.equal(float(1)), () => { out.assign(vec4(color.mul(s), 1)); });
  If(K.coreBlendKind.equal(float(2)), () => { out.assign(vec4(mix(vec3(1, 1, 1), color, s), 1)); });
  return out;
});

function additiveQuadMaterial(posNode, fragNode) {
  const m = new THREE.MeshBasicNodeMaterial();
  m.positionNode = posNode;
  m.fragmentNode = fragNode;
  m.transparent = true;
  m.blending = THREE.AdditiveBlending;
  m.depthTest = false;
  m.depthWrite = false;
  return m;
}

function screenQuadMaterial(posNode, fragNode) {
  const m = new THREE.MeshBasicNodeMaterial();
  m.positionNode = posNode;
  m.fragmentNode = fragNode;
  m.transparent = true;
  m.blending = THREE.CustomBlending;
  m.blendEquation = THREE.AddEquation;
  m.blendSrc = THREE.OneFactor;
  m.blendDst = THREE.OneMinusSrcColorFactor;
  m.depthTest = false;
  m.depthWrite = false;
  return m;
}

function multiplyQuadMaterial(posNode, fragNode) {
  const m = new THREE.MeshBasicNodeMaterial();
  m.positionNode = posNode;
  m.fragmentNode = fragNode;
  m.transparent = true;
  m.blending = THREE.MultiplyBlending;
  m.premultipliedAlpha = true;
  m.depthTest = false;
  m.depthWrite = false;
  return m;
}

/* One/One: the bright and dark bakes fill separate channels of one atlas */
function bakeMaterial(fragNode) {
  const m = new THREE.MeshBasicNodeMaterial();
  m.positionNode = nebulaBakeVert();
  m.fragmentNode = fragNode;
  m.transparent = true;
  m.blending = THREE.CustomBlending;
  m.blendEquation = THREE.AddEquation;
  m.blendSrc = THREE.OneFactor;
  m.blendDst = THREE.OneFactor;
  m.depthTest = false;
  m.depthWrite = false;
  return m;
}

function bakeNebulae() {
  const bakeScene = new THREE.Scene();
  const bakeCam = new THREE.OrthographicCamera(0, NEB_COLS, NEB_ROWS, 0, 0.1, 10);
  bakeCam.position.z = 5;
  const meshes = [
    new THREE.Mesh(nebulaMesh.geometry, bakeMaterial(nebulaBakeFrag())),
    new THREE.Mesh(nebulaDarkMesh.geometry, bakeMaterial(nebulaDarkBakeFrag())),
  ];
  for (const m of meshes) { m.frustumCulled = false; bakeScene.add(m); }
  /* Alpha 0, because dark density adds up there */
  renderer.setClearColor(0x000000, 0);
  renderer.setRenderTarget(nebBakeRT);
  renderer.render(bakeScene, bakeCam);
  renderer.setRenderTarget(null);
  renderer.setClearColor(0x000000, 1);
  for (const m of meshes) m.material.dispose();
}

function makeInstanced(count, attrs) {
  const base = new THREE.PlaneGeometry(1, 1);
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = base.index;
  geo.setAttribute('position', base.getAttribute('position'));
  geo.setAttribute('uv', base.getAttribute('uv'));
  for (const [name, size, arr] of attrs) geo.setAttribute(name, new THREE.InstancedBufferAttribute(arr, size));
  geo.instanceCount = count;
  return geo;
}

function effectiveStarCount() {
  return Math.round(C.starCount * (0.25 + 0.75 * galacticity / 100));
}

function buildStarGeometry() {
  const rng = mulberry32(C.seed * 2 + 1);
  const N = effectiveStarCount();
  const d0 = new Float32Array(N * 4), d1 = new Float32Array(N * 4), col = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    const roll = rng();
    const layer = roll < 0.55 ? 0 : roll < 0.85 ? 1 : 2;
    const ang = rng() * TAU;
    d0[i * 4] = Math.cos(ang); d0[i * 4 + 1] = Math.sin(ang); d0[i * 4 + 2] = rng(); d0[i * 4 + 3] = LAYER_PAR[layer];
    d1[i * 4] = LAYER_SIZE[layer]; d1[i * 4 + 1] = 0.3 + rng() * 0.7; d1[i * 4 + 2] = rng(); d1[i * 4 + 3] = 0;
    const c = pickStarColor(rng);
    col[i * 3] = c.r / 255; col[i * 3 + 1] = c.g / 255; col[i * 3 + 2] = c.b / 255;
  }
  return makeInstanced(N, [['aData0', 4, d0], ['aData1', 4, d1], ['aColor', 3, col]]);
}

function buildGalaxyGeometry() {
  const rng = mulberry32(C.seed * 7 + 3);
  const G = C.galCount, P = C.galParticles, N = G * P;
  const arms = Math.max(1, Math.round(C.galArms));
  const A0 = new Float32Array(N * 4), A1 = new Float32Array(N * 4), A2 = new Float32Array(N * 4), col = new Float32Array(N * 3);
  let idx = 0;
  for (let gi = 0; gi < G; gi++) {
    const ang = rng() * TAU, dx = Math.cos(ang), dy = Math.sin(ang);
    const gz0 = rng(), gIn = 0.18 + rng() * 0.72, gRo = rng() * TAU, gSp = rng() < 0.5 ? -1 : 1, gPh = rng() * TAU;
    const crJS = Math.cos(gRo), srJS = Math.sin(gRo);
    const tint = GALAXY_TINTS[(rng() * GALAXY_TINTS.length) | 0];
    for (let k = 0; k < P; k++) {
      const t = k / P, arm = k % arms;
      const angle = t * C.galSpiralTurns * TAU + arm * (TAU / arms) + (rng() - 0.5) * 0.4 * (1 - t);
      const radius = Math.pow(t, 0.85) * 0.95 + rng() * 0.05;
      const core = smoothJS(0.32, 0, t);
      A0[idx * 4] = dx; A0[idx * 4 + 1] = dy; A0[idx * 4 + 2] = gz0; A0[idx * 4 + 3] = gIn;
      A1[idx * 4] = radius; A1[idx * 4 + 1] = gSp; A1[idx * 4 + 2] = gPh; A1[idx * 4 + 3] = (0.45 + rng() * 0.55) * (0.6 + core * 0.8);
      A2[idx * 4] = Math.cos(angle) * radius; A2[idx * 4 + 1] = Math.sin(angle) * radius; A2[idx * 4 + 2] = crJS; A2[idx * 4 + 3] = srJS;
      col[idx * 3] = lerp(tint[0], 255, core) / 255; col[idx * 3 + 1] = lerp(tint[1], 255, core) / 255; col[idx * 3 + 2] = lerp(tint[2], 255, core) / 255;
      idx++;
    }
  }
  return makeInstanced(N, [['g0', 4, A0], ['g1', 4, A1], ['g2', 4, A2], ['aGColor', 3, col]]);
}

function buildNebulaGeometry(seed, count, dark = false) {
  const rng = mulberry32(seed);
  const N = count;
  const A0 = new Float32Array(N * 4), A1 = new Float32Array(N * 4);
  for (let i = 0; i < N; i++) {
    const ang = rng() * TAU;
    A0[i * 4] = Math.cos(ang); A0[i * 4 + 1] = Math.sin(ang); A0[i * 4 + 2] = rng(); A0[i * 4 + 3] = 0.45 + rng() * 0.55;
    A1[i * 4] = rng() * TAU; A1[i * 4 + 1] = 0.55 + rng() * 0.45;
    A1[i * 4 + 2] = dark ? 0.85 + rng() * 0.5 : 0.75 + rng() * 0.5;
  }
  return makeInstanced(N, [['n0', 4, A0], ['n1', 4, A1]]);
}

let renderer, scene, camera, canvas, starMesh, galaxyMesh, nebulaDarkMesh, nebulaMesh, coreMesh, coreMat;
let W = 0, H = 0, maxR = 0;
let flyPhase = 0, galPhase = 0, prev = 0;
let twinklePhase = 0, galSpinPhase = 0, nebTwistT = 0;
let nebWarpState = 0;

/* The atlas bakes every octave, so octave i drops by subtracting its mean, 0.25/2^i */
function nebOctaveShift(w) {
  const oct = Math.max(NEB_OCTAVES - w * C.nebWarpOctDrop, 1);
  let s = 0;
  for (let i = 0; i < 8; i++) s += (clampJS(NEB_OCTAVES - i, 0, 1) - clampJS(oct - i, 0, 1)) * 0.25 / 2 ** i;
  return s;
}
let initState = 'idle'; // idle | starting | ready | failed
let running = false;
let galacticity = GALACTICITY_DEFAULT;

/* Looked up once: instant navigation keeps the header */
const slider = document.getElementById('galacticity-slider');

function getGalacticity() {
  try {
    const stored = localStorage.getItem(GALACTICITY_KEY);
    if (stored !== null) {
      const val = parseInt(stored);
      if (!isNaN(val) && val >= 0 && val <= 100) return val;
    }
  } catch (e) { /* localStorage unavailable */ }
  return GALACTICITY_DEFAULT;
}
function setGalacticity(val) {
  try { localStorage.setItem(GALACTICITY_KEY, val.toString()); } catch (e) { /* unavailable */ }
}

const jump = { active: false, t0: 0, length: C.jumpDuration, cut: null };
const RELEASE = 1 - C.warpRelease;
const warpCurve = (t) => (t < C.warpAttack ? smoothJS(0, C.warpAttack, t) : t > RELEASE ? smoothJS(1, RELEASE, t) : 1);
const depthCurve = (t) => smoothJS(0, 0.08, t) * (1 - smoothJS(0.2, RELEASE, t));
const jumpPhase = (now) => (now - jump.t0) / (jump.length * 1000);
function envelopeWarp(now) {
  if (!jump.active) return 0;
  const t = jumpPhase(now);
  if (t >= 1) { jump.active = false; if (!pageWarp?.busy) endJumpUi(); return 0; }
  return jump.cut ? hermite(1 - (1 - t) / C.warpRelease, jump.cut.warp, jump.cut.warpSpeed) : warpCurve(t);
}

function depthEnvelope(now) {
  if (!jump.active) return 0;
  const t = jumpPhase(now);
  if (t <= 0 || t >= 1) return 0;
  const out = 1 - (1 - t) / C.warpRelease, dip = t > RELEASE ? Math.sin(out * Math.PI) * C.depthEnvDip : 0;
  return jump.cut ? hermite(out, jump.cut.depth, jump.cut.depthSpeed) - dip * jump.cut.warp : depthCurve(t) - dip;
}

function startJump(length = C.jumpDuration) {
  if (jump.active || !running) return;
  Object.assign(jump, { active: true, t0: performance.now(), length, cut: null });
  setBusy(true);
}
let call = null; // a lever pull still getting ready
const busy = () => !!(jump.active || call || leaving || door?.up || pageWarp?.busy);
function setBusy(on) {
  if (slider && slider.disabled !== on) slider.disabled = on;
  lever?.setBusy(on);
}
function endJumpUi() {
  setBusy(false);
  armJump();
}

function cruise() {
  if (leaving) return;
  door?.close();
  lever?.rest();
  if (call) { call = null; pageWarp?.standDown(); endJumpUi(); return; }
  if (pageWarp?.standDown()) return;
  if (!jump.active) { if (!pageWarp?.busy) endJumpUi(); return; }
  const now = performance.now(), t = jumpPhase(now), step = 1e-3;
  if (t >= RELEASE) return;
  const speed = (curve) => (curve(t) - curve(t - step)) / step * C.warpRelease;
  pageWarp?.cut(t, warpCurve(t));
  jump.cut = { warp: warpCurve(t), warpSpeed: speed(warpCurve), depth: depthCurve(t), depthSpeed: speed(depthCurve) };
  jump.t0 = now - RELEASE * jump.length * 1000;
}

/* For when no more frames will land the jump */
function halt() {
  callOff();
  door?.close();
  call = null;
  jump.active = false;
  nebWarpState = 0;
  pageWarp?.abort();
  endJumpUi();
}

const ASK_LIMIT = 30, HOLD_AT = RELEASE - 1e-3; // s from the question, share of the jump
const STAY_MS = 12000;
let door = null, doorLoading = null, askedAt = 0, leaving = null, stayTimer = 0;
function loadDoor() {
  doorLoading ??= import('./jump/door.js').then(({ createDoor }) => {
    door = createDoor({ lever, onPick, onClose: cruise });
    return door;
  }).catch((e) => { doorLoading = null; throw e; });
  return doorLoading;
}
function hold(now) {
  if (jumpPhase(now) >= C.warpAttack) door.show();
  const over = jumpPhase(now) - HOLD_AT;
  if (over > 0) { jump.t0 += over * jump.length * 1000; pageWarp?.linger(over); }
  if (!leaving && now - askedAt > ASK_LIMIT * 1000) cruise();
}
function onPick(view) {
  leaving = { view, lit: false };
  door.close();
  if (reduced.matches) depart();
}
function depart() {
  if (leaving.lit) return;
  leaving.lit = true;
  door.leave(leaving.view, reduced.matches);
  stayTimer = setTimeout(stay, STAY_MS);
}
function callOff() {
  if (!leaving) return false;
  leaving = null;
  clearTimeout(stayTimer);
  door.back();
  return true;
}
/* For a stopped load, or Back restoring this page from the browser's cache */
function stay() {
  if (!callOff()) return;
  if (pageWarp?.busy) pageWarp.abort(); else cruise();
}
window.addEventListener('pageshow', (e) => { if (e.persisted) stay(); });

let pageWarp = null, pageWarpLoading = null, armLater = false;
/* The nebulae unwind for seconds after the stars slow */
const calm = () => !jump.active && nebWarpState === 0;
function loadPageWarp() {
  pageWarpLoading ??= import('./jump/page-warp.js').then(({ createPageWarp }) => {
    pageWarp = createPageWarp({
      renderer, scene, camera, canvas, U, C, makeStarVert, starFrag, makeGalVert, galFrag, makeNebulaMaterials, nebulaDarkColor, additiveQuadMaterial, screenQuadMaterial, multiplyQuadMaterial,
      stars: () => starMesh, galaxies: galaxyMesh, nebulae: [nebulaMesh, nebulaDarkMesh], size: () => ({ W, H, maxR }),
      phone: PHONE, get reducedMotion() { return reduced.matches; }, lever, arm: armPageWarp,
      start: startJump, ended() { door?.close(); endJumpUi(); }, jumping: () => jump.active, cruise,
      asks: (el) => !!door?.holds(el), leaving: () => !!leaving, depart,
    });
    return pageWarp;
  }).catch((e) => { pageWarpLoading = null; throw e; });
  return pageWarpLoading;
}
/* Preparing costs frame time, so it waits for a calm sky unless the lever is held */
async function armPageWarp(grabbed) {
  if (!canJump() || jump.active) return;
  armLater = !grabbed && !calm() && !reduced.matches;
  if (armLater) return;
  loadDoor().then((d) => d.attach(tray), (e) => console.warn('Galaxy door unavailable:', e));
  try {
    const warp = await loadPageWarp();
    if (!busy()) warp.arm(grabbed && lever.held());
  } catch (e) { console.warn('Page jump unavailable:', e); }
}
async function fireLever(notch) {
  if (busy()) return;
  if (!canJump()) { endJumpUi(); return; }
  if (notch === JUMP && !reduced.matches) { pageWarp?.standAside(); startJump(); return; }
  const mine = call = {}, off = () => call !== mine;
  setBusy(true);
  const asking = notch === GALAXY && await loadDoor().catch((e) => { console.warn('Galaxy door unavailable:', e); });
  if (off()) return;
  if (asking && reduced.matches) { call = null; ask(); return; }
  try {
    const warp = await loadPageWarp();
    if (off()) return;
    const left = await warp.fire();
    if (off()) return;
    call = null;
    if (!left || reduced.matches) { endJumpUi(); return; }
  } catch (e) {
    if (off()) return;
    call = null;
    console.warn('Page jump failed, so the plain jump runs:', e);
    if (reduced.matches) { endJumpUi(); return; }
    startJump();
  }
  if (asking) ask();
}
function ask() {
  askedAt = performance.now();
  door.attach(tray?.matches(':popover-open') ? tray : document.body);
  door.open(!reduced.matches);
}

/* Startup only: K.coreBlendKind is baked into coreFrag */
function applyCoreBlend() {
  const b = CORE_BLENDS[C.coreBlend] || CORE_BLENDS.add;
  /* Three.js r188 WebGPU refuses Subtractive/MultiplyBlending without premultipliedAlpha */
  coreMat.premultipliedAlpha = b.pma;
  b.apply(coreMat);
  coreMat.needsUpdate = true;
}

function onResize() {
  if (!renderer) return;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h || (w === W && h === H)) return;
  if (pageWarp?.busy) pageWarp.abort();
  pageWarp?.beforeResize();
  W = w; H = h;
  renderer.setPixelRatio(1);
  renderer.setSize(W, H, false);
  camera.left = -W / 2; camera.right = W / 2; camera.top = H / 2; camera.bottom = -H / 2;
  camera.updateProjectionMatrix();
  maxR = Math.hypot(W, H) * 0.55;
  U.uMaxR.value = maxR;
  U.uGlowDiam.value = maxR * 2.4;
  renderStill();
}

/* Saves fill on 144–240 Hz panels */
const FRAME_MS = 1000 / 120;
let lastRender = 0;

function loop(time) {
  const now = time ?? performance.now();
  const sinceRender = now - lastRender;
  if (sinceRender < FRAME_MS - 0.5) return;
  /* The overshoot carries, or 144 Hz halves to 72; frames inside the 0.5 ms tolerance don't, or the next renders too */
  lastRender = now - (sinceRender >= FRAME_MS ? sinceRender % FRAME_MS : 0);
  const dt = clampJS((now - prev) / 1000, 0, 0.05);
  prev = now;
  advance(now, dt);
  if (!pageWarp) { renderer.render(scene, camera); return; }
  pageWarp.tick();
  pageWarp.draw();
}

const run = { active: false, t: 0, warp: 0 };
function advance(now, dt) {
  if (jump.active && !jump.cut && (door?.up || leaving)) hold(now);
  const warp = envelopeWarp(now);
  U.uDepthExp.value = C.depthExp + (3 - C.depthExp) * depthEnvelope(now);
  const nebResponse = warp > nebWarpState ? 2.6 : 1.8;
  nebWarpState += (warp - nebWarpState) * (1 - Math.exp(-nebResponse * dt));
  if (Math.abs(warp - nebWarpState) < 0.0001) nebWarpState = warp;
  // No modulo: par scales each star's phase, so a wrap shifts the field
  flyPhase += C.flySpeed * (1 + warp * C.warpSpeedMult) * dt;
  galPhase += C.galDrift * (1 + warp * C.warpSpeedMult) * dt;
  twinklePhase = (twinklePhase + C.twinkleRate * dt) % TAU;
  galSpinPhase = (galSpinPhase + C.galSpin * dt) % TAU;
  /* The reset at idle bounds the trig arg and keeps every jump's spiral the same */
  nebTwistT = nebWarpState > 0.001 ? nebTwistT + C.nebTwistSpeed * dt : 0;
  U.uFly.value = flyPhase; U.uGalPhase.value = galPhase; U.uWarp.value = warp; U.uNebWarp.value = nebWarpState;
  U.uNebOctShift.value = nebOctaveShift(nebWarpState);
  U.uTwinklePhase.value = twinklePhase; U.uGalSpinPhase.value = galSpinPhase; U.uNebTwistT.value = nebTwistT;

  if (leaving && warp > 0.97) depart();
  if (armLater && calm()) armPageWarp(false);
  if (!pageWarp) return;
  run.active = jump.active; run.t = jump.active ? jumpPhase(now) : 1; run.warp = warp;
  pageWarp.pose(run, dt);
  if (calm()) pageWarp.calm();
}

async function initRenderer() {
  initState = 'starting';
  try {
    canvas = document.createElement('canvas');
    canvas.id = 'warp-bg';
    /* The light-theme fade keeps the canvas visible until it ends */
    canvas.addEventListener('transitionend', syncActive);
    document.body.prepend(canvas);

    const forceWebGL = PARAMS.get('webgl') === '1';
    /* Every edge is soft alpha, so MSAA buys nothing */
    renderer = new THREE.WebGPURenderer({ canvas, antialias: false, depth: false, alpha: false, forceWebGL });
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    renderer.setClearColor(0x000000, 1);
    const lost = renderer.onDeviceLost;
    renderer.onDeviceLost = (info) => { lost.call(renderer, info); fail('graphics device lost'); };
    await renderer.init();
    if (initState === 'failed') return;

    scene = new THREE.Scene();
    camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
    camera.position.z = 10;

    starMesh = new THREE.Mesh(buildStarGeometry(), additiveQuadMaterial(starVert(), starFrag()));
    galaxyMesh = new THREE.Mesh(buildGalaxyGeometry(), additiveQuadMaterial(galVert(), galFrag()));
    const clouds = makeNebulaMaterials(nebulaSwirl);
    nebulaDarkMesh = new THREE.Mesh(buildNebulaGeometry(NEBULA_SEED ^ 0x9E3779B9, Math.ceil(C.nebCount * 0.55), true), clouds.dark);
    nebulaMesh = new THREE.Mesh(buildNebulaGeometry(NEBULA_SEED, C.nebCount), clouds.bright);
    nebulaMesh.renderOrder = -1; nebulaDarkMesh.renderOrder = 2;
    coreMat = additiveQuadMaterial(coreVert(), coreFrag());
    applyCoreBlend();
    coreMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), coreMat);
    for (const m of [nebulaDarkMesh, nebulaMesh, starMesh, galaxyMesh, coreMesh]) { m.frustumCulled = false; scene.add(m); }
    const debugLayers = { nostars: starMesh, nogal: galaxyMesh, noneb: nebulaMesh, nodark: nebulaDarkMesh, nocore: coreMesh };
    for (const [flag, m] of Object.entries(debugLayers)) if (WARP_DEBUG.has(flag)) m.visible = false;
    bakeNebulae();

    onResize();
    window.addEventListener('resize', onResize);
    initState = 'ready';
    applyGalacticity(galacticity, false);
  } catch (e) { fail(e?.message || e); }
}
function fail(why) {
  if (initState === 'failed') return;
  initState = 'failed';
  if (running) stop(); else halt();
  canvas?.remove();
  document.querySelectorAll('.galacticity-control, .hyper-lever').forEach((el) => { el.style.display = 'none'; });
  console.warn('Warp background disabled:', why);
}

let rebuildTimer = 0;
function applyGalacticity(val, rebuild) {
  galacticity = val;
  if (!canvas) return;
  canvas.style.setProperty('--warp-opacity', (val / 100).toFixed(2));
  canvas.style.display = val === 0 ? 'none' : '';
  onResize();
  if (rebuild && starMesh) {
    clearTimeout(rebuildTimer);
    rebuildTimer = setTimeout(() => {
      starMesh.geometry.dispose();
      starMesh.geometry = buildStarGeometry();
      renderStill();
    }, 250);
  }
  syncActive();
}

function syncActive() {
  if (initState === 'idle' && wantsBackground()) { initRenderer(); return; }
  if (initState !== 'ready') return;
  /* navigation.instant drops JS-created nodes; the detached canvas keeps its WebGPU context */
  if (!canvas.isConnected) { document.body.prepend(canvas); onResize(); renderStill(); }
  const visible = galacticity > 0 && canvas.checkVisibility({ visibilityProperty: true });
  if (visible && !running) {
    running = true;
    onResize();
    if (reduced.matches) renderStill();
    else {
      prev = lastRender = performance.now();
      renderer.setAnimationLoop(loop);
    }
  } else if (!visible && running) stop();
  armJump();
}
function stop() {
  running = false;
  renderer.setAnimationLoop(null);
  halt();
}
reduced.addEventListener('change', () => {
  setSpeeds();
  if (!running) return;
  stop();
  syncActive();
});

function renderStill() {
  if (!reduced.matches || !running) return;
  advance(performance.now(), 0);
  if (pageWarp) pageWarp.draw(); else renderer.render(scene, camera);
}

function wantsBackground() {
  if (galacticity === 0) return false;
  const scheme = document.body.getAttribute('data-md-color-scheme')
    || document.documentElement.getAttribute('data-md-color-scheme');
  if (scheme !== 'slate') return false;
  if (document.querySelector('.homepage-hero') || document.querySelector('.osminok-ocean')) return false;
  return true;
}

galacticity = getGalacticity();
const lever = createLever({
  onGrab: () => armPageWarp(true),
  onChoose: (notch) => { if (notch > JUMP) { armPageWarp(true); pageWarp?.choose(); } },
  onCancel: () => pageWarp?.release(),
  onFire: fireLever,
  onCruise: cruise,
});
const tray = document.getElementById('header-tray');
if (lever && tray) {
  tray.append(lever.root);
  /* Last in Tab order, after the controls extra.js adds */
  tray.addEventListener('beforetoggle', () => { if (tray.lastElementChild !== lever.root) tray.append(lever.root); }, { once: true });
  tray.addEventListener('toggle', (e) => { if (e.newState === 'open') armPageWarp(false); else { armLater = false; if (door?.up || call) cruise(); pageWarp?.trayClosed(); } });
}
function canJump() { return running && galacticity >= 100 && wantsBackground(); }
function armJump() {
  lever?.setLocked(!canJump());
  if (tray?.matches(':popover-open')) armPageWarp(false);
}
function syncControls() {
  if (slider) { slider.value = galacticity; slider.disabled = busy(); }
  armJump();
}
syncControls();
document.addEventListener('input', (e) => {
  if (e.target.id !== 'galacticity-slider') return;
  if (busy()) { e.target.value = galacticity; return; }
  const val = parseInt(e.target.value);
  setGalacticity(val);
  applyGalacticity(val, true);
});

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !busy() || e.defaultPrevented || e.target.closest?.('input:not([type="range"]), textarea, dialog')) return;
  e.preventDefault();
  cruise();
});

new MutationObserver(syncActive).observe(document.documentElement, {
  attributes: true, attributeFilter: ['data-md-color-scheme'],
});
new MutationObserver(syncActive).observe(document.body, {
  attributes: true, attributeFilter: ['data-md-color-scheme'],
});

/* The theme's bundle, which loads after this module, sets document$ */
(function bindDocumentStream() {
  if (window.document$) window.document$.subscribe(() => { callOff(); if (door?.up || call) cruise(); pageWarp?.abort(); syncControls(); syncActive(); });
  else setTimeout(bindDocumentStream, 250);
})();

syncActive();
