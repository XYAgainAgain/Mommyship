
export const SHADES = 8;
/* Light steps per shade in a smooth sheet */
const FINE = 255 / SHADES;
const lightOf = (shade) => ((shade - 0.5) / SHADES) ** 2 * 0.75;
const LIFT = 2.5;
const ROCK_COLOR = [0.78, 0.72, 0.88];
/* CSS px per map unit */
const TUMBLE_FROM = 8, TUMBLE_FULL = 14;
/* quad is a sprite's width in rock sizes. fps mirrors asteroids.js, where 0.22 is the Megas' spinRate. */
const SHEETS = {
  lil: { count: 4, cell: 64, frames: 60, quad: 1, fps: 10 },
  big: { count: 8, cell: 128, frames: 60, quad: 1.4, fps: 6 },
  mega: { count: 5, cell: 256, frames: 120, quad: [1.25, 1.36, 1.43, 1.31, 1.52], fps: 120 * 0.22 / (2 * Math.PI), smooth: true }
};
/* KEPT is the largest halving, in px, that never unloads */
const KEPT = 64, HOLD_MS = 15000;
const RETRY_MS = 30000;
/* Halvings load for a rock this many times larger */
const AHEAD = 1.5;
/* Art px */
const BUCKET = 64;

const smoothstep = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/* sizes are halvings of the cell, in px */
function jobFor(kind, look, sizes) {
  const { cell, frames, smooth } = SHEETS[kind];
  return { cell, frames, smooth, sizes, url: new URL(`./textures/asteroids/${kind === 'mega' ? 'mega/' : ''}${kind}-${look}.webp`, import.meta.url).href };
}

/* Resolves to { belt, sheets }: halvings per job, or an Error for one that failed. belt is null without data. */
function runWorker(jobs, signal, data = null) {
  const worker = new Worker(new URL('./map2d-rock-worker.js', import.meta.url), { type: 'module' });
  let stop;
  return new Promise((resolve, reject) => {
    const sheets = [];
    let belt = null;
    stop = () => reject(signal.reason);
    signal.addEventListener('abort', stop);
    worker.onmessage = ({ data }) => {
      if (data.error) return reject(new Error(data.error));
      if (data.belt) { belt = data.belt; return; }
      sheets.push(data.levels ?? new Error(data.failed));
      if (sheets.length === jobs.length) resolve({ belt, sheets });
    };
    worker.onerror = (e) => reject(new Error(e.message || 'the rock worker did not start'));
    worker.postMessage({ data, sheets: jobs });
  }).finally(() => {
    signal.removeEventListener('abort', stop);
    worker.terminate();
  });
}

export async function loadRocks({ bodies, hyperlanes }, signal) {
  signal.throwIfAborted();
  const looks = Object.entries(SHEETS).flatMap(([kind, { count }]) => Array.from({ length: count }, (_, look) => [kind, look]));
  const small = [];
  for (let n = KEPT; n >= 4; n /= 2) small.push(n);
  const { belt, sheets } = await runWorker(looks.map(([kind, look]) => jobFor(kind, look, small)), signal, { bodies, hyperlanes });
  const failed = sheets.find((sheet) => sheet instanceof Error);
  if (failed) throw failed;
  return { belt, sheets: Object.fromEntries(Object.keys(SHEETS).map((kind) => [kind, sheets.filter((_, i) => looks[i][0] === kind)])) };
}

export function createMapRocks({ belt, sheets, light, wake, signal }) {
  const rocks = [], tones = SHADES + 1;
  for (const [kind, { cell, quad, fps, frames, smooth }] of Object.entries(SHEETS)) {
    const { offsetScale: os, animParams: anim, archetypeIdx: look, count } = belt[kind];
    for (let i = 0; i < count; i++) {
      const tint = anim[i * 4 + 2], speed = (0.7 + 0.6 * (tint * 7.919 % 1)) * anim[i * 4 + 3];
      rocks.push({
        x: os[i * 4], y: os[i * 4 + 1], z: os[i * 4 + 2], size: os[i * 4 + 3] * (quad[look[i]] ?? quad), tint,
        levels: sheets[kind][look[i]], kind, look: look[i], cell, frames, smooth, phase: anim[i * 4] * fps * speed, rate: fps * speed,
        /* Mirrored on the light's diagonal, so these tumble up or down and stay lit from the upper left */
        tipped: kind !== 'mega' && i % 4 > 1,
        level: null, frame: 0, dot: 0, d: 0, x0: 0, y0: 0, tone: 0, order: 0, near: null
      });
    }
  }
  rocks.sort((a, b) => a.y - b.y);

  const palette = new Uint32Array(rocks.length * tones), shine = Array.from({ length: tones }, (_, s) => lightOf(s));
  const lightAt = (v) => Math.min(light.n - 1, Math.floor((v / 1000 + 0.5) * light.n));
  rocks.forEach((rock, i) => {
    const at = (lightAt(rock.z) * light.n + lightAt(rock.x)) * 4, r = light.data[at] / 255, g = light.data[at + 1] / 255, b = light.data[at + 2] / 255;
    const bright = smoothstep(0.02, 0.15, r * 0.299 + g * 0.587 + b * 0.114);
    rock.tone = i * tones;
    for (let s = 1; s <= SHADES; s++) palette[rock.tone + s] = 255 << 24;
    for (let c = 0; c < 3; c++) {
      /* Mirrors the tint in tsl/vert/asteroid.tsl.js */
      const illum = c === 0 ? r : c === 1 ? g : b, base = ROCK_COLOR[c];
      const color = base * 0.4 * (1 - bright) + (illum + base * 0.15) * bright, rim = illum * 0.25 + base * 0.12;
      for (let s = 1; s <= SHADES; s++) palette[rock.tone + s] |= Math.min(255, Math.round(255 * LIFT * (color * rock.tint * shine[s] + rim * 0.16))) << c * 8;
    }
  });

  let tumble = 0, lastTime = 0, w = 0, h = 0, px = null;
  /* On screen, back to front; tumblers leaves out the dots */
  let painted = [], tumblers = [], box = null, buckets = null;
  let atK = 0, atX = 0, atY = 0;

  const spans = new Map();
  function spanOf(n, d) {
    const key = n * 65536 + d;
    let span = spans.get(key);
    if (!span) spans.set(key, span = Int32Array.from({ length: d }, (_, i) => Math.floor((i + 0.5) * n / d)));
    return span;
  }

  /* The texel left of each px, and the next one's share in 256ths */
  const blends = new Map();
  function blendOf(n, d) {
    const key = n * 65536 + d;
    let blend = blends.get(key);
    if (!blend) {
      /* A zoom passes hundreds of sizes */
      if (blends.size > 16) blends.clear();
      blends.set(key, blend = { left: new Int32Array(d), part: new Int32Array(d) });
      for (let i = 0; i < d; i++) {
        const at = Math.max(0, Math.min(n - 1.004, (i + 0.5) * n / d - 0.5));
        blend.left[i] = at;
        blend.part[i] = (at - blend.left[i]) * 256;
      }
    }
    return blend;
  }

  /* Blends light before shading, so a rock drawn over its sheet's size keeps 1 px edges */
  function paintSmooth({ x0, y0, d, tone, level: { n, texels }, frame }, uStart, uEnd, vStart, vEnd) {
    const { left, part } = blendOf(n, d), first = frame * n * n;
    for (let v = vStart; v < vEnd; v++) {
      const top = first + left[v] * n, fy = part[v], to = (y0 + v) * w + x0;
      for (let u = uStart; u < uEnd; u++) {
        const at = top + left[u], a = texels[at], b = texels[at + 1], c = texels[at + n], e = texels[at + n + 1];
        if (!(a | b | c | e)) continue;
        const fx = part[u], wb = fx * (256 - fy), wc = (256 - fx) * fy, we = fx * fy, wa = 65536 - wb - wc - we;
        const cover = (a && wa) + (b && wb) + (c && wc) + (e && we);
        if (cover >= 32768) px[to + u] = palette[tone + 1 + (((a * wa + b * wb + c * wc + e * we) / cover - 1) / FINE | 0)];
      }
    }
  }

  function paint(rock, bx0, by0, bx1, by1) {
    const { d, x0, y0, tone } = rock;
    if (rock.dot) {
      const at = y0 * w + x0;
      if (rock.dot >= px[at] >>> 24) px[at] = palette[tone + 4] & 0xffffff | rock.dot << 24;
      return;
    }
    const uStart = Math.max(0, bx0 - x0), uEnd = Math.min(d, bx1 - x0), vStart = Math.max(0, by0 - y0), vEnd = Math.min(d, by1 - y0);
    if (rock.smooth) {
      paintSmooth(rock, uStart, uEnd, vStart, vEnd);
      return;
    }
    const { n, texels } = rock.level, span = spanOf(n, d), first = rock.frame * n * n;
    const across = rock.tipped ? n : 1, down = rock.tipped ? 1 : n;
    for (let v = vStart; v < vEnd; v++) {
      const row = first + span[v] * down, to = (y0 + v) * w + x0;
      for (let u = uStart; u < uEnd; u++) {
        const shade = texels[row + span[u] * across];
        if (shade) px[to + u] = palette[tone + shade];
      }
    }
  }

  const frameOf = ({ phase, rate, frames }) => (Math.floor(phase + tumble * rate) % frames + frames) % frames;

  /* Back to front, this one included */
  function neighborsOf(rock) {
    const cols = Math.ceil(w / BUCKET), first = (v) => Math.max(0, v) / BUCKET | 0, last = (v, end) => (Math.min(v, end) - 1) / BUCKET | 0;
    const eachBucket = ({ x0, y0, d }, visit) => {
      for (let y = first(y0); y <= last(y0 + d, h); y++) for (let x = first(x0); x <= last(x0 + d, w); x++) visit(buckets[y * cols + x]);
    };
    if (!buckets) {
      buckets = Array.from({ length: cols * Math.ceil(h / BUCKET) }, () => []);
      painted.forEach((other, i) => {
        other.order = i;
        eachBucket(other, (bucket) => bucket.push(other));
      });
    }
    const { x0, y0, d } = rock, near = new Set();
    eachBucket(rock, (bucket) => {
      for (const o of bucket) if (o.x0 < x0 + d && o.y0 < y0 + d && o.x0 + o.d > x0 && o.y0 + o.d > y0) near.add(o);
    });
    return [...near].sort((a, b) => a.order - b.order);
  }

  const asked = new Set();
  /* { tries, visit, at } by key: no retry in the same visit, or before at */
  const failures = new Map();
  let queue = [], loading = null, regrown = false, visit = 0;
  function ask({ kind, look, levels }, n) {
    const key = kind + look + '-' + n, failure = failures.get(key);
    if (asked.has(key) || signal.aborted) return;
    if (failure && (failure.visit === visit || performance.now() < failure.at)) return;
    asked.add(key);
    queue.push({ key, kind, look, levels, n });
    loading ??= load();
  }
  function fail({ key }, e) {
    const tries = (failures.get(key)?.tries ?? 0) + 1;
    failures.set(key, { tries, visit, at: performance.now() + RETRY_MS * 2 ** (tries - 1) });
    console.warn('[map2d] sharper rocks ' + key + ':', e);
  }
  async function load() {
    await null;
    while (queue.length) {
      const bySheet = new Map();
      for (const want of queue) bySheet.set(want.levels, [...bySheet.get(want.levels) ?? [], want]);
      const groups = [...bySheet.values()];
      queue = [];
      let results;
      try {
        ({ sheets: results } = await runWorker(groups.map((group) => jobFor(group[0].kind, group[0].look, group.map(({ n }) => n))), signal));
      } catch (e) {
        if (signal.aborted) break;
        results = groups.map(() => e);
      }
      groups.forEach((group, i) => group.forEach((want) => {
        asked.delete(want.key);
        if (results[i] instanceof Error) return fail(want, results[i]);
        failures.delete(want.key);
        want.levels.push({ ...results[i].find(({ n }) => n === want.n), used: performance.now() });
        want.levels.sort((a, b) => b.n - a.n);
        regrown = true;
      }));
      if (regrown) wake();
    }
    loading = null;
  }

  function pickLevels() {
    const now = performance.now();
    for (const level of needed) level.used = now;
    needed.clear();
    for (const rock of tumblers) {
      rock.level = rock.levels[0];
      for (const level of rock.levels) if (level.n >= rock.d) rock.level = level;
      if (rock.level.n > KEPT) needed.add(rock.level);
      for (const d of [rock.d, rock.d * AHEAD]) {
        let n = KEPT;
        while (n < d && n < rock.cell) n *= 2;
        const level = rock.levels.find((level) => level.n === n);
        if (!level) ask(rock, n);
        else if (n > KEPT) needed.add(level);
      }
    }
    planPrune();
  }

  const needed = new Set();
  let pruning = 0;
  function planPrune() {
    if (pruning || signal.aborted) return;
    let first = Infinity;
    for (const levels of Object.values(sheets).flat()) for (const level of levels) if (level.n > KEPT && !needed.has(level)) first = Math.min(first, level.used);
    if (first < Infinity) pruning = setTimeout(prune, Math.max(0, first + HOLD_MS - performance.now()) + 50);
  }
  function prune() {
    pruning = 0;
    const old = performance.now() - HOLD_MS;
    for (const levels of Object.values(sheets).flat()) {
      for (let i = levels.length - 1; i >= 0; i--) if (levels[i].n > KEPT && !needed.has(levels[i]) && levels[i].used <= old) levels.splice(i, 1);
    }
    planPrune();
  }
  signal.addEventListener('abort', () => clearTimeout(pruning), { once: true });

  function layOut(k, g, ox, oy) {
    /* Offscreen rocks must not hold a pruned level in memory */
    for (const rock of tumblers) rock.level = null;
    painted = [];
    tumblers = [];
    buckets = null;
    for (const rock of rocks) {
      const size = rock.size * g, x = rock.x * g - ox, y = rock.z * g - oy;
      /* A rock smaller than an art px fades by its area */
      const dot = size < 2.5 ? Math.min(255, Math.round(size * size * 0.55 * 255)) : 0;
      if (size < 2.5 && !dot) continue;
      const d = dot ? 1 : Math.round(size), x0 = dot ? Math.floor(x) : Math.round(x - d / 2), y0 = dot ? Math.floor(y) : Math.round(y - d / 2);
      if (x0 >= w || y0 >= h || x0 + d <= 0 || y0 + d <= 0) continue;
      rock.dot = dot;
      rock.d = d;
      rock.x0 = x0;
      rock.y0 = y0;
      rock.near = null;
      painted.push(rock);
      if (dot) continue;
      tumblers.push(rock);
    }
    pickLevels();
  }

  function clear(x0, y0, x1, y1) {
    for (let y = y0; y < y1; y++) px.fill(0, y * w + x0, y * w + x1);
  }

  function slide(dx, dy) {
    const by = dy * w + dx;
    if (by > 0) px.copyWithin(0, by);
    else px.copyWithin(-by, 0, px.length + by);
    for (const [x0, y0, x1, y1] of [[0, dy > 0 ? h - dy : 0, w, dy > 0 ? h : -dy], [dx > 0 ? w - dx : 0, 0, dx > 0 ? w : -dx, h]]) {
      if (x1 <= x0 || y1 <= y0) continue;
      clear(x0, y0, x1, y1);
      for (const rock of painted) if (rock.x0 < x1 && rock.y0 < y1 && rock.x0 + rock.d > x0 && rock.y0 + rock.d > y0) paint(rock, x0, y0, x1, y1);
    }
  }

  /* redo: the canvas still shows the last frame, so its box uploads too */
  function repaint({ k, g, ox, oy, fresh, redo }, mark) {
    const last = fresh ? null : box, dx = ox - atX, dy = oy - atY, slides = last && !redo && k === atK && Math.abs(dx) < w / 2 && Math.abs(dy) < h / 2;
    if (fresh) px.fill(0);
    else if (last && !slides) px.fill(0, last[1] * w, last[3] * w);
    layOut(k, g, ox, oy);
    if (slides) slide(dx, dy);
    atK = k;
    atX = ox;
    atY = oy;
    let x0 = w, y0 = h, x1 = 0, y1 = 0;
    for (const rock of painted) {
      if (!slides) {
        if (!rock.dot) rock.frame = frameOf(rock);
        paint(rock, 0, 0, w, h);
      }
      x0 = Math.min(x0, rock.x0);
      y0 = Math.min(y0, rock.y0);
      x1 = Math.max(x1, rock.x0 + rock.d);
      y1 = Math.max(y1, rock.y0 + rock.d);
    }
    box = painted.length ? [Math.max(0, x0), Math.max(0, y0), Math.min(w, x1), Math.min(h, y1)] : null;
    if (last && box) mark(Math.min(last[0], box[0]), Math.min(last[1], box[1]), Math.max(last[2], box[2]), Math.max(last[3], box[3]));
    else if (last || box) mark(...(last || box));
  }

  function turnRocks(take, mark) {
    const turned = [];
    for (const rock of tumblers) {
      const frame = frameOf(rock);
      if (frame === rock.frame) continue;
      rock.frame = frame;
      turned.push(rock);
    }
    if (turned.length) px = take();
    for (const rock of turned) {
      const x0 = Math.max(0, rock.x0), y0 = Math.max(0, rock.y0), x1 = Math.min(w, rock.x0 + rock.d), y1 = Math.min(h, rock.y0 + rock.d);
      clear(x0, y0, x1, y1);
      rock.near ??= neighborsOf(rock);
      for (const near of rock.near) paint(near, x0, y0, x1, y1);
      mark(x0, y0, x1, y1);
    }
  }

  /* g is art px per map unit, fresh means a blank buffer and canvas, take() returns the buffer, and mark(x0, y0, x1, y1) reports a change */
  function draw(view, take, mark) {
    const { k, time } = view;
    const step = time - lastTime;
    lastTime = time;
    /* The clock jumps on T=0, and after a while in the 3D view */
    if (step < 0 || step > 0.25) tumble = 0;
    else tumble += Math.min(step, 0.1) * smoothstep(TUMBLE_FROM, TUMBLE_FULL, k);
    ({ w, h } = view);
    if (view.fresh || view.moved || view.redo || regrown) {
      px = take();
      repaint({ ...view, redo: view.redo || regrown }, mark);
      regrown = false;
    }
    turnRocks(take, mark);
  }

  return {
    draw,
    /* Resolves when the rocks in view have the halvings they need */
    async settle({ k, g, w: vw, h: vh, ox, oy }) {
      w = vw;
      h = vh;
      layOut(k, g, ox, oy);
      while (loading) await loading;
    },
    rest() {
      px = null;
      visit++;
    }
  };
}
