import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { main as bakeVert } from './tsl/vert/star-bake.tsl.js';
import {
  main as bakeFrag, uSeed, uLowTemp, uHighTemp,
  uGranScale, uCellScale, uSpotAmp, uSize, uSlopeness, uEmissive,
} from './tsl/frag/star-bake.tsl.js';
import { parseMK } from './star-params.js';
import { hashString } from './rng.js';

const ATLAS_SIZE = 256;

export async function bakeStarAtlas(renderer, bodies) {
  const starIds = Object.keys(bodies).filter(id => bodies[id].type === 'star');
  if (starIds.length === 0) return { atlas: null, layerMap: new Map() };

  const bakeMat = new MeshBasicNodeMaterial();
  bakeMat.positionNode = bakeVert();
  bakeMat.fragmentNode = bakeFrag();
  bakeMat.depthTest = false;
  bakeMat.depthWrite = false;

  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), bakeMat);
  const bakeScene = new THREE.Scene();
  bakeScene.add(quad);
  const bakeCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  const rtOptions = {
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
    type: THREE.HalfFloatType,
    generateMipmaps: true,
    mipmapsAutoUpdate: false,
  };
  const arrayRT = new THREE.WebGLArrayRenderTarget(ATLAS_SIZE, ATLAS_SIZE, starIds.length, rtOptions);

  const layerMap = new Map();
  const prevRT = renderer.getRenderTarget();

  try {
    for (let i = 0; i < starIds.length; i++) {
      const id = starIds[i];
      const body = bodies[id];
      const params = parseMK(body.spectralClass, body.visual?.size);
      const seed = hashString(id);

      layerMap.set(id, i);

      uSeed.value = seed;
      uLowTemp.value = params.lowTemp;
      uHighTemp.value = params.highTemp;
      uGranScale.value = params.granScale;
      uCellScale.value = params.cellScale;
      uSpotAmp.value = params.spotAmp;
      uSlopeness.value = params.slopeness;
      uEmissive.value = params.emissive;
      uSize.value = params.radius;

      renderer.setRenderTarget(arrayRT, i);
      try { renderer.render(bakeScene, bakeCam); }
      catch (e) { if (i === 0) console.error('Star bake render failed:', e.message); }

      if (i % 8 === 7) {
        renderer.setRenderTarget(prevRT);
        await new Promise(r => setTimeout(r, 0));
      }
    }
  } finally {
    renderer.setRenderTarget(prevRT);
    quad.geometry.dispose();
    bakeMat.dispose();
  }

  try { renderer.backend.generateMipmaps(arrayRT.texture); }
  catch (e) { console.warn('Star atlas mip generation failed:', e); }

  return { atlas: arrayRT.texture, layerMap };
}
