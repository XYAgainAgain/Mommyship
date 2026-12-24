import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { createCamera } from './camera.js';
import { createBackground } from './background.js';
import { createDisk } from './disk.js';
import { createNebula } from './nebula.js';
import { createBlackHole } from './blackhole.js';
import { createCompositor } from './compositor.js';
import { createBackdrop } from './backdrop.js';
import { createAudio } from './audio.js';
import { createVolumetric } from './volumetric.js';
import { createDustTorus } from './dust-torus.js';
import { createStorm } from './storm.js';
import { createMuseAudio, preloadMuse } from './muse-audio.js';
import { createSystems } from './systems.js';
import * as asteroids from './asteroids.js';
import * as ships from './ships.js';
import * as ui from './galaxy-ui.js';
import { batchUploads } from './upload.js';
import { createPerfMonitor } from './perf-monitor.js';
import { parseBoothParams, createBooth } from './booth.js';

const _bhScreen = new THREE.Vector3();
const _bhScreen2 = new THREE.Vector2();

/* Up close the far billboard fills the screen, so the watchdog's forced-far mode fades out over this band */
const BH_NEAR_DIST = 55, BH_FAR_DIST = 75;

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function safeGet(key) { try { return localStorage.getItem(key); } catch { return null; } }
function safeSet(key, value) { try { localStorage.setItem(key, value); } catch {} }
function safeRemove(key) { try { localStorage.removeItem(key); } catch {} }

/* By quality level: [share of the screen's pixel ratio, floor] */
const RATIO_STEPS = [[1, 1], [0.75, 0.85], [0.5, 0.7], [0.4, 0.55], [0.4, 0.55]];

function pixelRatioAt(level) {
  const native = Math.min(window.devicePixelRatio, 2), [share, floor] = RATIO_STEPS[level];
  return Math.max(native * share, Math.min(native, floor));
}

function computeLOD(camera) {
  const dist = camera.position.length();
  return Math.max(0, Math.min(1, (300 - dist) / 220));
}

function projectToScreen(camera) {
  _bhScreen.set(0, 0, 0);
  _bhScreen.project(camera);
  /* Y is flipped to match the compose shader's UVs */
  _bhScreen2.set(_bhScreen.x * 0.5 + 0.5, -_bhScreen.y * 0.5 + 0.5);
  return _bhScreen2;
}

const LOADING_MESSAGES = [
  'Spinning up the accretion disk...',
  'Scattering the stars...',
  'Shuffling tectonic plates...',
  'Jostling the volcanoes...',
  'Praying for acid rain...',
  'Tumble-drying the deserts...',
  'Poking the pulsar...',
  'Fluffing the clouds...',
  'Creating crop circles...',
  'Hand-polishing the hyperlanes...',
  'Shaking hands with alien neighbors...',
  'Pressing the big red button...',
  'Dropping out of warp...',
  'Discovering the Nice Constant™...',
  'Squashing space bugs...',
  'Nudging moons into coplanar orbits...',
  'Bribing Kepler for a better initial guess...',
  'Convincing photons to behave...',
  'Inflating the gas giants...',
  'Salting the oceans to taste...',
  'Winding up the elliptical orbits...',
  'Teaching the binary stars to waltz...',
  'Rolling planets around like marbles...',
  'Sprinkling in the rogue planets...',
  'Tuning the cosmic microwave background...',
  'Asking the black hole to hold still for a sec...',
  'Stress-testing the Roche limit...',
  'Hand-placing every single asteroid...',
  'Arguing with the Kepler solver...',
  'Double-checking Fuddruckers locations...',
  'Spackling the nebulae...',
  'Briefly resolving the Fermi paradox...',
  'Painting everything H-alpha pink...',
  'Threading the gaps between asteroids...',
  'Waking the Starsingers...',
  'Ignoring the check engine light...',
  'Reticulating the galactic spiral arms...',
  'Installing legally mandated advertisements...',
  'Confiscating illegal square protein patties...',
  'Checking the elasticity of spacetime...',
  'Feeding the fungal planets...',
  'Roughly aligning the ecliptic...',
  'Wibble-wobbling the axial tilts...',
  'Simulating several billion cycles real quick...',
  'Double-checking Newton-Raphson convergence...',
  'Seeding the habitable zones with fast casual dining experiences...',
  'Rounding up to the nearest parsec...',
  'Politely asking gravity to cooperate...',
  'Blaming the uncaring cosmos for our misfortunes...',
  'Dropping out of warp (for real this time)...',
];

function createLoadingTracker(totalSteps) {
  const progressEl = document.getElementById('gx-loading-progress');
  const textEl = document.getElementById('gx-loading-text');
  const headEl = document.getElementById('gx-loading-head');
  const circumference = 2 * Math.PI * 43;
  let step = 0;
  let current = 0;
  let target = 0;
  let rafId = 0;

  let deck = [];
  function nextMessage() {
    if (deck.length === 0) {
      deck = LOADING_MESSAGES.slice();
      for (let i = deck.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [deck[i], deck[j]] = [deck[j], deck[i]];
      }
    }
    return deck.pop();
  }

  function tick() {
    current += (target - current) * 0.12;
    if (Math.abs(target - current) < 0.001) current = target;
    if (progressEl) progressEl.style.strokeDashoffset = circumference * (1 - current);
    if (headEl) headEl.style.transform = 'rotate(' + (current * 360) + 'deg)';
    if (current < target) rafId = requestAnimationFrame(tick);
  }

  return function advance() {
    step++;
    target = step / totalSteps;
    if (textEl) textEl.textContent = nextMessage();
    if (window.gxBoot) window.gxBoot.ping();
    cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(tick);
  };
}

const TIERS = ['12k', '8k', '4k'];

function setMapImages(tier) {
  const lightmapImg = document.getElementById('lightmap-img');
  if (lightmapImg) lightmapImg.dataset.src = 'galaxy/textures/galaxy-lightmap-' + tier + '.webp';
  const asteroidsImg = document.getElementById('asteroids-img');
  if (asteroidsImg) asteroidsImg.dataset.src = 'galaxy/textures/galaxy-asteroids-' + tier + '.webp';
}

/* Calls set(paused, rewind) */
function bindClockButtons(isPaused, set) {
  const pauseBtn = document.getElementById('btn-pause');
  const show = (paused) => {
    pauseBtn.classList.toggle('active', paused);
    pauseBtn.textContent = paused ? 'Resume' : 'Pause';
  };
  pauseBtn.addEventListener('click', () => {
    const paused = !isPaused();
    set(paused, false);
    show(paused);
  });

  const t0Btn = document.getElementById('btn-t0');
  if (t0Btn) t0Btn.addEventListener('click', () => {
    set(true, true);
    show(true);
    t0Btn.classList.add('active');
    setTimeout(() => t0Btn.classList.remove('active'), 300);
  });
}

function mapCoords() {
  const c = ui.get2DCamera();
  return c ? 'X: ' + c.cx.toFixed(1) + '  Z: ' + c.cz.toFixed(1) : '';
}

function writeReadout(el, text) {
  el.innerHTML = text.replace(/(FPS|[XYZ]): (\S+)/g, '$1: <span class="gx-num-$1">$2</span>');
}

function liftLoadingScreen() {
  if (window.gxBoot) window.gxBoot.done();
  const loadingEl = document.getElementById('gx-loading');
  if (loadingEl) {
    loadingEl.classList.add('fade-out');
    loadingEl.addEventListener('transitionend', () => loadingEl.remove());
  }
}

/* For browsers without WebGPU */
async function initMapOnly() {
  document.body.classList.add('map-only');
  if (window.gxBoot) window.gxBoot.stage('Unfolding the star map...');

  /* The 8k pair decodes to about 700 MB, too much for a phone */
  const tierParam = new URLSearchParams(location.search).get('lightmap');
  setMapImages(TIERS.includes(tierParam) ? tierParam
    : window.matchMedia('(pointer: coarse)').matches ? '4k' : '8k');

  let paused = false, time = 0;
  let last = performance.now();
  let fps = 0, fpsFrames = 0, fpsTime = 0;
  /* createMap2D calls wake() while it builds, before frame2d can run */
  let running = false, started = false;

  const readoutEl = document.getElementById('status-readout');
  const showCoords = document.getElementById('show-coords');
  const showFps = document.getElementById('show-fps');
  const updateReadout = () => {
    const text = [showFps.checked && 'FPS: ' + fps, showCoords.checked && mapCoords()]
      .filter(Boolean).join('  \u00b7  ');
    if (readoutEl.textContent !== text) writeReadout(readoutEl, text);
  };

  function mapFrame() {
    const now = performance.now();
    const delta = Math.min((now - last) / 1000, 0.1);
    last = now;
    fpsFrames++;
    fpsTime += delta;
    if (fpsTime >= 0.5) {
      fps = Math.round(fpsFrames / fpsTime);
      fpsFrames = 0;
      fpsTime = 0;
      updateReadout();
    }
    if (!paused) time += delta;
    running = ui.frame2d(delta, time, !paused, false) || !paused;
    if (running) requestAnimationFrame(mapFrame);
    else updateReadout();
  }
  function wake() {
    if (running || !started) return;
    running = true;
    last = performance.now();
    requestAnimationFrame(mapFrame);
  }

  bindClockButtons(() => paused, (p, rewind) => {
    paused = p;
    if (rewind) time = 0;
    wake();
  });
  showCoords.addEventListener('change', updateReadout);
  showFps.addEventListener('change', updateReadout);

  const systems = await createSystems(null, null, null);
  ui.init(systems.getData(), { onWake2D: wake }, systems, { mapOnly: true });
  started = true;
  running = true;
  last = performance.now();
  mapFrame();
  liftLoadingScreen();
}

async function init() {
  const container = document.querySelector('.experience');
  const progress = createLoadingTracker(13);

  /* The modules have arrived, so a hang past here is the GPU's */
  if (window.gxBoot) window.gxBoot.stage('Waking up the GPU...');

  /* Opt-in, because WebGL2's first load spends ~165 s compiling shaders */
  const backendParams = new URLSearchParams(location.search);
  const forceWebGL = backendParams.get('webgl') === '1';

  /* Three.js r188 requests no limits, so its device reports the 8192 floor on every GPU; probe the adapter with three's options */
  const adapter = navigator.gpu && !forceWebGL
    ? await navigator.gpu.requestAdapter({ featureLevel: 'compatibility' }).catch(() => null)
    : null;
  if (!adapter && !forceWebGL) return initMapOnly();
  const adapterMaxTex = adapter?.limits.maxTextureDimension2D ?? 0;
  /* A request for exactly what the adapter reports can't be refused */
  const requiredLimits = adapterMaxTex > 8192
    ? { maxTextureDimension2D: adapterMaxTex, maxBufferSize: adapter.limits.maxBufferSize }
    : undefined;

  const renderer = new WebGPURenderer({ antialias: false, requiredLimits, forceWebGL });
  /* Shader colors are authored for direct output, so skip the sRGB encode */
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setPixelRatio(pixelRatioAt(0));
  renderer.setClearColor(0x000000);
  renderer.autoClear = false;
  container.appendChild(renderer.domElement);
  await renderer.init();
  if (renderer.backend.device) batchUploads(renderer.backend.device);

  const scene = new THREE.Scene();
  const cam = createCamera(renderer);
  const compositor = await createCompositor(renderer);

  /* Forces whatever compileAsync missed, under the loading overlay */
  const warmStep = async () => {
    backdrop.render(cam.camera);
    renderer.setRenderTarget(compositor.target);
    renderer.render(scene, cam.camera);
    renderer.setRenderTarget(null);
    await new Promise(r => setTimeout(r, 0));
  };

  const timer = new THREE.Timer();
  timer.connect(document);

  /* The WebGL2 backend has no device */
  const gl = renderer.backend?.gl;
  const maxTex = gl
    ? gl.getParameter(gl.MAX_TEXTURE_SIZE)
    : renderer.backend?.device?.limits?.maxTextureDimension2D ?? 8192;
  /* Chrome on Linux uploads an image through one buffer, and an oversized one kills the device */
  const fits12k = gl || (renderer.backend?.device?.limits?.maxBufferSize ?? 0) >= 12288 * 12288 * 4;
  const tierParam = new URLSearchParams(location.search).get('lightmap');
  const tier = TIERS.includes(tierParam) ? tierParam
    : maxTex >= 16384 && fits12k ? '12k' : maxTex >= 8192 ? '8k' : '4k';
  console.log('Galaxy renderer: ' + (gl ? 'WebGL2 fallback' : 'WebGPU') + ', maxTex ' + maxTex + ', map images ' + tier);

  setMapImages(tier);

  progress();
  /* The dust is too soft to show more than 4k, and 12k takes over 500 MB of GPU memory */
  const lightmap = await new THREE.TextureLoader().loadAsync('galaxy/textures/galaxy-lightmap-' + (TIERS.includes(tierParam) ? tierParam : '4k') + '.webp');
  lightmap.flipY = false;
  lightmap.wrapS = THREE.ClampToEdgeWrapping;
  lightmap.wrapT = THREE.ClampToEdgeWrapping;

  progress();
  const backdrop = createBackdrop(renderer, scene);
  const bg = await createBackground(scene, backdrop.layers);
  progress();
  const disk = await createDisk(scene);
  progress();
  const nebula = await createNebula(scene);
  progress();
  const bh = await createBlackHole(scene, renderer);
  progress();
  progress();
  const audio = createAudio(cam.camera);
  progress();
  const volumetric = await createVolumetric(backdrop);
  const savedFancy = safeGet('mommyship-galaxy-volumetric');
  let volumetricActive = savedFancy ? savedFancy === 'true' : !gl;
  const volumesReady = volumetricActive ? volumetric.addToScene().catch((err) => {
    console.warn('Fancy Nebulae failed to build, using sprites:', err);
    volumetricActive = false;
  }) : null;
  progress();
  const dustTorus = await createDustTorus(backdrop.layers, renderer, lightmap);
  progress();
  const storm = createStorm(backdrop.layers);

  /* Compiles on driver threads while the bakes below run */
  const compileLayers = () => {
    const back = backdrop.compile(cam.camera);
    renderer.setRenderTarget(compositor.target);
    const front = renderer.compileAsync(scene, cam.camera);
    renderer.setRenderTarget(null);
    return Promise.all([back, front]);
  };
  const scenePrecompile = compileLayers();

  progress();
  const systems = await createSystems(scene, cam.camera, renderer);
  const markerWarm = systems.warmUpShaders(renderer, cam.camera, compositor.target);
  progress();
  await asteroids.init(scene, systems.getData(), lightmap);
  if (window.gxBoot) window.gxBoot.ping();
  await ships.init(lightmap, systems);
  if (window.gxBoot) window.gxBoot.ping();
  await scenePrecompile;
  if (window.gxBoot) window.gxBoot.ping();
  if (volumesReady) {
    await volumesReady;
    await compileLayers();
  }
  await warmStep();
  await markerWarm;
  progress();

  let masterVolume = 0.5;
  const volumeSlider = document.getElementById('volume-slider');

  function applyVolume() {
    if (museActive) {
      audio.setGain(0);
      museAudio.setVolume(masterVolume);
    } else {
      audio.setGain(ui.getViewMode() === '2d' ? 0 : masterVolume);
    }
  }

  volumeSlider.addEventListener('input', () => {
    masterVolume = parseInt(volumeSlider.value) / 100;
    if (muted) { muted = false; volumeLabel.classList.remove('gx-muted'); }
    applyVolume();
  });

  const volumeLabel = document.getElementById('volume-label');
  let muted = false;
  let preMuteVolume = masterVolume;
  volumeLabel.addEventListener('click', () => {
    muted = !muted;
    if (muted) {
      preMuteVolume = masterVolume;
      masterVolume = 0;
      volumeSlider.value = 0;
    } else {
      masterVolume = preMuteVolume || 0.5;
      volumeSlider.value = Math.round(masterVolume * 100);
    }
    volumeLabel.classList.toggle('gx-muted', muted);
    applyVolume();
  });

  const fancyCheckbox = document.getElementById('fancy-nebulae');
  fancyCheckbox.checked = volumetricActive;

  if (volumetricActive) scene.remove(nebula.emissionMesh, nebula.flowerMesh, nebula.darkMesh);

  let cinemaMode = false;
  const cinemaCheckbox = document.getElementById('absolute-cinema');

  cinemaCheckbox.addEventListener('change', () => {
    if (cinemaCheckbox.checked && !volumetricActive) {
      fancyCheckbox.checked = true;
      fancyCheckbox.dispatchEvent(new Event('change'));
    }
    cinemaMode = cinemaCheckbox.checked;
    perfMonitor.setBypass(cinemaMode || museActive);
    syncAsteroidTier();
  });

  function setFancy(on) {
    volumetricActive = fancyCheckbox.checked = on;
    if (on) {
      /* The sprites stay until the volumes exist, since the first enable has to bake them */
      volumetric.addToScene().then(() => {
        if (volumetricActive) scene.remove(nebula.emissionMesh, nebula.flowerMesh, nebula.darkMesh);
      }, (err) => {
        console.warn('Fancy Nebulae failed to build, using sprites:', err);
        setFancy(false);
      });
    } else {
      volumetric.removeFromScene();
      scene.add(nebula.emissionMesh, nebula.flowerMesh, nebula.darkMesh);
      if (cinemaMode) {
        cinemaCheckbox.checked = false;
        cinemaMode = false;
        perfMonitor.setBypass(museActive);
        syncAsteroidTier();
      }
    }
  }

  fancyCheckbox.addEventListener('change', () => {
    setFancy(fancyCheckbox.checked);
    safeSet('mommyship-galaxy-volumetric', String(volumetricActive));
  });

  const ASTEROID_TIERS = ['q0', 'q1', 'q2', 'q3', 'q3'];
  let compositorForced = false;
  const perfMonitor = createPerfMonitor((level, direction, p95) => {
    renderer.setPixelRatio(pixelRatioAt(level));
    compositor.resize();

    compositorForced = level >= 4;
    asteroids.setQualityTier(cinemaMode || museActive ? 'cinema' : (ASTEROID_TIERS[level] || 'q3'));

    if (direction === 'degrade') {
      console.log('Perf watchdog: degraded to Q' + level + ' (p95: ' + p95.toFixed(1) + 'ms)');
    } else {
      console.log('Perf watchdog: restored to Q' + level + ' (p95: ' + p95.toFixed(1) + 'ms)');
    }
  });
  const syncAsteroidTier = () => {
    const tier = cinemaMode || museActive ? 'cinema' : (ASTEROID_TIERS[perfMonitor.getLevel()] || 'q3');
    asteroids.setQualityTier(tier);
  };

  let rotationPaused = false;
  let rotationTime = 0;
  bindClockButtons(() => rotationPaused, (paused, rewind) => {
    wakeLoop();
    rotationPaused = paused;
    if (rewind) rotationTime = 0;
  });

  const DEFAULT_HFOV = 90;
  const FOV_KEY = 'mommyship-galaxy-fov';
  const fovSlider = document.getElementById('fov-slider');
  const fovVal = document.getElementById('fov-val');
  const fovReset = document.getElementById('fov-reset');

  function setHFov(hfov) {
    const vfov = 2 * Math.atan(Math.tan(hfov * Math.PI / 360) / cam.camera.aspect) * 180 / Math.PI;
    cam.camera.fov = vfov;
    cam.camera.updateProjectionMatrix();
    if (fovVal) fovVal.textContent = Math.round(hfov) + '\u00B0';
    if (fovSlider) fovSlider.value = hfov;
  }

  function storedHFov() {
    const saved = parseFloat(safeGet(FOV_KEY));
    return Number.isFinite(saved) ? saved : DEFAULT_HFOV;
  }

  setHFov(storedHFov());

  if (fovSlider) fovSlider.addEventListener('input', () => {
    const hfov = parseInt(fovSlider.value, 10);
    setHFov(hfov);
    safeSet(FOV_KEY, String(hfov));
  });

  if (fovReset) fovReset.addEventListener('click', () => {
    setHFov(DEFAULT_HFOV);
    safeRemove(FOV_KEY);
  });

  let museActive = false;
  const museAudio = createMuseAudio();
  const museBtn = document.getElementById('btn-muse');

  preloadMuse();
  applyVolume();

  museBtn.addEventListener('click', () => {
    museActive = !museActive;
    museBtn.classList.toggle('active', museActive);
    cam.setMuseMode(museActive);

    if (museActive) {
      trackedId = null;
      trackedLastPos = null;
      cam.controls.enablePan = true;
      cam.setTrackMode(false);
      ui.setTracking(false);
      systems.hideOrbits();
      museAudio.setVolume(masterVolume);
      museAudio.start();
      audio.setGain(0);
    } else {
      museAudio.stop();
      audio.setGain(masterVolume);
    }
    systems.setClickDisabled(museActive);
    systems.setMuseActive(museActive);
    compositor.setMuseWarp(museActive ? 1 : 0);
    perfMonitor.setBypass(cinemaMode || museActive);
    syncAsteroidTier();
  });

  const readoutEl = document.getElementById('status-readout');
  const showCoordsCheckbox = document.getElementById('show-coords');
  const showFpsCheckbox = document.getElementById('show-fps');
  let readoutText = '';

  window.addEventListener('resize', () => {
    cam.resize();
    setHFov(storedHFov());
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.setPixelRatio(pixelRatioAt(perfMonitor.getLevel()));
    compositor.resize();
    if (bh.resize) bh.resize();
    systems.resize();
  });

  const NICE_CONSTANT = 69;
  const NICE_DISTANCES = [
    1, 2, 5, 10, 20, 50, 69, 100, 200, 500,
    1000, 2000, 4000, 7000, 10000, 20000, 40000, 62100
  ];
  const scaleBarEl = document.getElementById('scale-bar');
  const scaleBarLine = document.getElementById('scale-bar-line');
  const scaleBarLabel = document.getElementById('scale-bar-label');
  let scaleBarFrame = 0;

  function updateScaleBar() {
    const dist = cam.camera.position.distanceTo(cam.controls.target);
    const vFov = cam.camera.fov * (Math.PI / 180);
    const visibleWidth = 2 * dist * Math.tan(vFov / 2) * cam.camera.aspect;
    const totalLy = visibleWidth * NICE_CONSTANT;
    const lyPerPx = totalLy / window.innerWidth;
    const maxBarPx = window.innerWidth * 0.5;

    let bestLy = null;
    for (let i = NICE_DISTANCES.length - 1; i >= 0; i--) {
      if (NICE_DISTANCES[i] / lyPerPx <= maxBarPx) {
        bestLy = NICE_DISTANCES[i];
        break;
      }
    }

    if (!bestLy) {
      scaleBarEl.style.visibility = 'hidden';
      return;
    }

    scaleBarEl.style.visibility = 'visible';
    scaleBarLine.style.width = Math.round(bestLy / lyPerPx) + 'px';
    scaleBarLabel.textContent = bestLy === 69
      ? '69 ly (1 map unit)'
      : bestLy.toLocaleString() + ' ly';
  }

  const lastCamPos = new THREE.Vector3();
  const lastCamQuat = new THREE.Quaternion();

  let fpsFrames = 0, fpsTime = 0, fpsDisplay = 0;
  let hudDirty = true;
  showCoordsCheckbox.addEventListener('change', () => { hudDirty = true; });
  showFpsCheckbox.addEventListener('change', () => { hudDirty = true; });

  let lastFrameTime = performance.now();

  /* setAnimationLoop(null) isn't enough: Three.js keeps its internal loop ticking */
  const canPark = typeof renderer._animation?.stop === 'function';
  let loopParked = false;
  function wakeLoop() {
    if (!loopParked) return;
    loopParked = false;
    requestAnimationFrame(() => {
      /* The perf watchdog and timer must not count the idle gap as one huge frame */
      lastFrameTime = performance.now();
      timer.reset();
      renderer._animation.start();
    });
  }
  showCoordsCheckbox.addEventListener('change', wakeLoop);
  showFpsCheckbox.addEventListener('change', wakeLoop);

  function animate(timestamp) {
    const now = performance.now();
    if (ui.getViewMode() === '3d') perfMonitor.sample(now - lastFrameTime);
    lastFrameTime = now;

    timer.update(timestamp);
    const delta = Math.min(timer.getDelta(), 0.1);

    fpsFrames++;
    fpsTime += delta;
    if (fpsTime >= 0.5) {
      fpsDisplay = Math.round(fpsFrames / fpsTime);
      fpsFrames = 0;
      fpsTime = 0;
      hudDirty = true;
    }

    if (hudDirty) { updateHUD(); hudDirty = false; }

    if (!rotationPaused) rotationTime += delta;

    if (ui.getViewMode() === '2d') {
      const busy = ui.frame2d(delta, rotationTime, !rotationPaused, cinemaMode);
      if (!busy && rotationPaused && canPark) {
        updateHUD();
        loopParked = true;
        renderer._animation.stop();
      }
      return;
    }

    /* Booth captures must repeat, so its clock never moves */
    const elapsed = booth ? 0 : timer.getElapsed();

    cam.update(delta);
    if (booth) booth.place();
    /* Without this, project() lags a frame and the lens smears as the camera moves */
    cam.camera.updateMatrixWorld();

    const cameraMoved = !lastCamPos.equals(cam.camera.position)
                     || !lastCamQuat.equals(cam.camera.quaternion);
    const worldDirty = cameraMoved || !rotationPaused;
    if (cameraMoved) {
      lastCamPos.copy(cam.camera.position);
      lastCamQuat.copy(cam.camera.quaternion);
      hudDirty = true;
    }

    if (++scaleBarFrame >= 10) {
      scaleBarFrame = 0;
      updateScaleBar();
    }
    bg.update(elapsed, rotationTime, cam.camera.position);
    disk.update(delta, rotationTime);
    nebula.update(delta, rotationTime);
    volumetric.update(elapsed, rotationTime, cinemaMode);
    dustTorus.update(elapsed, rotationTime, cam.camera, cinemaMode);
    storm.update(elapsed, rotationTime);
    /* No camera position in the booth, because belt drift runs on wall-clock ramps */
    asteroids.update(delta, rotationTime, booth ? null : cam.camera.position, cam.camera);
    audio.update();
    if (museActive) museAudio.updateDistance(cam.camera.position.length());

    const lod = computeLOD(cam.camera);
    const detail = !compositorForced || cinemaMode || museActive ? 1
      : 1 - smoothstep(BH_NEAR_DIST, BH_FAR_DIST, cam.camera.position.length());
    const lodFactor = cinemaMode || museActive ? 1 : lod * detail;
    bh.update(rotationTime, lodFactor, cam.camera);

    systems.update(delta, rotationTime, lodFactor, worldDirty, trackedId, cinemaMode, cam.camera.position);
    /* After systems.update(), which moves the bodies ships dock at */
    ships.update(elapsed, rotationTime);

    if (trackedId) {
      const wp = systems.getBodyWorldPos(trackedId);
      if (wp) {
        if (trackedLastPos) {
          cam.camera.position.x += wp.x - trackedLastPos.x;
          cam.camera.position.y += wp.y - trackedLastPos.y;
          cam.camera.position.z += wp.z - trackedLastPos.z;
          cam.camera.updateMatrixWorld();
        }
        cam.controls.target.set(wp.x, wp.y, wp.z);
        trackedLastPos = { x: wp.x, y: wp.y, z: wp.z };
      } else {
        trackedId = null;
        trackedLastPos = null;
        cam.controls.enablePan = true;
        cam.setTrackMode(false);
        ui.setTracking(false);
        systems.hideOrbits();
      }
    }

    backdrop.render(cam.camera);
    const screenPos = projectToScreen(cam.camera);
    const lens = compositor.lensStrength(cam.camera, screenPos) * detail;
    compositor.render(scene, cam.camera, screenPos, systems.markerScene, lens);

    if (worldDirty || systems.needsLabelRender) {
      systems.labelRenderer.render(scene, cam.camera);
      systems.needsLabelRender = false;
    }
  }

  function updateHUD() {
    let text = '';
    if (showFpsCheckbox.checked) {
      text = 'FPS: ' + fpsDisplay;
      const ql = perfMonitor.getLevel();
      if (ql > 0) text += ' \u00b7 Q' + ql;
    }
    if (showCoordsCheckbox.checked && !cinemaMode && !museActive) {
      let coords = '';
      if (ui.getViewMode() === '2d') {
        coords = mapCoords();
      } else {
        const cp = cam.camera.position;
        coords = 'X: ' + cp.x.toFixed(1) + '  Y: ' + cp.y.toFixed(1) + '  Z: ' + cp.z.toFixed(1);
      }
      if (coords) text += (text ? '  \u00b7  ' : '') + coords;
    }
    if (text !== readoutText) {
      readoutText = text;
      writeReadout(readoutEl, text);
    }
  }

  let trackedId = null;
  let trackedLastPos = null;

  /* 2.5 mirrors MARKER_RADIUS in systems.js */
  function bodyVisualRadius(id) {
    const meta = systems.getBodyMeta(id);
    if (!meta) return 2;
    const extraScale = meta.mkRadius || meta.planetRadius || 1;
    return 2.5 * meta.instanceScale * extraScale;
  }

  systems.initClickDetection(renderer.domElement, (result) => {
    if (museActive) return;

    if (result.button === 2) {
      if (result.type === 'select') {
        trackedId = result.bodyId;
        trackedLastPos = null;
        cam.controls.enablePan = false;
        cam.setTrackMode(true, bodyVisualRadius(result.bodyId));
        ui.setTracking(true, result.bodyId);
        systems.showOrbitsForBody(result.bodyId);
        /* selectBody records its step, but 3D tracking doesn't select */
        ui.recordNaviStep(result.bodyId);
      } else {
        trackedId = null;
        trackedLastPos = null;
        cam.controls.enablePan = true;
        cam.setTrackMode(false);
        ui.setTracking(false);
        systems.hideOrbits();
      }
      return;
    }

    if (result?.type === 'select') {
      ui.selectBody(result.bodyId);
    } else if (result?.type === 'deselect') {
      ui.deselectBody();
    }
  });

  renderer.domElement.addEventListener('pointerdown', (e) => {
    if (e.button === 1 && trackedId) {
      e.preventDefault();
      e.stopPropagation();
      cam.snapToOrbit();
    }
  }, true);

  ui.init(systems.getData(), {
    onSelect: (id, body) => {
      systems.setSelectedId(id);
    },
    onDeselect: () => {
      systems.setSelectedId(null);
    },
    onViewChange: () => {
      wakeLoop();
      applyVolume();
    },
    onFlyTo: (id) => {
      if (museActive) return;
      const wp = systems.getBodyWorldPos(id);
      if (!wp) return;
      const target = new THREE.Vector3(wp.x, wp.y, wp.z);
      cam.flyTo(target);
      trackedId = id;
      trackedLastPos = { x: wp.x, y: wp.y, z: wp.z };
      cam.controls.enablePan = false;
      cam.setTrackMode(true, bodyVisualRadius(id));
      ui.setTracking(true, id);
      systems.showOrbitsForBody(id);
    },
    onUntrack: () => {
      trackedId = null;
      trackedLastPos = null;
      cam.controls.enablePan = true;
      cam.setTrackMode(false);
      ui.setTracking(false);
      systems.hideOrbits();
    },
    onWake2D: () => wakeLoop(),
    onResetView: () => {
      if (museActive) return;
      trackedId = null;
      trackedLastPos = null;
      cam.controls.enablePan = true;
      cam.setTrackMode(false);
      ui.setTracking(false);
      systems.hideOrbits();
      systems.setSelectedId(null);
      cam.flyHome();
    }
  }, systems);

  const boothParams = parseBoothParams(location.search);
  let booth = null;
  if (boothParams) {
    booth = createBooth(boothParams, {
      systems, camera: cam.camera, controls: cam.controls, visualRadius: bodyVisualRadius
    });
    rotationPaused = true;
    rotationTime = boothParams.t;
    perfMonitor.setBypass(true);
    /* Derelicts scatter differently on every load */
    ships.setVisible(false);
  }

  /* Compiles both compose materials up front, and a lodFactor of 0.2 draws the far billboard and the disk together */
  bh.update(0, 0.2, cam.camera);
  for (const lens of [1, 0]) compositor.render(scene, cam.camera, projectToScreen(cam.camera), systems.markerScene, lens);

  updateScaleBar();
  renderer.setAnimationLoop(animate);

  liftLoadingScreen();
  systems.startRivers();
}

init().catch(err => {
  console.error('Galaxy init failed:', err);
  if (window.gxBoot) window.gxBoot.fail(err);
});
