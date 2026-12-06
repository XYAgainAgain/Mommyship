import * as THREE from 'three/webgpu';
import {
  color, vec2, vec4, float, uniform, uv, positionWorld, normalWorld, cameraPosition,
  normalize, dot, max, abs, pow, exp, smoothstep, length,
} from 'three/tsl';
import { haze, tileNoise, uCycle, PERIOD } from '../core/index.js';
import { ICE_PALETTE } from './palette.js';
import { skyAt } from './storm.js';

/* 0–1 shaft share at a world position; the light under a storm falls straight down through each lead */
export function shaftGlowAt(worldPos, leads) {
  let acc = float(0.0);
  const depth = max(worldPos.y.negate(), 0.0);
  for (const l of leads) {
    const rBeam = depth.mul(0.11).add(l.radius);
    const d = length(vec2(worldPos.x.sub(l.x), worldPos.z.sub(l.z))).div(rBeam);
    acc = max(acc, smoothstep(0.2, 1.15, d).oneMinus().mul(exp(depth.mul(-0.042))).mul(l.strength));
  }
  return acc;
}

/* Additive cones under the seeded leads */
export function createLightShafts({ baked, surfaces, uniforms }) {
  const group = new THREE.Group();
  group.name = 'ice-light-shafts';
  const disposables = [];
  const shafts = [];
  const colShaft = color(ICE_PALETTE.ceilingLit.clone().lerp(ICE_PALETTE.stormLight, 0.5));

  // Hangs each cone from the drawn ceiling, which the ceiling shader scales by keelScale
  function layout(keelScale) {
    for (const s of shafts) {
      s.top.y = surfaces.ceilingAt(s.top.x, s.top.z) * keelScale + 0.35;
      const len = s.top.y - s.bot.y;
      s.mesh.position.set(s.top.x, (s.top.y + s.bot.y) * 0.5, s.top.z);
      s.mesh.scale.y = len / s.baseLen;
    }
  }

  for (let i = 0; i < baked.leads.length; i++) {
    const l = baked.leads[i];
    const topPt = new THREE.Vector3(l.x, surfaces.ceilingAt(l.x, l.z) * uniforms.keelScale.value + 0.35, l.z);
    const botPt = new THREE.Vector3(l.x, surfaces.floorAt(l.x, l.z) - 0.25, l.z);
    const len = topPt.y - botPt.y;
    const geo = new THREE.CylinderGeometry(l.radius * 0.72, l.radius * 1.48, len, 20, 1, true);

    const mat = new THREE.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });

    // Uniforms, so the four cones share one shader: (noise offset, strength, lead x m)
    const uLead = uniform(new THREE.Vector3(i * 5.7, 0.2 * l.strength, l.x));
    const localUV = uv();
    // CylinderGeometry uv.y runs 1 at the top to 0 at the bottom
    const down = localUV.y.oneMinus();
    const toCam = cameraPosition.sub(positionWorld);
    const dist = length(toCam);
    const edgeSoft = pow(abs(dot(normalize(normalWorld), toCam.div(max(dist, 0.001)))), 1.85);
    const topFade = smoothstep(0.0, 0.1, down);
    const botFade = smoothstep(0.76, 1.0, down).oneMinus();
    const depthFade = exp(down.mul(-1.75));

    const drift = uCycle.mul(Math.round(0.018 * PERIOD));
    const streakUV = vec2(localUV.x.mul(16.0).add(uLead.x), down.mul(3.0).sub(drift.mul(16.0)));
    const s1 = tileNoise(streakUV, vec2(16, 16));
    const s2 = tileNoise(streakUV.mul(vec2(2.0, 1.0)).add(vec2(3.1, drift.mul(8.0))), vec2(32, 16));
    const curtain = s1.mul(0.6).add(s2.mul(0.4)).mul(0.72).add(0.32);

    const intensity = edgeSoft.mul(topFade).mul(botFade).mul(depthFade).mul(curtain)
      .mul(uniforms.shaftIntensity).mul(uLead.y);
    mat.colorNode = vec4(colShaft.mul(skyAt(uLead.z)).mul(intensity).mul(haze(dist)), 1);

    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 15;
    group.add(mesh);
    disposables.push(geo, mat);
    shafts.push({ mesh, top: topPt, bot: botPt, baseLen: len });
  }
  layout(uniforms.keelScale.value);

  return {
    group,
    layout,
    dispose() {
      for (let i = 0; i < disposables.length; i++) disposables[i].dispose();
    },
  };
}
