import * as THREE from 'three/webgpu';

/* Every Osminok page and lab builds its renderer here, so colors tuned in a lab match the engine.
   Output is display space: any other color space or tone mapping makes three add a full-screen copy pass. */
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

/* A swatch exactly as it appears on screen, with no sRGB conversion (see createRenderer) */
export const swatch = (hex) => new THREE.Color().setHex(hex, THREE.LinearSRGBColorSpace);
