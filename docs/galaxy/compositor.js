import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';

import { main as composeFrag, uSpaceTexture, uSceneDepth, uBHDepth, uBlackHolePosition, uDistortionStrength, uBHScreenRadius, uAspect,
  uLensStrength, uLensReach, uSecondaryStrength, uEdgeMargin, uReachFloor, uEaseStart, uEaseEnd, uMuseWarp } from './tsl/frag/compose.tsl.js';

/* Multi-pass BH-lensing pipeline: scene → spaceRT, then a quad composites the Einstein-lens
   remap + chromatic aberration — pure math, no extra distortion RT. Skipped when LOD = 0. */

const PHOTON_RING_RADIUS = 6.9; /* photon ring = uRingRadius 0.23 × 30 sphere scale */

const _origin = new THREE.Vector3();
const _gate = new THREE.Vector3();
const _edge = new THREE.Vector3();
const _camUp = new THREE.Vector3();
const _camFwd = new THREE.Vector3();

export async function createCompositor(renderer) {
  const orthoCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  orthoCamera.position.z = 1;
  const composeScene = new THREE.Scene();

  /* Render target — created lazily on first LOD > 0 */
  let spaceRT = null;
  let rtsReady = false;

  const composeMat = new MeshBasicNodeMaterial();
  composeMat.fragmentNode = composeFrag();
  composeMat.depthWrite = false;
  composeMat.depthTest = false;

  uBlackHolePosition.value.set(0.5, 0.5);
  uDistortionStrength.value = 0.0;

  /* Live lens-tuning knobs, e.g. lensTweak.lensReach.value = 0.5 — see compose.tsl.js for what each does */
  if (typeof window !== 'undefined') {
    window.lensTweak = {
      lensStrength: uLensStrength, lensReach: uLensReach, secondaryStrength: uSecondaryStrength,
      edgeMargin: uEdgeMargin, reachFloor: uReachFloor, easeStart: uEaseStart, easeEnd: uEaseEnd,
      museWarp: uMuseWarp, // Muse-only smear bypass; 0-1 sane, up to ~1.5 before edge streaks
    };
  }

  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), composeMat);
  quad.frustumCulled = false;
  composeScene.add(quad);

  function makeSpaceRT(w, h) {
    /* Match the canvas path's MSAA (antialias: true → 4) so crossing the LOD threshold
       into the compositor doesn't silently drop antialiasing. */
    const rt = new THREE.RenderTarget(w, h, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      samples: 4
    });
    /* Depth readable by the compose pass for the lensing gate; setSize resizes it */
    rt.depthTexture = new THREE.DepthTexture(w, h);
    return rt;
  }

  function ensureRTs() {
    if (rtsReady) return;
    spaceRT = makeSpaceRT(renderer.domElement.width, renderer.domElement.height);
    uSceneDepth.value = spaceRT.depthTexture;

    uSpaceTexture.value = spaceRT.texture;
    rtsReady = true;
  }

  function resize() {
    if (!rtsReady) return;
    const w = renderer.domElement.width;
    const h = renderer.domElement.height;
    spaceRT.setSize(w, h);
  }

  /* lensLod: true distance-based LOD for warp strength. Cinema forces lodFactor to 1 for
     pipeline quality; the lens must not inherit that or the galaxy view warps full-tilt. */
  function render(scene, camera, bhScreenPos, lodFactor, markerScene, lensLod) {
    ensureRTs();

    /* facing: cosine of the angle between the view and the hole. Side-on, the hole's projection runs
       off to infinity, and behind the camera it wraps back on-screen, so the lens fades out first. */
    _camFwd.setFromMatrixColumn(camera.matrixWorld, 2).negate();
    const facing = -_camFwd.dot(camera.position) / Math.max(camera.position.length(), 1e-6);
    const sideOn = Math.abs(facing) < 0.02;
    const fade = THREE.MathUtils.smoothstep(facing, 0.02, 0.12);
    uDistortionStrength.value = (lensLod ?? lodFactor) * fade;
    if (sideOn) uBlackHolePosition.value.set(0.5, 0.5);
    else uBlackHolePosition.value.copy(bhScreenPos);

    /* Project the photon-ring radius to a screen-space (y-UV) radius so the lensing hugs the photon
       ring (not the disk's outer rim) and scales with distance. Clamped for the inside (Muse) case. */
    _camUp.setFromMatrixColumn(camera.matrixWorld, 1);
    _origin.set(0, 0, 0).project(camera);
    _edge.copy(_camUp).multiplyScalar(PHOTON_RING_RADIUS).project(camera);
    uBHScreenRadius.value = sideOn ? 0.02
      : Math.min(2.0, Math.max(0.02, Math.abs(_edge.y - _origin.y) * 0.5));
    uAspect.value = renderer.domElement.width / renderer.domElement.height;

    /* Gate one photon-ring radius IN FRONT of the hole: the depth occluder writes the center's
       exact depth, so gating there is an equality test that strobes as the camera moves. */
    _gate.copy(camera.position).setLength(PHOTON_RING_RADIUS).project(camera);
    uBHDepth.value = fade === 0 ? 2 // Past the far plane: lens nothing
      : camera.position.lengthSq() < 64 ? 0 // Inside the core: lens everything
      : Math.min(1, Math.max(0, _gate.z));

    /* Pass 1: entire galaxy scene → spaceRT */
    renderer.setRenderTarget(spaceRT);
    renderer.clear();
    renderer.render(scene, camera);

    /* Pass 1b: markers into same RT so they get UV-distorted by the BH.
       Depth is NOT cleared — asteroid depth occludes markers behind them */
    if (markerScene) {
      renderer.render(markerScene, camera);
    }

    /* Pass 2: composition quad → screen. Clear via autoClear, never a standalone
       renderer.clear(): setRenderTarget(null) defers its bindFramebuffer, so on the WebGL2
       backend a bare clear lands on spaceRT and erases the pass we just rendered. */
    renderer.setRenderTarget(null);
    renderer.autoClear = true;
    renderer.render(composeScene, orthoCamera);
    renderer.autoClear = false;
  }

  return {
    render, resize, composeMat, setMuseWarp: (v) => { uMuseWarp.value = v; },
    /* 1×1 twin of spaceRT for shader warm-up; pipelines key on formats and samples, not size */
    makeWarmTarget: () => makeSpaceRT(1, 1)
  };
}
