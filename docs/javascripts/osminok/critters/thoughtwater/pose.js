/* The bell's contraction wave and shape are adapted from Aurelia by Holtsetio (MIT),
   https://github.com/holtsetio/aurelia, src/medusaBellFormula.js.

   MIT License

   Copyright (c) 2025 Holtsetio

   Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
   documentation files (the "Software"), to deal in the Software without restriction, including without limitation
   the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to
   permit persons to whom the Software is furnished to do so, subject to the following conditions:

   The above copyright notice and this permission notice shall be included in all copies or substantial portions of
   the Software.

   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO
   THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
   AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
   TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
   SOFTWARE. */
import {
  cos, cross, exp, float, fract, length, mix, round, select, sin, smoothstep, step, uniform, vec2, vec3,
} from 'three/tsl';
import { uCycle, cycles, CURRENT, PERIOD, TAU } from '../../core/index.js';
import { bandFade, faded, lane, residentCell, residentPitch, rot2 } from '../common.js';

/* Rise to full contraction over this share of a pulse, relax over the rest */
const SNAP = 0.3;
const PATH_HZ = [1 / 37, 1 / 29, 1 / 43];
const hzOf = (hz) => Math.round(hz * PERIOD) / PERIOD;
/* The margin's zenith as a uniform: a literal 1 makes all-literal math in bellLocal, which Firefox's WGSL rejects */
const uRim = uniform(1);

/* sin and its time derivative (per s) for a whole-turns oscillator */
function osc(hz, phase) {
  const a = fract(cycles(hz).add(phase)).mul(TAU);
  return { s: sin(a), v: cos(a).mul(TAU * hzOf(hz)) };
}

/* 0 relaxed, 1 fully contracted */
export function contraction(p) {
  const fast = p.lessThan(SNAP);
  const q = select(fast, p.mul(0.5 / SNAP), p.sub(SNAP).mul(0.5 / (1 - SNAP)).add(0.5));
  const e = cos(q.mul(TAU)).mul(-0.5).add(0.5);
  const slope = select(fast, float(0.5 / SNAP), float(0.5 / (1 - SNAP)));
  return { e, de: sin(q.mul(TAU)).mul(Math.PI).mul(slope) };
}

/* Slots: aA group seed xy, group dist m, group swim m/s · aB member offset xyz m, bell radius m
   aC path phases xyz, pulse phase · aD kind, pulse Hz, group, signal phase · aE margin m, path amp m, spin phase, rise m/s */
export function makePose({ A, B, C, D, E }, U, shared) {
  const kind = D.x;
  const inspecting = step(-0.5, U.inspect);
  const mine = step(U.inspect.sub(D.z).abs(), 0.5);
  const dist = A.z, margin = E.x;
  const resident = residentCell(A.xy, residentPitch(dist, margin), U.castSalt, U, U.cam.y);
  const at = lane({ seed: A.xy, dist, speed: A.w.mul(U.speed), marginX: margin, marginY: margin,
    resident, cam: U.cam, follow: U.follow });
  const anchor = mix(vec3(at.x, at.y, at.z), U.win, inspecting);
  const phase = (key) => resident.roll(key).mul(inspecting.oneMinus());
  const xPhase = C.x.add(phase(4)), yPhase = C.y.add(phase(5)), zPhase = C.z.add(phase(6));
  const pulsePhase = C.w.add(phase(7));
  const ox = osc(PATH_HZ[0], xPhase), oy = osc(PATH_HZ[1], yPhase), oz = osc(PATH_HZ[2], zPhase);
  const rise = osc(PATH_HZ[2], phase(8));
  const riseAmp = E.w.div(TAU * hzOf(PATH_HZ[2])).mul(inspecting.oneMinus());
  const amp = E.y;
  const wander = vec3(ox.s, oy.s.mul(0.6), oz.s).mul(amp).add(vec3(0, rise.s.mul(riseAmp), 0));
  const wanderV = vec3(ox.v, oy.v.mul(0.6), oz.v).mul(amp).add(vec3(0, rise.v.mul(riseAmp), 0));

  const hz = D.y.mul(U.pulseRate);
  const turns = round(hz.mul(PERIOD));
  const hzR = turns.div(PERIOD);
  const purple = step(1.5, kind);
  const stutter = sin(fract(cycles(0.23).add(pulsePhase.mul(3))).mul(TAU)).mul(0.07).mul(purple);
  const pulse = fract(uCycle.mul(turns).add(pulsePhase).add(stutter));
  const { e, de } = contraction(pulse);
  const eV = de.mul(hzR);

  const own = wanderV.add(vec3(mix(at.swim, A.w.mul(U.speed), inspecting), E.w.mul(inspecting), 0));
  const lean = own.div(length(own).add(0.12));
  const wob = vec3(osc(1 / 13, yPhase).s, 0, osc(1 / 17, xPhase).s).mul(0.18);
  const up = normalizeSafe(lean.mul(0.75).add(wob).add(vec3(0, 1, 0)));
  const xh = normalizeSafe(cross(vec3(0, 0, 1), up));
  const zh = cross(xh, up);

  const R = B.w.mul(resident.roll(9).sub(0.5).mul(0.3).mul(inspecting.oneMinus()).add(1));
  const bob = up.mul(e.mul(R).mul(0.35));
  const offset = rot2(vec2(B.x, B.z), phase(10).mul(TAU));
  const center = anchor.add(vec3(offset.x, B.y, offset.y)).add(wander).add(bob);
  const surgeV = CURRENT.surge.mul(TAU).mul(round(CURRENT.surgeHz.mul(PERIOD)).div(PERIOD))
    .mul(cos(fract(cycles(CURRENT.surgeHz).add(mix(at.y, U.win.y, inspecting).div(CURRENT.surgeLen))).mul(TAU)));
  /* Body velocity relative to the water around it, m/s; the drift cancels */
  const waterRel = vec3(surgeV.mul(U.follow.oneMinus()), 0, 0).sub(own).sub(up.mul(eV.mul(R).mul(0.35)));

  const band = faded(bandFade(center.y.negate(), U.band), shared).mul(resident.fade);
  const fade = mix(band, mine, inspecting);
  const on = select(inspecting.greaterThan(0.5), mine, fade.greaterThan(0.002).select(1, 0));
  const flare = signal(D.w.add(phase(11)), kind);
  const spin = fract(cycles(0.021).add(E.z).add(phase(12))).mul(TAU);
  return { kind, purple, R, pulse, e, eV, up, xh, zh, center, waterRel, fade, on, flare, spin, lobes: lobesOf(kind), lobeDepth: lobeDepthOf(kind) };
}

export const normalizeSafe = (v) => v.div(length(v).max(1e-5));

/* A thought hops member to member; phase holds each member's delay */
export function signal(phase, kind) {
  const hz = select(kind.lessThan(0.5), float(1 / 7), select(kind.lessThan(1.5), float(1 / 13), float(1 / 9)));
  const x = fract(cycles(hz).add(phase));
  return smoothstep(0, 0.015, x).mul(smoothstep(0.015, 0.16, x).oneMinus());
}

export const lobesOf = (k) => select(k.lessThan(0.5), float(3), select(k.lessThan(1.5), float(6), float(4)));
export const lobeDepthOf = (k) => select(k.lessThan(0.5), float(0.6), select(k.lessThan(1.5), float(0.12), float(0.32)));

/* Bell frame (y = axis); z runs 0 at the apex to 1 at the margin, and the contraction wave runs down it */
export function bellLocal(z, a, P) {
  const ez = contraction(fract(P.pulse.sub(z.mul(0.18)))).e;
  const lobe = cos(a.mul(P.lobes));
  const open = mix(0.6, 0.4, ez).mul(Math.PI);
  const polar = z.mul(open).mul(lobe.mul(P.lobeDepth).mul(z).mul(z).mul(0.9).add(1));
  const rz = z.sub(0.3).div(0.07);
  const ridge = exp(rz.mul(rz).negate()).mul(0.08);
  const rad = P.R.mul(mix(1.12, 0.8, ez)).mul(lobe.mul(P.lobeDepth).mul(smoothstep(0.5, 1, z)).mul(0.4).add(1).add(ridge));
  const aa = a.add(P.spin).add(P.purple.mul(z).mul(0.8).mul(sin(P.pulse.mul(TAU))));
  const r = sin(polar).mul(rad);
  const y = cos(polar).mul(P.R).mul(0.95).sub(P.R.mul(0.45));
  return vec3(sin(aa).mul(r), y, cos(aa).mul(r));
}

export const toWorld = (v, P) => P.xh.mul(v.x).add(P.up.mul(v.y)).add(P.zh.mul(v.z));

/* Tentacles ride the margin; arms hang from under the dome */
export function rootLocal(F, P) {
  const arm = step(0.5, F.z);
  const rim = bellLocal(uRim, F.x, P);
  const a = F.x.add(P.spin);
  const under = vec3(sin(a).mul(P.R).mul(0.14), P.R.mul(mix(-0.32, -0.22, P.e)), cos(a).mul(P.R).mul(0.14));
  return mix(rim, under, arm);
}
