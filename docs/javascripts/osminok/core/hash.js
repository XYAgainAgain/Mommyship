import { Fn, vec2, vec3 } from 'three/tsl';

/* PCG RXS-M-XS (pcg-random.org) in integer math, so phone GPUs hash exactly like desktops.
   Never use three's rand(): it is a sin() hash, and phones round sin() badly. */
const pcg = (v) => {
  const s = v.mul(747796405).add(2891336453);
  const w = s.shiftRight(s.shiftRight(28).add(4)).bitXor(s).mul(277803737);
  return w.shiftRight(22).bitXor(w);
};

/* Through int first: a negative float converts to uint as 0 */
const U = (x) => x.toInt().toUint();
/* Top 24 bits only: a full uint rounds up to 1.0 in float32 */
const unit = (u) => u.shiftRight(8).toFloat().mul(1 / 16777216);

/* Inputs are whole-number cell ids (floor() them first); outputs are 0–1 */
export const hash11 = Fn(([x]) => unit(pcg(U(x)))).setLayout({
  name: 'osmHash11', type: 'float', inputs: [{ name: 'x', type: 'float' }],
});

export const hash21 = Fn(([p]) => unit(pcg(U(p.x).add(pcg(U(p.y)))))).setLayout({
  name: 'osmHash21', type: 'float', inputs: [{ name: 'p', type: 'vec2' }],
});

export const hash31 = Fn(([p]) => unit(pcg(U(p.x).add(pcg(U(p.y).add(pcg(U(p.z)))))))).setLayout({
  name: 'osmHash31', type: 'float', inputs: [{ name: 'p', type: 'vec3' }],
});

export const hash22 = Fn(([p]) => {
  const h = pcg(U(p.x).add(pcg(U(p.y))));
  return vec2(unit(h), unit(pcg(h)));
}).setLayout({ name: 'osmHash22', type: 'vec2', inputs: [{ name: 'p', type: 'vec2' }] });

export const hash33 = Fn(([p]) => {
  const h = pcg(U(p.x).add(pcg(U(p.y).add(pcg(U(p.z))))));
  const h2 = pcg(h);
  return vec3(unit(h), unit(h2), unit(pcg(h2)));
}).setLayout({ name: 'osmHash33', type: 'vec3', inputs: [{ name: 'p', type: 'vec3' }] });

/* JS twins of hash11 and hash21, bit-exact, for values the CPU and GPU must agree on */
const pcgJS = (v) => {
  const s = (Math.imul(v, 747796405) + 2891336453) >>> 0;
  const w = Math.imul((s >>> ((s >>> 28) + 4)) ^ s, 277803737) >>> 0;
  return ((w >>> 22) ^ w) >>> 0;
};
const unitJS = (u) => (u >>> 8) / 16777216;
export const hash11JS = (x) => unitJS(pcgJS(Math.trunc(x) >>> 0));
export const hash21JS = (x, y) => unitJS(pcgJS(((Math.trunc(x) >>> 0) + pcgJS(Math.trunc(y) >>> 0)) >>> 0));

export function mulberry32(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* FNV-1a */
export function hashString(str) {
  let h = 0x811C9DC5;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 0x01000193);
  return h >>> 0;
}
