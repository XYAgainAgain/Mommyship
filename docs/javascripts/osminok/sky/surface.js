import * as THREE from 'three/webgpu';
import {
  Fn, If, Loop, uniform, renderGroup, float, vec2, vec3, vec4, texture, mix, smoothstep, step, clamp, max,
  exp, pow, sqrt, fract, floor, round, sin, cos, dot, length,
} from 'three/tsl';
import {
  uCycle, PERIOD, TAU, uCamDepth, uTextDist, depthAtScreen, ambientAt, dither, beforeBlack, tileNoise, cycles, hash22,
} from '../core/index.js';
import { textX, textY, aboveLine, rayDir, softCap, hazeColor } from './common.js';
import { starsAt, STARS } from './stars.js';

export const FAR = 3950; // m, past the sea mesh; the camera's far plane is 4000
export const GOD_RAYS_TO = 210; // m, where the aurora fades out
export const RAYS_TO = 110; // m, where the god rays end
export const AURORA_MIN = 0.001;
export const SURFACE_HANG = 120; // m

const CAUSTIC_PERIOD = 64;
export const PRELUDE_ORDER = 1e6; // after every other draw, as no Group sets a renderOrder

export const AURORA = {
  speed: uniform(1.69),
  ripple: uniform(1.25),
  sway: uniform(3),
  pulse: uniform(0.69),
  rays: uniform(1.69),
  polychroma: uniform(0.69),
  bright: uniform(0.69),
  // The 3D curtains only (high and medium tiers)
  soft: uniform(1.3),
  reach: uniform(1), // share of the curtain's height to 1/e
  height: uniform(1.69),
  base: uniform(0.169), // rise per m ahead
  dist: uniform(1420), // m to the nearest curtain
  length: uniform(1.25), // half-span ÷ distance
  count: uniform(3), // read on the CPU
  hueLow: uniform(1), hueNa: uniform(1), hueMid: uniform(1), hueHigh: uniform(1), huePink: uniform(1), hueTeal: uniform(1),
};

export const auroraHues = (u) => ({
  low: u.auroraLow.mul(AURORA.hueLow), na: u.auroraNa.mul(AURORA.hueNa), mid: u.auroraMid.mul(AURORA.hueMid),
  high: u.auroraHigh.mul(AURORA.hueHigh), pink: u.auroraPink.mul(AURORA.huePink), teal: u.auroraTeal.mul(AURORA.hueTeal),
});

export const CAUSTICS = {
  scale: uniform(5.5), // m per cell on the text plane
  speed: uniform(1.0),
  warp: uniform(0.65),
  sharp: uniform(1.0),
};

for (const u of [...Object.values(AURORA), ...Object.values(CAUSTICS)]) u.setGroup(renderGroup);

export const LIGHT_KNOB_UNIFORMS = {
  auroraSpeed: AURORA.speed,
  auroraRipple: AURORA.ripple,
  auroraSway: AURORA.sway,
  auroraPulse: AURORA.pulse,
  auroraRays: AURORA.rays,
  auroraPolychroma: AURORA.polychroma,
  auroraBright: AURORA.bright,
  auroraSoft: AURORA.soft,
  auroraReach: AURORA.reach,
  auroraHeight: AURORA.height,
  auroraBase: AURORA.base,
  auroraDist: AURORA.dist,
  auroraLength: AURORA.length,
  auroraCount: AURORA.count,
  hueLow: AURORA.hueLow,
  hueNa: AURORA.hueNa,
  hueMid: AURORA.hueMid,
  hueHigh: AURORA.hueHigh,
  huePink: AURORA.huePink,
  hueTeal: AURORA.hueTeal,
  starBright: STARS.bright,
  causticScale: CAUSTICS.scale,
  causticSpeed: CAUSTICS.speed,
  causticWarp: CAUSTICS.warp,
  causticSharp: CAUSTICS.sharp,
};

export const LIGHT_KNOBS = [
  {
    title: 'Aurora',
    open: false,
    items: [
      ['auroraSpeed', 'Aurora speed', 0, 3, 0.05],
      ['auroraRipple', 'Curtain ripples', 0, 3, 0.05],
      ['auroraSway', 'Curtain sway', 0, 3, 0.05],
      ['auroraPulse', 'Pulsing flicker', 0, 3, 0.05],
      ['auroraRays', 'Shooting rays', 0, 3, 0.05],
      ['auroraPolychroma', 'Polychroma patches', 0, 1, 0.01],
      ['auroraBright', 'Aurora brightness', 0, 3, 0.05],
      ['auroraSoft', 'Curtain softness (3D)', 0.4, 3, 0.05],
      ['auroraReach', 'Glow reach up the curtain (3D)', 0.1, 1, 0.01],
      ['auroraHeight', 'Curtain height (3D)', 0.3, 2, 0.05],
      ['auroraBase', 'Curtain base height (3D)', 0.05, 0.35, 0.005],
      ['auroraDist', 'Nearest curtain (m, 3D)', 400, 1500, 10],
      ['auroraLength', 'Curtain length (3D)', 0.5, 2, 0.05],
      ['auroraCount', 'Curtains (3D; up to 3 on high, 2 on medium)', 1, 3, 1],
      ['hueLow', 'Hue: H red, low', 0, 2, 0.05],
      ['hueNa', 'Hue: Na orange, low', 0, 2, 0.05],
      ['hueMid', 'Hue: H red, middle', 0, 2, 0.05],
      ['hueHigh', 'Hue: N2+ violet, high', 0, 2, 0.05],
      ['huePink', 'Hue: N2 pink foot', 0, 2, 0.05],
      ['hueTeal', 'Hue: H-β teal tops', 0, 2, 0.05],
      ['starBright', 'Star brightness', 0, 3, 0.05],
    ],
  },
  {
    title: 'Caustics',
    open: false,
    items: [
      ['causticScale', 'Caustic cell size (m)', 2, 16, 0.25],
      ['causticSpeed', 'Caustic speed', 0, 3, 0.05],
      ['causticWarp', 'Wave warp', 0, 2, 0.05],
      ['causticSharp', 'Line sharpness', 0.3, 2.5, 0.05],
    ],
  },
];

const wrapPeriod = (n, period) => n.sub(floor(n.add(0.5).div(period)).mul(period));

/* Tileable Voronoi distance to the nearest cell wall (after Inigo Quilez & tuxalin, MIT) */
const causticEdge = Fn(([p, period, phase]) => {
  const ip = floor(p);
  const fp = fract(p);
  const d1 = float(8).toVar();
  const d2 = float(8).toVar();
  const r1 = vec2(0).toVar();
  const r2 = vec2(0).toVar();
  Loop(3, 3, ({ i, j }) => {
    const off = vec2(float(i).sub(1), float(j).sub(1));
    const cell = ip.add(off);
    const wrapped = cell.sub(floor(cell.add(0.5).div(period)).mul(period));
    const h = hash22(wrapped);
    const ang = fract(h.add(phase)).mul(TAU);
    const pt = vec2(sin(ang.x), cos(ang.y)).mul(0.36).add(0.5);
    const r = off.add(pt).sub(fp);
    const d = dot(r, r);
    If(d.lessThan(d1), () => {
      d2.assign(d1);
      r2.assign(r1);
      d1.assign(d);
      r1.assign(r);
    }).ElseIf(d.lessThan(d2), () => {
      d2.assign(d);
      r2.assign(r);
    });
  });
  return d2.sub(d1).mul(0.5).div(max(length(r2.sub(r1)), 1e-4));
}).setLayout({
  name: 'osmCausticEdge',
  type: 'float',
  inputs: [{ name: 'p', type: 'vec2' }, { name: 'period', type: 'vec2' }, { name: 'phase', type: 'float' }],
});

const rayLayer = Fn(([coord, normHeight, phaseT, seedOff]) => {
  const col = floor(coord);
  const f = fract(coord);
  const h = hash22(vec2(wrapPeriod(col, 256), seedOff));
  const life = fract(phaseT.add(h.x));
  const tip = life.mul(1.3);
  const front = smoothstep(tip.sub(0.04), tip.add(0.08), normHeight).oneMinus();
  const back = smoothstep(tip.sub(0.65), tip.sub(0.08), normHeight);
  const flare = smoothstep(0, 0.14, life).mul(smoothstep(0.55, 1, life).oneMinus());
  const colEnv = sin(f.mul(Math.PI));
  return front.mul(back).mul(flare).mul(colEnv.mul(colEnv)).mul(step(0.35, h.y));
}).setLayout({
  name: 'osmAuroraRay',
  type: 'float',
  inputs: [
    { name: 'coord', type: 'float' },
    { name: 'normHeight', type: 'float' },
    { name: 'phaseT', type: 'float' },
    { name: 'seedOff', type: 'float' },
  ],
});

export const lineAt = (waves) => waves.line.at();

/* `ry` is the ray's rise per m ahead; a JS number folds in JS, since Firefox rejects all-literal WGSL */
export const skyTint = (u, ry) => {
  const k = typeof ry === 'number' ? Math.sqrt(Math.min(Math.max(ry * 1.8, 0), 1)) : sqrt(clamp(ry.mul(1.8), 0, 1));
  return mix(u.horizon, u.zenith, k).add(u.flashTint.mul(u.flash.mul(0.025)));
};

export const stormBackdrop = (u) => (dir) => skyTint(u, dir.y);

/* Whole turns per PERIOD, so the clock's wrap never shows */
const churn = (hz) => fract(cycles(hz));

/* m, 0 while the line buffer is off; call inside a Fn */
const lineHeight = (u, waves) => {
  const h = float(0).toVar();
  If(u.lineOn.greaterThan(0), () => { h.assign(lineAt(waves).x); });
  return h;
};

/* Depth below the wave line, easing to flat depth by SURFACE_HANG, so shafts start inside crests; call inside a Fn */
export const columnDepth = (u, waves, h = lineHeight(u, waves)) => {
  const flat = depthAtScreen();
  return max(flat.add(h.mul(smoothstep(0, SURFACE_HANG, flat).oneMinus())), 0);
};

/* Replaces the kit's backdrop, whose flat 0 m seam shows under the waves */
export function createBackground(u, waves, underwater = null) {
  return Fn(() => {
    if (!underwater) {
      const out = vec4(ambientAt(max(depthAtScreen(), 0)).add(dither().mul(beforeBlack(depthAtScreen()))), 1).toVar();
      If(u.skyOn.greaterThan(0), () => {
        out.assign(vec4(mix(out.xyz, skyTint(u, rayDir().y).add(dither()), aboveLine(lineAt(waves).x)), 1));
      });
      return out;
    }
    const h = lineHeight(u, waves);
    const out = underwater(columnDepth(u, waves, h)).toVar();
    If(u.skyOn.greaterThan(0), () => {
      out.assign(vec4(mix(out.xyz, skyTint(u, rayDir().y).add(dither()), aboveLine(h)), 1));
    });
    return out;
  })();
}

export function auroraPhases(u) {
  // driftA.y wraps at 64, so `drift` must divide 64
  const turn = (hz, drift) => fract(u.auroraCycle.mul(round(AURORA.speed.mul(hz * PERIOD))).add(u.driftA.y.div(drift)));
  return {
    ripT1: turn(0.85, 4), ripT2: turn(1.35, 2),
    swayT1: turn(0.028, 64), swayT2: turn(0.045, 32), swayT3: turn(0.019, 64),
    pulseT1: turn(0.95, 4), pulseT2: turn(0.42, 8),
    rayT: [turn(0.55, 8), turn(0.88, 4)],
    gustFlow: u.auroraCycle.mul(round(AURORA.speed.mul(0.05 * PERIOD / 64)).mul(64)),
  };
}

/* 0–1, for a ray `v` scaled so z is −1 */
export const hazeWall = (u, v, oy) => exp(max(v.y.sub(oy.div(9000)), 0).div(u.hazeStrength.mul(0.04).max(1e-3).negate()))
  .mul(clamp(u.hazeStrength, 0, 1));

/* For the tiers without 3D curtains; call inside a Fn */
function auroraRibbons(u, v) {
  const aur = vec3(0).toVar();
  const { ripT1, ripT2, swayT1, swayT2, swayT3, pulseT1, pulseT2, rayT, gustFlow } = auroraPhases(u);
  const hues = auroraHues(u);
  const gust = tileNoise(vec2(v.x.mul(0.6).sub(gustFlow), 2), vec2(64, 64)).mul(1.4).add(0.3);
  const swing = sin(swayT3.mul(TAU)).mul(0.8).mul(AURORA.sway);
  const pPhase = tileNoise(vec2(v.x.mul(1.2).add(u.driftA.y), 5), vec2(64, 64));
  const patch = tileNoise(vec2(v.x.mul(0.7).add(u.driftA.y), 9), vec2(64, 64));
  const na = smoothstep(0.35, 0.75, tileNoise(vec2(v.x.mul(0.9).add(u.driftA.y), 3), vec2(64, 64)));
  const low = mix(hues.low, hues.na, na);
  for (let i = 0; i < 2; i++) {
    const fold = tileNoise(vec2(v.x.mul(2.5).add(u.driftA.y).add(swing).add(i * 17), i * 7), vec2(64, 64));
    const bend = sin(fract(v.x.mul(0.35).add(swayT1).add(i * 0.4)).mul(TAU)).mul(0.035)
      .add(sin(fract(swayT2.add(i * 0.37)).mul(TAU)).mul(0.012)).mul(AURORA.sway);
    const rip = sin(fract(v.x.mul(1.8 + 0.7 * i).sub(ripT1)).mul(TAU)).mul(0.016)
      .add(sin(fract(v.x.mul(4.3 + 1.1 * i).sub(ripT2)).mul(TAU)).mul(0.007)).mul(gust).mul(AURORA.ripple);
    const edge = fold.mul(0.07).add(0.17 + 0.07 * i).add(bend).add(rip);
    const d = v.y.sub(edge);
    // × 4, so driftA.y's wrap at 64 lands on the rays' 256 repeat
    const shot = rayLayer(v.x.mul(8 + 4 * i).add(u.driftA.y.mul(4)), clamp(d.div(0.24), 0, 1), rayT[i], float(13 + i * 28))
      .mul(AURORA.rays);
    const rays = tileNoise(vec2(v.x.mul(70).add(u.driftA.z), i * 5), vec2(256, 64)).mul(0.55).add(0.45);
    const body = smoothstep(-0.01, 0.004, d).mul(exp(max(d, 0).div(float(-0.11 - 0.04 * i).mul(shot.mul(0.35).add(1)))));
    const beat1 = sin(fract(pulseT1.add(pPhase.mul(1.5)).add(i * 0.3)).mul(TAU)).mul(0.5).add(0.5);
    const beat2 = sin(fract(pulseT2.add(pPhase.mul(2.1))).mul(TAU)).mul(0.5).add(0.5);
    const pulseMod = mix(float(1), beat1.mul(beat1).mul(0.75).add(beat2.mul(0.45)).add(0.22), clamp(AURORA.pulse, 0, 1))
      .mul(max(AURORA.pulse.sub(1), 0).mul(beat1.mul(beat1).mul(0.65)).add(1));
    const hue = mix(mix(low, hues.mid, smoothstep(0, 0.05, d)), hues.high, smoothstep(0.04, 0.16, d))
      .add(hues.pink.mul(smoothstep(0.006, 0.02, d).oneMinus().mul(0.6)))
      .add(hues.teal.mul(smoothstep(0.08, 0.2, d).mul(smoothstep(0.55, 0.8, rays).oneMinus()).mul(0.18)))
      .add(mix(hues.teal, hues.pink, patch).mul(smoothstep(0.55, 0.85, patch.add(beat2.mul(0.2))).mul(AURORA.polychroma).mul(0.3)))
      .add(hues.high.mul(shot.mul(smoothstep(0.03, 0.12, d)).mul(0.3)));
    aur.addAssign(hue.mul(body).mul(rays.add(shot.mul(0.8))).mul(pulseMod));
  }
  return aur.mul(u.aurora.mul(0.6)).mul(AURORA.bright).mul(u.auroraGain);
}

const starsOver = (u, v, oy) => starsAt(v).mul(u.starGain).mul(smoothstep(0, 0.04, v.y.sub(oy.div(9000))));

export function createFarQuad(u, waves, noise, clouds, backdropOf, { rich = true, ribbons = true } = {}) {
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false });
  material.colorNode = Fn(() => {
    const v = rayDir();
    const oy = max(uCamDepth.negate(), 0);
    const above = aboveLine(lineAt(waves).x);
    const out = vec4(0).toVar();
    If(above.greaterThan(0), () => {
      const sky = backdropOf()(v).toVar();
      If(v.y.greaterThan(0), () => {
        const cl = clouds.at();
        const aur = vec3(0).toVar();
        if (ribbons) {
          If(u.aurora.greaterThan(AURORA_MIN).and(cl.w.greaterThan(0.1)), () => {
            aur.assign(auroraRibbons(u, v));
            aur.mulAssign(smoothstep(0.1, 0.22, cl.w));
          });
        }
        If(cl.w.greaterThan(0.02), () => { aur.addAssign(starsOver(u, v, oy)); });
        sky.assign(sky.add(aur).mul(cl.w).add(cl.xyz));
        if (rich) {
          const e = v.y.sub(oy.div(9000));
          const prof = texture(noise, vec2(v.x.mul(0.6).add(u.driftA.x.mul(2)), churn(0.0021).add(0.13))).level(0).r;
          const lumps = texture(noise, vec2(v.x.mul(1.6).add(churn(0.009)), e.mul(5).add(churn(-0.006)))).level(0).g;
          const top = pow(prof, 1.6).mul(0.09).add(0.01).add(lumps.sub(0.5).mul(0.03));
          const inside = smoothstep(0, 0.006, top.sub(e));
          let tg = vec3(0);
          for (let i = 0; i < u.lights.length; i++) {
            const { a, c } = u.lights[i];
            const z = max(a.z.negate(), 1);
            const dx = v.x.sub(a.x.div(z)), dy = e.sub(a.y.sub(oy).div(z).mul(0.6));
            tg = tg.add(c.mul(a.w.mul(exp(dx.mul(dx).add(dy.mul(dy)).div(-0.006)))));
          }
          const towerCol = mix(u.cloudDark.mul(0.9), u.horizon.mul(0.7).add(u.cloudLit.mul(0.15)), smoothstep(top.sub(0.05), top, e));
          sky.assign(mix(sky, towerCol.add(softCap(tg.mul(lumps.add(0.4)), 1.2)), inside.mul(0.92)));
        }
        sky.assign(mix(sky, hazeColor(u), hazeWall(u, v, oy)));
      }).Else(() => {
        // Past the sea mesh's far edge
        sky.assign(hazeColor(u));
      });
      out.assign(vec4(sky, above));
    });
    return out;
  })();
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -20;
  mesh.name = 'osminok-sky-far';
  return mesh;
}

/* Black with stars and aurora behind the Dive! overlay, hiding the scene while it compiles */
export function createPreludeQuad(u, { ribbons = true } = {}) {
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest: false, fog: false, forceSinglePass: true });
  material.colorNode = Fn(() => {
    const v = rayDir();
    const oy = max(uCamDepth.negate(), 0);
    const rgb = vec3(0).toVar();
    If(v.y.greaterThan(0), () => {
      rgb.assign(starsOver(u, v, oy));
      if (ribbons) If(u.aurora.greaterThan(AURORA_MIN), () => { rgb.addAssign(auroraRibbons(u, v)); });
      rgb.mulAssign(hazeWall(u, v, oy).oneMinus());
    });
    return vec4(rgb, u.preludeCover);
  })();
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = PRELUDE_ORDER;
  mesh.name = 'osminok-sky-prelude';
  return mesh;
}

export function createWaterQuad(u, waves, noise, { channels = 1 } = {}) {
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest: false, fog: false });
  material.blending = THREE.AdditiveBlending;
  material.colorNode = Fn(() => {
    const depth = depthAtScreen();
    const cut = lineAt(waves);
    const below = aboveLine(cut.x).oneMinus();
    const under = cut.x.sub(textY()).max(0);
    const breaking = waves.breakingOf(cut.y).mul(u.storm.mul(0.7).add(0.3));
    const white = breaking.mul(exp(under.div(breaking.mul(-2.5).sub(1.4)))).add(exp(under.mul(under).mul(-60)).mul(0.35)).toVar();
    If(under.lessThan(14), () => {
      const curtain = texture(noise, vec2(textX().mul(0.11).sub(u.driftB.w), under.mul(0.012).add(0.21))).level(0).r;
      white.addAssign(smoothstep(0.55, 0.85, curtain).mul(breaking).mul(exp(under.div(-5))).mul(0.45));
    });
    const d = max(depth, 0);
    const x = textX();
    const slant = x.add(under.mul(0.32));
    const flick = (rate) => uCycle.mul(64 * Math.round(rate * PERIOD / 64));
    const rays = float(0).toVar();
    If(d.lessThan(RAYS_TO), () => {
      const n1 = tileNoise(vec2(slant.mul(0.11), flick(0.18)), vec2(64, 64));
      const n2 = tileNoise(vec2(slant.mul(0.27).add(19), flick(0.31)), vec2(64, 64));
      const shafts = smoothstep(0.5, 0.9, n1).mul(smoothstep(0.3, 0.85, n2).mul(0.6).add(0.4));
      // Mirrors the 40 m fade-in in water/shafts.js, on flat depth like it
      rays.assign(shafts.mul(exp(under.div(-55))).mul(smoothstep(RAYS_TO - 40, RAYS_TO, d).oneMinus()).mul(u.godRays));
    });
    const amb = ambientAt(d);
    let sea = vec3(0);
    for (let i = 0; i < channels; i++) {
      const { a, b, c } = u.lights[i];
      const dx = x.sub(b.y.mul(uTextDist).div(max(a.z.negate(), 1)));
      sea = sea.add(c.mul(b.z.mul(exp(dx.mul(dx).div(-700)))));
    }
    const glow = softCap(sea, 1).mul(exp(d.div(-18))).mul(0.14);
    const wash = u.flash.mul(0.035).mul(exp(d.div(-28)));
    const aurora = vec3(0).toVar();
    If(u.aurora.greaterThan(AURORA_MIN), () => {
      const waver = tileNoise(vec2(x.mul(0.02), uCycle.mul(64 * 6)), vec2(64, 64)).mul(0.5).add(0.5);
      aurora.assign(mix(u.auroraLow, u.auroraHigh, waver).mul(u.aurora.mul(0.035)).mul(exp(d.div(-80))).mul(smoothstep(GOD_RAYS_TO - 80, GOD_RAYS_TO, d).oneMinus()));
    });
    const light = amb.mul(rays.mul(0.9)).add(glow).add(u.flashTint.mul(wash.add(rays.mul(u.flash).mul(0.1)))).add(aurora)
      .add(u.foam.mul(u.ambient).mul(white.mul(0.8)));
    return vec4(light.mul(below), 1);
  })();
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -12;
  mesh.name = 'osminok-sky-water';
  return mesh;
}

/* Drawn into the light buffer's caustic target, so they light snow, bubbles, and critters but not the murk */
export function createCausticQuad(u, waves, { rich = true } = {}) {
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false });
  material.blending = THREE.AdditiveBlending;
  material.colorNode = Fn(() => {
    const cut = lineAt(waves);
    const d = max(depthAtScreen(), 0);
    const below = aboveLine(cut.x).oneMinus();
    const out = vec4(0).toVar();
    If(below.greaterThan(0).and(d.lessThan(100)).and(u.caustics.greaterThan(0.001)), () => {
      const x = textX();
      const sx = x.add(d.mul(u.window.sub(0.5).mul(0.45)));
      const cell = max(CAUSTICS.scale, 1);
      const pBase = vec2(sx, d.mul(0.85)).div(cell);
      const period = vec2(CAUSTIC_PERIOD, CAUSTIC_PERIOD);

      const rip = waves.rippleAt(sx, uTextDist.negate().sub(d.mul(0.35)), cell.mul(0.03));
      const swellPh = waves.uniforms.phase[0].x;
      const swellWarp = vec2(
        sin(fract(sx.mul(0.014).sub(swellPh)).mul(TAU)),
        cos(fract(sx.mul(0.011).add(d.mul(0.018)).sub(swellPh)).mul(TAU)),
      ).mul(0.28);
      const warpScroll = uCycle.mul(round(CAUSTICS.speed.mul(0.28 * (PERIOD / CAUSTIC_PERIOD))).mul(CAUSTIC_PERIOD));
      const w1 = tileNoise(pBase.mul(0.65).add(vec2(warpScroll, 3.1)), period).sub(0.5);
      const w2 = tileNoise(pBase.mul(0.65).add(vec2(17.3, warpScroll.negate().add(9.7))), period).sub(0.5);
      const warp = rip.mul(1.8).add(swellWarp).add(vec2(w1, w2).mul(1.1)).mul(CAUSTICS.warp);

      const orbit1 = fract(uCycle.mul(round(CAUSTICS.speed.mul(0.42 * PERIOD))).add(swellPh));
      const drift1 = uCycle.mul(round(CAUSTICS.speed.mul(0.32 * (PERIOD / CAUSTIC_PERIOD))).mul(CAUSTIC_PERIOD));
      const sharp = max(CAUSTICS.sharp, 0.2);
      const filament = (edge) => exp(edge.mul(sharp.mul(13)).negate()).mul(0.85)
        .add(exp(edge.mul(sharp.mul(4.8)).negate()).mul(0.32));

      const f1 = filament(causticEdge(pBase.add(warp).add(vec2(drift1, 0)), period, orbit1));
      let net = f1.mul(1.05);
      if (rich) {
        const orbit2 = fract(uCycle.mul(round(CAUSTICS.speed.mul(0.61 * PERIOD))).sub(waves.uniforms.phase[0].y));
        const drift2 = uCycle.mul(round(CAUSTICS.speed.mul(0.24 * (PERIOD / CAUSTIC_PERIOD))).mul(CAUSTIC_PERIOD));
        const pR = pBase.add(warp.mul(0.8));
        const p2 = vec2(pR.x.mul(0.7986).sub(pR.y.mul(0.6018)), pR.x.mul(0.6018).add(pR.y.mul(0.7986)))
          .mul(1.42).add(vec2(drift2.negate(), 11.7));
        const f2 = filament(causticEdge(p2, period, orbit2));
        net = f1.mul(0.55).add(f2.mul(0.4)).add(f1.mul(f2).mul(0.75));
      }

      const focus = clamp(length(rip).mul(0.8).add(waves.breakingOf(cut.y).mul(0.35)).add(0.72), 0.55, 1.45);
      const k = exp(d.div(-30))
        .mul(smoothstep(72, 100, d).oneMinus())
        .mul(smoothstep(0, 1.5, cut.x.sub(textY())))
        .mul(u.caustics)
        .mul(u.window.mul(0.9).add(0.6))
        .mul(focus);
      const col = ambientAt(d).mul(1.35).add(u.flashTint.mul(u.flash.mul(0.35).mul(exp(d.div(-25)))));
      out.assign(vec4(col.mul(net).mul(k).mul(u.flash.mul(1.5).add(1)).mul(below), 1));
    });
    return out;
  })();
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
  mesh.frustumCulled = false;
  mesh.name = 'osminok-sky-caustics';
  return mesh;
}

/* Fits a unit quad `dist` m ahead to text-plane rows yTop–yBottom (m) */
export function placeBand(mesh, dist, yTop, yBottom, camY, viewM, aspect, textDist) {
  if (!(yTop > yBottom)) {
    mesh.visible = false;
    return;
  }
  const k = dist / textDist;
  mesh.visible = true;
  mesh.position.set(0, camY + ((yTop + yBottom) / 2 - camY) * k, -dist);
  mesh.scale.set(viewM * aspect * k * 1.04, (yTop - yBottom) * k, 1);
}
