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
import { clock, showReadout } from './session.js';

const _bhScreen = new THREE.Vector3();
const _bhScreen2 = new THREE.Vector2();

function safeGet(key) { try { return localStorage.getItem(key); } catch { return null; } }
function safeSet(key, value) { try { localStorage.setItem(key, value); } catch {} }
function safeRemove(key) { try { localStorage.removeItem(key); } catch {} }

/* By quality level: [share of the screen's pixel ratio, floor] */
const RATIO_STEPS = [[1, 1], [0.75, 0.85], [0.5, 0.7], [0.4, 0.55]];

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
  /* Y flips to match the compose shader's UVs */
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

export async function createView3D(options) {
  let dispose = null;
  try {
    return await buildView3D(options, (fn) => { dispose = fn; });
  } catch (e) {
    dispose?.();
    throw e;
  }
}

/* Resolves with the view asleep. onLost can run during the build or after it. */
async function buildView3D({ data, adapter, forceWebGL, pose, onLost }, setDispose) {
  const container = document.querySelector('.experience');
  const progress = createLoadingTracker(13);
  const listeners = new AbortController(), { signal } = listeners;
  let asleep = true, disposed = false, woken = false;

  const cleanups = [() => listeners.abort()];
  /* Runs at once if the view is gone, since a build can outlive its device */
  const onDispose = (fn) => { if (disposed) fn(); else cleanups.push(fn); };
  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const fn of cleanups) try { fn(); } catch (e) { console.warn('Galaxy 3D cleanup:', e); }
  }
  setDispose(dispose);
  function lose() {
    if (disposed) return;
    dispose();
    onLost();
  }

  /* Three.js r188 requests no limits, so its device gets the 8192 floor on every GPU */
  const adapterMaxTex = adapter?.limits.maxTextureDimension2D ?? 0;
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
  onDispose(() => {
    renderer._animation?.stop();
    renderer.domElement.remove();
  });
  await renderer.init();
  if (renderer.backend.device) {
    batchUploads(renderer.backend.device);
    /* Not renderer.onDeviceLost, which skips a device that was destroyed */
    renderer.backend.device.lost.then(lose);
  }
  renderer.domElement.addEventListener('webglcontextlost', lose, { signal });

  const scene = new THREE.Scene();
  const cam = createCamera(renderer);
  onDispose(cam.dispose);
  const compositor = await createCompositor(renderer);

  const warmStep = async () => {
    backdrop.render(cam.camera);
    renderer.setRenderTarget(compositor.target);
    renderer.render(scene, cam.camera);
    renderer.setRenderTarget(null);
    await new Promise(r => setTimeout(r, 0));
  };

  const timer = new THREE.Timer();
  timer.connect(document);

  const gl = renderer.backend?.gl;
  console.log('Galaxy renderer: ' + (gl ? 'WebGL2 fallback' : 'WebGPU'));

  progress();
  const lightmap = await new THREE.TextureLoader().loadAsync('galaxy/textures/galaxy-light.webp');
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
  const systems = await createSystems(data, scene, cam.camera, renderer);
  onDispose(() => systems.labelRenderer.domElement.remove());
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
  let streaks = null;
  const dropStreaks = () => {
    streaks?.dispose();
    streaks = null;
  };
  onDispose(dropStreaks);
  async function loadStreaks() {
    const { createStreaks } = await import('./arrive-streaks.js');
    if (disposed) return;
    dropStreaks();
    const made = await createStreaks(renderer, cam.camera, systems.markerScene, compositor.target, disk.mesh.geometry, cam.controls.target);
    if (disposed) made.dispose();
    else streaks = made;
  }
  if (document.documentElement.classList.contains('gx-warp')) await loadStreaks().catch((e) => console.warn('No landing streaks:', e));
  progress();

  let masterVolume = 0.5;
  const volumeSlider = document.getElementById('volume-slider');

  function applyVolume() {
    if (museActive) {
      audio.setGain(0);
      museAudio.setVolume(masterVolume);
    } else {
      audio.setGain(asleep ? 0 : masterVolume);
    }
  }

  volumeSlider.addEventListener('input', () => {
    masterVolume = parseInt(volumeSlider.value) / 100;
    if (muted) { muted = false; volumeLabel.classList.remove('gx-muted'); }
    applyVolume();
  }, { signal });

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
  }, { signal });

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
  }, { signal });

  function setFancy(on) {
    volumetricActive = fancyCheckbox.checked = on;
    if (on) {
      /* The first enable bakes the volumes, so the sprites stay until then */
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
  }, { signal });

  const ASTEROID_TIERS = ['q0', 'q1', 'q2', 'q3'];
  const perfMonitor = createPerfMonitor((level, direction, p95) => {
    renderer.setPixelRatio(pixelRatioAt(level));
    compositor.resize();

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

  let rotationPaused = clock.paused;
  let rotationTime = clock.time;
  function syncClock() {
    rotationPaused = clock.paused;
    rotationTime = clock.time;
  }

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
  }, { signal });

  if (fovReset) fovReset.addEventListener('click', () => {
    setHFov(DEFAULT_HFOV);
    safeRemove(FOV_KEY);
  }, { signal });

  let museActive = false;
  const museAudio = createMuseAudio();
  const museBtn = document.getElementById('btn-muse');

  preloadMuse();
  applyVolume();

  function toggleMuse() {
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
  }
  museBtn.addEventListener('click', toggleMuse, { signal });
  onDispose(() => {
    if (museActive) toggleMuse();
    audio.setGain(0);
  });

  const showCoordsCheckbox = document.getElementById('show-coords');
  const showFpsCheckbox = document.getElementById('show-fps');

  let staleSize = false;
  function resizeView() {
    staleSize = asleep;
    if (asleep) return;
    cam.resize();
    setHFov(storedHFov());
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.setPixelRatio(pixelRatioAt(perfMonitor.getLevel()));
    compositor.resize();
    if (bh.resize) bh.resize();
    systems.resize();
    if (arrival && arrival.flight.began !== null) streaks?.fade();
  }
  window.addEventListener('resize', resizeView, { signal });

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
  showCoordsCheckbox.addEventListener('change', () => { hudDirty = true; }, { signal });
  showFpsCheckbox.addEventListener('change', () => { hudDirty = true; }, { signal });

  let lastFrameTime = performance.now();
  /* A paused view keeps drawing this long, so close-ups and hyperlanes fade in */
  const SETTLE_MS = 800;
  let lastStamp = 0;
  let settleUntil = 0;

  function animate(timestamp) {
    /* Three.js restarts its loop on any render, background shader warm-ups included */
    if (asleep) { renderer._animation.stop(); return; }
    const now = performance.now();
    perfMonitor.sample(now - lastFrameTime);
    lastFrameTime = now;

    /* wake()'s frame has no timestamp, and the next one's can lie behind it */
    lastStamp = Math.max(timestamp ?? now, lastStamp);
    timer.update(lastStamp);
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

    if (arrival) watchArrival();
    if (!rotationPaused) rotationTime += delta;
    clock.time = rotationTime;

    /* Booth captures must repeat */
    const elapsed = booth ? 0 : timer.getElapsed();

    const slid = cam.update(delta);
    if (booth) booth.place();
    /* Without this, project() lags a frame and the lens smears */
    cam.camera.updateMatrixWorld();

    const cameraMoved = !lastCamPos.equals(cam.camera.position)
                     || !lastCamQuat.equals(cam.camera.quaternion);
    const worldDirty = cameraMoved || slid || !rotationPaused || now < settleUntil;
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
    /* Belt drift runs on wall-clock ramps, so the booth passes no camera */
    asteroids.update(delta, rotationTime, booth ? null : cam.camera.position, cam.camera);
    audio.update();
    if (museActive) museAudio.updateDistance(cam.camera.position.length());

    const lodFactor = cinemaMode || museActive ? 1 : computeLOD(cam.camera);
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

    if (streaks && !streaks.update(rotationTime)) dropStreaks();
    backdrop.render(cam.camera);
    const screenPos = projectToScreen(cam.camera);
    const lens = compositor.lensStrength(cam.camera, screenPos);
    compositor.render(scene, cam.camera, screenPos, systems.markerScene, lens);

    if ((worldDirty || systems.needsLabelRender) && !arrival?.hidden) {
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
      const cp = cam.camera.position;
      text += (text ? '  \u00b7  ' : '') + 'X: ' + cp.x.toFixed(1) + '  Y: ' + cp.y.toFixed(1) + '  Z: ' + cp.z.toFixed(1);
    }
    showReadout(text);
  }

  let trackedId = null;
  let trackedLastPos = null;

  /* 2.5 mirrors MARKER_RADIUS in galaxy-data.js */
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
      const wp = systems.getBodyWorldPos(result.bodyId);
      if (wp) cam.reveal(wp, bodyVisualRadius(result.bodyId));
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

  function track(id, wp) {
    trackedId = id;
    trackedLastPos = { x: wp.x, y: wp.y, z: wp.z };
    cam.controls.enablePan = false;
    cam.setTrackMode(true, bodyVisualRadius(id));
    systems.showOrbitsForBody(id);
  }

  function untrack() {
    trackedId = null;
    trackedLastPos = null;
    cam.controls.enablePan = true;
    cam.setTrackMode(false);
    systems.hideOrbits();
  }

  function flyTo(id) {
    if (museActive) return;
    const wp = systems.getBodyWorldPos(id);
    if (!wp) return;
    cam.flyTo(new THREE.Vector3(wp.x, wp.y, wp.z));
    track(id, wp);
    ui.setTracking(true, id);
  }

  function resetView() {
    if (museActive) return;
    untrack();
    ui.setTracking(false);
    systems.setSelectedId(null);
    cam.flyHome();
  }

  /* world units; mirrors flyTo's default distance in camera.js */
  const VISIT_DIST = 30;
  function placeCamera(id) {
    const wp = id && systems.getBodyWorldPos(id), { target } = cam.controls, { position } = cam.camera;
    if (!wp) {
      if (id) ui.setTracking(false);
      if (trackedId) untrack();
      return;
    }
    if (id === trackedId && trackedLastPos) position.sub(trackedLastPos).add(wp);
    else position.sub(wp).setLength(VISIT_DIST).add(wp);
    target.copy(wp);
    track(id, wp);
  }

  if (pose) {
    cam.restorePose(pose);
    if (pose.trackedId && systems.getBodyWorldPos(pose.trackedId)) track(pose.trackedId, cam.controls.target);
  }

  /* A river map that lands as the view opens stalls Firefox for a second */
  const RIVER_WAIT_MS = 4000;
  let riverTimer = 0;
  const startRivers = () => {
    clearTimeout(riverTimer);
    riverTimer = setTimeout(systems.startRivers, RIVER_WAIT_MS);
  };

  /* Share of the flight before names and controls show */
  const ARRIVAL_BARE = 0.8;
  /* Before this share the warp covers the map, so input skips to the end */
  const ARRIVAL_COVERED = 0.06;
  let arrival = null;

  function arrive() {
    const flight = cam.holdFar(), input = new AbortController();
    if (!flight) return null;
    const shown = [systems.labelRenderer.domElement, document.querySelector('.gx-ui')];
    let land;
    const mine = arrival = {
      flight, hidden: true, over: false, gone: false, onEnd: null,
      landed: new Promise((resolve) => { land = resolve; }),
      start(at, warp) {
        streaks?.begin(flight, warp, rotationTime, !rotationPaused);
        flight.start(at);
      },
      drop() { if (flight.began === null) { flight.land(); mine.finish(); } },
      view: () => arrivalView(flight),
      show() {
        if (!mine.hidden) return;
        mine.hidden = false;
        systems.needsLabelRender = true;
        for (const el of shown) {
          el.style.visibility = el.style.opacity = '';
          el.animate({ opacity: [0, 1] }, { duration: 500, easing: 'ease-out' });
        }
      },
      /* gone: the 3D view is leaving the screen, so the warp's pictures go at once */
      finish(gone = false) {
        if (arrival !== mine) return;
        arrival = null;
        mine.over = true;
        mine.gone = gone;
        mine.show();
        input.abort();
        perfMonitor.setBypass(cinemaMode || museActive);
        if (!asleep) startRivers();
        if (gone || flight.began === null) dropStreaks();
        else streaks?.fade();
        land();
        mine.onEnd?.(gone);
      }
    };
    function cut(e) {
      if (flight.began === null || flight.done < ARRIVAL_COVERED) flight.land();
      else flight.cut();
      mine.finish();
      if (e.type !== 'pointerdown') return;
      /* A tap that only ends the flight must not pick a place */
      systems.setClickDisabled(true);
      for (const type of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(type, () => setTimeout(() => systems.setClickDisabled(museActive)), { once: true, signal });
    }
    /* The scale bar overrides an inherited visibility, so opacity hides it too */
    for (const el of shown) Object.assign(el.style, { visibility: 'hidden', opacity: '0' });
    perfMonitor.setBypass(true);
    clearTimeout(riverTimer);
    for (const type of ['pointerdown', 'wheel', 'keydown']) window.addEventListener(type, cut, { capture: true, passive: true, signal: input.signal });
    return mine;
  }

  /* CSS px and world units, seen from the camera */
  function arrivalView({ ms, near, far, times }) {
    const { elements: p } = cam.camera.projectionMatrix, { innerWidth: w, innerHeight: h } = window;
    const turn = cam.camera.quaternion.clone().invert(), seen = (v) => v.applyQuaternion(turn).toArray();
    return {
      ms, near, far, times,
      focal: p[5] * h / 2, shift: [-p[8] * w / 2, p[9] * h / 2],
      x: seen(new THREE.Vector3(1, 0, 0)), z: seen(new THREE.Vector3(0, 0, 1)), up: seen(new THREE.Vector3(0, 1, 0)),
      middle: seen(cam.controls.target.clone().negate())
    };
  }

  function watchArrival() {
    const { done, over } = arrival.flight;
    if (done >= ARRIVAL_BARE) arrival.show();
    if (over) arrival.finish();
  }

  function wake({ selectedId, trackedId: id, arriving = false }) {
    asleep = false;
    cam.setAwake(true);
    audio.setAwake(true);
    startRivers();
    if (staleSize) resizeView();
    if (!booth) {
      syncClock();
      systems.placeBodies(rotationTime);
      placeCamera(id);
    }
    const flight = arriving ? arrive() : null;
    if (!flight) dropStreaks();
    systems.setSelectedId(selectedId);
    applyVolume();
    hudDirty = true;
    updateScaleBar();
    /* Time asleep must not count as one huge frame */
    lastFrameTime = performance.now();
    settleUntil = lastFrameTime + SETTLE_MS;
    if (woken) timer.reset();
    woken = true;
    /* Draws a frame before it returns */
    renderer._animation.start();
    return flight;
  }

  function rest() {
    cam.setAwake(false);
    arrival?.finish(true);
    systems.setClickDisabled(museActive);
    audio.setAwake(false);
    clearTimeout(riverTimer);
  }
  onDispose(rest);

  function sleep() {
    asleep = true;
    rest();
    applyVolume();
    /* setAnimationLoop(null) leaves Three.js's internal loop ticking */
    renderer._animation.stop();
  }

  /* On the way in, the place the flight is going to */
  const getPose = () => ({ position: (arrival && !arrival.flight.over ? arrival.flight.offset.clone().add(cam.controls.target) : cam.camera.position).toArray(), target: cam.controls.target.toArray(), trackedId });

  const boothParams = parseBoothParams(location.search);
  let booth = null;
  if (boothParams) {
    booth = createBooth(boothParams, {
      systems, camera: cam.camera, controls: cam.controls, visualRadius: bodyVisualRadius
    });
    rotationPaused = true;
    rotationTime = boothParams.t;
    perfMonitor.setBypass(true);
    ships.setVisible(false);
  }

  /* Compiles both compose materials; a lodFactor of 0.2 draws the far billboard and the disk together */
  bh.update(0, 0.2, cam.camera);
  for (const lens of [1, 0]) compositor.render(scene, cam.camera, projectToScreen(cam.camera), systems.markerScene, lens);

  await renderer.setAnimationLoop(animate);
  renderer._animation.stop();
  if (disposed) throw new Error('The graphics device was lost during the build');

  return {
    wake, sleep, dispose, syncClock, getPose, flyTo, resetView, setFocus: cam.setFocus,
    setSelected: (id) => systems.setSelectedId(id)
  };
}
