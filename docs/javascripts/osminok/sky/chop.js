/*
MIT License. Portions derived from GarrettGunnell/Water, Copyright (c) 2023 Garrett Gunnell,
and from gasgiant/FFT-Ocean, Copyright (c) 2020 Ivan Pensionerov.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
import * as THREE from 'three/webgpu';
import {
  Fn, float, int, vec2, vec4, ivec2, uniform, renderGroup, texture, textureLoad, textureStore, workgroupArray, workgroupBarrier,
  workgroupId, localId, sin, cos, sqrt, floor, exp, max, clamp,
} from 'three/tsl';
import { mulberry32 } from '../core/index.js';

const N = 256;
const LOG_N = 8;
const G = 9.81;
// s of sea clock before the field repeats; every ω is a whole multiple of 2π over it, so the wrap is exact
const REPEAT_S = 1000;
const W0 = (2 * Math.PI) / REPEAT_S;

/* JONSWAP over ω (rad/s) for wind U (m/s) and fetch F (m), after Hasselmann et al. 1973 */
function jonswap(omega, U, F, gamma = 3.3) {
  const alpha = 0.076 * ((G * F) / (U * U)) ** -0.22;
  const wp = 22 * ((U * F) / (G * G)) ** -0.33;
  const sigma = omega <= wp ? 0.07 : 0.09;
  const r = Math.exp(-((omega - wp) ** 2) / (2 * sigma * sigma * wp * wp));
  return { s: (alpha * G * G / omega ** 5) * Math.exp(-1.25 * (wp / omega) ** 4) * gamma ** r, alpha, wp };
}

/* Normalization of cos^2s(θ/2) over θ, the polynomial fit from gasgiant/FFT-Ocean */
function norm2s(s) {
  return s < 5
    ? -0.000564 * s ** 4 + 0.00776 * s ** 3 - 0.044 * s ** 2 + 0.192 * s + 0.163
    : -4.8e-8 * s ** 4 + 1.07e-5 * s ** 3 - 9.53e-4 * s ** 2 + 0.059 * s + 0.393;
}

function spread(theta, omega, wp, { angle, blend, swell }) {
  const r = omega / wp;
  const s = (r > 1 ? 9.77 * r ** -2.5 : 6.97 * r ** 5) + 16 * Math.tanh(Math.min(r, 20)) * swell * swell;
  const lobe = norm2s(s) * Math.abs(Math.cos(0.5 * (theta - angle))) ** (2 * s);
  return (1 - blend) * (2 / Math.PI) * Math.cos(theta) ** 2 + blend * lobe;
}

/* h0(k) and conj h0(−k) per texel (rgba32float) for one cascade of length L m, band kLo–kHi rad/m, at unit
   scale. Deep water: ω = √(gk). Returns the data and the height σ (m) the band holds. */
export function chopSpectrum({ L, kLo, kHi, U = 72.5, F = 1e5, seed = 1, seas }) {
  const rng = mulberry32(seed * 7919 + 13);
  const gauss = new Float32Array(N * N * 2);
  for (let i = 0; i < gauss.length; i += 2) {
    const u1 = Math.max(rng(), 1e-7), u2 = rng();
    const R = Math.sqrt(-2 * Math.log(u1));
    gauss[i] = R * Math.cos(2 * Math.PI * u2);
    gauss[i + 1] = R * Math.sin(2 * Math.PI * u2);
  }
  const dk = (2 * Math.PI) / L;
  const h0 = new Float32Array(N * N * 2);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const kx = (x - N / 2) * dk, kz = (y - N / 2) * dk;
      const k = Math.hypot(kx, kz);
      if (k < kLo || k > kHi) continue;
      const omega = Math.sqrt(G * k);
      const theta = Math.atan2(kz, kx);
      let S = 0;
      for (const sea of seas) {
        const j = jonswap(omega, U, F);
        S += sea.scale * j.s * spread(theta, omega, j.wp, sea);
      }
      const amp = Math.sqrt(((2 * S * (G / (2 * omega))) / k) * dk * dk);
      const o = (y * N + x) * 2;
      h0[o] = gauss[o] * amp;
      h0[o + 1] = gauss[o + 1] * amp;
    }
  }
  const data = new Float32Array(N * N * 4);
  let variance = 0;
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const o = (y * N + x) * 2, c = ((((N - y) % N) * N + ((N - x) % N)) * 2);
      data.set([h0[o], h0[o + 1], h0[c], -h0[c + 1]], (y * N + x) * 4);
      variance += h0[o] * h0[o] + h0[o + 1] * h0[o + 1];
    }
  }
  // The real field pairs each texel with its partner, so its variance is twice the summed |h0|²
  return { data, sigma: Math.sqrt(2 * variance) };
}

const tex32 = (data) => {
  const t = new THREE.DataTexture(data, N, N, THREE.RGBAFormat, THREE.FloatType);
  t.needsUpdate = true;
  return t;
};
const store = (type, mips) => {
  const t = new THREE.StorageTexture(N, N);
  t.type = type;
  t.format = THREE.RGBAFormat;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  if (mips) {
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
  } else {
    t.minFilter = t.magFilter = THREE.NearestFilter;
  }
  return t;
};

const cmul = (a, b) => vec2(a.x.mul(b.x).sub(a.y.mul(b.y)), a.x.mul(b.y).add(a.y.mul(b.x)));

/* Inverse FFT of one 256-wide line held as vec4 = two complex numbers, one per thread. The
   self-sorting butterfly needs no bit reversal; the stage loop unrolls in JS. */
function lineFFT(value, index) {
  const buf = [workgroupArray('vec4', N), workgroupArray('vec4', N)];
  buf[0].element(index).assign(value);
  workgroupBarrier();
  let flag = 0;
  for (let s = 0; s < LOG_N; s++) {
    const b = int(N >> (s + 1));
    const w = index.div(b).mul(b);
    const i = w.add(index).bitAnd(int(N - 1));
    const a = float(w).mul((2 * Math.PI) / N);
    const tw = vec2(cos(a), sin(a));
    const v = buf[flag].element(i.add(b));
    const u = buf[flag].element(i);
    buf[1 - flag].element(index).assign(u.add(vec4(cmul(tw, v.xy), cmul(tw, v.zw))));
    flag = 1 - flag;
    workgroupBarrier();
  }
  return buf[flag].element(index);
}

/* One FFT chop cascade on WebGPU compute: L m of periodic sea, sampled at rest coordinates. `update(seaDt)`
   advances its sea clock; `run(renderer)` evolves, transforms, and assembles the maps once a frame. */
export function createChop({ L = 240, kLo = (2 * Math.PI) / 30, kHi = (2 * Math.PI) / 3.75, seed = 1, seas = null, mipEvery = 1 } = {}) {
  const spectrumOf = (sd) => chopSpectrum({
    L, kLo, kHi, seed: sd,
    seas: seas ?? [{ scale: 1, angle: 0, blend: 0.5, swell: 0.25 }, { scale: 0.35, angle: -0.25, blend: 0.5, swell: 0.25 }],
  });
  let spec = spectrumOf(seed);
  let h0 = tex32(spec.data);
  // The row passes' h0 reads, so a reseed swaps in a fresh texture: a DataTexture written after its first compute
  // use is not uploaded again
  const h0Nodes = [];
  const S = [store(THREE.FloatType, false), store(THREE.FloatType, false)];
  const T = [store(THREE.FloatType, false), store(THREE.FloatType, false)];
  const disp = store(THREE.HalfFloatType, true);
  const deriv = store(THREE.HalfFloatType, true);
  const foam = [store(THREE.HalfFloatType, true), store(THREE.HalfFloatType, true)];
  const u = {
    time: uniform(0), // s of sea clock, wrapped at REPEAT_S
    amp: uniform(1), // m of σ the band holds
    lambda: uniform(0.7), // choppiness, a fold budget
    dt: uniform(0), // s of sea clock this frame
    bias: uniform(0.95), // foam grows where the cascade's Jacobian is below this
    grow: uniform(6), // foam per s per unit below the bias
    decay: uniform(0.5), // 1/s of sea clock
    norm: uniform(1 / Math.max(spec.sigma, 1e-9)), // turns the unit-scale field into σ 1
  };
  for (const v of Object.values(u)) v.setGroup(renderGroup);

  // Rows: evolve h0 to the sea clock, pack the eight real fields as four complex lanes, and transform along x
  const rowPass = (layer) => Fn(() => {
    const x = int(localId.x), y = int(workgroupId.y);
    const h = textureLoad(h0, ivec2(x, y));
    h0Nodes.push(h);
    const k = vec2(float(x).sub(N / 2), float(y).sub(N / 2)).mul((2 * Math.PI) / L);
    const kl = max(k.length(), 1e-4);
    const ph = floor(sqrt(kl.mul(G)).div(W0)).mul(W0).mul(u.time);
    const e = vec2(cos(ph), sin(ph));
    // e^{−iωt} on h0(k) carries the wave along +k
    const ht = cmul(h.xy, vec2(e.x, e.y.negate())).add(cmul(h.zw, e)).mul(u.amp.mul(u.norm));
    const ih = vec2(ht.y.negate(), ht.x);
    const r = k.div(kl);
    let lanes;
    if (layer === 0) {
      const dx = ih.mul(r.x), dz = ih.mul(r.y), dy = ht, dzx = ht.mul(r.x.mul(k.y)).negate();
      lanes = vec4(dx.x.sub(dz.y), dx.y.add(dz.x), dy.x.sub(dzx.y), dy.y.add(dzx.x));
    } else {
      const yx = ih.mul(k.x), yz = ih.mul(k.y), xx = ht.mul(r.x.mul(k.x)).negate(), zz = ht.mul(r.y.mul(k.y)).negate();
      lanes = vec4(yx.x.sub(yz.y), yx.y.add(yz.x), xx.x.sub(zz.y), xx.y.add(zz.x));
    }
    textureStore(T[layer], ivec2(x, y), lineFFT(lanes, x));
  })().compute([1, N, 1], [N]);

  const colPass = (layer) => Fn(() => {
    const y = int(localId.x), x = int(workgroupId.y);
    textureStore(S[layer], ivec2(x, y), lineFFT(textureLoad(T[layer], ivec2(x, y)), y));
  })().compute([1, N, 1], [N]);

  // Sign fix for the centered spectrum, then the maps and the foam memory, which ping-pongs
  const assemble = (from, to) => Fn(() => {
    const x = int(localId.x).add(int(workgroupId.x).mul(8)), y = int(localId.y).add(int(workgroupId.y).mul(8));
    const p = ivec2(x, y);
    const sign = float(x.add(y).bitAnd(int(1))).mul(-2).add(1);
    const a = textureLoad(S[0], p).mul(sign), b = textureLoad(S[1], p).mul(sign);
    const lx = a.x.mul(u.lambda), lz = a.y.mul(u.lambda), dzx = a.w.mul(u.lambda);
    const dxx = b.z.mul(u.lambda), dzz = b.w.mul(u.lambda);
    const J = dxx.add(1).mul(dzz.add(1)).sub(dzx.mul(dzx));
    textureStore(disp, p, vec4(lx, a.z, lz, dzx));
    textureStore(deriv, p, vec4(b.x, b.y, dxx, dzz));
    const old = textureLoad(foam[from], p).x;
    // The exact step toward the steady state, so a long frame or a time jump settles without overshoot
    const decay = max(u.decay, 1e-4);
    const e = exp(decay.mul(u.dt).negate());
    const next = old.mul(e).add(u.grow.div(decay).mul(e.oneMinus()).mul(max(u.bias.sub(J), 0)));
    textureStore(foam[to], p, vec4(clamp(next, 0, 8), J, 0, 1));
  })().compute([N / 8, N / 8, 1], [8, 8]);

  const passes = [rowPass(0), rowPass(1), colPass(0), colPass(1)];
  const swap = [assemble(0, 1), assemble(1, 0)];
  // Every sampling node of the foam, so the frame's swap reaches each material
  const foamNodes = [];
  const mipped = [disp, deriv, ...foam];
  let flip = 0, clock = 0, frame = 0;

  return {
    L,
    uniforms: u,
    get sigmaUnit() { return spec.sigma; },
    textures: { get h0() { return h0; }, S, disp, deriv, foam },
    /* Foam sampled at `uv` and mip `lod`, (foam, J, 0, 1); its texture swaps each frame */
    foamAt(uv, lod) {
      const n = texture(foam[1 - flip], uv).level(lod);
      foamNodes.push(n);
      return n;
    },
    /* `seaDt` may be negative after a jump back in time; the foam then holds */
    update(seaDt) {
      clock = (((clock + seaDt) % REPEAT_S) + REPEAT_S) % REPEAT_S;
      u.time.value = clock;
      u.dt.value = Math.max(seaDt, 0);
    },
    /* Sets the sea clock (s), so a new cascade starts in step with the sea */
    setClock(t) {
      clock = ((t % REPEAT_S) + REPEAT_S) % REPEAT_S;
      u.time.value = clock;
    },
    reseed(sd) {
      const old = h0;
      spec = spectrumOf(sd);
      h0 = tex32(spec.data);
      for (const n of h0Nodes) n.value = h0;
      u.norm.value = 1 / Math.max(spec.sigma, 1e-9);
      old.dispose();
    },
    run(renderer) {
      // `mipEvery` above 1 trades the mesh's far motion rate for cost; keep it odd so both foam buffers take turns
      const mips = frame++ % mipEvery === 0;
      for (const t of mipped) t.mipmapsAutoUpdate = mips;
      renderer.compute([...passes, swap[flip]]);
      for (const n of foamNodes) n.value = foam[1 - flip];
      flip = 1 - flip;
    },
    /* r184 has no compileComputeAsync: a zero-workgroup dispatch builds each pipeline and runs no invocation */
    compile(renderer) {
      renderer.compute([...passes, ...swap], [0, 0, 0]);
      return renderer.backend.device.queue.onSubmittedWorkDone();
    },
    dispose() {
      for (const t of [h0, ...S, ...T, disp, deriv, ...foam]) t.dispose();
      for (const c of [...passes, ...swap]) c.dispose?.();
    },
  };
}

export const CHOP_N = N;
