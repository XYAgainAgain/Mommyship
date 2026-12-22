/* Module worker and main-thread fallback for building batches of 3D asteroid meshes. */

import { buildRock } from './rock-mesh.js';

export function buildBatch(jobs) {
  return jobs.map(({ spec, ...options }) => buildRock(spec, options));
}

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  self.onmessage = (event) => {
    const { id, jobs } = event.data;
    const rocks = buildBatch(jobs);
    const transfers = [];
    for (const rock of rocks) {
      for (const mesh of rock.mid ? [rock, rock.mid] : [rock]) {
        transfers.push(mesh.positions.buffer, mesh.surface.buffer, mesh.index.buffer);
      }
      if (rock.shadow) transfers.push(rock.shadow.buffer);
    }
    self.postMessage({ id, rocks }, transfers);
  };
}
