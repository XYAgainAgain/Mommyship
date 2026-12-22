/* Asteroid quad fragment shader with complementary IGN dither discard. */

import {
  Discard, float, Fn, fract, If, max, mix, screenCoordinate, smoothstep, varyingProperty, vec4,
} from 'three/tsl';

const vUv0 = varyingProperty('vec2', 'vUv0');
const vUv1 = varyingProperty('vec2', 'vUv1');
const vBlend = varyingProperty('float', 'vBlend');
const vTint = varyingProperty('float', 'vTint');
const vFade = varyingProperty('float', 'vFade');
const vTintColor = varyingProperty('vec3', 'vTintColor');
const vRimColor = varyingProperty('vec3', 'vRimColor');

export const main = /*@__PURE__*/ Fn(([spriteSheet]) => {
  // Sample before discarding so 2×2 mipmap derivatives stay uniform under WGSL/Naga.
  const texA = spriteSheet.sample(vUv0);
  const texB = spriteSheet.sample(vUv1);
  const tex = mix(texA, texB, vBlend).toVar();
  tex.a.assign(max(texA.a, texB.a));

  const ign = fract(float(52.9829189).mul(
    fract(float(0.06711056).mul(screenCoordinate.x)
      .add(float(0.00583715).mul(screenCoordinate.y)))));
  If(tex.a.lessThan(float(0.35)).or(vFade.greaterThan(float(0.0)).and(ign.lessThan(vFade))), () => {
    Discard();
  });

  const surfaceColor = tex.rgb.mul(vTintColor).mul(vTint).toVar();
  const rimFade = smoothstep(float(0.35), float(0.6), tex.a);
  surfaceColor.assign(mix(vRimColor.add(surfaceColor.mul(float(0.5))), surfaceColor, rimFade));
  return vec4(surfaceColor, float(1.0));
});
