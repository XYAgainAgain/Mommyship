/* Camera {cx, cz, k}: center in map units (±500), and CSS px per map unit */
import { createFirmament, CANVAS_FILTER, SKY_DPR } from './map2d-firmament.js';
import { diskStars } from './disk-stars.js';
import * as mapFilter from './map-filter.js';
import { FIREFOX, loadPicture } from './load-picture.js';
import { surfaceColor } from './planet-params.js';

const K_DEFAULT = 0.8;
const K_MIN = 0.52, K_MAX = 48;
const WORLD_R = 500;
const CORE_VOID_R = 35;
const PAN_MAX = WORLD_R * 1.05;
const REVEAL_MS = 400;
/* CSS px. Mirrors camera.js */
const REVEAL_EDGE = 12;
const K_FILL = 0.78;
const PAN_SPEED = 8;
const ZOOM_SPEED = 0.03;

/* In mapScale: k / K_DEFAULT */
const DOT_SHOW = { landmark: 0, star: 0, station: 5, gng: 8, child: 5, moon: 8 };
const LANDMARK_FADE = 3;
const DOT_SIZE = { landmark: 12, star: 10, child: 7, moon: 4.5, station: 5.5, gng: 6 };
const DOT_GROW_CAP = { landmark: 1.6, star: 2.0, child: 2.6, moon: 2.6, station: 2.4, gng: 2.0 };
const DOT_GROW_RATE = 0.05;
const PORTRAIT_SCALE = 1.6;
const SELECT_BOOST = 2.5;
/* s */
const BOOST_TAU = 0.12;

const LABEL_SHOW = { landmark: 0, star: 2, station: 8, gng: 12, child: 12, moon: 40 };
const LABEL_FADE_RANGE = { landmark: 1, star: 2, station: 3, gng: 3, child: 3, moon: 5 };
const LABEL_OPACITY = { landmark: 0.9, star: 0.8, station: 0.7, gng: 0.6, child: 0.7, moon: 0.6 };
/* Lower wins; forced labels are 0 */
const LABEL_PRIO = { landmark: 1, star: 2, station: 3, child: 4, gng: 5, moon: 6 };
const FOUND_PRIO = 0.5;
const DECLUTTER_MS = 150;

const HIDDEN_ZONES = new Set(['core', 'a-b', 'rim', 'arm-1', 'arm-2', 'arm-3']);
const ZONE_DISPLAY = {
  'cuck-core': 'C.U.C.K.\nSPACE',
  '1gwrz': 'FIRST GALACTIC\nWAR RUIN ZONE',
  'dead-zone': 'UNEXPLAINED\nDEAD ZONE',
  'unclaimed': 'UNCLAIMED\nTERRITORY',
  'neo-gio-core': 'NEO-GIOVANNI\nCORE WORLDS',
  'clp': 'COMEXO\nLIFESTYLE\nPLANETS',
  'fields': 'SAPPHIRE\nFIELDS',
  'smelt': 'SMELT\nWORLDS'
};

function displayName(id, body, tier) {
  if (id === 'smbh') return 'SMBH';
  if (tier !== 'gng') return body.name;
  const m = body.name.match(/^Gas-N-Gripe\s+(\d+)$/);
  return m ? 'GNG ' + m[1] : body.name;
}

function rectsOverlap(a, b) {
  return a[0] < b[0] + b[2] + 2 && b[0] < a[0] + a[2] + 2 &&
         a[1] < b[1] + b[3] + 2 && b[1] < a[1] + a[3] + 2;
}

const NICE_CONSTANT = 69;
const NICE_DISTANCES = [
  1, 2, 5, 10, 20, 50, 69, 100, 200, 500,
  1000, 2000, 4000, 7000, 10000, 20000, 40000, 62100
];

function pinTier(id, body) {
  if (body.tags?.includes('landmark')) return 'landmark';
  if (body.type === 'star') return 'star';
  if (body.position && body.type === 'station' && !body.name?.startsWith('Gas-N-Gripe')) return 'star';
  if (body.name && body.name.startsWith('Gas-N-Gripe')) return 'gng';
  if (body.type === 'station') return 'station';
  if (body.type === 'moon') return 'moon';
  return 'child';
}

function hexToRgb(hex) {
  const v = parseInt(hex.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

/* Mirrors tsl/frag/galaxy-disk.tsl.js; d is 0.5 at the sprite's edge */
function starShape(d) {
  const ease = (a, b) => { const t = Math.max(0, Math.min(1, (d - a) / (b - a))); return 1 - t * t * (3 - 2 * t); };
  return Math.min(1, ease(0.05, 0.3) + ease(0.15, 0.5) * 0.2);
}

const rgbStr = (c) => 'rgb(' + c[0] + ',' + c[1] + ',' + c[2] + ')';
const rgbaStr = (c, a) => 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')';

function laneColorAt(t, alpha) {
  const half = t < 0.5 ? t * 2 : (1 - t) * 2;
  const r = Math.round(0xe8 + (0xf0 - 0xe8) * half);
  const g = Math.round(0xa0 + (0xd0 - 0xa0) * half);
  const b = Math.round(0x30 + (0x60 - 0x30) * half);
  return 'rgba(' + r + ',' + g + ',' + b + ',' + alpha + ')';
}

/* Segment ∩ origin circle → [t0, t1] within 0–1, or null */
function segCircleT(x1, z1, x2, z2, r) {
  const dx = x2 - x1, dz = z2 - z1;
  const a = dx * dx + dz * dz;
  if (a < 1e-9) return null;
  const b = 2 * (x1 * dx + z1 * dz);
  const c = x1 * x1 + z1 * z1 - r * r;
  const disc = b * b - 4 * a * c;
  if (disc <= 0) return null;
  const s = Math.sqrt(disc);
  const t0 = (-b - s) / (2 * a), t1 = (-b + s) / (2 * a);
  if (t1 <= 0 || t0 >= 1) return null;
  return [Math.max(0, t0), Math.min(1, t1)];
}

/* The soft picture has no stars: up close they are stamped at one screen size */
const GLOW = [
  { n: 2048, src: 'galaxy/textures/galaxy-glow-2k.webp' },
  { n: 2048, src: 'galaxy/textures/galaxy-glow-soft.webp', stamped: true }
];
/* Glow layer px. Matches the stars baked into galaxy-glow-2k */
const STAR_PX = 5;
const STRIP = 1024, STRIP_MS = 3000;
const TOUCH = navigator.maxTouchPoints > 0;
/* Device px. Mobile Safari blanks a canvas over 2^24, and stores round up a little. */
const AREA_MAX = TOUCH ? 2 ** 24 * 0.999 : Infinity;
/* Share of a pan the sky moves, and the oversize that lets a zoom out shrink its picture */
const SKY_PAN = 0.12, SKY_SPARE = 1.08;
const SPARE_MS = 10000;

/* Firefox on computers draws these faster in memory, at half the graphics memory; elsewhere memory is several times slower */
const DRAWN = { willReadFrequently: FIREFOX && !navigator.userAgent.includes('Android') };

const CAM_KEY = 'mommyship-galaxy-map2d';
const KEEP_MS = 30000;
const TITLE_MS = 3000;

const VISIT_SCALE = { landmark: 2, star: 4, gng: 8 };
const visitScale = (tier) => VISIT_SCALE[tier] ?? 6;

/* camera defaults to the last visit's; targetId centers a body, no farther out than that. null means the whole galaxy. */
export function openingCamera(systems, { camera, targetId } = {}) {
  try { camera ??= JSON.parse(localStorage.getItem(CAM_KEY)); } catch { }
  if (![camera?.cx, camera?.cz, camera?.k].every(Number.isFinite)) camera = null;
  const { bodies } = systems.getData(), body = bodies[targetId];
  if (!body) return camera;
  let root = body;
  while (!root.position && bodies[root.parentId]) root = bodies[root.parentId];
  const { x: cx = 0, z: cz = 0 } = root.position ?? {};
  return { cx, cz, k: Math.max(visitScale(pinTier(targetId, body)) * K_DEFAULT, camera?.k ?? 0) };
}

export function createMap2D({ canvas, labelLayer, systems, callbacks, start }) {
  const ctx = canvas.getContext('2d', DRAWN);
  /* penX and penY: the canvas's corner in the view, in whole device px */
  let pen = ctx, penX = 0, penY = 0, penDpr = 1;
  /* ?mapperf logs draw timings and sets window.__map2dPerf */
  const PERF = new URLSearchParams(location.search).has('mapperf');
  const pc = {
    frames: 0, draws: 0, drawMs: 0, glowRebake: 0, bgRebake: 0, bgMs: 0, bakeMs: 0,
    vecBuilds: 0, starsDraws: 0,
    labelsCreated: 0, labelBatches: 0, labelTf: 0, zoneTf: 0, staticTf: 0, layerTf: 0, gradients: 0, zoneStrokes: 0
  };
  const perfEvent = (kind, layer, px, ms) => {
    if (ms > 2) console.log('[map2d] ' + kind + ' ' + layer + ' ' + (px / 1e6).toFixed(2) + ' Mpx ' + ms.toFixed(1) + ' ms');
  };
  const firmament = createFirmament(() => { sky = null; markDirty(); });

  const bgLayerCanvas = document.getElementById('map2d-bg');
  const starsCanvas = document.getElementById('map2d-stars');
  const glowLayerCanvas = document.getElementById('map2d-glow');
  const starsCtx = starsCanvas.getContext('2d');
  if (CANVAS_FILTER) {
    starsCanvas.classList.add('gx-m2-baked');
    bgLayerCanvas.classList.add('gx-m2-baked');
  }
  /* Fixed labels share one container, so a pan writes one transform */
  const staticLabelLayer = document.createElement('div');
  staticLabelLayer.className = 'gx-m2-static-labels';
  labelLayer.appendChild(staticLabelLayer);
  let sky = null, bgTf = '';
  const starsAt = { t: NaN, dx: NaN, dz: NaN, side: NaN };
  const glow = { tiers: [], bake: null, tf: '' };
  /* Smoothed, CSS px per draw */
  let panVx = 0, panVz = 0;
  /* One big raster per draw */
  let rasterFree = true, rasterDeferred = false;
  let lastKForSettle = 0, settleAt = 0;

  let cx = 0, cz = 0, k = K_DEFAULT;
  let kMin = K_MIN;
  let viewW = 0, viewH = 0, dpr = 1, skyDpr = 1;
  let softDpr = 1;
  /* Fewest CSS px that make whole device px; a canvas off that grid blurs */
  let whole = 1;
  let active = false;
  let dirty = true;
  /* restPending: a draw that moved the camera owes one exact draw */
  let prevCx = NaN, prevCz = NaN, prevK = NaN;
  let restPending = false;
  let staleData = false;

  let selectedId = null;
  let hoveredId = null;
  let trackedId = null;
  /* A tracked body's offset from the middle of the view, CSS px */
  const focus = { x: 0, y: 0, toX: 0, toY: 0, step: 0 };
  /* CSS px from the top left. A null x or y means the middle; right and bottom are the panel's edge. */
  let focusAt = { x: null, y: null };
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  let positions = null;
  let posTime = NaN;

  const tierCache = new Map();
  const orbitCache = new Map();

  const labelEls = new Map();
  const zoneEls = [];
  let zonesBuilt = false, zoneSig = '';
  let labelsPrimed = false;
  const declutter = new Map();
  let lastDeclutterAt = 0;
  let slAnchor = null;
  let slOx = 0, slOy = 0;
  const cands = [];
  const candPool = [];
  const zoneRects = [];
  const missing = [];

  let flyAnim = null;
  const keys = {};
  /* {id} follows a body, {x, z} is a fixed point */
  const measurePts = [];
  let measureDone = false;

  const measurePt = (p) => p.id ? positions?.get(p.id) : p;

  function measureWaypoint(e) {
    const hit = hitTest(e.clientX, e.clientY);
    return hit ? { id: hit } : { x: wx(e.clientX), z: wz(e.clientY) };
  }

  /* A double-click sends the same spot 3× */
  function pushWaypoint(wp) {
    const last = measurePts[measurePts.length - 1];
    if (last && (last.id || wp.id ? last.id === wp.id
      : Math.hypot(last.x - wp.x, last.z - wp.z) * k < 4)) return;
    measurePts.push(wp);
  }

  function clearMeasure() {
    measurePts.length = 0;
    measureDone = false;
  }

  function releaseTracking() {
    if (!trackedId) return;
    trackedId = null;
    callbacks.onUntrack?.();
  }

  let lastRotTime = 0;
  let lastMouseX = window.innerWidth / 2, lastMouseY = window.innerHeight / 2;
  let dragging = false, dragMoved = false;
  let dragStartX = 0, dragStartY = 0, dragCx = 0, dragCz = 0;
  const pointers = new Map();
  let gestureType = '', pinchAt = null;

  let lastBarK = -1;

  const sx = (x) => (x - cx) * k + viewW / 2;
  const sz = (z) => (z - cz) * k + viewH / 2;
  const wx = (px) => (px - viewW / 2) / k + cx;
  const wz = (py) => (py - viewH / 2) / k + cz;

  function markDirty() {
    dirty = true;
    callbacks.onWake?.();
  }

  mapFilter.onChange(() => {
    if (hoveredId && !mapFilter.shown(hoveredId)) hoveredId = null;
    markDirty();
  });
  let filterRev = 0;

  let pixels = null, stations = null, stationsAsked = false, pixelsAsked = false;
  function wakePixels() {
    pixels?.open();
    if (pixelsAsked) return;
    pixelsAsked = true;
    import('./map2d-pixels.js').then(({ createMapPixels }) => {
      pixels = createMapPixels({ canvas: document.getElementById('map2d-pixels'), systems, wake: markDirty });
      if (active) pixels.open();
    }).catch((e) => {
      console.warn('[map2d] rocks and ships:', e);
      pixelsAsked = false;
    });
  }
  function wakeStations() {
    if (stationsAsked) return;
    stationsAsked = true;
    import('./map2d-stations.js').then(({ createMapStations }) => createMapStations({ systems, wake: markDirty })).then((made) => {
      stations = made;
      tintStations();
      markDirty();
    }).catch((e) => {
      console.warn('[map2d] stations:', e);
      stationsAsked = false;
    });
  }

  const tintStations = () => stations?.refresh().catch((e) => console.warn('[map2d] station colors:', e));

  let placedK = NaN, placedBoosts = NaN, placedArrival = NaN;
  function ensurePositions(rotationTime) {
    if (!positions) { positions = new Map(); posTime = NaN; }
    const arrival = stations ? stations.arrive() : 1;
    if (rotationTime !== posTime || (stations && (k !== placedK || boostRev !== placedBoosts || arrival !== placedArrival))) {
      systems.flattenPositionsInto(positions, rotationTime);
      stations?.place(positions, k, bodyInfo, (info) => dotRadius(info, k / K_DEFAULT));
      posTime = rotationTime;
      placedK = k;
      placedBoosts = boostRev;
      placedArrival = arrival;
    }
    return positions;
  }

  function zoneSignature(data) {
    let sig = '';
    for (const zid in data.zones) {
      const z = data.zones[zid];
      sig += zid + '|' + z.name + '|' + (z.position ? z.position.x + ',' + z.position.z : '') + '|' +
        ((z.factionId && data.factions[z.factionId]?.color) || '') + ';';
    }
    return sig;
  }

  /* Unlike invalidate(), keeps matching labels, so an editor drag doesn't re-fade them */
  function refreshData() {
    staleData = false;
    labelsPrimed = false;
    tierCache.clear();
    orbitCache.clear();
    lanes = null;
    positions = null;
    vec = null;
    tintStations();
    const data = systems.getData();
    for (const [id, L] of labelEls) {
      const body = data.bodies[id];
      const info = body ? bodyInfo(id) : null;
      if (!info || L.fixed !== info.fixed || L.el.dataset.tier !== info.tier ||
          L.el.textContent !== displayName(id, body, info.tier)) {
        L.el.remove();
        labelEls.delete(id);
        declutter.delete(id);
      }
    }
    if (zonesBuilt && zoneSignature(data) !== zoneSig) {
      for (const zl of zoneEls) zl.el.remove();
      zoneEls.length = 0;
      zonesBuilt = false;
    }
    if (hoveredId && !data.bodies[hoveredId]) hoveredId = null;
    markDirty();
  }

  function invalidate() {
    staleData = false;
    tierCache.clear();
    orbitCache.clear();
    lanes = null;
    declutter.clear();
    for (const L of labelEls.values()) L.el.remove();
    labelEls.clear();
    for (const zl of zoneEls) zl.el.remove();
    zoneEls.length = 0;
    zonesBuilt = false;
    labelsPrimed = false;
    slAnchor = null;
    positions = null;
    vec = null;
    hoveredId = null;
    markDirty();
  }

  /* Past PAN_MAX only after reveal(), until the visitor moves back in */
  let panMax = PAN_MAX;
  function clampCam() {
    const d = Math.hypot(cx, cz);
    panMax = Math.max(PAN_MAX, Math.min(panMax, d));
    if (d > panMax) {
      const s = panMax / d;
      cx *= s;
      cz *= s;
    }
  }

  let saveTimer = 0;
  function queueSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try { localStorage.setItem(CAM_KEY, JSON.stringify({ cx, cz, k })); } catch { }
    }, 500);
  }

  function placeCam() {
    const s = openingCamera(systems, start);
    if (!s) return;
    cx = s.cx;
    cz = s.cz;
    k = Math.min(Math.max(s.k, kMin), K_MAX);
    /* reveal() can save a view half a screen diagonal past PAN_MAX. viewW is 0 until the map shows. */
    panMax = PAN_MAX + Math.hypot(window.innerWidth, window.innerHeight) / 2 / k;
    clampCam();
  }

  /* A rounded store at an unrounded CSS size gets rescaled, which blurs pixel art */
  function fitCss(c, density) {
    c.style.width = c.width / density + 'px';
    c.style.height = c.height / density + 'px';
  }

  function resize() {
    const tb = PERF ? performance.now() : 0;
    dpr = window.devicePixelRatio || 1;
    viewW = canvas.parentElement.clientWidth;
    viewH = canvas.parentElement.clientHeight;
    canvas.width = Math.round(viewW * dpr);
    canvas.height = Math.round(viewH * dpr);
    fitCss(canvas, dpr);
    skyDpr = Math.min(dpr, SKY_DPR);
    softDpr = TOUCH ? Math.min(dpr, 2) : dpr;
    whole = 1;
    while (whole < 16 && Math.abs(whole * dpr - Math.round(whole * dpr)) > 0.001) whole++;
    starsCanvas.width = Math.round(viewW * skyDpr);
    starsCanvas.height = Math.round(viewH * skyDpr);
    fitCss(starsCanvas, skyDpr);
    starsAt.t = NaN;
    sky = null;
    glow.bake = null;
    vec = null;
    spread.w = spread.h = 0;
    slAnchor = null;
    measureZones();
    /* Sprite sizes depend on the DPR */
    posTime = NaN;
    aimFocus();
    kMin = Math.max(K_MIN, Math.min(viewW, viewH) * K_FILL / (WORLD_R * 2));
    if (k < kMin) k = kMin;
    if (PERF) perfEvent('resize', 'main+stars', canvas.width * canvas.height * 2, performance.now() - tb);
    markDirty();
  }

  /* Monitor hops and browser zoom can change the DPR with no resize event */
  function watchDpr() {
    const mq = window.matchMedia?.('(resolution: ' + (window.devicePixelRatio || 1) + 'dppx)');
    mq?.addEventListener('change', () => { resize(); watchDpr(); }, { once: true });
  }

  function bodyInfo(id) {
    let info = tierCache.get(id);
    if (info) return info;
    const data = systems.getData();
    const body = data.bodies[id];
    if (!body) return null;
    const tier = pinTier(id, body);
    const faction = body.factionId ? data.factions[body.factionId] : null;
    const color = faction ? faction.color : (body.visual?.color || '#888');
    const spectral = body.visual?.spectralColor || null;
    const portrait = body.visual?.portrait || null;
    info = {
      id,
      type: body.type,
      tier,
      color,
      spectral,
      portrait,
      size: (DOT_SIZE[tier] ?? 1.5) * (portrait ? PORTRAIT_SCALE : 1),
      fixed: !!body.position,
      rgb: hexToRgb(color),
      specRgb: spectral ? hexToRgb(spectral) : null,
      colorT: NaN, fill: '', halo0: '', halo1: '', halo2: '',
      halo: null, haloR: 0
    };
    tierCache.set(id, info);
    return info;
  }

  let glowLoad = null, glowRev = 0;
  const glowFailed = new Set();
  function loadGlow({ n, src, stamped }) {
    const rev = glowRev;
    glowLoad ??= (async () => {
      const bmp = await loadPicture(src);
      if (rev !== glowRev) {
        bmp.close();
        return;
      }
      /* Built early, because building them mid-zoom drops frames */
      stars ??= buildStars();
      glow.tiers.push({ n, src, stamped, bmp });
    })().catch((e) => {
      console.warn('[map2d] glow:', e);
      if (rev === glowRev) glowFailed.add(src);
    }).finally(() => {
      if (rev !== glowRev) return;
      glowLoad = null;
      markDirty();
    });
  }

  const bestGlow = () => GLOW.find(({ n }) => n / 1000 >= k * softDpr) ?? GLOW[GLOW.length - 1];
  let spareTimer = 0;
  function dropSpare() {
    spareTimer = 0;
    glow.tiers = glow.tiers.filter((t) => {
      const keep = t === glow.bake?.tier || t.src === bestGlow().src;
      if (!keep) t.bmp.close();
      return keep;
    });
  }

  let stars = null;

  /* One little-endian RGBA sprite per rounded color, brightness, and size */
  function buildStars() {
    const { positions, colors, sizes, brightness, count } = diskStars();
    const xz = new Float32Array(count * 2), look = new Uint16Array(count), looks = new Map(), sprites = [];
    for (let i = 0; i < count; i++) {
      xz[i * 2] = positions[i * 3];
      xz[i * 2 + 1] = positions[i * 3 + 2];
      const [r, g, bl] = [0, 1, 2].map((c) => Math.round(colors[i * 3 + c] * 15) * 17);
      const a = Math.round(brightness[i] * 15) / 15;
      const size = Math.min(1, Math.round(sizes[i] * 8) / 8);
      const key = [r, g, bl, a, size].join();
      if (!looks.has(key)) {
        looks.set(key, looks.size);
        for (let y = 0; y < STAR_PX; y++) for (let x = 0; x < STAR_PX; x++) {
          const d = Math.hypot(x + 0.5 - STAR_PX / 2, y + 0.5 - STAR_PX / 2) / (STAR_PX * size);
          sprites.push((Math.round(255 * a * starShape(d)) << 24 | bl << 16 | g << 8 | r) >>> 0);
        }
      }
      look[i] = looks.get(key);
    }
    return { xz, look, count, sprites: Uint32Array.from(sprites), image: null, px: null };
  }

  /* In memory, because a drawImage per star stalls Firefox. Replaces whatever is on c. */
  function stampStars(c, b) {
    const { xz, look, count, sprites } = stars, { pw, ph } = b, kd = b.k * b.dpr, edge = STAR_PX - 1;
    const strips = Array.from({ length: Math.ceil(ph / STRIP) }, () => []);
    for (let i = 0; i < count; i++) {
      const x0 = Math.round((xz[i * 2] - b.wx0) * kd - STAR_PX / 2), y0 = Math.round((xz[i * 2 + 1] - b.wz0) * kd - STAR_PX / 2);
      if (x0 < 0 || y0 < 0 || x0 + edge >= pw || y0 + edge >= ph) continue;
      const first = Math.floor(y0 / STRIP), last = Math.floor((y0 + edge) / STRIP);
      strips[first].push(i, x0, y0);
      if (last > first) strips[last].push(i, x0, y0);
    }
    if (stars.image?.width !== pw) {
      stars.image = c.createImageData(pw, STRIP);
      stars.px = new Uint32Array(stars.image.data.buffer);
    }
    const { image, px } = stars;
    strips.forEach((strip, s) => {
      if (!strip.length) return;
      px.fill(0);
      const top = s * STRIP;
      for (let j = 0; j < strip.length; j += 3) {
        const x0 = strip[j + 1], y0 = strip[j + 2] - top, from = look[strip[j]] * STAR_PX * STAR_PX;
        for (let y = Math.max(0, y0); y <= Math.min(STRIP - 1, y0 + edge); y++) {
          for (let at = y * pw + x0, end = at + STAR_PX, texel = from + (y - y0) * STAR_PX; at < end; at++, texel++) {
            const star = sprites[texel], under = px[at];
            /* Alpha, the top byte, adds up; the brighter star's color wins */
            px[at] = (Math.min(255, (star >>> 24) + (under >>> 24)) << 24 | (star > under ? star : under) & 0xffffff) >>> 0;
          }
        }
      }
      c.putImageData(image, 0, top);
    });
    clearTimeout(stripTimer);
    stripTimer = setTimeout(dropStrip, STRIP_MS);
  }

  let stripTimer = 0;
  function dropStrip() {
    if (stars) stars.image = stars.px = null;
  }

  const skyScale = (zoom) => Math.pow(zoom / K_DEFAULT, 0.1);
  const skySide = (zoom) => Math.max(viewW, viewH) * 1.25 * skyScale(zoom);
  function firmamentGeom() {
    const pk = skyScale(k);
    const side = skySide(k);
    const maxOffX = Math.max(0, (side - viewW) / 2);
    const maxOffZ = Math.max(0, (side - viewH) / 2);
    const reach = PAN_MAX * SKY_PAN * pk;
    const slide = (c, most) => Math.min(Math.max(c * SKY_PAN * pk, -most, -reach), most, reach);
    const offX = slide(cx, maxOffX), offZ = slide(cz, maxOffZ);
    return { side, dx: viewW / 2 - side / 2 - offX, dz: viewH / 2 - side / 2 - offZ };
  }

  /* What any pan at this zoom can show, in CSS px from the sky's corner */
  function skyPart(zoom) {
    const side = skySide(zoom), reach = PAN_MAX * SKY_PAN * skyScale(zoom);
    const span = (view) => {
      const half = Math.min(side / 2, (view / 2 + reach) * SKY_SPARE), from = Math.floor((side / 2 - half) * skyDpr);
      return [from / skyDpr, (Math.ceil((side / 2 + half) * skyDpr) - from) / skyDpr];
    };
    const [x, w] = span(viewW), [y, h] = span(viewH);
    return { side, x, y, w, h };
  }
  function skyCovers(g) {
    const s = g.side / sky.side, x = g.dx + sky.x * s, y = g.dz + sky.y * s;
    /* CSS px, for float error only */
    const slack = 0.01;
    return x < slack && y < slack && x + sky.w * s > viewW - slack && y + sky.h * s > viewH - slack;
  }

  let releaseTimer = 0;
  function release() {
    for (const c of [canvas, starsCanvas, glowLayerCanvas, bgLayerCanvas, vecCanvas, moversCanvas]) c.width = c.height = 0;
    spread.w = spread.h = 0;
    glowRev++;
    glowLoad = null;
    clearTimeout(spareTimer);
    spareTimer = 0;
    for (const t of glow.tiers) t.bmp.close();
    glow.tiers = [];
    glow.bake = stars = vec = sky = null;
    pixels?.release();
  }

  /* Texels drawn past a clipped edge, so filtering reads real neighbors */
  const TEXEL_PAD = 2;

  /* CSS px baked past each edge, so a pan or moderate zoom is only a CSS transform */
  function margin() {
    const both = viewW + viewH, spare = AREA_MAX / softDpr / softDpr - viewW * viewH, usual = Math.ceil(both * 0.08 / whole) * whole;
    if (spare < 0) return usual;
    /* Solves (viewW + 2m)(viewH + 2m) = AREA_MAX, in CSS px */
    return Math.min(usual, Math.floor((Math.sqrt(both * both + 4 * spare) - both) / 4 / whole) * whole);
  }
  /* Share of the margin a mid-pan rebake shifts ahead of the camera */
  const LEAD = 0.6;

  function takeRaster() {
    if (!rasterFree) { rasterDeferred = true; return false; }
    rasterFree = false;
    return true;
  }

  /* Three draws of slack, so a rebake deferred two frames never shows an edge */
  const softRoom = (room, rate) => rate > 0 && room < Math.max(margin() / 4, rate * 3);

  /* Edges overdraw, then clip at whole px, so edge clamping never shows */
  function drawRegion(c, { tier: { n, bmp }, pw, ph, wx0, wz0, ...b }) {
    const tpu = n / 1000, kd = b.k * b.dpr;
    const span = (w0, size) => {
      const dev = (t) => (t / tpu - 500 - w0) * kd, tex = (p) => (p / kd + w0 + 500) * tpu;
      const from = tex(0) <= 0 ? Math.floor(dev(0)) - 1 : 0, to = tex(size) >= n ? Math.ceil(dev(n)) + 1 : size;
      const t0 = Math.max(0, tex(from) - TEXEL_PAD), t1 = Math.min(n, tex(to) + TEXEL_PAD);
      return { from, size: to - from, t0, texels: t1 - t0, at: dev(t0), long: dev(t1) - dev(t0) };
    };
    const x = span(wx0, pw), z = span(wz0, ph);
    if (x.size <= 0 || z.size <= 0 || x.texels <= 0 || z.texels <= 0) return;
    c.imageSmoothingEnabled = true;
    c.imageSmoothingQuality = 'high';
    c.save();
    c.beginPath();
    c.rect(x.from, z.from, x.size, z.size);
    c.clip();
    c.drawImage(bmp, x.t0, z.t0, x.texels, z.texels, x.at, z.at, x.long, z.long);
    c.restore();
  }

  function bakeGlow(tier) {
    if (!tier || !viewW || !viewH) return null;
    const tb = PERF ? performance.now() : 0;
    if (PERF) pc.glowRebake++;
    const w = viewW + margin() * 2, h = viewH + margin() * 2;
    const pw = Math.round(w * softDpr), ph = Math.round(h * softDpr);
    /* Setting a canvas size reallocates it, even when unchanged */
    const c = glowLayerCanvas.getContext('2d', DRAWN);
    const resized = glowLayerCanvas.width !== pw || glowLayerCanvas.height !== ph;
    if (resized) {
      glowLayerCanvas.width = pw;
      glowLayerCanvas.height = ph;
    } else {
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.clearRect(0, 0, pw, ph);
    }
    fitCss(glowLayerCanvas, softDpr);
    const sp = Math.hypot(panVx, panVz);
    const lx = sp > 0.5 ? LEAD * (w - viewW) / 2 * panVx / sp : 0;
    const lz = sp > 0.5 ? LEAD * (h - viewH) / 2 * panVz / sp : 0;
    const b = { tier, k, dpr: softDpr, w, h, pw, ph, wx0: cx + (lx - w / 2) / k, wz0: cz + (lz - h / 2) / k, cx: 0, cz: 0, room: NaN };
    b.cx = b.wx0 + w / 2 / k;
    b.cz = b.wz0 + h / 2 / k;
    c.setTransform(1, 0, 0, 1, 0, 0);
    if (tier.stamped) stampStars(c, b);
    c.globalCompositeOperation = 'lighter';
    drawRegion(c, b);
    c.globalCompositeOperation = 'source-over';
    if (PERF) {
      const ms = performance.now() - tb;
      pc.bakeMs += ms;
      perfEvent((resized ? 'rebake+resize ' : 'rebake ') + tier.n, 'glow', pw * ph, ms);
    }
    return b;
  }

  function positionGlow(zooming) {
    const best = bestGlow();
    let want = glow.tiers.find(({ src }) => src === best.src);
    if (!want) {
      const next = glowFailed.has(best.src) && !glow.tiers.length ? GLOW.find((t) => t !== best) : best;
      if (!glowFailed.has(next.src)) loadGlow(next);
    }
    want ??= glow.tiers[0];
    if (!want) return;
    if (glow.tiers.length > 1) spareTimer ||= setTimeout(dropSpare, SPARE_MS);
    let b = glow.bake, s = 1;
    if (b) {
      s = k / b.k;
      const room = Math.min((b.w * s - viewW) / 2 - Math.abs((b.cx - cx) * k),
        (b.h * s - viewH) / 2 - Math.abs((b.cz - cz) * k));
      const rate = b.room - room;
      b.room = room;
      const sHi = zooming ? 2.2 : 1.3, sLo = zooming ? 0.45 : 0.75;
      const soft = softRoom(room, rate) || s > sHi || s < sLo || (!zooming && b.tier !== want);
      if (room < 0 || (soft && takeRaster())) b = null;
    }
    if (!b) {
      rasterFree = false;
      const fresh = bakeGlow(want);
      if (fresh) glow.bake = fresh;
      b = glow.bake;
      if (!b) return;
      s = k / b.k;
    }
    const tx = (b.cx - cx) * k + viewW / 2 - s * b.w / 2;
    const tz = (b.cz - cz) * k + viewH / 2 - s * b.h / 2;
    const tf = 'translate(' + tx.toFixed(1) + 'px,' + tz.toFixed(1) + 'px) scale(' + s.toFixed(4) + ')';
    if (glow.tf !== tf) { glowLayerCanvas.style.transform = tf; glow.tf = tf; if (PERF) pc.layerTf++; }
  }

  function updateLayers() {
    if (!viewW || !viewH) return;
    const zooming = settleAt !== 0;
    if (firmament.isReady()) {
      const g = firmamentGeom();
      const drift = sky ? Math.abs(g.side - sky.side) / sky.side : 1;
      if (!sky || !skyCovers(g) || (drift > (zooming ? 0.5 : 0.04) && takeRaster())) {
        rasterFree = false;
        const tb = PERF ? performance.now() : 0;
        const part = skyPart(k), all = skyPart(kMin);
        firmament.paintBase(bgLayerCanvas, part, all, skyDpr);
        sky = part;
        if (PERF) {
          const ms = performance.now() - tb;
          pc.bgRebake++;
          pc.bgMs += ms;
          perfEvent('repaint', 'background', bgLayerCanvas.width * bgLayerCanvas.height, ms);
        }
      }
      const s = g.side / sky.side;
      const tf = 'translate(' + (g.dx + sky.x * s).toFixed(1) + 'px,' + (g.dz + sky.y * s).toFixed(1) + 'px) scale(' + s.toFixed(4) + ')';
      if (bgTf !== tf) { bgLayerCanvas.style.transform = tf; bgTf = tf; if (PERF) pc.layerTf++; }
    }
    positionGlow(zooming);
  }

  function drawRim(c, x0, y0, x1, y1) {
    const r = WORLD_R * k;
    const rx = sx(0), rz = sz(0);
    const nearest = Math.hypot(
      Math.max(x0 - rx, rx - x1, 0),
      Math.max(y0 - rz, rz - y1, 0));
    const farthest = Math.hypot(Math.max(rx - x0, x1 - rx), Math.max(rz - y0, y1 - rz));
    if (farthest > r) {
      const vg = c.createRadialGradient(rx, rz, r, rx, rz, r * 1.8);
      if (PERF) pc.gradients++;
      vg.addColorStop(0, 'rgba(8,8,18,0)');
      vg.addColorStop(1, 'rgba(8,8,18,0.6)');
      /* Even-odd avoids a clip mask pass */
      c.fillStyle = vg;
      c.beginPath();
      c.rect(x0, y0, x1 - x0, y1 - y0);
      c.arc(rx, rz, r, 0, Math.PI * 2);
      c.fill('evenodd');
    }
    if (r < nearest - 10 || r > farthest + 10) return;
    c.strokeStyle = 'rgba(131,50,172,0.12)';
    c.lineWidth = 7;
    c.beginPath();
    c.arc(rx, rz, r, 0, Math.PI * 2);
    c.stroke();
    c.strokeStyle = 'rgba(131,50,172,0.45)';
    c.lineWidth = 1.5;
    c.beginPath();
    c.arc(rx, rz, r, 0, Math.PI * 2);
    c.stroke();
  }

  /* False also when the rect is wholly inside: sub-px dashes cost per circumference */
  function zoneTouches(ex, ez, a, b, rot, x0, y0, x1, y1) {
    const pad = 2;
    const co = Math.cos(rot), si = Math.sin(rot);
    const hx = Math.sqrt(a * a * co * co + b * b * si * si);
    const hz = Math.sqrt(a * a * si * si + b * b * co * co);
    if (ex + hx < x0 - pad || ex - hx > x1 + pad || ez + hz < y0 - pad || ez - hz > y1 + pad) return false;
    const rho = 1 - pad / Math.min(a, b);
    if (rho <= 0) return true;
    const rho2 = rho * rho;
    const inside = (px, py) => {
      const dx = px - ex, dy = py - ez;
      const u = (dx * co + dy * si) / a, v = (-dx * si + dy * co) / b;
      return u * u + v * v < rho2;
    };
    return !(inside(x0, y0) && inside(x1, y0) && inside(x0, y1) && inside(x1, y1));
  }

  function drawZones(c, x0, y0, x1, y1) {
    const data = systems.getData();
    c.save();
    c.strokeStyle = 'rgba(92,225,230,0.15)';
    c.lineWidth = 1.5;
    c.setLineDash([0.5, 0.4]);
    for (const zid in data.zones) {
      const zone = data.zones[zid];
      if (!zone.position || !zone.radius || HIDDEN_ZONES.has(zid)) continue;
      const ex = sx(zone.position.x), ez = sz(zone.position.z);
      const a = zone.radius.rx * k, b = zone.radius.rz * k;
      const rot = (zone.rotation || 0) * Math.PI / 180;
      if (!zoneTouches(ex, ez, a, b, rot, x0, y0, x1, y1)) continue;
      if (PERF) pc.zoneStrokes++;
      c.beginPath();
      c.ellipse(ex, ez, a, b, rot, 0, Math.PI * 2);
      c.stroke();
    }
    c.restore();
  }

  /* Overscanned cache: exact at rest, slid by whole layer px mid-pan */
  const vecCanvas = document.createElement('canvas');
  vecCanvas.id = 'map2d-vectors';
  vecCanvas.className = 'gx-map2d-layer gx-m2-vectors';
  canvas.before(vecCanvas);
  const vecCtx = vecCanvas.getContext('2d', DRAWN);
  let vec = null, vecTf = '', vecShown = true;
  function showVec(on) {
    if (vecShown !== on) vecCanvas.style.display = on ? '' : 'none';
    vecShown = on;
  }

  function buildVec(lead) {
    const tb = PERF ? performance.now() : 0;
    const ox = Math.round(margin() * softDpr), oy = ox;
    const pw = Math.round(viewW * softDpr) + ox * 2, ph = Math.round(viewH * softDpr) + oy * 2;
    const resized = vecCanvas.width !== pw || vecCanvas.height !== ph;
    if (resized) {
      vecCanvas.width = pw;
      vecCanvas.height = ph;
    } else wipe(vecCtx);
    fitCss(vecCanvas, softDpr);
    const sp = lead ? Math.hypot(panVx, panVz) : 0;
    const lx = sp > 0.5 ? Math.round(LEAD * ox * panVx / sp) : 0;
    const ly = sp > 0.5 ? Math.round(LEAD * oy * panVz / sp) : 0;
    const ex = ox - lx, ey = oy - ly;
    vecCtx.setTransform(softDpr, 0, 0, softDpr, ex, ey);
    drawRim(vecCtx, -ex / softDpr, -ey / softDpr, (pw - ex) / softDpr, (ph - ey) / softDpr);
    drawZones(vecCtx, -ex / softDpr, -ey / softDpr, (pw - ex) / softDpr, (ph - ey) / softDpr);
    usePen(vecCtx, -ex, -ey, softDpr);
    drawOrbits(true, -ex / softDpr, -ey / softDpr, (pw - ex) / softDpr, (ph - ey) / softDpr);
    drawLanes(true, -ex / softDpr, -ey / softDpr, (pw - ex) / softDpr, (ph - ey) / softDpr);
    usePen(ctx, 0, 0);
    vec = { cx, cz, k, dpr: softDpr, cw: canvas.width, ch: canvas.height, ox, oy, lx, ly, room: NaN };
    if (PERF) {
      pc.vecBuilds++;
      perfEvent(resized ? 'vector cache+resize' : 'vector cache', 'rim+zones', pw * ph, performance.now() - tb);
    }
  }

  /* Whole layer px, or it blurs */
  function placeVec(dx, dy) {
    const tf = 'translate(' + -(vec.ox + dx) / softDpr + 'px,' + -(vec.oy + dy) / softDpr + 'px)';
    if (vecTf !== tf) vecCanvas.style.transform = vecTf = tf;
  }

  function drawStaticVectors(settled, kChanged) {
    if (!canvas.width || !canvas.height) return;
    const direct = kChanged || mapFilter.animating();
    showVec(!direct);
    if (direct) {
      /* Every zoom frame is a new scale, so a cache only adds a copy */
      vec = null;
      drawRim(ctx, 0, 0, viewW, viewH);
      drawZones(ctx, 0, 0, viewW, viewH);
      drawOrbits(true, 0, 0, viewW, viewH);
      drawLanes(true, 0, 0, viewW, viewH);
      return;
    }
    if (vec && vec.k === k && vec.dpr === softDpr && vec.cw === canvas.width && vec.ch === canvas.height) {
      const kd = k * softDpr;
      const dx = Math.round((cx - vec.cx) * kd) - vec.lx, dy = Math.round((cz - vec.cz) * kd) - vec.ly;
      const room = Math.min(vec.ox - Math.abs(dx), vec.oy - Math.abs(dy));
      const rate = vec.room - room;
      vec.room = room;
      const exact = vec.cx === cx && vec.cz === cz;
      const rebuild = room < 0 || (settled ? !exact && takeRaster() : softRoom(room / softDpr, rate / softDpr) && takeRaster());
      if (!rebuild) {
        placeVec(dx, dy);
        return;
      }
    }
    rasterFree = false;
    buildVec(!settled);
    placeVec(-vec.lx, -vec.ly);
  }

  /* The store's last row and column can lie past viewW and viewH */
  function wipe(c) {
    c.save();
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, c.canvas.width, c.canvas.height);
    c.restore();
  }

  function usePen(c, x, y, density = dpr) {
    pen = c;
    penX = x;
    penY = y;
    penDpr = density;
    c.setTransform(density, 0, 0, density, -x, -y);
  }

  const orbitAlpha = () => Math.min(1, Math.max(0, (k / K_DEFAULT - 5) / 3));

  function eachOrbit(still, x0, y0, x1, y1, each) {
    const data = systems.getData();
    for (const id in data.bodies) {
      const body = data.bodies[id];
      if (!body.parentId || body.position || mapFilter.alpha(id) <= 0) continue;
      const meta = systems.getBodyMeta(id);
      if (!meta?.orbital || !!data.bodies[meta.parentId]?.position !== still) continue;
      const pp = positions.get(meta.parentId);
      if (!pp) continue;
      const px = sx(pp.x), pz = sz(pp.z);
      const reach = meta.orbital.a * (1 + meta.orbital.e) * k + 2;
      if (px + reach < x0 || px - reach > x1 || pz + reach < y0 || pz - reach > y1) continue;
      each(id, px, pz, reach);
    }
  }

  function drawOrbits(still, x0, y0, x1, y1) {
    const alpha = orbitAlpha();
    if (alpha <= 0) return;
    pen.save();
    pen.strokeStyle = 'rgba(255,255,255,0.12)';
    eachOrbit(still, x0, y0, x1, y1, (id, px, pz) => {
      let path = orbitCache.get(id);
      if (!path) {
        const pts = systems.sampleOrbitXZ(id);
        if (!pts) return;
        path = new Path2D();
        path.moveTo(pts[0], pts[1]);
        for (let i = 2; i < pts.length; i += 2) path.lineTo(pts[i], pts[i + 1]);
        path.closePath();
        orbitCache.set(id, path);
      }
      pen.save();
      pen.translate(px, pz);
      pen.scale(k, k);
      pen.lineWidth = 3 / k;
      pen.globalAlpha = alpha * mapFilter.alpha(id);
      pen.stroke(path);
      pen.restore();
    });
    pen.restore();
  }

  /* In lane space, 0 to 1, so a moving lane keeps it. Lanes clear of the core void share one. */
  let plainLane = null;
  function laneGradient(l) {
    const { from, to } = l, hit = segCircleT(from.x, from.z, to.x, to.z, CORE_VOID_R);
    if (!hit && plainLane) return plainLane;
    if (hit && l.t0 === hit[0] && l.t1 === hit[1]) return l.grad;
    const grad = ctx.createLinearGradient(0, 0, 1, 0), stop = (t, alpha, at = t) => grad.addColorStop(at, laneColorAt(t, alpha));
    if (PERF) pc.gradients++;
    stop(0, 1);
    if (hit) {
      const [t0, t1] = hit;
      stop(t0, 1, Math.max(0, t0 - 0.02));
      stop(t0, 0.25);
      stop(t1, 0.25);
      stop(t1, 1, Math.min(1, t1 + 0.02));
      Object.assign(l, { t0, t1, grad });
    } else {
      stop(0.5, 1);
      plainLane = grad;
    }
    stop(1, 1);
    return grad;
  }

  /* In drawing order. A lane over something that moves stops being still for good. */
  let lanes = null;
  function layLanes() {
    const data = systems.getData();
    lanes = [];
    for (const laneId in data.hyperlanes) {
      const lane = data.hyperlanes[laneId];
      const a = systems.getPreferStation(lane.fromId), b = systems.getPreferStation(lane.toId);
      const from = positions.get(a), to = positions.get(b);
      if (from && to) lanes.push({ a, b, from, to, x1: NaN, z1: NaN, x2: NaN, z2: NaN, still: !!data.bodies[a].position && !!data.bodies[b].position });
    }
  }

  const side = (l, x, z) => (l.to.x - l.from.x) * (z - l.from.z) - (l.to.z - l.from.z) * (x - l.from.x);
  /* Lanes that meet at a body have one color there, so either can be on top */
  const crosses = (l, m) => l.a !== m.a && l.a !== m.b && l.b !== m.a && l.b !== m.b &&
    side(l, m.from.x, m.from.z) * side(l, m.to.x, m.to.z) <= 0 && side(m, l.from.x, l.from.z) * side(m, l.to.x, l.to.z) <= 0;
  function nears(l, x, z, reach) {
    const dx = l.to.x - l.from.x, dz = l.to.z - l.from.z;
    const t = Math.max(0, Math.min(1, ((x - l.from.x) * dx + (z - l.from.z) * dz) / (dx * dx + dz * dz || 1)));
    return Math.hypot(l.from.x + dx * t - x, l.from.z + dz * t - z) < reach;
  }

  const loops = [];
  function sortLanes() {
    if (!lanes) layLanes();
    loops.length = 0;
    if (orbitAlpha() > 0) eachOrbit(false, 0, 0, viewW, viewH, (id, px, pz, reach) => loops.push([wx(px), wz(pz), reach / k]));
    lanes.forEach((l, i) => {
      if (!l.still) return;
      const { from, to } = l;
      if (loops.some(([x, z, reach]) => nears(l, x, z, reach))) l.still = false;
      for (let j = 0; j < i && l.still; j++) if (!lanes[j].still && crosses(l, lanes[j])) l.still = false;
      if (l.still && l.x1 === from.x && l.z1 === from.z && l.x2 === to.x && l.z2 === to.z) return;
      l.x1 = from.x; l.z1 = from.z; l.x2 = to.x; l.z2 = to.z;
      vec = null;
    });
  }

  function drawLanes(still, x0, y0, x1, y1) {
    pen.save();
    pen.globalAlpha = 0.6;
    for (const l of lanes) {
      const { from, to } = l, long = Math.hypot(to.x - from.x, to.z - from.z);
      if (l.still !== still || long < 1e-6) continue;
      const ax = sx(from.x), az = sz(from.z), bx = sx(to.x), bz = sz(to.z);
      if (Math.max(ax, bx) < x0 || Math.min(ax, bx) > x1 || Math.max(az, bz) < y0 || Math.min(az, bz) > y1) continue;
      const dx = (bx - ax) * penDpr, dz = (bz - az) * penDpr;
      pen.setTransform(dx, dz, -dz, dx, ax * penDpr - penX, az * penDpr - penY);
      pen.lineWidth = 2 / k / long;
      pen.strokeStyle = laneGradient(l);
      pen.beginPath();
      pen.moveTo(0, 0);
      pen.lineTo(1, 0);
      pen.stroke();
    }
    pen.restore();
  }

  const fadesClose = (id, info) => info.tier === 'landmark' && id !== 'smbh' && !mapFilter.found(id);
  function dotAlpha(id, info, mapScale) {
    if (id !== selectedId && id !== trackedId && !mapFilter.found(id) && mapScale < (DOT_SHOW[info.tier] ?? 0)) return 0;
    if (fadesClose(id, info) && mapScale > LANDMARK_FADE) {
      return Math.max(0, 1 - (mapScale - LANDMARK_FADE));
    }
    return mapFilter.alpha(id);
  }

  function dotRadius(info, mapScale) {
    const show = Math.max(DOT_SHOW[info.tier] ?? 0, 1);
    const grow = Math.min(DOT_GROW_CAP[info.tier] ?? 2,
      1 + Math.max(0, mapScale - show) * DOT_GROW_RATE);
    return Math.max((info.size * grow * (info.boost ?? 1)) / 2, stations?.radius(info, mapScale * K_DEFAULT) ?? 0);
  }

  const smbhRadius = (mapScale) => 18 + Math.min(mapScale, 20) * 1.35;
  /* Rings draw over the hole's glow, so one there can't go on the canvas below it */
  const ringOnHole = () => [selectedId, hoveredId].some((id) => {
    const p = id && id !== 'smbh' && movesId(id) && positions.get(id), hole = positions.get('smbh');
    /* 7 covers the ring's gap and stroke */
    return p && hole && Math.hypot(p.x - hole.x, p.z - hole.z) * k < smbhRadius(k / K_DEFAULT) * 3.5 + dotRadius(bodyInfo(id), k / K_DEFAULT) + 7;
  });

  /* Gradients in local space, drawn under a translate, survive pans */
  let smbhGlow = null, smbhGlowR = NaN;

  function drawSMBH(mapScale) {
    const p = positions.get('smbh');
    if (!p) return;
    const px = sx(p.x), pz = sz(p.z);
    const r = smbhRadius(mapScale);
    if (px < -r * 4 || px > viewW + r * 4 || pz < -r * 4 || pz > viewH + r * 4) return;
    ctx.save();
    if (smbhGlowR !== r) {
      smbhGlow = ctx.createRadialGradient(0, 0, r, 0, 0, r * 3.5);
      if (PERF) pc.gradients++;
      smbhGlow.addColorStop(0, 'rgba(246,121,229,0.35)');
      smbhGlow.addColorStop(0.4, 'rgba(131,50,172,0.18)');
      smbhGlow.addColorStop(1, 'rgba(131,50,172,0)');
      smbhGlowR = r;
    }
    ctx.setTransform(dpr, 0, 0, dpr, px * dpr, pz * dpr);
    ctx.fillStyle = smbhGlow;
    ctx.beginPath();
    ctx.arc(0, 0, r * 3.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#000';
    ctx.beginPath();
    ctx.arc(px, pz, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,217,240,0.95)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(px, pz, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,144,224,0.35)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(px, pz, r + 2.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  function plainRgb(id) {
    const { bodies } = systems.getData(), body = bodies[id];
    if (!body.factionId) return bodyInfo(id).rgb;
    if (body.type !== 'planet' && body.type !== 'moon') return hexToRgb(mapFilter.STEEL);
    return hexToRgb(surfaceColor(id, bodies));
  }

  function dotColors(info, id, zoomT, plain) {
    const colorT = info.specRgb ? Math.max(plain, zoomT) : plain;
    if (info.colorT === colorT) return;
    info.colorT = colorT;
    const a = info.rgb, b = colorT > 0 ? info.specRgb ?? (info.plainRgb ??= plainRgb(id)) : null;
    const rgb = !b ? a : colorT >= 1 ? b
      : [Math.round(a[0] + (b[0] - a[0]) * colorT),
        Math.round(a[1] + (b[1] - a[1]) * colorT),
        Math.round(a[2] + (b[2] - a[2]) * colorT)];
    info.fill = rgbStr(rgb);
    info.halo0 = rgbaStr(rgb, 0.55);
    info.halo1 = rgbaStr(rgb, 0.18);
    info.halo2 = rgbaStr(rgb, 0);
    info.halo = null;
  }

  const portraits = new Map();
  function portraitImage(src) {
    let img = portraits.get(src);
    if (img === undefined) {
      try {
        img = new Image();
        img.decoding = 'async';
        img.onload = markDirty;
        img.src = new URL(src, import.meta.url).href;
      } catch {
        img = null;
      }
      portraits.set(src, img);
    }
    return img && img.complete && img.naturalWidth > 0 ? img : null;
  }

  const boosts = new Map();
  let boostAt = 0, boostRev = 0;
  function stepBoosts() {
    const now = performance.now();
    const dt = boostAt ? Math.min(0.1, (now - boostAt) / 1000) : 0;
    boostAt = now;
    if (selectedId && selectedId !== 'smbh' && !boosts.has(selectedId)) boosts.set(selectedId, bodyInfo(selectedId)?.boost ?? 1);
    const ease = 1 - Math.exp(-dt / BOOST_TAU);
    let active = false;
    boosts.forEach((v, id) => {
      const info = bodyInfo(id);
      const target = id === selectedId ? SELECT_BOOST : 1;
      let next = v + (target - v) * ease;
      if (Math.abs(target - next) < 0.002) next = target;
      if (info) info.boost = next;
      if (next !== v) boostRev++;
      if (next === target && id !== selectedId) boosts.delete(id);
      else boosts.set(id, next);
      if (next !== target) active = true;
    });
    if (!active) boostAt = 0;
    return active;
  }

  /* In drawing order; reach is in CSS px */
  const marks = [], markPool = [];
  let hoverMark = null;
  function collectMarks(mapScale) {
    marks.length = 0;
    hoverMark = null;
    const add = (p, id) => {
      const info = bodyInfo(id), alpha = info ? dotAlpha(id, info, mapScale) : 0;
      if (alpha <= 0) return;
      const x = sx(p.x), y = sz(p.z), r = dotRadius(info, mapScale), pad = Math.max(20, r * 3);
      if (x < -pad || x > viewW + pad || y < -pad || y > viewH + pad) return;
      const open = stations?.open(info, k) ?? 0, home = open > 0 && stations.homeOf(id);
      const m = markPool[marks.length] ??= {};
      const halo = open < 1 && (info.tier === 'star' || info.tier === 'landmark');
      m.reach = Math.max(halo ? r * 3 : r * 1.5 + 3, ringed(id) ? r + 7 : 0, home?.lined ? Math.hypot(home.x - p.x, home.z - p.z) * k + 4 : 0);
      m.id = id; m.info = info; m.p = p; m.alpha = alpha; m.x = x; m.y = y; m.r = r; m.open = open;
      marks.push(m);
      if (id === hoveredId) hoverMark = m;
    };
    positions.forEach((p, id) => { if (id !== selectedId && id !== 'smbh') add(p, id); });
    const picked = selectedId !== 'smbh' && positions.get(selectedId);
    if (picked) add(picked, selectedId);
  }

  const ringed = (id) => id === selectedId || id === hoveredId;
  function drawMarks(which, time) {
    const mapScale = k / K_DEFAULT, plain = mapFilter.plain(), zoomT = Math.max(0, Math.min(1, (mapScale - 4) / 11));
    for (const m of marks) if (which(m)) drawDot(m, zoomT, plain, time);
    pen.globalAlpha = 1;
  }

  function drawDot({ id, info, p, alpha, x: px, y: pz, r, open }, zoomT, plain, time) {
    dotColors(info, id, zoomT, plain);

    if ((info.tier === 'star' || info.tier === 'landmark') && open < 1) {
      const gr = r * 3;
      if (!info.halo || info.haloR !== r) {
        info.halo = pen.createRadialGradient(0, 0, r * 0.4, 0, 0, gr);
        if (PERF) pc.gradients++;
        info.halo.addColorStop(0, info.halo0);
        info.halo.addColorStop(0.5, info.halo1);
        info.halo.addColorStop(1, info.halo2);
        info.haloR = r;
      }
      pen.globalAlpha = alpha * (1 - open);
      pen.setTransform(penDpr, 0, 0, penDpr, px * penDpr - penX, pz * penDpr - penY);
      pen.fillStyle = info.halo;
      pen.beginPath();
      pen.arc(0, 0, gr, 0, Math.PI * 2);
      pen.fill();
      pen.setTransform(penDpr, 0, 0, penDpr, -penX, -penY);
    }

    pen.globalAlpha = alpha;
    if (open > 0) {
      stations.draw(pen, info, { p, x: px, y: pz, r, k, dpr: penDpr, plain, open, time, penX, penY });
      return;
    }
    pen.fillStyle = info.fill;
    pen.strokeStyle = 'rgba(10,10,20,0.75)';
    pen.lineWidth = 1;
    const img = info.portrait && portraitImage(info.portrait);
    if (img) {
      /* A clip would cost Chromium a multisampled copy of the canvas, 75 MB on a phone */
      const hw = img.naturalWidth / 2, hh = img.naturalHeight / 2;
      pen.save();
      pen.translate(px, pz);
      pen.scale(r / hw, r / hh);
      pen.translate(-hw, -hh);
      pen.fillStyle = img.pattern ??= ctx.createPattern(img, 'no-repeat');
      pen.beginPath();
      pen.ellipse(hw, hh, hw, hh, 0, 0, Math.PI * 2);
      pen.fill();
      pen.restore();
      pen.strokeStyle = info.fill;
      pen.lineWidth = 1.5;
      pen.beginPath();
      pen.arc(px, pz, r, 0, Math.PI * 2);
      pen.stroke();
    } else if (info.tier === 'gng') {
      const s = r * 2;
      pen.fillRect(px - r, pz - r, s, s);
      pen.strokeRect(px - r, pz - r, s, s);
    } else {
      pen.beginPath();
      pen.arc(px, pz, r, 0, Math.PI * 2);
      pen.fill();
      pen.stroke();
    }
  }

  function aimFocus() {
    const toX = focusAt.x === null ? 0 : focusAt.x - viewW / 2;
    const toY = focusAt.y === null ? 0 : focusAt.y - viewH / 2;
    if (toX === focus.toX && toY === focus.toY) return;
    focus.toX = toX;
    focus.toY = toY;
    markDirty();
  }

  function stepFocus() {
    if (focus.x === focus.toX && focus.y === focus.toY) return false;
    const now = performance.now(), dt = focus.step ? Math.min(0.1, (now - focus.step) / 1000) : 0;
    const ease = 1 - Math.exp(-dt / BOOST_TAU);
    focus.step = now;
    focus.x += (focus.toX - focus.x) * ease;
    focus.y += (focus.toY - focus.y) * ease;
    if (!flyAnim && trackedId && !calm.matches && Math.hypot(focus.toX - focus.x, focus.toY - focus.y) >= 0.25) return true;
    snapFocus();
    return false;
  }

  function snapFocus() {
    focus.x = focus.toX;
    focus.y = focus.toY;
    focus.step = 0;
  }

  function drawRing(id, pad, alpha) {
    const p = positions.get(id), mapScale = k / K_DEFAULT;
    if (!p) return;
    const info = bodyInfo(id);
    const base = id === 'smbh' ? smbhRadius(mapScale) : info ? dotRadius(info, mapScale) : 4;
    const radius = base + pad;
    pen.save();
    pen.globalAlpha = alpha;
    pen.strokeStyle = info?.spectral || info?.color || '#fff';
    pen.lineWidth = 1.5;
    pen.beginPath();
    pen.arc(sx(p.x), sz(p.z), radius, 0, Math.PI * 2);
    pen.stroke();
    pen.restore();
  }
  function drawRings(which) {
    if (hoveredId && hoveredId !== selectedId && which(hoveredId)) drawRing(hoveredId, 3.5, 0.6);
    if (selectedId && which(selectedId)) drawRing(selectedId, 5, 0.9);
  }

  /* When only the clock moves, only moving marks and those they touch redraw, here, below the main canvas */
  const moversCanvas = document.createElement('canvas');
  moversCanvas.className = 'gx-map2d-layer gx-m2-vectors';
  canvas.before(moversCanvas);
  const moversCtx = moversCanvas.getContext('2d', DRAWN);
  /* CSS px */
  const spread = { x: 0, y: 0, w: 0, h: 0 };
  let resting = false, restTick = NaN, moversShown = true;
  const covered = new Set();
  const moves = (m) => !m.info.fixed || covered.has(m.id);

  function showMovers(on) {
    if (moversShown !== on) moversCanvas.style.display = on ? '' : 'none';
    moversShown = on;
  }

  const touches = (m, n) => Math.hypot(m.x - n.x, m.y - n.y) <= m.reach + n.reach + 2;
  function coverMarks() {
    let more = false, again;
    do {
      again = false;
      for (let i = marks.length - 1; i >= 0; i--) {
        const m = marks[i];
        if (moves(m)) continue;
        /* A hover ring covers marks drawn after its body too, so covering one can cover others */
        let under = hoverMark && hoverMark !== m && moves(hoverMark) && touches(m, hoverMark);
        for (let j = i + 1; j < marks.length && !under; j++) under = moves(marks[j]) && touches(m, marks[j]);
        if (!under) continue;
        covered.add(m.id);
        more = again = true;
      }
    } while (again);
    return more;
  }

  const box = [0, 0, 0, 0];
  function grow(x0, y0, x1, y1) {
    box[0] = Math.min(box[0], Math.max(0, x0)); box[1] = Math.min(box[1], Math.max(0, y0));
    box[2] = Math.max(box[2], Math.min(viewW, x1)); box[3] = Math.max(box[3], Math.min(viewH, y1));
  }
  function growAround(x, y, reach) {
    if (x + reach > 0 && x - reach < viewW && y + reach > 0 && y - reach < viewH) grow(x - reach, y - reach, x + reach, y + reach);
  }
  function growAlong(ax, ay, bx, by) {
    let t0 = 0, t1 = 1;
    for (const [from, run, size] of [[ax, bx - ax, viewW], [ay, by - ay, viewH]]) {
      if (!run) {
        if (from < -2 || from > size + 2) return;
        continue;
      }
      const a = (-2 - from) / run, b = (size + 2 - from) / run;
      t0 = Math.max(t0, Math.min(a, b));
      t1 = Math.min(t1, Math.max(a, b));
    }
    if (t0 >= t1) return;
    const x0 = ax + (bx - ax) * t0, x1 = ax + (bx - ax) * t1, y0 = ay + (by - ay) * t0, y1 = ay + (by - ay) * t1;
    grow(Math.min(x0, x1) - 2, Math.min(y0, y1) - 2, Math.max(x0, x1) + 2, Math.max(y0, y1) + 2);
  }

  function fitMovers() {
    box[0] = box[1] = Infinity;
    box[2] = box[3] = -Infinity;
    if (orbitAlpha() > 0) eachOrbit(false, 0, 0, viewW, viewH, (id, px, pz, reach) => growAround(px, pz, reach));
    for (const l of lanes) if (!l.still) growAlong(sx(l.from.x), sz(l.from.z), sx(l.to.x), sz(l.to.z));
    for (const m of marks) if (moves(m)) growAround(m.x, m.y, m.reach);
    if (box[0] >= box[2] || box[1] >= box[3]) return false;
    const [x0, y0, x1, y1] = box;
    /* 100 covers the room added below */
    const loose = spread.w * spread.h > (x1 - x0 + 100) * (y1 - y0 + 100) * 1.5;
    if (!loose && x0 >= spread.x && y0 >= spread.y && x1 <= spread.x + spread.w && y1 <= spread.y + spread.h) return true;
    const room = 24, down = (v) => Math.floor(Math.max(0, v - room) / whole) * whole, up = (v, end) => Math.ceil(Math.min(end, v + room) / whole) * whole;
    spread.x = down(x0);
    spread.y = down(y0);
    spread.w = up(x1, viewW) - spread.x;
    spread.h = up(y1, viewH) - spread.y;
    moversCanvas.width = Math.round(spread.w * dpr);
    moversCanvas.height = Math.round(spread.h * dpr);
    fitCss(moversCanvas, dpr);
    moversCanvas.style.transform = 'translate(' + spread.x + 'px,' + spread.y + 'px)';
    return true;
  }

  function drawAtRest(time) {
    const mapScale = k / K_DEFAULT, tick = stations?.tick(time) ?? 0;
    if (!resting) covered.clear();
    if (coverMarks() || !resting || tick !== restTick) {
      wipe(ctx);
      drawMarks((m) => !moves(m), time);
      drawSMBH(mapScale);
      drawRings((id) => id === 'smbh' || !movesId(id));
      drawMeasure();
      restTick = tick;
      resting = true;
    }
    const some = fitMovers();
    showMovers(some);
    if (!some) return;
    usePen(moversCtx, Math.round(spread.x * dpr), Math.round(spread.y * dpr));
    wipe(pen);
    drawOrbits(false, 0, 0, viewW, viewH);
    drawLanes(false, 0, 0, viewW, viewH);
    drawMarks(moves, time);
    drawRings((id) => id !== 'smbh' && movesId(id));
    usePen(ctx, 0, 0);
  }
  const movesId = (id) => !bodyInfo(id)?.fixed || covered.has(id);

  /* All writes, then all reads: one layout flush per batch */
  function createLabels(ids) {
    const data = systems.getData();
    const fixedFrag = document.createDocumentFragment();
    const movingFrag = document.createDocumentFragment();
    const made = [];
    for (const id of ids) {
      const info = bodyInfo(id);
      const el = document.createElement('div');
      el.className = 'gx-m2-label';
      el.dataset.tier = info.tier;
      el.textContent = displayName(id, data.bodies[id], info.tier);
      (info.fixed ? fixedFrag : movingFrag).appendChild(el);
      const L = { el, fixed: info.fixed, w: 0, h: 0, tx: NaN, ty: NaN, op: '0' };
      labelEls.set(id, L);
      made.push(L);
    }
    staticLabelLayer.appendChild(fixedFrag);
    labelLayer.appendChild(movingFrag);
    for (const L of made) { L.w = L.el.offsetWidth; L.h = L.el.offsetHeight; }
    if (PERF) { pc.labelsCreated += made.length; pc.labelBatches++; }
  }

  function buildZoneLabels() {
    zonesBuilt = true;
    const data = systems.getData();
    zoneSig = zoneSignature(data);
    const frag = document.createDocumentFragment();
    for (const zid in data.zones) {
      const zone = data.zones[zid];
      if (!zone.position || HIDDEN_ZONES.has(zid)) continue;
      const el = document.createElement('div');
      el.className = 'gx-zone-label-2d';
      el.innerHTML = (ZONE_DISPLAY[zid] || zone.name).replace(/\n/g, '<br>');
      if (zone.factionId && data.factions[zone.factionId]) {
        el.style.color = data.factions[zone.factionId].color;
      }
      frag.appendChild(el);
      zoneEls.push({ el, x: zone.position.x, z: zone.position.z, w: 0, h: 0, tx: NaN, ty: NaN, rect: [0, 0, 0, 0] });
    }
    staticLabelLayer.appendChild(frag);
    measureZones();
  }

  function measureZones() {
    for (const zl of zoneEls) { zl.w = zl.el.offsetWidth; zl.h = zl.el.offsetHeight; }
  }

  const spot = [0, 0];
  function labelSpot(id, info, L, px, pz, mapScale, out) {
    const dotR = dotRadius(info, mapScale) + 1;
    out[0] = px - L.w / 2;
    if (id === 'smbh') out[1] = pz + smbhRadius(mapScale) + 6;
    else if (info.tier === 'landmark') out[1] = pz - L.h / 2;
    else if (info.tier === 'child' || info.tier === 'star') out[1] = pz + dotR + 3;
    else out[1] = pz - dotR - 3 - L.h;
  }

  function placeLabel(L, x, y) {
    const tx = Math.round(x), ty = Math.round(y);
    if (L.tx === tx && L.ty === ty) return false;
    L.tx = tx; L.ty = ty;
    L.el.style.transform = 'translate(' + tx + 'px,' + ty + 'px)';
    return true;
  }

  function labelAlpha(id, info, mapScale) {
    const th = LABEL_SHOW[info.tier] ?? 0;
    const base = LABEL_OPACITY[info.tier] ?? 0.7;
    let a = th === 0 || mapFilter.found(id) ? base : Math.min(1, (mapScale - th) / (LABEL_FADE_RANGE[info.tier] ?? 2)) * base;
    if (fadesClose(id, info) && mapScale > LANDMARK_FADE) {
      a = Math.max(0, 1 - (mapScale - LANDMARK_FADE)) * base;
    }
    return a;
  }

  /* A paused map draws no second pass to bring a label back */
  function forgetHidden() {
    declutter.clear();
    lastDeclutterAt = 0;
  }

  /* A hidden label needs 2 clear passes to come back, or it flickers */
  function declutterPass(cands, zoneRects) {
    const kept = zoneRects.slice();
    cands.sort((a, b) => a.prio - b.prio);
    for (const c of cands) {
      const st = declutter.get(c.id) || { hidden: false, clear: 0 };
      if (kept.some(r => rectsOverlap(r, c.rect))) {
        st.hidden = true;
        st.clear = 0;
      } else if (st.hidden && ++st.clear >= 2) {
        st.hidden = false;
      }
      if (!st.hidden || c.prio === 0) kept.push(c.rect);
      declutter.set(c.id, st);
    }
  }

  function updateLabels(mapScale, settled) {
    if (!slAnchor) slAnchor = { cx: NaN, cz: NaN, k: NaN, vw: 0, vh: 0 };
    if (settled || slAnchor.k !== k || slAnchor.vw !== viewW || slAnchor.vh !== viewH) {
      slAnchor.cx = cx; slAnchor.cz = cz; slAnchor.k = k; slAnchor.vw = viewW; slAnchor.vh = viewH;
    }
    const ox = Math.round((slAnchor.cx - cx) * k), oy = Math.round((slAnchor.cz - cz) * k);
    if (ox !== slOx || oy !== slOy) {
      slOx = ox; slOy = oy;
      staticLabelLayer.style.transform = ox || oy ? 'translate(' + ox + 'px,' + oy + 'px)' : '';
      if (PERF) pc.staticTf++;
    }
    const ax = (x) => (x - slAnchor.cx) * k + viewW / 2;
    const az = (z) => (z - slAnchor.cz) * k + viewH / 2;

    /* Every label up front, so pans never create or measure one */
    if (!labelsPrimed) {
      labelsPrimed = true;
      missing.length = 0;
      positions.forEach((p, id) => { if (!labelEls.has(id) && bodyInfo(id)) missing.push(id); });
      if (missing.length) createLabels(missing);
    }
    let n = 0;
    missing.length = 0;
    positions.forEach((p, id) => {
      const info = bodyInfo(id);
      if (!info) return;
      const forced = id === selectedId || id === trackedId || id === hoveredId;
      let a = labelAlpha(id, info, mapScale);
      if (forced) a = Math.max(a, 1);
      a *= mapFilter.alpha(id);
      const px = sx(p.x), pz = sz(p.z);
      if (a <= 0 || dotAlpha(id, info, mapScale) <= 0 ||
          px < -150 || px > viewW + 150 || pz < -60 || pz > viewH + 60) {
        const L = labelEls.get(id);
        if (L && L.op !== '0') { L.el.style.opacity = '0'; L.op = '0'; }
        return;
      }
      const c = candPool[n] || (candPool[n] = { id: '', info: null, L: null, a: 0, px: 0, pz: 0, prio: 0, rect: [0, 0, 0, 0] });
      n++;
      c.id = id; c.info = info; c.a = a; c.px = px; c.pz = pz;
      c.prio = forced ? 0 : mapFilter.found(id) ? FOUND_PRIO : (LABEL_PRIO[info.tier] ?? 9);
      c.L = labelEls.get(id) || null;
      if (!c.L) missing.push(id);
    });
    if (!zonesBuilt) buildZoneLabels();
    if (missing.length) createLabels(missing);

    const zoneAlpha = Math.max(0, Math.min(1, (4 - mapScale) / 2));
    const zoneOp = zoneAlpha.toFixed(2);
    zoneRects.length = 0;
    for (const zl of zoneEls) {
      const px = sx(zl.x), pz = sz(zl.z);
      if (zoneAlpha > 0.01 && placeLabel(zl, ax(zl.x) - zl.w / 2, az(zl.z) - zl.h / 2) && PERF) pc.zoneTf++;
      if (zl.op !== zoneOp) { zl.el.style.opacity = zoneOp; zl.op = zoneOp; }
      if (zoneAlpha > 0.05) {
        const r = zl.rect;
        r[0] = px - zl.w / 2; r[1] = pz - zl.h / 2; r[2] = zl.w; r[3] = zl.h;
        zoneRects.push(r);
      }
    }

    cands.length = 0;
    for (let i = 0; i < n; i++) {
      const c = candPool[i];
      const { id, info, px, pz } = c;
      const L = c.L || (c.L = labelEls.get(id));
      const r = c.rect;
      labelSpot(id, info, L, px, pz, mapScale, r);
      r[2] = L.w; r[3] = L.h;
      let moved;
      if (info.fixed) {
        const p = positions.get(id);
        labelSpot(id, info, L, ax(p.x), az(p.z), mapScale, spot);
        moved = placeLabel(L, spot[0], spot[1]);
      } else {
        moved = placeLabel(L, r[0], r[1]);
      }
      if (moved && PERF) pc.labelTf++;
      cands.push(c);
    }

    const now = performance.now();
    if (now - lastDeclutterAt >= DECLUTTER_MS) {
      lastDeclutterAt = now;
      declutterPass(cands, zoneRects);
    }
    for (const c of cands) {
      const hidden = c.prio !== 0 && declutter.get(c.id)?.hidden;
      const op = hidden ? '0' : Math.min(1, c.a).toFixed(2);
      if (c.L.op !== op) { c.L.el.style.opacity = op; c.L.op = op; }
    }
  }

  const fmtLy = (ly) => Math.round(ly).toLocaleString() + ' ly';

  const measureRests = () => !measurePts.length || (measureDone && measurePts.every((p) => !p.id || bodyInfo(p.id)?.fixed));

  function drawMeasure() {
    if (!measurePts.length) return;
    const pts = measurePts.map(measurePt).filter(Boolean);
    if (!pts.length) return;
    /* Distances run from the station, not from where its sprite sits */
    const homes = measurePts.filter(measurePt).map((p) => stations?.homeOf(p.id) ?? measurePt(p));
    ctx.save();
    ctx.strokeStyle = 'rgba(92,225,230,0.9)';
    ctx.fillStyle = 'rgba(92,225,230,0.9)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(sx(pts[0].x), sz(pts[0].z));
    for (let i = 1; i < pts.length; i++) ctx.lineTo(sx(pts[i].x), sz(pts[i].z));
    const rubber = !measureDone && !dragging;
    if (rubber) ctx.lineTo(lastMouseX, lastMouseY);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.font = '600 12px "League Spartan", sans-serif';
    ctx.textAlign = 'center';
    let total = 0;
    const segLabel = (x1, z1, x2, z2, mx, my) => {
      const d = Math.hypot(x2 - x1, z2 - z1) * NICE_CONSTANT;
      total += d;
      ctx.strokeStyle = 'rgba(10,10,20,0.9)';
      ctx.lineWidth = 3;
      ctx.strokeText(fmtLy(d), mx, my - 5);
      ctx.fillText(fmtLy(d), mx, my - 5);
    };
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i], from = homes[i - 1], to = homes[i];
      segLabel(from.x, from.z, to.x, to.z, (sx(a.x) + sx(b.x)) / 2, (sz(a.z) + sz(b.z)) / 2);
    }
    if (rubber) {
      const a = pts[pts.length - 1], from = homes[homes.length - 1];
      segLabel(from.x, from.z, wx(lastMouseX), wz(lastMouseY),
        (sx(a.x) + lastMouseX) / 2, (sz(a.z) + lastMouseY) / 2);
    }

    for (const p of pts) {
      ctx.beginPath();
      ctx.arc(sx(p.x), sz(p.z), 3, 0, Math.PI * 2);
      ctx.fill();
    }

    if (total > 0) {
      const end = pts[pts.length - 1];
      const bx = (measureDone ? sx(end.x) : lastMouseX) + 16;
      const by = (measureDone ? sz(end.z) : lastMouseY) + 20;
      const text = 'Σ ' + fmtLy(total);
      const tw = ctx.measureText(text).width;
      ctx.fillStyle = 'rgba(13,13,26,0.88)';
      ctx.strokeStyle = 'rgba(92,225,230,0.45)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(bx, by - 13, tw + 14, 20, 4);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = 'rgba(92,225,230,0.95)';
      ctx.textAlign = 'left';
      ctx.fillText(text, bx + 7, by + 1);
    }
    ctx.restore();
  }

  const perfAcc = {}, perfMax = {}, perfTot = {};
  let perfN = 0, perfPrintAt = 0;
  const perfAdd = (name, d) => {
    perfAcc[name] = (perfAcc[name] || 0) + d;
    perfMax[name] = Math.max(perfMax[name] || 0, d);
    perfTot[name] = (perfTot[name] || 0) + d;
  };
  const perfMark = (name, t0) => {
    const t1 = performance.now();
    perfAdd(name, t1 - t0);
    return t1;
  };

  function draw(rotationTime, clockOnly) {
    let t = PERF ? performance.now() : 0;
    const t0 = t;
    if (PERF) pc.draws++;
    rasterFree = true;
    rasterDeferred = false;

    const boosting = stepBoosts(), refocusing = stepFocus();
    ensurePositions(rotationTime);
    const rev = mapFilter.step();
    if (rev !== filterRev) {
      filterRev = rev;
      forgetHidden();
      vec = null;
    }
    if (PERF) t = perfMark('flatten', t);
    if (trackedId && !flyAnim && (!dragging || pinchAt)) {
      const tp = positions.get(trackedId);
      if (tp) { cx = tp.x - focus.x / k; cz = tp.z - focus.y / k; }
    }
    const mapScale = k / K_DEFAULT;
    const kChanged = k !== prevK;
    const moving = kChanged || cx !== prevCx || cz !== prevCz;
    /* A held drag with a still pointer isn't rest */
    const settled = !moving && !dragging;
    if (kChanged || settled) {
      panVx = panVz = 0;
    } else if (moving) {
      panVx = panVx * 0.5 + (cx - prevCx) * k * 0.5;
      panVz = panVz * 0.5 + (cz - prevCz) * k * 0.5;
    }
    prevCx = cx; prevCz = cz; prevK = k;
    restPending = moving;

    updateLayers();
    if (PERF) t = perfMark('layers', t);
    const arriving = pixels?.draw({ cx, cz, k, viewW, viewH, time: rotationTime, positions, selectedId, trackedId });
    if (PERF) t = perfMark('rocks+ships', t);
    const g = firmamentGeom();
    if (starsAt.t !== rotationTime || starsAt.dx !== g.dx || starsAt.dz !== g.dz || starsAt.side !== g.side) {
      wipe(starsCtx);
      starsCtx.setTransform(skyDpr, 0, 0, skyDpr, 0, 0);
      firmament.drawStars(starsCtx, g.dx, g.dz, g.side, viewW, viewH, rotationTime, skyDpr);
      if (firmament.isReady()) {
        starsAt.t = rotationTime; starsAt.dx = g.dx; starsAt.dz = g.dz; starsAt.side = g.side;
      }
      if (PERF) pc.starsDraws++;
    }
    if (PERF) t = perfMark('stars', t);
    usePen(ctx, 0, 0);
    collectMarks(mapScale);
    sortLanes();
    const rest = clockOnly && !moving && !boosting && !arriving && measureRests() && !mapFilter.animating() && placedArrival === 1 && !ringOnHole();
    if (!rest) {
      showMovers(resting = false);
      wipe(ctx);
    }
    drawStaticVectors(settled, kChanged);
    if (PERF) t = perfMark('still vectors', t);
    if (rest) drawAtRest(rotationTime);
    else {
      drawOrbits(false, 0, 0, viewW, viewH);
      drawLanes(false, 0, 0, viewW, viewH);
      drawMarks(() => true, rotationTime);
      drawSMBH(mapScale);
      drawRings(() => true);
      drawMeasure();
    }
    if (PERF) t = perfMark('marks', t);
    updateLabels(mapScale, settled);
    if (rasterDeferred || boosting || refocusing || arriving || placedArrival < 1 || mapFilter.animating()) dirty = true;
    if (PERF) {
      pc.drawMs += perfMark('labels', t) - t0;
      perfN++;
    }
  }

  function perfPrint() {
    const now = performance.now();
    if (now - perfPrintAt < 2000) return;
    perfPrintAt = now;
    if (!perfN) return;
    const rows = {};
    for (const [n, v] of Object.entries(perfAcc)) {
      rows[n] = { avg: +(v / Math.max(1, perfN)).toFixed(2), max: +perfMax[n].toFixed(2) };
      perfAcc[n] = 0;
      perfMax[n] = 0;
    }
    rows.draws = { avg: perfN, max: 0 };
    console.table(rows);
    perfN = 0;
  }

  function updateScaleBar() {
    if (k === lastBarK) return;
    lastBarK = k;
    const barEl = document.getElementById('scale-bar');
    const lineEl = document.getElementById('scale-bar-line');
    const labelEl = document.getElementById('scale-bar-label');
    if (!barEl) return;
    const lyPerPx = NICE_CONSTANT / k;
    const maxBarPx = Math.min(window.innerWidth * 0.3, 280);
    let bestLy = null;
    for (let i = NICE_DISTANCES.length - 1; i >= 0; i--) {
      if (NICE_DISTANCES[i] / lyPerPx <= maxBarPx) { bestLy = NICE_DISTANCES[i]; break; }
    }
    if (!bestLy) { barEl.style.visibility = 'hidden'; return; }
    barEl.style.visibility = 'visible';
    lineEl.style.width = Math.round(bestLy / lyPerPx) + 'px';
    labelEl.textContent = bestLy === NICE_CONSTANT
      ? '69 ly (1 map unit)'
      : bestLy.toLocaleString() + ' ly';
  }

  function zoomAt(factor, ax, ay) {
    const newK = Math.min(Math.max(k * factor, kMin), K_MAX);
    if (newK === k) return;
    const wxA = wx(ax), wzA = wz(ay);
    k = newK;
    cx = wxA - (ax - viewW / 2) / k;
    cz = wzA - (ay - viewH / 2) / k;
    clampCam();
    queueSave();
    markDirty();
  }

  function zoomFocal(factor) {
    let ax = lastMouseX, ay = lastMouseY;
    if (selectedId && positions) {
      const p = positions.get(selectedId);
      if (p) { ax = sx(p.x); ay = sz(p.z); }
    }
    zoomAt(factor, ax, ay);
  }

  function hitTest(mx, my, reach = 8) {
    if (!positions) return null;
    const mapScale = k / K_DEFAULT;
    let best = null, bestD2 = Infinity;
    positions.forEach((p, id) => {
      const info = bodyInfo(id);
      if (!info || !mapFilter.shown(id) || dotAlpha(id, info, mapScale) <= 0) return;
      const dx = sx(p.x) - mx, dy = sz(p.z) - my;
      const d2 = dx * dx + dy * dy;
      const base = id === 'smbh' ? smbhRadius(mapScale) : dotRadius(info, mapScale);
      const r = Math.max(base + 4, reach);
      if (d2 < r * r && d2 < bestD2) { best = id; bestD2 = d2; }
    });
    return best;
  }

  function flyTo(id) {
    ensurePositions(lastRotTime);
    const p = positions.get(id);
    if (!p) return;
    trackedId = id;
    callbacks.onTrack?.(id);
    const info = bodyInfo(id);
    const toK = Math.max(visitScale(info.tier) * K_DEFAULT, k);
    flyAnim = {
      id, fromCx: cx, fromCz: cz, fromK: k,
      toCx: p.x - focus.toX / toK, toCz: p.z - focus.toY / toK, toK,
      start: performance.now(), duration: 800
    };
    markDirty();
  }

  /* Brings a tapped place out from under the info panel */
  function reveal(id) {
    stopReveal();
    const p = positions?.get(id), info = bodyInfo(id);
    if (!p || trackedId || flyAnim) return;
    const r = Math.min(REVEAL_EDGE, info ? dotRadius(info, k / K_DEFAULT) : REVEAL_EDGE);
    if (!(sx(p.x) + r > focusAt.right || sz(p.z) + r > focusAt.bottom)) return;
    flyAnim = {
      id, slide: true, offX: focus.toX, offY: focus.toY, fromCx: cx, fromCz: cz, fromK: k,
      toCx: cx, toCz: cz, toK: k,
      start: performance.now(), duration: calm.matches ? 1 : REVEAL_MS
    };
    panMax = Math.max(panMax, Math.hypot(p.x - focus.toX / k, p.z - focus.toY / k));
    markDirty();
  }

  function stopReveal() {
    if (!flyAnim?.slide) return;
    flyAnim = null;
    queueSave();
  }

  function resetView() {
    releaseTracking();
    flyAnim = {
      fromCx: cx, fromCz: cz, fromK: k,
      toCx: 0, toCz: 0, toK: Math.max(K_DEFAULT, kMin),
      start: performance.now(), duration: 1000
    };
    markDirty();
  }

  function stepFly() {
    const raw = (performance.now() - flyAnim.start) / flyAnim.duration;
    const t = raw >= 1 ? 1 : raw * raw * (3 - 2 * raw);
    /* The target moves in flight */
    const goal = flyAnim.id && positions?.get(flyAnim.id);
    if (goal) {
      const { slide, offX, offY, toK } = flyAnim;
      flyAnim.toCx = goal.x - (slide ? offX : focus.toX) / toK;
      flyAnim.toCz = goal.z - (slide ? offY : focus.toY) / toK;
    }
    cx = flyAnim.fromCx + (flyAnim.toCx - flyAnim.fromCx) * t;
    cz = flyAnim.fromCz + (flyAnim.toCz - flyAnim.fromCz) * t;
    k = flyAnim.fromK + (flyAnim.toK - flyAnim.fromK) * t;
    if (raw >= 1) {
      flyAnim = null;
      queueSave();
    }
    markDirty();
  }

  const keysHeld = () => keys.KeyW || keys.KeyS || keys.KeyA || keys.KeyD || keys.KeyQ || keys.KeyE;

  /* On the frame loop, because a CSS animation redraws at the screen's full refresh rate */
  const title = document.querySelector('.gx-title');
  let titleGlow = '';
  function pulseTitle() {
    const next = (0.5 + 0.5 * Math.cos(performance.now() / TITLE_MS * Math.PI * 2)).toFixed(3);
    if (next !== titleGlow) title?.style.setProperty('--gx-title-glow', titleGlow = next);
  }

  /* False lets a paused loop park */
  function frame(delta, rotationTime, rotating) {
    if (!active) return false;
    if (PERF) pc.frames++;
    if (staleData) refreshData();
    /* T=0 changes the clock even while paused */
    if (!rotating && rotationTime !== lastRotTime) markDirty();
    lastRotTime = rotationTime;
    if (flyAnim) stepFly();
    if (rotating) pulseTitle();

    if (k !== lastKForSettle) {
      lastKForSettle = k;
      settleAt = performance.now() + 200;
    } else if (settleAt && performance.now() >= settleAt) {
      settleAt = 0;
      markDirty();
    }

    if (keys.KeyW || keys.KeyS || keys.KeyA || keys.KeyD) {
      const step = PAN_SPEED * (keys.ShiftLeft || keys.ShiftRight ? 3 : 1) / k;
      if (keys.KeyW) cz -= step;
      if (keys.KeyS) cz += step;
      if (keys.KeyA) cx -= step;
      if (keys.KeyD) cx += step;
      clampCam();
      queueSave();
      releaseTracking();
      markDirty();
    }
    if (keys.KeyE) zoomFocal(1 + ZOOM_SPEED);
    else if (keys.KeyQ) zoomFocal(1 - ZOOM_SPEED);

    if (dirty || rotating || restPending) {
      const clockOnly = !dirty && !restPending;
      dirty = false;
      draw(rotationTime, clockOnly);
      updateScaleBar();
    }
    if (PERF) perfPrint();
    return rotating || dirty || restPending || !!flyAnim || settleAt !== 0 || !!keysHeld();
  }

  const reach = (e) => e.pointerType === 'touch' ? 22 : 8;

  function startDrag({ x, y }) {
    dragStartX = x;
    dragStartY = y;
    dragCx = cx;
    dragCz = cz;
  }

  function pinch() {
    const [a, b] = pointers.values();
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, gap: Math.max(Math.hypot(a.x - b.x, a.y - b.y), 1) };
  }

  function liftPointer(e) {
    if (!pointers.delete(e.pointerId)) return;
    pinchAt = pointers.size > 1 ? pinch() : null;
    dragging = pointers.size > 0;
    if (pointers.size === 1) startDrag(...pointers.values());
    /* A drag held still can park a paused loop before the map settles */
    markDirty();
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || (dragging && e.pointerType !== gestureType)) return;
    if (e.isPrimary) pointers.clear();
    gestureType = e.pointerType;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    dragging = true;
    dragMoved = pointers.size > 1;
    pinchAt = dragMoved ? pinch() : null;
    startDrag({ x: e.clientX, y: e.clientY });
    try { canvas.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
  });

  canvas.addEventListener('pointermove', (e) => {
    lastMouseX = e.clientX;
    lastMouseY = e.clientY;
    const held = pointers.get(e.pointerId);
    if (held) { held.x = e.clientX; held.y = e.clientY; }
    if (pinchAt) {
      const now = pinch();
      flyAnim = null;
      if (!trackedId) {
        cx -= (now.x - pinchAt.x) / k;
        cz -= (now.y - pinchAt.y) / k;
        clampCam();
      }
      zoomAt(now.gap / pinchAt.gap, trackedId ? viewW / 2 + focus.x : now.x, trackedId ? viewH / 2 + focus.y : now.y);
      pinchAt = now;
      queueSave();
      markDirty();
      return;
    }
    if (held) {
      const touch = e.pointerType === 'touch';
      const far = Math.max(Math.abs(held.x - dragStartX), Math.abs(held.y - dragStartY)) > (touch ? 8 : 3);
      if (touch && !dragMoved) {
        if (!far) return;
        startDrag(held);
      }
      if (far) { dragMoved = true; releaseTracking(); }
      /* A reveal slide has moved the map since the press */
      if (flyAnim?.slide) startDrag(held);
      cx = dragCx - (held.x - dragStartX) / k;
      cz = dragCz - (held.y - dragStartY) / k;
      clampCam();
      queueSave();
      flyAnim = null;
      markDirty();
      return;
    }
    const hit = hitTest(e.clientX, e.clientY);
    if (hit !== hoveredId) {
      hoveredId = hit;
      canvas.style.cursor = hit ? 'pointer' : '';
      markDirty();
    }
    if (measurePts.length && !measureDone) markDirty();
  });

  canvas.addEventListener('pointercancel', liftPointer);
  canvas.addEventListener('lostpointercapture', liftPointer);

  canvas.addEventListener('pointerup', (e) => {
    if (!pointers.has(e.pointerId)) return;
    liftPointer(e);
    if (e.button !== 0 || dragMoved) return;
    if (e.ctrlKey) {
      if (measureDone) clearMeasure();
      pushWaypoint(measureWaypoint(e));
      markDirty();
      return;
    }
    const hit = hitTest(e.clientX, e.clientY, reach(e));
    if (hit) {
      callbacks.onSelect?.(hit);
      reveal(hit);
    } else callbacks.onDeselect?.();
  });

  canvas.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    /* Any right-click, since Ctrl+right-click takes a screenshot in Firefox */
    if (measurePts.length && !measureDone) {
      pushWaypoint(measureWaypoint(e));
      measureDone = true;
      markDirty();
      return;
    }
    const hit = hitTest(e.clientX, e.clientY, reach(e));
    if (hit) {
      callbacks.onSelect?.(hit);
      flyTo(hit);
    } else if (trackedId) {
      releaseTracking();
      markDirty();
    }
  });

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    stopReveal();
    zoomAt(1 - e.deltaY * 0.001, e.clientX, e.clientY);
  }, { passive: false });

  canvas.addEventListener('dblclick', (e) => {
    if (measurePts.length && !measureDone) {
      pushWaypoint(measureWaypoint(e));
      measureDone = true;
      markDirty();
      return;
    }
    const hit = hitTest(e.clientX, e.clientY);
    if (hit) { flyTo(hit); return; }
    const toK = Math.min(Math.max(k * 2, kMin), K_MAX);
    if (toK === k) return;
    const wxA = wx(e.clientX), wzA = wz(e.clientY);
    let toCx = wxA - (e.clientX - viewW / 2) / toK;
    let toCz = wzA - (e.clientY - viewH / 2) / toK;
    const d = Math.hypot(toCx, toCz);
    if (d > PAN_MAX) { toCx *= PAN_MAX / d; toCz *= PAN_MAX / d; }
    flyAnim = {
      fromCx: cx, fromCz: cz, fromK: k,
      toCx, toCz, toK, start: performance.now(), duration: 350
    };
    markDirty();
  });

  window.addEventListener('keydown', (e) => {
    if (!active) return;
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
    stopReveal();
    if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE'].includes(e.code)) {
      e.preventDefault();
      keys[e.code] = true;
      markDirty();
    }
    if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') keys[e.code] = true;
    if (e.code === 'Escape' && measurePts.length) {
      clearMeasure();
      markDirty();
    }
  });
  window.addEventListener('keyup', (e) => { keys[e.code] = false; });
  const releaseKeys = () => { for (const c in keys) keys[c] = false; };
  window.addEventListener('blur', releaseKeys);

  window.addEventListener('resize', resize);
  /* Widths measured before the webfonts load are wrong */
  document.fonts?.ready.then(() => {
    for (const L of labelEls.values()) { L.w = L.el.offsetWidth; L.h = L.el.offsetHeight; }
    measureZones();
    forgetHidden();
    markDirty();
  });
  resize();
  watchDpr();
  placeCam();

  if (PERF) {
    window.__map2dPerf = {
      pc, tot: perfTot,
      reset() { for (const n in pc) pc[n] = 0; for (const n in perfTot) perfTot[n] = 0; },
      setCam(x, z, kk) { cx = x; cz = z; k = Math.min(Math.max(kk, kMin), K_MAX); markDirty(); },
      getCam: () => ({ cx, cz, k, kMin, K_MAX }),
      getState: () => ({ hoveredId, selectedId, trackedId, fixed: hoveredId ? bodyInfo(hoveredId)?.fixed : null }),
      ready: () => !!pixels?.ready() && !!stations,
      spotOf: (id) => { const p = positions?.get(id), info = bodyInfo(id); return p && info && { x: sx(p.x), y: sz(p.z), r: dotRadius(info, k / K_DEFAULT) }; }
    };
  }

  return {
    frame,
    flyTo,
    resetView,
    releaseKeys,
    invalidate,
    /* Deferred, so an edit's autosave and rebuildMarkers cost one rebuild */
    dataChanged() {
      staleData = true;
      markDirty();
    },
    setActive(v) {
      active = v;
      clearMeasure();
      clearTimeout(releaseTimer);
      if (v) {
        glowFailed.clear();
        wakePixels();
        wakeStations();
        invalidate();
        tintStations();
        lastBarK = -1;
        resize();
        snapFocus();
      } else {
        /* The pointer leaves with no move event */
        hoveredId = null;
        pointers.clear();
        pinchAt = null;
        dragging = false;
        pixels?.close();
        releaseTimer = setTimeout(release, KEEP_MS);
        markDirty();
      }
    },
    setFocus(at) {
      focusAt = at;
      if (active) aimFocus();
    },
    setSelected(id) {
      selectedId = id;
      if (!id) stopReveal();
      markDirty();
    },
    /* 3D syncs in through these two, so a callback here loops */
    setTracked(id) {
      trackedId = id;
      markDirty();
    },
    clearTracking() {
      trackedId = null;
      markDirty();
    },
    getCamera: () => ({ cx, cz, k })
  };
}
