import * as THREE from 'three/webgpu';
import {
  Fn, vec2, vec3, vec4, uv, varying, positionLocal, cameraPosition, smoothstep, exp, sin, fract, max, min, mix, clamp, floor,
  step, screenSize, length,
} from 'three/tsl';
import { TAU, uViewM, uCamDepth, uTextDist, tileNoise, hash21, instancedQuads, slot } from '../core/index.js';
import { AURORA, auroraPhases, auroraHues, hazeWall, lineAt } from './surface.js';
import { aboveLine, rayDir } from './common.js';

const STEP = 420; // m between curtains, behind the nearest
const FAR_LIMIT = 3800; // m; the camera's far plane is 4000
const RAY_COLS = 3; // columns per ray
const MIN_PX = 3; // narrowest column on screen, in device px; thinner ones alias into stripes

/* Real 3D curtains for the beefy tiers: each is a row of wide, soft vertical glows strung along a path that ripples,
   sways, and bends in depth, so a fold seen edge-on stacks its glows and brightens. */
export function createCurtains(u, waves, clouds, { curtains = 3, cols = 72 } = {}) {
  // aA = (curtain, s along it 0–1, 0, 0)
  const geo = instancedQuads(curtains * cols, ['aA'], (rng, row, i) => {
    row[0] = [Math.floor(i / cols), ((i % cols) + 0.5) / cols, 0, 0];
  }, 77);
  const a = slot('aA');
  const k = a.x, s = a.y;
  const ph = auroraPhases(u);
  const hue = auroraHues(u);
  // Distance to each curtain's centerline, held inside the far plane with room for the path's bends
  const zk = min(AURORA.dist.add(k.mul(STEP)), FAR_LIMIT / 1.6);
  const halfX = zk.mul(AURORA.length);
  const n = (sx, row) => tileNoise(vec2(s.mul(sx).add(u.driftA.y).add(k.mul(17)), k.mul(7).add(row)), vec2(64, 64));

  const fold = n(6, 0).sub(0.5);
  const gust = tileNoise(vec2(s.mul(3).sub(ph.gustFlow), k.add(2)), vec2(64, 64)).mul(1.4).add(0.3);
  const bend = sin(fract(s.mul(1.4).add(ph.swayT1).add(k.mul(0.4))).mul(TAU)).mul(0.16)
    .add(sin(fract(ph.swayT2.add(k.mul(0.37))).mul(TAU)).mul(0.05)).mul(AURORA.sway);
  const rip = sin(fract(s.mul(9).add(k.mul(3)).sub(ph.ripT1)).mul(TAU)).mul(0.035)
    .add(sin(fract(s.mul(14).add(k.mul(5)).sub(ph.ripT2)).mul(TAU)).mul(0.012)).mul(gust).mul(AURORA.ripple);
  const swing = sin(ph.swayT3.mul(TAU)).mul(0.06).mul(AURORA.sway);
  const px = s.mul(2).sub(1).mul(halfX).add(swing.mul(zk));
  const pz = zk.mul(fold.mul(0.5).add(bend).add(rip).add(1));

  // Rays: a run of columns ignites, its glow climbs, flares, and fades, tapered across the run
  const run = s.mul(cols / RAY_COLS);
  const rayId = floor(run).add(k.mul(1000));
  const life = fract(mix(ph.rayT[0], ph.rayT[1], step(0.5, hash21(vec2(rayId, 7)))).add(hash21(vec2(rayId, 13))));
  const taper = sin(fract(run).mul(Math.PI));
  const lit = step(0.55, hash21(vec2(rayId, 41))).mul(taper.mul(taper)).mul(AURORA.rays);
  const flare = smoothstep(0, 0.14, life).mul(smoothstep(0.55, 1, life).oneMinus()).mul(lit);
  const base = zk.mul(n(4, 30).mul(0.05).add(AURORA.base).add(k.mul(0.02)));
  const height = zk.mul(n(5, 40).mul(0.12).add(0.22)).mul(AURORA.height).mul(flare.mul(0.25).add(1));
  const lean = sin(ph.swayT2.mul(TAU)).mul(0.06).mul(AURORA.sway).add(0.03);

  // Each glow spans 6 × softness spacings, so the sheet blurs into silk; one widened to MIN_PX dims to keep its light
  const spacing = halfX.mul(2 / cols);
  const dist = length(vec3(px, base.add(height.mul(0.5)), pz));
  const minW = dist.mul(uViewM).div(uTextDist).div(screenSize.y).mul(MIN_PX);
  const want = spacing.mul(AURORA.soft.mul(6));
  const width = max(want, minW);
  const hq = positionLocal.y.add(0.5).mul(1.2).sub(0.15);
  const position = cameraPosition.add(vec3(
    px.add(positionLocal.x.mul(width)).add(lean.mul(height).mul(hq)),
    base.add(height.mul(hq)),
    pz.negate(),
  ));

  const pPhase = n(5, 5);
  const beat1 = sin(fract(ph.pulseT1.add(pPhase.mul(1.5))).mul(TAU)).mul(0.5).add(0.5);
  const beat2 = sin(fract(ph.pulseT2.add(pPhase.mul(2.1))).mul(TAU)).mul(0.5).add(0.5);
  const pulse = mix(1, beat1.mul(beat1).mul(0.75).add(beat2.mul(0.45)).add(0.22), clamp(AURORA.pulse, 0, 1))
    .mul(max(AURORA.pulse.sub(1), 0).mul(beat1.mul(beat1).mul(0.65)).add(1));
  // A slow swell of brightness along the sheet; per-column changes read as stripes
  const swell = n(2.5, 50).mul(0.6).add(0.55);
  const vGain = varying(want.div(width).mul(pulse).mul(swell).div(AURORA.soft));
  // Per column: flare life, whether it flares, Na share, and patch hue
  const vRay = varying(vec4(life, lit, smoothstep(0.35, 0.75, n(0.9, 3)), n(3, 9)));

  const glow = Fn(() => {
    const h = uv().y.mul(1.2).sub(0.15);
    const across = uv().x.mul(2).sub(1);
    // Light falls off softly on both sides of the sheet and below its foot, reaching 0 at the quad's edges
    const halo = exp(across.mul(across).mul(-2.5)).sub(Math.exp(-2.5)).mul(1 / (1 - Math.exp(-2.5)));
    const profile = smoothstep(-0.15, 0.03, h).mul(exp(max(h, 0).div(AURORA.reach.max(0.02).negate())))
      .add(exp(h.mul(h).mul(-120)).mul(0.35)).mul(smoothstep(0.85, 1.05, h).oneMinus());
    const tip = vRay.x.mul(1.3);
    const shot = smoothstep(tip.sub(0.08), tip.add(0.12), h).oneMinus().mul(smoothstep(tip.sub(0.7), tip.sub(0.1), h))
      .mul(smoothstep(0, 0.14, vRay.x).mul(smoothstep(0.55, 1, vRay.x).oneMinus())).mul(vRay.y);
    // Osminok's atmosphere: Na orange and H red low, N2 pink at the foot, N2+ violet high, H-β teal in thin tops
    const low = mix(hue.low, hue.na, vRay.z);
    const tint = mix(mix(low, hue.mid, smoothstep(0.12, 0.5, h)), hue.high, smoothstep(0.42, 0.86, h))
      .add(hue.pink.mul(smoothstep(0, 0.15, h).oneMinus().mul(0.55)))
      .add(hue.teal.mul(smoothstep(0.68, 1, h).mul(0.22)))
      .add(mix(hue.teal, hue.pink, vRay.w).mul(smoothstep(0.55, 0.85, vRay.w).mul(AURORA.polychroma).mul(0.3)))
      .add(hue.high.mul(shot.mul(smoothstep(0.38, 0.84, h)).mul(0.3)));
    return tint.mul(halo.mul(profile).mul(shot.mul(0.9).add(1)).mul(vGain))
      .mul(u.aurora.mul(0.6 * 0.2)).mul(AURORA.bright).mul(u.auroraGain);
  });

  const make = (prelude) => {
    const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest: !prelude, fog: false });
    material.blending = THREE.AdditiveBlending;
    material.positionNode = position;
    material.colorNode = Fn(() => {
      const v = rayDir();
      const oy = max(uCamDepth.negate(), 0);
      const c = glow().toVar();
      if (prelude) {
        c.mulAssign(hazeWall(u, v, oy).oneMinus().mul(u.preludeCover));
      } else {
        // Behind the storm: only through the cloud gaps, only above the wave line, and under the horizon haze
        const cl = clouds.at();
        c.mulAssign(cl.w.mul(smoothstep(0.1, 0.22, cl.w)).mul(aboveLine(lineAt(waves).x)).mul(hazeWall(u, v, oy).oneMinus()));
      }
      return vec4(c, 1);
    })();
    const mesh = new THREE.Mesh(geo, material);
    mesh.frustumCulled = false;
    mesh.name = prelude ? 'osminok-sky-curtains-prelude' : 'osminok-sky-curtains';
    return mesh;
  };

  const scene = make(false);
  scene.renderOrder = -19; // just after the far quad
  return {
    scene,
    /* The prelude's copy, drawn over the black; renderOrder is the caller's */
    prelude: () => make(true),
    /* Shows the first `count` curtains, up to the number built */
    setCount(count) { geo.instanceCount = Math.max(1, Math.min(curtains, Math.round(count))) * cols; },
    dispose(...meshes) {
      geo.dispose();
      for (const m of [scene, ...meshes]) m?.material.dispose();
    },
  };
}
