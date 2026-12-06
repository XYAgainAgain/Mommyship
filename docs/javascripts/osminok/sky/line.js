import * as THREE from 'three/webgpu';
import { Fn, vec3, vec4, ivec2, uniform, renderGroup, screenUV, textureLoad, floor, clamp, mix, float } from 'three/tsl';
import { uTextDist } from '../core/index.js';
import { textX, compileQuad } from './common.js';

const SPAN = 512; // m of height the 16-bit packing covers, centered on 0 m: past the tallest rogue at Hs 90
const MAX_WIDTH = 4096;

/* The cut solved once per screen column a frame, so masked materials read two texels and skip the per-pixel
   Gerstner solve. RGBA8 renders on every backend: height in R and G (16 bits), dx/dx0 ÷ 2 in B. */
export function createLine(waves) {
  const target = new THREE.RenderTarget(1, 1, { type: THREE.UnsignedByteType, depthBuffer: false });
  const pxSize = new THREE.Vector2();
  target.texture.minFilter = target.texture.magFilter = THREE.NearestFilter;
  target.texture.generateMipmaps = false;
  const width = uniform(1).setGroup(renderGroup);
  const material = new THREE.MeshBasicNodeMaterial();
  material.colorNode = Fn(() => {
    const cut = waves.cutWave(textX(), uTextDist.negate());
    const v = clamp(cut.x.div(SPAN).add(0.5), 0, 1).mul(65535);
    const hi = floor(v.div(256));
    return vec4(hi.div(255), floor(v.sub(hi.mul(256))).div(255), clamp(cut.y.mul(0.5), 0, 1), 1);
  })();
  const quad = new THREE.QuadMesh(material);

  const decode = (t) => vec3(t.r.mul(255 * 256).add(t.g.mul(255)).div(65535).sub(0.5).mul(SPAN), t.b.mul(2), 0);
  /* (height m, dx/dx0, 0) of the cut under this pixel's column */
  const at = () => {
    const f = clamp(screenUV.x.mul(width).sub(0.5), float(0), width.sub(1));
    const i0 = floor(f);
    const i1 = i0.add(1).min(width.sub(1));
    const a = decode(textureLoad(target.texture, ivec2(i0, 0)));
    const b = decode(textureLoad(target.texture, ivec2(i1, 0)));
    return mix(a, b, f.sub(i0));
  };

  return {
    at,
    render(renderer) {
      const px = renderer.getDrawingBufferSize(pxSize);
      const w = Math.max(1, Math.min(MAX_WIDTH, Math.round(px.x)));
      if (target.width !== w) target.setSize(w, 1);
      width.value = w;
      const previous = renderer.getRenderTarget();
      renderer.setRenderTarget(target);
      quad.render(renderer);
      renderer.setRenderTarget(previous);
    },
    compile: (renderer) => compileQuad(renderer, quad, target),
    dispose() {
      target.dispose();
      material.dispose();
    },
  };
}
