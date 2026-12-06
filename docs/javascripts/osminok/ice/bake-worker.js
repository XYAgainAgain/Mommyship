import { bakeRows, bakeStamps, bakeFinish, ROW_PLANES } from './bake-core.js';

// One job per worker: a band of rows, or the finisher, which stamps while the bands bake and then assembles them
let finish = null;

self.onmessage = ({ data }) => {
  if (data.job === 'rows') {
    const planes = bakeRows(data.params, data.y0, data.y1);
    self.postMessage({ y0: data.y0, planes }, Object.values(planes).map((a) => a.buffer));
  } else if (data.job === 'finish') {
    const { params, bands } = data;
    const { size } = params;
    const full = Object.fromEntries(ROW_PLANES.map((k) => [k, new Float32Array(size * size)]));
    const stamps = bakeStamps(params);
    let left = bands;
    finish = (band) => {
      for (const k of ROW_PLANES) full[k].set(band.planes[k], band.y0 * size);
      if (--left > 0) return;
      const layers = bakeFinish(params, full, stamps);
      self.postMessage(layers, Object.values(layers).map((a) => a.buffer));
    };
  } else {
    finish(data);
  }
};
