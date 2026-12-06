import * as THREE from 'three/webgpu';
import {
  Fn, If, Discard, float, vec2, vec3, vec4, uniform, varying, positionGeometry, frontFacing, normalize, dot, mix,
  smoothstep, clamp, max, abs, exp, pow, sqrt, length, reflect, texture, log2, sin, cos, step,
} from 'three/tsl';
import { uTextDist, uTanHalf, uAspect, uCamDepth, uViewM, PX_PER_M, depthAtScreen, ambientAt, fogMix, haze } from '../core/index.js';
import { aboveLine, softCap, hazeColor, hazeAt, foamOf } from './common.js';
import { CHOP_N } from './chop.js';
import { columnDepth } from './surface.js';

export const SEA_FAR = 3900; // m; the camera's far plane is 4000
const CHOP_IN = 40; // m past the cut over which the FFT chop fades in
const HANDOFF = 30; // m; analytic trains shorter than this hand over to the FFT chop
const TRAIL_S = 1.2; // s back in time the foam trail looks for the crest that passed

/* The sea from the cut to the horizon on the cut line's wave sum. The grid stays fixed, since the camera only
   moves up and down; rows run near to far, so hidden crests fail the depth test early. */
export function createSea(u, waves, { clouds, backdrop, lineAt, noise, cols = 256, rows = 384, channels = 1, underwater = null }) {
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
  const foamView = uniform(0); // 1 draws the top as (foam, J, 1) for coverage checks
  const W = waves.uniforms;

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
        // The swell's crests gate the foam and the chop only breaks it up; chop-gated foam speckles the whole sea
        const now = foamOf(u, sl.z);
        const trail = foamOf(u, waves.jacAt(vRest.x, vRest.y, waves.phaseAt(TRAIL_S), fp, keep, true)).mul(0.8);
        // A rogue's whole face crowds the surface, so the crest's upper half carries the fresh foam
        const mask = max(now.mul(smoothstep(0.05, 0.45, crest)), trail);
        const lace = texture(noise, vec2(vRest.x.div(70).sub(u.driftB.z.mul(0.6)), vRest.y.div(34))).level(log2(max(fp.div(34).mul(fw), 1))).g;
        const patch = texture(noise, vRest.div(90).sub(vec2(u.driftB.z, 0))).level(log2(max(fp.div(90).mul(fw), 1))).r;
        const streak = texture(noise, vec2(vRest.x.div(260).sub(u.driftB.z.mul(0.3)), vRest.y.div(18))).level(log2(max(fp.div(18).mul(fw), 1))).r;
        // Erosion: the mask eats into a froth texture, so a weak mask leaves scattered bubbles and a strong one solid white
        const fq = vRest.div(8.5).sub(vec2(u.driftB.z.mul(4), 0));
        const fine = texture(noise, fq).level(log2(max(fp.div(8.5).mul(fw), 1))).r;
        const froth = clamp(fine.mul(0.55).add(lace.mul(0.3)).add(fftFoam ? fftFoam.mul(0.35) : patch.mul(0.25)), 0, 1);
        const caps = smoothstep(0.45, 0.8, mask.mul(froth.mul(1.2).add(0.1)));
        const streaks = smoothstep(0.6, 0.85, streak).mul(smoothstep(0.45, 0.8, patch)).mul(smoothstep(0.05, 0.4, trail)).mul(u.storm).mul(0.8);
        const foamK = max(caps, streaks).clamp(0, 1);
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
        sea.addAssign(u.seaGlow.mul(thick).mul(u.ambient.mul(0.35).add(softCap(glow, 2).mul(3)).add(u.flash.mul(0.5))));
        const froLight = u.ambient.mul(0.75).add(u.horizon.mul(0.15)).add(softCap(lit, 1).mul(0.5)).add(u.flashTint.mul(u.flash.mul(0.4))).add(0.05);
        // Denser froth and faces toward the sky catch more light, so a wide cap shows texture
        sea.assign(mix(sea, u.foam.mul(froLight).mul(froth.mul(0.7).add(0.55)).mul(nrm.y.mul(0.35).add(0.65)), foamK.mul(0.9)));
        // Glints read the swell alone: the chop and ripple trains interfere in a regular lattice whose contours a
        // tight lobe draws as rings. Fine noise breaks the near glints into sparkles; far off they merge into a path.
        const spark = smoothstep(0.55, 0.85, texture(noise, vRest.div(3.1).add(vec2(u.driftB.w.mul(7), u.driftB.z.mul(-5)))).level(log2(max(fp.div(3.1).mul(fw), 1))).g);
        // Foam is rough, so it takes no glint
        sea.addAssign(softCap(glint.mul(mix(spark.mul(1.6).add(0.1), float(0.5), smoothstep(0.3, 2, fp))), 0.8).mul(foamK.oneMinus()).add(foot.mul(0.6)));
        out.assign(mix(sea, hazeColor(u), hazeAt(u, dist)));
        If(foamView.greaterThan(0), () => { out.assign(vec3(foamK, clamp(J, 0, 1), 1)); });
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
        const foam = waves.breakingOf(J).mul(smoothstep(0.2, 0.7, crest)).mul(u.foam).mul(u.ambient.mul(0.6).add(u.flash.mul(0.7)));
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
  }
  build(null);

  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.name = 'osminok-sky-sea';
  return {
    mesh,
    build,
    foamView,
    /* Fits the grid to the view and the waves' sway */
    update(viewM, aspect, textDist) {
      ratio.value = SEA_FAR / textDist;
      pad.value = waves.sway() + 6;
      const halfW = viewM / (2 * textDist) * aspect;
      spacing.value = Math.max(Math.log(ratio.value) / (rows - 1), (2 * halfW) / (cols - 1));
    },
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}
