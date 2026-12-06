import { color, float, max, saturate, pow, mix, smoothstep, length } from 'three/tsl';
import { ICE_PALETTE } from './palette.js';
import { iceLight } from './storm.js';

// Three hero roots, then eight background roots
export const ROOT_SLOTS = 11;

/* Normal-free, so the ceiling around a root and the root's surface shade alike where they meet. surf is surfaceTex
   at world xz / 38, V points from the surface to the camera, sky is skyAt() there. Unkneed: both sides knee after. */
export function rootShade(V, surf, uniforms, sky) {
  const frost = smoothstep(0.25, 0.75, surf.a.mul(0.7).add(surf.g.mul(0.6)));
  const base = mix(color(ICE_PALETTE.rootShade), color(ICE_PALETTE.rootFrost), frost);
  const lt = pow(max(V.y.negate(), 0.0001), 2.8);
  const glow = color(ICE_PALETTE.ceilingLit).mul(lt.mul(0.72).add(0.28)).mul(uniforms.translucency).mul(0.08);
  return base.mul(iceLight(sky, 0.5)).add(glow.mul(sky));
}

/* 0–1 pale frost around each root; each slot is a vec4 uniform (x, z, radius m, strength) */
export function rootHalo(xz, roots, surf) {
  let h = float(0);
  for (const r of roots) {
    h = max(h, smoothstep(r.z.mul(0.2), r.z, length(xz.sub(r.xy))).oneMinus().mul(r.w));
  }
  // Mottled frost patches; full strength near the trunk wherever the mottling is average or above
  return saturate(h.mul(surf.a.sub(0.5).mul(1.6).add(1.2)));
}
