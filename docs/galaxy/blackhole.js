import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { Fn, If, Discard, uniform, float, vec4 } from 'three/tsl';

import { main as bhVolFrag, ignPixel, uLocalCam as volLocalCam, uTime as volTime, uOpacity as volOpacity, uNoiseTexture as volNoiseTex, uStepSize as volStepSize, uMaxSteps as volMaxSteps, uCrossFade, uOccluderRadius, uOccluderNormal } from './tsl/frag/blackhole-volumetric.tsl.js';
import { main as bhFarFrag, uSinElev } from './tsl/frag/blackhole-far.tsl.js';

const DISC_OUTER_RADIUS = 30;
const OCCLUDER_RADIUS = 6.9;

/* Dithered, since discarded pixels skip the depth write too: occlusion melts away instead of popping */
const uOccFade = uniform(float(1));
const occFragNode = /*@__PURE__*/ Fn(() => {
  /* Not >=: float32 fract() can round to 1.0, which punches pinholes in the opaque occluder */
  If(ignPixel().greaterThan(uOccFade), () => { Discard(); });
  return vec4(0, 0, 0, 1);
});

/* Step size at BH_VOL_MAX_STEPS */
const BH_VOL_BASE_STEP = 0.0095;
const BH_VOL_MAX_STEPS = 128;
const BH_VOL_MIN_STEPS = 48;

function lodSmoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export async function createBlackHole(scene, renderer) {
  const group = new THREE.Group();

  /* Sized to the photon ring, which hides its edge */
  const occluderGeo = new THREE.CircleGeometry(OCCLUDER_RADIUS, 48);
  const occluderMat = new MeshBasicNodeMaterial();
  occluderMat.fragmentNode = occFragNode();
  occluderMat.depthWrite = true;
  occluderMat.depthTest = true;
  const occluder = new THREE.Mesh(occluderGeo, occluderMat);
  occluder.renderOrder = 1;
  group.add(occluder);

  const volNoise = await new THREE.TextureLoader().loadAsync('galaxy/textures/noise_deep.png');
  volNoise.wrapS = volNoise.wrapT = THREE.RepeatWrapping;
  volNoise.colorSpace = THREE.NoColorSpace;
  volNoiseTex.value = volNoise;

  /* Normal blending, so dark lanes occlude the core */
  const farMat = new MeshBasicNodeMaterial();
  farMat.fragmentNode = bhFarFrag();
  farMat.transparent = true;
  farMat.depthWrite = false;
  farMat.depthTest = true;
  const farQuad = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), farMat);
  farQuad.scale.setScalar(DISC_OUTER_RADIUS * 2);
  farQuad.renderOrder = 1.5;
  farQuad.frustumCulled = false;
  group.add(farQuad);

  const volGeo = new THREE.SphereGeometry(1, 64, 64);
  function createVolMesh(inside) {
    const mat = new MeshBasicNodeMaterial();
    mat.fragmentNode = bhVolFrag(inside);
    mat.side = inside ? THREE.BackSide : THREE.FrontSide;
    mat.transparent = true;
    mat.depthWrite = false;
    // Nearer ships occlude the disk
    mat.depthTest = true;
    const mesh = new THREE.Mesh(volGeo, mat);
    mesh.scale.setScalar(DISC_OUTER_RADIUS);
    mesh.renderOrder = 2;
    mesh.frustumCulled = false;
    group.add(mesh);
    return mesh;
  }
  const outerMesh = createVolMesh(false), innerMesh = createVolMesh(true);

  const _volCam = new THREE.Vector3(), _normal = new THREE.Vector3();

  scene.add(group);

  function update(elapsed, lodFactor, camera) {
    /* A flat disc needs R/√(1 − (R/d)²) to cover the sphere's silhouette up close */
    occluder.quaternion.copy(camera.quaternion);
    const n = _normal.set(0, 0, 1).applyQuaternion(camera.quaternion);
    uOccluderNormal.value.set(n.x, -n.z, n.y);
    const occDist = camera.position.length();
    const occRatio = Math.min(OCCLUDER_RADIUS / Math.max(occDist, 1e-3), 0.94);
    occluder.scale.setScalar(1 / Math.sqrt(1 - occRatio * occRatio));
    uOccluderRadius.value = OCCLUDER_RADIUS / DISC_OUTER_RADIUS * occluder.scale.x;

    /* The band sits far out, since the lens magnifies close-in dither into spokes */
    let xf = lodSmoothstep(0.1, 0.35, lodFactor);
    /* Exact outside the band, so a hidden mesh strands no discarded pixels */
    xf = xf > 0.999 ? 1 : xf < 0.001 ? 0 : xf;
    uCrossFade.value = xf;
    farQuad.quaternion.copy(camera.quaternion);
    uSinElev.value = camera.position.y / Math.max(occDist, 1e-3);
    farQuad.visible = xf < 1;

    volTime.value = elapsed;
    outerMesh.updateMatrixWorld();
    _volCam.copy(camera.position);
    outerMesh.worldToLocal(_volCam);
    volLocalCam.value.copy(_volCam);
    /* The dense center floods the screen from inside the core (Muse) */
    const insideFade = Math.min(1, Math.max(0, (camera.position.length() - 4) / 8));
    volOpacity.value = insideFade;
    uOccFade.value = insideFade;
    occluder.visible = insideFade > 0.001;
    /* Fewer steps are longer ones, so the ray always crosses the whole sphere */
    const q = lodSmoothstep(0.2, 1.0, lodFactor);
    const steps = Math.round(BH_VOL_MIN_STEPS + (BH_VOL_MAX_STEPS - BH_VOL_MIN_STEPS) * q);
    volMaxSteps.value = steps;
    volStepSize.value = BH_VOL_BASE_STEP * (BH_VOL_MAX_STEPS / steps);
    const drawn = xf > 0 && insideFade > 0.001;
    /* Early, before the near plane cuts into the sphere */
    const inside = occDist < DISC_OUTER_RADIUS + 0.2;
    outerMesh.visible = drawn && !inside;
    innerMesh.visible = drawn && inside;

    return { lodFactor };
  }

  function resize() {}

  return { group, update, resize };
}
