import { uniform, renderGroup, vec3, floor, fract, exp, dot, sin, smoothstep, screenSize } from 'three/tsl';
import { uViewM, uTextDist, cycles, hash33, TAU } from '../core/index.js';

/* Mirrors the galaxy map's twinkle field (docs/galaxy/background.js), drawn per pixel so the far quad's clouds cover it */
export const STARS = {
  bright: uniform(1).setGroup(renderGroup),
};

// Mirrors STAR_PALETTE in docs/galaxy/background.js
const PALETTE = [
  [1.0, 1.0, 1.0, 5], [0.863, 0.902, 1.0, 2], [0.667, 0.749, 1.0, 1], [1.0, 0.957, 0.91, 2],
  [1.0, 0.929, 0.592, 1.5], [1.0, 0.769, 0.42, 1], [1.0, 0.604, 0.361, 0.5],
];
const TOTAL = PALETTE.reduce((s, c) => s + c[3], 0);
const CUTS = PALETTE.map((_, i) => PALETTE.slice(0, i + 1).reduce((s, c) => s + c[3], 0) / TOTAL);

/* `cell` in direction units (rise per m ahead), `odds` the share of cells holding a star, `px` its core radius range */
const LAYERS = [
  { cell: 0.008, odds: 0.16, px: [0.5, 1.0], gain: 0.5, seed: 3 },
  { cell: 0.03, odds: 0.3, px: [0.8, 1.8], gain: 1.2, seed: 7 },
];

/* `v` is a ray scaled so z is −1 (rayDir) */
export function starsAt(v) {
  // Direction units per device pixel on the text plane
  const pxDir = uViewM.div(uTextDist).div(screenSize.y);
  let sum = vec3(0);
  for (const L of LAYERS) {
    const p = v.xy.div(L.cell);
    const ip = floor(p);
    const h = hash33(vec3(ip, L.seed));
    const k = hash33(vec3(ip, L.seed + 1));
    // Centers stay 0.2 cells off the edges, so no neighbor cell is read
    const off = fract(p).sub(h.xy.mul(0.6).add(0.2)).mul(L.cell).div(pxDir);
    const r = h.z.mul(L.px[1] - L.px[0]).add(L.px[0]);
    const core = exp(dot(off, off).div(r.mul(r)).negate());
    let col = vec3(...PALETTE[0].slice(0, 3));
    for (let i = 1; i < PALETTE.length; i++) col = k.x.greaterThan(CUTS[i - 1]).select(vec3(...PALETTE[i].slice(0, 3)), col);
    const twinkle = sin(fract(cycles(0.7).add(k.y)).mul(TAU)).mul(0.22).add(0.78);
    const lit = k.z.mul(0.7).add(0.3).mul(twinkle).mul(smoothstep(1 - L.odds - 0.02, 1 - L.odds, fract(h.z.mul(61.7))));
    sum = sum.add(col.mul(core.mul(lit).mul(L.gain)));
  }
  return sum.mul(STARS.bright);
}
