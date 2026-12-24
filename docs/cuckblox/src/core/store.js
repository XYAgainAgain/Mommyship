// localStorage can be missing or throw (private windows, blocked site data), so every access is guarded.
import { practiceMaxStartLevel, MODES } from './engine.js';
import { ZONES } from '../themes/themes.js';

const KEY = 'cuckblox';
const RUN_KEY = 'cuckblox-run';
const RUN_VERSION = 1;
const SWIPES = ['none', 'hardDrop', 'hold', 'pause'];
const ZONE_KEYS = ZONES.flatMap((z) => z.keys.map(([key]) => key));
const HEX = /^#[0-9a-f]{6}$/i;
export const MAX_PAD_SIZE = 10;

const DEFAULTS = {
  settings: { ghost: false, fps: false, sfx: true, music: 5, tune: 'korobeiniki', shuffle: false, tube: true, fullscreen: true, theme: 'cuck-green', customColors: null, touch: { size: 2, invert: false, swipeUp: 'hardDrop', haptics: true, buzz: true, guide: false, holdButton: true, mouse: false } },
  bests: {},
  maxCombo: 0,
  last: { mode: 'marathon', marathonRotation: 'marathon', practiceRotation: 'practiceClassic', levels: {} },
};

const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const bool = (v, d) => (typeof v === 'boolean' ? v : d);
const int = (v, d, lo = 0, hi = Number.MAX_SAFE_INTEGER) => (Number.isInteger(v) ? Math.min(hi, Math.max(lo, v)) : d);
const oneOf = (v, list, d) => (list.includes(v) ? v : d);

function normalize(raw) {
  const d = obj(raw);
  const s = obj(d.settings);
  const t = obj(s.touch);
  const l = obj(d.last);
  const colors = obj(s.customColors);
  const D = DEFAULTS.settings;
  const levels = {};
  for (const [mode, level] of Object.entries(obj(l.levels))) if (MODES[mode] && Number.isInteger(level)) levels[mode] = int(level, 0, 0, 19);
  const bests = {};
  for (const [board, b] of Object.entries(obj(d.bests))) {
    const r = obj(b);
    bests[board] = { score: int(r.score, 0), blocks: int(r.blocks, 0), lines: int(r.lines, 0) };
  }
  const w = obj(d.wallet);
  return {
    settings: {
      ghost: bool(s.ghost, D.ghost),
      fps: bool(s.fps, D.fps),
      sfx: bool(s.sfx, D.sfx),
      // Older saves hold a boolean
      music: typeof s.music === 'boolean' ? (s.music ? D.music : 0) : int(s.music, D.music, 0, 10),
      tune: typeof s.tune === 'string' ? s.tune : D.tune,
      shuffle: bool(s.shuffle, D.shuffle),
      tube: bool(s.tube, D.tube),
      fullscreen: bool(s.fullscreen, D.fullscreen),
      theme: typeof s.theme === 'string' ? s.theme : D.theme,
      customColors: ZONE_KEYS.every((k) => HEX.test(colors[k])) ? Object.fromEntries(ZONE_KEYS.map((k) => [k, colors[k]])) : null,
      touch: {
        // Older saves hold a drag distance in px
        size: int(t.size, Number.isInteger(t.threshold) ? Math.min(MAX_PAD_SIZE, Math.max(1, Math.round(t.threshold / 5))) : D.touch.size, 1, MAX_PAD_SIZE),
        invert: bool(t.invert, D.touch.invert),
        swipeUp: oneOf(t.swipeUp, SWIPES, D.touch.swipeUp),
        haptics: bool(t.haptics, D.touch.haptics),
        // Older saves hold one switch for both
        buzz: bool(t.buzz, bool(t.haptics, D.touch.buzz)),
        guide: bool(t.guide, D.touch.guide),
        holdButton: bool(t.holdButton, D.touch.holdButton),
        mouse: bool(t.mouse, D.touch.mouse),
      },
    },
    bests,
    maxCombo: int(d.maxCombo, 0),
    last: {
      mode: oneOf(l.mode, Object.keys(MODES), DEFAULTS.last.mode),
      marathonRotation: oneOf(l.marathonRotation, ['marathon', 'marathonModern'], DEFAULTS.last.marathonRotation),
      practiceRotation: oneOf(l.practiceRotation, ['practiceClassic', 'practiceModern'], DEFAULTS.last.practiceRotation),
      levels,
    },
    // null makes ensureWallet (credits.js) open a new one
    wallet: Number.isInteger(w.cr) && Array.isArray(w.themes) && Array.isArray(w.paints)
      ? {
        cr: w.cr,
        themes: w.themes.filter((x) => typeof x === 'string'),
        paints: w.paints.filter((x) => HEX.test(x)).map((x) => x.toLowerCase()),
        tunes: Array.isArray(w.tunes) ? w.tunes.filter((x) => typeof x === 'string') : [],
      }
      : null,
  };
}

function readRaw() {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? 'null');
  } catch {
    return null;
  }
}

// What this tab last read or wrote, the baseline for merging another tab's changes
let synced = null;
const clone = (d) => JSON.parse(JSON.stringify(d));

export function loadData() {
  const data = normalize(readRaw());
  synced = clone(data);
  return data;
}

const isPracticeBoard = (board) => board.startsWith('practice');

/** Mirrors recordRun's rule. */
function betterBest(board, a, b) {
  if (!a) return b;
  if (!b) return a;
  const bWins = isPracticeBoard(board) ? b.blocks > a.blocks || (b.blocks === a.blocks && b.score > a.score) : b.score > a.score;
  const win = bWins ? b : a;
  return isPracticeBoard(board)
    ? { score: win.score, blocks: win.blocks, lines: Math.max(a.lines, b.lines) }
    : { score: Math.max(a.score, b.score), blocks: Math.max(a.blocks, b.blocks), lines: Math.max(a.lines, b.lines) };
}

/** Merges into `data` in place; settings stay this tab's. */
function mergeStored(data, stored) {
  const ours = data.wallet;
  const theirs = stored.wallet;
  if (theirs && ours) {
    const delta = ours.cr - (synced?.wallet?.cr ?? ours.cr);
    // A wallet another tab opened first wins, so the signing dividend pays once
    ours.cr = Math.max(0, theirs.cr + (synced?.wallet ? delta : 0));
    ours.themes = [...new Set([...theirs.themes, ...ours.themes])];
    ours.paints = [...new Set([...theirs.paints, ...ours.paints])];
    ours.tunes = [...new Set([...theirs.tunes, ...(ours.tunes ?? [])])];
  } else if (theirs) {
    data.wallet = theirs;
  }
  for (const board of new Set([...Object.keys(stored.bests), ...Object.keys(data.bests)])) {
    data.bests[board] = betterBest(board, stored.bests[board], data.bests[board]);
  }
  data.maxCombo = Math.max(data.maxCombo, stored.maxCombo);
}

export function saveData(data) {
  const raw = readRaw();
  if (raw) mergeStored(data, normalize(raw));
  try {
    localStorage.setItem(KEY, JSON.stringify(data));
  } catch {
    // Unsaved beats crashing
  }
  synced = clone(data);
}

/** Call on the storage event and before spending. */
export function syncData(data) {
  const raw = readRaw();
  if (!raw) return;
  mergeStored(data, normalize(raw));
  synced = clone(data);
}

/** Every tab shares the lock, since the merge sums changes and two unlocked debits could overdraw. */
export function withWallet(fn) {
  const locks = globalThis.navigator?.locks;
  return locks ? locks.request('cuckblox-wallet', fn) : Promise.resolve().then(fn);
}

/** Call between engine ticks. */
export function saveRun(game, earned = 0, bonusAt = 0) {
  try {
    localStorage.setItem(RUN_KEY, JSON.stringify({ v: RUN_VERSION, savedAt: Date.now(), snapshot: game.serialize(), earned, bonusAt }));
  } catch {
    // Not resumable, then
  }
}

function readRun() {
  try {
    const run = JSON.parse(localStorage.getItem(RUN_KEY) ?? 'null');
    return run?.v === RUN_VERSION && run.snapshot && !run.snapshot.gameOver ? run : null;
  } catch {
    return null;
  }
}

export function loadRun() {
  return readRun()?.snapshot ?? null;
}

export function loadRunEarned() {
  return int(readRun()?.earned, 0);
}

export function loadRunBonus() {
  return int(readRun()?.bonusAt, 0);
}

const sameRun = (run, game) => !!run && run.snapshot.seed === game.seed && run.snapshot.mode === game.mode.id;

/** The last block count paid, which another tab playing the same save may have raised. */
export function savedRunBonus(game) {
  const run = readRun();
  return sameRun(run, game) ? int(run.bonusAt, 0) : 0;
}

/** Resuming the older save, after a crash or in a second tab, must not pay the same bonus twice. */
export function markRunBonus(game, bonusAt, cr = 0) {
  const run = readRun();
  if (!sameRun(run, game) || int(run.bonusAt, 0) >= bonusAt) return;
  try {
    localStorage.setItem(RUN_KEY, JSON.stringify({ ...run, bonusAt, earned: int(run.earned, 0) + cr }));
  } catch {
    // No save to protect
  }
}

export function clearRun() {
  try {
    localStorage.removeItem(RUN_KEY);
  } catch {
    // Nothing to clear
  }
}

const INITIALS_KEY = 'cuckblox-initials';

export function loadInitials() {
  try {
    const v = localStorage.getItem(INITIALS_KEY);
    return /^[A-Z0-9]{3}$/.test(v ?? '') ? v : null;
  } catch {
    return null;
  }
}

export function saveInitials(initials) {
  try {
    localStorage.setItem(INITIALS_KEY, initials);
  } catch {
    // Falls back to AAA
  }
}

export function boardId(mode, startLevel) {
  if (!mode.startsWith('practice')) return mode;
  const band = startLevel <= 9 ? '0-9' : startLevel <= 15 ? '10-15' : '16-19';
  return `${mode}-${band}`;
}

export function bestFor(data, mode, startLevel) {
  const b = data.bests[boardId(mode, startLevel)];
  return { score: b?.score | 0, blocks: b?.blocks | 0, lines: b?.lines | 0, maxCombo: data.maxCombo };
}

export function maxStartLevel(data, mode) {
  if (!mode.startsWith('practice')) return 9;
  const lines = Math.max(data.bests.marathon?.lines | 0, data.bests.marathonModern?.lines | 0, data.bests.retro?.lines | 0);
  return practiceMaxStartLevel(lines);
}

export function recordRun(data, game) {
  const id = boardId(game.mode.id, game.startLevel);
  const old = data.bests[id] ?? { score: 0, blocks: 0, lines: 0 };
  // Practice ranks as the global boards do
  const improved = game.mode.practice
    ? game.blocks > old.blocks || (game.blocks === old.blocks && game.score > old.score)
    : game.score > old.score;
  // Practice keeps one run's blocks and score together, since score breaks its ties
  data.bests[id] = game.mode.practice
    ? { ...(improved ? { score: game.score, blocks: game.blocks } : { score: old.score, blocks: old.blocks }), lines: Math.max(old.lines, game.lines) }
    : { score: Math.max(old.score, game.score), blocks: Math.max(old.blocks, game.blocks), lines: Math.max(old.lines, game.lines) };
  data.maxCombo = Math.max(data.maxCombo, game.best.maxCombo);
  saveData(data);
  return improved;
}
