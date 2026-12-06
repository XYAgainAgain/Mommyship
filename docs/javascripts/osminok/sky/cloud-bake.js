/* Tiling RGBA8 volume for the cloud march, with no three import so node can time it. r: billows (Perlin fbm
   carved by Worley), g: Worley fbm for erosion and mammatus, b and a: smooth noise for the domain warp and gaps. */
export function bakeCloudVolume(size, seed = 7) {
  let s = seed >>> 0 || 1;
  const rng = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const perlinOf = (P) => {
    const g = new Float32Array(P * P * P * 3);
    for (let i = 0; i < P * P * P; i++) {
      const z = rng() * 2 - 1, a = rng() * Math.PI * 2, r = Math.sqrt(1 - z * z);
      g.set([r * Math.cos(a), r * Math.sin(a), z], i * 3);
    }
    return (x, y, z) => {
      const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
      const fx = x - ix, fy = y - iy, fz = z - iz;
      const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10), uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10), uz = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
      let out = 0;
      for (let c = 0; c < 8; c++) {
        const dx = c & 1, dy = (c >> 1) & 1, dz = c >> 2;
        const gi = ((((iz + dz) % P) * P + ((iy + dy) % P)) * P + ((ix + dx) % P)) * 3;
        const d = g[gi] * (fx - dx) + g[gi + 1] * (fy - dy) + g[gi + 2] * (fz - dz);
        out += d * (dx ? ux : 1 - ux) * (dy ? uy : 1 - uy) * (dz ? uz : 1 - uz);
      }
      return out;
    };
  };
  const worleyOf = (P) => {
    const pts = new Float32Array(P * P * P * 3);
    for (let i = 0; i < pts.length; i++) pts[i] = rng();
    return (x, y, z) => {
      const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
      let d2 = 9;
      for (let k = -1; k <= 1; k++) {
        const cz = (iz + k + P) % P;
        for (let j = -1; j <= 1; j++) {
          const cy = (iy + j + P) % P;
          for (let i = -1; i <= 1; i++) {
            const c = ((cz * P + cy) * P + ((ix + i + P) % P)) * 3;
            const dx = ix + i + pts[c] - x, dy = iy + j + pts[c + 1] - y, dz = iz + k + pts[c + 2] - z;
            const d = dx * dx + dy * dy + dz * dz;
            if (d < d2) d2 = d;
          }
        }
      }
      return 1 - Math.min(1, Math.sqrt(d2));
    };
  };
  const p4 = perlinOf(4), p8 = perlinOf(8), w4 = worleyOf(4), w8 = worleyOf(8), w16 = worleyOf(16), q2 = perlinOf(2), r3 = perlinOf(3);
  const data = new Uint8Array(size * size * size * 4);
  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
  for (let k = 0, o = 0; k < size; k++) {
    for (let j = 0; j < size; j++) {
      for (let i = 0; i < size; i++, o += 4) {
        const x = i / size, y = j / size, z = k / size;
        const perl = 0.5 + (p4(x * 4, y * 4, z * 4) * 0.7 + p8(x * 8, y * 8, z * 8) * 0.3) * 0.9;
        const c8 = w8(x * 8, y * 8, z * 8);
        const carve = (1 - (w4(x * 4, y * 4, z * 4) * 0.65 + c8 * 0.35)) * 0.55;
        data[o] = 255 * clamp01((perl - carve) / (1 - carve + 1e-3));
        data[o + 1] = 255 * clamp01(c8 * 0.6 + w16(x * 16, y * 16, z * 16) * 0.4);
        data[o + 2] = 255 * clamp01(0.5 + q2(x * 2, y * 2, z * 2) * 1.2);
        data[o + 3] = 255 * clamp01(0.5 + r3(x * 3, y * 3, z * 3) * 1.2);
      }
    }
  }
  return data;
}

// Run as a module worker: posts the volume back as a transferable buffer
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  self.onmessage = ({ data: { size, seed } }) => {
    const data = bakeCloudVolume(size, seed);
    self.postMessage(data, [data.buffer]);
  };
}
