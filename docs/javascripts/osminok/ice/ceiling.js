import * as THREE from 'three/webgpu';
import {
  color, vec2, vec3, vec4, float, uniform, texture, positionLocal, positionWorld, normalWorld, cameraPosition,
  normalize, dot, max, min, clamp, mix, smoothstep, exp, pow, length,
} from 'three/tsl';
import { fogMix, waterAt, dither, SKYLIGHT } from '../core/index.js';
import { ICE_DEFAULTS, ICE_PALETTE, iceFogDepth } from './palette.js';
import { ROOT_SLOTS, rootShade, rootHalo } from './roots.js';
import { skyAt, iceLight, knee } from './storm.js';
import { createFloor } from './floor.js';
import { gridSampler } from './grid.js';

export function createCeilingAndFloor({ baked, uniforms, quality = 'desktop', lightBuffer = null }) {
  const { spanX, spanZ, zNear, zFar } = ICE_DEFAULTS;
  const phone = quality === 'phone';
  const segX = phone ? 72 : 124;
  const segZ = phone ? 48 : 76;
  const zCenter = (zNear + zFar) * 0.5;
  // The brinicle system fills these: (x, z, radius m, strength)
  const roots = Array.from({ length: ROOT_SLOTS }, () => uniform(new THREE.Vector4(0, 0, 1, 0)));

  const ceilGeo = new THREE.PlaneGeometry(spanX, spanZ, segX, segZ);
  ceilGeo.rotateX(Math.PI / 2);
  ceilGeo.translate(0, 0, zCenter);
  const cPos = ceilGeo.getAttribute('position');
  for (let i = 0; i < cPos.count; i++) {
    cPos.setY(i, baked.ceilingHeightAt(cPos.getX(i), cPos.getZ(i)));
  }
  cPos.needsUpdate = true;
  ceilGeo.computeVertexNormals();

  const ceilMat = new THREE.MeshBasicNodeMaterial({ side: THREE.FrontSide });
  ceilMat.positionNode = vec3(positionLocal.x, positionLocal.y.mul(uniforms.keelScale), positionLocal.z);

  const cToCam = cameraPosition.sub(positionWorld);
  const cDist = length(cToCam);
  const cV = cToCam.div(max(cDist, 0.001));
  // Normals of the y-scaled surface; scaling x and z (not dividing y) holds at keelScale 0
  const cN = normalize(vec3(normalWorld.x.mul(uniforms.keelScale), normalWorld.y, normalWorld.z.mul(uniforms.keelScale)));

  const mapU = positionLocal.x.div(spanX).add(0.5);
  const mapV = positionLocal.z.sub(zNear).div(zFar - zNear);
  const thickUV = vec2(clamp(mapU, 0.001, 0.999), clamp(mapV, 0.001, 0.999));
  const xz = positionLocal.xz;

  // Billowy relief (R), frazil and hairlines (G), crystal grain boundaries (B), mottling (A)
  const surf = texture(baked.surfaceTex, xz.mul(1 / 38));
  // Thickness (R), thin ice and leads (G), marine tint (B), hanging lobe depth (A)
  const thickSample = texture(baked.thicknessTex, thickUV);

  // The view ray runs on up into the ice: a layer d m above the underside shows at xz + ray × d
  const ray = cV.xz.negate().div(max(cV.y.negate(), 0.15));
  const rayLen = length(ray);
  const rayC = ray.mul(min(rayLen, 8.0).div(max(rayLen, 0.001)));
  const ndotv = max(dot(cN, cV), 0.0);
  // Toward water-to-ice total internal reflection (about 79°) the interior fades, eased so mid-distance ice keeps it
  const interior = smoothstep(0.02, 0.2, ndotv);
  const layer = (d, tile) => xz.add(rayC.mul(uniforms.parallaxDepth.mul(d * 0.8))).mul(1 / tile);

  // Bubbles 0.3 m in: lit rims (R), air bodies (G), algae-filled brine channels (B), bubble dust (A)
  const inc = texture(baked.inclusionTex, layer(0.3, 30));
  // 1.2 m in: milky cloud (R), softer bubbles (G), brine wisps (B), blurred channels (A)
  const mid = texture(baked.midLayerTex, layer(1.2, 31));
  // 3.2 m in, desktop only: deep cloud pockets (R), milky scatter (G), blurred bubbles (B)
  const deep = phone ? null : texture(baked.deepLayerTex, layer(3.2, 43));

  const thickness = clamp(thickSample.r.add(surf.r.sub(0.5).mul(0.24)), 0.03, 1.0);
  const thinness = thickness.oneMinus();
  const transmitted = exp(thickness.mul(uniforms.iceAbsorption).mul(vec3(3.05, 1.38, 1.02)).negate());

  const colLit = color(ICE_PALETTE.ceilingLit);
  const colMid = color(ICE_PALETTE.ceilingMid);
  const colShadow = color(ICE_PALETTE.ceilingShadow);

  const cloudLight = clamp(transmitted.g.mul(0.75).add(transmitted.b.mul(0.35)), 0.0, 1.0);
  const deepBody = mix(colShadow, colMid, smoothstep(0.06, 0.52, cloudLight));
  let iceCol = mix(deepBody, colLit, smoothstep(0.46, 0.92, cloudLight));

  const marineMix = clamp(thickSample.b.mul(0.36).add(mid.b.mul(0.18)), 0.0, 0.55);
  iceCol = mix(iceCol, color(ICE_PALETTE.marineIce).mul(cloudLight.mul(0.7).add(0.25)), marineMix);

  const algaeCol = mix(color(ICE_PALETTE.algaeBrown), color(ICE_PALETTE.algaeGreen), surf.r);
  const algaePatch = smoothstep(0.68, 0.90, surf.a).mul(smoothstep(0.25, 0.65, thickness)).mul(thickSample.g.oneMinus());
  iceCol = mix(iceCol, algaeCol.mul(0.32), algaePatch.mul(0.24));

  const deepPocket = deep ? deep.r.mul(0.6).add(deep.g.mul(0.4)) : mid.r;
  const layered = mid.r.sub(0.5).mul(0.8).add(deepPocket.sub(0.5).mul(0.6)).mul(interior);
  iceCol = iceCol.mul(layered.add(1));
  iceCol = iceCol.add(color(ICE_PALETTE.ceilingMid.clone().lerp(ICE_PALETTE.ceilingLit, 0.45))
    .mul(mid.r.mul(0.25).add(deep ? deep.g.mul(0.2) : 0.1)).mul(interior).mul(0.3));

  // Grain boundaries sharpen only up close, where the unmipped texture doesn't shimmer
  const near = smoothstep(14.0, 48.0, cDist).oneMinus();
  iceCol = iceCol.add(colLit.mul(surf.g.mul(0.34).add(surf.b.mul(near).mul(0.4))).mul(uniforms.crackBrightness).mul(0.36));

  const veins = inc.b.mul(0.7).add(mid.a.mul(0.35)).mul(interior);
  iceCol = mix(iceCol, color(ICE_PALETTE.algaeBrown.clone().multiplyScalar(0.55)), clamp(veins.mul(0.55), 0, 0.6));

  const lobeSlope = clamp(cN.y.negate().mul(0.55).add(0.56), 0.24, 1.15);
  const lobeCavity = float(1.0).sub(thickSample.a.mul(0.38));
  iceCol = iceCol.mul(lobeSlope).mul(lobeCavity).mul(surf.r.mul(0.36).add(0.76));

  const sky = skyAt(positionLocal.x);
  iceCol = iceCol.mul(iceLight(sky, thinness));

  // GDC 2011 forward-scattering translucency, through thin ice toward the sky above
  const ltDot = pow(max(cV.y.negate().mul(0.94).add(0.06), 0.0001), 2.8);
  const sss = mix(colMid, colLit, thinness).mul(ltDot.mul(0.72).add(0.28)).mul(thinness.mul(thinness)).mul(uniforms.translucency);
  iceCol = iceCol.add(sss.mul(sky));

  const leadGlow = colLit.mul(thickSample.g).mul(sky).mul(0.75);
  iceCol = iceCol.add(leadGlow);

  const distForward = positionLocal.z.negate();
  const farBand = smoothstep(52.0, 125.0, distForward)
    .mul(smoothstep(185.0, 275.0, distForward).oneMinus())
    .mul(mid.r.mul(0.45).add(0.55))
    .mul(thickSample.a.mul(0.45).oneMinus());
  iceCol = iceCol.add(color(ICE_PALETTE.ceilingFarBand).mul(sky).mul(farBand).mul(0.3).mul(uniforms.translucency.mul(0.5).add(0.5)));

  iceCol = iceCol.add(SKYLIGHT.aurora.mul(thinness.mul(0.75).add(0.25)).mul(mid.b.mul(0.8).add(0.4)).mul(uniforms.auroraTint).mul(2.5));

  const bubbleLight = sky.mul(thinness.mul(0.6).add(0.4)).add(0.25).mul(uniforms.bubbles).mul(interior);
  const near2 = smoothstep(25.0, 90.0, cDist).oneMinus();
  const bubbles = inc.r.add(inc.a.mul(near2).mul(0.6)).add(mid.g.mul(0.5)).add(deep ? deep.b.mul(0.35) : 0);
  iceCol = iceCol.mul(inc.g.mul(uniforms.bubbles).mul(interior).mul(0.12).oneMinus())
    .add(color(ICE_PALETTE.brinicleBright).mul(bubbles).mul(bubbleLight).mul(1.5));

  // A brinicle root fades into this color where it meets the sheet; leads stay lit
  iceCol = mix(iceCol, rootShade(cV, surf, uniforms, sky).add(leadGlow), rootHalo(xz, roots, surf));

  const fogDepth = iceFogDepth();
  const cFarEdge = smoothstep(zFar + 8, zFar + 70, positionLocal.z);
  ceilMat.colorNode = vec4(mix(waterAt(fogDepth), fogMix(knee(iceCol), cDist, fogDepth), cFarEdge).add(dither()), 1);

  const ceilingMesh = new THREE.Mesh(ceilGeo, ceilMat);
  ceilingMesh.name = 'ice-ceiling';

  const floor = createFloor({ baked, uniforms, quality, lightBuffer });

  return {
    ceilingMesh,
    floorMesh: floor.mesh,
    roots,
    // Unscaled: the drawn ceiling is this times keelScale
    ceilingAt: gridSampler(ceilGeo, segX, segZ),
    floorAt: floor.floorAt,
    dispose() {
      ceilGeo.dispose();
      ceilMat.dispose();
      floor.dispose();
    },
  };
}
