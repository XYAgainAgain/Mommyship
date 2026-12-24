export const TIERS = [
  { name: 'high', snow: 1, bubbles: 1, murk: 4, scale: 1, lightDiv: 4 },
  { name: 'medium', snow: 0.6, bubbles: 0.7, murk: 3, scale: 0.85, lightDiv: 4 },
  { name: 'low', snow: 0.35, bubbles: 0.45, murk: 2, scale: 0.7, lightDiv: 8 },
  { name: 'min', snow: 0.2, bubbles: 0.3, murk: 1, scale: 0.5, lightDiv: 8 },
];

const SLOW_MS = 20; // median frame, 50 FPS
const WINDOW = 90; // frames
const WARMUP = 30; // frames skipped while shaders compile
const SETTLE_DEPTH = 300; // m

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };

/* Steps down only behind the Dive! overlay; later slowdowns go to onSustainedSlowdown */
export function createGovernor({ tier = 0, onStep }) {
  const g = {
    tier,
    settled: false,
    judged: false,
    samples: [],
    warm: 0,
    heat: [],
    onSustainedSlowdown: null,
    get verdict() { return g.judged || g.settled || g.tier === TIERS.length - 1; },
    push(dtMs, overlayUp, depth) {
      if (!(dtMs > 0 && dtMs < 1000)) return;
      if (g.settled) { g.watchHeat(dtMs); return; }
      if (g.warm < WARMUP) { g.warm++; return; }
      g.samples.push(dtMs);
      if (g.samples.length < WINDOW) return;
      const m = median(g.samples);
      g.samples = [];
      if (m > SLOW_MS && overlayUp && g.tier < TIERS.length - 1) {
        g.tier++;
        g.reset();
        onStep(g.tier);
        return;
      }
      g.judged = true;
      if (m > SLOW_MS && !overlayUp) g.onSustainedSlowdown?.({ medianMs: m, tier: g.tier });
      if (!overlayUp && depth > SETTLE_DEPTH) g.settled = true;
    },
    reset() {
      g.samples = [];
      g.warm = 0;
      g.judged = false;
    },
    watchHeat(dtMs) {
      g.heat.push(dtMs);
      if (g.heat.length < 600) return;
      const m = median(g.heat);
      g.heat = [];
      if (m > SLOW_MS && g.onSustainedSlowdown) g.onSustainedSlowdown({ medianMs: m, tier: g.tier });
    },
    pin(index) {
      g.tier = index;
      g.settled = true;
      onStep(index);
    },
    unpin() {
      g.tier = 0;
      g.settled = false;
      g.reset();
      onStep(0);
    },
  };
  return g;
}
