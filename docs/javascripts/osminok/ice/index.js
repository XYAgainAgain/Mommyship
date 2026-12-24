import * as THREE from 'three/webgpu';
import { uniform } from 'three/tsl';
import { WATER } from '../core/index.js';
import { ICE_DEFAULTS, ICE_HEX, ICE_PALETTE, applyIceWater, uIceFloor, iceFogDepth } from './palette.js';
import { bakeIceTextures, generateLeads, traceDownhillPath } from './bake.js';
import { createCeilingAndFloor } from './ceiling.js';
import { createLightShafts } from './shafts.js';
import { createBrinicleSystem } from './brinicle.js';
import { createPlatelets } from './platelets.js';
import { createSnow } from './snow.js';
import { createPockets } from './pockets.js';

export { ICE_DEFAULTS, ICE_HEX, ICE_PALETTE, applyIceWater, generateLeads, traceDownhillPath, iceFogDepth };

// `owner` last set WATER and uIceFloor; restoreWater and floor predate every instance
let waterHold = null;

/* One instance at a time: each sets WATER and uIceFloor. `ready` resolves false if disposed first. */
export function createIce({
  seed = ICE_DEFAULTS.seed,
  quality = 'desktop',
  floorDepth = ICE_DEFAULTS.floorDepth,
  lightBuffer = null,
  viewSpread = ICE_DEFAULTS.viewSpread,
} = {}) {
  const timings = { start: performance.now() };
  const bakeSize = quality === 'phone' ? 256 : 512;
  const leads = generateLeads(seed);
  const baked = bakeIceTextures({ seed, size: bakeSize, leads, floorDepth });
  timings.terrain = performance.now();

  const uniforms = {
    growthSpeed: uniform(1.0),
    readingSpeed: uniform(1.0), // multiplies growthSpeed; 0 pauses growth
    meanderAmount: uniform(1.0),
    twistAmount: uniform(1.0),
    fringeSize: uniform(1.0),
    riverWidth: uniform(1.0), // capped at riverWidthMax
    riverLength: uniform(1.0),
    plumeShimmer: uniform(0.017), // screen UV
    plumeSpeed: uniform(0.95),
    plumeWispAlpha: uniform(0.18),
    coreDarkness: uniform(0.18),
    brinicleGlow: uniform(1.5),
    pipeLight: uniform(1.0),
    variation: uniform(1.0), // gain on each brinicle's seeded jitter; 0 makes them follow the knobs exactly

    parallaxDepth: uniform(1.25), // 1.25 puts the interior layers at their true depths
    iceAbsorption: uniform(1.25),
    translucency: uniform(1.25),
    crackBrightness: uniform(0.35),
    bubbles: uniform(1.0),
    gasPockets: uniform(1.0),
    keelScale: uniform(1.15), // mirrored by KEEL in pockets.js
    auroraTint: uniform(0.12),

    shaftIntensity: uniform(2.5),
    causticIntensity: uniform(1.10),
    hazeScale: uniform(2.0),
    plateletBrightness: uniform(1.0),
    plateletSpeed: uniform(0.28), // m/s upward
    glintStrength: uniform(quality === 'desktop' ? 0.45 : 0.15),
  };

  const extras = {
    parallaxCrackWalls: false,
    volumetricShafts: false,
    frozenPockets: false,
    plateletGlints: quality === 'desktop',
  };

  const owner = {};
  const restoreWater = applyIceWater(uniforms.hazeScale.value);
  waterHold ??= { restoreWater, floor: uIceFloor.value };
  waterHold.owner = owner;
  uIceFloor.value = floorDepth;

  const group = new THREE.Group();
  group.name = 'osminok-ice';
  const lightGroup = new THREE.Group();
  lightGroup.name = 'osminok-ice-lights';
  group.visible = false;
  lightGroup.visible = false;

  const surfaces = createCeilingAndFloor({ baked, uniforms, quality, lightBuffer });
  group.add(surfaces.ceilingMesh);
  group.add(surfaces.floorMesh);
  timings.surfaces = performance.now();

  const shafts = createLightShafts({ baked, surfaces, uniforms });
  group.add(shafts.group);

  const brinicles = createBrinicleSystem({ baked, surfaces, uniforms, seed, quality, lightBuffer, viewSpread });
  group.add(brinicles.group);
  lightGroup.add(brinicles.lightGroup);
  timings.brinicles = performance.now();

  const pockets = createPockets({ surfaces, uniforms, seed, quality, leads, viewSpread });
  group.add(pockets.mesh);

  const platelets = createPlatelets({ baked, uniforms, seed, quality, floorDepth });
  group.add(platelets.mesh);

  const snow = createSnow({ quality, lightBuffer });
  for (const m of snow.meshes) group.add(m);
  timings.built = performance.now();

  let disposed = false;
  const ready = baked.ready.then((ok) => {
    timings.baked = performance.now();
    if (!ok || disposed) return false;
    group.visible = true;
    lightGroup.visible = true;
    return true;
  });

  let lastHazeScale = uniforms.hazeScale.value;
  let lastKeelScale = uniforms.keelScale.value;

  function update(dt, camera, opts = {}) {
    const s = uniforms.hazeScale.value;
    if (s !== lastHazeScale) {
      lastHazeScale = s;
      WATER.haze.value.set(ICE_DEFAULTS.baseHaze[0] * s, ICE_DEFAULTS.baseHaze[1] * s, ICE_DEFAULTS.baseHaze[2] * s);
    }
    if (uniforms.keelScale.value !== lastKeelScale) {
      lastKeelScale = uniforms.keelScale.value;
      shafts.layout(lastKeelScale);
    }
    const readingMult = opts.growthRate !== undefined ? opts.growthRate : uniforms.readingSpeed.value;
    const effectiveSpeed = uniforms.growthSpeed.value * readingMult;
    brinicles.update(dt, effectiveSpeed);
  }

  /* Pipelines need no texel data, so call this during the bake; add the groups to a scene only once both settle */
  async function compile(renderer, camera, { scene, light = null } = {}) {
    // Otherwise compileAsync awaits init first and reads visibility after the restore
    await renderer.init();
    if (disposed) return;
    const restore = [];
    const force = (root) => root.traverse((o) => {
      restore.push([o, o.visible, o.frustumCulled]);
      o.visible = true;
      o.frustumCulled = false;
    });
    const target = renderer.getRenderTarget();
    const face = renderer.getActiveCubeFace();
    const mip = renderer.getActiveMipmapLevel();
    const jobs = [];
    try {
      force(group);
      if (light) force(lightGroup);
      group.updateMatrixWorld(true);
      lightGroup.updateMatrixWorld(true);
      jobs.push(renderer.compileAsync(group, camera, scene));
      if (light) {
        renderer.setRenderTarget(light.target);
        jobs.push(renderer.compileAsync(lightGroup, camera, light.scene));
      }
    } finally {
      renderer.setRenderTarget(target, face, mip);
      for (const [o, visible, culled] of restore) {
        o.visible = visible;
        o.frustumCulled = culled;
      }
    }
    const failed = (await Promise.allSettled(jobs)).find((r) => r.status === 'rejected');
    if (failed) throw failed.reason;
  }

  function dispose() {
    disposed = true;
    if (waterHold?.owner === owner) {
      waterHold.restoreWater();
      uIceFloor.value = waterHold.floor;
      waterHold = null;
    }
    surfaces.dispose();
    shafts.dispose();
    brinicles.dispose();
    platelets.dispose();
    pockets.dispose();
    snow.dispose();
    baked.dispose();
  }

  return {
    group,
    lightGroup,
    uniforms,
    extras,
    leads,
    floorDepth,
    ready,
    /* Stops the bake workers and the cache write; GPU teardown waits for dispose() */
    cancelBake: () => baked.cancel(),
    timings,
    state: brinicles.state,
    floorAt: surfaces.floorAt,
    setSnowCount: snow.setCount,
    pocketCounts: pockets.counts,
    ceilingAt: (x, z) => surfaces.ceilingAt(x, z) * uniforms.keelScale.value,
    restartGrowth: (initialProgress = 0) => brinicles.restartGrowth(initialProgress),
    setProgress: (p) => brinicles.setProgress(p),
    riverWidthMax: brinicles.riverWidthMax,
    riverLengths: brinicles.riverLengths,
    viewSpread,
    update,
    compile,
    dispose,
  };
}
