import { Matrix3 } from 'three';
import { createRng, hashString } from './rng.js';

export const TWO_PI = Math.PI * 2;
export const ORBIT_RADIUS = [null, [5, 10], [2, 4], [1, 2]];
const ECC_SIGMA    = [0, 0.08, 0.015, 0.015];
const ECC_MAX      = [0, 0.5,  0.06,  0.06];
/* Planets: Gaussian centered at 30° σ10°; moons: half-Gaussian σ5° with ±15° cap */
const INCL_SIGMA   = [0, 10,   5,     5];
const INCL_CENTER  = [0, 30,   0,     0];
const INCL_MIN     = [0, 5,    0,     0];
const INCL_MAX     = [0, 60,   15,    15];
const ORBIT_PERIOD = [null, [30, 90], [15, 45], [8, 25]];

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

/* Probabilistically lock a period ratio toward a simple integer resonance */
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

  /* Planets: Gaussian centered at 30°; moons: half-Gaussian clustered near zero */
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

export function solveKepler(M, e) {
  let E = M + e * Math.sin(M);
  for (let j = 0; j < 8; j++) {
    const dE = (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
    E -= dE;
    if (Math.abs(dE) < 1e-6) break;
  }
  return E;
}

/* Matrix3.set takes row-major inputs, while the orbit shader reads column-major elements. */
export function orbitMatrix(omega, Omega, incl) {
  const cw = Math.cos(omega), sw = Math.sin(omega);
  const cO = Math.cos(Omega), sO = Math.sin(Omega);
  const cI = Math.cos(incl),  sI = Math.sin(incl);
  const m = new Matrix3();
  m.set(
    cO*cw - sO*sw*cI,  -cO*sw - sO*cw*cI,  0,
    sw*sI,              cw*sI,               0,
    sO*cw + cO*sw*cI,   -sO*sw + cO*cw*cI,  0
  );
  return m;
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
  /* Exclude endpoint neighborhoods so the line's own terminals don't self-block */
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

/* XZ ellipse point at eccentric anomaly E — same rotation chain as orbitalOffset */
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

/* Differential rotation; mirrors tsl/vert/galaxy-disk.tsl.js */
export function angularSpeed(radius) {
  const coreBoost = 0.30 * Math.exp(-radius * 0.05);
  return 0.06 + 0.008 / (radius + 60) + coreBoost;
}

/* Out-param variant for per-frame callers (ships) — avoids per-frame object churn. */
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
