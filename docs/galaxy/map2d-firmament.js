/* Mirrors the nebula in skybox.tsl.js and the distant galaxies in background.js */
import { createRng } from './rng.js';
import { FIRMAMENT_GAL_SEED, GAL, GAL_HUE_FAMILIES } from './firmament-config.js';
import { perlin3d, buildPermutationTable } from './perlin.js';

const NEB_RES = 512;
const GAL_RES = 2048;
const ROWS_PER_TICK = 32;

const NEB = {
  res1: 1.75, res2: 1.45, resMix: 1.0, warp: 0.3,
  octaves: 4.25, contrast: 4.2, intensity: 0.63,   /* 1.5× the skybox's 0.42, to read through the vignette */
  colA: [13, 13, 26], colB: [70, 22, 169], colC: [217, 67, 140], colD: [31, 89, 128]
};

const GAL_BRIGHT = 0.85;

const STAR_SEED = 6969;
const STAR_COUNT = 2400;
const STAR_COLORS = [
  ['#ffffff', 5], ['#dce6ff', 2], ['#aabfff', 1],
  ['#fff4e8', 2], ['#ffed97', 1.5], ['#ffc46b', 1], ['#ff9a5c', 0.5]
];

/* Without canvas filters, the layers keep their CSS ones, a compositor pass every frame */
export const CANVAS_FILTER = (() => {
  const c = document.createElement('canvas').getContext('2d');
  if (!c || !('filter' in c)) return false;
  c.filter = 'blur(1px)';
  return c.filter === 'blur(1px)';
})();
/* CSS px; matches blur(0.6px) on .gx-m2-stars, since canvas blur reads crisper than Firefox's CSS one */
const STAR_BLUR = 0.65;
/* Stretching a capped star canvas to the screen adds the rest */
const STAR_BLUR_STRETCHED = 0.6;
/* Device px per CSS px; a blurred sky has no detail past it */
export const SKY_DPR = 2;
/* CSS px; mirrors .gx-m2-bg in galaxy.css */
const BG_BLUR = 0.5;

const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = (x) => x < 0 ? 0 : x > 1 ? 1 : x;

function hslToRgb(h, s, l) {
  const f = (n) => {
    const k = (n + h * 12) % 12;
    return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)];
}

function cloudCD(x, y, z, seed, perm) {
  return Math.sin(perlin3d(x + seed, y + seed, z + seed, perm) * 7) * 0.5 + 0.5;
}

function cloudNoise(x, y, z, frq, seed, octaves, perm) {
  let n = 0, gain = 1;
  for (let i = 0; i < 8; i++) {
    const w = clamp01(octaves - i);
    if (w <= 0) break;
    const s = gain / frq;
    n += cloudCD(x * s, y * s, z * s, seed + i * 10, perm) * (0.5 / gain) * w;
    gain *= 2;
  }
  return n;
}

/* The part to draw, in px of the whole picture */
function renderGalaxies({ x, y, w, h }) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.translate(-x, -y);
  ctx.globalCompositeOperation = 'lighter';
  const rng = createRng(FIRMAMENT_GAL_SEED * 7 + 3);
  const TAU = Math.PI * 2;
  const pxPerWorld = GAL_RES / 2;

  for (let gi = 0; gi < GAL.count; gi++) {
    /* Rolls in buildGalaxyGeometry's order, so each galaxy matches its 3D twin */
    const theta = Math.acos(2 * rng.next() - 1);
    const phi = rng.next() * TAU;
    const dist = lerp(GAL.distMin, GAL.distMax, rng.next());
    const gx = (phi / TAU) * GAL_RES;
    const gy = (theta / Math.PI) * GAL_RES;
    const size = GAL.baseSize * (1 - GAL.sizeVar * 0.6 + Math.pow(rng.next(), 1.5) * GAL.sizeVar * 1.6);
    const sizePx = Math.max(size / dist * pxPerWorld, 6);
    const arms = rng.next() < 0.45 ? 2 : 1 + Math.floor(rng.next() * GAL.maxArms);
    const turns = lerp(GAL.turnsMin, GAL.turnsMax, rng.next());
    const flatten = 1 - GAL.flatten * rng.next();
    rng.next(); rng.next();                       // spinRate
    const ax = rng.gauss(), ay = rng.gauss();
    rng.gauss();                                  // az
    const orient = Math.atan2(ay, ax);
    const co = Math.cos(orient), so = Math.sin(orient);
    const baseHue = GAL_HUE_FAMILIES[(rng.next() * GAL_HUE_FAMILIES.length) | 0];
    const hueA = (baseHue + (rng.next() - 0.5) * 0.12 * GAL.hueVar + 1) % 1;
    const hueB = (hueA + (rng.next() - 0.5) * 0.35 * GAL.hueVar + 1) % 1;
    const sat = 0.3 + rng.next() * 0.45 * GAL.hueVar;
    const innerCol = hslToRgb(hueA, sat, 0.72);
    const outerCol = hslToRgb(hueB, sat * 0.85, 0.6);

    for (let k = 0; k < GAL.particles; k++) {
      const t = k / GAL.particles, arm = k % arms;
      const angle = t * turns * TAU + arm * (TAU / arms) + (rng.next() - 0.5) * 0.4 * (1 - t);
      const radius = (Math.pow(t, 0.85) * 0.95 + rng.next() * 0.05) * sizePx;
      const core = clamp01(1 - t / 0.32);
      rng.gauss();                                // pz
      const lx = Math.cos(angle) * radius, ly = Math.sin(angle) * radius * flatten;
      const px = gx + lx * co - ly * so;
      const py = gy + lx * so + ly * co;
      const alpha = (0.45 + rng.next() * 0.55) * (0.6 + core * 0.8) * GAL_BRIGHT * 0.55;
      const wh = core * GAL.coreBoost;
      const r = Math.round(clamp01(lerp(lerp(innerCol[0], outerCol[0], t), 1, wh)) * 255);
      const g = Math.round(clamp01(lerp(lerp(innerCol[1], outerCol[1], t), 1, wh)) * 255);
      const b = Math.round(clamp01(lerp(lerp(innerCol[2], outerCol[2], t), 1, wh)) * 255);
      ctx.fillStyle = 'rgba(' + r + ',' + g + ',' + b + ',' + alpha.toFixed(3) + ')';
      ctx.beginPath();
      ctx.arc(px, py, Math.max(sizePx * 0.018 * (1.3 - t), 0.6), 0, TAU);
      ctx.fill();
    }
  }
  return canvas;
}

function buildStars() {
  const rng = createRng(STAR_SEED);
  const total = STAR_COLORS.reduce((s, c) => s + c[1], 0);
  const stars = [];
  for (let i = 0; i < STAR_COUNT; i++) {
    let pick = rng.next() * total, color = STAR_COLORS[0][0];
    for (const [col, w] of STAR_COLORS) {
      pick -= w;
      if (pick <= 0) { color = col; break; }
    }
    stars.push({
      x: rng.next() * GAL_RES, y: rng.next() * GAL_RES,
      r: 0.4 + Math.pow(rng.next(), 2) * 1.3,
      baseA: 0.3 + rng.next() * 0.7,
      phase: rng.next() * Math.PI * 2,
      rate: 0.8 + rng.next() * 1.4,
      color,
      live: i % 3 === 0
    });
  }
  return stars;
}

export function createFirmament(onReady) {
  const nebSeed = 10000 + Math.floor(Math.random() * 900000);
  const nebCanvas = document.createElement('canvas');
  nebCanvas.width = nebCanvas.height = NEB_RES;
  const nebCtx = nebCanvas.getContext('2d');
  let img = nebCtx.createImageData(NEB_RES, NEB_RES);
  const perm = buildPermutationTable(createRng(nebSeed));
  let galaxies = null;
  let ready = false;
  let row = 0;

  function bakeRows() {
    const data = img.data;
    const end = Math.min(row + ROWS_PER_TICK, NEB_RES);
    for (; row < end; row++) {
      const py = (row / NEB_RES) * 2.2 - 1.1;
      for (let i = 0; i < NEB_RES; i++) {
        const px = (i / NEB_RES) * 2.2 - 1.1;
        const pz = 0.35;
        const c1 = cloudNoise(px, py, pz, NEB.res1, nebSeed, NEB.octaves, perm);
        const w = c1 * NEB.warp;
        const c2 = cloudNoise(px + w, py + w, pz + w, NEB.res2, nebSeed + 310.4, NEB.octaves, perm);
        const c3 = cloudNoise(px, py, pz, NEB.resMix, nebSeed + 661.384, NEB.octaves, perm);
        const strength = Math.pow(c2, NEB.contrast) * 2 * NEB.intensity;
        const o = (row * NEB_RES + i) * 4;
        data[o]     = Math.min(255, lerp(lerp(NEB.colA[0], NEB.colB[0], c3), lerp(NEB.colC[0], NEB.colD[0], c3), c1) * strength);
        data[o + 1] = Math.min(255, lerp(lerp(NEB.colA[1], NEB.colB[1], c3), lerp(NEB.colC[1], NEB.colD[1], c3), c1) * strength);
        data[o + 2] = Math.min(255, lerp(lerp(NEB.colA[2], NEB.colB[2], c3), lerp(NEB.colC[2], NEB.colD[2], c3), c1) * strength);
        data[o + 3] = 255;
      }
    }
    if (row < NEB_RES) {
      schedule(bakeRows);
      return;
    }
    nebCtx.putImageData(img, 0, 0);
    img = null;
    ready = true;
    onReady?.();
  }

  function schedule(fn) {
    if (window.requestIdleCallback) requestIdleCallback(fn, { timeout: 200 });
    else setTimeout(fn, 16);
  }

  schedule(bakeRows);

  const stars = buildStars();
  const liveStars = stars.filter(s => s.live);

  const SPR_PAD = 3;
  let atlas = null, atlasDpr = 0, cell = 0;
  function buildAtlas(dpr) {
    cell = Math.ceil((3.1 + SPR_PAD * 2) * dpr);
    const cols = 40;
    atlas = document.createElement('canvas');
    atlas.width = cols * cell;
    atlas.height = Math.ceil(liveStars.length / cols) * cell;
    const a = atlas.getContext('2d');
    a.filter = 'blur(' + (dpr < window.devicePixelRatio ? STAR_BLUR_STRETCHED : STAR_BLUR) * dpr + 'px)';
    liveStars.forEach((s, i) => {
      s.ax = (i % cols) * cell;
      s.ay = Math.floor(i / cols) * cell;
      const sz = Math.max(1.2, s.r * 1.8) * dpr;
      a.fillStyle = s.color;
      a.fillRect(s.ax + SPR_PAD * dpr, s.ay + SPR_PAD * dpr, sz, sz);
    });
    atlasDpr = dpr;
  }

  function drawGalaxies(c, scale, { side, x, y, w, h }) {
    const toPx = GAL_RES / side, x0 = Math.max(0, Math.floor(x * toPx) - 2), y0 = Math.max(0, Math.floor(y * toPx) - 2);
    const x1 = Math.min(GAL_RES, Math.ceil((x + w) * toPx) + 2), y1 = Math.min(GAL_RES, Math.ceil((y + h) * toPx) + 2);
    let g = galaxies;
    if (!g || g.x > x0 || g.y > y0 || g.x + g.w < x1 || g.y + g.h < y1) {
      g = galaxies = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
      g.canvas = renderGalaxies(g);
    }
    c.drawImage(g.canvas, g.x * scale, g.y * scale, g.w * scale, g.h * scale);
  }

  let flat = null;

  /* The part is in CSS px on whole device px, of a sky side px across. widest is the largest part this view asks for. */
  function paintBase(canvas, { side, x, y, w, h }, widest, dpr) {
    if (!ready) return;
    const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
    const bctx = canvas.getContext('2d', { alpha: false });
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
    bctx.setTransform(1, 0, 0, 1, 0, 0);
    bctx.fillStyle = '#000';
    bctx.fillRect(0, 0, pw, ph);
    /* One blurred draw at the end: a filter per star costs a blur pass each */
    let c = bctx;
    if (CANVAS_FILTER) {
      if (!flat) flat = document.createElement('canvas');
      flat.width = pw;
      flat.height = ph;
      c = flat.getContext('2d', { alpha: false });
      c.fillStyle = '#000';
      c.fillRect(0, 0, pw, ph);
    }
    c.setTransform(dpr, 0, 0, dpr, -x * dpr, -y * dpr);
    c.imageSmoothingEnabled = true;
    c.imageSmoothingQuality = 'high';
    const whole = Math.ceil(side);
    c.drawImage(nebCanvas, 0, 0, whole, whole);
    c.globalCompositeOperation = 'lighter';
    const scale = whole / GAL_RES;
    drawGalaxies(c, scale, widest);
    for (const st of stars) {
      if (st.live) continue;
      c.globalAlpha = st.baseA * 0.8;
      c.fillStyle = st.color;
      const sz = Math.max(1.2, st.r * 1.8), left = st.x * scale, top = st.y * scale;
      if (left < x + w && top < y + h && left + sz > x && top + sz > y) c.fillRect(left, top, sz, sz);
    }
    c.globalCompositeOperation = 'source-over';
    c.globalAlpha = 1;
    if (c !== bctx) {
      /* Canvas filter lengths are backing-store px */
      bctx.filter = 'blur(' + BG_BLUR * dpr + 'px)';
      bctx.drawImage(flat, 0, 0);
      bctx.filter = 'none';
      flat.width = flat.height = 0;
    }
  }

  function drawStars(ctx, dx, dz, side, viewW, viewH, time, dpr) {
    if (!ready) return;
    const scale = side / GAL_RES;
    const sprites = CANVAS_FILTER;
    if (sprites && atlasDpr !== dpr) buildAtlas(dpr);
    const cs = cell / dpr;
    for (const s of liveStars) {
      const px = dx + s.x * scale, py = dz + s.y * scale;
      if (px < -2 || px > viewW + 2 || py < -2 || py > viewH + 2) continue;
      const a = s.baseA * (0.55 + 0.45 * Math.sin(s.phase + time * s.rate));
      if (a < 0.05) continue;
      ctx.globalAlpha = a;
      if (sprites) {
        ctx.drawImage(atlas, s.ax, s.ay, cell, cell, px - SPR_PAD, py - SPR_PAD, cs, cs);
      } else {
        ctx.fillStyle = s.color;
        const sz = Math.max(1.2, s.r * 1.8);
        ctx.fillRect(px, py, sz, sz);
      }
    }
    ctx.globalAlpha = 1;
  }

  return { paintBase, drawStars, isReady: () => ready };
}
