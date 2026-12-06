import * as THREE from 'three/webgpu';
import { texture, screenUV, uniform } from 'three/tsl';

/* Every glow also draws big and soft into this low-res buffer, and snow, bodies, and walls read it as light.
   Render it before the main scene each frame; `div` is the size divisor (4 = quarter resolution). */
export function createLightBuffer({ div = 4 } = {}) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x000000);
  const target = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
  const gain = uniform(1);
  let checked = false;
  return {
    scene,
    target,
    gain,
    div,
    lightAt: (uvNode = screenUV) => texture(target.texture, uvNode).rgb.mul(gain),
    resize(pixelWidth, pixelHeight) {
      target.setSize(Math.max(1, Math.round(pixelWidth / this.div)), Math.max(1, Math.round(pixelHeight / this.div)));
    },
    render(renderer, camera) {
      // three r184's WebGL2 path asks only for EXT_color_buffer_float before rendering to half float
      if (!checked) {
        checked = true;
        if (!renderer.backend.isWebGPUBackend && !renderer.backend.gl?.getExtension('EXT_color_buffer_float')) {
          target.texture.type = THREE.UnsignedByteType;
          target.dispose();
        }
      }
      const previous = renderer.getRenderTarget();
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      renderer.setRenderTarget(previous);
    },
    // r184 frees the texture with the target only once render() ran; sampling alone registers it separately
    dispose() {
      target.dispose();
      target.texture.dispose();
    },
  };
}
