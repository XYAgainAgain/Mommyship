import {
  uniform, vec2, vec3, vec4, uv, dot, exp, length, max, sin, step, smoothstep, varying, positionLocal, fract, floor,
  mod, round, cameraPosition, cos, mix, clamp, float,
} from 'three/tsl';
import {
  PERIOD, TAU, PX_PER_M, uCycle, uTanHalf, uAspect, uTextDist, ambientAt, haze, wave, hash11, hash21, hash22, instancedQuads,
  slot, frustumDist, wrapWindow, spriteMaterial, instancedMesh, cycles, CURRENT,
} from '../core/index.js';
import { SHAFTS, shaftAt, shaftLight } from './shafts.js';
import { swayAt, rewrap } from './eddies.js';
import { AFTER_MURK, veil } from './layers.js';

export const BUBBLES = {
  bright: uniform(0.7),
  lit: uniform(1.5),
  size: uniform(1),
  rise: uniform(1), // multiplies each bubble's rise speed
  reach: uniform(1), // multiplies each bubble's deepest depth
  wobble: uniform(1), // multiplies each bubble's zigzag, which grows with its size
  flatten: uniform(1), // how far big bubbles squash into wobbling caps
  glint: uniform(0.15),
  // All bubbles stay until a sky thins them: it sets these while it lives and puts them back
  top: uniform(1), // share kept in the top band, where the surface's waves kick them up
  deep: uniform(1), // share of drifting bubbles kept below it; vents and bursts keep all theirs
  band: uniform(100), // m
  kick: uniform(0), // 0–1: how much the passing swell gathers the top band's bubbles under its crests
};

/* High-tier counts; tiers keep a prefix, so streams and bursts drop whole emitters */
export const BUBBLE_COUNTS = { floaters: 2600, streams: 30, perStream: 26, bursts: 18, perBurst: 26 };

const GLINT = vec3(0.6, 0.66, 0.78);
const PUSH = 2.2; // 1/s decay of a burst's outward push
const MIN_PX = 6; // CSS px across the smallest bubble; any smaller and the rim and clear center merge

/* m/s for a bubble of radius r m: small ones stream slowly, big ones race up */
const riseOf = (r) => 0.22 + 2.6 * Math.sqrt(r);
/* Diameter (m) for radius r at dist d: grown with distance, and never under MIN_PX on screen */
const seenSize = (r, d) => max(r.mul(2).mul(max(d.div(18), 1)), d.mul(MIN_PX / PX_PER_M).div(uTextDist));
const win = { padX: 1.15, padY: 1.2, margin: 0.6 };

/* 0 where a wrapWindow origin moved by `offset` (vec2, m) leaves its window, so rewrap would bring it back across the
   screen; the window edges sit off screen. Pads and margin are `win`'s. */
function edgeFade(origin, offset, dist) {
  const halfH = dist.mul(uTanHalf);
  const span = vec2(halfH.mul(uAspect).mul(2 * win.padX).add(2 * win.margin), halfH.mul(2 * win.padY).add(2 * win.margin));
  const at = origin.xy.add(offset).sub(cameraPosition.xy).div(span).add(0.5);
  const inside = (u) => smoothstep(0, 0.06, u).mul(smoothstep(0.94, 1, u).oneMinus());
  return inside(at.x).mul(inside(at.y));
}

/* One bubble's look. `r` is the radius node (m), `fade` a 0–1 node built from vertex-stage values. */
function bubbleMesh(geo, light, { center, dist, r, diameter, jiggle, fade, eddyX }) {
  const flat = smoothstep(0.05, 0.16, r).mul(BUBBLES.flatten);
  const stretch = vec2(flat.mul(jiggle.mul(0.05).add(0.1)).add(1), flat.mul(jiggle.mul(0.05).add(0.12)).oneMinus());
  const size = stretch.mul(diameter).mul(BUBBLES.size);
  const depth = varying(center.y.negate());
  const shaft = varying(shaftLight(center.y.negate(), center.x).mul(shaftAt(center.x, center.y, dist, null, eddyX)));
  const fadeV = varying(fade.mul(smoothstep(0, 10, center.y.negate())));
  const p = uv().sub(0.5).mul(2);
  const rr = length(p);
  const h = p.sub(vec2(-0.34, 0.34));
  const inside = smoothstep(0.9, 1, rr).oneMinus();
  const shape = smoothstep(0.66, 0.88, rr).mul(inside).mul(1.1)
    .add(exp(dot(h, h).mul(-30)).mul(1.5))
    .add(inside.mul(0.04));
  const lit = ambientAt(depth).mul(BUBBLES.bright)
    .add(shaft.mul(SHAFTS.bubbles))
    .add(light.lightAt().mul(BUBBLES.lit))
    .add(GLINT.mul(BUBBLES.glint));
  const color = lit.mul(shape).mul(haze(dist)).mul(fadeV);
  const position = center.add(vec3(positionLocal.xy.mul(size), 0));
  // After the murk and veiled by the slabs in front, since bubbles span the slab distances
  const mesh = instancedMesh(geo, veil(spriteMaterial(position, vec4(color, 1))));
  mesh.renderOrder = AFTER_MURK;
  return mesh;
}

/* 0–1 keep for a bubble with random `r` (0–1) at `center`: a sparse share in the top band, gathered under the
   swell's crests, and `below` (a share, or 1 for all) under it. Soft, so a bubble fades as its share moves past it. */
function thinned(center, r, below = null) {
  const depth = center.y.negate();
  const crest = cos(center.x.div(CURRENT.surgeLen).sub(cycles(CURRENT.surgeHz)).mul(TAU)).mul(0.5).add(0.5);
  const kicked = crest.mul(1.6).mul(exp(depth.div(BUBBLES.band.max(1)).mul(-0.7)).mul(0.5).add(0.5));
  const top = BUBBLES.top.mul(mix(float(1), kicked, BUBBLES.kick));
  const share = mix(top, below ?? float(1), smoothstep(BUBBLES.band.mul(0.8), BUBBLES.band, depth));
  // A whole share keeps every bubble at full light, which the soft edge alone would dim above 0.96
  return max(smoothstep(r.sub(0.04), r.add(0.04), clamp(share, 0, 1)), step(0.9999, share));
}

const reachFade = (y, reach) => smoothstep(0.8, 1, y.negate().div(max(reach.mul(BUBBLES.reach), 0.001))).oneMinus();
const zigOf = (r) => BUBBLES.wobble.mul(r.mul(3.5).add(0.08));

function floaters(light, count) {
  // aA = (seed x, seed y, dist m, phase), aB = (radius m, rise m/s, deepest m, zigzag hz)
  const geo = instancedQuads(count, ['aA', 'aB'], (rng, row) => {
    const d = frustumDist(rng, 6, 90);
    const r = 0.008 * 30 ** (rng() ** 4.5);
    row[0] = [rng(), rng(), d, rng()];
    row[1] = [r, riseOf(r), 300 + 9700 * rng() ** 2, 0.85 - 2 * r + 0.25 * rng()];
  }, 4242);
  const a = slot('aA'), b = slot('aB');
  const base = wrapWindow({ seed: a.xy, dist: a.z, rise: b.y.mul(BUBBLES.rise), ...win });
  const eddy = swayAt(base.x, base.y, a.z);
  const zig = wave(b.w, a.w).mul(zigOf(b.x));
  const center = rewrap(base, eddy.add(vec2(zig, 0)), a.z, win);
  const diameter = seenSize(b.x, a.z);
  return bubbleMesh(geo, light, {
    center, dist: a.z, r: b.x, diameter, jiggle: wave(a.w.mul(1.5).add(2), a.w.mul(3)),
    fade: reachFade(center.y, b.z).mul(thinned(center, fract(a.w.mul(7.31)), BUBBLES.deep)), eddyX: eddy.x,
  });
}

/* Each bubble speeds up and grows as it rises, so the spacing widens upward; a vent sputters in runs and gaps */
function streams(light, n, per) {
  // aA = (seed x, seed y, dist m, vent id), aB = (radius m, slot in cycle, zigzag hz, zigzag phase),
  // aC = (cycles/s, start speed m/s, acceleration m/s², deepest m)
  let vent = null;
  const geo = instancedQuads(n * per, ['aA', 'aB', 'aC'], (rng, row, i) => {
    const k = i % per;
    if (k === 0) {
      vent = {
        x: rng(), y: rng(), d: frustumDist(rng, 7, 34), hz: 1 / (8 + 4 * rng()),
        v0: 0.35 + 0.25 * rng(), accel: 0.18 + 0.14 * rng(), reach: 600 + 9400 * rng() ** 2,
      };
    }
    row[0] = [vent.x, vent.y, vent.d, Math.floor(i / per)];
    row[1] = [0.006 + 0.014 * rng() ** 1.5, (k + 0.3 * rng()) / per, 1.1 + 1.4 * rng(), rng()];
    row[2] = [vent.hz, vent.v0, vent.accel, vent.reach];
  }, 777);
  const a = slot('aA'), b = slot('aB'), c = slot('aC');
  const turns = round(c.x.mul(PERIOD));
  const total = uCycle.mul(turns).add(b.y);
  const phase = fract(total);
  const t = phase.mul(PERIOD).div(turns); // s since this bubble left the vent
  // Emission count in release order: a higher slot leaves earlier in each cycle. mod turns runs it on across the clock wrap.
  const emitted = mod(floor(total), turns).mul(per).add(per - 1).sub(floor(b.y.mul(per)));
  const on = step(0.3, hash21(vec2(floor(emitted.div(3)), a.w))).mul(step(0.25, hash21(vec2(floor(emitted.div(11)), a.w.add(57)))));
  const lift = c.y.add(c.z.mul(t).mul(0.5)).mul(t).mul(BUBBLES.rise);
  const grow = phase.mul(0.4).add(1);
  const diameter = seenSize(b.x, a.z).mul(grow);
  const zig = sin(fract(b.z.mul(t).add(b.w)).mul(TAU)).mul(diameter).mul(BUBBLES.wobble).mul(0.7);
  const origin = wrapWindow({ seed: a.xy, dist: a.z, ...win });
  const off = vec2(zig, lift);
  const eddy = swayAt(origin.x, origin.y.add(lift.mul(0.4)), a.z);
  const center = rewrap(origin, off.add(eddy), a.z, win);
  // Fades a vent in as it enters from below
  const spanY = a.z.mul(uTanHalf).mul(2 * win.padY).add(2 * win.margin);
  const ventRow = origin.y.sub(cameraPosition.y).div(spanY).add(0.5);
  const inView = edgeFade(origin, off.add(eddy), a.z).mul(smoothstep(0, 0.12, ventRow));
  const life = smoothstep(0, 0.25, t).mul(smoothstep(0.8, 1, phase).oneMinus());
  return bubbleMesh(geo, light, {
    center, dist: a.z, r: b.x, diameter, jiggle: wave(2, b.w),
    fade: reachFade(center.y, c.w).mul(on).mul(life).mul(inView).mul(thinned(center, fract(b.w.mul(5.17)))), eddyX: eddy.x,
  });
}

/* Each emitter moves on after its cycle */
function bursts(light, n, per) {
  // aA = (emitter id, dist m, cycle phase, hz), aB = (radius m, delay s, push x m/s, push y m/s), aC = (rise m/s, zigzag hz, phase)
  let burst = null;
  const geo = instancedQuads(n * per, ['aA', 'aB', 'aC'], (rng, row, i) => {
    if (i % per === 0) burst = { d: frustumDist(rng, 7, 50), phase: rng(), hz: 1 / (7 + 10 * rng()) };
    const c = rng();
    const r = c < 0.75 ? 0.008 + 0.014 * rng() : c < 0.94 ? 0.03 + 0.03 * rng() : 0.08 + 0.08 * rng();
    row[0] = [Math.floor(i / per), burst.d, burst.phase, burst.hz];
    row[1] = [r, 1.6 * rng() ** 1.3, (rng() < 0.5 ? -1 : 1) * (0.5 + 2.4 * rng()), 0.3 + 1.8 * rng()];
    row[2] = [riseOf(r), 0.4 + 0.6 * rng(), rng(), 0];
  }, 31337);
  const a = slot('aA'), b = slot('aB'), c = slot('aC');
  const turns = round(a.w.mul(PERIOD));
  const total = uCycle.mul(turns).add(a.z);
  // Whole turns per period, so the cycle count mod turns runs on across the clock wrap
  const epoch = mod(floor(total), turns);
  const phase = fract(total);
  const age = phase.mul(PERIOD).div(turns).sub(b.y);
  const t = max(age, 0);
  const origin = wrapWindow({ seed: hash22(vec2(a.x, epoch)), dist: a.y, ...win });
  const push = exp(t.mul(-PUSH)).oneMinus().mul(1 / PUSH);
  const zig = wave(c.y, c.z).mul(zigOf(b.x)).mul(smoothstep(0, 0.6, t));
  const rise = vec2(b.z.mul(push).add(zig), c.x.mul(BUBBLES.rise).mul(t).add(b.w.mul(push)));
  const eddy = swayAt(origin.x.add(rise.x), origin.y.add(rise.y), a.y);
  const center = rewrap(origin, rise.add(eddy), a.y, win);
  const h = hash11(a.x);
  const reach = h.mul(h).mul(9700).add(300);
  const life = smoothstep(0, 0.12, age).mul(smoothstep(0.72, 1, phase).oneMinus());
  return bubbleMesh(geo, light, {
    center, dist: a.y, r: b.x, diameter: seenSize(b.x, a.y), jiggle: wave(c.y.mul(4).add(1.5), c.z),
    fade: reachFade(center.y, reach).mul(life).mul(edgeFade(origin, rise.add(eddy), a.y)).mul(thinned(center, hash11(a.x.add(91)))), eddyX: eddy.x,
  });
}

/* Floaters, streams, and bursts; setDensity(f) keeps that share of each, whole emitters at a time */
export function bubbleField(light, counts = BUBBLE_COUNTS) {
  const meshes = {
    floaters: floaters(light, counts.floaters),
    streams: streams(light, counts.streams, counts.perStream),
    bursts: bursts(light, counts.bursts, counts.perBurst),
  };
  const field = {
    meshes: Object.values(meshes),
    counts: { floaters: counts.floaters, streams: counts.streams * counts.perStream, bursts: counts.bursts * counts.perBurst },
    setDensity(f) {
      f = Math.min(Math.max(f, 0), 1) || 0;
      const keep = {
        floaters: Math.round(counts.floaters * f),
        streams: Math.round(counts.streams * f) * counts.perStream,
        bursts: Math.round(counts.bursts * f) * counts.perBurst,
      };
      for (const [k, m] of Object.entries(meshes)) {
        m.geometry.instanceCount = keep[k];
        m.visible = keep[k] > 0;
      }
      field.counts = keep;
    },
    set visible(on) { for (const m of field.meshes) m.visible = on && m.geometry.instanceCount > 0; },
    dispose() {
      for (const m of field.meshes) {
        m.removeFromParent();
        m.geometry.dispose();
        m.material.dispose();
      }
    },
  };
  return field;
}
