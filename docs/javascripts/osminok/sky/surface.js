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
export const GOD_RAYS_TO = 210; // m, the water band's reach, where the aurora fades out
export const RAYS_TO = 110; // m, where the god rays end and, with no aurora, the water band
export const AURORA_MIN = 0.001; // below this the aurora skips its noise
export const SURFACE_HANG = 120; // m; past this the water column keys on flat depth, so the line buffer may stop

const CAUSTIC_PERIOD = 64;
export const PRELUDE_ORDER = 1e6; // after every other draw; no Group in the scene sets a renderOrder

/* Every motion, the 3D curtains' shape, and each hue's strength has a knob */
export const AURORA = {
  speed: uniform(1.69), // overall motion speed multiplier
  ripple: uniform(1.25), // fast flag-like kinks traveling along each curtain
  sway: uniform(3), // big, slow bends and swings over tens of seconds
  pulse: uniform(0.69), // rhythmic patch pulsing across the sky
  rays: uniform(1.69), // vertical rays shooting up, flaring, and fading
  polychroma: uniform(0.69), // strength of spectral color patches across the sky
  bright: uniform(0.69),
  // The 3D curtains only (high and medium tiers)
  soft: uniform(1.3), // blur along the sheet
  reach: uniform(1), // share of the curtain's height the glow climbs before fading to 1/e
  height: uniform(1.69),
  base: uniform(0.169), // rise per m ahead of the curtains' feet
  dist: uniform(1420), // m to the nearest curtain
  length: uniform(1.25), // half-span over distance
  count: uniform(3), // read on the CPU; up to the number the tier built
  hueLow: uniform(1), hueNa: uniform(1), hueMid: uniform(1), hueHigh: uniform(1), huePink: uniform(1), hueTeal: uniform(1),
};

/* The aurora's colors scaled by their strength knobs */
export const auroraHues = (u) => ({
  low: u.auroraLow.mul(AURORA.hueLow), na: u.auroraNa.mul(AURORA.hueNa), mid: u.auroraMid.mul(AURORA.hueMid),
  high: u.auroraHigh.mul(AURORA.hueHigh), pink: u.auroraPink.mul(AURORA.huePink), teal: u.auroraTeal.mul(AURORA.hueTeal),
});

export const CAUSTICS = {
  scale: uniform(5.5), // m per Voronoi caustic cell on the text plane
  speed: uniform(1.0), // cell orbit and drift speed multiplier
  warp: uniform(0.65), // wave-ripple refraction warp strength
  sharp: uniform(1.0), // caustic filament sharpness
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

/* Panel rows in SKY_KNOBS shape for merging into sky/index.js */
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

/* Tileable 2D Voronoi cell-edge distance (after Inigo Quilez & tuxalin, MIT; integer PCG hashed).
   Returns perpendicular distance to the nearest cell bisector: 0 along bright caustic filaments. */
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

/* Shooting vertical ray column: ignites near the curtain base, shoots upward, flares, and fades before wrap */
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

/* (height m, dx/dx0, 0) of the cut under this pixel, from the line buffer */
export const lineAt = (waves) => waves.line.at();

/* `ry` is the ray's rise per m ahead; a JS number folds in JS, since Firefox rejects all-literal WGSL */
export const skyTint = (u, ry) => {
  const k = typeof ry === 'number' ? Math.sqrt(Math.min(Math.max(ry * 1.8, 0), 1)) : sqrt(clamp(ry.mul(1.8), 0, 1));
  return mix(u.horizon, u.zenith, k).add(u.flashTint.mul(u.flash.mul(0.025)));
};

/* The default layer behind the clouds and aurora: the storm's glow. `dir` is a ray scaled so z is −1. */
export const stormBackdrop = (u) => (dir) => skyTint(u, dir.y);

/* Whole turns of a 0–1 texture offset per PERIOD, so the clock's wrap never shows */
const churn = (hz) => fract(cycles(hz));

/* The line's height (m) at this pixel's column while the line buffer renders, else 0; call inside a Fn */
const lineHeight = (u, waves) => {
  const h = float(0).toVar();
  If(u.lineOn.greaterThan(0), () => { h.assign(lineAt(waves).x); });
  return h;
};

/* Depth for a caller's `underwater` column: it hangs from the wave line at the surface and eases to flat 0 m by
   SURFACE_HANG, so its shafts start inside a crest instead of at a flat edge. Call inside a Fn. */
export const columnDepth = (u, waves, h = lineHeight(u, waves)) => {
  const flat = depthAtScreen();
  return max(flat.add(h.mul(smoothstep(0, SURFACE_HANG, flat).oneMinus())), 0);
};

/* Cheap enough for every depth: sky over the line, the water column under it. Replaces the kit's backdrop,
   whose flat 0 m seam shows under the waves. */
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
    // Off when no row can be above the line; deeper still, the line buffer stops and h stays 0
    If(u.skyOn.greaterThan(0), () => {
      out.assign(vec4(mix(out.xyz, skyTint(u, rayDir().y).add(dither()), aboveLine(h)), 1));
    });
    return out;
  })();
}

/* The aurora's motion phases on a separate clock (u.auroraCycle), shared by the ribbons and the 3D curtains */
export function auroraPhases(u) {
  // Whole turns per PERIOD of the aurora clock, plus driftA.y (wraps at 64) only through divisors of 64
  const turn = (hz, drift) => fract(u.auroraCycle.mul(round(AURORA.speed.mul(hz * PERIOD))).add(u.driftA.y.div(drift)));
  return {
    ripT1: turn(0.85, 4), ripT2: turn(1.35, 2),
    swayT1: turn(0.028, 64), swayT2: turn(0.045, 32), swayT3: turn(0.019, 64),
    pulseT1: turn(0.95, 4), pulseT2: turn(0.42, 8),
    rayT: [turn(0.55, 8), turn(0.88, 4)],
    // Gusts travel sideways a whole 64-cell repeat per lap of the clock
    gustFlow: u.auroraCycle.mul(round(AURORA.speed.mul(0.05 * PERIOD / 64)).mul(64)),
  };
}

/* The haze wall's share (0–1) over the horizon, for a ray `v` scaled so z is −1 */
export const hazeWall = (u, v, oy) => exp(max(v.y.sub(oy.div(9000)), 0).div(u.hazeStrength.mul(0.04).max(1e-3).negate()))
  .mul(clamp(u.hazeStrength, 0, 1));

/* The aurora's two flat ribbon curtains before cloud cover, for the tiers without 3D curtains; call inside a Fn */
function auroraRibbons(u, v) {
  const aur = vec3(0).toVar();
  const { ripT1, ripT2, swayT1, swayT2, swayT3, pulseT1, pulseT2, rayT, gustFlow } = auroraPhases(u);
  const hues = auroraHues(u);
  const gust = tileNoise(vec2(v.x.mul(0.6).sub(gustFlow), 2), vec2(64, 64)).mul(1.4).add(0.3);
  const swing = sin(swayT3.mul(TAU)).mul(0.8).mul(AURORA.sway);
  const pPhase = tileNoise(vec2(v.x.mul(1.2).add(u.driftA.y), 5), vec2(64, 64));
  const patch = tileNoise(vec2(v.x.mul(0.7).add(u.driftA.y), 9), vec2(64, 64));
  // Na orange and H red trade places along the arc; N2 pink rims the lower edge, N2+ violet the top, H-β teal the thin spots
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
    // 64 × 4 = 256: driftA.y's wrap moves the shots a whole ray repeat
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

/* Stars fade into the haze over the last few degrees above the horizon */
const starsOver = (u, v, oy) => starsAt(v).mul(u.starGain).mul(smoothstep(0, 0.04, v.y.sub(oy.div(9000))));

/* Far sky quad: backdrop, stars, two ribbon curtains of aurora (ripples, sway, pulse, and shooting rays), clouds,
   and horizon towers */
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
        // Skipped where cover lets 10% or less through
        if (ribbons) {
          If(u.aurora.greaterThan(AURORA_MIN).and(cl.w.greaterThan(0.1)), () => {
            aur.assign(auroraRibbons(u, v));
            aur.mulAssign(smoothstep(0.1, 0.22, cl.w));
          });
        }
        If(cl.w.greaterThan(0.02), () => { aur.addAssign(starsOver(u, v, oy)); });
        // The stars and aurora are far above the storm, so cloud hides them and they show only through the gaps
        sky.assign(sky.add(aur).mul(cl.w).add(cl.xyz));
        if (rich) {
          // Storm towers on the horizon, lit by flashes in their direction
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
        // The haze stands as a wall over the horizon, so the far sea melts into the cloud base with no line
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

/* Behind the Dive! overlay: black over the whole scene (u.preludeCover) with only the stars and aurora on it, so the
   scene renders and compiles underneath unseen; the engine keeps it last and fades the cover out on Dive! */
export function createPreludeQuad(u, { ribbons = true } = {}) {
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest: false, fog: false, forceSinglePass: true });
  material.colorNode = Fn(() => {
    const v = rayDir();
    const oy = max(uCamDepth.negate(), 0);
    const rgb = vec3(0).toVar();
    If(v.y.greaterThan(0), () => {
      rgb.assign(starsOver(u, v, oy));
      if (ribbons) If(u.aurora.greaterThan(AURORA_MIN), () => { rgb.addAssign(auroraRibbons(u, v)); });
      // The haze paints black here, so the stars and aurora fade out where the sea will be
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

/* Additive light in the top 200 m: whitewater under the line, god rays, each sea strike's glow under it, the
   flash wash, and the aurora */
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
    // Bubble curtains under breaking crests
    If(under.lessThan(14), () => {
      const curtain = texture(noise, vec2(textX().mul(0.11).sub(u.driftB.w), under.mul(0.012).add(0.21))).level(0).r;
      white.addAssign(smoothstep(0.55, 0.85, curtain).mul(breaking).mul(exp(under.div(-5))).mul(0.45));
    });
    const d = max(depth, 0);
    const x = textX();
    // The rays start at the wave line, so they slant inside crests too; the handoff keys on flat depth like the shafts
    const slant = x.add(under.mul(0.32));
    const flick = (rate) => uCycle.mul(64 * Math.round(rate * PERIOD / 64));
    const rays = float(0).toVar();
    If(d.lessThan(RAYS_TO), () => {
      const n1 = tileNoise(vec2(slant.mul(0.11), flick(0.18)), vec2(64, 64));
      const n2 = tileNoise(vec2(slant.mul(0.27).add(19), flick(0.31)), vec2(64, 64));
      const shafts = smoothstep(0.5, 0.9, n1).mul(smoothstep(0.3, 0.85, n2).mul(0.6).add(0.4));
      // Hands off to the water's shafts over the same 40 m they fade in across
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

/* Soft cellular caustics drawn into the light buffer's caustic target, so snow, bubbles, and critters near
   the surface shimmer without painting the murk or the water backdrop. */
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

      // Wave ripples and swell bend the cell walls so bright lines bunch where the surface focuses light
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

/* Sizes a unit quad at `dist` m ahead to cover text-plane rows from yTop down to yBottom (m) */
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
