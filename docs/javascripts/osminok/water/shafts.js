import * as THREE from 'three/webgpu';
import { uniform, float, vec2, vec3, abs, dot, exp, max, min, mix, smoothstep, Fn, If } from 'three/tsl';
import { PERIOD, laps, tileNoise, surgeAt, WATER, SKYLIGHT } from '../core/index.js';
import { churnPoint, churnX } from './eddies.js';

const SHAFT_TILE = 64;
const FOG_TILE = 16;
const asNode = (v) => (typeof v === 'number' ? float(v) : v);

export const SHAFTS = {
  strength: uniform(0.75),
  color: uniform(new THREE.Color(0.42, 0.56, 0.66)), // before the storm dims it
  flash: uniform(0.55),
  flashReach: uniform(140), // m from SKYLIGHT.flashX
  aurora: uniform(0.6),
  edge: uniform(0.76), // ridge threshold; higher is thinner
  soft: uniform(0.12),
  width: uniform(22), // m per noise cell
  depthCell: uniform(90), // m of view distance per noise cell
  farDist: uniform(140), // m, nominal, to the backdrop
  octave2: uniform(0.4),
  fan: uniform(0.008), // spread per m of depth
  drift: uniform(44), // whole noise tiles per clock period
  sway: uniform(1.4), // × surgeAt()
  churn: uniform(1),
  reachStart: uniform(20), // m where shafts start fading out and glow scatter in
  reachEnd: uniform(250), // m where shafts vanish and glow scatter is full
  handoff: uniform(0), // m; set by a sky that draws rays above it; shafts fade in over the 40 m before it
  backdrop: uniform(0.55),
  gaps: uniform(0.16), // share of backdrop water dimmed between beams
  murk: uniform(2.0),
  snow: uniform(1.6),
  bubbles: uniform(0.8),
  shadow: uniform(0.35), // reserved for critter shadows
};

export const GLOWFOG = {
  scatter: uniform(0.3), // × lightAt()
  texture: uniform(0.6),
  cell: uniform(15), // m per noise cell
  speed: uniform(0.4), // m/s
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

/* shaftAt()'s fade weight at world y (m) */
export function shaftReach(y) {
  const { underwater, fade } = band(y);
  return fade.mul(underwater);
}

/* World x, y, and dist in m; mask (0–1) gates light through ice; sway is the caller's churn x (m), computed here when null */
export function shaftAt(x, y, dist, mask = null, sway = null) {
  const { depth, underwater, fade } = band(y);
  const xn = asNode(x);
  const yn = asNode(y);
  const dn = asNode(dist);

  const weight = fade.mul(underwater);
  // Lightning and aurora light the shafts even at strength 0
  const lit = SHAFTS.strength.add(SHAFTS.flash.mul(SKYLIGHT.flash)).add(SHAFTS.aurora.mul(dot(SKYLIGHT.aurora, vec3(1)))).greaterThan(0);

  const shape = Fn(() => {
    const out = float(0).toVar();
    If(weight.greaterThan(0).and(lit), () => {
      const eddy = sway ?? churnX(churnPoint(xn, yn, dist));
      const s = xn.sub(surgeAt(yn).mul(SHAFTS.sway)).sub(eddy.mul(SHAFTS.churn)).div(SHAFTS.fan.mul(depth).add(1));
      const u = s.div(max(SHAFTS.width, 0.5));
      const v = dn.div(max(SHAFTS.depthCell, 1));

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

/* From SHAFTS.color, not WATER.surface, which the storm level dims a second time */
export function shaftLight(depth, x = 0) {
  const d = typeof depth === 'number' ? float(Math.max(depth, 0)) : max(depth, 0);
  const near = exp(abs(asNode(x).sub(SKYLIGHT.flashX)).div(SHAFTS.flashReach).negate()).mul(0.6).add(0.4);
  const sky = SHAFTS.color.mul(SKYLIGHT.level.mul(SHAFTS.strength))
    .add(SHAFTS.color.mul(SKYLIGHT.flashColor).mul(SKYLIGHT.flash.mul(SHAFTS.flash).mul(near)))
    .add(SKYLIGHT.aurora.mul(SHAFTS.aurora));
  return sky.mul(exp(d.mul(WATER.absorb).negate()));
}

export function glowFogAt(lightColor, x, y) {
  const { depth, rEnd } = band(y);
  const xn = asNode(x);
  const yn = asNode(y);

  return Fn(() => {
    // Fetched before the branch, since WGSL rejects implicit-derivative sampling inside it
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
