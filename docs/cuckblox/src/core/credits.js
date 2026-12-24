// Balances are whole cr; prices are kcr (1,000 cr).
import { STOCK_PAINTS, KCR_PER_COLOR, themeById } from '../themes/themes.js';

export const CR_PER_LINE = 25;
export const SPECIAL_BONUS = 1.5;
export const SIGNING_DIVIDEND = 5000;
export const BLOX_BONUS = 300;
export const BLOX_BONUS_EVERY = 100;

/** Pay rises more slowly with level in Practice, where the level never climbs. */
export function clearCredits(lines, level, special, practice = false) {
  return Math.round(CR_PER_LINE * lines * (1 + level / (practice ? 20 : 15)) * (special ? SPECIAL_BONUS : 1));
}

/** Retro scores no T-spins, so only its four-line clears earn the bonus. */
export function payForClear({ rows, special }, level, mode) {
  return clearCredits(rows.length, level, rows.length === 4 || (special && !mode.retro), !!mode.practice);
}

export function bloxBonus({ value }, mode) {
  return mode.practice && value > 0 && value % BLOX_BONUS_EVERY === 0 ? BLOX_BONUS : 0;
}

/** 475 → "475cr", 12350 → "12.35kcr" */
export function formatCr(cr) {
  return cr < 1000 && cr > -1000 ? `${cr}cr` : `${+(cr / 1000).toFixed(2)}kcr`;
}

const hex = (c) => c.toLowerCase();

/** A new wallet owns the selected theme or paint job, since saves can predate credits. */
export function ensureWallet(data) {
  const w = data.wallet;
  if (w && Number.isInteger(w.cr) && Array.isArray(w.themes) && Array.isArray(w.paints)) {
    w.tunes = Array.isArray(w.tunes) ? w.tunes.filter((x) => typeof x === 'string') : [];
    return w;
  }
  const selected = data.settings.theme;
  data.wallet = {
    cr: SIGNING_DIVIDEND,
    themes: selected && selected !== 'custom' && themeById(selected).kcr > 0 ? [selected] : [],
    paints: selected === 'custom' && data.settings.customColors ? [...new Set(Object.values(data.settings.customColors).map(hex))] : [],
    tunes: [],
  };
  return data.wallet;
}

export function ownsTheme(wallet, theme) {
  return theme.id === 'custom' || theme.kcr === 0 || wallet.themes.includes(theme.id);
}

export function buyTheme(wallet, theme) {
  const cost = theme.kcr * 1000;
  if (ownsTheme(wallet, theme) || wallet.cr < cost) return false;
  wallet.cr -= cost;
  wallet.themes.push(theme.id);
  return true;
}

export function ownedPaints(wallet) {
  const owned = new Set(wallet.paints.map(hex));
  for (const [, color, id] of STOCK_PAINTS) if (id && ownsTheme(wallet, themeById(id))) owned.add(hex(color));
  return owned;
}

export function paintQuote(wallet, colors) {
  const owned = ownedPaints(wallet);
  const fresh = [...new Set(Object.values(colors).map(hex))].filter((c) => !owned.has(c));
  return { fresh, cr: fresh.length * KCR_PER_COLOR * 1000 };
}

export function buyPaint(wallet, colors) {
  const { fresh, cr } = paintQuote(wallet, colors);
  if (wallet.cr < cr) return false;
  wallet.cr -= cr;
  wallet.paints.push(...fresh);
  return true;
}

export function ownsTune(wallet, tune) {
  return tune.kcr === 0 || wallet.tunes.includes(tune.id);
}

export function buyTune(wallet, tune) {
  const cost = tune.kcr * 1000;
  if (ownsTune(wallet, tune) || wallet.cr < cost) return false;
  wallet.cr -= cost;
  wallet.tunes.push(tune.id);
  return true;
}
