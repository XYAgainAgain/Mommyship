import * as THREE from 'three/webgpu';
import {
  color, vec3, vec4, float, uv, positionLocal, cameraPosition, fract,
  sin, cos, abs, max, smoothstep, pow, clamp, varying,
} from 'three/tsl';
import {
  instancedQuads, slot, frustumDist, spriteMaterial, instancedMesh,
  CURRENT, surgeAt, laps, wave, haze, uAspect, uTanHalf,
} from '../core/index.js';
import { ICE_DEFAULTS, ICE_PALETTE } from './palette.js';
import { shaftGlowAt } from './shafts.js';
import { skyAt } from './storm.js';
import { swellAt } from './sway.js';

export function createPlatelets({ baked, uniforms, seed = ICE_DEFAULTS.seed, quality = 'desktop', floorDepth = ICE_DEFAULTS.floorDepth }) {
  // Phones gain less: fill cost grows with count × size²
  const count = quality === 'phone' ? 900 : 2100;
  const bandBottom = -floorDepth + 0.9;
  const bandTop = -0.7;
  const bandH = Math.max(4, bandTop - bandBottom);

  // aA = (seedX, seedY, dist m, phase), aB = (size m, speedMult, tumbleHz, tiltPhase)
  const geo = instancedQuads(count, ['aA', 'aB'], (rng, row) => {
    const dist = frustumDist(rng, 10, 145);
    row[0] = [rng(), rng(), dist, rng()];
    row[1] = [0.105 + 0.2 * rng() * rng(), 0.55 + 0.9 * rng(), 0.12 + 0.28 * rng(), rng()];
  }, (seed ^ 0x91A7E1E7) >>> 0);

  const aA = slot('aA');
  const aB = slot('aB');
  const dist = aA.z;

  // Wraps across with the kit's current and surge, and up only between seafloor and ceiling
  const halfH = dist.mul(uTanHalf);
  const spanX = halfH.mul(uAspect).mul(2.35);
  const riseSpeed = uniforms.plateletSpeed.mul(aB.y);
  const yPhase = fract(aA.y.add(laps(riseSpeed, float(bandH))));
  const worldY = float(bandBottom).add(yPhase.mul(bandH));

  const xPhase = aA.x
    .sub(cameraPosition.x.div(spanX))
    .add(laps(CURRENT.drift, spanX))
    .add(surgeAt(worldY).div(spanX));
  const worldX = cameraPosition.x.add(fract(xPhase).sub(0.5).mul(spanX));
  const worldZ = cameraPosition.z.sub(dist);
  const center = vec3(worldX, worldY.add(swellAt(worldY)), worldZ);

  const roll = wave(aB.z, aA.w).mul(1.85).add(aB.w.mul(6.28318));
  const tilt = wave(aB.z.mul(0.73), aB.w);
  const scaleY = abs(tilt).mul(0.75).add(0.25);
  const cR = cos(roll);
  const sR = sin(roll);
  const lx = positionLocal.x.mul(aB.x);
  const ly = positionLocal.y.mul(aB.x).mul(scaleY);
  const rotX = lx.mul(cR).sub(ly.mul(sR));
  const rotY = lx.mul(sR).add(ly.mul(cR));
  const posNode = center.add(vec3(rotX, rotY, 0));

  const p = abs(uv().sub(0.5).mul(2.0));
  const hexDist = max(p.x.mul(0.866025).add(p.y.mul(0.5)), p.y);
  const hexMask = smoothstep(0.62, 0.92, hexDist).oneMinus();
  const rim = smoothstep(0.45, 0.78, hexDist).mul(hexMask);

  // Per-instance terms go through varyings so fragments only shape the hexagon
  const glint = varying(pow(clamp(float(1.0).sub(abs(tilt)), 0.0, 1.0), 4.0).mul(uniforms.glintStrength).mul(0.85));

  const inShaft = shaftGlowAt(center, baked.leads);
  const colAmbient = color(ICE_PALETTE.ceilingLit.clone().lerp(ICE_PALETTE.ceilingShadow, 0.35).multiplyScalar(0.4));
  const col = colAmbient.add(color(ICE_PALETTE.ceilingLit).mul(inShaft.mul(1.1).add(0.12))).mul(skyAt(worldX));

  // Fades out at the band's ends, where instances wrap
  const topSoft = smoothstep(bandTop - 1.2, bandTop, worldY).oneMinus();
  const botSoft = smoothstep(bandBottom, bandBottom + 1.4, worldY);
  const tint = varying(col.mul(topSoft).mul(botSoft).mul(uniforms.plateletBrightness).mul(haze(dist)));
  const strength = hexMask.mul(float(0.65).add(rim.mul(0.55)).add(glint));

  const mat = spriteMaterial(posNode, vec4(tint.mul(strength), 1), THREE.AdditiveBlending);
  const mesh = instancedMesh(geo, mat);
  mesh.name = 'ice-platelets';
  mesh.renderOrder = 22;

  return {
    mesh,
    dispose() {
      geo.dispose();
      mat.dispose();
    },
  };
}
