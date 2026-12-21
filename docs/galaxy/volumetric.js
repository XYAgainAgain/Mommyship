import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { uniform, texture3D, float, Fn, Discard, If, length, smoothstep, exp, sub, uv, vec2, vec3, vec4, mix } from 'three/tsl';
import { createRng } from './rng.js';
import { bakeVolumeTexture } from './volume-bake.js';
import { bakeCloudVolume } from '../javascripts/osminok/sky/cloud-bake.js';

import { main as volVert } from './tsl/vert/volumetric.tsl.js';
import { crescentMain, main as volFrag, uTime } from './tsl/frag/volumetric.tsl.js';

/* Scratch vector for per-sphere world→local camera transforms */
const _tmpCamLocal = new THREE.Vector3();

const VOLUMETRIC_SEED = 42069;
const GALAXY_RADIUS = 450;
const SPIRAL_FACTOR = -5.0;
const MIN_RADIUS = 60;

const EMISSION_COUNT = 30;
const DARK_COUNT = 12;

const LOD_FULL = 400;
const LOD_QUAD = 800;
const HYSTERESIS = 20;

/* Squared thresholds for cheap comparison (avoids sqrt) */
const LOD_FULL_SQ = LOD_FULL * LOD_FULL;
const LOD_FULL_EXIT_SQ = (LOD_FULL + HYSTERESIS) * (LOD_FULL + HYSTERESIS);
const LOD_QUAD_SQ = LOD_QUAD * LOD_QUAD;
const LOD_QUAD_EXIT_SQ = (LOD_QUAD + HYSTERESIS) * (LOD_QUAD + HYSTERESIS);

const ARM_OFFSETS = [0, (Math.PI * 2) / 3, (Math.PI * 2 * 2) / 3];

const EMISSION_COLORS = [
  new THREE.Color(0.85, 0.25, 0.55),
  new THREE.Color(0.75, 0.20, 0.45),
  new THREE.Color(0.90, 0.35, 0.60),
  new THREE.Color(0.12, 0.35, 0.50),
  new THREE.Color(0.25, 0.30, 0.70),
  new THREE.Color(0.35, 0.12, 0.50),
];

/* MultiplyBlending dims the starfield without blackout */
const DARK_COLORS = [
  new THREE.Color(0.55, 0.45, 0.60),
  new THREE.Color(0.45, 0.50, 0.65),
  new THREE.Color(0.60, 0.45, 0.55),
];

/* LOD quad shaders — inline TSL for the simple Gaussian blob fallback.
   Quads set fragmentNode only, so uv() reads the plane attribute directly. */
const quadFragEmission = /*@__PURE__*/ Fn(([ quadColor, quadOpacity ]) => {
  const centered = uv().sub(0.5);
  const dist = length(centered).mul(2.0);
  const alpha = exp(dist.mul(dist).mul(-3.0)).mul(quadOpacity);
  If(alpha.lessThan(0.005), () => { Discard(); });
  return vec4(quadColor.mul(alpha), alpha);
});

const quadFragDark = /*@__PURE__*/ Fn(([ quadColor, quadOpacity ]) => {
  const centered = uv().sub(0.5);
  const dist = length(centered).mul(2.0);
  const strength = exp(dist.mul(dist).mul(-3.0)).mul(quadOpacity);
  If(strength.lessThan(0.005), () => { Discard(); });
  const tint = mix(vec3(1.0), quadColor, strength);
  return vec4(tint, 1.0);
});

function angleDist(a, b) {
  let d = ((b - a) % (Math.PI * 2) + Math.PI * 3) % (Math.PI * 2) - Math.PI;
  return Math.abs(d);
}

/* WARNING: nebula.js mirrors this function's RNG consumption order to align billboard positions.
   Any changes to the number or order of rng calls here MUST be replicated in nebula.js. */
function generatePlacements(count, rng, opts) {
  const placements = [];
  let attempts = 0;

  while (placements.length < count && attempts < count * 20) {
    attempts++;

    const r = MIN_RADIUS + (GALAXY_RADIUS - MIN_RADIUS) * Math.pow(rng.next(), opts.radiusPow);
    const t = r / GALAXY_RADIUS;
    if (t < opts.minT || t > opts.maxT) continue;

    const armIndex = Math.floor(rng.next() * 3);
    const spiralAngle = SPIRAL_FACTOR * Math.log(r / 10 + 1);
    const armTheta = spiralAngle + ARM_OFFSETS[armIndex];

    let theta = armTheta + rng.gauss() * opts.armScatter;
    if (opts.leadingEdge) theta += 0.15;

    let bestArmDensity = 0;
    for (const offset of ARM_OFFSETS) {
      const at = spiralAngle + offset;
      const delta = angleDist(theta, at);
      const d = Math.exp(-0.5 * Math.pow(delta / 0.6, 2));
      if (d > bestArmDensity) bestArmDensity = d;
    }
    if (bestArmDensity < 0.3) continue;

    const starSigmaY = 1.2 + 18.0 * Math.exp(-t * 3.5);
    const y = rng.gauss() * starSigmaY * 0.2;

    const x = r * Math.cos(theta);
    const z = r * Math.sin(theta);
    if (Math.sqrt(x * x + z * z) < MIN_RADIUS) continue;

    const baseScale = opts.minScale + rng.next() * (opts.maxScale - opts.minScale);
    const scale = baseScale * (0.7 + 0.3 * t);

    const colorIdx = Math.floor(rng.next() * opts.colors.length);
    const color = opts.colors[colorIdx];
    const color2Idx = Math.floor(rng.next() * opts.colors.length);
    const color2 = opts.colors[color2Idx];
    const seed = rng.next();

    placements.push({
      x, y, z, radius: r, theta, scale, color, color2, seed,
      density: opts.density,
      absorption: opts.absorption,
      brightness: opts.brightness,
      isDark: opts.isDark
    });
  }

  return placements;
}

function cpuSmoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/* Position along a spiral arm at given radius */
function armPos(r, armIdx) {
  const spiral = SPIRAL_FACTOR * Math.log(r / 10 + 1);
  const theta = spiral + ARM_OFFSETS[armIdx];
  return { x: r * Math.cos(theta), z: r * Math.sin(theta), radius: r, theta };
}

const CRESCENT_WORKER_TIMEOUT_MS = 10000;

async function bakeCrescentTexture() {
  const size = 64;
  const expectedBytes = size * size * size * 4;
  let worker;
  let timer;
  let data;
  try {
    worker = new Worker(new URL('../javascripts/osminok/sky/cloud-bake.js', import.meta.url), { type: 'module' });
    data = await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Crescent worker timeout')), CRESCENT_WORKER_TIMEOUT_MS);
      worker.onmessage = (event) => {
        if (event.data instanceof Uint8Array && event.data.byteLength === expectedBytes) resolve(event.data);
        else reject(new Error('Invalid crescent volume'));
      };
      worker.onerror = reject;
      worker.onmessageerror = reject;
      worker.postMessage({ size, seed: 7 });
    });
  } catch {
    data = bakeCloudVolume(size, 7);
  } finally {
    clearTimeout(timer);
    worker?.terminate();
  }
  const texture = new THREE.Data3DTexture(data, size, size, size);
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.wrapS = texture.wrapT = texture.wrapR = THREE.RepeatWrapping;
  texture.needsUpdate = true;
  return texture;
}

export async function createVolumetric(scene, renderer) {
  const rng = createRng(VOLUMETRIC_SEED);

  /* Sphere container for raymarch; BackSide rendering handles fly-through */
  const sphereGeo = new THREE.SphereGeometry(0.5, 16, 12);
  const quadGeo = new THREE.PlaneGeometry(1, 1);

  const emissionPlacements = generatePlacements(EMISSION_COUNT, rng, {
    radiusPow: 0.5,
    minT: 0.08,
    maxT: 0.95,
    armScatter: 0.25,
    leadingEdge: false,
    minScale: 90,
    maxScale: 160,
    colors: EMISSION_COLORS,
    density: 1.8,
    absorption: 0.0,
    brightness: 1.2,
    isDark: false
  });

  const darkPlacements = generatePlacements(DARK_COUNT, rng, {
    radiusPow: 0.4,
    minT: 0.30,
    maxT: 1.0,
    armScatter: 0.5,
    leadingEdge: false,
    minScale: 120,
    maxScale: 240,
    colors: DARK_COLORS,
    density: 2.0,
    absorption: 1.0,
    brightness: 0.0,
    isDark: true
  });

  /* Broken Arm Nebula: overlapping spheres on Arm 2's outer tip.
     Color flows hot pink/blue (thick end) → teal/indigo (thin end). */
  const brokenArm = [
    /* Thick end: hot pink + violet */
    { ...armPos(310, 2), y: -1, scale: 140,
      color: new THREE.Color(1.12, 0.25, 0.66),
      color2: new THREE.Color(0.20, 0.035, 0.38),
      seed: 0.101, density: 2.0, absorption: 0.0, brightness: 1.4, isDark: false, crescent: true },
    { ...armPos(325, 2), y: 1, scale: 120,
      color: new THREE.Color(0.85, 0.25, 0.55),
      color2: new THREE.Color(0.35, 0.12, 0.50),
      seed: 0.202, density: 1.8, absorption: 0.0, brightness: 1.3, isDark: false },
    /* Elbow: pink bleeds into teal */
    { ...armPos(345, 2), y: 0, scale: 130,
      color: new THREE.Color(0.65, 0.22, 0.50),
      color2: new THREE.Color(0.12, 0.35, 0.50),
      seed: 0.303, density: 1.8, absorption: 0.0, brightness: 1.3, isDark: false },
    { ...armPos(355, 2), y: -2, scale: 110,
      color: new THREE.Color(0.35, 0.28, 0.55),
      color2: new THREE.Color(0.12, 0.38, 0.52),
      seed: 0.404, density: 1.6, absorption: 0.0, brightness: 1.2, isDark: false },
    /* Thin end: teal/indigo, cooler and diffuse */
    { ...armPos(375, 2), y: 1, scale: 100,
      color: new THREE.Color(0.12, 0.35, 0.50),
      color2: new THREE.Color(0.08, 0.40, 0.45),
      seed: 0.505, density: 1.5, absorption: 0.0, brightness: 1.1, isDark: false },
    { ...armPos(395, 2), y: 0, scale: 80,
      color: new THREE.Color(0.10, 0.38, 0.48),
      color2: new THREE.Color(0.20, 0.28, 0.60),
      seed: 0.606, density: 1.4, absorption: 0.0, brightness: 1.0, isDark: false },
    /* Dark dust in the elbow */
    { ...armPos(340, 2), y: -1, scale: 180,
      color: new THREE.Color(0.55, 0.45, 0.60),
      color2: new THREE.Color(0.50, 0.42, 0.55),
      seed: 0.707, density: 2.0, absorption: 1.0, brightness: 0.0, isDark: true },
    { ...armPos(370, 2), y: 0, scale: 150,
      color: new THREE.Color(0.45, 0.50, 0.65),
      color2: new THREE.Color(0.60, 0.45, 0.55),
      seed: 0.808, density: 1.8, absorption: 1.0, brightness: 0.0, isDark: true },
  ];

  const allPlacements = [...emissionPlacements, ...darkPlacements, ...brokenArm];
  const volumes = [];
  let buildPromise = null;

  /* Defer the volume bakes until Fancy Nebulae is enabled to keep ordinary galaxy boot fast. */
  async function buildVolumes() {
    const [crescentTexture, ...volumeTextures] = await Promise.all([
      bakeCrescentTexture(),
      bakeVolumeTexture({ seed: 31337, frequency: 4.0, octaves: 5, tileable: true }),
      bakeVolumeTexture({ seed: 80085, frequency: 3.0, octaves: 4, tileable: true }),
    ]);

    for (let i = 0; i < allPlacements.length; i++) {
      const p = allPlacements[i];
      const tex = p.crescent ? crescentTexture : volumeTextures[i % 2];

      /* Per-sphere uniform nodes for the raymarch material */
      const pVolTex = texture3D(tex);
      const pSeed = uniform(float(p.seed));
      const noiseRng = createRng(p.seed * 0x100000000);
      const pNoiseOffset = uniform(vec3(noiseRng.next(), noiseRng.next(), noiseRng.next()));
      const pColor = uniform(vec3(p.color.r, p.color.g, p.color.b));
      const pColor2 = uniform(vec3(p.color2.r, p.color2.g, p.color2.b));
      const pDensity = uniform(float(p.density));
      const pAbsorption = uniform(float(p.absorption));
      const pBrightness = uniform(float(p.brightness));
      const pCameraDist = uniform(float(1000));
      const pOpacity = uniform(float(1.0));
      /* Camera in this sphere's local space — computed JS-side per frame to avoid
         the modelWorldMatrixInverse read that trips TSL's positionNode auto-MVP.
         Uses new THREE.Vector3 (not vec3()) so .value is the mutable Vector3. */
      const pLocalCam = uniform(new THREE.Vector3(0, 0, 0));

      const mat = new MeshBasicNodeMaterial();
      mat.positionNode = volVert( pLocalCam );
      const fragment = p.crescent ? crescentMain : volFrag;
      mat.fragmentNode = fragment(
        pVolTex, pSeed, pColor, pColor2,
        pDensity, pAbsorption, pBrightness,
        pCameraDist, pOpacity, pNoiseOffset
      );
      mat.side = THREE.BackSide;
      mat.transparent = true;
      mat.depthWrite = false;
      mat.depthTest = true;
      mat.blending = p.isDark ? THREE.MultiplyBlending : THREE.AdditiveBlending;
      if (p.isDark) mat.premultipliedAlpha = true;

      const sphere = new THREE.Mesh(sphereGeo, mat);
      sphere.position.set(p.x, p.y, p.z);

      const ySquash = p.isDark ? 0.25 : 0.35;
      sphere.scale.set(p.scale, p.scale * ySquash, p.scale);
      sphere.renderOrder = p.isDark ? 0.5 : -1.5;
      /* BackSide rendering confuses Three.js bounding sphere culling */
      sphere.frustumCulled = false;

      /* Per-sphere quad uniform nodes for LOD fallback */
      const qColor = uniform(vec3(p.color.r, p.color.g, p.color.b));
      const qOpacity = uniform(float(0.0));

      const quadMat = new MeshBasicNodeMaterial();
      quadMat.fragmentNode = p.isDark ? quadFragDark(qColor, qOpacity) : quadFragEmission(qColor, qOpacity);
      quadMat.transparent = true;
      quadMat.depthWrite = false;
      quadMat.depthTest = true;
      quadMat.blending = p.isDark ? THREE.MultiplyBlending : THREE.AdditiveBlending;
      /* Both quad shaders output premultiplied color; without the flag r184 maps
         AdditiveBlending to SrcAlpha/One and the emission quads dim by alpha squared */
      quadMat.premultipliedAlpha = true;

      const quad = new THREE.Mesh(quadGeo, quadMat);
      quad.position.set(p.x, p.y, p.z);
      quad.scale.set(p.scale, p.scale, 1);
      quad.renderOrder = p.isDark ? 0.5 : -1.5;
      quad.frustumCulled = true;

      volumes.push({
        sphere, quad,
        pCameraDist, pOpacity, qOpacity, pLocalCam,
        baseTheta: p.theta,
        radius: p.radius,
        baseY: p.y,
        boxInScene: false,
        quadInScene: false,
        lodState: 'quad'
      });
    }
  }

  let active = false;

  /* Resolves once the volumes exist; update() no-ops until then */
  function addToScene() {
    active = true;
    if (!buildPromise) buildPromise = buildVolumes();
    return buildPromise;
  }

  function removeFromScene() {
    active = false;
    for (const v of volumes) {
      if (v.boxInScene) { scene.remove(v.sphere); v.boxInScene = false; }
      if (v.quadInScene) { scene.remove(v.quad); v.quadInScene = false; }
    }
  }

  function update(delta, elapsed, rotationTime, camera, cinemaMode) {
    if (!active) return;

    uTime.value = elapsed;

    for (const v of volumes) {
      const r = v.radius;
      const coreBoost = 0.18 * Math.exp(-r * 0.05);
      const angularSpeed = 0.06 + 0.008 / (r + 60) + coreBoost;
      const angle = rotationTime * angularSpeed;

      const newTheta = v.baseTheta + angle;
      const px = r * Math.cos(newTheta);
      const pz = r * Math.sin(newTheta);

      v.sphere.position.set(px, v.baseY, pz);
      v.quad.position.set(px, v.baseY, pz);

      v.quad.quaternion.copy(camera.quaternion);

      /* World→local camera for this sphere's raymarch origin. worldToLocal
         uses matrixWorld which is updated lazily — updateMatrixWorld() ensures
         the pose we just set above is applied before inversion. */
      v.sphere.updateMatrixWorld();
      _tmpCamLocal.copy(camera.position);
      v.sphere.worldToLocal(_tmpCamLocal);
      v.pLocalCam.value.copy(_tmpCamLocal);

      const distSq = camera.position.distanceToSquared(v.sphere.position);

      /* Cinema mode: full raymarch on every volume, no quad fallback */
      if (cinemaMode) {
        v.pCameraDist.value = 0;
        v.pOpacity.value = 1.0;
        if (!v.boxInScene) { scene.add(v.sphere); v.boxInScene = true; }
        if (v.quadInScene) { scene.remove(v.quad); v.quadInScene = false; }
        v.lodState = 'full';
        continue;
      }

      /* Hysteresis: enter a state at the tight threshold, exit at threshold + HYSTERESIS */
      const prevState = v.lodState;
      if (prevState === 'full' && distSq > LOD_FULL_EXIT_SQ) {
        v.lodState = distSq > LOD_QUAD_EXIT_SQ ? 'quad' : 'crossfade';
      } else if (prevState === 'crossfade') {
        if (distSq < LOD_FULL_SQ) v.lodState = 'full';
        else if (distSq > LOD_QUAD_EXIT_SQ) v.lodState = 'quad';
      } else if (prevState === 'quad' && distSq < LOD_QUAD_SQ) {
        v.lodState = distSq < LOD_FULL_SQ ? 'full' : 'crossfade';
      }

      if (v.lodState === 'full') {
        v.pCameraDist.value = Math.sqrt(distSq);
        v.pOpacity.value = 1.0;
        if (!v.boxInScene) { scene.add(v.sphere); v.boxInScene = true; }
        if (v.quadInScene) { scene.remove(v.quad); v.quadInScene = false; }
      } else if (v.lodState === 'crossfade') {
        /* Only branch that needs actual distance for smoothstep */
        const dist = Math.sqrt(distSq);
        const t = cpuSmoothstep(LOD_FULL, LOD_QUAD, dist);
        v.pCameraDist.value = dist;
        v.pOpacity.value = 1.0 - t;
        v.qOpacity.value = t * 0.6;
        if (!v.boxInScene) { scene.add(v.sphere); v.boxInScene = true; }
        if (!v.quadInScene) { scene.add(v.quad); v.quadInScene = true; }
      } else {
        v.qOpacity.value = 0.6;
        if (v.boxInScene) { scene.remove(v.sphere); v.boxInScene = false; }
        if (!v.quadInScene) { scene.add(v.quad); v.quadInScene = true; }
      }
    }
  }

  return { update, addToScene, removeFromScene };
}
