import { uniform, vec3, vec4, uv, length, smoothstep, sin, max, step } from 'three/tsl';
import { TAU, uViewM, uAspect, uCamDepth, uTextDist, instancedQuads, slot, billboard, spriteMaterial, instancedMesh } from '../core/index.js';

export const TRENCH_FROM = 12000; // m at the view's center; deeper than this nothing else draws
const MAX_BUBBLES = 64;
const SPAN = 1.6; // s over which one stream's bubbles leave the bottom edge

/* Twice per random gapMin–gapMax s window, a stream of faint bubbles races up out of frame */
export const TRENCH = {
  gapMin: uniform(90), // s
  gapMax: uniform(120), // s
  count: uniform(36),
  rise: uniform(40), // m/s on the text plane, before each bubble's ±25%
  vis: uniform(0.05), // brightness, 0–1 of full white
};

export const TRENCH_KNOBS = {
  title: 'Trench bubbles',
  open: false,
  items: [
    [TRENCH, 'gapMin', 'Window, shortest (s)', 10, 300, 1],
    [TRENCH, 'gapMax', 'Window, longest (s)', 10, 300, 1],
    [TRENCH, 'count', 'Bubbles per stream', 1, MAX_BUBBLES, 1],
    [TRENCH, 'rise', 'Rise speed (m/s)', 5, 120, 1],
    [TRENCH, 'vis', 'Visibility', 0, 0.5, 0.005],
  ],
};

export function createTrench() {
  const t = uniform(0), x = uniform(0);
  // aA = (leave time 0–1 of SPAN, x jitter −1–1, size 0–1, speed 0–1), aB = (wobble phase, 0, 0, 0)
  const geo = instancedQuads(MAX_BUBBLES, ['aA', 'aB'], (rng, row) => {
    row[0] = [rng(), rng() * 2 - 1, rng(), rng()];
    row[1] = [rng(), 0, 0, 0];
  }, 404);
  const a = slot('aA'), b = slot('aB');
  const age = max(t.sub(a.x.mul(SPAN)), 0);
  const born = step(a.x.mul(SPAN), t);
  const center = vec3(
    x.add(a.y.mul(0.5)).add(sin(age.mul(7).add(b.x.mul(TAU))).mul(0.12)),
    uCamDepth.negate().sub(uViewM.mul(0.5)).sub(1).add(age.mul(TRENCH.rise.mul(a.w.mul(0.5).add(0.75)))),
    uTextDist.negate(),
  );
  const p = uv().sub(0.5).mul(2);
  const rr = length(p);
  const ring = smoothstep(0.5, 0.8, rr).mul(smoothstep(0.85, 1, rr).oneMinus()).add(smoothstep(0.6, 0, rr).mul(0.15));
  const mesh = instancedMesh(geo, spriteMaterial(billboard(center, a.z.mul(0.35).add(0.25).mul(born)), vec4(vec3(0.85, 0.92, 1).mul(TRENCH.vis).mul(ring), 1)));
  mesh.name = 'osminok-trench-bubbles';
  mesh.visible = false;

  const st = { clock: 0, end: 0, events: [], planned: false, active: false, life: 0 };
  const plan = (start) => {
    const lo = Math.min(TRENCH.gapMin.value, TRENCH.gapMax.value), hi = Math.max(TRENCH.gapMin.value, TRENCH.gapMax.value);
    const len = lo + Math.random() * (hi - lo);
    st.events = [start + Math.random() * len, start + Math.random() * len].sort((p, q) => p - q);
    st.end = start + len;
    st.planned = true;
  };
  const fire = () => {
    x.value = (Math.random() - 0.5) * 0.8 * uViewM.value * uAspect.value;
    t.value = 0;
    st.life = SPAN + (uViewM.value + 3) / Math.max(TRENCH.rise.value * 0.75, 1);
    geo.instanceCount = Math.max(1, Math.min(MAX_BUBBLES, Math.round(TRENCH.count.value)));
    st.active = true;
    mesh.visible = true;
  };

  return {
    mesh,
    /* `depth` is the view center's in m; the schedule runs only down here and starts afresh on each return */
    update(dt, depth) {
      if (depth < TRENCH_FROM) {
        Object.assign(st, { clock: 0, planned: false, active: false });
        mesh.visible = false;
        return;
      }
      if (!st.planned) plan(0);
      st.clock += dt;
      // A second event that comes due mid-stream waits for the first to clear
      if (!st.active && st.events.length && st.clock >= st.events[0]) {
        st.events.shift();
        fire();
      }
      if (st.active) {
        t.value += dt;
        if (t.value > st.life) { st.active = false; mesh.visible = false; }
      }
      if (st.clock >= st.end) plan(st.end);
    },
    fire,
    debug: () => ({ clock: +st.clock.toFixed(1), next: st.events.map((e) => +e.toFixed(1)), end: +st.end.toFixed(1), active: st.active, t: +t.value.toFixed(2) }),
    dispose() {
      mesh.removeFromParent();
      geo.dispose();
      mesh.material.dispose();
    },
  };
}
