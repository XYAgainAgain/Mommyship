import { HUSH_HZ, HUSH_DB } from './music.js';
import { dbToGain, rampParam, setParam } from './context.js';
import { MediaWatch } from './media-watch.js';

const FADE = 0.4;
const CUT = 0.05;
const UNMUFFLE = 0.5;
const DUCK = 0.6;
// The menus sit halfway to the pause hush, its cutoff on a log scale
const MENU_SHARE = 0.5;
const menuHz = (open) => open * (Math.min(open, HUSH_HZ) / open) ** MENU_SHARE;
// Mirrors Sine Sculptor's tape stop: the lowest rate, and the share of its length before the fade
const TAPE_FLOOR = 0.02;
const TAPE_AUDIBLE = 0.7;
const TAPE_STEPS = 24;
// Firefox mutes media slower than 0.25×, and Chrome refuses a rate under 0.0625×
const MIN_RATE = 0.25;

const ms = (seconds) => Math.max(0, seconds) * 1000;

export class ThemeAmbience {
  // The timers are wrapped because a bare setTimeout called as this.setTimer throws "Illegal invocation"
  constructor({ baseUrl, enabled = true, makeAudio = () => new Audio(), setTimer = (f, ms) => setTimeout(f, ms), clearTimer = (id) => clearTimeout(id) }) {
    this.baseUrl = baseUrl;
    this.enabled = enabled;
    this.makeAudio = makeAudio;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.context = null;
    this.spec = null;
    // One per file for life, so a theme browsed past and back resumes
    this.graphs = new Map();
    this.graph = null;
    this.mode = 'menu';
    this.treatment = { phase: 'open' };
    this.hidden = false;
    this.ducked = false;
    // The last #target() applied
    this.state = null;
    // Seconds the next unmuffle takes
    this.reopen = FADE;
    this.timer = null;
    this.endedFor = null;
  }

  setContext(context) {
    this.context = context ?? null;
    this.#apply();
  }

  setEnabled(on) {
    this.enabled = on;
    this.#apply();
  }

  setDucked(on) {
    this.ducked = on;
    this.#apply();
  }

  setHidden(on) {
    this.hidden = on;
    this.#apply();
  }

  /** 'menu' previews the loop half-muffled; 'run' follows the music's treatment. */
  setMode(mode) {
    if (mode === this.mode) return;
    if (mode === 'run' && this.mode === 'menu') this.reopen = UNMUFFLE;
    this.mode = mode;
    this.#apply();
  }

  /** Takes treatments from Music#onTreatment. */
  follow(treatment) {
    if (treatment === this.treatment) return;
    if (this.treatment.phase === 'pause' && treatment.phase === 'open') this.reopen = this.treatment.fadeSeconds;
    this.treatment = treatment;
    this.#apply();
  }

  /** For the first user gesture to call. */
  wake() {
    const g = this.graph;
    if (g && this.state?.kind === 'play' && !g.playing) this.#start(g);
  }

  /** { file, lowpassHz, gain, menuOnly }, or null for none. */
  setSpec(spec) {
    const next = spec?.file ? spec : null;
    if (next?.file !== this.spec?.file && this.graph) {
      this.#cancelEnding();
      this.#silence(this.graph, CUT);
      this.graph = null;
      this.state = null;
    }
    this.spec = next;
    this.#apply();
  }

  #target() {
    if (!this.enabled || !this.spec || this.hidden) return { kind: 'silent', seconds: CUT };
    const open = this.spec.lowpassHz;
    const level = this.spec.gain * (this.ducked ? DUCK : 1);
    if (this.mode === 'menu') return { kind: 'play', level: level * dbToGain(HUSH_DB * MENU_SHARE), hz: menuHz(open), seconds: FADE };
    if (this.spec.menuOnly) return { kind: 'silent', seconds: UNMUFFLE };
    const t = this.treatment;
    if (t.phase === 'pause') {
      const hz = Math.min(open, t.muffleHz);
      if (t.mode === 'stop') return { kind: 'silent', seconds: CUT };
      if (t.mode === 'freeze') return { kind: 'silent', hz, seconds: t.fadeSeconds };
      return { kind: 'play', level: level * dbToGain(t.db ?? 0), hz, seconds: t.fadeSeconds };
    }
    // A jump to an ending section keeps the song playing
    if (t.phase === 'over' && t.action !== 'jump') return { kind: 'ending', action: t.action, level, seconds: t.seconds };
    return { kind: 'play', level, hz: open, seconds: this.reopen };
  }

  #build() {
    if (!this.context || !this.spec) return null;
    const known = this.graphs.get(this.spec.file);
    if (known) return known;
    try {
      const c = this.context;
      const filter = c.createBiquadFilter();
      filter.type = 'lowpass';
      setParam(c, filter.frequency, this.spec.lowpassHz);
      const gain = c.createGain();
      setParam(c, gain.gain, 0);
      filter.connect(gain);
      gain.connect(c.destination);
      const graph = { file: this.spec.file, el: null, source: null, filter, gain, playing: false, attempt: 0, failed: false, watch: new MediaWatch() };
      this.#element(graph);
      this.graphs.set(this.spec.file, graph);
      return graph;
    } catch (error) {
      console.warn('CUCKBLOX theme ambience is unavailable:', error);
      this.spec = null;
      return null;
    }
  }

  #apply() {
    const target = this.#target();
    const before = this.state;
    const same = before && ['kind', 'level', 'hz', 'action'].every((k) => before[k] === target[k]);
    // The ending runs once per game over
    if (target.kind === 'ending' && this.endedFor === this.treatment) return;
    // Until the context exists, the state keeps the ramp it was first given
    if (same && (this.graph || !this.context)) return;
    this.#cancelEnding();
    if (target.kind === 'play') this.graph = this.#build();
    const g = this.graph;
    this.state = target;
    if (target.kind === 'play') this.reopen = FADE;
    if (target.kind === 'ending') this.endedFor = this.treatment;
    if (!g) return;
    if (target.kind === 'ending') {
      this.#end(g, target);
      return;
    }
    if (target.hz) rampParam(this.context, g.filter.frequency, target.hz, Math.max(CUT, target.seconds), true);
    if (target.kind === 'silent') {
      this.#silence(g, target.seconds);
      return;
    }
    rampParam(this.context, g.gain.gain, target.level, Math.max(CUT, target.seconds));
    this.#start(g);
  }

  #element(g) {
    const el = this.makeAudio();
    el.preload = 'auto';
    el.loop = true;
    // A tape stop lowers the pitch with the speed
    el.preservesPitch = false;
    el.addEventListener?.('error', () => { if (g.el === el) g.failed = true; });
    el.src = this.baseUrl + g.file;
    const source = this.context.createMediaElementSource(el);
    source.connect(g.filter);
    Object.assign(g, { el, source, failed: false });
  }

  /** Call every frame. */
  update(dt) {
    const g = this.graph;
    if (!g) return;
    if (this.state?.kind !== 'play' || this.context.state !== 'running') {
      g.watch.reset();
      return;
    }
    const verdict = g.watch.check(g.el, dt, g.failed);
    if (!verdict) return;
    if (verdict === 'rebuild') {
      try {
        g.el.pause();
        g.el.removeAttribute?.('src');
        g.el.load?.();
        g.source.disconnect();
        this.#element(g);
      } catch (error) {
        console.warn('CUCKBLOX theme ambience could not restart:', error);
        return;
      }
    }
    g.playing = false;
    this.#start(g);
  }

  #start(g) {
    if (g.playing) return;
    g.playing = true;
    // A late refusal must not unmark a newer start, or a later silence skips pausing it
    const attempt = ++g.attempt;
    g.el.play()?.catch?.(() => { if (g.attempt === attempt) g.playing = false; });
  }

  #silence(g, seconds) {
    rampParam(this.context, g.gain.gain, 0, Math.max(CUT, seconds));
    if (!g.playing) return;
    const stop = () => {
      this.timer = null;
      g.el.pause();
      g.playing = false;
    };
    if (seconds <= CUT) stop();
    else this.timer = this.setTimer(stop, ms(seconds));
  }

  #end(g, { action, level, seconds }) {
    if (action === 'fadeOut') return this.#silence(g, seconds);
    if (action !== 'tapeStop' || !g.playing) return this.#silence(g, CUT);
    let step = 0;
    const tick = () => {
      step++;
      const p = step / TAPE_STEPS;
      if (p >= 1) {
        this.timer = null;
        g.el.pause();
        g.playing = false;
        this.#resetRate(g);
        return;
      }
      setRate(g.el, Math.max(MIN_RATE, 1 - (1 - TAPE_FLOOR) * p));
      if (p >= TAPE_AUDIBLE) rampParam(this.context, g.gain.gain, level * (1 - (p - TAPE_AUDIBLE) / (1 - TAPE_AUDIBLE)), seconds / TAPE_STEPS);
      this.timer = this.setTimer(tick, ms(seconds / TAPE_STEPS));
    };
    this.timer = this.setTimer(tick, ms(seconds / TAPE_STEPS));
  }

  #cancelEnding() {
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
    for (const g of this.graphs.values()) this.#resetRate(g);
  }

  #resetRate(g) {
    if (g.el.playbackRate !== 1) setRate(g.el, 1);
  }
}

function setRate(el, rate) {
  try {
    el.playbackRate = rate;
  } catch {
    // Keeps the last rate
  }
}
