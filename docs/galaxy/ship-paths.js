/* No Three.js here: the 2D map runs without a GPU */
import { createRng } from './rng.js';
import { parseMK } from './star-params.js';

const SHIPS_DIR = 'galaxy/textures/ships/';
const DERELICTS_DIR = SHIPS_DIR + 'derelicts/';
const META_BASE = 'shipyard-atlas-meta';
const HULL_BASE = 'shipyard-hull-atlas';
const ENGINE_BASE = 'shipyard-engine-atlas';
const CUSTOM_MANIFEST = SHIPS_DIR + 'custom/manifest.json';
const MAX_SHEETS = 32;

const GLOBAL_RATE = 3.0;
const CLASS_MIX_CURVE = 0.15;
const JUMP_SHARPNESS = 9.0;
const FLASH_INTENSITY = 0.2;
const DWELL_MIN = 1.0, DWELL_MAX = 30.0;
const CUSTOM_RATE = 0.01;
const WORLD_SCALE = 0.2;    // shipyard lab px → world units
const SPEED_MIN = 50 * WORLD_SCALE, SPEED_MAX = 200 * WORLD_SCALE;
const LANE_HALF = (21 * WORLD_SCALE) / 2;
const LANE_SCATTER = 20 * WORLD_SCALE;         // sigma
const MAX_CORE_DIST = 420;                     // root stars reach ~390
const SHIP_PIXEL_SCALE = 0.015;                // atlas px → world units
const MAX_PER_LANE = 60;
const TRAFFIC_SEED = 0x5f3d;
const CLASS_IDS = ['C-0', 'C-I', 'C-II', 'C-III', 'C-IV', 'C-V'];

const SHEET_CAPACITY = 600;
const STAR_MARKER_R = 2.5;     // mirrors MARKER_RADIUS in galaxy-data.js
const STAR_AVOID_K = 2.0;
const SHUTTLE_TRAFFIC_MIN = 0.05;
const DERELICT_SPIN_MIN = 0.03, DERELICT_SPIN_MAX = 0.1;  // rad/s
const UV_INSET = 0.5;          // texels, so NearestFilter can't grab a neighbor cell

const SHUTTLE_POOL_SIZE = 36;
const SHUTTLE_TRAVEL_MIN = 6, SHUTTLE_TRAVEL_MAX = 14;   // s
const SHUTTLE_DWELL_MIN = 1, SHUTTLE_DWELL_MAX = 4;      // s
const SHUTTLE_EASE_K = 3.0;
const SHUTTLE_SEED = 0x53d1;

const TRADER_COUNT = 69;
const TRADER_SPEED_MIN = SPEED_MIN * 0.2, TRADER_SPEED_MAX = SPEED_MIN * 0.4;
const TRADER_DWELL_MIN = 20, TRADER_DWELL_MAX = 60;      // s
const TRADER_EASE_K = 6.0;
const TRADER_SEED = 0x7a1e;
/* BOW_SAFETY: a quadratic bezier reaches only about half its control point's offset */
const BOW_MARGIN = 40, BOW_FLAT = 15, BOW_SAFETY = 2.2;

const OFFLANE_RESERVE = SHUTTLE_POOL_SIZE + TRADER_COUNT;

/* Peak ds/du of easeJump */
const easePeak = (k) => (k < 0.05 ? 1 : k / (2 * Math.tanh(k * 0.5)));
const JUMP_PEAK = easePeak(JUMP_SHARPNESS);
const SHUTTLE_PEAK = easePeak(SHUTTLE_EASE_K);
const TRADER_PEAK = easePeak(TRADER_EASE_K);

const TAU = Math.PI * 2;
const DERELICT_SEED = 69;
const DERELICT_COUNT = 420;
const DERELICT_PARKED = 294;
const DERELICT_ORBITERS = 42;
const DERELICT_GREY_MIN = 0.35, DERELICT_GREY_MAX = 0.6;
const DERELICT_SCALE_MIN = 0.8, DERELICT_SCALE_MAX = 2;
const DERELICT_DETAIL_ALPHA = 0.3;
/* Mirrors INNER_R, OUTER_R, PEAK_LO, and PEAK_HI in rock-belt.js */
const BELT_INNER = 100, BELT_OUTER = 220, BELT_PEAK_LO = 140, BELT_PEAK_HI = 180;
const PARK_DRIFT_AMP = 0.3;
const BH_EXCLUSION = 35;
const DRIFT_MIN_R = BH_EXCLUSION + 20, DRIFT_MAX_R = 400;
const ORBIT_R_MIN = 2, ORBIT_R_MAX = 5;

const TURN_RATE = 6;          // 1/s

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const lerp = (a, b, t) => a + (b - a) * t;
function smoothstep(e0, e1, x) {
  const t = clamp((x - e0) / (e1 - e0 || 1e-6), 0, 1);
  return t * t * (3 - 2 * t);
}

/* Scratch, overwritten by each call; v is ds/du */
const EASE = { s: 0, v: 1 };
const ROT = { x: 0, z: 0 };
const ANC1 = { x: 0, y: 0, z: 0 }, ANC2 = { x: 0, y: 0, z: 0 };
function easeJump(u, k) {
  if (k < 0.05) { EASE.s = u; EASE.v = 1; return EASE; }
  const th = Math.tanh(k * 0.5), t = Math.tanh((u - 0.5) * k);
  EASE.s = 0.5 + t / (2 * th);
  EASE.v = k * (1 - t * t) / (2 * th);
  return EASE;
}

function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

const streamOf = (seed, n) => createRng((seed ^ Math.imul(n + 1, 40503)) | 0);

async function probeJSON(url) {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = url;
  });
}

const makeSheet = (meta, hull, engine) => ({
  hull, engine, meta, isCustom: false, size: { w: hull.width, h: hull.height }, cells: new Map()
});

/* UV window, bottom-left origin: Texture.flipY puts the image's top row at v = 1 */
const windowOf = ({ w: W, h: H }, x, y, w, h) => {
  const vTop = 1 - (y + UV_INSET) / H;
  const vBot = 1 - (y + h - UV_INSET) / H;
  return [(x + UV_INSET) / W, vBot, (w - 2 * UV_INSET) / W, vTop - vBot];
};

/* x, y, w, and h are atlas px; nozzle is a V, or −1 when the atlas doesn't say */
function cellOf(sheet, classId, shipIdx) {
  const key = classId + shipIdx;
  let cell = sheet.cells.get(key);
  if (!cell) {
    const { meta, size } = sheet;
    const c = meta.classes[classId], pad = meta.pad || 0;
    const x = pad + shipIdx * (c.shipW + pad), y = c.rowY[0];
    const eb = c.engineBounds?.[shipIdx];
    cell = {
      sheet, x, y, w: c.shipW, h: c.shipH, win: windowOf(size, x, y, c.shipW, c.shipH),
      aspect: c.shipH / Math.max(1, c.shipW), nozzle: eb ? 1 - (eb.y + eb.h - 0.5) / size.h : -1
    };
    sheet.cells.set(key, cell);
  }
  return cell;
}

async function loadCustomSheet() {
  const manifest = await probeJSON(CUSTOM_MANIFEST);
  const names = manifest?.ships;
  if (!Array.isArray(names) || names.length === 0) return null;

  const imgs = [];
  for (const name of names) {
    try { imgs.push(await loadImage(SHIPS_DIR + 'custom/' + name)); }
    catch { console.warn('ships: custom image failed to load:', name); }
  }
  if (imgs.length === 0) return null;

  const pad = 1;
  const H = imgs.reduce((m, im) => Math.max(m, im.height), 0) + pad * 2;
  const W = imgs.reduce((a, im) => a + im.width + pad, pad);
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const sheet = { hull: canvas, engine: null, meta: null, isCustom: true, size: { w: W, h: H }, customCells: [] };
  let x = pad;
  for (const im of imgs) {
    const { width: w, height: h } = im;
    ctx.drawImage(im, x, pad);
    const win = windowOf(sheet.size, x, pad, w, h);
    sheet.customCells.push({ sheet, x, y: pad, w, h, win, aspect: (win[3] * H) / Math.max(1e-3, win[2] * W), nozzle: -1 });
    x += w + pad;
  }
  return sheet;
}

function compositeDerelictHull(hullImg, detailImg) {
  const canvas = document.createElement('canvas');
  canvas.width = hullImg.width; canvas.height = hullImg.height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(hullImg, 0, 0);
  ctx.globalAlpha = DERELICT_DETAIL_ALPHA;
  ctx.drawImage(detailImg, 0, 0);
  return canvas;
}

async function loadSheets(dir, load) {
  const sheets = [];
  for (let i = 0; i < MAX_SHEETS; i++) {
    const suffix = i === 0 ? '' : '-' + i;
    const meta = await probeJSON(dir + META_BASE + suffix + '.json');
    if (!meta) break;
    try { sheets.push(await load(meta, dir + HULL_BASE + suffix + '.png', dir + ENGINE_BASE + suffix + '.png')); }
    catch { console.warn('ships: atlas trio incomplete:', dir + META_BASE + suffix); }
  }
  return sheets;
}

export async function loadShipSheets() {
  const fleet = await loadSheets(SHIPS_DIR, async (meta, hull, engine) =>
    makeSheet(meta, await loadImage(hull), await loadImage(engine)));
  const custom = await loadCustomSheet();
  if (custom) fleet.push(custom);
  const wrecks = await loadSheets(DERELICTS_DIR, async (meta, hull, engine) => {
    const hullImg = await loadImage(hull);
    const detail = await loadImage(engine).catch(() => null);
    return makeSheet(meta, detail ? compositeDerelictHull(hullImg, detail) : hullImg, null);
  });
  return { fleet, wrecks };
}

/* pos [xyz, scale, 0 hides], sprite [UV window], tint [grey, isCustom, flash, H/W], motion [direction, then speed 0–1 or a wreck's spin in rad], trail [nozzle V, or −1] */
function makeSlots(sheet) {
  const four = () => new Float32Array(SHEET_CAPACITY * 4);
  return {
    sheet, capacity: SHEET_CAPACITY, count: 0,
    pos: four(), sprite: four(), tint: four(), motion: four(),
    trail: new Float32Array(SHEET_CAPACITY).fill(-1),
    cells: new Array(SHEET_CAPACITY).fill(null)
  };
}

function fillSlot(slots, slot, cell, grey) {
  const base = slot * 4;
  slots.sprite.set(cell.win, base);
  slots.trail[slot] = cell.nozzle;
  slots.cells[slot] = cell;
  slots.tint[base] = grey;
  slots.tint[base + 1] = cell.sheet.isCustom ? 1 : 0;
  slots.tint[base + 3] = cell.aspect;
}

const pickShip = (c, draw) => Math.min((c.count || 1) - 1, (draw * (c.count || 1)) | 0);
const widthOf = (cell) => cell.win[2] * cell.sheet.size.w * SHIP_PIXEL_SCALE;

const mover = (slots, slot, scale) => ({
  slots, slot, scale, lx: 0, ly: 0, lz: 0, sx: 0, sy: 0, sz: 0, hidden: true
});

function hide(o) {
  o.slots.pos[o.slot * 4 + 3] = 0;
  o.hidden = true;
}

/* where(id) gives a body's place, y optional; turn(out, x, z, clock) carries a fixed place around the galaxy */
export function createShipPaths({ systems, sheets, where, turn }) {
  const bodiesNow = () => systems.getData().bodies;
  const fleet = sheets.fleet.map(makeSlots);
  const wreckSheets = sheets.wrecks.length ? sheets.wrecks : sheets.fleet.filter((s) => !s.isCustom);
  const wreckSlots = wreckSheets.map(makeSlots);
  const offLane = fleet.find((s) => !s.sheet.isCustom) || null;

  const lanes = [], traffic = [], traders = [], wrecks = [];
  let shuttles = [];
  let shuttleBodyIds = [], shuttleRoot = null;
  /* Goes up when a sprite or tint changes after the build */
  let looksRev = 0;

  let lastClock = 0, turnSmooth = 1;

  function rootOf(id) {
    const bodies = bodiesNow();
    const meta = systems.getBodyMeta(id, bodies);
    if (meta) return meta.rootId;
    let cur = id, guard = 0;
    while (bodies[cur] && bodies[cur].parentId && guard++ < 16) cur = bodies[cur].parentId;
    return cur;
  }

  function isGnG(id) {
    const b = bodiesNow()[id];
    return !!b && id.startsWith('gas-n-gripe') && b.type === 'station';
  }

  /* Map seconds per lap; ships visibly spin with a dock that laps faster */
  const DOCK_LAP_MIN = 8, DOCK_LAP_FLOOR = 4;
  const lapOf = (id) => systems.getBodyMeta(id)?.orbital?.period ?? Infinity;

  /* Keyed by root id, except starAvoid, which is keyed by star id */
  const dockTarget = new Map(), dockCount = new Map(), starAvoid = new Map(), xBoost = new Map();
  function buildDockTargets() {
    const bodies = bodiesNow();
    for (const id in bodies) {
      const b = bodies[id];
      if (b.class === 'X' || b.stats?.class === 'X') {
        const xr = rootOf(id);
        xBoost.set(xr, (xBoost.get(xr) || 0) + 1);
      }
      if (b.type === 'star') {
        const bm = systems.getBodyMeta(id);
        /* Only the 3D view sets mkRadius */
        const radius = bm?.mkRadius ?? parseMK(b.spectralClass, b.visual?.size).radius;
        if (bm) starAvoid.set(id, STAR_MARKER_R * bm.instanceScale * (radius || 1) * STAR_AVOID_K);
        continue;
      }
      if (b.tags?.includes('destroyed')) continue;
      const dockable = b.type === 'station' || ((b.type === 'planet' || b.type === 'moon') && b.parentId);
      if (!dockable) continue;
      const r = rootOf(id);
      dockCount.set(r, (dockCount.get(r) || 0) + 1);
      const cur = dockTarget.get(r);
      // Stations win, then the slower lap up to the minimum, then the last declared
      const slowEnough = Math.min(lapOf(id), DOCK_LAP_MIN) >= Math.min(lapOf(cur), DOCK_LAP_MIN);
      if (!cur || b.type === 'station' || (bodies[cur].type !== 'station' && slowEnough)) dockTarget.set(r, id);
    }
  }

  const xMultOf = (rootId) => Math.pow(1.5, xBoost.get(rootId) || 0);

  /* w must fade out at the route's ends, since docks can orbit inside the avoidance sphere */
  function arcOverStar(pos, base, starId, w) {
    const avoidR = starAvoid.get(starId);
    if (!avoidR || w <= 0) return;
    const S = where(starId);
    if (!S) return;
    const dx = pos[base] - S.x, dz = pos[base + 2] - S.z;
    const d = Math.hypot(dx, dz);
    if (d >= avoidR) return;
    const push = (avoidR - d) * w;
    if (d < 1e-3) { pos[base] += push; return; }
    pos[base] += (dx / d) * push;
    pos[base + 2] += (dz / d) * push;
  }

  function trafficMultOf(rootId) {
    const t = bodiesNow()[rootId]?.stats?.traffic;
    return t == null ? 1 : t;
  }

  /* Dockless systems anchor at the star's limb; a lone planet or moon takes traders only */
  function laneDockValid(id) {
    const root = rootOf(id);
    const d = dockTarget.get(root);
    if (!d) return starAvoid.has(root) ? { id: root, anchor: true } : null;
    if (bodiesNow()[d].type !== 'station' && (dockCount.get(root) || 0) < 2) return null;
    return { id: d, anchor: false };
  }

  function anchorInto(out, starId, tx, tz) {
    const S = where(starId);
    if (!S) return null;
    const R = starAvoid.get(starId) || 3;
    const dx = tx - S.x, dz = tz - S.z;
    const d = Math.hypot(dx, dz) || 1;
    out.x = S.x + (dx / d) * R;
    out.y = S.y ?? 0;
    out.z = S.z + (dz / d) * R;
    return out;
  }

  /* Takes both draws even when unused, so the rng stream never shifts */
  function dwellFor(isGng, magDraw, gngDraw) {
    const base = lerp(DWELL_MIN, DWELL_MAX, magDraw);
    if (!isGng) return base;
    return gngDraw < 0.5 ? 0 : base * 0.1;
  }

  const sysPopByRoot = new Map();
  /* Population where traffic tops out, or one giant empties every other lane */
  const BUSY_POP = 1.08e9;
  const popShare = (rootId) => Math.min(1, (sysPopByRoot.get(rootId) || 0) / BUSY_POP);
  function buildSystemList() {
    const bodies = bodiesNow();
    for (const id in bodies) {
      const p = bodies[id]?.stats?.population;
      if (p == null) continue;
      const r = rootOf(id);
      sysPopByRoot.set(r, (sysPopByRoot.get(r) || 0) + p);
    }
    const list = [];
    for (const id in bodies) {
      const b = bodies[id];
      if (!b.position || b.parentId || b.type !== 'star') continue;
      list.push({ x: b.position.x, z: b.position.z, pop: popShare(id) });
    }
    return list;
  }

  function buildLaneDensity(sysList, snapshot) {
    const bodies = bodiesNow();
    const avgSpeed = Math.max(1, (SPEED_MIN + SPEED_MAX) / 2);
    const avgDwell = (DWELL_MIN + DWELL_MAX) / 2;
    const list = [];
    for (const hl of Object.values(systems.getData().hyperlanes)) {
      const dockA = laneDockValid(hl.fromId);
      const dockB = laneDockValid(hl.toId);
      if (!dockA || !dockB) continue;
      const a = snapshot.get(dockA.id);
      const b = snapshot.get(dockB.id);
      if (!a || !b) continue;
      const mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2;
      const near = sysList
        .map((s) => ({ d: (s.x - mx) * (s.x - mx) + (s.z - mz) * (s.z - mz), p: s.pop }))
        .sort((p, q) => p.d - q.d).slice(0, 3);
      const meanPop = near.reduce((s, o) => s + o.p, 0) / Math.max(1, near.length);
      const base = meanPop * GLOBAL_RATE;
      const dCore = Math.hypot(mx, mz);
      const mult = lerp(1.25, 0.75, smoothstep(0, MAX_CORE_DIST, dCore));
      const rootA = rootOf(hl.fromId);
      const rootB = rootOf(hl.toId);
      const ghostA = bodies[dockA.id].type !== 'station' && !sysPopByRoot.get(rootA) ? 0.2 : 1;
      const ghostB = bodies[dockB.id].type !== 'station' && !sysPopByRoot.get(rootB) ? 0.2 : 1;
      const eff = base * mult * trafficMultOf(rootA) * trafficMultOf(rootB) * ghostA * ghostB
        * xMultOf(rootA) * xMultOf(rootB);
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      const count = clamp(Math.round(eff * (len / avgSpeed + avgDwell)), 0, MAX_PER_LANE);
      list.push({ dockA, dockB, rootA, rootB, len, eff, count });
    }
    return list;
  }

  function pickClassIdx(laneBusy, rng) {
    const w = [];
    for (let c = 0; c < 6; c++) {
      const mix = lerp(1 - c / 5, c / 5, laneBusy);
      w[c] = Math.pow(Math.max(0.001, mix), CLASS_MIX_CURVE * 3 + 0.2);
    }
    const tot = w.reduce((a, b) => a + b, 0);
    let r = rng.next() * tot;
    for (let c = 0; c < 6; c++) { r -= w[c]; if (r <= 0) return c; }
    return 5;
  }

  function buildTraffic() {
    const regular = fleet.filter((s) => !s.sheet.isCustom);
    const custom = fleet.find((s) => s.sheet.isCustom) || null;
    if (regular.length === 0) return;

    const sysList = buildSystemList();
    if (sysList.length === 0) return;
    const density = buildLaneDensity(sysList, systems.flattenPositions(0));
    const maxEff = Math.max(1e-6, ...density.map((l) => l.eff));

    const pending = [];
    density.forEach(({ dockA, dockB, rootA, rootB, len, eff, count }, li) => {
      if (count === 0) return;
      const lane = {
        from: dockA.id, to: dockB.id, fromAnchor: dockA.anchor, toAnchor: dockB.anchor,
        starA: rootA, starB: rootB, ships: [], pad: 0, out: false
      };
      const laneBusy = clamp(eff / maxEff, 0, 1);
      const gngA = isGnG(dockA.id);
      const gngB = isGnG(dockB.id);
      const rng = streamOf(TRAFFIC_SEED, li);
      for (let k = 0; k < count; k++) {
        const cidx = pickClassIdx(laneBusy, rng);
        const dir = rng.next() < 0.5 ? 1 : -1;
        const offBase = rng.gauss() * LANE_SCATTER;
        const grey = 0.55 + rng.next() * 0.45;
        const speed = lerp(SPEED_MIN, SPEED_MAX, rng.next());
        const dwellA = dwellFor(gngA, rng.next(), rng.next());
        const dwellB = dwellFor(gngB, rng.next(), rng.next());
        const customD = rng.next(), customPick = rng.next();
        const sheetDraw = rng.next(), shipDraw = rng.next();
        const phase = rng.next();

        let slots, cell;
        if (custom && customD < CUSTOM_RATE) {
          const { customCells } = custom.sheet;
          slots = custom;
          cell = customCells[Math.min(customCells.length - 1, (customPick * customCells.length) | 0)];
        } else {
          slots = regular[Math.min(regular.length - 1, (sheetDraw * regular.length) | 0)];
          const { classes } = slots.sheet.meta;
          const keys = CLASS_IDS.filter((id) => classes[id]);
          const classId = keys.length ? keys[Math.min(keys.length - 1, cidx)] : Object.keys(classes)[0];
          cell = cellOf(slots.sheet, classId, pickShip(classes[classId], shipDraw));
        }
        pending.push({ cidx, slots, cell, grey, lane, plan: { dir, offBase, travel: len / speed, dwellA, dwellB, phase } });
      }
    });

    // Slot order is draw order, so the smallest ships land on top
    pending.sort((a, b) => b.cidx - a.cidx);

    if (offLane) offLane.count = OFFLANE_RESERVE;
    for (const { slots, cell, grey, lane, plan } of pending) {
      if (slots.count >= slots.capacity) continue;
      const slot = slots.count++;
      fillSlot(slots, slot, cell, grey);
      const ship = Object.assign(mover(slots, slot, widthOf(cell)), plan);
      if (!lane.ships.length) lanes.push(lane);
      lane.ships.push(ship);
      lane.pad = Math.max(lane.pad, Math.abs(plan.offBase));
      traffic.push(ship);
    }
    for (const lane of lanes) {
      lane.pad += LANE_HALF + Math.max(starAvoid.get(lane.starA) || 0, starAvoid.get(lane.starB) || 0);
    }
  }

  function packOffLaneSlot(slot, classPool, rng) {
    const { classes } = offLane.sheet.meta;
    const keys = classPool.filter((id) => classes[id]);
    const pool = keys.length ? keys : Object.keys(classes);
    const classId = pool[Math.min(pool.length - 1, (rng.next() * pool.length) | 0)];
    const cell = cellOf(offLane.sheet, classId, pickShip(classes[classId], rng.next()));
    fillSlot(offLane, slot, cell, 0.55 + rng.next() * 0.45);
    return widthOf(cell);
  }

  function getSystemBodyIds(rootId) {
    const bodies = bodiesNow();
    const members = systems.getSystemMembers(rootId);
    // rootOf's walk stops at 16 parents, so its root may still have one
    if (members && rootOf(rootId) === rootId) {
      return members.filter(id => bodies[id].type !== 'star' && !bodies[id].tags?.includes('destroyed'));
    }
    const ids = [];
    for (const id in bodies) {
      if (bodies[id].type === 'star' || bodies[id].tags?.includes('destroyed')) continue;
      if (id === rootId || rootOf(id) === rootId) ids.push(id);
    }
    return ids;
  }

  function reseedShuttles(rootId) {
    /* Before the early returns, or the previous system's ships stay frozen on screen */
    for (let i = 0; i < SHUTTLE_POOL_SIZE; i++) offLane.pos[i * 4 + 3] = 0;
    shuttles = [];
    shuttleBodyIds = [];
    if (!rootId) return;
    const systemIds = getSystemBodyIds(rootId);
    shuttleBodyIds = [DOCK_LAP_MIN, DOCK_LAP_FLOOR]
      .map((lap) => systemIds.filter((id) => lapOf(id) >= lap))
      .find((ids) => ids.length > 1) ?? systemIds;
    if (shuttleBodyIds.length < 2 || trafficMultOf(rootId) < SHUTTLE_TRAFFIC_MIN) return;

    const bodies = bodiesNow();
    let occupied = 0;
    for (const id of systemIds) if (bodies[id]?.stats?.population > 0) occupied++;
    const popNorm = popShare(rootId);
    const rp = bodies[rootId]?.position;
    const coreMult = lerp(1.25, 0.75, smoothstep(0, MAX_CORE_DIST, rp ? Math.hypot(rp.x, rp.z) : MAX_CORE_DIST));
    const active = clamp(Math.round(
      SHUTTLE_POOL_SIZE * (coreMult / 1.25) * (0.2 + 0.8 * popNorm) * Math.min(1, occupied / 3)
      * trafficMultOf(rootId) * xMultOf(rootId)
    ), 0, SHUTTLE_POOL_SIZE);
    if (active === 0) return;

    const rng = streamOf(SHUTTLE_SEED, hashStr(rootId));
    for (let i = 0; i < active; i++) {
      const scale = packOffLaneSlot(i, ['C-0', 'C-I'], rng);
      shuttles.push(Object.assign(mover(offLane, i, scale), {
        baseIdx: (rng.next() * shuttleBodyIds.length) | 0,
        travel: lerp(SHUTTLE_TRAVEL_MIN, SHUTTLE_TRAVEL_MAX, rng.next()),
        dwell: lerp(SHUTTLE_DWELL_MIN, SHUTTLE_DWELL_MAX, rng.next()),
        phase: rng.next()
      }));
    }
    looksRev++;
  }

  /* Bows away from the chord's closest approach to the black hole; the midpoint's bearing is unstable near the center */
  function traderControlPoint(A, B) {
    const dx = B.x - A.x, dz = B.z - A.z, len2 = dx * dx + dz * dz;
    let t0 = len2 > 1e-9 ? -(A.x * dx + A.z * dz) / len2 : 0;
    t0 = clamp(t0, 0, 1);
    const px = A.x + t0 * dx, pz = A.z + t0 * dz;
    const d0 = Math.hypot(px, pz);
    let dirX, dirZ;
    if (d0 > 1e-3) { dirX = px / d0; dirZ = pz / d0; }
    else { const len = Math.sqrt(len2) || 1; dirX = -dz / len; dirZ = dx / len; }
    const shortfall = Math.max(0, (BH_EXCLUSION + BOW_MARGIN) - d0);
    const push = shortfall * BOW_SAFETY + BOW_FLAT;
    const mx = (A.x + B.x) / 2, mz = (A.z + B.z) / 2;
    return { x: mx + dirX * push, y: (A.y + B.y) / 2, z: mz + dirZ * push };
  }

  function bezierArcLength(A, C, B) {
    const STEPS = 16;
    let len = 0, px = A.x, py = A.y, pz = A.z;
    for (let i = 1; i <= STEPS; i++) {
      const t = i / STEPS, u = 1 - t;
      const x = u * u * A.x + 2 * u * t * C.x + t * t * B.x;
      const y = u * u * A.y + 2 * u * t * C.y + t * t * B.y;
      const z = u * u * A.z + 2 * u * t * C.z + t * t * B.z;
      len += Math.hypot(x - px, y - py, z - pz);
      px = x; py = y; pz = z;
    }
    return len;
  }

  function buildTraders() {
    if (!offLane) return;
    const bodies = bodiesNow();
    const roots = [];
    for (const id in bodies) {
      const b = bodies[id];
      if (b.type === 'star' && !b.parentId && b.position) roots.push(id);
    }
    if (roots.length < 2) return;

    const linked = new Set();
    for (const hl of Object.values(systems.getData().hyperlanes)) {
      const a = rootOf(hl.fromId), b = rootOf(hl.toId);
      linked.add(a + '|' + b); linked.add(b + '|' + a);
    }
    const candidates = [];
    for (let i = 0; i < roots.length; i++) {
      for (let j = i + 1; j < roots.length; j++) {
        if (linked.has(roots[i] + '|' + roots[j])) continue;
        if (!dockTarget.get(roots[i]) || !dockTarget.get(roots[j])) continue;
        candidates.push([roots[i], roots[j]]);
      }
    }
    if (candidates.length === 0) return;

    const rng = createRng(TRADER_SEED);
    for (let i = candidates.length - 1; i > 0; i--) {
      const j = (rng.next() * (i + 1)) | 0;
      const tmp = candidates[i]; candidates[i] = candidates[j]; candidates[j] = tmp;
    }
    const n = Math.min(TRADER_COUNT, candidates.length);

    for (let i = 0; i < n; i++) {
      const [starA, starB] = candidates[i];
      const A = bodies[starA].position, B = bodies[starB].position;
      const ctrl = traderControlPoint(A, B);
      const pathLen = bezierArcLength(A, ctrl, B);
      const speed = lerp(TRADER_SPEED_MIN, TRADER_SPEED_MAX, rng.next());
      const slot = SHUTTLE_POOL_SIZE + i;
      const scale = packOffLaneSlot(slot, ['C-I', 'C-II', 'C-III'], rng);
      traders.push(Object.assign(mover(offLane, slot, scale), {
        from: dockTarget.get(starA), to: dockTarget.get(starB), starA, starB, ctrl,
        travel: pathLen / Math.max(0.01, speed),
        dwellA: lerp(TRADER_DWELL_MIN, TRADER_DWELL_MAX, rng.next()),
        dwellB: lerp(TRADER_DWELL_MIN, TRADER_DWELL_MAX, rng.next()),
        dir: rng.next() < 0.5 ? 1 : -1,
        phase: rng.next(),
        pad: Math.max(starAvoid.get(starA) || 0, starAvoid.get(starB) || 0)
      }));
    }
  }

  function isolatedRoots(want) {
    const bodies = bodiesNow();
    const roots = [], kids = new Map();
    for (const id in bodies) {
      const b = bodies[id];
      if (b.type === 'star' && !b.parentId && b.position) roots.push({ id, x: b.position.x, z: b.position.z, iso: Infinity });
      if (!b.parentId || (b.type !== 'planet' && b.type !== 'moon')) continue;
      if (b.tags?.includes('destroyed') || lapOf(id) < DOCK_LAP_FLOOR) continue;
      const root = rootOf(id);
      if (kids.has(root)) kids.get(root).push(id); else kids.set(root, [id]);
    }
    for (const r of roots) {
      for (const o of roots) {
        if (o === r) continue;
        const dx = o.x - r.x, dz = o.z - r.z, d = dx * dx + dz * dz;
        if (d < r.iso) r.iso = d;
      }
    }
    return roots.filter((r) => kids.has(r.id)).sort((a, b) => b.iso - a.iso).slice(0, want)
      .map((r) => ({ ...r, kids: kids.get(r.id) }));
  }

  /* A stream per wreck, so editing one system moves no other wreck */
  function buildDerelicts() {
    if (wreckSlots.length === 0) return;
    const pack = (rng, path) => {
      const slots = wreckSlots[Math.min(wreckSlots.length - 1, (rng.next() * wreckSlots.length) | 0)];
      const { classes } = slots.sheet.meta;
      const keys = CLASS_IDS.filter((id) => classes[id]);
      const pool = keys.length ? keys : Object.keys(classes);
      const classId = pool[Math.min(pool.length - 1, (rng.next() * pool.length) | 0)];
      const cell = cellOf(slots.sheet, classId, pickShip(classes[classId], rng.next()));
      if (slots.count >= slots.capacity) return;
      const slot = slots.count++;
      fillSlot(slots, slot, cell, DERELICT_GREY_MIN + rng.next() * (DERELICT_GREY_MAX - DERELICT_GREY_MIN));
      wrecks.push(Object.assign(mover(slots, slot, widthOf(cell) * lerp(DERELICT_SCALE_MIN, DERELICT_SCALE_MAX, rng.next())), {
        sp: (rng.next() < 0.5 ? -1 : 1) * lerp(DERELICT_SPIN_MIN, DERELICT_SPIN_MAX, rng.next()),
        sph: rng.next() * TAU
      }, path));
    };

    /* Canon: a wreck always orbits among Blue Watcher's moons */
    const bodies = bodiesNow();
    if (bodies['osminok-iv']) {
      const rng = streamOf(DERELICT_SEED, hashStr('osminok-iv')), home = bodies['osminok']?.position;
      pack(rng, {
        mode: 'orbiter', parentId: 'osminok-iv', fbx: home?.x || 0, fbz: home?.z || 0,
        orbR: 4 + rng.next() * 4, orbW: 0.03 + rng.next() * 0.05,
        ph0: rng.next() * TAU, yOff: (rng.next() - 0.5) * 2
      });
    }
    const guaranteed = wrecks.length;
    const iso = isolatedRoots(DERELICT_ORBITERS);

    for (let i = 0; i < DERELICT_PARKED; i++) {
      const rng = streamOf(DERELICT_SEED, i);
      const r = BELT_INNER + (BELT_OUTER - BELT_INNER) * Math.pow(rng.next(), 0.7);
      const th = rng.next() * TAU;
      const rd = smoothstep(BELT_INNER, BELT_PEAK_LO, r) * (1 - smoothstep(BELT_PEAK_HI, BELT_OUTER, r));
      /* The rocks hide anything in their plane, so most wrecks float above or below it */
      const buried = rng.next() < 0.25;
      const y = buried
        ? rng.gauss() * (3 + 5 * rd)
        : (rng.next() < 0.5 ? -1 : 1) * (18 + rng.next() * 14) + rng.gauss() * 2;
      pack(rng, {
        mode: 'parked', cx: r * Math.cos(th), cz: r * Math.sin(th), y,
        ph0: rng.next() * TAU, ph1: rng.next() * TAU, ph2: rng.next() * TAU
      });
    }

    const drifters = DERELICT_COUNT - DERELICT_PARKED - iso.length - guaranteed;
    for (let i = 0; i < drifters; i++) {
      const rng = streamOf(DERELICT_SEED, DERELICT_PARKED + i);
      const r = DRIFT_MIN_R + (DRIFT_MAX_R - DRIFT_MIN_R) * Math.pow(rng.next(), 0.6);
      const th = rng.next() * TAU;
      const sp = 0.05 + rng.next() * 0.1, dth = rng.next() * TAU;
      pack(rng, {
        mode: 'drifter', cx: r * Math.cos(th), cz: r * Math.sin(th), y: rng.gauss() * 4,
        vx: Math.cos(dth) * sp, vz: Math.sin(dth) * sp, vy: (rng.next() - 0.5) * 0.04
      });
    }

    for (const { id, x, z, kids } of iso) {
      const rng = streamOf(DERELICT_SEED, hashStr(id));
      pack(rng, {
        mode: 'orbiter', parentId: kids[Math.min(kids.length - 1, (rng.next() * kids.length) | 0)], fbx: x, fbz: z,
        orbR: ORBIT_R_MIN + rng.next() * (ORBIT_R_MAX - ORBIT_R_MIN),
        orbW: 0.05 + rng.next() * 0.1, ph0: rng.next() * TAU, yOff: (rng.next() - 0.5) * 3
      });
    }
  }

  /* Arcs and tapers leave the route, so the nose follows real motion; f is for a ship that just appeared or stands still */
  function steer(o, base, fx, fy, fz, still) {
    const { pos, motion } = o.slots;
    const mdx = pos[base] - o.lx, mdy = pos[base + 1] - o.ly, mdz = pos[base + 2] - o.lz;
    const md = Math.hypot(mdx, mdy, mdz);
    let tx, ty, tz;
    if (!o.hidden && md > still) { tx = mdx / md; ty = mdy / md; tz = mdz / md; }
    else { tx = fx; ty = fy; tz = fz; }
    if (o.hidden) { o.sx = tx; o.sy = ty; o.sz = tz; }
    else {
      o.sx += (tx - o.sx) * turnSmooth;
      o.sy += (ty - o.sy) * turnSmooth;
      o.sz += (tz - o.sz) * turnSmooth;
      const sl = Math.hypot(o.sx, o.sy, o.sz);
      if (sl > 1e-4) { o.sx /= sl; o.sy /= sl; o.sz /= sl; }
      else { o.sx = tx; o.sy = ty; o.sz = tz; }
    }
    motion[base] = o.sx; motion[base + 1] = o.sy; motion[base + 2] = o.sz;
    o.lx = pos[base]; o.ly = pos[base + 1]; o.lz = pos[base + 2];
    o.hidden = false;
  }

  const misses = (area, x0, z0, x1, z1) => x1 < area.x0 || x0 > area.x1 || z1 < area.z0 || z0 > area.z1;

  function moveTraffic(clock, area) {
    for (const lane of lanes) {
      let A = where(lane.from);
      let B = where(lane.to);
      if (A && B) {
        if (lane.fromAnchor) A = anchorInto(ANC1, lane.from, B.x, B.z) || A;
        if (lane.toAnchor) B = anchorInto(ANC2, lane.to, A.x, A.z) || B;
      }
      const ay = A?.y ?? 0, dx = A && B ? B.x - A.x : 0, dy = (B?.y ?? 0) - ay, dz = A && B ? B.z - A.z : 0;
      const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (!A || !B || len < 1e-3 || (area && misses(area,
        Math.min(A.x, B.x) - lane.pad, Math.min(A.z, B.z) - lane.pad,
        Math.max(A.x, B.x) + lane.pad, Math.max(A.z, B.z) + lane.pad))) {
        if (!lane.out) for (const o of lane.ships) hide(o);
        lane.out = true;
        continue;
      }
      lane.out = false;
      const ux = dx / len, uy = dy / len, uz = dz / len;
      let px = -uz, pz = ux;
      let pl = Math.sqrt(px * px + pz * pz);
      if (pl < 1e-4) { px = 1; pz = 0; pl = 1; }
      px /= pl; pz /= pl;

      for (const o of lane.ships) {
        /* Fixed at build time: live orbiting endpoints change the period every frame, and ships jitter */
        const travel = o.travel;
        const period = 2 * travel + o.dwellA + o.dwellB;
        const startOff = o.dir < 0 ? travel + o.dwellB : 0;
        const tt = (startOff + o.phase * period + clock) % period;

        let headingAB, ul;
        if (tt < travel) { headingAB = true; ul = tt / travel; }
        else if (tt < travel + o.dwellB) { hide(o); continue; }
        else if (tt < 2 * travel + o.dwellB) { headingAB = false; ul = (tt - travel - o.dwellB) / travel; }
        else { hide(o); continue; }

        const base = o.slot * 4, { pos, tint, motion } = o.slots;
        easeJump(ul, JUMP_SHARPNESS);
        const u = headingAB ? EASE.s : 1 - EASE.s;
        const taper = smoothstep(0, 0.12, ul) * (1 - smoothstep(0.88, 1, ul));
        const off = ((headingAB ? 1 : -1) * LANE_HALF + o.offBase) * taper;

        pos[base] = A.x + ux * len * u + px * off;
        pos[base + 1] = ay + uy * len * u;
        pos[base + 2] = A.z + uz * len * u + pz * off;
        pos[base + 3] = o.scale * smoothstep(0, 0.04, ul) * (1 - smoothstep(0.96, 1, ul));
        const arcW = smoothstep(0, 0.15, ul) * (1 - smoothstep(0.85, 1, ul));
        arcOverStar(pos, base, lane.starA, arcW);
        arcOverStar(pos, base, lane.starB, arcW);

        const sgn = headingAB ? 1 : -1;
        steer(o, base, ux * sgn, uy * sgn, uz * sgn, 1e-5);
        motion[base + 3] = Math.min(1, EASE.v / JUMP_PEAK);

        const d1 = (ul - 0.1) / 0.03, d2 = (ul - 0.9) / 0.03;
        const fl = Math.exp(-d1 * d1) + Math.exp(-d2 * d2);
        tint[base + 2] = fl > 0.03 ? Math.min(1, fl * FLASH_INTENSITY) : 0;
      }
    }
  }

  function moveShuttles(clock, rootId) {
    if (!offLane) return;
    if (rootId !== shuttleRoot) {
      shuttleRoot = rootId;
      reseedShuttles(rootId);
    }
    const { pos, motion } = offLane;
    const n = shuttleBodyIds.length;
    for (const o of shuttles) {
      const period = 2 * o.travel + 2 * o.dwell;
      const ttTotal = clock + o.phase * period;
      const lap = Math.floor(ttTotal / period);
      const destIdx = (o.baseIdx + 1 + (lap % Math.max(1, n - 1))) % n;
      const A = where(shuttleBodyIds[o.baseIdx]);
      const B = where(shuttleBodyIds[destIdx]);
      const base = o.slot * 4;
      if (!A || !B) { hide(o); continue; }

      const tt = ttTotal % period;
      let headingOut, ul;
      if (tt < o.travel) { headingOut = true; ul = tt / o.travel; }
      else if (tt < o.travel + o.dwell) { hide(o); continue; }
      else if (tt < 2 * o.travel + o.dwell) { headingOut = false; ul = (tt - o.travel - o.dwell) / o.travel; }
      else { hide(o); continue; }

      easeJump(ul, SHUTTLE_EASE_K);
      const u = headingOut ? EASE.s : 1 - EASE.s;
      const ay = A.y ?? 0, hx = B.x - A.x, hy = (B.y ?? 0) - ay, hz = B.z - A.z;
      pos[base] = A.x + hx * u;
      pos[base + 1] = ay + hy * u;
      pos[base + 2] = A.z + hz * u;
      pos[base + 3] = o.scale * smoothstep(0, 0.06, ul) * (1 - smoothstep(0.94, 1, ul));
      arcOverStar(pos, base, shuttleRoot, smoothstep(0, 0.2, ul) * (1 - smoothstep(0.8, 1, ul)));

      const hl = Math.hypot(hx, hy, hz) || 1, sgn = headingOut ? 1 : -1;
      steer(o, base, (hx / hl) * sgn, (hy / hl) * sgn, (hz / hl) * sgn, 1e-6);
      motion[base + 3] = Math.min(1, EASE.v / SHUTTLE_PEAK) * 0.4;
    }
  }

  function moveTraders(clock, area) {
    for (const o of traders) {
      const A = where(o.from);
      const B = where(o.to);
      if (!A || !B) { hide(o); continue; }

      const period = 2 * o.travel + o.dwellA + o.dwellB;
      const startOff = o.dir < 0 ? o.travel + o.dwellB : 0;
      const tt = (startOff + o.phase * period + clock) % period;

      let headingAB, ul;
      if (tt < o.travel) { headingAB = true; ul = tt / o.travel; }
      else if (tt < o.travel + o.dwellB) { hide(o); continue; }
      else if (tt < 2 * o.travel + o.dwellB) { headingAB = false; ul = (tt - o.travel - o.dwellB) / o.travel; }
      else { hide(o); continue; }

      /* The control point is fixed at build time, so it must turn with the galaxy */
      const ctrl = turn(ROT, o.ctrl.x, o.ctrl.z, clock);
      if (area && misses(area,
        Math.min(A.x, B.x, ctrl.x) - o.pad, Math.min(A.z, B.z, ctrl.z) - o.pad,
        Math.max(A.x, B.x, ctrl.x) + o.pad, Math.max(A.z, B.z, ctrl.z) + o.pad)) { hide(o); continue; }

      const base = o.slot * 4, { pos, motion } = o.slots;
      const ay = A.y ?? 0, by = B.y ?? 0;
      easeJump(ul, TRADER_EASE_K);
      const t = headingAB ? EASE.s : 1 - EASE.s;
      const u = 1 - t;
      pos[base] = u * u * A.x + 2 * u * t * ctrl.x + t * t * B.x;
      pos[base + 1] = u * u * ay + 2 * u * t * o.ctrl.y + t * t * by;
      pos[base + 2] = u * u * A.z + 2 * u * t * ctrl.z + t * t * B.z;
      pos[base + 3] = o.scale * smoothstep(0, 0.04, ul) * (1 - smoothstep(0.96, 1, ul));
      const arcW = smoothstep(0, 0.15, ul) * (1 - smoothstep(0.85, 1, ul));
      arcOverStar(pos, base, o.starA, arcW);
      arcOverStar(pos, base, o.starB, arcW);

      const hx = B.x - A.x, hy = by - ay, hz = B.z - A.z;
      const hl = Math.hypot(hx, hy, hz) || 1, sgn = headingAB ? 1 : -1;
      steer(o, base, (hx / hl) * sgn, (hy / hl) * sgn, (hz / hl) * sgn, 1e-6);
      motion[base + 3] = Math.min(1, EASE.v / TRADER_PEAK) * 0.5;
    }
  }

  function moveWrecks(clock, area) {
    for (const o of wrecks) {
      const { pos, motion } = o.slots;
      const base = o.slot * 4;
      let wx, wy, wz;

      if (o.mode === 'orbiter') {
        const P = where(o.parentId);
        if (P) {
          const a = clock * o.orbW + o.ph0;
          wx = P.x + Math.cos(a) * o.orbR; wy = (P.y ?? 0) + o.yOff; wz = P.z + Math.sin(a) * o.orbR;
        } else {
          const rot = turn(ROT, o.fbx, o.fbz, clock);
          wx = rot.x; wy = o.yOff; wz = rot.z;
        }
      } else if (o.mode === 'parked') {
        const rot = turn(ROT, o.cx, o.cz, clock);
        if (area && misses(area, rot.x - PARK_DRIFT_AMP, rot.z - PARK_DRIFT_AMP, rot.x + PARK_DRIFT_AMP, rot.z + PARK_DRIFT_AMP)) { hide(o); continue; }
        wx = rot.x + Math.sin(clock * 0.40 + o.ph0) * PARK_DRIFT_AMP;
        wy = o.y + Math.sin(clock * 0.30 + o.ph1) * PARK_DRIFT_AMP;
        wz = rot.z + Math.cos(clock * 0.35 + o.ph2) * PARK_DRIFT_AMP;
      } else {
        const rot = turn(ROT, o.cx + o.vx * clock, o.cz + o.vz * clock, clock);
        wx = rot.x; wy = o.y + o.vy * clock; wz = rot.z;
      }

      pos[base] = wx; pos[base + 1] = wy; pos[base + 2] = wz; pos[base + 3] = o.scale;
      // Wrapped, since a growing angle loses float32 precision
      motion[base + 3] = (clock * o.sp + o.sph) % TAU;
    }
  }

  function hideAll() {
    for (const list of [traffic, shuttles, traders, wrecks]) for (const o of list) hide(o);
    for (const lane of lanes) lane.out = false;
  }

  /* Call once per frame, before the move functions */
  function setClock(clock) {
    if (clock < lastClock || clock - lastClock >= 0.25) hideAll();
    const step = Math.min(Math.max(clock - lastClock, 0), 0.1);
    lastClock = clock;
    turnSmooth = 1 - Math.exp(-step * TURN_RATE);
  }

  buildDockTargets();
  buildTraffic();
  buildTraders();
  /* buildTraffic() can return before it claims the reserved slots */
  if (offLane) offLane.count = Math.max(offLane.count, OFFLANE_RESERVE);
  buildDerelicts();

  return {
    fleet, wreckSlots, traffic, traders, wrecks,
    get shuttles() { return shuttles; },
    get looksRev() { return looksRev; },
    rootOf, setClock, moveTraffic, moveShuttles, moveTraders, moveWrecks,
    /* For clock jumps: hidden ships come back with a fresh heading */
    hideAll
  };
}
