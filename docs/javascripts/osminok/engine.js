import * as THREE from 'three/webgpu';
import {
  createRenderer, backendOf, Clock, createCamera, fitCamera, createLightBuffer, PX_PER_M, WATER, CURRENT, uTextDist,
} from './core/index.js';
import {
  createWater, WATER_KNOBS, WATER_LIMITS, knobReset, SNOW, BUBBLES, MURK, STRATA, SHAFTS, GLOWFOG, GLOW, AFTER_MURK,
} from './water/index.js';
import { createSky, SKY_KNOBS } from './sky/index.js';
import { createCast, SPECIES, densityOf } from './critters/index.js';
import { TIERS, createGovernor } from './quality.js';
import { createPanel } from './panel.js';

const SURFACE_ROW = 0.66; // share of innerHeight at the gauge depth, home + scrollY / 10 (osminok.js reads the same)
const WARM_AFTER = 3; // frames: the first builds the sea's FFT chop, the second bakes the glowspiral impostors
const GLIDE_MS = 2500;
const LOSS_WINDOW_MS = 60000;
const LOSS_LIMIT = 3;
const WET_MARGIN = 0.5; // m past the line before the view counts as crossing it, so a crest's edge can't flicker the state
const DESTROY_WAIT_MS = 10000;

/* The canvas sits under the lifted page so Dark Reader's body background can't bury it */
const STYLE = `
#osm-next-canvas { position: fixed; inset: 0 auto auto 0; inline-size: 100vw; block-size: 100lvh; z-index: 0; pointer-events: none; display: block; }
#osm-next-canvas[hidden] { display: none; }
body:has(.osminok-next) .md-container { position: relative; z-index: 1; }
`;

/* Manual quality picks live in `overrides` and critter tuning in `cast*`, so a rebuild after context loss keeps them */
const S = (window.__osmNext ||= {
  inits: 0, disposes: 0, losses: 0, reattaches: 0, pages: 0, lossTimes: [],
  gen: 0, engine: null, building: false, failed: '', error: '', home: 0, glide: null,
  tier: 0, settled: false, pinned: false, overrides: {}, lightGain: 1, glows: false, hold: false, frames: [], depth: 0, copied: '',
  castOff: [], castKnobs: {}, castAll: false, skyKnobs: {}, warm: '', ready: false, retry: 0,
  phase: null, // the dive's air-sea phase, carried across sky and renderer rebuilds
});
/* Behind the Dive! overlay only the stars, then the aurora, fade in, dimmed and slowed; s unless noted */
const PRELUDE_DEFAULTS = { dim: 0.8, auroraSpeed: 0.25, starsWait: 0.8, starsIn: 2.5, auroraDelay: 1.5, auroraIn: 3, reveal: 1.2, ease: 4 };
S.preludeKnobs ??= { ...PRELUDE_DEFAULTS };

/* CSS px; the canvas ignores input, so the window listens. A hovering mouse counts, and a finger while down. */
const pointer = { x: 0, y: 0, active: false };
const onPointerMove = (e) => {
  if (e.pointerType === 'touch') return;
  pointer.x = e.clientX; pointer.y = e.clientY; pointer.active = true;
};
const onPointerOut = (e) => { if (e.pointerType !== 'touch' && !e.relatedTarget) pointer.active = false; };
// Touch events keep coming while the page scrolls under the finger; pointer events cancel when scrolling starts
const onTouch = (e) => {
  const t = e.touches[0];
  pointer.active = !!t;
  if (t) { pointer.x = t.clientX; pointer.y = t.clientY; }
};
const INPUT = [['pointermove', onPointerMove], ['pointerout', onPointerOut], ['touchstart', onTouch], ['touchmove', onTouch], ['touchend', onTouch], ['touchcancel', onTouch]];

const marker = () => document.querySelector('.osminok-next');
const onOsminok = () => !!document.querySelector('.osminok-ocean');
const setLive = (on) => {
  document.body.classList.toggle('osm-next-live', on);
  if (!on) document.body.classList.remove('osm-next-under');
};

function overlayUp() {
  const o = document.getElementById('dive-overlay');
  return !!o && !o.classList.contains('dive-overlay--hidden');
}

function homeNow(now) {
  const g = S.glide;
  if (!g) return S.home;
  const t = Math.min(1, Math.max(0, (now - g.start) / GLIDE_MS));
  if (t >= 1) S.glide = null;
  return g.from + (g.to - g.from) * t * t * (3 - 2 * t);
}

/* Assigning a canvas's width or height clears its drawing buffer even when unchanged, and phone URL bars fire resize */
function resize() {
  const E = S.engine;
  if (!E || E.canvas.hidden || !E.canvas.isConnected) return;
  const w = E.canvas.clientWidth || innerWidth, h = E.canvas.clientHeight || innerHeight;
  const ratio = Math.min(devicePixelRatio, 2) * E.scale;
  if (w !== E.cssW || h !== E.cssH || ratio !== E.ratio) {
    E.cssW = w; E.cssH = h; E.ratio = ratio;
    E.renderer.setDrawingBufferSize(w, h, ratio);
  }
  const px = E.renderer.getDrawingBufferSize(E.px);
  const key = `${px.x}×${px.y}÷${E.light.div}`;
  if (key !== E.lightKey) { E.lightKey = key; E.light.resize(px.x, px.y); }
}

const clamp01 = (x) => Math.min(1, Math.max(0, x));
const ease = (x) => x * x * (3 - 2 * x);

/* The prelude's black lifts on Dive! and comes back with the overlay; `mix` runs 0 (prelude look) to 1 (full) */
function prelude(E, dt) {
  const P = S.preludeKnobs, st = E.pre, u = E.sky.uniforms, up = overlayUp();
  // A page that opens with no overlay up skips the prelude
  if (st.cover === null) Object.assign(st, up ? { cover: 1, mix: 0, t: 0 } : { cover: 0, mix: 1, t: Infinity });
  // The fade waits out the warm-up's blocking part; WebGL2 without parallel compile blocks for all of it
  const hold = up && (E.warmIn > 0 || (!E.parallel && !(S.warm && E.warming === 0)));
  if (!hold) st.t += dt;
  // A held prelude stands still, twinkle included, so a blocking compile shows no hitch
  E.clock.scale = hold ? 0 : 1;
  E.held = hold;
  st.cover = clamp01(st.cover + (up ? dt : -dt) / Math.max(P.reveal, 0.01));
  st.mix = clamp01(st.mix + (up ? -dt : dt) / Math.max(P.ease, 0.01));
  const m = ease(st.mix), bright = P.dim + (1 - P.dim) * m;
  u.starGain.value = ease(clamp01((st.t - P.starsWait) / Math.max(P.starsIn, 0.01))) * bright;
  u.auroraGain.value = ease(clamp01((st.t - P.starsWait - P.auroraDelay) / Math.max(P.auroraIn, 0.01))) * bright;
  u.preludeCover.value = ease(st.cover);
  E.sky.state.auroraRate = hold ? 0 : P.auroraSpeed + (1 - P.auroraSpeed) * m;
}

const castDensity = () => S.overrides.cast ?? densityOf(TIERS[S.tier].name);

/* Applied at the start of the next frame without a warm-up running: a mid-frame swap would draw a sky whose
   offscreen passes never ran, and a swap mid-warm-up disposes meshes compileAsync is still building */
function requestTier(i) {
  S.tier = i;
  if (S.engine) S.engine.pendingTier = i;
}

function applyTier(i) {
  const E = S.engine;
  if (!E) return;
  const t = TIERS[i], o = S.overrides;
  E.water.setDensity({ snow: t.snow, bubbles: t.bubbles, murk: t.murk, ...o.density });
  E.cast.setQuality(castDensity());
  if (E.sky.state.tier !== t.name) swapSky(E, t.name);
  E.scale = o.scale ?? t.scale;
  E.light.div = o.lightDiv ?? t.lightDiv;
  resize();
}

/* r184's Animation.start() runs one frame synchronously with no timestamp */
function frame(now = performance.now()) {
  const E = S.engine;
  if (!E) return;
  // A page swap that skipped document$ leaves the loop running on the wrong page
  if (!marker()) { queueMicrotask(sync); return; }
  if (!E.canvas.isConnected) { document.body.prepend(E.canvas); S.reattaches++; }
  if (E.pendingTier !== null && E.warming === 0) {
    const i = E.pendingTier;
    E.pendingTier = null;
    applyTier(i);
  }
  const dtMs = E.lastNow === null ? 0 : now - E.lastNow;
  E.lastNow = now;
  const dt = E.clock.tick(now);
  const gaugeDepth = homeNow(now) + scrollY / PX_PER_M;
  const f = E.castFrame;
  f.depth = gaugeDepth + (E.cssH / 2 - SURFACE_ROW * innerHeight) / PX_PER_M;
  f.viewM = E.cssH / PX_PER_M; f.viewW = E.cssW; f.viewH = E.cssH;
  fitCamera(E.camera, E.cssW, E.cssH, f.depth);
  prelude(E, Math.min(dtMs / 1000, 0.1));
  SNOW.eat.value = clamp01(S.eat ?? 0);
  E.sky.update(dt, E.camera);
  const crossing = waterline(E);
  E.water.update(E.camera, dt, f.depth);
  E.cast.update(dt, E.camera, f);
  // Until the warm-up has built every pipeline, only the prelude draws: a first draw of anything else compiles
  // in-frame, which WebGL2 does on the main thread
  const alone = overlayUp() && !(S.warm && E.warming === 0 && E.warmIn === 0 && E.pendingTier === null);
  const preludeParent = alone ? E.preludeScene : E.scene;
  if (E.sky.preludeGroup.parent !== preludeParent) preludeParent.add(E.sky.preludeGroup);
  if (!alone) E.sky.render(E.renderer);
  // Skipped while warming or drawing the prelude alone: neither frame time says anything about the hardware
  if (E.warming === 0 && !alone) E.governor.push(dtMs, overlayUp(), gaugeDepth);
  S.settled = E.governor.settled;
  if (dtMs > 0 && dtMs < 1000) { S.frames.push(dtMs); if (S.frames.length > 240) S.frames.shift(); }
  if (!alone) renderLight(E);
  E.renderer.render(alone ? E.preludeScene : E.scene, E.camera);
  S.depth = gaugeDepth;
  if (!E.live) { E.live = true; setLive(true); }
  // After setLive, which osminok.js checks before it takes the event
  if (crossing) dispatchEvent(new CustomEvent('osminok:waterline', { detail: crossing }));
  if (E.warmIn > 0 && --E.warmIn === 0) warm(E);
  S.ready = !!S.warm && E.warming === 0 && E.warmIn === 0 && E.pendingTier === null && E.governor.verdict;
}

/* Only the latest scheduled warm-up may publish S.warm */
function scheduleWarm(E) {
  E.warmIn = WARM_AFTER;
  E.warmGen++;
  S.warm = '';
}

const attempt = (fn) => { try { return fn(); } catch (e) { return Promise.reject(e); } };

/* Builds every render and compute pipeline behind the Dive! overlay, hidden meshes included, so the descent never meets a new shader.
   Follows ice.compile(): visibility is forced and restored around compileAsync's synchronous part. */
async function warm(E) {
  const gen = E.warmGen, t0 = performance.now(), r = E.renderer;
  E.warming++;
  let failed = null;
  try {
    const restore = [];
    const force = (root) => root.traverse((o) => {
      restore.push([o, o.visible, o.frustumCulled]);
      o.visible = true;
      o.frustumCulled = false;
    });
    const target = r.getRenderTarget(), face = r.getActiveCubeFace(), mip = r.getActiveMipmapLevel();
    const { depth, stencil } = r;
    const jobs = [];
    // The prelude draws alone while this runs; compiling it inside the scene too spares the handover frame
    const pg = E.sky.preludeGroup, pgParent = pg.parent;
    try {
      E.scene.add(pg);
      force(E.scene);
      force(E.light.scene);
      force(E.light.causticScene);
      E.scene.updateMatrixWorld(true);
      E.light.scene.updateMatrixWorld(true);
      E.light.causticScene.updateMatrixWorld(true);
      jobs.push(r.compileAsync(E.scene, E.camera));
      // r184's compileAsync takes depth and stencil from the renderer, render() from the target (as compileQuad in sky/common.js)
      for (const [scene, rt] of [[E.light.scene, E.light.target], [E.light.causticScene, E.light.causticTarget]]) {
        r.depth = rt.depthBuffer;
        r.stencil = rt.stencilBuffer;
        r.setRenderTarget(rt);
        jobs.push(r.compileAsync(scene, E.camera));
      }
    } finally {
      pgParent?.add(pg);
      r.setRenderTarget(target, face, mip);
      r.depth = depth;
      r.stencil = stencil;
      for (const [o, visible, culled] of restore) {
        o.visible = visible;
        o.frustumCulled = culled;
      }
    }
    // The sky's offscreen passes (cut line, clouds, FFT chop) sit outside both scenes
    jobs.push(attempt(() => E.cast.compile(r)), attempt(() => E.sky.compile?.(r)));
    const bad = (await Promise.allSettled(jobs)).find((j) => j.status === 'rejected');
    if (bad) failed = bad.reason ?? 'rejected';
  } catch (e) {
    failed = e ?? 'threw';
  } finally {
    E.warming--;
  }
  if (E.warming === 0) E.onIdle?.();
  if (S.engine !== E || gen !== E.warmGen) return;
  if (failed) console.warn('[osminok] warm-up:', failed);
  S.warm = failed ? 'failed' : `${Math.round(performance.now() - t0)} ms`;
  E.governor.reset();
}

/* Sets body class `osm-next-under` and returns the `osminok:waterline` detail, or null. Wet or dry follows the line;
   kind is plunge or surface exactly when the sky's air-sea phase changes, and every change has one. */
function waterline(E) {
  const st = E.sky.state;
  // A fresh page or resume adopts the sky's phase silently
  const turned = E.phase !== null && st.phase !== E.phase;
  E.phase = S.phase = st.phase;
  const depth = -E.camera.position.y, line = -E.sky.heightAt(0, -uTextDist.value);
  // A phase change overrides the margin, so the sound lands on the splash frame
  const under = turned ? st.phase === 'sea'
    : E.under === null ? depth >= line : depth > line + (E.under ? -WET_MARGIN : WET_MARGIN);
  let kind = null;
  if (turned) kind = st.phase === 'sea' ? 'plunge' : 'surface';
  // At sea a trough bares the view only briefly, so re-entry muffles; in the air a crest's wash ducks
  else if (under !== E.under) kind = !under ? 'emerge' : E.under !== null && st.phase === 'air' ? 'wash' : 'sink';
  if (under !== E.under) {
    E.under = under;
    document.body.classList.toggle('osm-next-under', under);
  }
  return kind && { under, kind };
}

/* The light buffer renders only while a mesh in either of its scenes shows; emptying them clears it once */
function renderLight(E) {
  const on = E.light.hasVisible();
  if (on || E.lightOn) E.light.render(E.renderer, E.camera);
  E.lightOn = on;
}

/* Takes a published engine or a half-built one; every part is optional */
function destroy(r) {
  try { r.renderer?.setAnimationLoop(null); } catch { /* lost */ }
  try { r.sky?.dispose(); } catch { /* lost */ }
  try { r.cast?.dispose(); } catch { /* lost */ }
  try { r.water?.dispose(); } catch { /* lost */ }
  try { r.light?.dispose(); } catch { /* lost */ }
  try { r.renderer?.dispose(); } catch { /* lost */ }
  r.canvas.remove();
}

function teardown() {
  S.gen++;
  clearTimeout(S.retry);
  Object.assign(S, { warm: '', ready: false, glide: null, frames: [] });
  setLive(false);
  const E = S.engine;
  S.engine = null;
  if (!E) return;
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    destroy(E);
    S.disposes++;
  };
  if (E.warming === 0) { finish(); return; }
  // compileAsync keeps using the renderer between its awaits, so the rest waits for the warm-up to settle
  try { E.renderer.setAnimationLoop(null); } catch { /* lost */ }
  E.canvas.remove();
  E.onIdle = finish;
  setTimeout(finish, DESTROY_WAIT_MS);
}

function fail(reason) {
  S.failed = reason;
  setLive(false);
  console.warn('[osminok] water engine stopped:', reason);
  panel.render();
}

function lost(gen, info) {
  if (gen !== S.gen || !S.engine) return;
  const now = performance.now();
  S.losses++;
  S.lossTimes = S.lossTimes.filter((t) => now - t < LOSS_WINDOW_MS);
  S.lossTimes.push(now);
  S.error = `${info.api} lost: ${info.message || info.reason || '?'}`;
  teardown();
  if (S.lossTimes.length >= LOSS_LIMIT) fail(`device lost ${LOSS_LIMIT}× in a minute`);
  else S.retry = setTimeout(sync, 300);
}

/* The canvas stays off the page until show(), so an abandoned build leaves nothing behind */
async function build() {
  if (S.engine || S.building || S.failed) return;
  const gen = ++S.gen;
  S.building = true;
  const r = { canvas: Object.assign(document.createElement('canvas'), { id: 'osm-next-canvas', hidden: true }) };
  r.canvas.setAttribute('aria-hidden', 'true');
  try {
    r.renderer = await createRenderer({ canvas: r.canvas });
  } catch (e) {
    S.building = false;
    destroy(r);
    if (gen === S.gen) fail(`no renderer: ${e?.message || e}`);
    else sync();
    return;
  }
  S.building = false;
  // A page change during the await bumped gen: drop this build and let sync() decide afresh
  if (gen !== S.gen) {
    destroy(r);
    sync();
    return;
  }
  try {
    const scene = new THREE.Scene();
    r.preludeScene = new THREE.Scene();
    r.preludeScene.background = new THREE.Color(0x000000);
    r.light = createLightBuffer({ div: 4 });
    // Picks the targets' format before the first frame samples them
    r.light.prepare(r.renderer);
    r.light.gain.value = S.lightGain;
    r.scene = scene;
    r.water = createWater({ lightBuffer: r.light });
    scene.add(r.water.group);
    r.light.scene.add(r.water.lightGroup);
    mountSky(r, TIERS[S.tier].name);
    r.cast = createCast({ seed: (S.castSeed ??= crypto.getRandomValues(new Uint32Array(1))[0]), quality: castDensity(), lightBuffer: r.light, renderer: r.renderer });
    scene.add(r.cast.group);
    r.light.scene.add(r.cast.lightGroup);
    const E = Object.assign(r, {
      camera: createCamera(), clock: new Clock(), backend: backendOf(r.renderer),
      scale: 1, cssW: 0, cssH: 0, ratio: 0, px: new THREE.Vector2(), lightKey: '', lightOn: false,
      lastNow: null, live: false, looping: true, attached: false, phase: S.phase, under: null,
      warming: 0, warmIn: WARM_AFTER, warmGen: 0, pendingTier: null, onIdle: null,
      castFrame: { depth: 0, viewM: 0, viewW: 0, viewH: 0, pointer }, castDefaults: castKnobValues(r.cast),
      pre: { cover: null, mix: 0, t: 0 },
    });
    E.parallel = E.renderer.backend.isWebGPUBackend === true || !!E.renderer.backend.gl?.getExtension('KHR_parallel_shader_compile');
    E.governor = createGovernor({ tier: S.tier, onStep: (i) => { requestTier(i); panel.refresh(); } });
    E.governor.settled = S.settled || S.pinned;
    S.engine = E;
    S.inits++;
    E.renderer.onDeviceLost = (info) => lost(gen, info);
    // three ignores a 'destroyed' device, which is what the panel's force-loss produces
    E.renderer.backend.device?.lost.then((info) => {
      if (info.reason === 'destroyed') lost(gen, { api: 'WebGPU', message: info.message, reason: info.reason });
    });
    applyTier(S.tier);
    setGlows(S.glows);
    applyCast(E);
  } catch (e) {
    if (S.engine === r) teardown();
    else destroy(r);
    fail(`build failed: ${e?.message || e}`);
    return;
  }
  panel.refresh();
  sync();
}

/* The dive is exempt from the lore pages' flash limit; the background paints the water column under the line */
function mountSky(r, quality) {
  const sky = createSky({ quality, lightBuffer: r.light, flashes: true, flashLimit: false, underwater: r.water.backdropAt, prelude: true });
  r.skyDefaults ||= sky.knobValues();
  sky.setKnobs(S.skyKnobs);
  sky.state.hold = S.hold;
  // A rebuilt sky starts in the dive's phase, so a crossing during the rebuild still turns it
  if (S.phase) sky.state.phase = S.phase;
  // The plunge burst sits 14–90 m out, mostly inside the murk slabs that would veil it
  sky.group.getObjectByName('osminok-sky-plunge').renderOrder = AFTER_MURK;
  r.sky = sky;
  r.scene.add(sky.group);
  r.light.scene.add(sky.lightGroup);
  if (sky.causticGroup) r.light.causticScene.add(sky.causticGroup);
  r.scene.backgroundNode = sky.background;
}

/* Sky tiers set pool and mesh sizes, so a tier change rebuilds it on the same clock */
function swapSky(E, quality) {
  const old = E.sky, t = old.state.time, motion = old.motion;
  old.group.removeFromParent();
  old.lightGroup.removeFromParent();
  old.causticGroup?.removeFromParent();
  old.preludeGroup.removeFromParent();
  old.dispose();
  mountSky(E, quality);
  E.sky.setTime(t);
  // setTime replays the clock in one step; the carried motion puts the waves, roil, and rain back where they were
  E.sky.motion = motion;
  scheduleWarm(E);
}

const castKnobValues = (cast) => Object.fromEntries(SPECIES.filter((sp) => cast.members[sp.id]).map((sp) => [
  sp.id, Object.fromEntries(sp.knobs.map(([key]) => [key, cast.members[sp.id].uniforms[key].value])),
]));

function applyCast(E) {
  for (const id of S.castOff) E.cast.setEnabled(id, false);
  for (const [id, knobs] of Object.entries(S.castKnobs)) {
    const u = E.cast.members[id]?.uniforms;
    if (u) for (const [key, v] of Object.entries(knobs)) if (u[key]) u[key].value = v;
  }
  E.cast.shared.showAll.value = S.castAll ? 1 : 0;
}

function setGlows(on) {
  S.glows = on;
  S.engine?.water.setGlows(on);
}

function show() {
  const E = S.engine;
  const parked = E.canvas.hidden;
  E.canvas.hidden = false;
  if (!E.canvas.isConnected) {
    document.body.prepend(E.canvas);
    if (E.attached) S.reattaches++;
    E.attached = true;
  }
  resize();
  if (!parked) return;
  E.lastNow = null;
  E.under = null;
  E.phase = null;
  E.renderer.setAnimationLoop(frame);
  if (!E.looping) { E.looping = true; E.renderer._animation.start(); }
}

/* Lore pages keep the renderer for the coming glide but draw nothing, so their text stays on top */
function park() {
  setLive(false);
  detachInput();
  // Abandons a build in flight, so it can't finish (or fail) on this page
  if (S.building) S.gen++;
  const E = S.engine;
  if (!E) return;
  E.renderer.setAnimationLoop(null);
  // r184's Animation keeps requesting frames with no callback set; no public API stops it
  if (E.looping) { E.looping = false; E.renderer._animation.stop(); }
  E.canvas.hidden = true;
  E.live = false;
}

function attachPage() {
  if (!document.getElementById('osm-next-style')) {
    const st = Object.assign(document.createElement('style'), { id: 'osm-next-style', textContent: STYLE });
    document.head.append(st);
  }
  addEventListener('resize', resize);
  for (const [type, fn] of INPUT) addEventListener(type, fn, { passive: true });
  observer.observe(document.body, { childList: true });
}

function detachInput() {
  removeEventListener('resize', resize);
  for (const [type, fn] of INPUT) removeEventListener(type, fn);
  pointer.active = false;
}

/* Leaving Osminok keeps only the shared state and the document$ subscription */
function releasePage() {
  document.getElementById('osm-next-style')?.remove();
  detachInput();
  observer.disconnect();
}

function sync() {
  clearTimeout(S.retry);
  const next = marker();
  if (!next) {
    panel.unmount();
    if (onOsminok()) { park(); return; }
    teardown();
    S.failed = '';
    S.error = '';
    S.lossTimes = [];
    S.phase = null;
    releasePage();
    return;
  }
  attachPage();
  const home = parseFloat(next.dataset.home) || 0;
  if (home !== S.home) {
    const now = performance.now();
    S.glide = S.engine ? { from: homeNow(now), to: home, start: now } : null;
    S.home = home;
  }
  panel.mount();
  // Inside the lifted .md-container the fixed overlay would sit under the header (osminok.js removes it by id)
  const overlay = document.getElementById('dive-overlay');
  if (overlay && overlay.parentElement !== document.body) document.body.append(overlay);
  if (S.failed) return;
  if (S.engine) show();
  else build();
}

function forceLoss() {
  const be = S.engine?.renderer.backend;
  if (!be) return;
  if (be.isWebGPUBackend) be.device.destroy();
  else be.gl.getExtension('WEBGL_lose_context')?.loseContext();
}

const num = (u) => ({ get: () => u.value, set: (v) => { u.value = v; } });
const range = (label, u, min, max, step) => ({ label, kind: 'range', min, max, step, ...num(u) });
const channels = (label, u, max) => ['x', 'y', 'z'].map((c, i) => ({
  label: `${label} ${'rgb'[i]}`, kind: 'range', min: 0, max, step: max / 400,
  get: () => u.value[c], set: (v) => { u.value[c] = v; },
}));
const axis = (label, u, c, min, max, step) => ({ label, kind: 'range', min, max, step, get: () => u.value[c], set: (v) => { u.value[c] = v; } });
const colorRow = (label, u) => ({
  label, kind: 'color',
  get: () => `#${u.value.getHexString(THREE.LinearSRGBColorSpace)}`,
  set: (hex) => u.value.setHex(parseInt(hex.slice(1), 16), THREE.LinearSRGBColorSpace),
});
const engineRow = (label, min, max, step, read, write) => ({
  label, kind: 'range', min, max, step, get: () => (S.engine ? read(S.engine) : 0), set: (v) => S.engine && write(S.engine, v),
});
const buttons = (label, options, get, set) => ({ label, kind: 'buttons', options, get, set });

const preludeRow = (label, key, min, max, step) => ({
  label, kind: 'range', min, max, step, get: () => S.preludeKnobs[key], set: (v) => { S.preludeKnobs[key] = v; },
});
const knobRows = (g) => ({ title: g.title, open: false, rows: g.items.map(([bag, key, label, min, max, step]) => range(label, bag[key], min, max, step)) });

/* Rows look the member up on every read, since a rebuild replaces the cast */
const member = (id) => S.engine?.cast.members[id];
function castGroup(sp) {
  const knob = ([key, label, min, max, step]) => ({
    label, kind: 'range', min, max, step,
    get: () => member(sp.id)?.uniforms[key].value ?? S.castKnobs[sp.id]?.[key] ?? 0,
    set: (v) => {
      (S.castKnobs[sp.id] ||= {})[key] = v;
      const u = member(sp.id)?.uniforms[key];
      if (u) u.value = v;
    },
  });
  const shown = buttons('Shown', [[true, 'on'], [false, 'off']], () => !S.castOff.includes(sp.id), (on) => {
    S.castOff = S.castOff.filter((id) => id !== sp.id).concat(on ? [] : [sp.id]);
    S.engine?.cast.setEnabled(sp.id, on);
  });
  const acts = sp.actions ? [buttons('Do', sp.actions, () => null, (fn) => member(sp.id)?.[fn]())] : [];
  return { title: `${sp.name} · ${sp.band[0]}–${sp.band[1]} m`, rows: [shown, ...acts, ...sp.knobs.map(knob)] };
}

function resetCast() {
  S.castKnobs = {};
  const E = S.engine;
  if (!E) return;
  for (const [id, knobs] of Object.entries(E.castDefaults)) {
    for (const [key, v] of Object.entries(knobs)) E.cast.members[id].uniforms[key].value = v;
  }
}

/* Sky knobs live in S.skyKnobs, since a rebuild or a tier change replaces the sky */
function setSky(key, v) {
  S.skyKnobs[key] = v;
  const sky = S.engine?.sky;
  if (!sky) return;
  sky.knob(key).set(v);
  // Setting a driver's end frees its pin, so a rebuild restores the pins in force as well as the values
  S.skyKnobs.pins = sky.knob('pins').get();
}
const skyRow = ([key, label, min, max, step]) => ({
  label, kind: 'range', min, max, step,
  get: () => S.engine?.sky.knob(key).get() ?? S.skyKnobs[key] ?? 0,
  set: (v) => setSky(key, v),
});
const skyFlag = (label, key) => buttons(label, [[false, 'off'], [true, 'on']], () => S.engine?.sky.knob(key).get() ?? S.skyKnobs[key], (v) => setSky(key, v));
const skyGroup = (g, i) => ({ title: `Sky: ${g.title}`, rows: [
  ...(i === 0 ? [
    skyFlag('Cover wanders', 'wander'), skyFlag('Flashes', 'flashes'), skyFlag('Lore-page flash limit', 'flashLimit'),
    buttons('Aurora', [['auto', 'seeded'], ['on', 'on'], ['off', 'off']], () => S.engine?.sky.knob('aurora').get() ?? S.skyKnobs.aurora, (v) => setSky('aurora', v)),
    buttons('Hold flash', [[false, 'off'], [true, 'on']], () => S.hold, (v) => { S.hold = v; if (S.engine) S.engine.sky.state.hold = v; }),
  ] : []),
  ...g.items.map(skyRow),
] });

function resetSky() {
  S.skyKnobs = {};
  const E = S.engine;
  if (E) E.sky.setKnobs(E.skyDefaults);
}

const resetKnobs = knobReset(WATER_KNOBS);

function groups() {
  const density = (k) => S.engine?.water.density[k] ?? 0;
  const setDensity = (k, v) => {
    S.overrides.density = { ...S.overrides.density, [k]: v };
    S.engine?.water.setDensity({ [k]: v });
  };
  return [
    { title: 'Quality', open: true, rows: [
      buttons('Tier', [['auto', 'Auto'], ...TIERS.map((t, i) => [i, t.name])], () => (S.pinned ? S.tier : 'auto'), (v) => {
        const g = S.engine?.governor;
        S.overrides = {};
        S.pinned = v !== 'auto';
        S.settled = S.pinned;
        if (!g) S.tier = S.pinned ? v : 0;
        else if (S.pinned) g.pin(v);
        else g.unpin();
      }),
      buttons('Render scale', [[1, '1'], [0.85, '.85'], [0.7, '.7'], [0.5, '.5']], () => S.engine?.scale, (v) => { S.overrides.scale = v; if (S.engine) { S.engine.scale = v; resize(); } }),
      buttons('Light divisor', [[2, '2'], [4, '4'], [8, '8']], () => S.engine?.light.div, (v) => { S.overrides.lightDiv = v; if (S.engine) { S.engine.light.div = v; resize(); } }),
      { label: 'Snow density', kind: 'range', min: 0, max: 1, step: 0.01, get: () => density('snow'), set: (v) => setDensity('snow', v) },
      { label: 'Bubble density', kind: 'range', min: 0, max: 1, step: 0.01, get: () => density('bubbles'), set: (v) => setDensity('bubbles', v) },
      buttons('Murk slabs', Array.from({ length: WATER_LIMITS.murkSlabs + 1 }, (_, i) => [i, String(i)]), () => density('murk'), (v) => setDensity('murk', v)),
      { label: 'Critter density', kind: 'range', min: 0, max: 1, step: 0.01, get: castDensity, set: (v) => {
        S.overrides.cast = v;
        S.engine?.cast.setQuality(v);
      } },
    ] },
    { title: 'Prelude', rows: [
      preludeRow('Brightness behind the overlay', 'dim', 0, 1, 0.01),
      preludeRow('Aurora speed behind the overlay', 'auroraSpeed', 0, 1, 0.01),
      preludeRow('Stars wait after the warm-up starts (s)', 'starsWait', 0, 5, 0.1),
      preludeRow('Stars fade in (s)', 'starsIn', 0, 10, 0.1),
      preludeRow('Aurora waits (s)', 'auroraDelay', 0, 10, 0.1),
      preludeRow('Aurora fades in (s)', 'auroraIn', 0, 10, 0.1),
      preludeRow('Scene fades in on Dive! (s)', 'reveal', 0, 5, 0.05),
      preludeRow('Stars and aurora reach full (s)', 'ease', 0, 10, 0.1),
    ] },
    { title: 'Critters', rows: [
      buttons('Ignore depth bands', [[false, 'off'], [true, 'on']], () => S.castAll, (v) => {
        S.castAll = v;
        if (S.engine) S.engine.cast.shared.showAll.value = v ? 1 : 0;
      }),
    ] },
    ...SPECIES.map(castGroup),
    { title: 'Light buffer', rows: [
      buttons('Test glows', [[false, 'off'], [true, 'on']], () => S.glows, setGlows),
      engineRow('Gain', 0, 4, 0.01, (E) => E.light.gain.value, (E, v) => { S.lightGain = v; E.light.gain.value = v; }),
    ] },
    ...SKY_KNOBS.map(skyGroup),
    ...WATER_KNOBS.map(knobRows),
    { title: 'Water', rows: [
      colorRow('Surface light', WATER.base), colorRow('Sky', WATER.sky),
      ...channels('Absorb', WATER.absorb, 0.02), ...channels('Floor', WATER.floor, 0.05), ...channels('Haze', WATER.haze, 0.08),
      axis('Black starts m', WATER.black, 'x', 0, 15000, 50), axis('Fully black m', WATER.black, 'y', 0, 15000, 50),
    ] },
    { title: 'More water', rows: [
      range('Surge Hz', CURRENT.surgeHz, 0, 0.5, 0.001), range('Surge length m', CURRENT.surgeLen, 10, 500, 1),
      range('Snow light read', SNOW.lit, 0, 8, 0.05), range('Snow size', SNOW.size, 0, 4, 0.01), range('Snow glint', SNOW.glint, 0, 1, 0.005),
      range('Bubble light read', BUBBLES.lit, 0, 5, 0.05), range('Bubble reach', BUBBLES.reach, 0, 3, 0.01), range('Bubble glint', BUBBLES.glint, 0, 1, 0.005),
      range('Murk light read', MURK.lit, 0, 3, 0.01), range('Murk current share', MURK.drift, 0, 3, 0.01), range('Murk rise m/s', MURK.rise, -0.2, 0.2, 0.005),
    ] },
    { title: 'View', rows: [range('Text distance m', uTextDist, 20, 200, 1)] },
  ];
}

const plain = (v) => (typeof v === 'number' ? +v.toPrecision(5) : v.isColor ? [v.r, v.g, v.b].map(plain)
  : v.isVector2 ? [v.x, v.y].map(plain) : [v.x, v.y, v.z].map(plain));
const pack = (o) => Object.fromEntries(Object.entries(o).map(([k, u]) => [k, plain(u.value)]));

function values() {
  const E = S.engine;
  return {
    water: pack(WATER), current: pack(CURRENT), view: { textDist: uTextDist.value },
    snow: pack(SNOW), bubbles: pack(BUBBLES), murk: pack(MURK), strata: pack(STRATA), shafts: pack(SHAFTS),
    glowfog: pack(GLOWFOG), glow: pack(GLOW), sky: E ? E.sky.knobValues() : S.skyKnobs,
    light: { gain: S.lightGain, div: E?.light.div, testGlows: S.glows },
    prelude: S.preludeKnobs,
    quality: { tier: TIERS[S.tier].name, pinned: S.pinned, scale: E?.scale, density: E?.water.density, overrides: S.overrides },
    cast: {
      density: castDensity(), ignoreBands: S.castAll, off: S.castOff,
      knobs: E ? Object.fromEntries(Object.entries(E.castDefaults).map(([id, knobs]) => [
        id, Object.fromEntries(Object.keys(knobs).map((key) => [key, plain(E.cast.members[id].uniforms[key].value)])),
      ])) : S.castKnobs,
    },
  };
}

function actions() {
  const list = [
    { label: 'Strike the sea', run: () => S.engine?.sky.strikeNow(true) },
    { label: 'Cloud flash', run: () => S.engine?.sky.strikeNow(false) },
    { label: 'Plunge', run: () => S.engine?.sky.plunge() },
    { label: 'Trench stream', run: () => S.engine?.water.trench.fire() },
    { label: 'Reset knobs', run: () => { resetKnobs(); resetCast(); resetSky(); S.preludeKnobs = { ...PRELUDE_DEFAULTS }; } },
    { label: 'Force context loss', run: forceLoss },
    { label: 'Copy values', run: async () => {
      const json = JSON.stringify(values(), null, 2);
      S.copied = json;
      try { await navigator.clipboard.writeText(json); S.error = 'values copied'; } catch (e) { S.error = `copy failed: ${e?.message || e}`; }
    } },
  ];
  if (S.failed) list.push({ label: 'Retry', run: () => { S.failed = ''; S.lossTimes = []; sync(); } });
  return list;
}

function readout() {
  const E = S.engine;
  const f = [...S.frames].sort((a, b) => a - b);
  const p = (q) => (f.length ? f[Math.min(f.length - 1, Math.floor(q * f.length))].toFixed(1) : '…');
  const avg = f.length ? f.reduce((a, b) => a + b, 0) / f.length : 0;
  const px = E ? E.renderer.getDrawingBufferSize(new THREE.Vector2()) : null;
  return [
    E ? `${E.backend} · ${avg ? (1000 / avg).toFixed(0) : '…'} fps · p50 ${p(0.5)} ms · p95 ${p(0.95)} ms` : (S.building ? 'building…' : 'no renderer'),
    `tier ${TIERS[S.tier].name}${S.pinned ? ' (pinned)' : E?.governor.settled ? ' (settled)' : ' (judging)'} · warm-up ${E?.warming ? 'running' : S.warm || 'waiting'}`,
    E ? `canvas ${px.x}×${px.y} · light ÷${E.light.div}${E.lightOn ? '' : ' (idle)'} · depth ${S.depth.toFixed(0)} m` : '',
    E ? `cast ${Object.entries(E.cast.stats()).filter(([id]) => !S.castOff.includes(id)).map(([k, v]) => `${k} ${v}`).join(' · ')}` : '',
    `inits ${S.inits} · disposes ${S.disposes} · losses ${S.losses} · re-attaches ${S.reattaches} · pages ${S.pages}`,
    S.failed ? `STOPPED: ${S.failed}` : '',
    S.error,
  ].filter(Boolean).join('\n');
}

const panel = createPanel({ groups, actions, readout });

/* Reconciles the route when instant navigation swaps the page without a document$ emission */
const observer = new MutationObserver(() => {
  if (!marker()) {
    // A parked engine on a lore page stays parked; anywhere outside Osminok it must go
    if ((S.engine && (!S.engine.canvas.hidden || !onOsminok())) || S.building || panel.mounted) sync();
    return;
  }
  const E = S.engine;
  if (E?.attached && !E.canvas.hidden && !E.canvas.isConnected) { document.body.prepend(E.canvas); S.reattaches++; }
  panel.reattach();
});

if (!S.booted) {
  S.booted = true;
  (function bindDocumentStream() {
    if (window.document$) window.document$.subscribe(() => { S.pages++; sync(); });
    else setTimeout(bindDocumentStream, 100);
  })();
}
