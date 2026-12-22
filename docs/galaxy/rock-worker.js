/* Module worker and main-thread fallback for building batches of 3D asteroid meshes. */

import { buildRock } from './rock-mesh.js';

export function buildBatch(jobs) {
  return jobs.map((job) => buildRock(job.spec, { grid: job.grid ?? 32, withShadow: Boolean(job.withShadow) }));
}

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  self.onmessage = (event) => {
    const { id, jobs } = event.data;
    const rocks = buildBatch(jobs);
    const transfers = [];
    for (const rock of rocks) {
      transfers.push(rock.positions.buffer, rock.surface.buffer, rock.index.buffer);
      if (rock.shadow) transfers.push(rock.shadow.buffer);
    }
    self.postMessage({ id, rocks }, transfers);
  };
}
