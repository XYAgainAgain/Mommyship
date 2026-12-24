import * as THREE from 'three/webgpu';

/* Any other output color space or tone mapping makes Three.js add a full-screen copy pass */
export async function createRenderer({ canvas, forceWebGL = false, antialias = false } = {}) {
  const renderer = new THREE.WebGPURenderer({
    canvas, antialias, alpha: false, forceWebGL, powerPreference: 'high-performance',
  });
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  await renderer.init();
  return renderer;
}

export const backendOf = (renderer) => (renderer.backend?.isWebGPUBackend ? 'WebGPU' : 'WebGL2');

/* The exact on-screen color, with no sRGB conversion */
export const swatch = (hex) => new THREE.Color().setHex(hex, THREE.LinearSRGBColorSpace);
