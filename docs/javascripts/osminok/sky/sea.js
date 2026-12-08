import * as THREE from 'three/webgpu';
import {
  Fn, If, Discard, float, vec2, vec3, vec4, uniform, varying, positionGeometry, frontFacing, normalize, dot, mix,
  smoothstep, clamp, max, abs, exp, pow, sqrt, length, reflect, texture, log2, sin, cos, step, screenUV, log, renderGroup, floor,
  screenCoordinate, fract,
} from 'three/tsl';
import {
  uTextDist, uTanHalf, uAspect, uCamDepth, uViewM, PX_PER_M, depthAtScreen, ambientAt, fogMix, haze, valueNoise, hash21, hash22,
} from '../core/index.js';
import { aboveLine, softCap, hazeColor, hazeAt, foamOf, compileQuad } from './common.js';
import { CHOP_N } from './chop.js';
import { columnDepth } from './surface.js';
import { rainPocks } from './rain.js';

export const SEA_FAR = 3900; // m; the camera's far plane is 4000
const CHOP_IN = 40; // m past the cut over which the FFT chop fades in
const HANDOFF = 30; // m; analytic trains shorter than this hand over to the FFT chop
const FOAM_FAR = 1600; // m; the foam memory's far edge, past which foam is the present crests' alone
const FOAM_PAD = 60; // m past the view's edge the memory covers, for the waves' sway
const FRESH_S = 0.7; // s for fresh foam to fade to 1/e
const SPREAD = 6; // 1/s: the share of a texel's foam that trades with its four neighbors, about 3 texels² a second
const SPREAD_MAX = 0.5; // the most one pass may trade, so a long gap spreads no further than one step

/* A point turned by `a` rad and divided by `s` m, so texture tiles at different scales never line up */
const turn = (p, a, s) => vec2(p.x.mul(Math.cos(a)).sub(p.y.mul(Math.sin(a))), p.x.mul(Math.sin(a)).add(p.y.mul(Math.cos(a)))).div(s);

/* Foam that remembers, stored per water parcel in rest space, so the swell carries it and crests pass through it.
   Rows run log-spaced from the cut to FOAM_FAR; r, g, and b hold the newest break, decayed at three rates. */
function createFoamMemory(size) {
  const make = () => {
    const t = new THREE.RenderTarget(size, size, { type: THREE.HalfFloatType, depthBuffer: false });
    t.texture.minFilter = t.texture.magFilter = THREE.LinearFilter;
    t.texture.generateMipmaps = false;
    return t;
  };
  const targets = [make(), make()];
  const u = {
    span: uniform(1).setGroup(renderGroup), // half width ÷ distance the memory covers
    dt: uniform(0).setGroup(renderGroup), // s
    coarse: uniform(0).setGroup(renderGroup), // 1 on an 8-bit fallback, which needs dithered decay
    frame: uniform(0).setGroup(renderGroup), // passes run, mod 4096
  };
  const ratio = () => float(FOAM_FAR).div(uTextDist);
  /* Rest point (x0, z0) to memory uv, and its 0–1 weight (0 off the memory) */
  const uvOf = (rest) => {
    const d = rest.y.negate();
    const v = log(d.div(uTextDist)).div(log(ratio()));
    const uu = rest.x.div(d.mul(u.span).add(FOAM_PAD)).mul(0.5).add(0.5);
    const inside = smoothstep(0, 0.04, uu).mul(smoothstep(0.96, 1, uu).oneMinus()).mul(smoothstep(0.9, 0.98, v).oneMinus());
    return { uv: vec2(uu, v), inside };
  };
  /* The rest point stored at this pass texel */
  const restAt = () => {
    const d = uTextDist.mul(pow(ratio(), screenUV.y));
    return vec2(screenUV.x.mul(2).sub(1).mul(d.mul(u.span).add(FOAM_PAD)), d.negate());
  };
  const reads = [];
  let flip = 0, checked = false, wipe = true;
  const quads = [null, null];
  // three r184's WebGL2 path asks only for EXT_color_buffer_float before rendering to half float
  const fit = (renderer) => {
    if (checked) return;
    checked = true;
    if (!renderer.backend.isWebGPUBackend && !renderer.backend.gl?.getExtension('EXT_color_buffer_float')) {
      for (const t of targets) { t.texture.type = THREE.UnsignedByteType; t.dispose(); }
      u.coarse.value = 1;
    }
  };
  return {
    u, uvOf, restAt, size, targets,
    /* Empties both targets before the next pass, after a remap or a clock jump */
    clear() { wipe = true; },
    read(uvNode) {
      const n = texture(targets[flip].texture, uvNode);
      reads.push(n);
      return n;
    },
    /* `birth` is a vec3 of 0–1 births per channel at restAt(); `taus` the three decay times (s) */
    build(birth, taus) {
      reads.length = 0;
      for (let k = 0; k < 2; k++) {
        // Texel-center taps one texel out, traded by a weight in proportion to dt, so froth disperses at the same
        // rate at any frame rate
        const tap = (x, y) => texture(targets[k].texture, screenUV.add(vec2(x / size, y / size))).xyz;
        const center = tap(0, 0);
        const ring = tap(1, 0).add(tap(-1, 0)).add(tap(0, 1)).add(tap(0, -1)).mul(0.25);
        const prev = mix(center, ring, u.dt.mul(SPREAD).min(SPREAD_MAX));
        const fade = exp(vec3(u.dt).div(taus).negate());
        // A fresh hash each frame, so 8-bit rounding decays on average instead of sticking
        const noise8 = hash21(floor(screenCoordinate.xy).add(vec2(u.frame, u.frame.mul(7)))).sub(0.5).div(255);
        const next = max(prev.mul(fade).add(vec3(noise8.mul(u.coarse))), birth);
        const m = new THREE.MeshBasicNodeMaterial();
        m.colorNode = vec4(clamp(next, 0, 1), 1);
        quads[k]?.material.dispose();
        quads[k] = new THREE.QuadMesh(m);
      }
    },
    render(renderer) {
      fit(renderer);
      u.frame.value = (u.frame.value + 1) % 4096;
      const previous = renderer.getRenderTarget();
      if (wipe) {
        wipe = false;
        for (const t of targets) { renderer.setRenderTarget(t); renderer.clear(); }
      }
      renderer.setRenderTarget(targets[1 - flip]);
      quads[flip].render(renderer);
      renderer.setRenderTarget(previous);
      flip = 1 - flip;
      for (const n of reads) n.value = targets[flip].texture;
    },
    compile(renderer) {
      fit(renderer);
      return Promise.all(quads.map((q, k) => compileQuad(renderer, q, targets[1 - k])));
    },
    dispose() {
      for (const t of targets) { t.dispose(); t.texture.dispose(); }
      for (const q of quads) q?.material.dispose();
    },
  };
}

/* The sea from the cut to the horizon on the cut line's wave sum. The grid stays fixed, since the camera only
   moves up and down; rows run near to far, so hidden crests fail the depth test early. */
export function createSea(u, waves, { clouds, backdrop, lineAt, noise, cols = 256, rows = 384, channels = 1, underwater = null, foamSize = 256, pockLayers = 2 }) {
  const n = cols * rows;
  const pos = new Float32Array(n * 3);
  for (let j = 0, o = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++, o += 3) {
      pos[o] = (i / (cols - 1)) * 2 - 1;
      pos[o + 1] = j / (rows - 1);
    }
  }
  const index = new Uint32Array((cols - 1) * (rows - 1) * 6);
  for (let j = 0, o = 0; j < rows - 1; j++) {
    for (let i = 0; i < cols - 1; i++, o += 6) {
      const a = j * cols + i, b = a + 1, c = a + cols, d = c + 1;
      index.set([a, b, c, b, d, c], o);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));

  const ratio = uniform(SEA_FAR / 80); // far ÷ near distance
  const pad = uniform(20); // m past each screen edge, for the waves' sideways sway
  const spacing = uniform(0.01); // grid spacing ÷ distance
  const foamView = uniform(0); // 1 draws the top as (foam, J, 1) for coverage checks, 2 as the foam memory
  const W = waves.uniforms;
  const memory = createFoamMemory(foamSize);
  let mappedDist = null, hasChop = false;

  const material = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide, fog: false });
  const d = uTextDist.mul(pow(ratio, positionGeometry.y));
  const x0 = positionGeometry.x.mul(d.mul(uTanHalf).mul(uAspect).add(pad));
  const z0 = d.negate();
  const vRest = varying(vec2(x0, z0));

  /* Builds the nodes for `chop` (an FFT cascade on WebGPU) or null for the analytic sea alone */
  function build(chop) {
    // Past the cut the FFT fades in over CHOP_IN m and the analytic trains it replaces fade out, with equal power
    const chopW = (past) => sin(clamp(past.div(CHOP_IN), 0, 1).mul(Math.PI / 2));
    // The chop's sideways budget shrinks where the swell crowds the surface, so the sum never folds
    const chopK = (jac) => clamp(jac.sub(0.08).div(0.5), 0, 1);
    const keepOf = (past) => {
      if (!chop) return null;
      const a = cos(clamp(past.div(CHOP_IN), 0, 1).mul(Math.PI / 2));
      return (len) => mix(vec4(a), vec4(1), step(vec4(HANDOFF), len));
    };
    {
      // Crests break in patches that wander; the sea state opens them until nearly every crest breaks
      const rest = memory.restAt(), dm = rest.y.negate();
      const fpm = max(dm.mul(Math.log(FOAM_FAR / 80) / foamSize), dm.mul(memory.u.span).add(FOAM_PAD).mul(2 / foamSize));
      const jac = waves.jacAt(rest.x, rest.y, null, fpm, keepOf(dm.sub(uTextDist)), true);
      const crest = waves.displace(rest.x, rest.y, null, null, true).y.div(max(W.reach, 1));
      const patch = valueNoise(rest.div(38).add(vec2(u.driftC.w, 0))).mul(0.6).add(valueNoise(rest.div(17).sub(vec2(0, u.driftC.w))).mul(0.4));
      const open = mix(0.3, -0.1, u.seaFoam);
      const birth = foamOf(u, jac).mul(smoothstep(-0.15, 0.3, crest)).mul(smoothstep(open, open.add(0.3), patch)).mul(2);
      // Fresh foam is the toppling crest itself; the wake it leaves seeds the older stages
      memory.build(vec3(birth.mul(smoothstep(0.1, 0.45, crest)), birth, birth), vec3(FRESH_S, u.foamLife.mul(0.5), u.foamLife));
    }
    // Trains shorter than about four grid cells drop out past the cut; at the cut all of them stay, so it matches the line
    const cells = d.sub(uTextDist).mul(spacing).mul(4);
    const keepV = keepOf(d.sub(uTextDist));
    let P = waves.displace(x0, z0, (len) => {
      const f = clamp(len.div(cells.add(1e-4)).sub(1), 0, 1);
      return keepV ? f.mul(keepV(len)) : f;
    }, null, true);
    if (chop) {
      // The vertex stage has no derivatives, so the level follows the grid's spacing in texels
      const lod = log2(max(d.mul(spacing).div(chop.L / CHOP_N), 1));
      const c = texture(chop.textures.disp, vec2(x0, z0).div(chop.L)).level(lod);
      const sideways = chopK(waves.jacAt(x0, z0, null, d.mul(spacing), keepV, true));
      P = P.add(c.xyz.mul(vec3(sideways, 1, sideways)).mul(chopW(d.sub(uTextDist))));
    }
    material.positionNode = P;
    const vPos = varying(P);

    material.colorNode = Fn(() => {
      const above = aboveLine(lineAt().x);
      // A ray in an air row meets the top first and one in a water row the underside, so the other side is hidden
      If(frontFacing.and(above.lessThan(0.5)).or(frontFacing.not().and(above.greaterThan(0.5).or(u.ceiling.lessThanEqual(0)))), () => {
        Discard();
      });
      const camY = uCamDepth.negate();
      const toP = vPos.sub(vec3(0, camY, 0));
      const dist = length(toP);
      const vn = toP.div(dist);
      const pa = float(1 / PX_PER_M).div(uTextDist);
      const fp = dist.mul(pa).div(max(abs(vn.y), 0.06));
      const past = vRest.y.negate().sub(uTextDist);
      const keep = keepOf(past);
      const parts = waves.slopeParts(vRest.x, vRest.y, fp, keep, true);
      const sl = parts.slope;
      const lod = log2(max(fp.div(23).mul(noise.image.width), 1));
      const q = vRest.div(23).sub(vec2(u.driftB.z, 0));
      const bump = texture(noise, q).level(lod).gr.sub(texture(noise, q.add(vec2(0.013, 0.021))).level(lod).gr).mul(u.storm.mul(0.3).add(0.1));
      const rip = waves.rippleAt(vRest.x, vRest.y, fp);
      let hx = sl.x.add(rip.x).add(bump.x), hz = sl.y.add(rip.y).add(bump.y);
      const pocks = rainPocks(u, vRest, fp, pockLayers);
      hx = hx.add(pocks.x);
      hz = hz.add(pocks.y);
      let Fxx = float(0), Fzz = float(0), Fxz = float(0), fftFoam = null;
      if (chop) {
        const w = chopW(past);
        const k = chopK(sl.z).mul(w);
        const uvc = vRest.div(chop.L);
        // Isotropic levels: sampling by gradients showed 3% more grazing detail and more shimmer, so no anisotropy
        const lodC = log2(max(fp.div(chop.L / CHOP_N), 1));
        const dsp = texture(chop.textures.disp, uvc).level(lodC);
        const der = texture(chop.textures.deriv, uvc).level(lodC);
        hx = hx.add(der.x.mul(w));
        hz = hz.add(der.y.mul(w));
        Fxx = der.z.mul(k);
        Fzz = der.w.mul(k);
        Fxz = dsp.w.mul(k);
        fftFoam = chop.foamAt(uvc, lodC).x.mul(w);
      }
      // The normal is ∂P/∂z0 × ∂P/∂x0, the analytic x-only map plus the cascade's strain
      const A = vec3(sl.z.add(Fxx), hx, Fxz), B = vec3(sl.w.add(Fxz), hz, Fzz.add(1));
      const nrm = normalize(vec3(B.y.mul(A.z).sub(B.z.mul(A.y)), B.z.mul(A.x).sub(B.x.mul(A.z)), B.x.mul(A.y).sub(B.y.mul(A.x))));
      const J = A.x.mul(B.z).sub(B.x.mul(Fxz));
      const crest = clamp(vPos.y.div(max(W.reach, 1)), -1, 1);
      const mem = memory.uvOf(vRest);
      const mm = memory.read(mem.uv).xyz.mul(mem.inside);
      const out = vec3(0).toVar();

      If(frontFacing, () => {
        const F = float(0.02).add(pow(clamp(dot(vn.negate(), nrm), 0, 1).oneMinus(), 5).mul(0.98));
        const r = reflect(vn, nrm);
        // The sky and clouds in the reflection, read from the cloud target where the reflected ray meets the screen
        // Forward-facing reflections keep z −1, the backdrop's contract
        const rz = r.z.min(-0.05);
        const rr = vec3(r.x, r.y, rz).div(rz.negate());
        const uv = vec2(rr.x.mul(uTextDist).div(uViewM.mul(uAspect)).add(0.5), clamp(float(0.5).sub(rr.y.mul(uTextDist).div(uViewM)), 0.002, 0.5));
        const cl = clouds.at(uv);
        const skyRef = mix(u.seaTop.mul(1.4), backdrop()(rr).mul(cl.w).add(cl.xyz), smoothstep(-0.02, 0.1, r.y));
        const sea = mix(u.seaTop, skyRef, F).toVar();
        const fw = noise.image.width;
        const tex = (q, a, sz) => texture(noise, turn(q, a, sz)).level(log2(max(fp.div(sz).mul(fw), 1)));
        /* Windrows along the wind (+x) in cells `S` m across, one streak a cell at a seeded offset and width,
           meandering across the wind and broken into tapered patches. Past a pixel they widen and dim to keep their
           area, and past a cell they become the cells' mean cover, so distant streaks merge into soft foam. */
        const windrowLayer = (S, lane, rest, fpz, fpx) => {
          const Sm = u.streakSpace.max(0.05).mul(S);
          const meander = tex(rest.sub(vec2(u.driftC.x.mul(0.6), 0)), 0.15 + lane, 260).r.sub(0.5).mul(Sm).mul(1.6);
          const across = rest.y.add(meander).div(Sm).add(lane);
          const j = floor(across);
          const h = hash22(vec2(j, lane * 64));
          const w = u.streakWidth.mul(h.y.mul(0.8).add(0.6)).mul(u.seaFoam.add(1));
          const sig = sqrt(w.mul(w).add(fpz.mul(fpz).mul(0.5)));
          const off = fract(across).sub(h.x.mul(0.6).add(0.2)).mul(Sm).div(sig);
          const profile = exp(off.mul(off).negate()).mul(w.div(sig));
          const L = u.streakLength.mul(h.x.mul(0.8).add(0.6));
          const along = rest.x.sub(u.driftC.x).div(L).add(h.y.mul(13));
          const fa = fract(along);
          const on = step(hash21(vec2(floor(along), j.add(lane * 977))), 0.62);
          const taper = smoothstep(0, 0.35, fa).mul(smoothstep(0.65, 1, fa).oneMinus());
          const patch = mix(on.mul(taper), float(0.62 * 0.55), smoothstep(L.mul(0.15), L.mul(0.5), fpx));
          const mean = w.mul(Math.sqrt(Math.PI) * 0.62 * 0.55).div(Sm);
          return mix(profile.mul(patch), mean, smoothstep(Sm.mul(0.3), Sm, fpz));
        };
        const now = foamOf(u, sl.z).mul(smoothstep(0.05, 0.45, crest));
        const beyond = mem.inside.oneMinus();
        // Past the memory, the present crests and a share standing in for the foam they left
        const fresh = max(mm.x, now.mul(beyond));
        const mid = max(mm.y, now.mul(beyond).mul(0.8));
        const old = max(mm.z, max(now, u.seaFoam.mul(u.seaFoam).mul(0.35)).mul(beyond));
        const chaos = tex(vRest.add(vec2(u.driftC.y, 0)), 0.37, 23).g.mul(0.6)
          .add(tex(vRest.sub(vec2(u.driftC.y.mul(0.6), u.driftC.y.mul(-0.3))), -0.9, 41).r.mul(0.4));
        const freshK = smoothstep(0.3, 0.6, fresh.mul(smoothstep(0.3, 0.7, chaos).add(0.25)).add(fftFoam ? fftFoam.mul(0.25) : 0)).mul(u.foamFresh).min(1);
        const windrows = max(windrowLayer(19, 0, vRest, fp, dist.mul(pa)), windrowLayer(31, 0.5, vRest, fp, dist.mul(pa)).mul(0.7));
        const aged = max(mid, old.mul(0.7));
        const streakK = windrows.mul(aged.add(0.5)).mul(smoothstep(0.02, 0.15, aged)).mul(u.foamStreak).min(1);
        // Thresholds soften where a pattern shrinks under a pixel, so the far sea keeps its coverage, not a solid sheet
        const soft = (sz) => clamp(fp.div(sz), 0, 1).mul(0.6).add(0.15);
        // Cells 2.5–5 m across, warped by the churn so the noise's jittered grid never lines up
        const warp = vRest.add(chaos.sub(0.5).mul(9));
        const cell = (a, sz, k) => smoothstep(0.12, 0.42, tex(warp.sub(vec2(u.driftC.z.mul(k), 0)), a, sz).a).oneMinus();
        const lace = max(cell(1.1, 61, 1), cell(-0.45, 37, 0.8).mul(0.8));
        const thrM = mix(0.95, mix(0.45, 0.2, u.seaFoam), old);
        const marbleK = smoothstep(thrM, thrM.add(soft(1.5)), lace).mul(smoothstep(0.02, 0.2, old)).mul(u.foamLace).min(1);
        // An almost white sea in the strongest storms
        const sheet = smoothstep(0.4, 1, u.seaFoam).mul(old).mul(chaos.mul(0.8).add(lace.mul(0.5)).add(0.6)).mul(u.foamSheet).min(0.9);
        const foamK = max(max(freshK, streakK.mul(0.9)), max(marbleK.mul(0.7), sheet)).clamp(0, 1);
        // Fresh foam is brightest; the streaks and lace show their own grain
        const froth = max(max(freshK.mul(chaos.mul(0.5).add(0.8)), streakK.mul(windrows.mul(0.4).add(0.6))), max(marbleK.mul(lace.mul(0.5).add(0.4)), sheet.mul(chaos.mul(0.5).add(lace.mul(0.3)).add(0.35))))
          .div(max(foamK, 1e-3));
        let lit = vec3(0), glint = vec3(0), foot = vec3(0), glow = vec3(0);
        const nw = normalize(vec3(parts.swell.x.negate(), sl.z, sl.w.mul(parts.swell.x).sub(parts.swell.y.mul(sl.z))));
        const lobe = clamp(fp.mul(0.0015), 0, 0.02).add(0.01);
        const thick = smoothstep(0.3, 0.85, crest).mul(smoothstep(0.35, 0.9, J).oneMinus().mul(0.6).add(0.4));
        for (let i = 0; i < channels; i++) {
          const { a, b, c } = u.lights[i];
          const toL = a.xyz.sub(vPos);
          // A crest on the line from the eye to the light cancels the half vector, and 0 × NaN poisons idle slots
          const hv = normalize(toL).sub(vn);
          const h = hv.div(max(length(hv), 1e-4));
          const ch = max(dot(h, nw), 1e-3);
          glint = glint.add(c.mul(a.w.mul(exp(ch.mul(ch).oneMinus().div(ch.mul(ch)).div(lobe.negate())))));
          const fd = vPos.xz.sub(vec2(b.y, a.z));
          foot = foot.add(c.mul(b.z.mul(exp(dot(fd, fd).div(-9000)))));
          lit = lit.add(c.mul(a.w.mul(exp(dot(toL, toL).div(b.x.mul(b.x).negate())))));
          // Light behind a thin crest shines through it toward the eye (the Atlas forward-scatter lobe)
          const Ld = normalize(toL);
          // Bases clamp at 0 and powers multiply out: pow of a base rounded below 0 is NaN, and a.w × NaN poisons idle slots
          const fwd = max(dot(Ld, vn), 0), back = max(dot(Ld, nrm).mul(-0.5).add(0.5), 0);
          const f2 = fwd.mul(fwd);
          glow = glow.add(c.mul(a.w.mul(f2.mul(f2)).mul(back.mul(back).mul(back))));
        }
        const crestGlow = u.seaGlow.mul(thick).mul(u.ambient.mul(0.35).add(softCap(glow, 2).mul(3)).add(u.flash.mul(0.5)));
        sea.addAssign(crestGlow);
        const froLight = u.ambient.mul(0.75).add(u.horizon.mul(0.15)).add(softCap(lit, 1).mul(0.5)).add(u.flashTint.mul(u.flash.mul(0.4))).add(0.05);
        // Denser froth and faces toward the sky catch more light, so a wide cap shows texture
        sea.assign(mix(sea, u.foam.mul(froLight).mul(froth).mul(nrm.y.mul(0.35).add(0.65)), foamK.mul(0.9)));
        sea.addAssign(u.foam.mul(froLight).mul(pocks.z.mul(0.5)).mul(foamK.oneMinus()));
        // Thin foam on a lit crest glows too, so the foam never hides the glow
        sea.addAssign(crestGlow.mul(foamK).mul(0.5));
        // Glints read the swell alone: the chop and ripple trains interfere in a regular lattice whose contours a
        // tight lobe draws as rings. Fine noise breaks the near glints into sparkles; far off they merge into a path.
        const spark = smoothstep(0.55, 0.85, texture(noise, vRest.div(3.1).add(vec2(u.driftB.w.mul(7), u.driftB.z.mul(-5)))).level(log2(max(fp.div(3.1).mul(fw), 1))).g);
        // Foam is rough, so it takes no glint
        sea.addAssign(softCap(glint.mul(mix(spark.mul(1.6).add(0.1), float(0.5), smoothstep(0.3, 2, fp))), 0.8).mul(foamK.oneMinus()).add(foot.mul(0.6)));
        // The beacon's lamp seen through this facet; sky/island.js sets it and gates it on the lamp's line of sight
        if (waves.lampLight) sea.addAssign(waves.lampLight(vPos, vn, nrm));
        out.assign(mix(sea, hazeColor(u), hazeAt(u, dist)));
        If(foamView.greaterThan(1.5), () => { out.assign(mm); }).ElseIf(foamView.greaterThan(0), () => { out.assign(vec3(foamK, clamp(J, 0, 1), 1)); });
      }).Else(() => {
        // Side-on rays meet the underside past the critical angle, so a plain surface is a mirror;
        // the tilt lifts facets toward the camera, after Droplet's Snell's window
        const nt = normalize(nrm.add(vn.mul(u.window.mul(1.6))));
        const ci = max(dot(vn, nt), 1e-3);
        const k = ci.mul(ci).oneMinus().mul(1.776889);
        const through = smoothstep(0.86, 1.06, k).oneMinus();
        const cte = sqrt(max(k.oneMinus(), 1e-4));
        const rs = ci.mul(1.333).sub(cte).div(ci.mul(1.333).add(cte));
        const rp = cte.mul(1.333).sub(ci).div(cte.mul(1.333).add(ci));
        const T = rs.mul(rs).add(rp.mul(rp)).mul(0.5).oneMinus().mul(through);
        const shade = clamp(nrm.x.mul(0.7).sub(nrm.z.mul(0.5)).mul(6).add(0.5), 0, 1);
        const silver = mix(ambientAt(2).mul(1.4), u.foam.mul(u.ambient).mul(0.5), 0.3).mul(u.silver).mul(shade.mul(0.9).add(0.45));
        const sky = u.horizon.mul(2.2).add(u.flashTint.mul(u.flash.mul(0.5)));
        const aur = u.auroraLow.add(u.auroraHigh).mul(u.aurora.mul(0.12));
        const h = normalize(normalize(u.strike.sub(vPos)).sub(vn.mul(1.333)));
        const ch = max(abs(dot(h, nrm)), 1e-3);
        const glint = u.flash.mul(exp(ch.mul(ch).oneMinus().div(ch.mul(ch)).div(-0.03))).mul(T);
        const froth = max(waves.breakingOf(J).mul(smoothstep(0.2, 0.7, crest)), mm.x.add(mm.z.mul(0.4)).mul(0.7));
        const foam = froth.mul(u.foam).mul(u.ambient.mul(0.6).add(u.flash.mul(0.7)));
        const lit = sky.add(aur).mul(T).add(silver.mul(T.oneMinus())).add(u.flashTint.mul(glint)).add(foam);
        const depth = max(depthAtScreen(), 0);
        if (underwater) {
          // Fades into the background's water, so the horizon row shows no seam
          const water = underwater(columnDepth(u, waves)).xyz, t = haze(dist);
          out.assign(mix(water, lit.mul(t).add(water.mul(t.oneMinus())), u.ceiling));
        } else out.assign(mix(ambientAt(depth), fogMix(lit, dist, depth), u.ceiling));
      });
      return vec4(out, 1);
    })();
    material.needsUpdate = true;
    hasChop = !!chop;
  }
  build(null);

  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.name = 'osminok-sky-sea';
  return {
    mesh,
    build,
    foamView,
    memory,
    /* Fits the grid to the view and the waves' sway; `dt` (s) ages the foam */
    update(viewM, aspect, textDist, dt = 0) {
      ratio.value = SEA_FAR / textDist;
      pad.value = waves.sway() + 6;
      const halfW = viewM / (2 * textDist) * aspect;
      spacing.value = Math.max(Math.log(ratio.value) / (rows - 1), (2 * halfW) / (cols - 1));
      // The memory's width moves only on a real resize; a new width or text distance remaps every stored parcel
      if (Math.abs(halfW / memory.u.span.value - 1) > 0.02 || textDist !== mappedDist) {
        memory.u.span.value = halfW;
        mappedDist = textDist;
        memory.clear();
      }
      memory.u.dt.value += Math.max(dt, 0);
    },
    /* Ages and grows the foam memory; once a frame while the sea shows */
    renderFoam(renderer) {
      memory.render(renderer);
      memory.u.dt.value = 0;
    },
    compile: (renderer) => memory.compile(renderer),
    /* 0–1 weight of a train `len` m long in the mesh at distance `d` m, as the vertex stage weights it */
    keepAt(len, d) {
      const past = Math.max(d - uTextDist.value, 0);
      const f = Math.min(1, Math.max(0, len / (past * spacing.value * 4 + 1e-4) - 1));
      return hasChop && len < HANDOFF ? f * Math.cos(Math.min(past / CHOP_IN, 1) * Math.PI / 2) : f;
    },
    dispose() {
      geometry.dispose();
      material.dispose();
      memory.dispose();
    },
  };
}
