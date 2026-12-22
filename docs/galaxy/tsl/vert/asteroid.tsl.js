/* Azimuth-matched asteroid impostor quad vertex shader (5 vertex buffers). */

import {
  abs, add, atan, attribute, cameraPosition, clamp, cos, cross, div, dot, exp, float, floor,
  Fn, fract, max, mix, mod, mul, normalize, positionLocal, select, sin, smoothstep, sqrt, sub,
  uniform, uv, varying, vec2, vec3,
} from 'three/tsl';

const aOffsetScale = attribute('aOffsetScale', 'vec4');
const aAnimParams = attribute('aAnimParams', 'vec4');
const aFade = attribute('aFade', 'float');

export const uTime = uniform(float(0));
export const uCamRight = uniform(vec3(1, 0, 0));
export const uCamUp = uniform(vec3(0, 1, 0));

const vUv0 = varying(vec2(), 'vUv0');
const vUv1 = varying(vec2(), 'vUv1');
const vBlend = varying(float(), 'vBlend');
const vTint = varying(float(), 'vTint');
const vFade = varying(float(), 'vFade');
const vTintColor = varying(vec3(), 'vTintColor');
const vRimColor = varying(vec3(), 'vRimColor');

export const frameUV = /*@__PURE__*/ Fn(([frameImmutable, corner, columns, rows]) => {
  const frame = frameImmutable.toVar();
  frame.assign(floor(frame.add(float(0.5))));
  const col = mod(frame, columns);
  const row = floor(frame.div(columns));
  const inset = corner.mul(float(0.998)).add(float(0.001));
  return vec2(col.add(inset.x).div(columns), sub(float(1.0), row.add(sub(float(1.0), inset.y)).div(rows)));
});

export const main = /*@__PURE__*/ Fn(([columns, rows, totalFrames, fps, lightmapTex]) => {
  const offset = aOffsetScale.xyz;
  const scale = aOffsetScale.w;
  const timeOffset = aAnimParams.x;
  const radius = aAnimParams.y;
  const tint = aAnimParams.z;
  const animDir = aAnimParams.w;

  const coreBoost = mul(float(0.30), exp(radius.negate().mul(float(0.05))));
  const angularSpeed = add(float(0.06), div(float(0.008), radius.add(float(60.0)))).add(coreBoost);
  const angle = uTime.mul(angularSpeed);
  const cosA = cos(angle);
  const sinA = sin(angle);
  const worldPos = offset.toVar();
  worldPos.x.assign(offset.x.mul(cosA).sub(offset.z.mul(sinA)));
  worldPos.z.assign(offset.x.mul(sinA).add(offset.z.mul(cosA)));

  const toCamRaw = cameraPosition.sub(worldPos);
  const toCamera = normalize(toCamRaw);
  // Guard length before dividing so normalize(0) never executes at the poles.
  const rawRight = cross(vec3(0, 1, 0), toCamera);
  const rawLenSq = dot(rawRight, rawRight);
  const unitRight = rawRight.div(sqrt(max(rawLenSq, float(1e-8))));
  const safeRight = select(rawLenSq.greaterThan(float(1e-4)), unitRight, uCamRight);
  const safeUp = select(rawLenSq.greaterThan(float(1e-4)), cross(toCamera, safeRight), uCamUp);
  const billboarded = worldPos
    .add(safeRight.mul(positionLocal.x).mul(scale))
    .add(safeUp.mul(positionLocal.y).mul(scale));

  const speed = add(float(0.7), mul(float(0.6), fract(tint.mul(float(7.919)))));
  // Matches Ry(S - G - α) in asteroid-rock.tsl.js for seamless impostor handoff.
  const xzAbs = abs(toCamRaw.x).add(abs(toCamRaw.z));
  const camAzim = select(xzAbs.greaterThan(float(1e-4)), atan(toCamRaw.x, toCamRaw.z), float(0.0));
  const framesPerRad = totalFrames.div(float(6.2831853));
  const spinFrames = uTime.add(timeOffset).mul(fps).mul(speed).mul(animDir);
  const impostorFrame = spinFrames.sub(angle.mul(framesPerRad)).sub(camAzim.mul(framesPerRad));

  const wrapped = mod(impostorFrame, totalFrames);
  const wrappedPos = select(wrapped.lessThan(float(0.0)), wrapped.add(totalFrames), wrapped);
  const frame0 = mod(floor(wrappedPos), totalFrames);
  const frame1 = mod(frame0.add(float(1.0)), totalFrames);
  const t = fract(wrappedPos);

  vUv0.assign(frameUV(frame0, uv(), columns, rows));
  vUv1.assign(frameUV(frame1, uv(), columns, rows));

  vBlend.assign(clamp(t.mul(t).mul(t).mul(t.mul(t.mul(float(6.0)).sub(float(15.0))).add(float(10.0))), float(0.0), float(1.0)));
  vTint.assign(tint);
  vFade.assign(aFade);

  const lmUV = offset.xz.div(float(1000.0)).add(float(0.5));
  const illum = lightmapTex.sample(lmUV).level(0).rgb;
  const illumBright = dot(illum, vec3(0.299, 0.587, 0.114));
  const baseTint = vec3(0.78, 0.72, 0.88);
  vTintColor.assign(mix(baseTint.mul(float(0.4)), illum.add(baseTint.mul(float(0.15))), smoothstep(float(0.02), float(0.15), illumBright)));
  vRimColor.assign(illum.mul(float(0.25)).add(baseTint.mul(float(0.12))));

  return billboarded;
});
