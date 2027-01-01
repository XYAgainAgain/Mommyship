/* One canvas for rocks and ships, so a frame uploads once */
import { loadPicture } from './load-picture.js';

/* CSS px per art px */
const ART = 2;
const FADE_MS = 500;
/* CSS px per map unit below which no ship shows and no rock tumbles */
const STILL_BELOW = 7.5;
/* Share of the view painted past each edge below STILL_BELOW, so most pans only slide the canvas */
const MARGIN = 0.25;

async function pixelsOf(url) {
  const bmp = await loadPicture(url), n = bmp.width;
  const c = Object.assign(document.createElement('canvas'), { width: n, height: n }).getContext('2d', { willReadFrequently: true });
  c.drawImage(bmp, 0, 0);
  bmp.close();
  return { data: c.getImageData(0, 0, n, n).data, n };
}

export function createMapPixels({ canvas, systems, wake }) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const still = matchMedia('(prefers-reduced-motion: reduce)');

  let lightLoad = null;
  function loadLight(signal) {
    signal.throwIfAborted();
    const mine = lightLoad ??= pixelsOf(new URL('./textures/galaxy-light.webp', import.meta.url));
    mine.catch(() => { if (lightLoad === mine) lightLoad = null; });
    return mine;
  }
  const rocks = { name: 'rocks', made: null, since: 0, busy: false, warned: false, async load(signal) {
    const { loadRocks, createMapRocks } = await import('./map2d-rocks.js');
    /* First, so a light map that fails never leaves a worker running */
    const light = await loadLight(signal);
    const made = createMapRocks({ ...await loadRocks(systems.getData(), signal), light, wake, signal });
    if (view) await made.settle(frameOf(view));
    return made;
  } };
  const ships = { name: 'ships', made: null, since: 0, busy: false, warned: false, async load(signal) {
    const { createMapShips } = await import('./map2d-ships.js');
    const light = await loadLight(signal);
    signal.throwIfAborted();
    return createMapShips({ systems, light });
  } };
  let open = false;
  let life = null;
  /* The last draw()'s, so a layer can settle on it before it shows */
  let view = null;

  async function bring(layer) {
    if (layer.made || layer.busy) return;
    layer.busy = true;
    const { signal } = life;
    try {
      const made = await layer.load(signal);
      if (!signal.aborted) Object.assign(layer, { made, since: 0 });
    } catch (e) {
      if (!layer.warned && !signal.aborted) {
        console.warn('[map2d] ' + layer.name + ':', e);
        layer.warned = true;
      }
    }
    layer.busy = false;
    /* The map can open again before an aborted load ends */
    if (signal.aborted && open) bring(layer);
    wake();
  }

  function arrival(layer) {
    if (!layer.made) return 0;
    const now = performance.now();
    layer.since ||= now;
    return still.matches ? 1 : Math.min(1, (now - layer.since) / FADE_MS);
  }

  /* RGBA px, little-endian. Ships blend with each other in shipPx before they go over the rocks in px. */
  let image = null, px = null, shipPx = null, underPx = null;
  /* Where the ships on px are, as x0, y0, x1, y1 runs; underPx holds the rocks there */
  let stamped = [], lifted = false, rocksFading = false;
  let w = 0, h = 0, ox = 0, oy = 0, lastK = 0, tf = '';
  let x0 = 0, y0 = 0, x1 = 0, y1 = 0;
  function mark(bx0, by0, bx1, by1) {
    x0 = Math.min(x0, bx0);
    y0 = Math.min(y0, by0);
    x1 = Math.max(x1, bx1);
    y1 = Math.max(y1, by1);
  }

  function eachStamped(visit) {
    for (let i = 0; i < stamped.length; i += 4) {
      for (let y = stamped[i + 1]; y < stamped[i + 3]; y++) visit(y * w + stamped[i], y * w + stamped[i + 2]);
    }
  }

  /* Takes the ships off px */
  function lift() {
    if (!lifted) eachStamped((at, end) => { for (; at < end; at++) px[at] = underPx[at]; });
    lifted = true;
    return px;
  }

  function stamp() {
    /* All of them first, because boxes overlap */
    eachStamped((at, end) => { for (; at < end; at++) underPx[at] = px[at]; });
    eachStamped((at, end) => {
      for (; at < end; at++) {
        const ship = shipPx[at], rock = underPx[at];
        if (ship) px[at] = ship >>> 24 === 255 || !(rock >>> 24) ? ship : over(ship, rock);
      }
    });
  }

  function over(ship, rock) {
    const a = ship >>> 24, b = (rock >>> 24) * (255 - a) / 255, all = a + b;
    const mix = (shift) => Math.round(((ship >>> shift & 255) * a + (rock >>> shift & 255) * b) / all);
    return Math.round(all) << 24 | mix(16) << 16 | mix(8) << 8 | mix(0);
  }

  /* Pinned to the world, so a pan slides the canvas and nothing on it shimmers */
  function frameOf({ cx, cz, k, viewW, viewH }) {
    const g = k / ART, left = (cx - viewW / 2 / k) * g, top = (cz - viewH / 2 / k) * g;
    return { k, g, left, top, w: Math.ceil(viewW / ART) + 1, h: Math.ceil(viewH / ART) + 1, ox: Math.floor(left), oy: Math.floor(top) };
  }

  return {
    open() {
      open = true;
      life ??= new AbortController();
      bring(rocks);
      bring(ships);
    },

    close() {
      open = false;
      canvas.width = canvas.height = w = h = 0;
      image = px = shipPx = underPx = null;
      stamped = [];
      rocks.made?.rest();
      ships.made?.rest();
    },

    release() {
      life?.abort();
      life = null;
      rocks.made = ships.made = lightLoad = view = null;
    },

    ready: () => !!rocks.made && !!ships.made,

    /* True while a layer fades in */
    draw(next) {
      view = next;
      if (!open || !(rocks.made || ships.made)) return false;
      const { k, g, left, top, w: vw, h: vh, ox: vx, oy: vy } = frameOf(view), far = k < STILL_BELOW;
      let nw = vw, nh = vh, nx = vx, ny = vy;
      if (far && k === lastK) {
        const covers = ox <= vx && oy <= vy && ox + w >= vx + vw && oy + h >= vy + vh;
        const mx = Math.ceil(vw * MARGIN), my = Math.ceil(vh * MARGIN);
        [nw, nh, nx, ny] = covers ? [w, h, ox, oy] : [vw + mx * 2, vh + my * 2, vx - mx, vy - my];
      }
      const to = `translate(${((nx - left) * ART).toFixed(2)}px, ${((ny - top) * ART).toFixed(2)}px)`;
      if (tf !== to) canvas.style.transform = tf = to;
      const fresh = w !== nw || h !== nh, moved = fresh || nx !== ox || ny !== oy || k !== lastK;
      if (fresh) {
        canvas.width = w = nw;
        canvas.height = h = nh;
        canvas.style.width = w * ART + 'px';
        canvas.style.height = h * ART + 'px';
        image = ctx.createImageData(w, h);
        px = new Uint32Array(image.data.buffer);
        shipPx = underPx = null;
        stamped = [];
      }
      ox = nx;
      oy = ny;
      lastK = k;
      x0 = w; y0 = h; x1 = 0; y1 = 0;
      lifted = false;
      const unseen = rocks.made && !rocks.since, rocksIn = arrival(rocks), shipsIn = arrival(ships), arriving = rocksIn < 1 && !!rocks.made;
      const frame = { ...view, w, h, g, ox, oy, fresh, moved };
      let boxes = stamped;
      if (ships.made && (!far || stamped.length)) {
        shipPx ??= new Uint32Array(w * h);
        underPx ??= new Uint32Array(w * h);
        boxes = ships.made.draw(frame, shipsIn, shipPx, mark);
      }
      if (boxes !== stamped) lift();
      /* A fade scales the px it painted, so each of its frames, and the one after, starts over */
      rocks.made?.draw({ ...frame, redo: unseen || arriving || rocksFading }, lift, mark);
      rocksFading = arriving;
      if (arriving) for (let i = 0; i < px.length; i++) px[i] = Math.round((px[i] >>> 24) * rocksIn) << 24 | px[i] & 0xffffff;
      if (lifted) {
        stamped = boxes;
        stamp();
      }
      if (x1 > x0) ctx.putImageData(image, 0, 0, x0, y0, x1 - x0, y1 - y0);
      return arriving || !!ships.made && shipsIn < 1;
    }
  };
}
