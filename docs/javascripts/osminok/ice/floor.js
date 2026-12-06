import * as THREE from 'three/webgpu';
import {
  color, vec2, vec3, vec4, float, attribute, texture, positionLocal, positionWorld, normalWorld, cameraPosition,
  normalize, max, min, saturate, mix, smoothstep, pow, length,
} from 'three/tsl';
import { fogMix, waterAt, dither, laps } from '../core/index.js';
import { ICE_DEFAULTS, ICE_PALETTE, iceFogDepth } from './palette.js';
import { skyAt, knee } from './storm.js';
import { cellSampler } from './grid.js';

/* Grid lines from lo to hi through `at`, spaced `step(v)` apart */
function axis(lo, hi, at, step) {
  const out = [at];
  for (let v = at; v > lo;) out.unshift((v = Math.max(lo, v - step(v))));
  for (let v = at; v < hi;) out.push((v = Math.min(hi, v + step(v))));
  return out;
}

/* Index of the last line at or below v */
function lineBelow(lines, v) {
  let lo = 0;
  let hi = lines.length - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (lines[m] <= v) lo = m;
    else hi = m;
  }
  return lo;
}

/* Vertices crowd where the camera looks and spread with distance, so ridges, pillows, and
   boulders hold their shape near the camera at a phone's vertex budget. */
export function createFloor({ baked, uniforms, quality = 'desktop', lightBuffer = null }) {
  const { spanX, zNear, zFar } = ICE_DEFAULTS;
  const phone = quality === 'phone';
  const fine = phone ? 1.7 : 0.9;
  const growX = phone ? 0.055 : 0.03;
  const growZ = phone ? 0.05 : 0.028;
  const xs = axis(-spanX / 2, spanX / 2, 0, (x) => Math.max(fine, growX * Math.abs(x)));
  // Rows behind z = -6 sit under or behind the camera, so they stay coarse
  const zs = axis(zFar, zNear, -6, (z) => (z >= -6 ? 4 : Math.max(fine, growZ * Math.abs(z))));
  const nx = xs.length;
  const nz = zs.length;

  const positions = new Float32Array(nx * nz * 3);
  const surface = new Float32Array(nx * nz * 4);
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const v = j * nx + i;
      const x = xs[i];
      const z = zs[j];
      const [y, ...attrs] = baked.floorVertexAt(x, z);
      positions.set([x, y, z], v * 3);
      surface.set(attrs, v * 4);
    }
  }
  // PlaneGeometry's cell order (a, b, d) and (b, c, d), which cellSampler reads; with rising x and z it faces up
  const indices = new Uint32Array((nx - 1) * (nz - 1) * 6);
  let k = 0;
  for (let j = 0; j < nz - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i;
      const b = a + nx;
      const c = b + 1;
      const d = a + 1;
      indices.set([a, b, d, b, c, d], k);
      k += 6;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aFloor', new THREE.BufferAttribute(surface, 4));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeVertexNormals();

  const mat = new THREE.MeshBasicNodeMaterial({ side: THREE.FrontSide });
  const aFloor = attribute('aFloor', 'vec4');
  const cover = aFloor.x;
  const hue = aFloor.y;
  const silt = aFloor.z;
  const bare = aFloor.w;

  const toCam = cameraPosition.sub(positionWorld);
  const dist = length(toCam);
  const V = toCam.div(max(dist, 0.001));
  const N = normalize(normalWorld);
  const xz = positionLocal.xz;

  // Fracture height (R), Crustsludge lace (G), normal x and z (B, A)
  const r1 = texture(baked.rockTex, xz.mul(1 / 6.5));
  const r2 = phone ? r1 : texture(baked.rockTex, xz.mul(1 / 2.3).add(vec2(0.37, 0.19)));
  const micro = phone ? r1.r : r1.r.mul(0.65).add(r2.r.mul(0.35));
  const dN = phone ? r1.ba.sub(0.5).mul(1.1) : r1.ba.sub(0.5).mul(0.75).add(r2.ba.sub(0.5).mul(0.45));
  const Nd = normalize(N.add(vec3(dN.x, 0, dN.y)));
  const flat = smoothstep(0.78, 0.95, N.y);

  const rock = mix(mix(color(ICE_PALETTE.basaltDark), color(ICE_PALETTE.basaltMid), micro),
    color(ICE_PALETTE.basaltRust), smoothstep(0.45, 0.8, r1.g).mul(bare).mul(cover.oneMinus()).mul(0.55));
  const crustCol = mix(mix(color(ICE_PALETTE.crustGreen), color(ICE_PALETTE.crustBlue), smoothstep(0.3, 0.62, hue)),
    color(ICE_PALETTE.crustOchre), smoothstep(0.66, 0.86, hue));
  const film = smoothstep(0.55, 0.75, r1.g.add(cover.mul(0.4))).mul(smoothstep(0.05, 0.35, cover));
  let alb = mix(rock, crustCol.mul(r1.g.mul(0.6).add(0.45)), film.mul(0.8)).mul(micro.mul(0.7).add(0.65));
  // Silt on level ground and in the cracks first
  const siltAmt = saturate(silt.mul(flat.mul(0.7).add(0.3)).mul(1.8).sub(micro.mul(0.5)).sub(r1.g.sub(0.5).mul(0.9)));
  alb = mix(alb, color(ICE_PALETTE.silt).mul(r2.r.mul(0.45).add(0.7)), siltAmt);
  // Each pool's surface is flat at its level, so height alone finds the true shoreline between vertices
  let brine = float(0);
  let shore = float(0);
  for (const p of baked.floorPools) {
    const inside = smoothstep(p.r * 1.1, p.r * 1.25, length(xz.sub(vec2(p.x, p.z)))).oneMinus();
    // The rock texture frays the shoreline, so the triangles' straight contours don't show
    const above = positionWorld.y.sub(p.level).add(r1.g.sub(0.5).mul(0.14));
    brine = max(brine, smoothstep(0.0, 0.08, above).oneMinus().mul(inside));
    shore = max(shore, smoothstep(0.02, 0.06, above).mul(smoothstep(0.2, 0.45, above.add(r1.g.mul(0.15))).oneMinus()).mul(inside));
  }
  alb = mix(alb, color(ICE_PALETTE.saltRim).mul(micro.mul(0.4).add(0.7)), shore.mul(0.8));

  const sky = skyAt(positionLocal.x);
  const light = sky.mul(0.55).add(0.34).mul(Nd.y.mul(0.55).add(0.45));
  let col = alb.mul(light);

  const sheen = pow(max(V.y.oneMinus(), 0.0001), 4.0);
  const pool = color(ICE_PALETTE.brinePool).add(sky.mul(sheen.mul(0.5).add(0.03)));
  col = mix(col, pool, brine);

  const fUV = xz.mul(1 / 22);
  const cDriftA = laps(0.45, 22);
  const cDriftB = laps(-0.32, 22);
  const cA = texture(baked.causticTex, fUV.add(vec2(cDriftA, cDriftB.mul(0.6))));
  const cB = texture(baked.causticTex, fUV.mul(1.27).add(vec2(cDriftB.mul(0.8), cDriftA.negate())));
  const causticPattern = pow(max(min(cA.r, cB.g).mul(1.35).add(cA.r.mul(cB.g).mul(0.8)), 0.0001), 1.35);
  let leadPool = float(0.0);
  for (const l of baked.leads) {
    const poolR = l.radius * 1.65;
    const r = length(vec2(positionLocal.x.sub(l.x).div(poolR * 1.35), positionLocal.z.sub(l.z).div(poolR)));
    leadPool = max(leadPool, smoothstep(0.25, 1.15, r).oneMinus().mul(l.strength));
  }
  col = col.add(color(ICE_PALETTE.ceilingLit).mul(sky).mul(leadPool).mul(causticPattern.mul(0.85).add(0.16))
    .mul(uniforms.causticIntensity).mul(0.55));

  if (lightBuffer) col = col.add(lightBuffer.lightAt().mul(0.75));

  const fogDepth = iceFogDepth();
  const farEdge = smoothstep(zFar + 8, zFar + 70, positionLocal.z);
  mat.colorNode = vec4(mix(waterAt(fogDepth), fogMix(knee(col), dist, fogDepth), farEdge).add(dither()), 1);

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'ice-floor';

  return {
    mesh,
    floorAt: cellSampler(geo, nx - 1, (x) => lineBelow(xs, x), nz - 1, (z) => lineBelow(zs, z)),
    dispose() {
      geo.dispose();
      mat.dispose();
    },
  };
}
