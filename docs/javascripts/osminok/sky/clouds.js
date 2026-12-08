import * as THREE from 'three/webgpu';
import {
  Fn, If, Loop, Break, float, vec2, vec3, vec4, uniform, texture, texture3D, screenUV, mix, smoothstep, clamp, max, min,
  exp, sqrt, length, fract, interleavedGradientNoise, screenCoordinate,
} from 'three/tsl';
import { uCamDepth, uViewM, uAspect, uTextDist, dither } from '../core/index.js';
import { rayDir, softCap, slotLight, hazeColor, compileQuad } from './common.js';
import { bakeCloudVolume } from './cloud-bake.js';

const VOLUME = 64; // texels a side, RGBA8: 1 MB
// Heights in m: scud, the hanging lobes under the deck, the deck's base, and its top. The base sits at the
// crawlers' 230–300 m and the bolts' 300–430 m tops, so strikes leave it.
const SCUD_LO = 120, SCUD_HI = 240, LOBE_LO = 190, BASE = 320, TOP = 2400;
// m per texture tile: billows across and up, erosion detail, lobes, the warp, the gaps, and the roil
const SHAPE_XZ = 3600, SHAPE_Y = 2600, MID = 1100, DETAIL = 420, LOBE = 2000, WARP = 9000, GAP = 15000, ROIL = 6400;
const SIGMA = 1 / 18; // per m at density 1
// Toward the copper glow on the horizon, low and ahead to the left
const SUN = new THREE.Vector3(-0.55, 0.16, -1).normalize();
const HAZE = 15000; // m

/* Per tier: the march's steps, the target's size divisor, one sample toward the light, the warp per step, the
   m marched past the first sample, the density scale, and the 3 × 3 blur's share. Few steps outline each one's
   edge, so the cheap tiers march a softer, shorter deck. */
export const CLOUD_TIERS = {
  high: { steps: 26, div: 2, shadow: true, warpEach: true, span: 16000, soft: 1, blur: 0.6 },
  medium: { steps: 18, div: 3, shadow: true, warpEach: true, span: 13000, soft: 1, blur: 0.6 },
  low: { steps: 12, div: 4, shadow: false, warpEach: false, span: 6000, soft: 0.4, blur: 0.4 },
  min: { steps: 8, div: 4, shadow: false, warpEach: false, span: 4500, soft: 0.3, blur: 0 },
};
// Share of each new march in the history; the moving jitter lets the slices blend into a gradient. An 8-bit
// history stalls up to 0.5 / KEEP_NEW levels off (2 measured); a larger share shows the slices far more.
const KEEP_NEW = 0.15;
// s of clock between renders past which the history drops
const STALE = 0.5;
// m/s the deck's billows drift per m/s of wind, along x and z; they mirror update()'s offsets
const DRIFT_X = 1.4, DRIFT_Z = 0.2;
const ROIL_TURN = 150; // s for the roil's heading to come around at speed 1

export const CLOUD_KNOBS = [
  {
    title: 'Clouds',
    open: false,
    items: [
      ['roil', 'Roil', 0, 2, 0.01],
      ['roilSpeed', 'Roil speed', 0, 4, 0.01],
    ],
  },
];

let volumeData = null;
let volumeWaiters = null;
/* One bake a page, in a worker when there is one; `done(data)` runs once it lands */
function whenVolume(done) {
  if (volumeData) return done(volumeData);
  if (volumeWaiters) return volumeWaiters.push(done);
  volumeWaiters = [done];
  const land = (data) => {
    if (!volumeWaiters) return;
    volumeData = data;
    volumeWaiters.forEach((f) => f(data));
    volumeWaiters = null;
  };
  try {
    const worker = new Worker(new URL('./cloud-bake.js', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => { land(e.data); worker.terminate(); };
    worker.onerror = () => { worker.terminate(); land(bakeCloudVolume(VOLUME)); };
    worker.postMessage({ size: VOLUME, seed: 7 });
  } catch {
    land(bakeCloudVolume(VOLUME));
  }
}

/* The storm deck as a volume: marched into a small target that the sky quad and the sea's reflection read.
   Rendered by render(); `at(uv)` is (cloud color, transmittance) there. */
export function createClouds(u, tierName = 'high') {
  const tier = CLOUD_TIERS[tierName] ?? CLOUD_TIERS.high;
  const vol = new THREE.Data3DTexture(new Uint8Array(VOLUME * VOLUME * VOLUME * 4), VOLUME, VOLUME, VOLUME);
  vol.format = THREE.RGBAFormat;
  vol.type = THREE.UnsignedByteType;
  vol.minFilter = vol.magFilter = THREE.LinearFilter;
  vol.wrapS = vol.wrapT = vol.wrapR = THREE.RepeatWrapping;
  vol.unpackAlignment = 1;
  vol.needsUpdate = true;
  const ready = uniform(0);
  const frame = uniform(0); // frames, wrapped at 1000
  let disposed = false;
  // Declared before whenVolume, which calls back at once when the bake is cached
  let drop = true, sinceDt = 0;
  whenVolume((data) => {
    if (disposed) return;
    vol.image.data.set(data);
    vol.needsUpdate = true;
    ready.value = 1;
    drop = true;
  });

  // Texture-space offsets, wrapped on the CPU and subtracted, so features move with them: wind drift (xz) and rising
  // churn (y) of the billows, then the warp's drift (xz) and the gaps' (w)
  const drift = uniform(new THREE.Vector4());
  const flow = uniform(new THREE.Vector4());
  const seedAt = uniform(new THREE.Vector3());
  const offs = new Float64Array(8);
  const roil = uniform(1);
  const roilFlow = uniform(new THREE.Vector3());
  const roilOffs = new Float64Array(3);
  let roilSpeed = 1, roilHeading = 0;

  const target = new THREE.RenderTarget(1, 1, { type: THREE.UnsignedByteType, depthBuffer: false });
  const pxSize = new THREE.Vector2();
  target.texture.minFilter = target.texture.magFilter = THREE.LinearFilter;
  target.texture.generateMipmaps = false;

  const tex = (p) => texture3D(vol, p).level(0);
  // Transparent with no blending, so the transmittance lands in alpha as written; opaque output forces alpha to 1
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, blending: THREE.NoBlending, depthTest: false, depthWrite: false });
  material.colorNode = Fn(() => {
    const v = rayDir();
    const oy = max(uCamDepth.negate(), 0);
    const out = vec4(0, 0, 0, 1).toVar();
    If(v.y.greaterThan(1e-4).and(ready.greaterThan(0)), () => {
      const vlen = length(v);
      const t0 = float(SCUD_LO).sub(oy).div(v.y).max(0);
      const t1 = float(TOP).sub(oy).div(v.y).min(t0.add(tier.span));
      const span = t1.sub(t0);
      // A whole step, offset by the golden ratio each frame, so the history averages every slice position
      const jitter = fract(interleavedGradientNoise(screenCoordinate.xy).add(frame.mul(0.618034)));
      // Two-stage warp, as in the Firmament nebula: a roil field on a separate clock bends where the warp is read
      const warpAt = (p) => {
        const r = tex(p.div(ROIL).sub(roilFlow).add(vec3(0.31, 0.57, 0.83))).ba.sub(0.5).mul(roil.mul(0.45));
        const at = p.div(WARP).sub(vec3(flow.x, flow.z.mul(0.5), flow.y)).add(vec3(r.x, r.y.mul(0.4), r.y));
        return tex(at).ba.sub(0.5).mul(0.5);
      };
      const warp0 = warpAt(vec3(v.x.mul(t0), float(BASE), t0.negate()));
      const C = vec3(0).toVar(), T = float(1).toVar();
      const haze = hazeColor(u);
      const lightSum = vec3(0).toVar();
      Loop(tier.steps, ({ i }) => {
        // Steps bunch toward the first sample, where the deck's underside is
        const f0 = float(i).add(jitter).div(tier.steps);
        const f1 = float(i).add(jitter).add(1).div(tier.steps);
        const t = t0.add(span.mul(f0.mul(f0)));
        const dt = span.mul(f1.mul(f1).sub(f0.mul(f0)));
        const p = vec3(v.x.mul(t), oy.add(v.y.mul(t)), t.negate());
        const w = tier.warpEach ? warpAt(p) : warp0;
        // Columns drifting with the wind; toward one the cover thins, so the deck frays into billows
        const gapN = tex(vec3(p.x.div(GAP).sub(flow.w), 0.37, p.z.div(GAP).add(seedAt.x))).a;
        const open = smoothstep(0.7, 0.84, gapN.add(u.cover.oneMinus().mul(0.4))).oneMinus();
        const cover = u.cover.mul(0.62).add(0.3).mul(mix(0.3, 1, open));
        const q = vec3(p.x.div(SHAPE_XZ), p.y.div(SHAPE_Y), p.z.div(SHAPE_XZ)).sub(drift.xyz).add(seedAt).add(vec3(w.x, w.y.mul(0.4), w.y));
        const shape = tex(q).r.mul(0.62).add(tex(p.div(MID).sub(drift.xyz.mul(1.8)).add(vec3(w.x, 0, w.y).mul(1.5))).r.mul(0.38));
        const h = p.y.sub(BASE).div(TOP - BASE);
        const profile = smoothstep(-0.02, 0.04, h).mul(smoothstep(0.3, 1, h).oneMinus());
        const deck = smoothstep(cover.oneMinus(), cover.oneMinus().add(0.22), shape);
        const detail = tex(p.div(DETAIL).sub(drift.xyz.mul(4))).g;
        // Erosion bites the thin edges
        const dens = clamp(deck.mul(1.8).sub(detail.oneMinus().mul(deck.oneMinus().mul(0.9).add(0.25))), 0, 1).mul(profile).toVar();
        // Mammatus under thick deck
        If(p.y.lessThan(BASE).and(p.y.greaterThan(LOBE_LO)), () => {
          const hang = float(BASE).sub(p.y).div(BASE - LOBE_LO);
          const cells = tex(vec3(p.x.div(LOBE), p.y.div(LOBE * 0.6), p.z.div(LOBE)).sub(drift.xyz).add(vec3(w.x, 0, w.y))).g;
          dens.assign(max(dens, smoothstep(hang.mul(0.3).add(0.48), hang.mul(0.3).add(0.54), cells).mul(smoothstep(0.1, 0.45, deck))));
        });
        // Scud below the deck, drifting faster than it
        If(p.y.lessThan(SCUD_HI), () => {
          const rag = tex(vec3(p.x.div(SHAPE_XZ * 0.2), p.y.div(600), p.z.div(SHAPE_XZ * 0.45)).sub(vec3(drift.x.mul(5), drift.y, drift.z.mul(2))).add(vec3(w.x, 0, w.y))).r;
          const band = smoothstep(SCUD_LO, SCUD_LO + 40, p.y).mul(smoothstep(SCUD_HI - 50, SCUD_HI, p.y).oneMinus());
          dens.assign(max(dens, smoothstep(0.6, 0.78, rag).mul(band).mul(u.cover).mul(0.8)));
        });
        dens.mulAssign(smoothstep(0, 0.35, open));
        If(dens.greaterThan(0.002), () => {
          // Dim light from the storm above, and the horizon's copper glow, dimmed by the cloud toward it where the
          // tier affords that sample
          const sky = smoothstep(-0.1, 0.7, h).mul(0.7).add(0.15).mul(exp(dens.mul(-1.2)));
          let toSun = dens.mul(0.8).add(smoothstep(0, 0.5, h).mul(0.6));
          if (tier.shadow) {
            const s = p.add(vec3(SUN.x * 180, SUN.y * 180, SUN.z * 180));
            const ds = tex(vec3(s.x.div(SHAPE_XZ), s.y.div(SHAPE_Y), s.z.div(SHAPE_XZ)).sub(drift.xyz).add(seedAt).add(vec3(w.x, w.y.mul(0.4), w.y))).r;
            toSun = toSun.add(clamp(ds.sub(cover.oneMinus()).div(cover), 0, 1).mul(3.2));
          }
          const sun = exp(toSun.mul(-1.4)).mul(smoothstep(LOBE_LO, BASE + 900, p.y).oneMinus().mul(0.7).add(0.3));
          let col = mix(u.cloudDark, u.cloudLit, sky).add(u.horizon.mul(sun.mul(0.6)));
          // More in thin cloud, which lets the strike's light out
          const flash = slotLight(u, p).mul(dens.mul(-2.5).exp().mul(0.6).add(0.4));
          lightSum.addAssign(flash.mul(T));
          col = col.add(softCap(flash, 0.9).mul(0.8));
          const a = exp(dens.mul(dt.mul(vlen)).mul(-SIGMA * tier.soft)).oneMinus();
          const hazed = mix(haze, col, exp(t.div(-HAZE * tier.span / 16000)));
          C.addAssign(hazed.mul(a).mul(T));
          T.mulAssign(a.oneMinus());
        });
        If(T.lessThan(0.01), () => { Break(); });
      });
      // The 8-bit target clips at 1, so bright cores add a soft bloom
      const lit = C.add(softCap(lightSum, 0.5).mul(0.15));
      out.assign(vec4(sqrt(clamp(lit, 0, 1)).add(dither()), T));
    });
    return out;
  })();
  const quad = new THREE.QuadMesh(material);

  // Temporal resolve: the new march, lightly blurred, blends into last frame's result moved to where the deck
  // drifted. The history is clamped to the new frame's 3 × 3 range, so a strike lights and goes dark at once.
  const history = [0, 1].map(() => {
    const t = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
    t.texture.minFilter = t.texture.magFilter = THREE.LinearFilter;
    t.texture.generateMipmaps = false;
    return t;
  });
  const texel = uniform(new THREE.Vector2(1, 1));
  const moved = uniform(new THREE.Vector3()); // m the billows drifted since the last render
  const camWas = uniform(0); // m of camera height over 0 m at the last render
  const fresh = uniform(1); // 1 drops the history
  // Base nodes: every sample is a clone that reads its value through them, so one assignment swaps them all
  const prev = texture(history[0].texture);
  const result = texture(history[1].texture);
  const resolve = new THREE.MeshBasicNodeMaterial({ transparent: true, blending: THREE.NoBlending, depthTest: false, depthWrite: false });
  resolve.colorNode = Fn(() => {
    const v = rayDir();
    // Taps stay on the pixel's side of the horizon, where the march writes empty sky
    const above = v.y.greaterThan(1e-4);
    const vyStep = texel.y.mul(uViewM).div(uTextDist);
    const at = (dx, dy) => texture(target.texture, screenUV.add(texel.mul(vec2(dx, dy)))).level(0);
    const c = at(0, 0);
    let lo = c, hi = c, tent = c.mul(4);
    for (const [dx, dy, w] of [[-1, 0, 2], [1, 0, 2], [0, -1, 2], [0, 1, 2], [-1, -1, 1], [1, -1, 1], [-1, 1, 1], [1, 1, 1]]) {
      const n = dy ? v.y.sub(vyStep.mul(dy)).greaterThan(1e-4).equal(above).select(at(dx, dy), c) : at(dx, dy);
      lo = min(lo, n);
      hi = max(hi, n);
      tent = tent.add(n.mul(w));
    }
    const now = tier.blur ? mix(c, tent.div(16), tier.blur) : c;
    // The deck's base along this pixel's ray stands in for the cloud's depth when moving the history
    const oy = max(uCamDepth.negate(), 0);
    const t = max(float(BASE).sub(oy), 50).div(max(v.y, 1e-3));
    const p = vec3(v.x.mul(t), oy.add(v.y.mul(t)), t.negate()).sub(moved);
    const back = vec2(p.x, p.y.sub(camWas)).div(max(p.z.negate(), 1e-3));
    const uvWas = vec2(back.x.mul(uTextDist).div(uViewM.mul(uAspect)).add(0.5), float(0.5).sub(back.y.mul(uTextDist).div(uViewM)));
    const inside = uvWas.x.greaterThanEqual(0).and(uvWas.x.lessThanEqual(1)).and(uvWas.y.greaterThanEqual(0)).and(uvWas.y.lessThanEqual(1));
    const old = clamp(prev.sample(uvWas).level(0), lo, hi);
    // A select, so a dropped history never reaches the output even if it holds NaN
    return inside.and(p.z.lessThan(0)).and(fresh.lessThan(0.5)).and(above).select(mix(old, now, KEEP_NEW), now);
  })();
  const resolveQuad = new THREE.QuadMesh(resolve);
  let cur = 0, size = '', wasDepth = null, checked = false;

  // Mirrors the half-float fallback in core/light.js; runs before any pipeline, which keys on the format
  const fitHistory = (renderer) => {
    if (checked) return;
    checked = true;
    if (!renderer.backend.isWebGPUBackend && !renderer.backend.gl?.getExtension('EXT_color_buffer_float')) {
      for (const t of history) {
        t.texture.type = THREE.UnsignedByteType;
        t.dispose();
      }
    }
  };

  return {
    get texture() { return history[cur].texture; },
    /* Rows in CLOUD_KNOBS */
    knobs: {
      roil: { get: () => roil.value, set: (v) => { roil.value = v; } },
      roilSpeed: { get: () => roilSpeed, set: (v) => { roilSpeed = v; } },
    },
    /* (cloud color, transmittance) at a screen uv */
    at: (uv = screenUV) => {
      const s = result.sample(uv).level(0);
      return vec4(s.rgb.mul(s.rgb), s.a);
    },
    /* The drift and roil, so a rebuilt sky carries on where the old one stood; setting it drops the history */
    get motion() { return { offs: Array.from(offs), roil: Array.from(roilOffs), heading: roilHeading }; },
    set motion(m) {
      offs.set(m.offs);
      roilOffs.set(m.roil);
      roilHeading = m.heading;
      roilFlow.value.set(roilOffs[0], roilOffs[1], roilOffs[2]);
      drift.value.set(offs[0], offs[1], offs[2], 0);
      flow.value.set(offs[3], offs[4], offs[5], offs[6]);
      drop = true;
    },
    reseed(seed) {
      const r = (k) => ((Math.sin(seed * 12.9898 + k * 78.233) * 43758.5453) % 1 + 1) % 1;
      seedAt.value.set(r(1), r(2), r(3));
      drop = true;
    },
    update(dt) {
      const wind = u.wind.value;
      offs[0] = (offs[0] + (wind * 1.4 * dt) / SHAPE_XZ) % 1;
      offs[1] = (offs[1] + (0.9 * dt) / SHAPE_Y) % 1;
      offs[2] = (offs[2] + (wind * 0.2 * dt) / SHAPE_XZ) % 1;
      offs[3] = (offs[3] + (wind * 0.5 * dt) / WARP) % 1;
      offs[4] = (offs[4] - (wind * 0.15 * dt) / WARP) % 1;
      offs[5] = (offs[5] + (0.35 * dt) / WARP) % 1;
      offs[6] = (offs[6] + (wind * 0.8 * dt) / GAP) % 1;
      // The heading wheels around, so the roil never slides one way for long
      roilHeading = (roilHeading + (roilSpeed * Math.PI * 2 * dt) / ROIL_TURN) % (Math.PI * 2);
      const roilV = roilSpeed * (18 + wind * 0.3); // m/s
      roilOffs[0] = (roilOffs[0] + (roilV * Math.cos(roilHeading) * dt) / ROIL) % 1;
      roilOffs[1] = (roilOffs[1] + (roilSpeed * 3 * dt) / ROIL) % 1;
      roilOffs[2] = (roilOffs[2] + (roilV * Math.sin(roilHeading) * dt) / ROIL) % 1;
      roilFlow.value.set(roilOffs[0], roilOffs[1], roilOffs[2]);
      drift.value.set(offs[0], offs[1], offs[2], 0);
      flow.value.set(offs[3], offs[4], offs[5], offs[6]);
      const m = moved.value;
      m.set(m.x + wind * DRIFT_X * dt, m.y + 0.9 * dt, m.z + wind * DRIFT_Z * dt);
      sinceDt += dt;
    },
    render(renderer) {
      fitHistory(renderer);
      const px = renderer.getDrawingBufferSize(pxSize);
      const w = Math.max(1, Math.round(px.x / tier.div)), h = Math.max(1, Math.round(px.y / tier.div));
      if (target.width !== w || target.height !== h) {
        target.setSize(w, h);
        for (const t of history) t.setSize(w, h);
        texel.value.set(1 / w, 1 / h);
      }
      // A resize or a jump of the view leaves nothing to reproject
      const key = `${w}x${h}|${uViewM.value}|${uAspect.value}|${uTextDist.value}`;
      const depth = uCamDepth.value;
      // So do a reseed, the volume landing, a jump in time, and a long spell off screen
      const stale = drop || sinceDt < 0 || sinceDt > STALE;
      fresh.value = stale || key !== size || wasDepth === null || Math.abs(depth - wasDepth) > 40 ? 1 : 0;
      drop = false;
      sinceDt = 0;
      size = key;
      camWas.value = Math.max(-(wasDepth ?? depth), 0);
      wasDepth = depth;
      frame.value = (frame.value + 1) % 1000;
      const previous = renderer.getRenderTarget();
      // Cleared whenever the history drops, so it is never read uninitialized
      if (fresh.value) for (const t of history) { renderer.setRenderTarget(t); renderer.clear(); }
      renderer.setRenderTarget(target);
      quad.render(renderer);
      prev.value = history[cur].texture;
      cur = 1 - cur;
      renderer.setRenderTarget(history[cur]);
      resolveQuad.render(renderer);
      renderer.setRenderTarget(previous);
      result.value = history[cur].texture;
      moved.value.set(0, 0, 0);
    },
    /* Builds the march and resolve pipelines and leaves the history alone */
    compile(renderer) {
      fitHistory(renderer);
      return Promise.all([compileQuad(renderer, quad, target), compileQuad(renderer, resolveQuad, history[0])]);
    },
    dispose() {
      disposed = true;
      target.dispose();
      for (const t of history) t.dispose();
      material.dispose();
      resolve.dispose();
      vol.dispose();
    },
  };
}
