import * as THREE from 'three/webgpu';
import { uniform, float, vec2, vec3, abs, dot, exp, max, min, mix, smoothstep, Fn, If } from 'three/tsl';
import { PERIOD, laps, tileNoise, surgeAt, WATER, SKYLIGHT } from '../core/index.js';
import { churnPoint, churnX } from './eddies.js';

const SHAFT_TILE = 64;
const FOG_TILE = 16;
const asNode = (v) => (typeof v === 'number' ? float(v) : v);

/* Zone 1: storm light shafts near the surface, sampled by backdrop, murk, snow, and bubbles */
export const SHAFTS = {
  strength: uniform(0.75), // multiplies SKYLIGHT.level
  color: uniform(new THREE.Color(0.42, 0.56, 0.66)), // open-sky light under the cloud deck, before the storm dims it
  flash: uniform(0.55), // shaft light per unit of SKYLIGHT.flash
  flashReach: uniform(140), // m from SKYLIGHT.flashX over which a strike lights the shafts most
  aurora: uniform(0.6), // share of SKYLIGHT.aurora the shafts carry
  edge: uniform(0.76), // ridge threshold; higher is thinner
  soft: uniform(0.12), // ridge span from edge to full light; lower is crisper
  width: uniform(22), // m of heading coordinate per noise cell
  depthCell: uniform(90), // m of view distance per noise cell; separates near and far layers
  farDist: uniform(140), // nominal distance (m) of the backdrop in the field
  octave2: uniform(0.4), // weight of the finer 2.3× second octave
  fan: uniform(0.008), // radial spread per m of depth (focus sits 1/fan m above 0 m)
  drift: uniform(44), // whole noise tiles scrolled per clock period
  sway: uniform(1.4), // share of surgeAt() the shafts follow
  churn: uniform(1), // share of the churn the shafts bend with
  reachStart: uniform(20), // m where shafts begin fading out and glow scatter begins fading in
  reachEnd: uniform(250), // m where shafts vanish and glow scatter reaches full weight
  handoff: uniform(0), // m; a sky that draws rays above this sets it, and the shafts fade in over 40 m to it
  backdrop: uniform(0.55), // share of shaft light added to the backdrop
  gaps: uniform(0.16), // share of backdrop water dimmed between beams, fading with the shafts
  murk: uniform(2.0), // share of shaft light caught by murk slabs
  snow: uniform(1.6), // share of shaft light flaring marine snow
  bubbles: uniform(0.8), // share of shaft light glinting on bubbles
  shadow: uniform(0.35), // opacity for critter shadow quads when critters draw them
};

/* Zone 2: soft glow-lit water in the deep, driven by the quarter-res light buffer */
export const GLOWFOG = {
  scatter: uniform(0.3), // lightAt() added to the backdrop below the shaft band
  texture: uniform(0.6), // contrast of the soft uneven water noise on the scatter
  cell: uniform(15), // m per noise cell of the soft scatter texture
  speed: uniform(0.4), // m/s drift of the soft scatter texture (whole tiles per period)
};

const jsSmooth = (edge0, edge1, x) => {
  const t = Math.min(Math.max((x - edge0) / (edge1 - edge0), 0), 1);
  return t * t * (3 - 2 * t);
};

function band(y) {
  const isNumY = typeof y === 'number';
  const rawDepth = isNumY ? -y : y.negate();
  const depth = isNumY ? float(Math.max(rawDepth, 0)) : max(rawDepth, 0);
  const underwater = isNumY ? float(jsSmooth(0, 1.5, rawDepth)) : smoothstep(0, 1.5, rawDepth);
  const rEnd = max(SHAFTS.reachEnd, SHAFTS.reachStart.add(1));
  const fade = smoothstep(SHAFTS.reachStart, rEnd, depth).oneMinus().mul(smoothstep(SHAFTS.handoff.sub(40), SHAFTS.handoff, depth));
  return { depth, underwater, rEnd, fade };
}

/* The weight shaftAt() fades by at world y: 1 near the surface, 0 above it and below the band */
export function shaftReach(y) {
  const { underwater, fade } = band(y);
  return fade.mul(underwater);
}

/* 2D ridged shaft field over world x, world y (depth is −y), and distance dist in front of the camera.
   `mask` (0–1) gates light through ice; `sway` is a caller's churn x (m), computed here when null. */
export function shaftAt(x, y, dist, mask = null, sway = null) {
  const { depth, underwater, fade } = band(y);
  const xn = asNode(x);
  const yn = asNode(y);
  const dn = asNode(dist);

  const weight = fade.mul(underwater);
  // Lightning and aurora light the shafts with the steady light at 0
  const lit = SHAFTS.strength.add(SHAFTS.flash.mul(SKYLIGHT.flash)).add(SHAFTS.aurora.mul(dot(SKYLIGHT.aurora, vec3(1)))).greaterThan(0);

  const shape = Fn(() => {
    const out = float(0).toVar();
    If(weight.greaterThan(0).and(lit), () => {
      const eddy = sway ?? churnX(churnPoint(xn, yn, dist));
      // Subtract surge and churn so shafts sway in phase with snow and murk; divide by depth fan to spread from above
      const s = xn.sub(surgeAt(yn).mul(SHAFTS.sway)).sub(eddy.mul(SHAFTS.churn)).div(SHAFTS.fan.mul(depth).add(1));
      const u = s.div(max(SHAFTS.width, 0.5));
      const v = dn.div(max(SHAFTS.depthCell, 1));

      // Whole tiles per PERIOD, so the clock's wrap never shows
      const drift1 = laps(SHAFTS.drift, PERIOD).mul(SHAFT_TILE);
      const drift2 = laps(SHAFTS.drift.mul(1.618), PERIOD).mul(SHAFT_TILE);
      const tiles = vec2(SHAFT_TILE, SHAFT_TILE);
      // The ridge touches 1 only on a zero-width contour, so full light starts below 1
      const lo = min(SHAFTS.edge, 0.99);
      const hi = min(lo.add(max(SHAFTS.soft, 0.005)), 0.995);

      const n1 = tileNoise(vec2(u, v.add(drift1)), tiles);
      const s1 = smoothstep(lo, hi, abs(n1.mul(2).sub(1)).oneMinus());

      const n2 = tileNoise(vec2(u.mul(2.3).add(19.3), v.add(drift2).add(37.7)), tiles);
      const s2 = smoothstep(lo, hi, abs(n2.mul(2).sub(1)).oneMinus());

      out.assign(min(s1.add(s2.mul(SHAFTS.octave2)), 1));
    });
    return out;
  })();

  const value = shape.mul(fade).mul(underwater);
  return mask ? value.mul(mask) : value;
}

/* Strikes light the shafts most under SKYLIGHT.flashX. Absorbed from SHAFTS.color, never WATER.surface:
   the storm level dims that too, and would dim the shafts twice. */
export function shaftLight(depth, x = 0) {
  const d = typeof depth === 'number' ? float(Math.max(depth, 0)) : max(depth, 0);
  const near = exp(abs(asNode(x).sub(SKYLIGHT.flashX)).div(SHAFTS.flashReach).negate()).mul(0.6).add(0.4);
  const sky = SHAFTS.color.mul(SKYLIGHT.level.mul(SHAFTS.strength))
    .add(SHAFTS.color.mul(SKYLIGHT.flashColor).mul(SKYLIGHT.flash.mul(SHAFTS.flash).mul(near)))
    .add(SKYLIGHT.aurora.mul(SHAFTS.aurora));
  return sky.mul(exp(d.mul(WATER.absorb).negate()));
}

/* Deep water scatter around lights from the light buffer, fading in across the same band shafts fade out */
export function glowFogAt(lightColor, x, y) {
  const { depth, rEnd } = band(y);
  const xn = asNode(x);
  const yn = asNode(y);

  return Fn(() => {
    // Fetched before the branch: WGSL rejects implicit-derivative sampling in non-uniform flow
    const lit = lightColor.toVar();
    const out = vec3(0).toVar();
    If(depth.greaterThan(SHAFTS.reachStart).and(GLOWFOG.scatter.greaterThan(0)), () => {
      const cell = max(GLOWFOG.cell, 1);
      const span = cell.mul(FOG_TILE);
      const shiftX = laps(GLOWFOG.speed, span).mul(span).add(surgeAt(yn));
      const shiftY = laps(GLOWFOG.speed.mul(0.5), span).mul(span);
      const q = vec2(xn.sub(shiftX), yn.sub(shiftY)).div(cell);
      const n = tileNoise(q, vec2(FOG_TILE, FOG_TILE));
      const tex = mix(1, n.mul(1.6).add(0.2), GLOWFOG.texture);
      const weight = smoothstep(SHAFTS.reachStart, rEnd, depth);
      out.assign(lit.mul(GLOWFOG.scatter).mul(tex).mul(weight));
    });
    return out;
  })();
}
