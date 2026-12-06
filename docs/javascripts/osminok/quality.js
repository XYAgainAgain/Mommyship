/* Weak hardware gets fewer particles and fewer pixels, never fewer frames */
export const TIERS = [
  { name: 'high', snow: 1, bubbles: 1, murk: 4, scale: 1, lightDiv: 4 },
  { name: 'medium', snow: 0.6, bubbles: 0.7, murk: 3, scale: 0.85, lightDiv: 4 },
  { name: 'low', snow: 0.35, bubbles: 0.45, murk: 2, scale: 0.7, lightDiv: 8 },
  { name: 'min', snow: 0.2, bubbles: 0.3, murk: 1, scale: 0.5, lightDiv: 8 },
];

const SLOW_MS = 20; // a median frame slower than this (under 50 FPS) steps down a tier
const WINDOW = 90; // frames
const WARMUP = 30; // frames skipped after a build or a tier change, while shaders compile
const SETTLE_DEPTH = 300; // m

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };

/* Times frames during the Dive! overlay and the first few hundred meters. Steps (onStep(tierIndex)) happen only
   behind the overlay; a slow verdict after it goes to onSustainedSlowdown, the hook the heat response will use. */
export function createGovernor({ tier = 0, onStep }) {
  const g = {
    tier,
    settled: false,
    /* True once a full window at this tier passed without a step */
    judged: false,
    samples: [],
    warm: 0,
    heat: [],
    /* Called when a phone slows minutes in from heat; unset does nothing */
    onSustainedSlowdown: null,
    /* True when this tier needs no more judging */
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
    /* Restarts judging at the current tier, as after a warm-up or a tier change */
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
    /* A manual pick from the dev panel ends automatic judging */
    pin(index) {
      g.tier = index;
      g.settled = true;
      onStep(index);
    },
    /* Auto from the dev panel: judging starts over from the top tier */
    unpin() {
      g.tier = 0;
      g.settled = false;
      g.reset();
      onStep(0);
    },
  };
  return g;
}
