import { createShipPaths, loadShipSheets } from './ship-paths.js';

/* The first two mirror ships.js */
const ALPHA_CUTOFF = 0.35, LIGHT_STRENGTH = 0.5, LIFT = 1.35;
/* CSS px per map unit: starts to show, then fully there */
const SHOW = { wrecks: [7.5, 8.5], traffic: [9.5, 11], traders: [7.5, 8.5], shuttles: [15, 17] };
const FADE_STEPS = 16;
/* Art px, from a ship's center to the end of its trail */
const REACH = 60;
/* Art px; longer ships turn in 32 steps, the rest in 16 */
const FINE_TURN = 12;
/* Texels, 4 bytes each */
const MAX_BAKED = 4e6;
/* Share of the sprite's color */
const DIMMEST = 0.75, DIMMEST_WRECK = 0.7;
/* Alpha bytes of a baked texel. Only lit ones take the map's light, and flame gets no outline. */
const LIT = 255, GLOW = 254, DARK = 253, FLAME = 252;
const OUTLINE = 0x180c0a;

const smooth = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
/* Art px, from a height in atlas px */
const minLength = (h) => Math.min(10, Math.round(3.7 + h * 0.135));

function pixels(source) {
  const canvas = Object.assign(document.createElement('canvas'), { width: source.width, height: source.height });
  const c = canvas.getContext('2d', { willReadFrequently: true });
  c.drawImage(source, 0, 0);
  return c.getImageData(0, 0, source.width, source.height).data;
}

/* Texel kinds; 0 is clear */
const EDGE = 1, HULL = 2, RUST = 3, PART = 4, JET = 5;

/* Sorted by kind, because averaging a small copy's texels turns it grey */
function readSprite({ x, y, w, h, sheet }, hull, engine) {
  const kind = new Uint8Array(w * h), rgb = new Uint8Array(w * h * 3), jet = [0, 0, 0, 0];
  for (let i = 0; i < w * h; i++) {
    const at = ((y + Math.floor(i / w)) * sheet.size.w + x + i % w) * 4;
    const over = engine && engine[at + 3] / 255 >= ALPHA_CUTOFF, src = over ? engine : hull;
    if (src[at + 3] / 255 < ALPHA_CUTOFF) continue;
    const r = src[at], g = src[at + 1], b = src[at + 2];
    rgb[i * 3] = r; rgb[i * 3 + 1] = g; rgb[i * 3 + 2] = b;
    const vivid = Math.max(r, g, b) - Math.min(r, g, b) > 60;
    if (Math.max(r, g, b) < 45 && !over) kind[i] = EDGE;
    else if (over && vivid && i >= w * h * 0.84) kind[i] = JET;
    else if (vivid && r > b + 60 && g < r * 0.62) kind[i] = RUST;
    else kind[i] = over || vivid ? PART : HULL;
    if (kind[i] === JET) { jet[0] += r; jet[1] += g; jet[2] += b; jet[3]++; }
  }
  return { w, h, kind, rgb, crisp: !!engine || sheet.isCustom, jet: jet[3] ? jet.slice(0, 3).map((v) => Math.round(v / jet[3])) : null, bakes: [] };
}

/* length in art px; dir in steps of turns, clockwise from up */
function bake({ w, h, kind, rgb, crisp }, length, dir, turns) {
  const s = length / h, a = dir / turns * Math.PI * 2, fx = Math.sin(a), fy = -Math.cos(a);
  const half = Math.ceil(Math.hypot(w, h) * s / 2) + 1, n = half * 2 + 1;
  const sub = Math.max(3, Math.min(6, Math.ceil(2 / s))), all = sub * sub;
  const out = new Uint32Array(n * n), body = new Uint8Array(n * n), tally = new Uint32Array(all + 1);
  const votes = new Uint8Array(n * n * 6), sum = new Uint32Array(n * n * 18);
  let covered = 0;
  for (let i = 0; i < n * n; i++) {
    const px = i % n - half, py = (i - i % n) / n - half;
    if (Math.abs(px * fy - py * fx) > w * s / 2 + 1 || Math.abs(px * fx + py * fy) > h * s / 2 + 1) continue;
    for (let j = 0; j < all; j++) {
      const dx = px + (j % sub + 0.5) / sub - 0.5, dy = py + ((j - j % sub) / sub + 0.5) / sub - 0.5;
      const u = Math.floor(w / 2 + (dy * fx - dx * fy) / s), v = Math.floor(h / 2 - (dx * fx + dy * fy) / s);
      if (u < 0 || v < 0 || u >= w || v >= h) continue;
      const at = v * w + u, what = i * 6 + kind[at];
      votes[what]++;
      sum[what * 3] += rgb[at * 3];
      sum[what * 3 + 1] += rgb[at * 3 + 1];
      sum[what * 3 + 2] += rgb[at * 3 + 2];
    }
    body[i] = votes[i * 6 + HULL] + votes[i * 6 + RUST] + votes[i * 6 + PART] + votes[i * 6 + JET];
    tally[body[i]]++;
    covered += body[i];
  }
  /* The best-covered px win until the copy has the sprite's area, or thin fins and noses vanish */
  let enough = all, left = covered / all * 1.08;
  while (enough > all * 0.2 && (left -= tally[enough]) > 0) enough--;
  enough = Math.min(enough, all * 0.5);
  for (let i = 0; i < n * n; i++) {
    const of = i * 6;
    if (!body[i] || body[i] < enough) {
      if (votes[of + EDGE] + body[i] >= all * 0.5) out[i] = (DARK << 24 | OUTLINE) >>> 0;
      continue;
    }
    /* The canopy and the jets are thin, so they win with fewer votes */
    const what = votes[of + JET] >= all * 0.2 ? JET : votes[of + PART] >= body[i] * 0.4 ? PART
      : votes[of + RUST] > votes[of + HULL] ? RUST : votes[of + HULL] ? HULL : votes[of + PART] ? PART : JET;
    let texel = what === JET ? FLAME : what === PART ? GLOW : LIT;
    for (let c = 2; c >= 0; c--) {
      const mean = sum[(of + what) * 3 + c] / votes[of + what];
      /* Averaging washes out a live hull's shading, and wrecks are too dark for the map as they are */
      texel = texel << 8 | (!crisp ? mean * 0.7 + 75 : what === HULL ? Math.max(70, 255 - (255 - mean) * 1.5) : mean);
    }
    out[i] = texel >>> 0;
  }
  const solid = (x, y) => x >= 0 && y >= 0 && x < n && y < n && out[y * n + x] >>> 24 >= GLOW;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    if (!out[y * n + x] && (solid(x - 1, y) || solid(x + 1, y) || solid(x, y - 1) || solid(x, y + 1))) out[y * n + x] = (DARK << 24 | OUTLINE) >>> 0;
  }
  let x0 = n, y0 = n, x1 = 0, y1 = 0;
  for (let i = 0; i < out.length; i++) if (out[i]) {
    const x = i % n, y = Math.floor(i / n);
    x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1); y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1);
  }
  const bw = Math.max(0, x1 - x0), bh = Math.max(0, y1 - y0), texels = new Uint32Array(bw * bh);
  for (let y = 0; y < bh; y++) texels.set(out.subarray((y0 + y) * n + x0, (y0 + y) * n + x0 + bw), y * bw);
  return { w: bw, h: bh, x: x0 - half, y: y0 - half, texels };
}

export async function createMapShips({ systems, light }) {
  const sheets = await loadShipSheets();
  if (!sheets.fleet.length && !sheets.wrecks.length) throw new Error('no ship sheets');
  let positions = null;
  const paths = createShipPaths({
    systems, sheets, where: (id) => positions.get(id),
    turn: (out, x, z) => { out.x = x; out.z = z; return out; }
  });

  const sprites = new Map(), sheetPixels = new Map();
  const spriteOf = (cell) => {
    let sprite = sprites.get(cell);
    if (!sprite) {
      const { sheet } = cell;
      if (!sheetPixels.has(sheet)) sheetPixels.set(sheet, { hull: pixels(sheet.hull), engine: sheet.engine && pixels(sheet.engine) });
      const { hull, engine } = sheetPixels.get(sheet);
      sprites.set(cell, sprite = readSprite(cell, hull, engine));
    }
    return sprite;
  };
  for (const list of [paths.traffic, paths.traders, paths.wrecks]) for (const o of list) spriteOf(o.slots.cells[o.slot]);
  /* A new system's shuttles read a sheet again */
  sheetPixels.clear();

  const { bodies } = systems.getData();
  const roots = Object.keys(bodies).filter((id) => bodies[id].type === 'star' && !bodies[id].parentId && bodies[id].position);
  let near = null;
  /* The current system stays until another is clearly closer */
  function closest(cx, cz) {
    let best = null, bestD = Infinity;
    for (const id of roots) {
      const p = positions.get(id);
      if (!p) continue;
      const d = Math.hypot(p.x - cx, p.z - cz) * (id === near ? 0.8 : 1);
      if (d < bestD) { best = id; bestD = d; }
    }
    return near = best;
  }

  const area = { x0: 0, z0: 0, x1: 0, z1: 0 };
  function inArea(id) {
    const p = id && positions.get(id);
    return p && p.x > area.x0 && p.x < area.x1 && p.z > area.z0 && p.z < area.z1;
  }

  let px = null, w = 0, h = 0, seen = 0, bakedTexels = 0, clock = NaN, moving = false;
  /* x0, y0, x1, y1 runs. A new array each paint, which map2d-pixels.js compares. */
  let boxes = [];
  const MAX_SHOWN = paths.traffic.length + paths.traders.length + paths.wrecks.length + 64;
  /* Per ship: x, y, alpha, red, green, blue, flash, trail length, and hull length */
  const ROW = 9, rows = new Int32Array(MAX_SHOWN * ROW), shownBakes = new Array(MAX_SHOWN), shownShips = new Array(MAX_SHOWN);
  let shown = 0, print = 0;

  function listShips(list, amount, g, ox, oy, wreck) {
    if (amount <= 0) return;
    for (const o of list) {
      const base = o.slot * 4, { pos, tint, motion, cells } = o.slots, size = pos[base + 3];
      if (size <= 0) continue;
      const x = Math.floor(pos[base] * g) - ox, y = Math.floor(pos[base + 2] * g) - oy;
      if (x < -REACH || y < -REACH || x > w + REACH || y > h + REACH) continue;
      const alpha = Math.round(amount * Math.min(1, size / o.scale * 1.5) * FADE_STEPS) * 255 / FADE_STEPS | 0;
      if (!alpha) continue;

      const sprite = o.sprite ??= spriteOf(cells[o.slot]);
      const length = Math.max(minLength(sprite.h), Math.round(o.scale * tint[base + 3] * g));
      const turns = length < FINE_TURN ? 16 : 32;
      const at = (wreck ? -motion[base + 3] : Math.atan2(motion[base], -motion[base + 2])) / (Math.PI * 2) * turns;
      /* A little past halfway before it turns, or a heading between two steps flickers */
      const off = ((at - (o.turned ?? NaN)) % turns + turns * 1.5) % turns - turns / 2;
      if (o.turns !== turns || !(Math.abs(off) < 0.65)) { o.turned = (Math.round(at) % turns + turns) % turns; o.turns = turns; }
      const id = length * 64 + (turns === 32 ? 32 : 0) + o.turned;
      let baked = sprite.bakes[id];
      if (!baked) { baked = sprite.bakes[id] = bake(sprite, length, o.turned, turns); bakedTexels += baked.texels.length; }

      /* Mirrors shipHullFrag in ships.js */
      const lx = Math.max(0, Math.min(light.n - 1, Math.floor((pos[base] / 1000 + 0.5) * light.n)));
      const lz = Math.max(0, Math.min(light.n - 1, Math.floor((pos[base + 2] / 1000 + 0.5) * light.n)));
      const from = (lz * light.n + lx) * 4, ir = light.data[from] / 255, ig = light.data[from + 1] / 255, ib = light.data[from + 2] / 255;
      const grey = tint[base], bright = smooth(0.02, 0.15, ir * 0.299 + ig * 0.587 + ib * 0.114);
      const custom = tint[base + 1], shadow = grey * 0.4 * (1 - bright) + grey * 0.15 * bright;
      const plain = custom ? 0.15 : (grey * (1 - LIGHT_STRENGTH) + shadow * LIGHT_STRENGTH) * LIFT, gain = custom ? 1 : bright * LIGHT_STRENGTH * LIFT;
      const least = custom ? 1 : 0, tr = Math.max(least, plain + ir * gain), tg = Math.max(least, plain + ig * gain), tb = Math.max(least, plain + ib * gain);
      const raise = Math.max(1, (wreck ? DIMMEST_WRECK : DIMMEST) / Math.max(tr, tg, tb)) * 256;
      const row = shown * ROW;
      rows[row] = x;
      rows[row + 1] = y;
      rows[row + 2] = alpha;
      rows[row + 3] = tr * raise;
      rows[row + 4] = tg * raise;
      rows[row + 5] = tb * raise;
      rows[row + 6] = tint[base + 2] * 255;
      rows[row + 7] = wreck || !sprite.jet ? 0 : 1 + Math.round(motion[base + 3] * (2 + length * 0.7));
      rows[row + 8] = length;
      shownBakes[shown] = baked;
      shownShips[shown++] = o;
      for (let i = 0; i < ROW; i++) print = Math.imul(print ^ rows[row + i], 16777619);
      print = Math.imul(print ^ id, 16777619);
    }
  }

  function put(at, r, g, b, a) {
    const under = px[at], ua = under >>> 24;
    if (a < 255 && ua) {
      const t = a / 255;
      r = r * t + (under & 255) * (1 - t);
      g = g * t + (under >>> 8 & 255) * (1 - t);
      b = b * t + (under >>> 16 & 255) * (1 - t);
      a = Math.max(a, ua);
    }
    px[at] = (a << 24 | b << 16 | g << 8 | r) >>> 0;
  }

  function stampTrail({ sprite, turned, turns }, row) {
    const x = rows[row], y = rows[row + 1], alpha = rows[row + 2], reach = rows[row + 7], length = rows[row + 8];
    const { jet } = sprite, a = turned / turns * Math.PI * 2;
    const dx = -Math.sin(a), dy = Math.cos(a), wide = length > 16 ? 2 : length > 5 ? 1 : 0;
    /* Half steps, or a slanted trail comes out as a checkerboard */
    for (let i = 0; i <= reach; i += 0.5) {
      const fall = 1 - i / (reach + 1), sx = x + dx * (length / 2 + i), sy = y + dy * (length / 2 + i), side = Math.round(wide * fall);
      for (let j = -side; j <= side; j++) {
        const tx = Math.round(sx - dy * j), ty = Math.round(sy + dx * j);
        if (tx < 0 || ty < 0 || tx >= w || ty >= h) continue;
        put(ty * w + tx, jet[0], jet[1], jet[2], alpha * fall * (j ? 0.6 : 1) | 0);
      }
      grow(Math.floor(sx) - wide, Math.floor(sy) - wide, Math.ceil(sx) + wide + 1, Math.ceil(sy) + wide + 1);
    }
  }

  let bx0 = 0, by0 = 0, bx1 = 0, by1 = 0;
  function grow(x0, y0, x1, y1) {
    if (x0 < bx0) bx0 = Math.max(0, x0);
    if (y0 < by0) by0 = Math.max(0, y0);
    if (x1 > bx1) bx1 = Math.min(w, x1);
    if (y1 > by1) by1 = Math.min(h, y1);
  }

  function stamp({ w: sw, h: sh, texels, x, y }, row) {
    const x0 = rows[row] + x, y0 = rows[row + 1] + y, alpha = rows[row + 2];
    const tr = rows[row + 3], tg = rows[row + 4], tb = rows[row + 5], flash = rows[row + 6];
    const uStart = Math.max(0, -x0), uEnd = Math.min(sw, w - x0), vStart = Math.max(0, -y0), vEnd = Math.min(sh, h - y0);
    if (uEnd <= uStart || vEnd <= vStart) return;
    grow(x0 + uStart, y0 + vStart, x0 + uEnd, y0 + vEnd);
    for (let v = vStart; v < vEnd; v++) for (let u = uStart; u < uEnd; u++) {
      const texel = texels[v * sw + u];
      if (!texel) continue;
      let r = texel & 255, g = texel >>> 8 & 255, b = texel >>> 16 & 255;
      if (texel >>> 24 === LIT) {
        r = Math.min(255, (r * tr >> 8) + flash);
        g = Math.min(255, (g * tg >> 8) + flash);
        b = Math.min(255, (b * tb >> 8) + flash);
      }
      put((y0 + v) * w + x0 + u, r, g, b, alpha);
    }
  }

  function erase(mark) {
    for (let i = 0; i < boxes.length; i += 4) {
      for (let y = boxes[i + 1]; y < boxes[i + 3]; y++) px.fill(0, y * w + boxes[i], y * w + boxes[i + 2]);
      mark(boxes[i], boxes[i + 1], boxes[i + 2], boxes[i + 3]);
    }
    boxes = [];
  }

  function rest() {
    dropBakes();
    boxes = [];
    px = null;
    moving = false;
  }

  function dropBakes() {
    for (const sprite of sprites.values()) sprite.bakes = [];
    shownBakes.fill(null);
    bakedTexels = 0;
  }

  /* g is art px per map unit, arrival is 0–1, and mark(x0, y0, x1, y1) reports a change. Returns the ships' boxes. */
  function draw({ cx, cz, k, viewW, viewH, g, ox, oy, time, fresh, moved, positions: now, selectedId, trackedId, ...size }, arrival, buffer, mark) {
    const [wrecks, traffic, traders, shuttles] = [SHOW.wrecks, SHOW.traffic, SHOW.traders, SHOW.shuttles].map(([from, full]) => smooth(from, full, k) * arrival);
    ({ w, h } = size);
    px = buffer;
    if (fresh) boxes = [];
    if (Math.max(wrecks, traffic, traders, shuttles) <= 0) {
      moving = false;
      if (boxes.length) erase(mark);
      return boxes;
    }
    positions = now;

    /* Headings follow motion, so a jump of the clock starts them over */
    const starting = !moving;
    if (starting || !(time >= clock && time - clock < 0.25)) paths.hideAll();
    moving = true;
    clock = time;
    const edge = REACH / g;
    area.x0 = cx - viewW / 2 / k - edge; area.x1 = cx + viewW / 2 / k + edge;
    area.z0 = cz - viewH / 2 / k - edge; area.z1 = cz + viewH / 2 / k + edge;
    let home = null;
    if (shuttles > 0) {
      home = inArea(selectedId) ? paths.rootOf(selectedId) : inArea(trackedId) ? paths.rootOf(trackedId) : closest(cx, cz);
    }
    paths.setClock(time);
    paths.moveWrecks(time, area);
    paths.moveShuttles(time, home);
    paths.moveTraders(time, area);
    paths.moveTraffic(time, area);

    if (bakedTexels > MAX_BAKED) dropBakes();
    shown = 0;
    print = 0;
    listShips(paths.wrecks, wrecks, g, ox, oy, true);
    listShips(paths.traffic, traffic, g, ox, oy, false);
    listShips(paths.traders, traders, g, ox, oy, false);
    listShips(paths.shuttles, shuttles, g, ox, oy, false);
    if (!moved && !starting && seen === print) return boxes;
    seen = print;

    erase(mark);
    for (let i = 0; i < shown; i++) {
      const row = i * ROW;
      bx0 = w; by0 = h; bx1 = 0; by1 = 0;
      if (rows[row + 7]) stampTrail(shownShips[i], row);
      stamp(shownBakes[i], row);
      if (bx1 <= bx0 || by1 <= by0) continue;
      boxes.push(bx0, by0, bx1, by1);
      mark(bx0, by0, bx1, by1);
    }
    return boxes;
  }

  return { draw, rest };
}
