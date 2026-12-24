import * as THREE from 'three';
import {
  Fn, Loop, If, Break, Discard, select, float, vec2, vec3, vec4, uniform, texture,
  sin, cos, abs, floor, min, max, clamp, mix, smoothstep, fract, length,
  dot, normalize, remapClamp, positionLocal, screenCoordinate
} from 'three/tsl';

/* Ported from prashantkoirala465/Singularity (MIT). Unit-local space: the disk lies in XZ, Y is the pole. */

/* Raw framebuffer values, never decoded from sRGB; a Vector3, since THREE.Color from bare `three` mismatches three/tsl's node types */
const hexVec = (hex) => new THREE.Vector3(
  parseInt(hex.slice(1, 3), 16) / 255,
  parseInt(hex.slice(3, 5), 16) / 255,
  parseInt(hex.slice(5, 7), 16) / 255
);

export const uLocalCam = uniform(new THREE.Vector3(0, 0, 0));
export const uTime = uniform(float(0));
export const uOpacity = uniform(float(1));
export const uNoiseTexture = texture(null);

export const uStepSize = uniform(float(0.0095));
export const uPower = uniform(float(0.17));
export const uWidth = uniform(float(0.05));
export const uOriginRadius = uniform(float(0.195));
export const uNoiseScale = uniform(float(0.95));
export const uNoiseFactor = uniform(float(0.03));
export const uSpeed = uniform(float(0.5));
export const uRampEmission = uniform(float(1.6));
export const uRampPos1 = uniform(float(0.04));
export const uRampPos2 = uniform(float(0.485));
export const uRampPos3 = uniform(float(0.93));
export const uRampCol1 = uniform(hexVec('#f9a4e3'));
export const uRampCol2 = uniform(hexVec('#2a0a47'));
export const uRampCol3 = uniform(hexVec('#6d6b27'));
export const uEmissionColor = uniform(hexVec('#311d5a'));
export const uRingStrength = uniform(float(0.6));
export const uRingRadius = uniform(float(0.23));
export const uRingWidth = uniform(float(0.025));
export const uDopplerAmp = uniform(float(0.5));
export const uDopplerPulse = uniform(float(0.2));
export const uDopplerPulseSpeed = uniform(float(1.5));
export const uMaxSteps = uniform(float(128));
/* The black disc behind the photon ring; the normal is in shader space */
export const uOccluderRadius = uniform(float(0.23));
export const uOccluderNormal = uniform(new THREE.Vector3(0, 0, 1));

/* 0 = all far billboard, 1 = all volumetric */
export const uCrossFade = uniform(float(1));

/* Interleaved gradient noise (Jimenez 2014); each LOD discards the other's pixels, so the crossfade never draws one twice */
export const ignPixel = /*@__PURE__*/ Fn(() => fract(float(52.9829189).mul(
  fract(float(0.06711056).mul(screenCoordinate.x)
    .add(float(0.00583715).mul(screenCoordinate.y))))));

const catmulRom = /*@__PURE__*/ Fn(([T, D, C, B, A]) => {
  return float(0.5).mul(
    float(2).mul(B)
      .add(A.negate().add(C).mul(T))
      .add(float(2).mul(A).sub(float(5).mul(B)).add(float(4).mul(C)).sub(D).mul(T).mul(T))
      .add(A.negate().add(float(3).mul(B)).sub(float(3).mul(C)).add(D).mul(T).mul(T).mul(T))
  );
});

export const ramp3 = /*@__PURE__*/ Fn(([T, A, B, C]) => {
  const iAB = T.sub(A.w).div(B.w.sub(A.w)).saturate();
  const iBC = T.sub(B.w).div(C.w.sub(B.w)).saturate();
  const cA = catmulRom(float(1).sub(iAB), A.xyz, A.xyz, B.xyz, C.xyz);
  const cB = catmulRom(iAB.sub(iBC), A.xyz, B.xyz, C.xyz, C.xyz);
  const out = vec3(C.xyz).toVar();
  If(T.lessThan(C.w), () => { out.assign(cB); });
  If(T.lessThan(B.w), () => { out.assign(cA); });
  return out;
});

const whiteNoise2D = (c) => fract(sin(dot(c, vec2(12.9898, 78.233))).mul(43758.5453));
const len3 = /*@__PURE__*/ Fn(([v]) => v.x.mul(v.x).add(v.y.mul(v.y)).add(v.z.mul(v.z)).sqrt());
const smoothRange = /*@__PURE__*/ Fn(([value, inMin, inMax, outMin, outMax]) => {
  const t = clamp(value.sub(inMin).div(inMax.sub(inMin)), 0, 1);
  return mix(outMin, outMax, t.mul(t).mul(float(3).sub(t.mul(2))));
});

/* inside draws the sphere's far faces and marches from the camera; otherwise its near faces, from the surface */
export const main = (inside) => Fn(() => {
  If(ignPixel().greaterThanEqual(uCrossFade), () => { Discard(); });

  const objCoords = positionLocal.mul(vec3(1, 1, -1)).xzy;
  const camObj = uLocalCam.mul(vec3(1, 1, -1)).xzy;
  const startCoords = inside ? camObj : objCoords;

  const viewLocal = normalize(uLocalCam.sub(positionLocal)).mul(vec3(1, 1, -1)).xzy;
  const rayDir = viewLocal.negate().toVar();

  const jitter = rayDir.mul(whiteNoise2D(objCoords.xy).mul(uNoiseFactor));
  const rayPos = startCoords.sub(jitter).toVar();

  const colorAcc = vec3(0).toVar();
  const alphaAcc = float(0).toVar();
  const entered = float(0).toVar();
  /* A second, fainter disk under the first: a march from the camera that runs out of steps partway */
  const underColor = vec3(0).toVar();
  const underAlpha = float(0).toVar();
  const underSteps = uMaxSteps.sub(length(objCoords.sub(camObj)).div(uStepSize.mul(2))).toVar();

  const taken = float(0).toVar();
  const beamAmt = uDopplerAmp.add(sin(uTime.mul(uDopplerPulseSpeed)).mul(uDopplerPulse)).toVar();

  Loop(128, () => {
    /* blackhole.js lowers uMaxSteps with distance and raises uStepSize to still cross the sphere */
    If(taken.greaterThanEqual(uMaxSteps), () => { Break(); });

    const rLen = len3(rayPos).toVar();
    /* Once out of the sphere, the ray flies straight with no disk left to sample */
    If(rLen.lessThan(0.999), () => { entered.assign(1.0); });
    If(rLen.greaterThan(1.001).and(entered.greaterThan(0.5)), () => { Break(); });

    /* Long strides while the disk is out of reach, short near the core, where light bends most */
    const room = min(abs(rayPos.z).sub(uWidth.mul(2)), rLen.sub(0.3).mul(0.25)).div(uStepSize.mul(2));
    const stride = clamp(floor(room), 1, 8).toVar();
    const steerMag = uStepSize.mul(stride).mul(uPower).div(rLen.mul(rLen));
    const fade = remapClamp(rLen, 1.0, 0.5, 0.0, 1.0);
    const steeredDir = rayDir.sub(normalize(rayPos).mul(steerMag.mul(fade))).normalize();

    const advance = rayDir.mul(uStepSize).mul(stride).toVar();
    rayPos.addAssign(advance);

    /* Outside the disk band and the core, a sample weighs 0 */
    const inCore = len3(rayPos).lessThan(uOriginRadius).toVar();
    If(abs(rayPos.z).lessThan(uWidth.mul(2)).or(inCore), () => {

      const xyLen = length(rayPos.xy).toVar();
      const rotPhase = xyLen.mul(-4.27).add(uTime.mul(uSpeed)).toVar();
      const c = cos(rotPhase).toVar(), s = sin(rotPhase).toVar();
      const nuv = vec2(rayPos.x.mul(c).sub(rayPos.y.mul(s)), rayPos.x.mul(s).add(rayPos.y.mul(c))).mul(uNoiseScale).toVar();

      const bandEnds = vec3(uWidth.negate(), 0.0, uWidth);
      const dz = bandEnds.sub(vec3(rayPos.z)).toVar();
      const zBand = max(uWidth.sub(dz.mul(dz).div(uWidth)).div(uWidth), 0.0).toVar();
      /* Both lookups stay together: their mips must match, and a branch between them can split a pixel quad */
      const noiseAmpLen = len3(uNoiseTexture.sample(nuv).xyz.mul(zBand)).toVar();
      const noiseNrmLen = len3(uNoiseTexture.sample(nuv.mul(1.002)).xyz.mul(zBand)).toVar();

      const aNoise = noiseAmpLen.sub(0.75).mul(-0.60);
      const aRadial = smoothRange(xyLen, 1.0, 0.0, 0.0, 1.0);
      const aBand = smoothRange(abs(rayPos.z).add(aNoise), uWidth, float(0), float(0), aRadial);
      const alphaLocal = select(inCore, float(1), aBand).toVar();

      If(alphaLocal.greaterThan(0), () => {

        const rampInput = xyLen
          .add(noiseAmpLen.sub(0.78).mul(1.5))
          .add(noiseAmpLen.sub(noiseNrmLen).mul(19.75));

        const baseCol = ramp3(rampInput, vec4(uRampCol1, uRampPos1), vec4(uRampCol2, uRampPos2), vec4(uRampCol3, uRampPos3));
        const emissiveCol = baseCol.mul(uRampEmission).add(uEmissionColor).toVar();

        const ring = float(1).sub(smoothstep(0.0, uRingWidth, abs(xyLen.sub(uRingRadius)))).mul(uRingStrength);
        emissiveCol.addAssign(uRampCol1.mul(ring));

        const radial = normalize(vec3(rayPos.x, rayPos.y, 0).add(vec3(1e-4, 0, 0)));
        const tangent = vec3(radial.y.negate(), radial.x, 0);
        emissiveCol.mulAssign(max(float(1).add(tangent.dot(rayDir).mul(beamAmt)), 0.0));

        const shadedCol = select(inCore, vec3(0), emissiveCol);
        const weight = alphaAcc.oneMinus().mul(alphaLocal);
        colorAcc.assign(mix(colorAcc, shadedCol, weight));
        alphaAcc.assign(mix(alphaAcc, float(1), alphaLocal));

        if (!inside) {
          If(taken.lessThan(underSteps), () => {
            underColor.assign(colorAcc);
            underAlpha.assign(alphaAcc);
          });
        }

        If(alphaAcc.greaterThan(0.99), () => { Break(); });

      });

    });

    rayPos.addAssign(advance);
    rayDir.assign(steeredDir);
    taken.addAssign(stride);
  });

  const over = alphaAcc.mul(uOpacity).toVar();
  if (inside) return vec4(colorAcc, over);

  const atDisc = camObj.sub(viewLocal.mul(camObj.dot(uOccluderNormal).div(viewLocal.dot(uOccluderNormal))));
  const under = select(length(atDisc).lessThan(uOccluderRadius), 0, underAlpha.mul(uOpacity)).toVar();
  const cover = over.oneMinus().mul(under).add(over).toVar();
  return vec4(colorAcc.mul(over).add(underColor.mul(over.oneMinus()).mul(under)).div(max(cover, 0.0001)), cover);
})();
