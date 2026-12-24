import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';

import { main as composeFrag, plain as plainFrag, uSpaceTexture, uSceneDepth, uBHDepth, uBlackHolePosition, uDistortionStrength, uBHScreenRadius, uAspect,
  uLensStrength, uLensReach, uSecondaryStrength, uReachFloor, uEaseStart, uEaseEnd, uMuseWarp } from './tsl/frag/compose.tsl.js';

/* Firefox can show a canvas after its first draw, so each frame reaches it in one */

const PHOTON_RING_RADIUS = 6.9; /* uRingRadius 0.23 × sphere scale 30 */

const _origin = new THREE.Vector3();
const _gate = new THREE.Vector3();
const _edge = new THREE.Vector3();
const _camUp = new THREE.Vector3();
const _camFwd = new THREE.Vector3();

export async function createCompositor(renderer) {
  const orthoCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  orthoCamera.position.z = 1;
  const composeScene = new THREE.Scene();

  const target = new THREE.RenderTarget(renderer.domElement.width, renderer.domElement.height, { samples: 4 });
  target.texture.colorSpace = renderer.outputColorSpace;
  /* Lets the lens spare whatever is in front of the hole */
  target.depthTexture = new THREE.DepthTexture(target.width, target.height);
  /* Keeps r188's WebGL2 backend off WEBGL_multisampled_render_to_texture, which can't take a depth texture */
  target._autoAllocateDepthBuffer = false;
  uSpaceTexture.value = target.texture;
  uSceneDepth.value = target.depthTexture;

  const quadMaterial = (frag) => {
    const mat = new MeshBasicNodeMaterial();
    mat.fragmentNode = frag();
    mat.depthWrite = mat.depthTest = false;
    return mat;
  };
  const lensMat = quadMaterial(composeFrag), plainMat = quadMaterial(plainFrag);

  uBlackHolePosition.value.set(0.5, 0.5);
  uDistortionStrength.value = 0.0;

  /* From the console: lensTweak.lensReach.value = 0.5 */
  const tweak = window.lensTweak = {
    lensStrength: uLensStrength, lensReach: uLensReach, secondaryStrength: uSecondaryStrength,
    reachFloor: uReachFloor, easeStart: uEaseStart, easeEnd: uEaseEnd,
    start: 150, full: 80, // World units from the hole
    museWarp: uMuseWarp, // 0–1; the edges streak past 1.5
  };

  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), plainMat);
  quad.frustumCulled = false;
  composeScene.add(quad);

  function resize() {
    target.setSize(renderer.domElement.width, renderer.domElement.height);
  }

  /* 0–1 */
  function lensStrength(camera, bhScreenPos) {
    const dist = camera.position.length();
    const near = 1 - THREE.MathUtils.smoothstep(dist, tweak.full, tweak.start);
    if (near === 0) return 0;
    /* Side-on, the hole projects to infinity, and behind the camera it wraps back on-screen */
    _camFwd.setFromMatrixColumn(camera.matrixWorld, 2).negate();
    const facing = -_camFwd.dot(camera.position) / Math.max(dist, 1e-6);
    const fade = THREE.MathUtils.smoothstep(facing, 0.02, 0.12);
    if (fade === 0) return 0;
    /* 1 at the screen's edge */
    const offCenter = 2 * Math.max(Math.abs(bhScreenPos.x - 0.5), Math.abs(bhScreenPos.y - 0.5));
    const onScreen = 1 - THREE.MathUtils.smoothstep(offCenter, 1, 1.42);
    const gripped = 1 - THREE.MathUtils.smoothstep(dist, 42, 69);
    return near * fade * Math.max(onScreen, gripped);
  }

  function aimLens(camera, bhScreenPos, strength) {
    uDistortionStrength.value = strength;
    uBlackHolePosition.value.copy(bhScreenPos);

    /* The radius is in screen heights, clamped for a camera inside the hole (Muse) */
    _camUp.setFromMatrixColumn(camera.matrixWorld, 1);
    _origin.set(0, 0, 0).project(camera);
    _edge.copy(_camUp).multiplyScalar(PHOTON_RING_RADIUS).project(camera);
    uBHScreenRadius.value = Math.min(2.0, Math.max(0.02, Math.abs(_edge.y - _origin.y) * 0.5));
    uAspect.value = renderer.domElement.width / renderer.domElement.height;

    /* Gated in front of the hole: the occluder writes the center's exact depth, so a gate there strobes */
    _gate.copy(camera.position).setLength(PHOTON_RING_RADIUS).project(camera);
    /* WebGL projects depth to −1 to 1 but stores 0–1 */
    const z = renderer.coordinateSystem === THREE.WebGLCoordinateSystem ? _gate.z * 0.5 + 0.5 : _gate.z;
    uBHDepth.value = camera.position.lengthSq() < 64 ? 0 // Inside the core: lens everything
      : Math.min(1, Math.max(0, z));
  }

  function render(scene, camera, bhScreenPos, markerScene, strength) {
    if (strength > 0) aimLens(camera, bhScreenPos, strength);
    quad.material = strength > 0 ? lensMat : plainMat;

    /* Not renderer.clear(): on WebGL2 setRenderTarget() binds late, so a bare clear can hit the previous target */
    renderer.setRenderTarget(target);
    renderer.autoClear = true;
    renderer.render(scene, camera);
    /* The markers keep the scene's depth, so asteroids occlude them */
    renderer.autoClear = false;
    renderer.render(markerScene, camera);

    renderer.setRenderTarget(null);
    renderer.autoClear = true;
    renderer.render(composeScene, orthoCamera);
    renderer.autoClear = false;
  }

  return { target, render, resize, lensStrength, setMuseWarp: (v) => { uMuseWarp.value = v; } };
}
