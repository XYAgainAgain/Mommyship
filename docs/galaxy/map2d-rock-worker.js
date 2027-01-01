import { mapBelt } from './rock-belt.js';
import { SHADES } from './map2d-rocks.js';
import { loadPicture } from './load-picture.js';

const COLUMNS = 10, CUTOFF = 0.35;

/* Square roots, because most of a rock is in shadow; 0.75 is the brightest light on a sheet */
const stepOf = (light, steps) => 1 + Math.min(steps - 1, Math.floor(Math.sqrt(light / 0.75) * steps));

/* sizes are halvings of cell. One byte per texel: 0 is clear, the rest are shades, or 255 fine steps when smooth. */
async function unpack({ url, cell, frames, smooth, sizes }) {
  const bmp = await loadPicture(url);
  const c = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d', { willReadFrequently: true });
  c.drawImage(bmp, 0, 0);
  bmp.close();
  /* One read: Firefox copies the whole canvas for every getImageData */
  const { data, width } = c.getImageData(0, 0, c.canvas.width, c.canvas.height);
  const levels = [], steps = smooth ? 255 : SHADES;
  for (let n = cell; n >= Math.min(...sizes); n /= 2) levels.push({ n, texels: sizes.includes(n) && new Uint8Array(frames * n * n), light: new Float32Array(n * n), cover: new Float32Array(n * n) });
  for (let f = 0; f < frames; f++) {
    const { light, cover } = levels[0], first = Math.floor(f / COLUMNS) * cell * width + f % COLUMNS * cell;
    for (let i = 0; i < light.length; i++) {
      const at = (first + Math.floor(i / cell) * width + i % cell) * 4;
      const solid = data[at + 3] / 255 >= CUTOFF;
      cover[i] = solid ? 1 : 0;
      light[i] = !solid ? 0 : smooth ? (data[at] / 255) ** 2 * 0.75 : (data[at] * 0.299 + data[at + 1] * 0.587 + data[at + 2] * 0.114) / 255;
    }
    levels.forEach(({ n, texels, light, cover }, i) => {
      for (let t = 0, to = f * n * n; texels && t < light.length; t++, to++) if (cover[t] >= 0.5) texels[to] = stepOf(light[t] / cover[t], steps);
      const next = levels[i + 1];
      if (!next) return;
      for (let y = 0, to = 0; y < next.n; y++) for (let x = 0; x < next.n; x++, to++) {
        const a = y * 2 * n + x * 2, b = a + n;
        next.light[to] = (light[a] + light[a + 1] + light[b] + light[b + 1]) / 4;
        next.cover[to] = (cover[a] + cover[a + 1] + cover[b] + cover[b + 1]) / 4;
      }
    });
  }
  return levels.filter(({ texels }) => texels).map(({ n, texels }) => ({ n, texels }));
}

self.onmessage = async ({ data: { data, sheets } }) => {
  try {
    if (data) self.postMessage({ belt: Object.fromEntries(Object.entries(mapBelt(data)).map(([kind, { offsetScale, animParams, archetypeIdx, count }]) => [kind, { offsetScale, animParams, archetypeIdx, count }])) });
  } catch (e) {
    self.postMessage({ error: e.message || String(e) });
    return;
  }
  for (const sheet of sheets) {
    try {
      const levels = await unpack(sheet);
      self.postMessage({ levels }, levels.map(({ texels }) => texels.buffer));
    } catch (e) {
      self.postMessage({ failed: e.message || String(e) });
    }
  }
};
