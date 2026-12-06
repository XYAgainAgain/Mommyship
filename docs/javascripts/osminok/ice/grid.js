/* Height of a transformed PlaneGeometry exactly as drawn: the triangle under (x, z), read from the
   finished position and index buffers, so placements sit on the mesh and not on the function it samples */
export function gridSampler(geo, segX, segZ) {
  const pos = geo.getAttribute('position').array;
  const x0 = pos[0];
  const dx = pos[3] - x0;
  const z0 = pos[2];
  const dz = pos[(segX + 1) * 3 + 2] - z0;
  return cellSampler(geo, segX, (x) => Math.floor((x - x0) / dx), segZ, (z) => Math.floor((z - z0) / dz));
}

/* Barycentric height in the cell a pair of index functions picks; cells hold PlaneGeometry's two-triangle order */
export function cellSampler(geo, segX, cellX, segZ, cellZ) {
  const pos = geo.getAttribute('position').array;
  const index = geo.index.array;
  return (x, z) => {
    const ix = Math.min(segX - 1, Math.max(0, cellX(x)));
    const iy = Math.min(segZ - 1, Math.max(0, cellZ(z)));
    const base = (iy * segX + ix) * 6;
    let best = 0;
    let bestInside = -Infinity;
    for (let t = 0; t < 6; t += 3) {
      const a = index[base + t] * 3;
      const b = index[base + t + 1] * 3;
      const c = index[base + t + 2] * 3;
      const det = (pos[b + 2] - pos[c + 2]) * (pos[a] - pos[c]) + (pos[c] - pos[b]) * (pos[a + 2] - pos[c + 2]);
      const l1 = ((pos[b + 2] - pos[c + 2]) * (x - pos[c]) + (pos[c] - pos[b]) * (z - pos[c + 2])) / det;
      const l2 = ((pos[c + 2] - pos[a + 2]) * (x - pos[c]) + (pos[a] - pos[c]) * (z - pos[c + 2])) / det;
      const l3 = 1 - l1 - l2;
      const inside = Math.min(l1, l2, l3);
      if (inside > bestInside) {
        bestInside = inside;
        best = l1 * pos[a + 1] + l2 * pos[b + 1] + l3 * pos[c + 1];
      }
    }
    return best;
  };
}
