import * as THREE from 'three/webgpu';
import { uniform, renderGroup, screenUV, smoothstep, vec3, exp, dot, mix, clamp, color } from 'three/tsl';
import { uViewM, uAspect, uTextDist, uCamDepth, depthAtScreen, swatch, mulberry32, PX_PER_M, LIGHTNING_HUES } from '../core/index.js';

/* m on the text plane */
export const textX = () => screenUV.x.sub(0.5).mul(uViewM).mul(uAspect);
export const textY = () => depthAtScreen().negate();

/* 1 above the wave line, 0 below */
export const aboveLine = (cutY) => smoothstep(-0.5 / PX_PER_M, 0.5 / PX_PER_M, textY().sub(cutY));

/* Scaled so z is −1 */
export const rayDir = () => vec3(textX().div(uTextDist), textY().add(uCamDepth).div(uTextDist), -1);

/* Each light: a = (x, y, z world m, flash), b = (radius m, sea foot x m, sea flash, 0), c = color */
export function createSkyUniforms(lights = 1) {
  const u = {
    zenith: uniform(swatch(0x090a10)),
    horizon: uniform(swatch(0x3e2a1e)),
    cloudLit: uniform(swatch(0x55505c)),
    cloudDark: uniform(swatch(0x07080c)),
    flashTint: uniform(swatch(0xd4e6ff)),
    seaTop: uniform(swatch(0x050d12)),
    seaGlow: uniform(swatch(0x1d6458)),
    foam: uniform(swatch(0x998e7d)),
    flash: uniform(0), // all strike light, soft-capped
    channel: uniform(0), // 0–1, the brightest
    strike: uniform(new THREE.Vector3(0, 600, -2000)), // world m, the brightest
    seaHit: uniform(new THREE.Vector4(0, 0, -2000, 0)), // the brightest: xyz world m, w light
    lights: Array.from({ length: lights }, () => ({ a: uniform(new THREE.Vector4()), b: uniform(new THREE.Vector4(1, 0, 0, 0)), c: uniform(swatch(0xd4fcff)) })),
    storm: uniform(0.9),
    cover: uniform(0.9),
    rain: uniform(0.9),
    wind: uniform(56), // m/s along +x
    spindrift: uniform(1),
    stormLight: uniform(0.2), // 0–1 daylight left under the storm
    ambient: uniform(0.5),
    aurora: uniform(0),
    godRays: uniform(1),
    caustics: uniform(1),
    window: uniform(0.5), // 0–1 tilt of Snell's window
    silver: uniform(1),
    ceiling: uniform(1), // underside opacity
    skyOn: uniform(1), // 0 when no row can be above the wave line
    lineOn: uniform(1), // 0 when the line buffer stops rendering
    hazeStrength: uniform(1.3), // 0–2
    hazeStart: uniform(250), // m
    driftA: uniform(new THREE.Vector4()), // tiles: towers (x) mod 1, aurora folds (y) mod 64, rays (z) mod 256
    driftB: uniform(new THREE.Vector4()), // tiles, mod 1: sea foam (z) and face foam (w)
    driftC: uniform(new THREE.Vector4()), // m: foam streaks (x), churn (y), and lace (z); w turns breaking patches
    seaFoam: uniform(0.6), // 0–1, Beaufort 10–12
    foamLife: uniform(10), // s to 1/e
    foamFresh: uniform(1),
    foamStreak: uniform(1),
    foamLace: uniform(1),
    foamSheet: uniform(1),
    streakSpace: uniform(1),
    streakWidth: uniform(1.8), // m, half-width
    streakLength: uniform(70), // m
    auroraLow: uniform(swatch(0xff5a2a)),
    auroraMid: uniform(swatch(0xd8243c)),
    auroraHigh: uniform(swatch(0x8a3cd8)),
    auroraNa: uniform(swatch(0xffa424)), // Na D, 589 nm
    auroraPink: uniform(swatch(0xff3d8a)), // N2 first positive band
    auroraTeal: uniform(swatch(0x1fc8d0)), // H-β, 486 nm
    auroraCycle: uniform(0), // 0–1 per PERIOD, on a separate clock that runs slow behind the Dive! overlay
    auroraGain: uniform(1),
    starGain: uniform(1),
    preludeCover: uniform(0), // 0–1, set by the engine
  };
  for (const v of Object.values(u)) {
    if (Array.isArray(v)) for (const slot of v) for (const x of Object.values(slot)) x.setGroup(renderGroup);
    else v.setGroup(renderGroup);
  }
  return u;
}

/* Tiling RGBA8: r billows, g detail, b ridged streaks, a lobes (inverted Worley) */
export function bakeCloudNoise(seed, size) {
  const rng = mulberry32(seed);
  const lattice = (n) => Float32Array.from({ length: n * n }, () => rng());
  const octaves = [4, 8, 16, 32, 64].map((n) => ({ n, v: lattice(n) }));
  const at = ({ n, v }, x, y) => {
    const fx = x * n, fy = y * n;
    const ix = Math.floor(fx), iy = Math.floor(fy);
    let tx = fx - ix, ty = fy - iy;
    tx = tx * tx * (3 - 2 * tx);
    ty = ty * ty * (3 - 2 * ty);
    const i0 = ix % n, i1 = (ix + 1) % n, j0 = (iy % n) * n, j1 = ((iy + 1) % n) * n;
    const a = v[j0 + i0] + (v[j0 + i1] - v[j0 + i0]) * tx;
    const b = v[j1 + i0] + (v[j1 + i1] - v[j1 + i0]) * tx;
    return a + (b - a) * ty;
  };
  const fbm = (x, y, from, count, gain = 0.5) => {
    let s = 0, w = 1, total = 0;
    for (let o = from; o < from + count && o < octaves.length; o++) {
      s += at(octaves[o], x, y) * w;
      total += w;
      w *= gain;
    }
    return s / total;
  };
  const cells = [12, 24].map((n) => ({ n, p: Float32Array.from({ length: n * n * 2 }, () => rng()) }));
  const lobe = ({ n, p }, x, y) => {
    const fx = x * n, fy = y * n, ix = Math.floor(fx), iy = Math.floor(fy);
    let d2 = 9;
    for (let j = -1; j <= 1; j++) {
      for (let i = -1; i <= 1; i++) {
        const cx = (((ix + i) % n) + n) % n, cy = (((iy + j) % n) + n) % n, c = (cy * n + cx) * 2;
        const dx = ix + i + 0.15 + 0.7 * p[c] - fx, dy = iy + j + 0.15 + 0.7 * p[c + 1] - fy;
        d2 = Math.min(d2, dx * dx + dy * dy);
      }
    }
    return Math.max(0, 1 - d2 * 1.6);
  };
  const data = new Uint8Array(size * size * 4);
  const ridged = { n: 32, v: lattice(32) };
  const contrast = (v) => Math.min(1, Math.max(0, (v - 0.5) * 1.8 + 0.5));
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const x = i / size, y = j / size, o = (j * size + i) * 4;
      data[o] = 255 * contrast(fbm(x, y, 0, 5));
      data[o + 1] = 255 * fbm(x, y, 2, 3, 0.6);
      data[o + 2] = 255 * (1 - Math.abs(at(ridged, x, y) * 2 - 1)) ** 2;
      data[o + 3] = 255 * Math.min(1, lobe(cells[0], x, y) * 0.65 + lobe(cells[1], x, y) * 0.45);
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

/* The far sea, clouds, and horizon all fade to this, so no line shows where they meet */
export const hazeColor = (u) => mix(u.horizon.mul(0.45).add(u.cloudLit.mul(0.25)), u.foam.mul(u.ambient).mul(0.3), u.storm.mul(u.spindrift).mul(0.3))
  .add(u.flashTint.mul(u.flash.mul(0.08)));

/* 0–1 over `dist` m */
export const hazeAt = (u, dist) => exp(dist.sub(u.hazeStart).max(0).mul(u.hazeStrength).mul(u.rain.mul(0.5).add(0.5)).mul(u.seaFoam.mul(0.5).add(0.75)).div(-1400)).oneMinus();

/* 0–1 crest foam from dx/dx0; spray launches on the same gate */
export const foamOf = (u, jac) => {
  const hi = u.storm.mul(0.4).add(0.52);
  return smoothstep(hi.sub(0.3), hi, jac).oneMinus();
};

/* Near x for small sums, never past `cap` */
export const softCap = (x, cap) => exp(x.div(-cap)).oneMinus().mul(cap);

/* Mirrors the kit's lightningColor */
export const paletteNode = (r) => {
  const x = clamp(r, 0, 1).mul(LIGHTNING_HUES.length - 1);
  return LIGHTNING_HUES.slice(1).reduce((c, next, i) => mix(c, color(next), clamp(x.sub(i), 0, 1)), color(LIGHTNING_HUES[0]));
};

/* `p` in world m; uncapped */
export const slotLight = (u, p, from = 0, to = u.lights.length) => {
  let sum = vec3(0);
  for (let i = from; i < to; i++) {
    const { a, b, c } = u.lights[i];
    const d = p.sub(a.xyz);
    sum = sum.add(c.mul(a.w.mul(exp(dot(d, d).div(b.x.mul(b.x).negate())))));
  }
  return sum;
};

/* r188's compileAsync takes depth and stencil from the renderer, not the target, so they are swapped in here */
export function compileQuad(renderer, quad, target) {
  const previous = renderer.getRenderTarget(), { depth, stencil } = renderer;
  renderer.depth = target.depthBuffer;
  renderer.stencil = target.stencilBuffer;
  renderer.setRenderTarget(target);
  // compileAsync culls against the last render's frustum
  quad.frustumCulled = false;
  try {
    return renderer.compileAsync(quad, quad.camera);
  } finally {
    renderer.setRenderTarget(previous);
    renderer.depth = depth;
    renderer.stencil = stencil;
  }
}
