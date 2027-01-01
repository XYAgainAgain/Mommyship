import { createRng, hashString } from './rng.js';
import { AU_KM, lapSeconds } from './body-physics.js';

export { AU_KM };
export const TWO_PI = Math.PI * 2;
export const ORBIT_RADIUS = [null, [5, 10], [2, 4], [1, 2]];
const ECC_SIGMA    = [0, 0.08, 0.015, 0.015];
const ECC_MAX      = [0, 0.5,  0.06,  0.06];
/* Degrees */
const INCL_SIGMA   = [0, 10,   5,     5];
const INCL_CENTER  = [0, 30,   0,     0];
const INCL_MIN     = [0, 5,    0,     0];
const INCL_MAX     = [0, 60,   15,    15];
const ORBIT_PERIOD = [null, [30, 90], [15, 45], [8, 25]];
const YEAR_S = 365.25 * 86400;
/* Map seconds per Earth year */
const YEAR_ON_MAP = 300;

function rayleighSample(rng, sigma) {
  return sigma * Math.sqrt(-2 * Math.log(1 - rng.next()));
}

const RESONANCES = [
  { ratio: 2,     weight: 0.35 },
  { ratio: 3/2,   weight: 0.30 },
  { ratio: 5/3,   weight: 0.15 },
  { ratio: 4,     weight: 0.10 },
  { ratio: 5/2,   weight: 0.10 }
];

export function nudgeToResonance(ratio, rng, strength) {
  let best = null, bestDist = Infinity;
  for (const r of RESONANCES) {
    const dist = Math.abs(ratio - r.ratio);
    if (dist < bestDist) { bestDist = dist; best = r; }
  }
  if (rng.next() > best.weight) return ratio;
  return ratio + (best.ratio - ratio) * (strength || 0.6);
}

export function generateOrbitalDefaults(bodyId, depth) {
  const d = Math.min(depth, 3);
  const rng = createRng(hashString(bodyId));
  const [rMin, rMax] = ORBIT_RADIUS[d];
  const [pMin, pMax] = ORBIT_PERIOD[d];

  const rawIncl = d >= 2
    ? Math.abs(rng.gauss()) * INCL_SIGMA[d]
    : INCL_CENTER[d] + rng.gauss() * INCL_SIGMA[d];
  const incl = Math.max(INCL_MIN[d], Math.min(rawIncl, INCL_MAX[d])) * (Math.PI / 180);

  return {
    a: rMin + (rMax - rMin) * rng.next(),
    e: Math.min(rayleighSample(rng, ECC_SIGMA[d]), ECC_MAX[d]),
    incl,
    omega: rng.next() * TWO_PI,
    Omega: rng.next() * TWO_PI,
    M0: rng.next() * TWO_PI,
    period: pMin + (pMax - pMin) * rng.next()
  };
}

export function compareOrbits(bodies) {
  return (a, b) => {
    const aS = bodies[a.id]?.type === 'station' ? 1 : 0;
    const bS = bodies[b.id]?.type === 'station' ? 1 : 0;
    if (aS !== bS) return aS - bS;
    const aO = bodies[a.id]?.orbital?.order ?? a.orbital.a;
    const bO = bodies[b.id]?.orbital?.order ?? b.orbital.a;
    return aO - bO;
  };
}

/* Semi-major axis; null unless it gives a usable lap */
export function realOrbitKm(body, parent) {
  const orb = body.orbital;
  const km = body.type === 'planet' ? orb?.au * AU_KM : body.type === 'moon' ? orb?.km : null;
  if (!(km > 0 && body.mass > 0 && parent?.mass > 0)) return null;
  const lap = keplerPeriod(km, body, parent);
  return lap > 0 && lap < Infinity ? km : null;
}

/* Map seconds */
export function keplerPeriod(km, body, parent) {
  return lapSeconds(km, body, parent) * YEAR_ON_MAP / YEAR_S;
}

export function logSpread(kms, lo, hi) {
  const min = Math.log(Math.min(...kms)), max = Math.log(Math.max(...kms));
  return kms.map(km => max > min ? lo + (hi - lo) * (Math.log(km) - min) / (max - min) : lo);
}

/* Takes { a, size, fixed } sorted by a. Fixed orbits never move; the outermost grows if the gaps can't fit. */
export function spaceOrbits(orbits, margin) {
  const offsets = [];
  orbits.forEach((o, i) => {
    offsets.push(i ? offsets[i - 1] + orbits[i - 1].size + o.size + margin : 0);
  });

  /* Pool adjacent violators */
  const blocks = [];
  orbits.forEach((o, i) => {
    if (o.fixed) return;
    let block = { sum: o.a - offsets[i], ids: [i] };
    while (blocks.length && blocks.at(-1).sum / blocks.at(-1).ids.length > block.sum / block.ids.length) {
      const prev = blocks.pop();
      block = { sum: prev.sum + block.sum, ids: [...prev.ids, ...block.ids] };
    }
    blocks.push(block);
  });
  const slack = orbits.map((o, i) => o.a - offsets[i]);
  const free = blocks.flatMap(b => b.ids);
  const lo = slack[free[0]], hi = slack[free.at(-1)];
  for (const { sum, ids } of blocks) {
    for (const i of ids) slack[i] = Math.max(lo, Math.min(hi, sum / ids.length));
  }

  for (const i of free) {
    const below = orbits.findLastIndex((o, j) => o.fixed && j < i);
    const above = orbits.findIndex((o, j) => o.fixed && j > i);
    const [start, startOffset] = below < 0 ? [0, -orbits[0].size] : [orbits[below].a, offsets[below]];
    slack[i] = Math.max(slack[i], start - startOffset);
    if (above < 0) continue;
    const span = orbits[above].a - start, need = offsets[above] - startOffset;
    /* Between fixed orbits too close for every gap, the gaps shrink in proportion */
    slack[i] = need > span ? start + (offsets[i] - startOffset) * span / need - offsets[i]
      : Math.min(slack[i], slack[above]);
  }
  return orbits.map((o, i) => o.fixed ? o.a : slack[i] + offsets[i]);
}

export function solveKepler(M, e) {
  let E = M + e * Math.sin(M);
  for (let j = 0; j < 8; j++) {
    const dE = (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
    E -= dE;
    if (Math.abs(dE) < 1e-6) break;
  }
  return E;
}

/* elements run column by column, as in a Three.js Matrix3 */
export function orbitMatrix(omega, Omega, incl) {
  const cw = Math.cos(omega), sw = Math.sin(omega);
  const cO = Math.cos(Omega), sO = Math.sin(Omega);
  const cI = Math.cos(incl),  sI = Math.sin(incl);
  return {
    elements: [
      cO*cw - sO*sw*cI,   sw*sI,  sO*cw + cO*sw*cI,
      -cO*sw - sO*cw*cI,  cw*sI,  -sO*sw + cO*cw*cI,
      0,                  0,      0
    ]
  };
}

export function pointSegDist(p, a, b) {
  const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
  const t = Math.max(0, Math.min(1,
    ((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / (abx * abx + aby * aby + abz * abz || 1)));
  return Math.hypot(a.x + abx * t - p.x, a.y + aby * t - p.y, a.z + abz * t - p.z);
}

export function lineHitsSphere(from, to, center, radius) {
  const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z;
  const fx = from.x - center.x, fy = from.y - center.y, fz = from.z - center.z;
  const a = dx * dx + dy * dy + dz * dz;
  const b = 2 * (fx * dx + fy * dy + fz * dz);
  const c = fx * fx + fy * fy + fz * fz - radius * radius;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return false;
  const sq = Math.sqrt(disc);
  const t1 = (-b - sq) / (2 * a), t2 = (-b + sq) / (2 * a);
  /* The bodies at the line's ends don't block it */
  return (t1 > 0.05 && t1 < 0.95) || (t2 > 0.05 && t2 < 0.95) || (t1 < 0.05 && t2 > 0.95);
}

export function orbitalOffsetInto(orb, time, out) {
  const M = orb.M0 + (TWO_PI / orb.period) * time;
  const E = solveKepler(M, orb.e);
  const px = orb.a * (Math.cos(E) - orb.e);
  const py = orb.a * Math.sqrt(1 - orb.e * orb.e) * Math.sin(E);
  const cw = Math.cos(orb.omega), sw = Math.sin(orb.omega);
  const ci = Math.cos(orb.incl),  si = Math.sin(orb.incl);
  const cO = Math.cos(orb.Omega), sO = Math.sin(orb.Omega);
  out.x = (cO * cw - sO * sw * ci) * px + (-cO * sw - sO * cw * ci) * py;
  out.y = sw * si * px + cw * si * py;
  out.z = (sO * cw + cO * sw * ci) * px + (-sO * sw + cO * cw * ci) * py;
  return out;
}

export function orbitalOffset(orb, time) {
  return orbitalOffsetInto(orb, time, { x: 0, y: 0, z: 0 });
}

/* E is the eccentric anomaly; mirrors orbitalOffsetInto */
export function orbitalPointXZ(orb, E) {
  const px = orb.a * (Math.cos(E) - orb.e);
  const py = orb.a * Math.sqrt(1 - orb.e * orb.e) * Math.sin(E);
  const cw = Math.cos(orb.omega), sw = Math.sin(orb.omega);
  const ci = Math.cos(orb.incl);
  const cO = Math.cos(orb.Omega), sO = Math.sin(orb.Omega);
  return {
    x: (cO * cw - sO * sw * ci) * px + (-cO * sw - sO * cw * ci) * py,
    z: (sO * cw + cO * sw * ci) * px + (-sO * sw + cO * cw * ci) * py
  };
}

/* rad/s, the outer nebulae's orbit, so the light map turns with the clouds that cast it */
export const LIGHT_SPEED = 0.06;

/* Mirrors tsl/vert/galaxy-disk.tsl.js */
export function angularSpeed(radius) {
  const coreBoost = 0.30 * Math.exp(-radius * 0.05);
  return 0.06 + 0.008 / (radius + 60) + coreBoost;
}

export function canonicalToRotatedInto(out, cx, cz, rotationTime) {
  const r = Math.sqrt(cx * cx + cz * cz);
  if (r < 0.001) { out.x = cx; out.z = cz; return out; }
  const angle = angularSpeed(r) * rotationTime;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  out.x = cx * cos - cz * sin;
  out.z = cx * sin + cz * cos;
  return out;
}

export function canonicalToRotated(cx, cz, rotationTime) {
  return canonicalToRotatedInto({ x: 0, z: 0 }, cx, cz, rotationTime);
}

export function rotatedToCanonical(rx, rz, rotationTime) {
  const r = Math.sqrt(rx * rx + rz * rz);
  if (r < 0.001) return { x: rx, z: rz };
  const angle = -(angularSpeed(r) * rotationTime);
  const cos = Math.cos(angle), sin = Math.sin(angle);
  return { x: rx * cos - rz * sin, z: rx * sin + rz * cos };
}
