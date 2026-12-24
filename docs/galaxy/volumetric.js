import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { attribute, float, texture3D, Fn, Discard, If, length, exp, sub, uv, vec3, vec4, mix } from 'three/tsl';
import { shadeMaterial } from './backdrop.js';
import { createRng } from './rng.js';
import { bakeVolumeTexture } from './volume-bake.js';
import { bakeCloudVolume } from '../javascripts/osminok/sky/cloud-bake.js';

import { quadVert, uCinema, uRotationTime, vCameraDist, volumeVert, vQuadOpacity, vVolumeOpacity } from './tsl/vert/volumetric.tsl.js';
import { crescentMain, main as volFrag, uTime } from './tsl/frag/volumetric.tsl.js';

const VOLUMETRIC_SEED = 42069;
const GALAXY_RADIUS = 450;
const SPIRAL_FACTOR = -5.0;
const MIN_RADIUS = 60;

const EMISSION_COUNT = 30;
const DARK_COUNT = 12;

const ARM_OFFSETS = [0, (Math.PI * 2) / 3, (Math.PI * 2 * 2) / 3];

const EMISSION_COLORS = [
  new THREE.Color(0.85, 0.25, 0.55),
  new THREE.Color(0.75, 0.20, 0.45),
  new THREE.Color(0.90, 0.35, 0.60),
  new THREE.Color(0.12, 0.35, 0.50),
  new THREE.Color(0.25, 0.30, 0.70),
  new THREE.Color(0.35, 0.12, 0.50),
];

/* Multiply tints */
const DARK_COLORS = [
  new THREE.Color(0.55, 0.45, 0.60),
  new THREE.Color(0.45, 0.50, 0.65),
  new THREE.Color(0.60, 0.45, 0.55),
];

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

/* generateVolPlacements in nebula.js mirrors these rng calls, in number and order, to align its billboards */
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

/* Radians per second */
function orbitSpeed(radius) {
  return 0.06 + 0.008 / (radius + 60) + 0.18 * Math.exp(-radius * 0.05);
}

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

export async function createVolumetric({ layers, shade }) {
  const rng = createRng(VOLUMETRIC_SEED);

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

  /* nebula.js mirrors these positions */
  const brokenArm = [
    { ...armPos(310, 2), y: -1, scale: 140,
      color: new THREE.Color(1.12, 0.25, 0.66),
      color2: new THREE.Color(0.20, 0.035, 0.38),
      seed: 0.101, density: 2.0, absorption: 0.0, brightness: 1.4, isDark: false, crescent: true },
    { ...armPos(325, 2), y: 1, scale: 120,
      color: new THREE.Color(0.85, 0.25, 0.55),
      color2: new THREE.Color(0.35, 0.12, 0.50),
      seed: 0.202, density: 1.8, absorption: 0.0, brightness: 1.3, isDark: false },
    { ...armPos(345, 2), y: 0, scale: 130,
      color: new THREE.Color(0.65, 0.22, 0.50),
      color2: new THREE.Color(0.12, 0.35, 0.50),
      seed: 0.303, density: 1.8, absorption: 0.0, brightness: 1.3, isDark: false },
    { ...armPos(355, 2), y: -2, scale: 110,
      color: new THREE.Color(0.35, 0.28, 0.55),
      color2: new THREE.Color(0.12, 0.38, 0.52),
      seed: 0.404, density: 1.6, absorption: 0.0, brightness: 1.2, isDark: false },
    { ...armPos(375, 2), y: 1, scale: 100,
      color: new THREE.Color(0.12, 0.35, 0.50),
      color2: new THREE.Color(0.08, 0.40, 0.45),
      seed: 0.505, density: 1.5, absorption: 0.0, brightness: 1.1, isDark: false },
    { ...armPos(395, 2), y: 0, scale: 80,
      color: new THREE.Color(0.10, 0.38, 0.48),
      color2: new THREE.Color(0.20, 0.28, 0.60),
      seed: 0.606, density: 1.4, absorption: 0.0, brightness: 1.0, isDark: false },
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
  const batches = [];
  let buildPromise = null;

  async function buildVolumes() {
    const [crescentTexture, ...volumeTextures] = await Promise.all([
      bakeCrescentTexture(),
      bakeVolumeTexture({ seed: 31337, frequency: 4.0, octaves: 5, tileable: true }),
      bakeVolumeTexture({ seed: 80085, frequency: 3.0, octaves: 4, tileable: true }),
    ]);

    const dark = allPlacements.filter((p) => p.isDark), glowing = allPlacements.filter((p) => !p.isDark);
    allPlacements.forEach((p, i) => { p.texture = p.crescent ? crescentTexture : volumeTextures[i % 2]; });
    for (const [group, isDark] of [[glowing, false], [dark, true]]) {
      for (const tex of new Set(group.map((p) => p.texture))) addVolumes(group.filter((p) => p.texture === tex), tex, tex === crescentTexture, isDark);
      addQuads(group, isDark);
    }
  }

  const aColor = attribute('aColor', 'vec4'), aColor2 = attribute('aColor2', 'vec4'), aNoise = attribute('aNoise', 'vec4');

  function addVolumes(group, tex, crescent, isDark) {
    const mat = new MeshBasicNodeMaterial();
    mat.positionNode = volumeVert(isDark ? 0.25 : 0.35);
    mat.fragmentNode = (crescent ? crescentMain : volFrag)(
      texture3D(tex), aNoise.w, aColor.rgb, aColor2.rgb,
      aColor2.w, float(isDark ? 1 : 0), attribute('aBrightness', 'float'),
      vCameraDist, vVolumeOpacity, aNoise.xyz
    );
    /* Keeps a volume drawn with the camera inside it */
    mat.side = THREE.BackSide;
    addBatch(sphereGeo, group, mat, isDark);
  }

  function addQuads(group, isDark) {
    const mat = new MeshBasicNodeMaterial();
    mat.positionNode = quadVert();
    mat.fragmentNode = (isDark ? quadFragDark : quadFragEmission)(aColor.rgb, vQuadOpacity);
    /* Without the flag, Three.js r188 maps AdditiveBlending to SrcAlpha/One and dims the premultiplied glow */
    mat.premultipliedAlpha = !isDark;
    addBatch(quadGeo, group, mat, isDark);
  }

  function addBatch(base, group, mat, isDark) {
    mat.transparent = true;
    mat.depthWrite = false;
    if (isDark) shadeMaterial(mat, mat.fragmentNode);
    else mat.blending = THREE.AdditiveBlending;

    const geo = new THREE.InstancedBufferGeometry();
    geo.index = base.index;
    geo.setAttribute('position', base.attributes.position);
    geo.setAttribute('uv', base.attributes.uv);
    geo.instanceCount = group.length;
    const add = (name, size, values) => geo.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(group.flatMap(values)), size));
    add('aOrbit', 4, (p) => [p.radius, p.theta + orbitSpeed(p.radius) * baseTime, p.y, orbitSpeed(p.radius)]);
    add('aColor', 4, (p) => [...p.color, p.scale]);
    add('aColor2', 4, (p) => [...p.color2, p.density]);
    add('aNoise', 4, (p) => {
      const rng = createRng(p.seed * 0x100000000);
      return [rng.next(), rng.next(), rng.next(), p.seed];
    });
    add('aBrightness', 1, (p) => [p.brightness]);

    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = -1.5;
    mesh.frustumCulled = false;
    mesh.visible = active;
    mesh.userData.group = group;
    batches.push(mesh);
    (isDark ? shade : layers).add(mesh);
  }

  let active = false;
  let baseTime = 0;

  /* 32-bit shader time turns jerky after hours */
  function rebase(time) {
    baseTime = time;
    for (const mesh of batches) {
      const orbit = mesh.geometry.attributes.aOrbit;
      mesh.userData.group.forEach((p, i) => orbit.setY(i, (p.theta + orbitSpeed(p.radius) * time) % (Math.PI * 2)));
      orbit.needsUpdate = true;
    }
  }

  async function addToScene() {
    active = true;
    await (buildPromise ??= buildVolumes().catch((err) => {
      for (const mesh of batches) mesh.removeFromParent();
      batches.length = 0;
      buildPromise = null;
      throw err;
    }));
    for (const mesh of batches) mesh.visible = active;
  }

  function removeFromScene() {
    active = false;
    for (const mesh of batches) mesh.visible = false;
  }

  function update(elapsed, rotationTime, cinemaMode) {
    uTime.value = elapsed;
    if (Math.abs(rotationTime - baseTime) > 1000) rebase(rotationTime);
    uRotationTime.value = rotationTime - baseTime;
    uCinema.value = cinemaMode ? 1 : 0;
  }

  return { update, addToScene, removeFromScene };
}
