import * as THREE from 'three/webgpu';
import { Fn, If, float, vec2, vec3, vec4, texture, mix, smoothstep, clamp, max, abs, exp, pow, sqrt, fract } from 'three/tsl';
import { uCycle, PERIOD, uCamDepth, uTextDist, depthAtScreen, ambientAt, dither, tileNoise, cycles } from '../core/index.js';
import { textX, textY, aboveLine, rayDir, softCap, hazeColor } from './common.js';

export const FAR = 3950; // m, past the sea mesh; the camera's far plane is 4000
export const GOD_RAYS_TO = 210; // m, the water band's reach, where the aurora fades out
export const RAYS_TO = 110; // m, where the god rays end and, with no aurora, the water band
export const AURORA_MIN = 0.001; // below this the aurora skips its noise
export const SURFACE_HANG = 120; // m; past this the water column keys on flat depth, so the line buffer may stop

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
      const out = vec4(ambientAt(max(depthAtScreen(), 0)).add(dither()), 1).toVar();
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

/* One quad far back, sized each frame to the rows that need it: the backdrop, the aurora over it, the cloud
   target over both, and the horizon towers. Below the horizon it fills past the sea mesh's far edge. */
export function createFarQuad(u, waves, noise, clouds, backdropOf, { rich = true } = {}) {
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false });
  material.colorNode = Fn(() => {
    const v = rayDir();
    const oy = max(uCamDepth.negate(), 0);
    const above = aboveLine(lineAt(waves).x);
    const out = vec4(0).toVar();
    If(above.greaterThan(0), () => {
      const sky = backdropOf()(v).toVar();
      If(v.y.greaterThan(0), () => {
        const aur = vec3(0).toVar();
        If(u.aurora.greaterThan(AURORA_MIN), () => {
          // Na orange and H red trade places along the arc; N2 pink rims the lower edge, N2+ violet the top, H-β teal the thin spots
          const na = smoothstep(0.35, 0.75, tileNoise(vec2(v.x.mul(0.9).add(u.driftA.y), 3), vec2(64, 64)));
          const low = mix(u.auroraLow, u.auroraNa, na);
          for (let i = 0; i < 2; i++) {
            const fold = tileNoise(vec2(v.x.mul(2.5).add(u.driftA.y).add(i * 17), i * 7), vec2(64, 64));
            const edge = fold.mul(0.07).add(0.17 + 0.07 * i);
            const d = v.y.sub(edge);
            const rays = tileNoise(vec2(v.x.mul(70).add(u.driftA.z), i * 5), vec2(256, 64)).mul(0.55).add(0.45);
            const body = smoothstep(-0.01, 0.004, d).mul(exp(max(d, 0).div(-0.11 - 0.04 * i)));
            const hue = mix(mix(low, u.auroraMid, smoothstep(0, 0.05, d)), u.auroraHigh, smoothstep(0.04, 0.16, d))
              .add(u.auroraPink.mul(smoothstep(0.006, 0.02, d).oneMinus().mul(0.6)))
              .add(u.auroraTeal.mul(smoothstep(0.08, 0.2, d).mul(smoothstep(0.55, 0.8, rays).oneMinus()).mul(0.18)));
            aur.addAssign(hue.mul(body).mul(rays));
          }
        });
        const cl = clouds.at();
        // The aurora is far above the storm, so cloud hides it and it shows only through the gaps
        sky.assign(sky.add(aur.mul(u.aurora.mul(0.6))).mul(cl.w).add(cl.xyz));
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
        const wall = exp(max(v.y.sub(oy.div(9000)), 0).div(u.hazeStrength.mul(0.04).max(1e-3).negate()));
        sky.assign(mix(sky, hazeColor(u), wall.mul(clamp(u.hazeStrength, 0, 1))));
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

/* Caustic net drawn into the light buffer, so snow and critters near the surface shimmer */
export function createCausticQuad(u, waves) {
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false });
  material.blending = THREE.AdditiveBlending;
  material.colorNode = Fn(() => {
    // The pattern keys on flat depth; the line only masks it and sets its onset
    const cut = lineAt(waves);
    const d = max(depthAtScreen(), 0);
    // The net leans and brightens with Snell's window, as the slope over it swings
    const p = vec2(textX().add(d.mul(u.window.sub(0.5).mul(0.5))), d).div(2.6);
    const ridge = (q) => abs(q.mul(2).sub(1)).oneMinus();
    const a = ridge(tileNoise(p.add(vec2(uCycle.mul(64 * 9), 0)), vec2(64, 64)));
    const b = ridge(tileNoise(p.mul(1.37).add(vec2(31, uCycle.mul(64 * 7))), vec2(64, 64)));
    const net = pow(max(a, b), 7);
    const k = exp(d.div(-30)).mul(smoothstep(0, 1.5, cut.x.sub(textY()))).mul(u.caustics).mul(u.window.mul(0.9).add(0.6));
    return vec4(ambientAt(d).mul(net.mul(k).mul(u.flash.mul(2).add(1.4))).mul(aboveLine(cut.x).oneMinus()), 1);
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
