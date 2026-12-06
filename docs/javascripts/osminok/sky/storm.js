/* Lightning schedule with no three import, so node can test the flash gate. Times are s on the sky's
   clock; distances are m, with `xFrac` resolved against the view's half width at render time. */

// WCAG 2.3.1: at most three flashes in any second. Every brightening counts, return strokes included.
export const ONSET_GAP_S = 1.2;
export const WINDOW_S = 1;
export const MAX_RISES = 3;
const ATTACK_S = 0.03;
const STROKE_S = 0.07;
const DIP_S = 2 / 60;
const LEADER_S = 0.03;
// A stroke, its dip, and the next attack never overlap, so each return reads as one rise
const PULSE_GAP_S = STROKE_S + DIP_S + ATTACK_S + 0.02;
const FADE_S = 0.12;
// Under the limit a strike joins only near its onset, so nothing pops in half spent
const LATE_S = 0.15;
const MAX_SPAN_S = 1.8;
export const MAX_SEGMENTS = 64;
const MAIN_POINTS = 22;
const BOLT_SALT = 0x5bd1e995;
// r along the kit's lightningColor palette: bolts take its first four stops, flashes and crawlers all five,
// each spread toward its neighbors
const tintOf = (h, stops) => Math.min(Math.max(Math.floor(h(777) * stops) + (h(778) - 0.5) * 0.8, 0), stops - 1) / 4;
const SHAPE_SALT = 0x27d4eb2f;

/* Port of KELPII's thunder.ts hash: uniform in (0, 1) */
export function hash(seed, index, lane) {
  const lo = ((index % 4294967296) + 4294967296) % 4294967296 | 0, hi = Math.floor(index / 4294967296) | 0;
  let x = seed ^ Math.imul(lo, 0x9e3779b1) ^ Math.imul(hi, 0xc2b2ae35) ^ Math.imul(lane, 0x85ebca77);
  x = Math.imul(x ^ (x >>> 16), 0x21f0aaad);
  x = Math.imul(x ^ (x >>> 15), 0x735a2d97);
  x = Math.imul(x ^ (x >>> 15) ^ lane, 0x2c1b3c6d);
  return (((x ^ (x >>> 12)) >>> 0) + 0.5) / 4294967296;
}

const ease = (x) => {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
};

function channel(from, to, n, wander, h, lane, out) {
  let dx = 0;
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    if (i > 0) dx += (h(lane + i * 2) - 0.5) * wander;
    if (i === n - 1) out.push([to[0], to[1]]);
    else out.push([from[0] + (to[0] - from[0]) * t + dx * (1 - t), from[1] + (to[1] - from[1]) * t + (i > 0 ? (h(lane + i * 2 + 1) - 0.5) * wander * 0.3 : 0)]);
  }
}

/* Segments (x0, y0, x1, y1, weight, reveal 0–1 from the top) in m relative to the strike's x, after
   KELPII's boltOf: a wandering main channel to the foot (sea or a target) with 3–6 forks dying out. */
function boltOf(top, h, footY = 0) {
  const sea = [(h(42) - 0.5) * (top - footY) * 0.6, footY];
  const main = [];
  channel([0, top], sea, MAIN_POINTS, (top - footY) * 0.1, h, 100, main);
  const segs = [];
  const push = (pts, weight) => {
    for (let i = 1; i < pts.length && segs.length < MAX_SEGMENTS; i++) {
      segs.push([pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], weight, (top - pts[i - 1][1]) / (top - footY)]);
    }
  };
  push(main, 1);
  const forks = 3 + Math.floor(h(44) * 4);
  for (let f = 0; f < forks; f++) {
    const at = main[1 + Math.floor(h(45 + f) * 14)];
    const len = (top - footY) * (0.15 + 0.35 * h(50 + f));
    const side = h(55 + f) < 0.5 ? -1 : 1;
    const end = [at[0] + side * len * (0.4 + 0.6 * h(60 + f)), at[1] - len];
    const pts = [];
    channel(at, [end[0], Math.max(footY + (top - footY) * 0.05, end[1])], 7, len * 0.25, h, 200 + f * 30, pts);
    push(pts, 0.35 + 0.3 * h(65 + f));
  }
  return segs;
}

/* Spider lightning along the cloud base: a long horizontal channel with short forks. y is absolute m,
   and reveal is the share of the crawl, so the channel grows from its start. */
function crawlOf(len, dir, base, h) {
  const segs = [];
  const pts = [];
  let y = base;
  const arc = (h(399) - 0.5) * 120;
  for (let i = 0; i < 26; i++) {
    const t = i / 25;
    if (i > 0) y = Math.min(base + 90, Math.max(base - 90, y + (h(300 + i) - 0.5) * 90));
    pts.push([dir * len * (t - 0.5) + (i > 0 && i < 25 ? (h(340 + i) - 0.5) * len * 0.05 : 0), y + arc * Math.sin(Math.PI * t), t]);
  }
  for (let i = 1; i < pts.length; i++) segs.push([pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], 0.55, pts[i - 1][2]]);
  const forks = 5 + Math.floor(h(400) * 5);
  for (let f = 0; f < forks && segs.length < MAX_SEGMENTS - 4; f++) {
    const at = pts[1 + Math.floor(h(410 + f) * 23)];
    const reach = len * (0.04 + 0.08 * h(420 + f));
    const ang = (h(430 + f) - 0.5) * 2.4 - (h(440 + f) < 0.35 ? 1.2 : 0);
    let [x0, y0] = at;
    for (let k = 1; k <= 4; k++) {
      const x1 = x0 + dir * Math.cos(ang) * reach / 4 + (h(450 + f * 8 + k) - 0.5) * reach * 0.2;
      const y1 = y0 + Math.sin(ang) * reach / 4;
      segs.push([x0, y0, x1, y1, 0.35, Math.min(1, at[2] + k * 0.02)]);
      x0 = x1;
      y0 = y1;
    }
  }
  return segs;
}

/* Pulse times (s after onset), ascending and at least PULSE_GAP_S apart, with their energies */
function pulsesOf(n, from, to, h, lane) {
  const times = [0], energy = [1];
  for (let k = 1; k < n; k++) {
    const t = from + (to - from) * ((k - 1 + 0.2 + 0.6 * h(lane + k)) / (n - 1));
    if (t - times[times.length - 1] < PULSE_GAP_S) continue;
    times.push(t);
    energy.push(0.5 + 0.45 * h(lane + 20 + k));
  }
  return { times, energy };
}

/* Bolt j: slot P s long, onset in its first 0.3 P, alive at least 1.5 × `spacing` (s to the next kept slot, else P),
   so the next bolt lands before this one fades. `target` (world m) ends it mid-air. */
export function boltStrike(seed, j, { boltRate, intensity, spacing }, target = null) {
  const P = 60 / Math.max(boltRate, 1);
  const h = (lane) => hash(seed ^ BOLT_SALT, j, lane);
  const life = Math.min(1.4, Math.max(0.45, (spacing ?? P) * (1.5 + 0.7 * h(2))));
  const footY = target ? Math.max(0, Math.min(target.y, 260)) : 0;
  const top = Math.max(300 + 130 * h(4), footY + 60);
  const { times, energy } = pulsesOf(2 + Math.floor(h(5) * 3.99), 0.1, life - 0.15, h, 10);
  const segments = boltOf(top, (lane) => hash(seed ^ SHAPE_SALT, j, lane), footY);
  return {
    id: j * 2,
    slot: j,
    kind: 'bolt',
    onset: (j + 0.3 * h(1)) * P,
    life,
    spacing,
    decay: 0.3,
    pulses: times,
    energy: energy.map((e) => e * (0.75 + 0.35 * h(11)) * (0.6 + 0.4 * intensity)),
    xFrac: (h(9) - 0.5) * 1.8,
    dist: 550 + 2900 * h(3) ** 1.4,
    y: top,
    radius: 650,
    tint: tintOf(h, 4),
    segments,
    seaDx: segments[MAIN_POINTS - 2][2],
    footY,
    target,
  };
}

/* Flash slot k: an in-cloud flash, a crawler along the cloud base, or nothing; null when it holds none */
export function flashStrike(seed, k, { rate, intensity, crawlOdds }) {
  const Q = 60 / Math.max(rate, 0.1);
  const h = (lane) => hash(seed, k, lane);
  if (h(1) >= 0.35 + 0.65 * intensity) return null;
  const onset = (k + 0.05 + 0.9 * h(8)) * Q;
  const scale = 0.6 + 0.4 * intensity;
  if (h(2) < crawlOdds) {
    const crawlS = 0.22 + 0.25 * h(13);
    const life = crawlS + 0.3 + 0.3 * h(6);
    // Returns wait for the crawl to finish, so the growing channel stays a single rise
    const { times, energy } = pulsesOf(1 + (h(5) < 0.5 ? 1 : 0), crawlS + 0.03, life - 0.12, h, 30);
    const dir = h(7) < 0.5 ? -1 : 1;
    const len = 1400 + 3400 * h(12);
    const base = 230 + 70 * h(4);
    return {
      id: k * 2 + 1,
      kind: 'crawl',
      onset,
      life,
      decay: 0.28,
      pulses: times,
      energy: energy.map((e) => e * 0.8 * scale),
      xFrac: (h(9) - 0.5) * 1.6,
      dist: 1300 + 3000 * h(3),
      y: base + 25,
      radius: 1100,
      tint: tintOf(h, 5),
      crawlS,
      len,
      dir,
      segments: crawlOf(len, dir, base, (lane) => hash(seed ^ SHAPE_SALT, k, lane)),
      seaDx: 0,
      footY: 0,
      target: null,
    };
  }
  const decay = 0.16 + 0.16 * h(6);
  const { times, energy } = pulsesOf(1 + Math.floor(h(5) * 3.99), 0.05, 0.55, h, 50);
  return {
    id: k * 2 + 1,
    kind: 'cloud',
    onset,
    life: 0,
    decay,
    pulses: times,
    energy: energy.map((e) => e * (0.4 + 0.6 * h(10)) * scale),
    xFrac: (h(9) - 0.5) * 2.3,
    dist: 900 + 6000 * h(3) ** 0.9,
    y: 380 + 950 * h(4),
    radius: 450 + 500 * h(12),
    tint: tintOf(h, 5),
    segments: [],
    seaDx: 0,
    footY: 0,
    target: null,
  };
}

export const strikeSpan = (s) => Math.max(s.life, s.pulses[s.pulses.length - 1] + DIP_S + Math.max(s.decay, s.kind === 'crawl' ? s.crawlS + 0.1 : 0));

/* Sum of the admitted pulses, each rising over its attack and easing out over the strike's decay. A return
   starts after its channel dip, and a crawler's first pulse rises for the whole crawl, so each is one rise. */
export function broadAt(s, a, admitted) {
  let sum = 0;
  for (let k = 0; k < s.pulses.length; k++) {
    if (!admitted[k]) continue;
    const x = a - s.pulses[k] - (k > 0 ? DIP_S : 0);
    const rise = k === 0 && s.kind === 'crawl' ? s.crawlS : ATTACK_S;
    const fall = Math.max(s.decay, rise + 0.1);
    if (x < 0 || x >= fall) continue;
    sum += s.energy[k] * (x < rise ? ease(x / rise) : 1 - ease((x - rise) / (fall - rise)));
  }
  return sum;
}

/* 0–1: a steady glow for the channel's life, and at each admitted return a short dip, then a spike */
export function channelAt(s, a, admitted) {
  if (s.kind === 'cloud' || a < 0 || a >= s.life) return 0;
  if (s.kind === 'crawl' && a < s.crawlS) return 0.7;
  let k = 0.45 * (1 - ease((a - (s.life - FADE_S)) / FADE_S));
  for (let i = s.kind === 'crawl' ? 1 : 0; i < s.pulses.length; i++) {
    if (!admitted[i]) continue;
    const x = a - s.pulses[i] - (i > 0 ? DIP_S : 0);
    if (x >= 0 && x < STROKE_S) k = Math.max(k, 1 - 0.4 * Math.max(0, (x - ATTACK_S) / (STROKE_S - ATTACK_S)));
    else if (x < 0 && x >= -DIP_S) k = Math.min(k, 0.12);
  }
  return k;
}

/* 0–1 of the channel drawn: the stepped leader for a bolt, the crawl for a spider */
export const revealAt = (s, a) => Math.min(1, Math.max(0, a / (s.kind === 'crawl' ? s.crawlS : LEADER_S)));

/* Admits or refuses each brightening once, in time order; refused strikes stay dark */
export class FlashGate {
  constructor() {
    this.rises = [];
    this.lastOnset = -Infinity;
    this.lastStep = null;
  }

  room(t) {
    while (this.rises.length && this.rises[0] <= t - WINDOW_S) this.rises.shift();
    return this.rises.length < MAX_RISES;
  }

  onset(t) {
    if (t - this.lastOnset < ONSET_GAP_S || !this.room(t)) return false;
    this.lastOnset = t;
    this.rises.push(t);
    return true;
  }

  rise(t) {
    if (!this.room(t)) return false;
    this.rises.push(t);
    return true;
  }

  /* Counts the window as full, for a switch from unlimited light that stamped nothing */
  fill(t) {
    this.rises = Array(MAX_RISES).fill(t);
    this.lastOnset = t;
  }

  /* Stamps past t count as just made, so a backward clock jump neither silences nor frees the gate */
  rewind(t) {
    this.rises = this.rises.map((r) => Math.min(r, t));
    this.lastOnset = Math.min(this.lastOnset, t);
  }

  /* Moves the stamps onto a new sky's clock, keeping their ages, so a rebuilt sky inherits the flash window */
  rebase(t) {
    if (this.lastStep === null) return;
    const d = t - this.lastStep;
    this.rises = this.rises.map((r) => r + d);
    this.lastOnset += d;
  }
}

/* Shared by every sky on the page, so rebuilding one (a quality change) never resets the flash limit */
const pageGate = new FlashGate();

/* Plays the seeded schedule into fixed pools: `channels` (bolts, crawlers) and `lights` (in-cloud flashes).
   `limited` runs every brightening through the WCAG gate: on for lore pages, off for the exempt dive. */
export function createStormClock(seed, { limited = true, channels = 5, lights = 6, gate = pageGate } = {}) {
  // `keep` (0–1) thins the flash slots by hash, so a changing share never renumbers them. `boltPhase(t)`, when
  // set, counts bolts landed by t s: slot j is kept when it crosses a whole count, and `boltKey` names the curve.
  const opts = { rate: 900, boltRate: 150, intensity: 0.9, crawlOdds: 0.12, keep: 1, boltPhase: null, boltKey: '' };
  let enabled = true;
  const chan = Array(channels).fill(null);
  const glow = Array(lights).fill(null);
  const forced = [];
  const judged = new Map(); // id → onset
  const cache = new Map();
  let optKey = '';
  let lastT = null;
  let forceN = 0;
  let aim = null;
  const out = { channels: Array(channels).fill(null), lights: Array(lights).fill(null) };

  const cached = (key, make) => {
    let s = cache.get(key);
    if (s === undefined) {
      s = make();
      cache.set(key, s);
      if (cache.size > 256) cache.delete(cache.keys().next().value);
    }
    return s;
  };

  const clearPools = () => {
    chan.fill(null);
    glow.fill(null);
  };

  /* A slot whose strike has ended, else the oldest one that `may` evict; -1 when none */
  function slotFor(pool, t, may) {
    let best = -1;
    for (let i = 0; i < pool.length; i++) {
      const e = pool[i];
      if (!e || t - e.s.onset >= strikeSpan(e.s)) return i;
      if (may(e) && (best < 0 || e.s.onset < pool[best].s.onset)) best = i;
    }
    return best;
  }

  function admit(s, t) {
    let pool = s.kind === 'cloud' ? glow : chan;
    let i;
    if (s.kind === 'bolt') {
      i = slotFor(chan, t, (e) => e.s.kind === 'crawl');
      if (i < 0) i = slotFor(chan, t, () => true);
    } else if (s.kind === 'crawl') {
      i = slotFor(chan, t, (e) => e.s.kind === 'crawl');
      // No room among the channels: it lights the cloud instead
      if (i < 0) {
        pool = glow;
        i = slotFor(glow, t, () => true);
      }
    } else i = slotFor(glow, t, () => true);
    if (i < 0) return;
    if (limited && !gate.onset(t)) return;
    const a = t - s.onset;
    const admitted = s.pulses.map((p) => p <= a);
    let next = 0;
    while (next < s.pulses.length && s.pulses[next] <= a) next++;
    pool[i] = { s, admitted, next, drawn: pool === chan };
  }

  function consider(s, t) {
    if (!s || t < s.onset || t >= s.onset + strikeSpan(s) || judged.has(s.id)) return;
    judged.set(s.id, s.onset);
    if (limited && t - s.onset > LATE_S) return;
    // Retargeted when admitted, so the cache keeps the plain bolt for a replay
    const target = s.kind === 'bolt' && !s.target && aim ? aim(s, t) : null;
    admit(target ? { ...boltStrike(seed, s.slot, { ...opts, spacing: s.spacing }, target), id: s.id, onset: s.onset } : s, t);
  }

  function entryAt(e, t) {
    if (!e) return null;
    const { s } = e;
    const a = t - s.onset;
    if (a < 0 || a >= strikeSpan(s)) return null;
    // A stroke whose time passed between frames stays dark; at most one brightening a frame
    while (e.next < s.pulses.length && a >= s.pulses[e.next] + DIP_S + STROKE_S) e.next++;
    if (e.next < s.pulses.length && a >= s.pulses[e.next]) {
      e.admitted[e.next] = !limited || gate.rise(t);
      e.next++;
    }
    return {
      strike: s,
      age: a,
      broad: broadAt(s, a, e.admitted),
      channel: e.drawn ? channelAt(s, a, e.admitted) : 0,
      reveal: revealAt(s, a),
    };
  }

  return {
    gate,
    opts,
    channels,
    lights,
    get enabled() { return enabled; },
    set enabled(on) { enabled = on; },
    get limited() { return limited; },
    set limited(on) {
      if (on && !limited) {
        // Unlimited light stamped nothing, so the window starts full and lit strikes go dark
        gate.fill(lastT ?? 0);
        clearPools();
      }
      limited = on;
    },
    /* `fn(strike, t)` returns a world point (m) for a scheduled bolt to end on, or null for the sea */
    aimAt(fn) {
      aim = fn;
    },
    /* An extra strike at t, through the gate when limited; a ground strike may end on `target` (world m) */
    force(t, ground = true, target = null) {
      const n = ++forceN;
      const s = ground
        ? boltStrike(seed, 1e7 + n, { ...opts, boltRate: Math.min(opts.boltRate, 120) || 120, intensity: 1 }, target)
        : flashStrike(seed, 1e7 + n, { ...opts, intensity: 1, crawlOdds: 0 });
      // A string id, since scheduled slot ids run negative early in the clock
      if (s) forced.push({ ...s, id: `x${n}`, onset: t });
    },
    reseed(next) {
      seed = next;
      clearPools();
      forced.length = 0;
      judged.clear();
      cache.clear();
    },
    step(t) {
      if (lastT === null) gate.rebase(t);
      // A backward jump plays the schedule again; a lit strike replayed from an earlier age would rise again uncounted
      else if (t < lastT) {
        gate.rewind(t);
        judged.clear();
        clearPools();
      }
      lastT = t;
      gate.lastStep = t;
      const key = `${opts.rate}|${opts.boltRate}|${opts.intensity}|${opts.crawlOdds}`;
      // Slot ids restart when a rate changes, so earlier verdicts are void; the other options only reshape strikes
      if (key !== optKey) {
        if (key.split('|', 2).join() !== optKey.split('|', 2).join()) judged.clear();
        optKey = key;
        cache.clear();
      }
      out.channels.fill(null);
      out.lights.fill(null);
      if (!enabled) {
        clearPools();
        forced.length = 0;
        return out;
      }
      const cands = [];
      for (let i = forced.length - 1; i >= 0; i--) {
        if (t >= forced[i].onset + strikeSpan(forced[i])) forced.splice(i, 1);
        else cands.push(forced[i]);
      }
      let boltNear = false;
      if (opts.boltRate > 0) {
        const P = 60 / Math.max(opts.boltRate, 1);
        const j0 = Math.floor((t - MAX_SPAN_S) / P) - 1, spanJ = Math.floor(t / P) + 1 - j0;
        // Integer offsets, so a non-finite or huge clock ends the loop
        for (let o = 0; o <= spanJ && o < 256; o++) {
          const j = j0 + o;
          const ph = opts.boltPhase;
          const n0 = ph ? ph(j * P) : 0, n1 = ph ? ph((j + 1) * P) : 0;
          if (ph && Math.floor(n1) === Math.floor(n0)) continue;
          const s = cached(`b${seed}|${opts.boltKey}|${j}`, () => boltStrike(seed, j, ph ? { ...opts, spacing: P / Math.max(n1 - n0, 1e-6) } : opts));
          if (s.onset > t - LATE_S && s.onset < t + 0.35) boltNear = true;
          cands.push(s);
        }
      }
      // Under the limit a bolt about to land outranks the flashes, so lore pages see bolts
      if (opts.rate > 0 && !(limited && boltNear)) {
        const Q = 60 / Math.max(opts.rate, 0.1);
        const k0 = Math.floor((t - MAX_SPAN_S) / Q) - 1, spanK = Math.floor(t / Q) - k0;
        for (let o = 0; o <= spanK && o < 256; o++) {
          const k = k0 + o;
          if (opts.keep < 1 && hash(seed, k, 913) >= opts.keep) continue;
          const s = cached(`f${seed}|${k}`, () => flashStrike(seed, k, opts));
          if (s) cands.push(s);
        }
      }
      cands.sort((a, b) => a.onset - b.onset);
      for (const s of cands) consider(s, t);
      for (const [id, onset] of judged) if (onset < t - MAX_SPAN_S - 1) judged.delete(id);
      chan.forEach((e, i) => {
        out.channels[i] = entryAt(e, t);
        if (!out.channels[i]) chan[i] = null;
      });
      glow.forEach((e, i) => {
        out.lights[i] = entryAt(e, t);
        if (!out.lights[i]) glow[i] = null;
      });
      return out;
    },
  };
}
