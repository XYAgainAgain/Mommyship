function fade(t) { return t * t * t * (t * (t * 6 - 15) + 10); }
function lerp(a, b, t) { return a + t * (b - a); }

function grad3d(hash, x, y, z) {
  const h = hash & 15;
  const u = h < 8 ? x : y;
  const v = h < 4 ? y : (h === 12 || h === 14 ? x : z);
  return ((h & 1) ? -u : u) + ((h & 2) ? -v : v);
}

export function buildPermutationTable(rng) {
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p[i] = i;
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rng.next() * (i + 1));
    [p[i], p[j]] = [p[j], p[i]];
  }
  const perm = new Uint8Array(512);
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
  return perm;
}

function latticeIndex(value, period) {
  const index = Math.floor(value);
  return period === 256 ? index & 255 : ((index % period) + period) % period;
}

export function perlin3d(x, y, z, perm, period = 256) {
  const X = latticeIndex(x, period);
  const Y = latticeIndex(y, period);
  const Z = latticeIndex(z, period);
  const nextX = X + 1 === period ? 0 : X + 1;
  const nextY = Y + 1 === period ? 0 : Y + 1;
  const nextZ = Z + 1 === period ? 0 : Z + 1;
  const xf = x - Math.floor(x);
  const yf = y - Math.floor(y);
  const zf = z - Math.floor(z);
  const u = fade(xf), v = fade(yf), w = fade(zf);

  const AA = perm[perm[X] + Y];
  const AB = perm[perm[X] + nextY];
  const BA = perm[perm[nextX] + Y];
  const BB = perm[perm[nextX] + nextY];

  return lerp(
    lerp(
      lerp(grad3d(perm[AA + Z], xf,     yf,     zf),
           grad3d(perm[BA + Z], xf - 1, yf,     zf), u),
      lerp(grad3d(perm[AB + Z], xf,     yf - 1, zf),
           grad3d(perm[BB + Z], xf - 1, yf - 1, zf), u), v),
    lerp(
      lerp(grad3d(perm[AA + nextZ], xf,     yf,     zf - 1),
           grad3d(perm[BA + nextZ], xf - 1, yf,     zf - 1), u),
      lerp(grad3d(perm[AB + nextZ], xf,     yf - 1, zf - 1),
           grad3d(perm[BB + nextZ], xf - 1, yf - 1, zf - 1), u), v), w);
}
