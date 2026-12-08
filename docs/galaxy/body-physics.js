// Mass in Msun for stars, the SMBH, and nebulae, else Mearth; radius in Rsun or Earth radii to match.
export const NICE_KG = 69;
export const KG_PER_LB = 0.45359237;

const G = 6.6743e-11;
const C_KMS = 299792.458;
const SUN_KG = 1.989e30;
const SUN_KM = 695700;
const EARTH_KG = 5.972e24;
const EARTH_KM = 6371;
const SOLAR_UNITS = new Set(['star', 'anomaly', 'nebula']);

const MIN_KG = 1;
const MAX_KG = 1000;

function pos(x) {
  return typeof x === 'number' && Number.isFinite(x) && x > 0;
}

function massKg(body) {
  return body.mass * (SOLAR_UNITS.has(body.type) ? SUN_KG : EARTH_KG);
}

function radiusKm(body) {
  return body.radius * (SOLAR_UNITS.has(body.type) ? SUN_KM : EARTH_KM);
}

export function escapeSpeed(body) {
  if (!body || !pos(body.mass) || !pos(body.radius)) return null;
  // A black hole's radius is its event horizon; the rounded data gives a speed just under c
  if (body.type === 'anomaly' && body.subtype === 'black-hole') return C_KMS;
  const v = Math.sqrt((2 * G * massKg(body)) / (radiusKm(body) * 1000)) / 1000;
  return Number.isFinite(v) && v < C_KMS ? v : null;
}

/* Cubes use edgeKm³; radius on a cube is the equal-volume sphere's. */
export function density(body) {
  if (!body || !pos(body.mass)) return null;
  let km3;
  if (body.shape === 'cube' && pos(body.edgeKm)) km3 = body.edgeKm ** 3;
  else if (pos(body.radius)) km3 = (4 / 3) * Math.PI * radiusKm(body) ** 3;
  else return null;
  // kg/km³ → g/cm³ is ×1e3 ÷ 1e15
  return (massKg(body) / km3) * 1e-12;
}

export function weights(g, baseKg) {
  const kgTo = baseKg * g;
  return { kgFrom: baseKg, kgTo, lbFrom: baseKg / KG_PER_LB, lbTo: kgTo / KG_PER_LB };
}

// Kopparapu et al. 2014, ApJL 787, L29: 1 Mearth. [SeffSun, a, b, c, d]
const HZ = {
  recentVenus: [1.776, 2.136e-4, 2.533e-8, -1.332e-11, -3.097e-15],
  runawayGreenhouse: [1.107, 1.332e-4, 1.580e-8, -8.308e-12, -1.931e-15],
  maximumGreenhouse: [0.356, 6.171e-5, 1.698e-9, -3.198e-12, -5.575e-16],
  earlyMars: [0.320, 5.547e-5, 1.526e-9, -2.874e-12, -5.011e-16],
};

function hzEdge([s, a, b, c, d], t, lum) {
  const seff = s + a * t + b * t ** 2 + c * t ** 3 + d * t ** 4;
  return Math.sqrt(lum / seff);
}

/* Null outside the fit's 2,600–7,200 K range; stars within 100 K of it use the edge temperature. */
export function habitableZone(body) {
  if (!body || body.type !== 'star' || !pos(body.luminosity) || !pos(body.temperature)) return null;
  if (body.temperature < 2500 || body.temperature > 7300) return null;
  const t = Math.min(Math.max(body.temperature, 2600), 7200) - 5780;
  const at = (k) => hzEdge(HZ[k], t, body.luminosity);
  return {
    conservative: [at('runawayGreenhouse'), at('maximumGreenhouse')],
    optimistic: [at('recentVenus'), at('earlyMars')],
  };
}

const SUPER = { '-': '⁻', 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹' };

function sci(x, sig) {
  const [mant, exp] = x.toExponential(sig - 1).split('e');
  return `${mant}×10${exp.replace('+', '').replace(/[-\d]/g, (ch) => SUPER[ch])}`;
}

/* Integers with commas from 10^sig up to 1e6, ×10ⁿ beyond, sig figs below; trim drops trailing zeros. */
function num(x, sig, trim = false) {
  if (typeof x !== 'number' || !Number.isFinite(x)) return null;
  // Rounded first, so 999.6 can't slip past the cutoffs into toPrecision's e+3 form
  const a = Number(Math.abs(x).toPrecision(sig));
  if (a >= 1e6 || (a > 0 && a < 1e-4)) return sci(x, sig);
  if (a >= 10 ** sig) return Math.round(x).toLocaleString('en-US');
  const s = x.toPrecision(sig);
  return trim && s.includes('.') ? s.replace(/\.?0+$/, '') : s;
}

const suffix = (s, u) => (s == null ? null : `${s}${u}`);

/* Every formatter returns null for missing or non-finite input. */
export function fmtGravity(g) {
  return suffix(num(g, 3), ' g');
}

export function fmtSpeed(kms) {
  return suffix(num(kms, 3), ' km/s');
}

/* Null for 0 or missing, so the caller can choose the airless wording. */
export function fmtPressure(bar) {
  if (!pos(bar)) return null;
  return `${num(bar, 3, true)} bar`;
}

export function fmtDensity(gcc) {
  return suffix(num(gcc, 3), ' g/cm³');
}

// Below 1, sig figs instead of a rounded 0 (supergiants pull under 0.001 g)
function whole(x) {
  const a = Math.abs(x);
  if (a >= 1e6) return sci(x, 3);
  if (a > 0 && a < 1) return num(x, 2, true);
  return Math.round(x).toLocaleString('en-US');
}

export function fmtWeight(g, baseKg) {
  if (!Number.isFinite(g) || !Number.isFinite(baseKg)) return null;
  const w = weights(g, baseKg);
  if (![w.kgTo, w.lbFrom, w.lbTo].every(Number.isFinite)) return null;
  return `${whole(w.kgFrom)}→${whole(w.kgTo)} kg | ${whole(w.lbFrom)}→${whole(w.lbTo)} lb`;
}

export function fmtBrightness(lsun) {
  return suffix(num(lsun, 2), '× Sol');
}

function au(x) {
  return x < 10 ? x.toFixed(2) : num(x, 3);
}

export function fmtAU(range) {
  const [a, b] = range ?? [];
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return `${au(a)}–${au(b)} AU`;
}

const STORE_KEY = 'gx-my-weight';
const DEFAULT = Object.freeze({ kg: NICE_KG, unit: 'kg', custom: false });

// Private modes can throw on any sessionStorage access, including the getter itself
function storage() {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

function load() {
  try {
    const raw = storage()?.getItem(STORE_KEY);
    if (!raw) return DEFAULT;
    const { kg, unit } = JSON.parse(raw);
    if (!pos(kg) || kg < MIN_KG || kg > MAX_KG || (unit !== 'kg' && unit !== 'lb')) return DEFAULT;
    return { kg, unit, custom: true };
  } catch {
    return DEFAULT;
  }
}

let current = load();
const listeners = new Set();

function commit(next) {
  current = next;
  try {
    const s = storage();
    if (next.custom) s?.setItem(STORE_KEY, JSON.stringify({ kg: next.kg, unit: next.unit }));
    else s?.removeItem(STORE_KEY);
  } catch {
    // memory only
  }
  for (const fn of [...listeners]) fn({ ...current });
}

export const myWeight = {
  get() {
    return { ...current };
  },
  /* Unit is 'kg' or 'lb'; returns false and changes nothing for input outside 1–1000 kg. */
  set(value, unit) {
    const n = typeof value === 'string' ? Number(value.trim()) : value;
    if (unit !== 'kg' && unit !== 'lb') return false;
    if (typeof n !== 'number' || !Number.isFinite(n)) return false;
    const kg = unit === 'lb' ? n * KG_PER_LB : n;
    if (kg < MIN_KG || kg > MAX_KG) return false;
    commit({ kg, unit, custom: true });
    return true;
  },
  reset() {
    commit(DEFAULT);
  },
  onChange(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};
