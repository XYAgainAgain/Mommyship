// Plays Sine Sculptor song bundles through its Elementary player, on the sound effects' context
import { COLS, VISIBLE_ROWS } from '../core/engine.js';
import { analyzeSong, keyAt, transposeAt, SONG_PPQ } from './key.js';

export const MAX_VOLUME = 10;

const volumeDb = (volume) => -14 + (volume - 6) * 3;

const OPEN_HZ = 20000;
const MUFFLED_HZ = 400;
const MUFFLE_RAMP = 2.5;
const muffleHz = (amount) => OPEN_HZ * (MUFFLED_HZ / OPEN_HZ) ** amount;
export const HUSH_HZ = 700;
export const HUSH_DB = -6;
const HUSH_RAMP = 0.3;
const SILENT_DB = -100;

// Treatments the theme ambience copies; a pause is the player's { mode, muffleHz, fadeSeconds } plus a dB change
const OPEN = Object.freeze({ phase: 'open' });
export const HUSH = Object.freeze({ phase: 'pause', mode: 'muffled', muffleHz: HUSH_HZ, fadeSeconds: HUSH_RAMP, db: HUSH_DB });
export const TAPE_STOP = Object.freeze({ action: 'tapeStop', seconds: 0.75 });

/** null when the song's cue list has no game-over. The player matches a cue by name first, then id. */
function endingOf(bundle) {
  const cues = typeof bundle === 'object' ? bundle?.song?.cues : undefined;
  if (!Array.isArray(cues)) return TAPE_STOP;
  const cue = cues.find((c) => c?.name === 'game-over') ?? cues.find((c) => c?.id === 'game-over');
  if (!cue) return null;
  const seconds = Number.isFinite(cue.seconds) ? cue.seconds : 0;
  return { action: cue.action, seconds: cue.action === 'tapeStop' && seconds <= 0 ? TAPE_STOP.seconds : seconds };
}

/** A player's dials() may return names, { id } objects, or a map keyed by name. */
function hasDial(dials, name) {
  if (!dials) return false;
  if (Array.isArray(dials)) return dials.some((d) => (typeof d === 'string' ? d : d?.id ?? d?.name) === name);
  return Object.hasOwn(dials, name);
}

function valueAt(points, value) {
  if (!points?.length || !Number.isFinite(value)) return null;
  if (value <= points[0].x) return points[0].y;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (value > b.x) continue;
    return b.x === a.x ? b.y : a.y + (value - a.x) * (b.y - a.y) / (b.x - a.x);
  }
  return points.at(-1).y;
}

function tempoOf(bundle) {
  const song = bundle?.song ?? bundle;
  const base = Number(song?.bpm);
  const tempo = song?.rules?.tempo;
  const entry = Object.entries(bundle?.dials ?? {}).find(([, dial]) => dial?.id === tempo?.dialId);
  return { base: Number.isFinite(base) && base > 0 ? base : 120, dial: entry?.[0] ?? null, points: tempo?.points ?? null };
}

const SIGNALS = ['height', 'combo', 'progress'];
const restingSignals = () => ({ height: 0, combo: 0, progress: 0 });
// A newer cue cancels one still waiting for its beat, so each moment sends only its biggest
const CUE_PRIORITY = ['payout', 'level-up', 'back-to-back', 'special', 'clear'];

/** 0–1, measured like the engine's critical check. */
const heightOf = (game) => game.fill / (COLS * VISIBLE_ROWS);

export class Music {
  /** `volume` runs 0 (off) to 10; both URLs resolve against `base`, the game's root. */
  constructor({ playerUrl, bundleUrl, base = new URL('../../', import.meta.url).href, volume = 5 }) {
    this.base = base;
    this.playerUrl = playerUrl;
    this.bundleUrl = bundleUrl;
    this.volume = volume;
    this.player = null;
    this.loading = null;
    this.preloads = new Map();
    this.want = 'stopped';
    this.level = 0;
    this.muffle = 0;
    this.songToken = 0;
    this.shell = null;
    this.depth = 0;
    // What the loaded song handles; version 1 bundles and older players handle neither
    this.ownPause = null;
    this.ownDepth = false;
    this.songDials = null;
    this.signals = restingSignals();
    this.game = null;
    this.runLevel = 0;
    this.backToBack = false;
    this.wantedCues = new Set();
    this.keys = null;
    this.tempo = null;
    this.transition = null;
    this.transitionEpoch = 0;
    this.ending = false;
    this.endingCue = TAPE_STOP;
    // True for a hidden tab's pause, which an arriving song must not wake
    this.hidden = false;
    this.treatment = OPEN;
    this.listeners = new Set();
  }

  /** Calls `fn` now and on every change; returns the unsubscribe. */
  onTreatment(fn) {
    this.listeners.add(fn);
    fn(this.treatment);
    return () => this.listeners.delete(fn);
  }

  #treat(treatment) {
    this.treatment = treatment;
    for (const fn of [...this.listeners]) {
      try {
        fn(treatment);
      } catch (error) {
        console.warn('CUCKBLOX music treatment listener failed:', error);
      }
    }
  }

  // Silent music answers HUSH too, so the ambience never skips a pause
  #pauseTreatment() {
    return this.volume > 0 && this.ownPause ? { phase: 'pause', db: 0, ...this.ownPause } : HUSH;
  }

  /** Never rejects. The player fades out in a hidden tab, even for songs whose pause keeps playing. */
  load(context) {
    if (!context) return Promise.resolve();
    this.loading ??= (async () => {
      try {
        const { createElementaryPlayer } = await import(new URL(this.playerUrl, this.base).href);
        const player = await createElementaryPlayer(context, {
          volumeDb: volumeDb(this.volume || 1),
          onError: (message, error) => console.warn(message, error),
        });
        this.shell = player;
        await this.#loadSong(player);
      } catch (error) {
        console.warn('CUCKBLOX music is unavailable:', error);
      }
    })();
    return this.loading;
  }

  preloadBundle(url) {
    const href = new URL(url, this.base).href;
    let preload = this.preloads.get(href);
    if (!preload) {
      preload = fetch(href).then(async (response) => {
        if (!response.ok) throw new Error(`song bundle answered ${response.status}`);
        const text = await response.text();
        try {
          return JSON.parse(text);
        } catch {
          return text;
        }
      });
      this.preloads.set(href, preload);
      preload.catch(() => this.preloads.delete(href));
    }
    return preload;
  }

  setBundle(url) {
    if (url === this.bundleUrl) return;
    this.#cancelTransition();
    this.bundleUrl = url;
    // The shell outlives a song that failed to load, so another can still be picked
    const player = this.shell;
    if (!player) return;
    // The old song plays on until the new one arrives
    this.#loadSong(player).catch((error) => console.warn('CUCKBLOX tune is unavailable:', error));
  }

  /** Resolves false if it cannot begin. */
  async transitionTo(url, level, { fadeSeconds = 1, gapMs = 2500 } = {}) {
    const epoch = ++this.transitionEpoch;
    let bundle;
    try {
      bundle = await this.preloadBundle(url);
    } catch (error) {
      console.warn('CUCKBLOX tune is unavailable:', error);
      return false;
    }
    if (epoch !== this.transitionEpoch || this.want !== 'playing' || this.hidden || this.volume <= 0 || !this.player || this.transition) return false;
    const transition = { url, bundle, level, timer: null };
    this.transition = transition;
    const startFade = () => {
      if (this.transition !== transition) return;
      this.player.setVolume(SILENT_DB, fadeSeconds);
      transition.timer = setTimeout(() => {
        transition.timer = setTimeout(() => this.#finishTransition(transition), gapMs);
      }, fadeSeconds * 1000);
    };
    const remaining = this.songSecondsRemaining();
    const leadMs = Number.isFinite(remaining) ? Math.max(0, (remaining - fadeSeconds) * 1000) : 0;
    if (leadMs > 0) transition.timer = setTimeout(startFade, leadMs);
    else startFade();
    return true;
  }

  async #loadSong(player) {
    const token = ++this.songToken;
    const bundle = await this.preloadBundle(this.bundleUrl);
    if (token !== this.songToken) return;
    this.#installSong(player, bundle);
  }

  #finishTransition(transition) {
    if (this.transition !== transition || this.want !== 'playing' || this.hidden) return;
    this.transition = null;
    this.bundleUrl = transition.url;
    this.level = transition.level;
    this.#installSong(this.player, transition.bundle);
  }

  #cancelTransition() {
    this.transitionEpoch++;
    const transition = this.transition;
    if (!transition) return;
    clearTimeout(transition.timer);
    this.transition = null;
    if (this.volume > 0) this.player?.setVolume(volumeDb(this.volume), HUSH_RAMP);
  }

  #installSong(player, bundle) {
    player.stop();
    const result = player.load(bundle);
    if (!result.ok) throw new Error(result.error);
    this.keys = this.#analyze(bundle);
    this.tempo = tempoOf(bundle);
    this.ending = false;
    this.endingCue = endingOf(bundle);
    this.ownPause = player.pauseTreatment?.() ?? null;
    this.songDials = player.dials?.() ?? null;
    this.ownDepth = hasDial(this.songDials, 'depth');
    this.player = player;
    // A song that lands under the pause menu may bring a different pause
    if (this.treatment.phase === 'pause') {
      if (!this.hidden && this.want !== 'stopped') this.want = this.#canMuffle() && !this.ownPause ? 'hushed' : 'paused';
      this.#treat(this.#pauseTreatment());
    }
    // Jumps, so a song switched mid-run doesn't glide up from its defaults
    this.#sendSignals(true);
    this.#apply();
  }

  /** Coming back from 0 mid-run restarts the song. */
  setVolume(volume) {
    this.#cancelTransition();
    this.volume = Math.min(MAX_VOLUME, Math.max(0, Math.round(volume)));
    this.#apply();
  }

  /** The bundle clamps it to its range. */
  setLevel(level) {
    this.level = level;
    this.player?.setDial('level', level);
  }

  /** Songs without a depth rule get setMuffle's low-pass instead. */
  setDepth(meters) {
    this.depth = meters;
    if (this.ownDepth) this.player?.setDial('depth', meters);
  }

  /** 0 is open, 1 fully muffled. */
  setMuffle(amount) {
    const next = Math.min(1, Math.max(0, amount));
    if (next === this.muffle) return;
    this.muffle = next;
    this.#shape(MUFFLE_RAMP);
  }

  play() {
    this.want = 'playing';
    this.ending = false;
    this.hidden = false;
    this.#apply();
    this.#treat(OPEN);
  }

  /** Uses the song's pause treatment if it has one; else it plays on muffled, or pauses on a player without setMuffle. */
  hush() {
    this.#cancelTransition();
    this.hidden = false;
    if (this.want !== 'stopped') {
      this.want = this.#canMuffle() && !this.ownPause ? 'hushed' : 'paused';
      this.#apply();
    }
    // Sent even when stopped, so the ambience still takes the pause
    this.#treat(this.#pauseTreatment());
  }

  /** For a hidden tab. */
  pause() {
    this.#cancelTransition();
    if (this.want === 'playing' || this.want === 'hushed') this.want = 'paused';
    this.hidden = true;
    this.#apply();
  }

  stop() {
    this.#halt();
    this.#treat(OPEN);
  }

  #halt() {
    this.#cancelTransition();
    this.want = 'stopped';
    this.hidden = false;
    this.ending = false;
    // The next event resyncs everything, whichever game it comes from
    this.game = null;
    this.signals = restingSignals();
    this.backToBack = false;
    this.#sendSignals(true);
    this.#apply();
  }

  /** Plays the song's game-over cue if it has one, else stops. */
  endRun() {
    this.#cancelTransition();
    let ending = false;
    try {
      ending = this.want === 'playing' && this.volume > 0 && !!this.player?.cue?.('game-over');
    } catch (error) {
      console.warn('CUCKBLOX music ending failed:', error);
    }
    this.#treat({ phase: 'over', ...((ending && this.endingCue) || TAPE_STOP) });
    if (!ending) {
      this.#halt();
      return;
    }
    // The cue owns the player until the next play() or stop()
    this.want = 'stopped';
    this.ending = true;
    this.game = null;
    this.signals = restingSignals();
    this.backToBack = false;
  }

  /** { root: 0–11 (0 = C), mode: 'major' | 'minor' }, or null while no song is heard. Never throws. */
  currentKey() {
    try {
      const keys = this.keys;
      const player = this.player;
      if (!keys?.segments.length || !player || !this.#audible()) return null;
      const key = keyAt(keys, player.getPositionTicks?.());
      if (!key) return null;
      const shift = keys.transpose ? transposeAt(keys.transpose, player.getDial?.(keys.transpose.dial)) : 0;
      return shift ? { root: (((key.root + shift) % 12) + 12) % 12, mode: key.mode } : key;
    } catch {
      return null;
    }
  }

  /** 0–1 through the loop, or null when unheard or its length is unknown. */
  songPhase() {
    try {
      const length = this.keys?.lengthTicks;
      if (!length || !this.player || !this.#audible()) return null;
      const ticks = this.player.getPositionTicks?.();
      if (!Number.isFinite(ticks)) return null;
      return ((ticks % length) + length) % length / length;
    } catch {
      return null;
    }
  }

  isTransitioning() {
    return !!this.transition;
  }

  /** To the loop point at the current tempo, or null when unknown. */
  songSecondsRemaining() {
    try {
      const length = this.keys?.lengthTicks;
      const ticks = this.player?.getPositionTicks?.();
      if (!length || !Number.isFinite(ticks) || !this.#audible()) return null;
      const tempo = this.tempo;
      const bpm = tempo?.dial ? valueAt(tempo.points, this.player.getDial?.(tempo.dial)) : tempo?.base;
      if (!Number.isFinite(bpm) || bpm <= 0) return null;
      const at = ((ticks % length) + length) % length;
      return (length - at || length) * 60 / (bpm * SONG_PPQ);
    } catch {
      return null;
    }
  }

  #audible() {
    if (this.volume <= 0 || this.player.getState?.() === 'stopped') return false;
    if (this.want === 'playing' || this.want === 'hushed') return true;
    // A 'muffled' pause keeps the song playing
    if (this.want === 'paused') return this.ownPause?.mode === 'muffled';
    return this.ending;
  }

  #analyze(bundle) {
    try {
      return typeof bundle === 'object' ? analyzeSong(bundle) : null;
    } catch (error) {
      console.warn('CUCKBLOX could not find the key of this tune:', error);
      return null;
    }
  }

  /** Takes every engine event, plus the shell's { type: 'payout' }. */
  onGameEvent(event, game) {
    try {
      this.#onGameEvent(event, game);
    } catch (error) {
      console.warn('CUCKBLOX music missed a game event:', error);
    }
  }

  #onGameEvent(event, game) {
    if (!event) return;
    // A finished game's last events, after the shell's stop, must not wake the signals
    if (game && game !== this.game && !game.gameOver) this.#follow(game);
    switch (event.type) {
      case 'spawn':
        // A spawn follows a lock and its clears, so the board has settled
        if (game) this.#signal('height', heightOf(game));
        break;
      case 'combo':
        this.#signal('combo', Math.max(0, event.height));
        break;
      case 'callout':
        // The engine's call, so Retro (no back-to-backs) and the chain rules hold
        if (event.kind === 'double') this.backToBack = true;
        break;
      case 'clear': {
        const special = !!event.special;
        const backToBack = special && this.backToBack;
        this.backToBack = false;
        let levelUp = false;
        if (game) {
          this.#signal('progress', game.lines % 10);
          levelUp = game.level > this.runLevel;
          this.runLevel = game.level;
        }
        this.#cue('clear');
        if (special) this.#cue('special');
        if (backToBack) this.#cue('back-to-back');
        if (levelUp) this.#cue('level-up');
        break;
      }
      case 'payout':
        this.#cue('payout');
        break;
    }
  }

  #follow(game) {
    this.game = game;
    this.runLevel = game.level;
    this.backToBack = false;
    const or0 = (v) => (Number.isFinite(v) ? v : 0);
    this.signals = { height: or0(heightOf(game)), combo: Math.max(0, or0(game.combo)), progress: or0(game.lines % 10) };
    this.#sendSignals(true);
  }

  #signal(name, value) {
    if (!Number.isFinite(value) || this.signals[name] === value) return;
    this.signals[name] = value;
    if (hasDial(this.songDials, name)) this.player?.setDial(name, value);
  }

  #sendSignals(jump = false) {
    const player = this.player;
    if (!player) return;
    for (const name of SIGNALS) {
      if (hasDial(this.songDials, name)) player.setDial(name, this.signals[name], jump ? { jump: true } : undefined);
    }
  }

  // A clear and the shell's payout arrive in either order, so a microtask gathers both
  #cue(name) {
    if (this.wantedCues.size === 0) queueMicrotask(() => this.#flushCues());
    this.wantedCues.add(name);
  }

  // cue() answers false for a name the song lacks
  #flushCues() {
    const wanted = this.wantedCues;
    this.wantedCues = new Set();
    try {
      const player = this.player;
      if (!player?.cue || this.want !== 'playing' || this.volume <= 0) return;
      for (const name of CUE_PRIORITY) if (wanted.has(name) && player.cue(name)) return;
    } catch (error) {
      console.warn('CUCKBLOX music cue failed:', error);
    }
  }

  #apply() {
    const player = this.player;
    if (!player) return;
    player.setDial('level', this.level);
    if (this.ownDepth) player.setDial('depth', this.depth);
    const want = this.volume > 0 ? this.want : 'stopped';
    this.#shape(HUSH_RAMP);
    if (want === 'playing' || want === 'hushed') player.play();
    else if (want === 'paused') player.pause();
    else player.stop();
  }

  #canMuffle() {
    return typeof this.shell?.setMuffle === 'function';
  }

  #shape(ramp) {
    const hushed = this.want === 'hushed';
    const dive = this.ownDepth ? OPEN_HZ : muffleHz(this.muffle);
    if (this.#canMuffle()) this.player?.setMuffle(Math.min(dive, hushed ? HUSH_HZ : OPEN_HZ), ramp);
    if (this.volume > 0 && !this.transition) this.player?.setVolume(volumeDb(this.volume) + (hushed ? HUSH_DB : 0));
  }
}
