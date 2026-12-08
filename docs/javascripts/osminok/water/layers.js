import * as THREE from 'three/webgpu';
import {
  Fn, If, uniform, renderGroup, float, vec2, vec3, vec4, abs, dot, max, min, mix, step, smoothstep, varying, positionWorld, positionLocal, screenUV,
  cameraPosition, cos, sin, exp, floor, fract, length, uv, modelWorldMatrix,
} from 'three/tsl';
import {
  uViewM, uAspect, uTanHalf, uTextDist, ambientAt, waterAt, haze, depthAtScreen, dither, beforeBlack, CURRENT, surgeAt, laps,
  tileNoise, valueNoise, instancedQuads, slot, frustumDist, wrapWindow, billboard, spriteMaterial, instancedMesh, disc,
  SKYLIGHT, cycles, TAU, hash21, hash22,
} from '../core/index.js';
import { SHAFTS, shaftAt, shaftReach, shaftLight, glowFogAt } from './shafts.js';
import { swayAt, rewrap } from './eddies.js';

export const SNOW = {
  bright: uniform(0.4), // share of the ambient light a flake scatters
  lit: uniform(2.5),
  size: uniform(1),
  sink: uniform(0.34), // m/s; each flake sinks at 0.35–1.9× this
  glint: uniform(0.3), // light a flake gives off, so it shows where the ambient light has died
  // Set by scenes that need them (the ice)
  swell: uniform(0), // share of the surge each flake also rides up and down, a quarter turn behind
  flash: uniform(0), // share of the lightning (SKYLIGHT) a flake scatters
  flake: uniform(0), // 0 round soft dots, 1 sharp irregular flakes and fibers, mostly tiny
  soft: uniform(0.12), // edge blur of the flakes, in quad half-widths
  eat: uniform(0).setGroup(renderGroup), // 0–1 share of flakes the Light Eaters have eaten, each at its own threshold
};

export const MURK = {
  strength: uniform(0.5),
  cell: uniform(15), // m per noise cell on a slab 40 m away; slabs scale with distance
  tint: uniform(0.8), // brightness against the water behind it
  lit: uniform(0.6),
  drift: uniform(1), // share of the current it rides
  rise: uniform(0.02), // m/s
  churn: uniform(1.15), // share of the churn that warps the murk clouds
  variety: uniform(0.4), // 0 plain water color, 1 full plankton, silt, and sulfur tints
  dark: uniform(0), // brightness of the darkest patches against the water
};

/* Bands of darker and tinted water, painted on the backdrop at fixed depths */
export const STRATA = {
  strength: uniform(0.6),
  band: uniform(50), // m of depth per noise cell
  width: uniform(420), // m of backdrop x per noise cell
};

/* Far layers hold more flakes because the frustum widens; order interleaves them with the murk slabs */
export const SNOW_LAYERS = [
  { near: 5, far: 40, count: 4000, seed: 11, order: 70 },
  { near: 40, far: 100, count: 8000, seed: 12, order: 50 },
  { near: 100, far: 180, count: 12000, seed: 13, order: 20 },
];
/* Listed in the order tiers switch them on, so the cheapest tier keeps the middle slab */
export const MURK_SLABS = [
  { dist: 60, seed: 3, order: 40 },
  { dist: 170, seed: 7, order: 10 },
  { dist: 110, seed: 5, order: 30 },
  { dist: 26, seed: 9, order: 60 },
];
const MURK_TILE = 32;
const GLINT = vec3(0.6, 0.66, 0.78);
const LUMA = vec3(0.3, 0.55, 0.15);
const PLANKTON = vec3(0.45, 1.3, 0.75);
const SILT = vec3(1.2, 1.0, 0.78);
const SULFUR = vec3(1.45, 1.35, 0.45);
const STRATA_LOW = vec3(0.5, 0.56, 0.66);
const STRATA_HIGH = vec3(1.02, 1.12, 0.9);

export function columnBackdrop(light, depth = depthAtScreen()) {
  const textX = screenUV.x.sub(0.5).mul(uViewM).mul(uAspect);
  const farX = textX.mul(SHAFTS.farDist.div(uTextDist));
  const bgShape = shaftAt(farX, depth.negate(), SHAFTS.farDist);
  const bgShaft = bgShape.mul(shaftLight(depth, farX)).mul(SHAFTS.backdrop);
  // Gaps fade out with the steady shafts, so strength 0 leaves the water undimmed
  const gaps = shaftReach(depth.negate()).sub(bgShape).mul(SHAFTS.gaps.mul(smoothstep(0, 0.25, SHAFTS.strength))).oneMinus();
  const bgGlow = glowFogAt(light.glowAt ? light.glowAt() : light.lightAt(), textX, depth.negate());
  const s = valueNoise(vec2(farX.div(STRATA.width), depth.div(STRATA.band)));
  const strata = mix(vec3(1, 1, 1), mix(STRATA_LOW, STRATA_HIGH, smoothstep(0.2, 0.8, s)), STRATA.strength.mul(step(0, depth)));
  return vec4(waterAt(depth).mul(strata).mul(gaps).add(bgShaft).add(bgGlow).add(dither().mul(beforeBlack(depth))), 1);
}

const pow4 = (x) => x.mul(x).mul(x.mul(x));

/* 0–1 coverage of one irregular flake, or a bent fiber for about a quarter of them, inside the quad's unit circle.
   h is a per-flake 0–1 vec2; the lobes come from cos 3θ and sin 5θ, so no atan. */
function flakeShape(h, soft) {
  const ang = h.x.mul(TAU);
  const p = uv().sub(0.5).mul(2);
  const q = vec2(p.x.mul(cos(ang)).sub(p.y.mul(sin(ang))), p.x.mul(sin(ang)).add(p.y.mul(cos(ang))));
  const r = max(length(q), 0.0001);
  const c = q.x.div(r);
  const s = q.y.div(r);
  const lobes = c.mul(c).mul(4).sub(3).mul(c).mul(0.28).add(s.mul(s).mul(16).sub(20).mul(s.mul(s)).add(5).mul(s).mul(0.16));
  const edge = lobes.add(1).mul(0.5);
  const flake = smoothstep(edge.sub(max(soft, 0.001)), edge, r).oneMinus().mul(r.mul(-0.35).add(1));
  const across = abs(q.y.add(q.x.mul(q.x).mul(h.y.sub(0.5)).mul(0.44)));
  const fiber = smoothstep(0.05, soft.mul(0.5).add(0.07), across).oneMinus().mul(smoothstep(0.6, 0.85, abs(q.x)).oneMinus());
  return mix(flake, fiber, step(0.74, h.x));
}

/* `flakes` builds the irregular-flake shape that SNOW.flake blends in; without it the flakes stay round dots */
export function snowLayer(L, light, { flakes = false } = {}) {
  // aA = (seed x, seed y, dist m, sink ×), aB = (size m)
  const geo = instancedQuads(L.count, ['aA', 'aB'], (rng, row) => {
    const d = frustumDist(rng, L.near, L.far);
    row[0] = [rng(), rng(), d, 0.35 + 1.55 * rng() ** 1.5];
    row[1] = [(0.04 + 0.08 * rng()) * Math.max(1, d / 30), 0, 0, 0];
  }, L.seed);
  const a = slot('aA'), b = slot('aB');
  const win = { padX: 1.15, padY: 1.2, margin: 0.25 };
  const base = wrapWindow({ seed: a.xy, dist: a.z, rise: SNOW.sink.mul(a.w).negate(), ...win });
  const swell = CURRENT.surge.mul(SNOW.swell).mul(cos(fract(cycles(CURRENT.surgeHz).add(base.y.div(CURRENT.surgeLen))).mul(TAU)));
  const eddy = swayAt(base.x, base.y, a.z).add(vec2(0, swell));
  const center = rewrap(base, eddy, a.z, win);
  const depth = varying(center.y.negate());
  // Built from center, never from the depth varying, which reads zero in r184
  const shaft = varying(shaftLight(center.y.negate(), center.x).mul(shaftAt(center.x, center.y, a.z, null, eddy.x)));
  const lit = ambientAt(depth).mul(SNOW.bright)
    .add(shaft.mul(SHAFTS.snow))
    .add(light.lightAt().mul(SNOW.lit))
    .add(GLINT.mul(SNOW.glint))
    .add(SKYLIGHT.flashColor.mul(SKYLIGHT.flash.mul(SNOW.flash)).mul(varying(exp(abs(center.x.sub(SKYLIGHT.flashX)).div(-90)).mul(0.65).add(0.35))));
  let shape = disc(6);
  // A flake shrinks away as eat passes its threshold, so flakes go one by one and return in reverse order
  const keep = smoothstep(SNOW.eat.mul(1.03).sub(0.03), SNOW.eat.mul(1.03), hash21(floor(a.xy.mul(65536)).add(vec2(17, 29))));
  let size = b.x.mul(SNOW.size).mul(keep);
  if (flakes) {
    const h = varying(hash22(floor(a.xy.mul(65536))));
    shape = mix(shape, flakeShape(h, SNOW.soft), SNOW.flake);
    size = size.mul(mix(1, pow4(h.y).mul(1.3).add(0.45), SNOW.flake));
  }
  const color = lit.mul(shape).mul(haze(a.z)).mul(smoothstep(0, 2, depth));
  const mesh = instancedMesh(geo, spriteMaterial(billboard(center, size), vec4(color, 1)));
  mesh.renderOrder = L.order;
  return mesh;
}

const murkCell = (S) => MURK.cell.mul(S.dist / 40);

/* laps() steps whole spans per clock period, and tileNoise repeats every span, so the wrap never shows */
function murkFlow(S, xy, churn) {
  const span = murkCell(S).mul(MURK_TILE);
  return vec2(
    xy.x.sub(laps(CURRENT.drift.mul(MURK.drift), span).mul(span).add(surgeAt(xy.y))),
    xy.y.sub(laps(MURK.rise, span).mul(span)),
  ).sub(churn.mul(MURK.churn));
}

function murkDensity(S, xy, churn) {
  const q = murkFlow(S, xy, churn).div(murkCell(S)).add(S.seed * 13.1);
  const n1 = tileNoise(q, vec2(MURK_TILE, MURK_TILE));
  const n2 = tileNoise(q.mul(2).add(vec2(n1.mul(1.7), n1.mul(-1.3))), vec2(MURK_TILE * 2, MURK_TILE * 2));
  return smoothstep(0.42, 0.8, mix(n2, n1, 0.6));
}

/* Tint patches 8 cells wide and 2 tall, so they lie in bands; the periods divide MURK_TILE.
   Broad enough to sample per vertex, which spares a phone 8 hashes a pixel. */
const tintPoint = (S, xy, sway) => murkFlow(S, xy, sway).div(vec2(murkCell(S).mul(8), murkCell(S).mul(2))).add(S.seed * 5.7);
const tintTone = (qt) => tileNoise(qt, vec2(MURK_TILE / 8, MURK_TILE / 2));
const tintShade = (qt) => tileNoise(qt.mul(vec2(2, 1)).add(vec2(3.1, 7.7)), vec2(MURK_TILE / 4, MURK_TILE / 2));
const murkShadow = (shade) => smoothstep(0.22, 0.5, shade).oneMinus();
const murkAlpha = (density, shadow, depth) => min(density.mul(MURK.strength).mul(shadow.mul(0.6).add(1)), 1).mul(smoothstep(0, 3, depth));

export function murkSlab(S, light) {
  // World xy from placeMurk's placement: a varying built from positionWorld, itself a varying, reads zero
  const hgt = uTanHalf.mul(2.04 * S.dist);
  const wxy = cameraPosition.xy.add(positionLocal.xy.mul(vec2(hgt.mul(uAspect), hgt)));
  const sway = swayAt(wxy.x, wxy.y, S.dist);
  const eddy = varying(sway);
  const w = positionWorld;
  const density = murkDensity(S, w.xy, eddy);
  const qt = tintPoint(S, wxy, sway);
  const tints = varying(vec2(tintTone(qt), tintShade(qt)));
  const t1 = tints.x, t2 = tints.y;
  const shadow = murkShadow(t2);
  const sulfur = smoothstep(0.62, 0.82, t2);
  const tone = mix(mix(PLANKTON, SILT, step(0.5, t1)), SULFUR, sulfur);
  // Plain water where t1 sits mid-range, so the tinted patches have edges
  const tinted = smoothstep(0.06, 0.3, abs(t1.sub(0.5))).max(sulfur).mul(MURK.variety);
  const depth = max(w.y.negate(), 0);
  const water = waterAt(depth);
  // Tones scale the water's luminance: blue water times a tint can't turn brown, and luminance dies with depth
  const body = mix(water, tone.mul(dot(water, LUMA)), tinted).mul(mix(1, MURK.dark, shadow.mul(MURK.variety)));
  const shaft = shaftAt(w.x, w.y, S.dist, null, eddy.x);
  const color = body.mul(MURK.tint)
    .add(shaft.mul(shaftLight(depth, w.x)).mul(SHAFTS.murk))
    .add((light.glowAt ? light.glowAt() : light.lightAt()).mul(MURK.lit));
  const alpha = murkAlpha(density, shadow, w.y.negate());
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
  material.colorNode = vec4(color, alpha);
  // Subdivided so the churn and tint varyings bend smoothly across the slab
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1, 32, 18), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = S.order;
  mesh.userData.dist = S.dist;
  return mesh;
}

/* Fills the view with each slab at its distance; murkSlab's world xy assumes this placement */
export function placeMurk(murk, camera) {
  const tanHalf = Math.tan((camera.fov * Math.PI) / 360);
  for (const m of murk) {
    const d = m.userData.dist;
    const hgt = 2.04 * d * tanHalf;
    m.position.set(camera.position.x, camera.position.y, camera.position.z - d);
    m.scale.set(hgt * camera.aspect, hgt, 1);
  }
}

/* 1 while that MURK_SLABS entry draws */
export const MURK_ON = MURK_SLABS.map(() => uniform(0));
export const AFTER_MURK = Math.max(...MURK_SLABS.map((S) => S.order)) + 5;
const VEIL_RAMP = 4; // m over which a slab's veil fades in, so a critter crossing its distance never pops

/* `d` (m) moved at least `pad` m clear of every slab, only along `dir` (−1 nearer, 1 farther, 0 the side it is on) */
export function clearOfMurk(d, dir = 0, pad = VEIL_RAMP / 2 + 1) {
  for (const S of [...MURK_SLABS].sort((a, b) => (dir < 0 ? b.dist - a.dist : a.dist - b.dist))) {
    const off = d - S.dist;
    if (Math.abs(off) < pad) d = S.dist + pad * (dir || Math.sign(off) || 1);
  }
  return d;
}

/* Share of light from world point `p` that gets through the slabs in front of it; `gate` is 0 or 1, and 0 skips the slab work.
   Vertex stage only: build `p` and `gate` from attributes and uniforms, never from a varying. */
export const murkVeil = (p, gate = null) => Fn(() => {
  const d = cameraPosition.z.sub(p.z);
  const t = float(1).toVar();
  MURK_SLABS.forEach((S, i) => {
    const on = gate ? MURK_ON[i].mul(gate) : MURK_ON[i];
    const k = d.sub(S.dist).div(VEIL_RAMP).add(0.5).clamp(0, 1).mul(on).toVar();
    If(k.greaterThan(0), () => {
      // Where the ray to `p` crosses the slab, as placeMurk lays it out
      const xy = cameraPosition.xy.add(p.xy.sub(cameraPosition.xy).mul(S.dist).div(d));
      const sway = swayAt(xy.x, xy.y, S.dist);
      const alpha = murkAlpha(murkDensity(S, xy, sway), murkShadow(tintShade(tintPoint(S, xy, sway))), xy.y.negate());
      t.mulAssign(alpha.mul(k).oneMinus());
    });
  });
  return t;
})();

/* Veils a material that draws after the murk (render order AFTER_MURK). Additive light dims in color only; a color
   premultiplied in the node (custom One, OneMinusSrcAlpha) dims color and alpha; other blends dim alpha only. */
export function veil(material, gate = null) {
  const pos = material.positionNode ?? modelWorldMatrix.mul(vec4(positionLocal, 1)).xyz;
  const t = varying(murkVeil(pos, gate));
  const c = material.colorNode;
  const handPremul = material.blending === THREE.CustomBlending && material.blendSrc === THREE.OneFactor;
  material.colorNode = material.blending === THREE.AdditiveBlending ? vec4(c.xyz.mul(t), c.w)
    : handPremul ? c.mul(t)
    : material.blending === THREE.NormalBlending || material.blending === THREE.CustomBlending ? vec4(c.xyz, c.w.mul(t))
    : vec4(c.xyz.mul(t), c.w);
  return material;
}
