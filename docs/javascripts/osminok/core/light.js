import * as THREE from 'three/webgpu';
import { texture, screenUV, uniform, renderGroup } from 'three/tsl';

const hasVisible = (o) => o.visible && (o.isMesh || o.children.some(hasVisible));

/* Glows draw into target (glowAt), caustics into causticTarget (causticAt), so murk and backdrop skip
   caustics while snow, bubbles, and critters read lightAt() for both. `div` is the resolution divisor. */
export function createLightBuffer({ div = 4 } = {}) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x000000);
  const causticScene = new THREE.Scene();
  causticScene.background = new THREE.Color(0x000000);
  const target = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
  const causticTarget = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
  const gain = uniform(1);
  const causticOn = uniform(0).setGroup(renderGroup);
  let checked = false;
  let causticCleared = false;
  const glowAt = (uvNode = screenUV) => texture(target.texture, uvNode).rgb.mul(gain);
  const causticAt = (uvNode = screenUV) => texture(causticTarget.texture, uvNode).rgb.mul(causticOn).mul(gain);
  return {
    scene,
    causticScene,
    target,
    causticTarget,
    gain,
    div,
    glowAt,
    causticAt,
    lightAt: (uvNode = screenUV) => glowAt(uvNode).add(causticAt(uvNode)),
    hasVisible: () => scene.children.some(hasVisible) || causticScene.children.some(hasVisible),
    resize(pixelWidth, pixelHeight) {
      const w = Math.max(1, Math.round(pixelWidth / this.div));
      const h = Math.max(1, Math.round(pixelHeight / this.div));
      target.setSize(w, h);
      causticTarget.setSize(w, h);
      causticCleared = false;
    },
    // Before any compile, draw, or sampling: switching type later reallocates both targets
    prepare(renderer) {
      if (checked) return;
      checked = true;
      // three r184's WebGL2 path asks only for EXT_color_buffer_float before rendering to half float
      if (!renderer.backend.isWebGPUBackend && !renderer.backend.gl?.getExtension('EXT_color_buffer_float')) {
        for (const t of [target, causticTarget]) {
          t.texture.type = THREE.UnsignedByteType;
          t.dispose();
          t.texture.dispose();
        }
        causticCleared = false;
      }
    },
    render(renderer, camera) {
      this.prepare(renderer);
      const previous = renderer.getRenderTarget();
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      const cOn = causticScene.children.some(hasVisible);
      if (cOn) {
        renderer.setRenderTarget(causticTarget);
        renderer.render(causticScene, camera);
        causticCleared = false;
        causticOn.value = 1;
      } else if (!causticCleared) {
        renderer.setRenderTarget(causticTarget);
        renderer.render(causticScene, camera);
        causticCleared = true;
        causticOn.value = 0;
      } else {
        causticOn.value = 0;
      }
      renderer.setRenderTarget(previous);
    },
    // r184 frees the texture with the target only once render() ran; sampling alone registers it separately
    dispose() {
      target.dispose();
      target.texture.dispose();
      causticTarget.dispose();
      causticTarget.texture.dispose();
    },
  };
}
