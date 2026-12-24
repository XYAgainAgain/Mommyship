import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { main as bakeVert } from './tsl/vert/planet-bake.tsl.js';
import {
  createPlanetBakeFrag, uSeed, uSlopeness, uOceanLevel,
  uTemperature, uCraterDensity, uSpecular, uBaseColor1, uBaseColor2,
  uBaseColor3, uAtmoIntensity, uAtmoTint, uBandCount, uWarpStrength,
  uStormSize, uCrackScale, uSubsurfaceColor, uEmissiveIntensity,
  uEmissiveColor, uBulbosity, uCrystalMetric, uMoistureOffset, uBiomeCount,
  uTerrainType, uCrackPattern, uLand, uRange, uGround, uClimate, uRiverMap,
} from './tsl/frag/planet-bake.tsl.js';
import { parsePlanetType, findParentStar } from './planet-params.js';
import { isBaked, NO_RIVERS, setTerrainUniforms } from './terrain.js';

const ATLAS_SIZE = 256;
/* RGBA texels per body */
export const PARAM_TEXELS = 8;

const _color = new THREE.Color();
const bakeGeo = new THREE.PlaneGeometry(2, 2);
const bakeCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

/* Not vertex attributes: planetMarkers binds 7 of WebGPU's 8 buffers */
export function buildParamTexture(planetIds, paramsCache) {
  const rows = planetIds.length;
  const data = new Float32Array(PARAM_TEXELS * 4 * rows);
  const c = _color;
  for (let i = 0; i < rows; i++) {
    const p = paramsCache.get(planetIds[i]);
    if (!p) continue;
    const o = i * PARAM_TEXELS * 4;
    data[o]      = p.seed;
    data[o + 1]  = p.mode;
    data[o + 2]  = p.slopeness;
    data[o + 3]  = p.oceanLevel;
    data[o + 4]  = p.temperature;
    data[o + 5]  = p.craterDensity;
    data[o + 6]  = p.moistureOffset ?? 0.0;
    data[o + 7]  = p.biomeCount ?? 0.5;
    c.set(p.baseColor1);       data[o + 8]  = c.r; data[o + 9]  = c.g; data[o + 10] = c.b;
    data[o + 11] = p.warpStrength;
    c.set(p.baseColor2);       data[o + 12] = c.r; data[o + 13] = c.g; data[o + 14] = c.b;
    data[o + 15] = p.stormSize;
    c.set(p.baseColor3);       data[o + 16] = c.r; data[o + 17] = c.g; data[o + 18] = c.b;
    data[o + 19] = p.bandCount;
    c.set(p.subsurfaceColor);  data[o + 20] = c.r; data[o + 21] = c.g; data[o + 22] = c.b;
    data[o + 23] = p.crackScale;
    c.set(p.emissiveColor);    data[o + 24] = c.r; data[o + 25] = c.g; data[o + 26] = c.b;
    data[o + 27] = p.emissiveIntensity;
    data[o + 28] = p.bulbosity;
    data[o + 29] = p.crystalMetric ?? 0;
    data[o + 30] = p.terrainType ?? 1;
    data[o + 31] = p.crackPattern ?? 0;
  }
  const tex = new THREE.DataTexture(data, PARAM_TEXELS, rows, THREE.RGBAFormat, THREE.FloatType);
  /* WebGPU can't filter float32 */
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

function makeBakeQuad(mode) {
  const mat = new MeshBasicNodeMaterial();
  mat.positionNode = bakeVert();
  mat.fragmentNode = createPlanetBakeFrag(mode)();
  mat.depthTest = false;
  mat.depthWrite = false;
  return new THREE.Mesh(bakeGeo, mat);
}

function setBakeUniforms(params) {
  uSeed.value              = params.seed;
  uSlopeness.value         = params.slopeness;
  uOceanLevel.value        = params.oceanLevel;
  uTemperature.value       = params.temperature;
  uCraterDensity.value     = params.craterDensity;
  uSpecular.value          = params.specular;
  _color.set(params.baseColor1);
  uBaseColor1.value.set(_color.r, _color.g, _color.b);
  _color.set(params.baseColor2);
  uBaseColor2.value.set(_color.r, _color.g, _color.b);
  _color.set(params.baseColor3);
  uBaseColor3.value.set(_color.r, _color.g, _color.b);
  uAtmoIntensity.value     = params.atmosphereIntensity;
  _color.set(params.atmosphereTint);
  uAtmoTint.value.set(_color.r, _color.g, _color.b);
  uBandCount.value         = params.bandCount;
  uWarpStrength.value      = params.warpStrength;
  uStormSize.value         = params.stormSize;
  uCrackScale.value        = params.crackScale;
  _color.set(params.subsurfaceColor);
  uSubsurfaceColor.value.set(_color.r, _color.g, _color.b);
  uEmissiveIntensity.value = params.emissiveIntensity;
  _color.set(params.emissiveColor);
  uEmissiveColor.value.set(_color.r, _color.g, _color.b);
  uBulbosity.value         = params.bulbosity;
  uCrystalMetric.value     = params.crystalMetric ?? 0;
  uMoistureOffset.value    = params.moistureOffset ?? 0.0;
  uBiomeCount.value        = params.biomeCount ?? 0.5;
  uTerrainType.value       = params.terrainType ?? 1;
  uCrackPattern.value      = params.crackPattern ?? 0;
  setTerrainUniforms(params, uSeed, uLand, uRange, uGround, uClimate, uRiverMap);
}

function buildMips(renderer, texture, layers) {
  try {
    /* All layers at once stall Firefox for half a second */
    if (layers) renderer.backend.get(texture).mipmapLayers = new Set(layers);
    renderer.backend.generateMipmaps(texture);
  }
  catch (e) { console.warn('Planet atlas mip generation failed:', e); }
}

export async function bakePlanetAtlas(renderer, bodies) {
  const planetIds = Object.keys(bodies).filter(id => {
    const t = bodies[id].type;
    return t === 'planet' || t === 'moon';
  });
  if (planetIds.length === 0) return { atlas: null, layerMap: new Map() };

  const bakeScene = new THREE.Scene();
  /* One quad per mode, so their smaller shaders compile in parallel */
  const quads = new Map();

  const rtOptions = {
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
    type: THREE.HalfFloatType,
    generateMipmaps: true,
    /* On, each body's render rebuilds every layer's mips; buildMips() does it once */
    mipmapsAutoUpdate: false,
  };
  const arrayRT = new THREE.WebGLArrayRenderTarget(ATLAS_SIZE, ATLAS_SIZE, planetIds.length, rtOptions);
  arrayRT.texture.wrapS = THREE.RepeatWrapping;

  const layerMap = new Map();
  const churnMap = new Map();
  const paramsCache = new Map();
  const prevRT = renderer.getRenderTarget();

  const modes = [];
  planetIds.forEach((id, i) => {
    const params = parsePlanetType(bodies[id], id, findParentStar(id, bodies), bodies);
    layerMap.set(id, i);
    churnMap.set(id, params.churn || 0);
    paramsCache.set(id, params);
    const mode = modes[i] = params.mode;
    if (!quads.has(mode)) {
      quads.set(mode, makeBakeQuad(mode));
      bakeScene.add(quads.get(mode));
    }
  });

  try {
    renderer.setRenderTarget(arrayRT, 0);
    const compiled = renderer.compileAsync(bakeScene, bakeCam);
    renderer.setRenderTarget(prevRT);
    await compiled;

    for (let i = 0; i < planetIds.length; i++) {
      for (const [mode, quad] of quads) quad.visible = mode === modes[i];

      setBakeUniforms(paramsCache.get(planetIds[i]));

      renderer.setRenderTarget(arrayRT, i);
      renderer.render(bakeScene, bakeCam);

      if (i % 8 === 7) {
        renderer.setRenderTarget(prevRT);
        await new Promise(r => setTimeout(r, 0));
      }
    }
  } finally {
    renderer.setRenderTarget(prevRT);
    /* Kept built, since a river map or a slider redraws a layer later */
    for (const [mode, quad] of quads) if (isBaked(mode)) keepLayerScene(mode, quad); else quad.material.dispose();
  }

  buildMips(renderer, arrayRT.texture);

  return { atlas: arrayRT.texture, target: arrayRT, layerMap, churnMap, paramsCache };
}

const layerScenes = new Map();

function keepLayerScene(mode, quad) {
  layerScenes.get(mode)?.children[0].material.dispose();
  const scene = new THREE.Scene();
  quad.visible = true;
  scene.add(quad);
  layerScenes.set(mode, scene);
  return scene;
}

const layerScene = (mode) => layerScenes.get(mode) ?? keepLayerScene(mode, makeBakeQuad(mode));

/* Compiles ahead of rebakePlanetLayers() */
export async function warmPlanetLayer(renderer, target, mode) {
  const prevRT = renderer.getRenderTarget();
  renderer.setRenderTarget(target, 0);
  const compiled = renderer.compileAsync(layerScene(mode), bakeCam);
  renderer.setRenderTarget(prevRT);
  await compiled;
}

/* worlds is a list of [ layer, params ] */
export function rebakePlanetLayers(renderer, target, worlds) {
  const prevRT = renderer.getRenderTarget();
  try {
    for (const [layer, params] of worlds) {
      setBakeUniforms(params);
      renderer.setRenderTarget(target, layer);
      renderer.render(layerScene(params.mode), bakeCam);
    }
  } finally {
    renderer.setRenderTarget(prevRT);
    uRiverMap.value = NO_RIVERS;
  }
  if (worlds.length) buildMips(renderer, target.texture, worlds.map(([layer]) => layer));
}
