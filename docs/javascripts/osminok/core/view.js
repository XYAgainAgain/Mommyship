import * as THREE from 'three/webgpu';
import { uniform, renderGroup } from 'three/tsl';

/* Meters everywhere: y = −depth, and the camera sits at x = 0 looking down −z with no rotation.
   The text plane, uTextDist m away, shows PX_PER_M CSS px per meter, so it scrolls with the page. */
export const PX_PER_M = 10;
export const uTextDist = uniform(80).setGroup(renderGroup);
export const uCamDepth = uniform(0).setGroup(renderGroup); // m below the surface at the screen's center row
export const uViewM = uniform(90).setGroup(renderGroup); // m spanned top to bottom on the text plane
export const uAspect = uniform(1).setGroup(renderGroup);
export const uTanHalf = uniform(0.5).setGroup(renderGroup); // tan of half the vertical field of view

export const createCamera = () => new THREE.PerspectiveCamera(50, 1, 0.25, 4000);

/* The field of view follows the viewport height, so the text plane always holds PX_PER_M px per meter */
export function fitCamera(camera, cssWidth, cssHeight, depthAtCenter) {
  if (!(cssWidth > 0 && cssHeight > 0)) return;
  const viewM = cssHeight / PX_PER_M;
  const tanHalf = viewM / (2 * uTextDist.value);
  const fov = (360 / Math.PI) * Math.atan(tanHalf);
  const aspect = cssWidth / cssHeight;
  if (camera.fov !== fov || camera.aspect !== aspect) {
    camera.fov = fov;
    camera.aspect = aspect;
    camera.updateProjectionMatrix();
  }
  camera.position.set(0, -depthAtCenter, 0);
  uCamDepth.value = depthAtCenter;
  uViewM.value = viewM;
  uAspect.value = aspect;
  uTanHalf.value = tanHalf;
}
