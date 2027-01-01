import { SPRITES } from './map2d-station-art.js';

/* Art px */
const COLS = 25, ROWS = 31, RING = 17;
const KINDS = Object.keys(SPRITES);
const INK = '#0d0b1c';

const BY_ID = {
  'inebrax-station': 'inebrax', 'the-saloon': 'saloon', 'homi-eaomi-station-1': 'homiEaomi', 'channel-carnage': 'carnage', 'zexatron-phive': 'zexatron',
  'wodden-station-2': 'wodden', elysium: 'elysium', 'gas-n-gripe-premium': 'premium', 'gas-n-gripe-world': 'world',
  'gantropic-station-2': 'depot', 'caronia-station-1': 'palmDome', 'cowards-crossing': 'ratKing', commecha: 'commecha',
  'caronia-station-2': 'fortress', 'rho-bees-station-1': 'fortress', 'alfpas-station-1': 'fortress', 'alfpas-station-2': 'fortress', 'xen-draco': 'fortress'
};

/* TICK in map seconds */
const STATES = 4, TICK = 0.8;

const UNOWNED = '#a6a6a6';
/* '@' is the owner's color, '@+' is lighter, and '@-' is darker */
const SHARED = new Set(KINDS.filter((kind) => Object.values(SPRITES[kind].palette).flat().some((color) => color?.[0] === '@')));
const rowKey = (kind, owner) => SHARED.has(kind) ? kind + (owner ?? UNOWNED) : kind;

/* CSS px per map unit: stations, then everything else */
const OPENS = [4, 6.4], WHOLE = [7, 9];
const PICKED_ZOOM = 2, PICKED_SIZE = 2;
const GAP = 4; // CSS px
const FADE_MS = 500;

const ease = (v) => { const t = Math.max(0, Math.min(1, v)); return t * t * (3 - 2 * t); };
/* Device px per art px at rest: whole, or sprites blur */
const artStep = (dpr) => Math.max(1, Math.round(2 * dpr));

/* A column per light state, a row per kind and owner color. A color pair holds each for two states, and null is clear. */
async function buildAtlas(owners) {
  const rows = KINDS.flatMap((kind) => SHARED.has(kind) ? [...new Set([UNOWNED, ...owners])].map((owner) => [kind, owner]) : [[kind, UNOWNED]]);
  const w = COLS * STATES, h = ROWS * rows.length;
  const px = new Uint32Array(w * h);
  rows.forEach(([kind, owner], row) => {
    const rgba = (value) => {
      if (!value) return 0;
      const n = parseInt((value[0] === '@' ? owner : value).slice(1), 16), to = value[1] === '+' ? 255 : 0, by = value[0] === '@' && value[1] ? 0.45 : 0;
      const [r, g, b] = [n >> 16, n >> 8 & 255, n & 255].map((c) => Math.round(c + (to - c) * by));
      return (255 << 24 | b << 16 | g << 8 | r) >>> 0;
    };
    const { palette, grid } = SPRITES[kind];
    grid.trim().split('\n').forEach((line, y) => [...line].forEach((ch, x) => {
      if (ch === '.') return;
      const color = palette[ch];
      for (let state = 0; state < STATES; state++) px[(row * ROWS + y) * w + state * COLS + x] = rgba(!Array.isArray(color) ? color : color.length === STATES ? color[state] : color[state >> 1]);
    }));
  });
  const bitmap = await createImageBitmap(new ImageData(new Uint8ClampedArray(px.buffer), w, h));
  const at = new Map(rows.map(([kind, owner], row) => [rowKey(kind, owner), row]));
  return { bitmap, row: (kind, owner) => at.get(rowKey(kind, owner)) ?? at.get(rowKey(kind)) };
}

function circle(ctx, x, y, r) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
}

let blownUp = null;
/* At the next whole size, which shrinks smoothly to one in between */
function enlarge(source, step) {
  blownUp ??= document.createElement('canvas').getContext('2d');
  /* Setting the size also clears it */
  blownUp.canvas.width = COLS * step;
  blownUp.canvas.height = ROWS * step;
  blownUp.imageSmoothingEnabled = false;
  blownUp.drawImage(...source, 0, 0, COLS * step, ROWS * step);
  return [blownUp.canvas, 0, 0, COLS * step, ROWS * step];
}

/* x, y, and ring in CSS px; step in device px per art px; odd is 1 when the sprite's middle sits at a px center, 0 at a corner */
function drawSprite(ctx, { atlas, kind, state, owner, x, y, dpr, color, ring, ringAlpha, open, step, odd, penX, penY }) {
  const alpha = ctx.globalAlpha;
  const snap = (v) => Math.round(v) * (1 - odd) + (Math.floor(v) + 0.5) * odd;
  const cx = snap(x * dpr) - penX, cy = snap(y * dpr) - penY, r = ring * dpr;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.imageSmoothingEnabled = false;
  if (open < 1) {
    ctx.globalAlpha = alpha * (1 - open);
    ctx.fillStyle = color;
    circle(ctx, cx, cy, r);
    ctx.fill();
  }
  ctx.globalAlpha = alpha * open * 0.88;
  ctx.fillStyle = INK;
  circle(ctx, cx, cy, r + 2 * dpr);
  ctx.fill();
  ctx.globalAlpha = alpha * ringAlpha;
  ctx.strokeStyle = color;
  ctx.lineWidth = 2 * dpr;
  circle(ctx, cx, cy, r);
  ctx.stroke();
  if (r < RING * step - 0.01) ctx.clip();
  ctx.globalAlpha = alpha * open;
  let source = [atlas.bitmap, state * COLS, atlas.row(kind, owner) * ROWS, COLS, ROWS];
  if (!Number.isInteger(step)) {
    source = enlarge(source, Math.ceil(step));
    ctx.imageSmoothingEnabled = true;
  }
  ctx.drawImage(...source, cx - COLS / 2 * step, cy - ROWS / 2 * step, COLS * step, ROWS * step);
  ctx.restore();
}

/* info is map2d.js's bodyInfo(), whose boost runs from 1 to 2.5 */
export async function createMapStations({ systems, wake }) {
  const ownerColors = () => [...new Set(Object.values(systems.getData().factions).map(({ color }) => color))];
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  let owners = ownerColors().join(), atlas = await buildAtlas(owners.split(','));
  let since = 0, arrived = 0;
  still.addEventListener('change', wake);

  const kindFor = (info) => info.sprite ??= info.portrait ? '' : BY_ID[info.id] ?? (info.tier === 'gng' ? 'gng' : info.type === 'station' ? 'ringPort' : '');
  const picked = ({ boost = 1 }) => (boost - 1) / 1.5;
  const larger = (info) => 1 + picked(info) * (PICKED_SIZE - 1);
  function grown(info, k) {
    const i = info.tier === 'station' ? 0 : 1, near = k * (1 + picked(info) * (PICKED_ZOOM - 1));
    return ease((near - OPENS[i]) / (WHOLE[i] - OPENS[i])) * arrived;
  }
  /* CSS px; 0 without a sprite */
  function radius(info, k) {
    const dpr = window.devicePixelRatio || 1;
    return kindFor(info) ? RING * artStep(dpr) / dpr * larger(info) * grown(info, k) : 0;
  }

  /* Where each moved station really is; lined draws a line to it */
  const homes = new Map();
  const moveTo = (p, id, x, z, lined) => {
    homes.set(id, { x: p.x, z: p.z, lined });
    p.x = x;
    p.z = z;
  };

  return {
    radius,
    homeOf: (id) => homes.get(id),

    open: (info, k) => kindFor(info) ? Math.max(0, Math.min(1, (grown(info, k) - 0.2) / 0.35)) : 0,

    /* The first call starts the fade */
    arrive() {
      const now = performance.now();
      since ||= now;
      return arrived = still.matches ? 1 : Math.min(1, (now - since) / FADE_MS);
    },

    /* Moves sprites off the bodies they orbit, in positions. Too close to swing around, one waits on the side away from the star. */
    place(positions, k, infoOf, dotOf) {
      homes.clear();
      positions.forEach((p, id) => {
        const info = infoOf(id), reach = info && radius(info, k);
        if (!reach) return;
        const { parentId, rootId } = systems.getBodyMeta(id) ?? {}, host = positions.get(parentId), root = positions.get(rootId);
        if (!host || !root) return;
        const hostInfo = infoOf(parentId), need = (reach + (hostInfo ? dotOf(hostInfo) : 0) + GAP) / k;
        const { parentId: planetId, orbital } = systems.getBodyMeta(parentId) ?? {}, planet = planetId !== rootId && positions.get(planetId);
        if (planet) {
          /* Moons lap in seconds, so the sprite parks outside the moon's whole path */
          const ax = planet.x - root.x, az = planet.z - root.z, away = Math.hypot(ax, az) || 1, far = orbital.a * (1 + orbital.e) + need;
          moveTo(p, id, planet.x + ax / away * far, planet.z + az / away * far, true);
          return;
        }
        const dx = p.x - host.x, dz = p.z - host.z, real = Math.hypot(dx, dz) || 1e-6;
        if (real >= need) return;
        const ax = host.x - root.x, az = host.z - root.z, away = Math.hypot(ax, az), t = away ? ease(real / need) : 1;
        let x = dx / real * t + (away && ax / away) * (1 - t), z = dz / real * t + (away && az / away) * (1 - t), n = Math.hypot(x, z);
        /* Opposite headings cancel out, as does a host with no star */
        if (n < 1e-6) { x = dz / real; z = -dx / real; n = Math.hypot(x, z); }
        if (!n) { x = n = 1; }
        moveTo(p, id, host.x + x / n * need, host.z + z / n * need, false);
      });
    },

    tick: (time) => still.matches ? 0 : Math.floor(time / TICK) % STATES,

    /* x, y, and r in CSS px; p in map units; penX and penY in device px; plain hides the faction ring as it nears 1 */
    draw(ctx, info, { p, x, y, r, k, dpr, plain, open, time, penX, penY }) {
      const home = homes.get(info.id);
      if (home?.lined) {
        const tx = (home.x - p.x) * k, ty = (home.z - p.z) * k, long = Math.hypot(tx, ty);
        if (long > r) {
          ctx.save();
          ctx.globalAlpha *= open * 0.7;
          ctx.strokeStyle = ctx.fillStyle = info.fill;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(x + tx * r / long, y + ty * r / long);
          ctx.lineTo(x + tx, y + ty);
          ctx.stroke();
          circle(ctx, x + tx, y + ty, 2.5);
          ctx.fill();
          ctx.restore();
        }
      }
      const { bodies, factions } = systems.getData();
      const whole = artStep(dpr), size = whole * larger(info), step = Math.abs(size - Math.round(size)) < 0.001 ? Math.round(size) : size;
      drawSprite(ctx, {
        atlas, kind: kindFor(info), owner: factions[bodies[info.id]?.factionId]?.color, x, y, dpr, open, color: info.fill, ring: r, ringAlpha: 1 - plain,
        state: this.tick(time), step, odd: whole % 2 * (2 - size / whole), penX, penY
      });
    },

    /* An edit can bring colors the atlas has no row for */
    async refresh() {
      const next = ownerColors().join();
      if (next === owners) return;
      owners = next;
      const fresh = await buildAtlas(next.split(','));
      if (next !== owners) {
        fresh.bitmap.close();
        return;
      }
      atlas.bitmap.close();
      atlas = fresh;
      wake();
    }
  };
}
