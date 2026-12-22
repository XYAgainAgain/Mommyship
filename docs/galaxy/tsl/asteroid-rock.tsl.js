/* TSL material for instanced 3D asteroids (6 vertex buffers). */

import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import {
  Discard, Fn, If, abs, add, attribute, cameraPosition, clamp, cos, cross, div, dot, exp,
  float, fract, int, length, log2, max, min, mix, mul, normalize, positionLocal, pow,
  screenCoordinate, select, sin, smoothstep, sub, texture, texture3D, uniform, varying,
  vec2, vec3, vec4,
} from 'three/tsl';
import { SHADOW_BAND } from '../rock-mesh.js';

export const uRockTime = uniform(float(0));
export const uGrainScale = uniform(float(0.95));

const SHADOW_STEPS = [0.03, 0.055, 0.085, 0.12, 0.165, 0.22, 0.29];

const rotateAxis = (v, axis, angle) => {
  const c = cos(angle);
  const s = sin(angle);
  return v.mul(c).add(cross(axis, v).mul(s)).add(axis.mul(dot(axis, v)).mul(sub(float(1.0), c)));
};

export function createRockMaterial({
  lightmap,
  gritTexture,
  gritBaseFreq = 2.8,
  spinRate = 0.55,
  grainDistFar = 75.0,
  grainDistNear = 18.0,
  withShadow = false,
  shadowTexture = null,
  shadowSide = 1,
  hashSeed = 1,
  impostorTumble = false,
  poseSeed = 0,
} = {}) {
  const pLightmap = texture(lightmap);
  const pGrit = texture(gritTexture);
  const uGritBaseFreq = uniform(float(gritBaseFreq));
  const uSpinRate = uniform(float(spinRate));
  const uGrainFar = uniform(float(grainDistFar));
  const uGrainNear = uniform(float(grainDistNear));
  const uToVolume = uniform(float(1.0 - 0.5 / Math.max(1, shadowSide)));
  const archPhase = (((hashSeed >>> 0) * 0.0001373) % 1 + 1) % 1;
  const uShadowVol = withShadow && shadowTexture ? texture3D(shadowTexture, vec3(0.5), int(0)) : null;

  const surfaceAttr = attribute('surface', 'vec4');
  const aOffsetScale = attribute('aOffsetScale', 'vec4');
  const aShapeScale = attribute('aShapeScale', 'vec4');
  const aSpinParams = attribute('aSpinParams', 'vec4');
  const aTumble = attribute('aTumble', 'vec4');

  const vRockPoint = varying(vec3(), 'vRockPoint');
  const vRockNormal = varying(vec3(), 'vRockNormal');
  const vRockLightDir = varying(vec3(), 'vRockLightDir');
  const vRockViewDir = varying(vec3(), 'vRockViewDir');
  const vCavity = varying(float(), 'vCavity');
  const vTintColor = varying(vec3(), 'vTintColor');
  const vRimColor = varying(vec3(), 'vRimColor');
  const vTint = varying(float(), 'vTint');
  const vFade = varying(float(), 'vFade');
  const vSurfDist = varying(float(), 'vSurfDist');
  const vGritXform = varying(vec4(), 'vGritXform');
  const vGritStyle = varying(vec4(), 'vGritStyle');

  const mat = new MeshBasicNodeMaterial();
  mat.side = THREE.FrontSide;
  mat.depthWrite = true;
  mat.depthTest = true;
  mat.transparent = false;

  mat.positionNode = Fn(() => {
    const offset = aOffsetScale.xyz;
    const shapeScale = aShapeScale.xyz;
    const fade = aShapeScale.w;
    const timeOffset = aSpinParams.x;
    const radius = aSpinParams.y;
    const tint = aSpinParams.z;
    const animDir = aSpinParams.w;
    const mainAxis = normalize(aTumble.xyz).toVar();
    const seedHash = aTumble.w;

    const refAxis = select(abs(mainAxis.y).lessThan(float(0.9)), vec3(0.0, 1.0, 0.0), vec3(1.0, 0.0, 0.0));
    const across = normalize(cross(mainAxis, refAxis)).toVar();

    const speed = add(float(0.7), mul(float(0.6), fract(tint.mul(float(7.919)))));
    // Matches flipAnimDir() continuity formula (-2 × rotationTime - oldOffset).
    const spinPhase = uRockTime.add(timeOffset).mul(uSpinRate).mul(speed).mul(animDir).toVar();

    const scaled = positionLocal.xyz.mul(shapeScale).toVar();
    let p4;
    let toRockSpaceBase;
    if (impostorTumble) {
      const poseInitA = float(poseSeed * 6.2831853);
      const poseInitB = float(((poseSeed * 13.37) % 1) * 6.2831853);
      const p1 = rotateAxis(scaled, mainAxis, poseInitA);
      const p2 = rotateAxis(p1, across, poseInitB);
      const cS = cos(spinPhase).toVar();
      const sS = sin(spinPhase).toVar();
      p4 = vec3(
        p2.x.mul(cS).add(p2.z.mul(sS)),
        p2.y,
        p2.x.negate().mul(sS).add(p2.z.mul(cS)),
      ).toVar();
      toRockSpaceBase = (r0) => {
        const r1 = vec3(
          r0.x.mul(cS).sub(r0.z.mul(sS)),
          r0.y,
          r0.x.mul(sS).add(r0.z.mul(cS)),
        );
        const r2 = rotateAxis(r1, across, poseInitB.negate());
        return rotateAxis(r2, mainAxis, poseInitA.negate());
      };
    } else {
      const initA = seedHash.mul(float(6.2831853)).toVar();
      const initB = fract(seedHash.mul(float(13.37))).mul(float(6.2831853)).toVar();
      const spinB = spinPhase.mul(float(0.37)).toVar();
      const p1 = rotateAxis(scaled, mainAxis, initA);
      const p2 = rotateAxis(p1, across, initB);
      const p3 = rotateAxis(p2, mainAxis, spinPhase);
      p4 = rotateAxis(p3, across, spinB);
      toRockSpaceBase = (r0) => {
        const r1 = rotateAxis(r0, across, spinB.negate());
        const r2 = rotateAxis(r1, mainAxis, spinPhase.negate());
        const r3 = rotateAxis(r2, across, initB.negate());
        return rotateAxis(r3, mainAxis, initA.negate());
      };
    }

    const coreBoost = mul(float(0.30), exp(radius.negate().mul(float(0.05))));
    const angularSpeed = add(float(0.06), div(float(0.008), radius.add(float(60.0)))).add(coreBoost);
    const galAngle = uRockTime.mul(angularSpeed).toVar();
    const cosA = cos(galAngle);
    const sinA = sin(galAngle);

    const worldCenter = offset.toVar();
    worldCenter.x.assign(offset.x.mul(cosA).sub(offset.z.mul(sinA)));
    worldCenter.z.assign(offset.x.mul(sinA).add(offset.z.mul(cosA)));

    const rotX = p4.x.mul(cosA).sub(p4.z.mul(sinA));
    const rotZ = p4.x.mul(sinA).add(p4.z.mul(cosA));
    const worldPos = vec3(worldCenter.x.add(rotX), worldCenter.y.add(p4.y), worldCenter.z.add(rotZ)).toVar();

    const coreKey = normalize(worldCenter.negate().add(vec3(0.0, 45.0, 0.0)));
    const worldView = normalize(cameraPosition.sub(worldPos)).toVar();

    // Rotate light and view into cube space for shadow marches and triplanar slopes.
    const invGal = (v) => vec3(v.x.mul(cosA).add(v.z.mul(sinA)), v.y, v.x.negate().mul(sinA).add(v.z.mul(cosA)));
    const toRockSpace = (v) => toRockSpaceBase(invGal(v));

    const rockPoint = positionLocal.toVar();
    vRockPoint.assign(rockPoint.xyz);
    vRockNormal.assign(normalize(surfaceAttr.xyz.div(shapeScale)));
    vRockLightDir.assign(normalize(toRockSpace(coreKey)));
    vRockViewDir.assign(normalize(toRockSpace(worldView)));
    vCavity.assign(surfaceAttr.w);
    vTint.assign(tint);
    vFade.assign(fade);
    vSurfDist.assign(length(cameraPosition.sub(worldPos)));

    const avgShapeScale = shapeScale.x.add(shapeScale.y).add(shapeScale.z).mul(float(0.3333));
    const invRockScale = float(1.0).div(max(avgShapeScale, float(0.25)));

    const gritSeed = fract(seedHash.add(float(archPhase)));
    const skewUp = (r) => r.mul(float(1.65).sub(r.mul(float(0.65))));
    const gAngle = gritSeed.mul(float(6.2831853));
    const gScale = float(0.65).add(fract(gritSeed.mul(float(17.31))).mul(float(0.90)));
    const gOff = fract(gritSeed.mul(float(31.73)));
    vGritXform.assign(vec4(gAngle, gScale, gOff, invRockScale));

    const gCrunch = float(1.0).add(skewUp(fract(gritSeed.mul(float(47.29)))).mul(float(0.85)));
    const gFine = float(1.0).add(skewUp(fract(gritSeed.mul(float(73.17)))).mul(float(0.65)));
    const gFreqRatio = float(2.2).add(fract(gritSeed.mul(float(91.57))).mul(float(1.6)));
    const gAngleB = fract(gritSeed.mul(float(113.41))).mul(float(6.2831853));
    vGritStyle.assign(vec4(gCrunch, gFine, gFreqRatio, gAngleB));

    const lmUV = offset.xz.div(float(1000.0)).add(float(0.5));
    const illum = pLightmap.sample(lmUV).level(0).rgb;
    const illumBright = dot(illum, vec3(0.299, 0.587, 0.114));
    const baseTint = vec3(0.78, 0.72, 0.88);
    vTintColor.assign(mix(baseTint.mul(float(0.4)), illum.add(baseTint.mul(float(0.15))), smoothstep(float(0.02), float(0.15), illumBright)));
    vRimColor.assign(illum.mul(float(0.25)).add(baseTint.mul(float(0.12))));

    // Vertex output stays mesh-local so TSL emits standard MVP transform.
    return vec3(rotX, p4.y, rotZ).add(worldCenter);
  })();

  mat.fragmentNode = Fn(() => {
    const ign = fract(float(52.9829189).mul(
      fract(float(0.06711056).mul(screenCoordinate.x)
        .add(float(0.00583715).mul(screenCoordinate.y)))));
    If(vFade.lessThan(float(1.0)).and(ign.greaterThanEqual(vFade)), () => {
      Discard();
    });

    const out = normalize(vRockNormal).toVar();
    const lightDir = normalize(vRockLightDir).toVar();
    const viewDir = normalize(vRockViewDir).toVar();

    const wPow = pow(abs(out), vec3(4.0, 4.0, 4.0)).toVar();
    const tw = wPow.div(wPow.x.add(wPow.y).add(wPow.z).add(float(0.0001))).toVar();
    const signX = select(out.x.greaterThanEqual(float(0.0)), float(1.0), float(-1.0));
    const signY = select(out.y.greaterThanEqual(float(0.0)), float(1.0), float(-1.0));
    const signZ = select(out.z.greaterThanEqual(float(0.0)), float(1.0), float(-1.0));

    // Explicit .level(lod) keeps taps valid in non-uniform control flow under WGSL/Naga.
    const sampleTriplanar = (freq, cRot, sRot, uvOff, lod) => {
      const rot2 = (uv) => vec2(
        uv.x.mul(cRot).sub(uv.y.mul(sRot)),
        uv.x.mul(sRot).add(uv.y.mul(cRot)),
      ).add(uvOff);
      const invRot2 = (duv) => vec2(
        duv.x.mul(cRot).add(duv.y.mul(sRot)),
        duv.x.negate().mul(sRot).add(duv.y.mul(cRot)),
      );
      const sxTex = pGrit.sample(rot2(vRockPoint.yz.mul(freq))).level(lod).toVar();
      const syTex = pGrit.sample(rot2(vRockPoint.xz.mul(freq))).level(lod).toVar();
      const szTex = pGrit.sample(rot2(vRockPoint.xy.mul(freq))).level(lod).toVar();
      const dxP = invRot2(sxTex.rg.mul(float(2.0)).sub(float(1.0)));
      const dyP = invRot2(syTex.rg.mul(float(2.0)).sub(float(1.0)));
      const dzP = invRot2(szTex.rg.mul(float(2.0)).sub(float(1.0)));
      const slopeRaw = vec3(float(0.0), dxP.x, dxP.y).mul(tw.x.mul(signX))
        .add(vec3(dyP.x, float(0.0), dyP.y).mul(tw.y.mul(signY)))
        .add(vec3(dzP.x, dzP.y, float(0.0)).mul(tw.z.mul(signZ)));
      const slope = slopeRaw.sub(out.mul(dot(slopeRaw, out)));
      const speckle = sxTex.b.mul(tw.x).add(syTex.b.mul(tw.y)).add(szTex.b.mul(tw.z));
      const cavity = sxTex.a.mul(tw.x).add(syTex.a.mul(tw.y)).add(szTex.a.mul(tw.z));
      return { slope, speckle, cavity };
    };

    const microAO = float(1.0).toVar();
    const microSpeckle = float(1.0).toVar();
    const perturbed = vec3(out).toVar();

    const cA = cos(vGritXform.x);
    const sA = sin(vGritXform.x);
    const freqA = uGritBaseFreq.mul(vGritXform.y);
    const uvOffA = vec2(vGritXform.z, fract(vGritXform.z.mul(float(7.13))));
    const pixScale = vSurfDist.mul(vGritXform.w).mul(float(0.42));
    const gCrunch = vGritStyle.x;
    const gFine = vGritStyle.y;
    const gFreqRatio = vGritStyle.z;
    const gAngleB = vGritStyle.w;
    const lodA = clamp(log2(max(freqA.mul(pixScale), float(1.0))), float(0.0), float(6.5));
    const midW = float(1.0).sub(smoothstep(uGrainNear, uGrainFar, vSurfDist)).mul(uGrainScale).toVar();
    If(midW.greaterThan(float(0.002)), () => {
      const tapA = sampleTriplanar(freqA, cA, sA, uvOffA, lodA);
      perturbed.subAssign(tapA.slope.mul(midW.mul(float(1.15)).mul(gCrunch)));
      const aoWeightA = clamp(midW.mul(float(0.75).add(gCrunch.sub(float(1.0)).mul(float(0.22)))), float(0.0), float(1.0));
      const specWeightA = clamp(midW.mul(float(0.65).add(gCrunch.sub(float(1.0)).mul(float(0.16)))), float(0.0), float(1.0));
      microAO.mulAssign(mix(float(1.0), tapA.cavity, aoWeightA));
      microSpeckle.mulAssign(mix(float(1.0), tapA.speckle.mul(float(0.76)).add(float(0.62)), specWeightA));
    });

    const closeW = float(1.0).sub(smoothstep(float(6.0), float(44.0), vSurfDist)).mul(uGrainScale).toVar();
    If(closeW.greaterThan(float(0.002)), () => {
      const cB = cos(gAngleB);
      const sB = sin(gAngleB);
      const uvOffB = uvOffA.add(vec2(fract(gAngleB.mul(float(0.3183))), fract(gFreqRatio.mul(float(0.618)))));
      const freqB = freqA.mul(gFreqRatio);
      const lodB = clamp(log2(max(freqB.mul(pixScale), float(1.0))), float(0.0), float(6.5));
      const tapB = sampleTriplanar(freqB, cB, sB, uvOffB, lodB);
      perturbed.subAssign(tapB.slope.mul(closeW.mul(float(0.78)).mul(gFine)));
      const aoWeightB = clamp(closeW.mul(float(0.58).add(gFine.sub(float(1.0)).mul(float(0.20)))), float(0.0), float(1.0));
      const specWeightB = clamp(closeW.mul(float(0.62).add(gFine.sub(float(1.0)).mul(float(0.16)))), float(0.0), float(1.0));
      microAO.mulAssign(mix(float(1.0), tapB.cavity, aoWeightB));
      microSpeckle.mulAssign(mix(float(1.0), tapB.speckle.mul(float(0.68)).add(float(0.66)), specWeightB));
    });

    microAO.assign(clamp(microAO, float(0.42), float(1.12)));
    microSpeckle.assign(clamp(microSpeckle, float(0.68), float(1.30)));
    const n = normalize(perturbed).toVar();

    const albedo = vec3(0.54, 0.51, 0.47).mul(microSpeckle).toVar();

    const hollow = max(vCavity.sub(float(0.5)), float(0.0)).toVar();
    const ridge = max(float(0.5).sub(vCavity), float(0.0)).toVar();
    const ao = clamp(float(1.0).sub(hollow.mul(float(3.5))), float(0.06), float(1.0)).toVar();
    const ridgeBase = ridge.mul(float(0.22)).toVar();
    const ndotV = clamp(dot(n, viewDir), float(0.0), float(1.0)).toVar();

    const shadow = float(0.0).toVar();
    if (uShadowVol) {
      const ndotLGeo = dot(out, lightDir);
      If(ndotLGeo.greaterThan(float(-0.08)), () => {
        const gap = float(1.0).toVar();
        for (const far of SHADOW_STEPS) {
          const p = vRockPoint.add(out.mul(float(0.012))).add(lightDir.mul(float(far))).add(float(0.5)).mul(uToVolume);
          const clear = float(0.5).sub(uShadowVol.sample(p).level(int(0)).x).mul(float(2 * SHADOW_BAND / 1.6));
          gap.assign(min(gap, clear.div(float(far))));
        }
        shadow.assign(float(0.54).sub(gap.mul(float(6.2))).clamp(float(0.0), float(1.0)));
      });
    }
    const wrapDiff = clamp(dot(n, lightDir).mul(float(0.38)).add(float(0.48)), float(0.15), float(1.0));
    const counterDir = normalize(lightDir.negate().add(vec3(0.0, 0.45, 0.25)));
    const fillN = clamp(dot(n, counterDir), float(0.0), float(1.0)).mul(float(0.095)).mul(ao);
    const floorAmt = mix(float(0.025), float(0.085), ao).mul(wrapDiff).add(fillN);
    const lit = smoothstep(float(0.03), float(0.76), dot(n, lightDir)).mul(float(1.0).sub(shadow.mul(float(0.92)))).mul(mix(float(0.42), float(1.0), ao));
    // Keeps crater interiors legible without lifting dark shadows.
    const bounce = ndotV.mul(float(0.048)).mul(ao);
    const ridgeLit = ridgeBase.mul(mix(float(0.22), float(1.35), lit));
    const shade = mix(floorAmt, float(1.36), lit).add(bounce).mul(mix(float(0.20), float(1.0), ao)).mul(microAO).add(ridgeLit);

    const surfaceColor = albedo.mul(shade).mul(vTintColor).mul(vTint).toVar();
    const fresnel = pow(max(float(1.0).sub(ndotV), float(0.0001)), float(3.2));
    const rimAmt = fresnel.mul(float(0.22).add(ao.mul(float(0.78))));
    surfaceColor.addAssign(vRimColor.mul(rimAmt).mul(float(0.62)));

    return vec4(surfaceColor, float(1.0));
  })();

  return {
    material: mat,
    uToVolume,
    uShadowVol,
  };
}
