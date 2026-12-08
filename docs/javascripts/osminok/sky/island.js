import * as THREE from 'three/webgpu';
import {
  Fn, If, uniform, renderGroup, vec3, vec4, uv, exp, dot, smoothstep, mix, float, min, max, sqrt, length, cameraPosition,
  positionWorld, normalize, atan, tan, cos, select, Loop, clamp,
} from 'three/tsl';
import { swatch, mulberry32, PX_PER_M } from '../core/index.js';
import { aboveLine, hazeColor, hazeAt, softCap } from './common.js';
import { lineAt } from './surface.js';
import { hash } from './storm.js';

export const BEACON_ISLANDS = ['Threshold Crag', 'Storm\'s End', 'Reaching Stone', 'Big Wound', 'Twin Spires'];
const DIST = 2600; // m
const COLUMNS = 28;
const BAR_S = 4; // one bar of five beats, a small light far under the flash-rate limit
const BEATS = [1, 0.4, 0.4, 0, 0.4]; // the Osminoki's 5/4: strong, weak, weak, rest, weak
const BAR_SHIFT = 0.77; // bars; puts the strong beat's peak at t ≡ (0.1 − BAR_SHIFT) × BAR_S
const SKIRT = 22; // m below sea level at the rock's tapered ends
const FOOT = -70; // m, under the deepest trough at Hs 90
const MAST = 4; // m from the peak to the lamp
const BEAMS = 2;
const BEAM_GAIN = 4e4; // radiance per unit power, tuned by eye
const LOBE = 3.5 * Math.PI / 180; // rad, the beam's vertical 1/e half-width
const LIFT = Math.tan(3 * LOBE);
const HG = 0.7; // forward-scatter asymmetry of rain and spray
const SIGNAL = 0x5cff4a; // ~530 nm: the band storm air and dark water pass best, and a hue the Osminoki see poorly
const SEA_GLOW = 0x0e7a3c;
const GLARE = 320; // m across on the lamp's plane
const LENS = 3; // m, the lamp's radius, which gives the beam a thickness at its root
const ETA = 1.333; // sea water
// A beam leaving the top surface bends toward the surface plane, so the march's span reaches only this far off axis
const ESCAPE_TOP = Math.tan(12 * Math.PI / 180);
const ESCAPE_SIDE = Math.tan(15 * Math.PI / 180);
const THIN = 5; // m of water a ray crosses through a crest's top
const LOCAL = 150; // m from the lamp that the sea can show its image
const SEEN_GAIN = 5; // the lamp's image in the sea, tuned by eye
const SEEN_CONE = Math.cos(Math.atan(90 / DIST)); // sea fragments within 90 m of the lamp's line of sight

/* [key, label, min, max, step] rows for beacon.knobs. Two beams and a 4 s turn at most cross the viewer
   0.5 times a second, which with the 5/4 pulse stays under 3 flashes a second. */
export const BEACON_KNOBS = [
  {
    title: 'Beacon',
    open: false,
    items: [
      ['rockHeight', 'Rock peak above sea (m)', 0, 60, 0.5],
      ['beam', 'Beam intensity', 0, 3, 0.01],
      ['beamReach', 'Beam reach (m)', 100, 600, 10],
      ['beamWidth', 'Beam width (deg)', 0.5, 8, 0.1],
      ['beamTurn', 'Beam turn (s)', 4, 40, 0.1],
      ['beamPair', 'Angle between the beams (deg)', 10, 180, 1],
      ['beamFlash', 'Flash at viewer', 0, 3, 0.01],
      ['beamSteps', 'Beam samples per beam', 1, 16, 1],
      ['beamWater', 'Lamp light through water, 1/e (m)', 2, 30, 0.5],
    ],
  },
];

/* Unpolarized Fresnel transmittance between air and water, from the cosines on the air and water sides */
const fresnelT = (ca, cw) => {
  const rs = ca.sub(cw.mul(ETA)).div(ca.add(cw.mul(ETA)));
  const rp = ca.mul(ETA).sub(cw).div(ca.mul(ETA).add(cw));
  return rs.mul(rs).add(rp.mul(rp)).mul(0.5).oneMinus();
};
const fresnelJs = (ca, cw) => {
  const rs = (ca - ETA * cw) / (ca + ETA * cw), rp = (ETA * ca - cw) / (ETA * ca + cw);
  return 1 - (rs * rs + rp * rp) / 2;
};
/* Water-side cosine for light crossing at air-side cosine `ca`; every air direction has one, so the window holds */
const waterCos = (ca) => sqrt(max(ca.mul(ca).oneMinus().div(-ETA * ETA).add(1), 0));

/* `surfaceAt(x, z)` is the drawn sea's height (m), which buries the lamp; the cut line's heightAt stands in.
   `keepAt(len, d)` is the mesh's 0–1 weight on a train; `perPixel` false refracts through one CPU normal, for phones. */
export function createBeacon(u, waves, seed, { surfaceAt = waves.heightAt, keepAt = null, perPixel = true } = {}) {
  const seen = () => aboveLine(lineAt(waves).x);
  const group = new THREE.Group();
  group.name = 'osminok-sky-beacon';
  const glow = uniform(0).setGroup(renderGroup);
  const flare = uniform(0).setGroup(renderGroup);
  const drown = uniform(0).setGroup(renderGroup); // 0–1, how far the sea has closed over the lamp
  const murk = uniform(1).setGroup(renderGroup); // 0+, light left through the water over the lamp
  const rock = uniform(swatch(0x07080b));
  const lamp = uniform(swatch(SIGNAL));
  const seaGlow = uniform(swatch(SEA_GLOW));
  const beam = {
    lamp: uniform(new THREE.Vector3(0, 0, -DIST)).setGroup(renderGroup), // world m
    src: uniform(new THREE.Vector3(0, 0, -DIST)).setGroup(renderGroup), // where the light enters the air, world m
    axes: uniform(new THREE.Vector4()).setGroup(renderGroup), // (x, z) of beams A and B as the lamp casts them
    // Beams A and B after the surface, (direction, gain), for lightAt
    out: [uniform(new THREE.Vector4(1, 0, 0, 1)).setGroup(renderGroup), uniform(new THREE.Vector4(1, 0, 0, 1)).setGroup(renderGroup)],
    power: uniform(0).setGroup(renderGroup), // 0 when hidden
    reach: uniform(380), // m, extinction length
    width: uniform(0), // 2 ÷ half-width², per rad²
    spread: uniform(0), // rad, the 1/e half-width
    wedge: uniform(0).setGroup(renderGroup), // tan of the sideways clip on the ray's span
    top: uniform(LIFT).setGroup(renderGroup), // tan of the upward clip
    surf: uniform(0).setGroup(renderGroup), // m, the sea's height over the lamp
    sub: uniform(0).setGroup(renderGroup), // 0–1, refraction's share as the lamp goes under
    near: uniform(0).setGroup(renderGroup), // 1 while the sea can stand between the eye and the lamp
    normal: uniform(new THREE.Vector3(0, 1, 0)).setGroup(renderGroup), // the sea's normal over the lamp
    keepLen: uniform(160).setGroup(renderGroup), // m; trains drop out below twice this, as the mesh drops them at the lamp
    clarity: uniform(12), // m, 1/e for green through storm water
  };
  const steps = uniform(8, 'int'); // samples per beam, inside its clipped span
  const settings = { rockHeight: 24, beam: 1, beamReach: 380, beamWidth: 2.5, beamTurn: 12, beamPair: 48, beamFlash: 1, beamSteps: 8 };
  const setWidth = (deg) => {
    beam.spread.value = deg * Math.PI / 180;
    beam.width.value = 2 / beam.spread.value ** 2;
  };
  setWidth(settings.beamWidth);

  /* The sea's normal at world (x, z), with the trains the mesh keeps there, so it matches surfaceAt */
  const normalAt = (x, z) => {
    if (!perPixel) return beam.normal;
    const sl = waves.slopeParts(x, z, float(1e-3), (len) => clamp(len.div(beam.keepLen).sub(1), 0, 1), true).slope;
    return normalize(vec3(sl.x.negate(), sl.z, sl.w.mul(sl.x).sub(sl.y.mul(sl.z))));
  };
  /* How much of a beam the lamp casts along unit direction `w`, before the surface; A and B summed */
  const castAt = (w) => {
    const one = (ax, az) => {
      const along = w.x.mul(ax).add(w.z.mul(az));
      const side = w.z.mul(ax).sub(w.x.mul(az)).div(max(along, 1e-3).mul(beam.spread));
      const e = w.y.div(LOBE);
      return exp(side.mul(side).add(e.mul(e)).negate()).mul(smoothstep(0, 0.05, along));
    };
    return one(beam.axes.x, beam.axes.y).add(one(beam.axes.z, beam.axes.w));
  };

  const geo = new THREE.BufferGeometry();
  const positions = new Float32Array((COLUMNS + 1) * 2 * 3);
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const index = [];
  for (let i = 0; i < COLUMNS; i++) {
    const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
    index.push(a, c, b, b, c, d);
  }
  geo.setIndex(index);
  // Capped, so the rock always shows through
  const fog = () => min(hazeAt(u, float(DIST)), 0.6);
  const islandMat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false });
  islandMat.colorNode = Fn(() => {
    const lit = rock.add(u.flashTint.mul(u.flash.mul(0.05))).add(lamp.mul(glow.mul(0.015)));
    return vec4(mix(lit, hazeColor(u), fog()), seen());
  })();
  const island = new THREE.Mesh(geo, islandMat);
  island.frustumCulled = false;
  island.renderOrder = -16;

  const sprite = (colorFn) => {
    const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false });
    m.blending = THREE.AdditiveBlending;
    m.colorNode = Fn(colorFn)();
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), m);
    mesh.frustumCulled = false;
    mesh.renderOrder = -15;
    return mesh;
  };
  // Under the sea the core goes out and the halo turns into green light scattered through the crest
  const light = sprite(() => {
    const p = uv().sub(0.5).mul(2);
    const r2 = dot(p, p);
    const core = exp(r2.mul(-90)).mul(glow.mul(2.5).add(flare.mul(4))).mul(drown.oneMinus());
    const halo = exp(r2.mul(-6)).mul(u.rain.mul(0.35).add(0.12).add(drown.mul(0.6))).mul(glow.add(flare.mul(1.5))).mul(murk);
    const tint = mix(lamp, seaGlow, drown);
    return vec4(tint.mul(core.add(halo)).mul(seen()).mul(fog().mul(-0.5).add(1)), 1);
  });
  // uv().y is 1 at the waterline and 0 at the streak's foot
  const streak = sprite(() => {
    const p = uv().sub(0.5).mul(2);
    const k = exp(p.x.mul(p.x).mul(-14)).mul(exp(p.y.oneMinus().mul(-1.6))).mul(smoothstep(-1, -0.7, p.y));
    return vec4(lamp.mul(k).mul(glow.add(flare)).mul(0.5).mul(drown.oneMinus()).mul(seen()), 1);
  });

  const glare = sprite(() => {
    const p = uv().sub(0.5).mul(2);
    const bloom = exp(dot(p, p).mul(-9)).mul(0.35).add(exp(dot(p, p).mul(-120)));
    const smear = exp(p.y.mul(p.y).mul(-900)).mul(exp(p.x.abs().mul(-4))).mul(0.6);
    return vec4(lamp.mul(bloom.add(smear)).mul(flare).mul(seen()).mul(fog().mul(-0.5).add(1)), 1);
  });

  /* TSL vec3 of beam light at world point p (m) per unit power, before any scattering; the beams bend at the
     surface by the normal over the lamp */
  const lightAt = (p) => {
    const delta = p.sub(beam.src);
    const d = max(length(delta), 1);
    const dn = delta.div(d);
    let h = float(0);
    for (const o of beam.out) {
      const a = dot(dn, o.xyz);
      const right = normalize(vec3(o.z.negate(), 0, o.x).add(vec3(1e-4, 0, 0)));
      const up = vec3(right.y.mul(o.z).sub(right.z.mul(o.y)), right.z.mul(o.x).sub(right.x.mul(o.z)), right.x.mul(o.y).sub(right.y.mul(o.x)));
      const x = dot(dn, right).div(max(a, 1e-3).mul(beam.spread)), y = dot(dn, up).div(max(a, 1e-3).mul(LOBE));
      h = h.add(exp(x.mul(x).add(y.mul(y)).negate()).mul(smoothstep(0, 0.05, a)).mul(o.w));
    }
    return lamp.mul(h.mul(beam.power).mul(exp(d.div(beam.reach).negate())).div(d.mul(d).mul(1e-5).add(1)));
  };

  /* The lamp seen through one sea fragment at P (world m): the eye ray `vn` refracts through the fragment's normal
     and passes the drowned lamp, or crosses a crest's thin top to a lamp above the water. Called by sea.js. */
  const seaLight = (P, vn, nrm) => {
    const out = vec3(0).toVar();
    const toL = beam.lamp.sub(P);
    If(beam.near.greaterThan(0).and(dot(normalize(beam.lamp.sub(cameraPosition)), vn).greaterThan(SEEN_CONE)), () => {
      const ca = max(dot(vn.negate(), nrm), 1e-3);
      const cw = waterCos(ca);
      const dir = mix(vn, vn.div(ETA).add(nrm.mul(ca.div(ETA).sub(cw))), beam.sub);
      const s = max(dot(toL, dir), 0);
      const path = mix(min(s, THIN), s, beam.sub);
      // The image blurs and spreads as the water scatters it
      const r = path.mul(0.5).add(6);
      const miss = length(toL.sub(dir.mul(s))).div(r);
      const img = exp(miss.mul(miss).negate()).mul(float(6).div(r)).add(exp(miss.mul(-0.3)).mul(0.1));
      const T = fresnelT(ca, cw);
      const pass = mix(T.mul(T), T, beam.sub).mul(exp(path.div(beam.clarity).negate()));
      const k = glow.mul(2.5).add(flare.mul(4)).add(castAt(dir.negate()).mul(beam.power).mul(6));
      // Only water around the lamp: a near crest on the same line of sight is thick, not a thin top
      const local = smoothstep((0.6 * LOCAL) ** 2, LOCAL * LOCAL, dot(toL, toL)).oneMinus();
      out.assign(lamp.mul(k).mul(img).mul(pass).mul(smoothstep(0, 1, s)).mul(local).mul(SEEN_GAIN));
    });
    return out;
  };
  if (perPixel) waves.lampLight = seaLight;

  /* Single scattering stepped evenly in angle about the light's entry into the air, so the 1/d² cancels, over the
     ray's span in each beam. Under the sea each sample finds where its light crossed the surface and inverts Snell. */
  const beamQuad = (() => {
    const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false });
    m.blending = THREE.AdditiveBlending;
    m.colorNode = Fn(() => {
      const v = normalize(positionWorld.sub(cameraPosition));
      const w0 = cameraPosition.sub(beam.src);
      // Fog and rain thicken the air: more to light, less light getting through
      const thick = u.rain.mul(0.8).add(u.hazeStrength.mul(0.2)).add(0.3);
      const center = dot(v, w0).negate();
      const impact = max(length(w0.add(v.mul(center))), 1);
      const c = w0.xz, vh = v.xz;
      // Per beam: (first angle, angle step, axis x, axis z) over the ray's span inside its wedge
      const spans = [[beam.axes.x, beam.axes.y], [beam.axes.z, beam.axes.w]].map(([ax, az]) => {
        // Sides, top, bottom, and far end, as GoosePond clips its fan
        const along = c.x.mul(ax).add(c.y.mul(az)), alongV = vh.x.mul(ax).add(vh.y.mul(az));
        const side = c.y.mul(ax).sub(c.x.mul(az)), sideV = vh.y.mul(ax).sub(vh.x.mul(az));
        let lo = float(0), hi = float(1e6);
        for (const [f0, k] of [
          [along.mul(beam.wedge).sub(side).add(LENS), alongV.mul(beam.wedge).sub(sideV)],
          [along.mul(beam.wedge).add(side).add(LENS), alongV.mul(beam.wedge).add(sideV)],
          [beam.reach.mul(3).sub(along), alongV.negate()],
          [along.mul(beam.top).sub(w0.y).add(LENS), alongV.mul(beam.top).sub(v.y)],
          [along.mul(LIFT).add(w0.y).add(LENS), alongV.mul(LIFT).add(v.y)],
        ]) {
          const kk = k.add(1e-7);
          const bound = f0.negate().div(kk);
          lo = max(lo, select(kk.greaterThan(0), bound, -1e6));
          hi = min(hi, select(kk.greaterThan(0), 1e6, bound));
        }
        const p0 = atan(lo.sub(center).div(impact)), p1 = atan(max(hi, lo).sub(center).div(impact));
        return vec4(p0, p1.sub(p0).div(float(steps)), ax, az).toVar();
      });
      const sum = float(0).toVar();
      // One loop body for every beam and step, with a uniform bound, so the compiler keeps it rolled
      Loop({ start: 0, end: steps.mul(BEAMS), type: 'int', condition: '<', name: 'j' }, ({ j }) => {
        const k = j.div(steps);
        const span = select(k.equal(0), spans[0], spans[1]);
        const ax = span.z, az = span.w;
        const phi = span.x.add(span.y.mul(float(j.sub(k.mul(steps))).add(0.5)));
        const delta = w0.add(v.mul(center.add(impact.mul(tan(phi)))));
        const d = impact.div(cos(phi));
        const off = max(delta.z.mul(ax).sub(delta.x.mul(az)).abs().sub(LENS), 0).div(max(delta.x.mul(ax).add(delta.z.mul(az)), 1).mul(beam.spread));
        const e = max(delta.y.abs().sub(LENS), 0).div(d.mul(LOBE));
        const lobe = exp(off.mul(off).add(e.mul(e)).negate()).mul(beam.sub.oneMinus()).toVar();
        If(beam.sub.greaterThan(0), () => {
          // Light reaching P left the water at S, on the straight path from the lamp; one step is close at this range
          const P = beam.src.add(delta);
          const toP = P.sub(beam.lamp);
          const S = beam.lamp.add(toP.mul(clamp(beam.surf.sub(beam.lamp.y).div(max(toP.y, 1e-3)), 0, 1)));
          const n = normalAt(S.x, S.z);
          // S lies on lamp → P, so this is P − S's direction without the 0 ÷ 0 when P sits under the surface
          const out = toP.div(max(length(toP), 1e-4));
          const ca = dot(out, n);
          const cw = waterCos(ca);
          // The underwater direction that leaves along `out`, Snell inverted; past the window ca ≤ 0 and none does
          const wDir = out.div(ETA).add(n.mul(cw.sub(ca.div(ETA))));
          const along = wDir.x.mul(ax).add(wDir.z.mul(az));
          const side = wDir.z.mul(ax).sub(wDir.x.mul(az)).div(max(along, 1e-3).mul(beam.spread));
          const lift = wDir.y.div(LOBE);
          const cast = exp(side.mul(side).add(lift.mul(lift)).negate()).mul(smoothstep(0, 0.05, along));
          const pass = fresnelT(max(ca, 1e-3), cw).mul(smoothstep(0, 0.02, ca)).mul(exp(length(S.sub(beam.lamp)).div(beam.clarity).negate()));
          lobe.addAssign(cast.mul(pass).mul(smoothstep(-1, 1, P.y.sub(beam.surf))).mul(beam.sub));
        });
        const mu = dot(v, delta).div(d).negate();
        const g = mu.mul(-2 * HG).add(1 + HG * HG);
        const phase = float((1 - HG * HG) / (4 * Math.PI)).div(g.mul(sqrt(g)));
        sum.addAssign(lobe.mul(phase).mul(exp(d.div(beam.reach).mul(thick).negate())).mul(span.y));
      });
      const e = uv().sub(0.5).abs().mul(-2).add(1);
      const edge = smoothstep(0, 0.25, min(e.x, e.y));
      const k = sum.div(impact).mul(thick).mul(beam.power).mul(seen()).mul(fog().mul(-0.5).add(1)).mul(edge);
      return vec4(lamp.mul(softCap(k.mul(BEAM_GAIN), 1.5)), 1);
    })();
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), m);
    mesh.frustumCulled = false;
    mesh.renderOrder = -14;
    return mesh;
  })();
  group.add(island, beamQuad, light, streak, glare);

  const shape = { xFrac: 0, width: 0, scale: 1, peak: 0.5, lampX: 0, lampY: 0, prof: new Float32Array(COLUMNS + 1), edge: new Float32Array(COLUMNS + 1) };
  function build() {
    const H = settings.rockHeight * shape.scale;
    for (let i = 0; i <= COLUMNS; i++) {
      const x = (i / COLUMNS - 0.5) * shape.width;
      const top = H * shape.prof[i] * shape.edge[i] - SKIRT * (1 - shape.edge[i]);
      positions.set([x, FOOT, 0, x, top, 0], i * 6);
    }
    geo.attributes.position.needsUpdate = true;
    shape.lampX = (shape.peak - 0.5) * shape.width;
    shape.lampY = H + MAST;
  }
  function reseed(s) {
    const rng = mulberry32(Math.floor(hash(s, 5, 55) * 4294967296));
    shape.xFrac = (rng() - 0.5) * 1.3;
    shape.width = 180 + 160 * rng();
    shape.scale = 0.85 + 0.3 * rng();
    const peak = 0.3 + 0.4 * rng();
    for (let i = 0; i <= COLUMNS; i++) {
      const t = i / COLUMNS;
      shape.prof[i] = Math.max(0, 1 - Math.abs(t - peak) / Math.max(peak, 1 - peak)) ** 0.8 * (0.75 + 0.5 * rng());
      shape.edge[i] = Math.min(1, Math.min(t, 1 - t) * 8);
    }
    shape.prof[Math.round(peak * COLUMNS)] = 1;
    shape.peak = Math.round(peak * COLUMNS) / COLUMNS;
    build();
  }
  reseed(seed);

  const axes = Array.from({ length: BEAMS }, () => new THREE.Vector3());
  const outs = Array.from({ length: BEAMS }, () => new THREE.Vector3());
  const lampWorld = new THREE.Vector3();
  const n = beam.normal.value;
  /* Out through the CPU normal for a ray cast along horizontal `a` tilted up one lobe: writes the direction into
     `o` and returns Fresnel × absorption, 0 under total internal reflection */
  const exitJs = (a, under, o) => {
    const t = Math.tan(LOBE), len = Math.hypot(1, t);
    const dx = a.x / len, dy = t / len, dz = a.z / len;
    const ci = dx * n.x + dy * n.y + dz * n.z;
    const k = 1 - ETA * ETA * (1 - ci * ci);
    if (ci <= 0 || k <= 0) { o.copy(a); return 0; }
    const ct = Math.sqrt(k), f = ct - ETA * ci;
    o.set(ETA * dx + f * n.x, ETA * dy + f * n.y, ETA * dz + f * n.z).normalize();
    return fresnelJs(ct, ci) * Math.exp(-Math.max(under, 0) / Math.max(ci, 0.1) / beam.clarity.value);
  };
  /* keepAt is clamp(len ÷ L − 1, 0, 1); one probe inside its ramp gives L. Without it, the pixel footprint's filter. */
  const keepLenAt = (textDist, rise) => {
    const keep = api.keepAt;
    if (!keep) return 4 * (DIST / textDist / PX_PER_M) / Math.max(Math.abs(rise) / DIST, 0.06);
    let len = 64; // m, past the FFT handoff, which keepAt treats apart
    for (let i = 0; i < 12; i++) {
      const f = keep(len, DIST);
      if (f > 0 && f < 1) return len / (f + 1);
      len = f <= 0 ? len * 2 : Math.max(len / 2, 32);
    }
    return keep(len, DIST) >= 1 ? 1e-3 : 1e5;
  };
  const api = {
    group,
    reseed,
    keepAt,
    /* lamp is world m, axes unit vectors as cast (dir is axes[0]), outs as they leave the sea, intensity 0 when
       hidden, reach m */
    beam: { lamp: lampWorld, axes, outs, get dir() { return axes[0]; }, intensity: 0, reach: settings.beamReach, color: lamp, lightAt, uniforms: beam },
    knobs: {
      rockHeight: { get: () => settings.rockHeight, set: (v) => { settings.rockHeight = v; build(); } },
      beam: { get: () => settings.beam, set: (v) => { settings.beam = v; } },
      beamReach: { get: () => settings.beamReach, set: (v) => { settings.beamReach = beam.reach.value = api.beam.reach = v; } },
      beamWidth: { get: () => settings.beamWidth, set: (v) => { settings.beamWidth = v; setWidth(v); } },
      beamTurn: { get: () => settings.beamTurn, set: (v) => { settings.beamTurn = v; } },
      beamPair: { get: () => settings.beamPair, set: (v) => { settings.beamPair = v; } },
      beamFlash: { get: () => settings.beamFlash, set: (v) => { settings.beamFlash = v; } },
      beamSteps: { get: () => settings.beamSteps, set: (v) => { settings.beamSteps = Math.max(1, Math.round(v)); } },
      beamWater: { get: () => beam.clarity.value, set: (v) => { beam.clarity.value = v; } },
    },
    update(t, camY, viewM, aspect, textDist) {
      const halfW = (viewM / (2 * textDist)) * aspect * DIST;
      const x = shape.xFrac * halfW;
      group.position.set(x, 0, -DIST);
      group.visible = camY + viewM / 2 > -10;
      // Each beat's pulse is centered mid-beat, so the Gaussian is near 0 at both edges
      const beats = ((((t / BAR_S + BAR_SHIFT) % 1) + 1) % 1) * BEATS.length;
      const beat = Math.floor(beats);
      glow.value = BEATS[beat] * Math.exp(-(((beats - beat - 0.5) / 0.2) ** 2));

      const lx = x + shape.lampX, ly = shape.lampY;
      lampWorld.set(lx, ly, -DIST);
      beam.lamp.value.copy(lampWorld);
      // m of sea over the lamp, and the drawn sea's normal there; the mesh's depth hides the rock itself
      let under = -1;
      n.set(0, 1, 0);
      if (group.visible) {
        const h = 4; // m
        under = surfaceAt(lx, -DIST) - ly;
        n.set((surfaceAt(lx - h, -DIST) - surfaceAt(lx + h, -DIST)) / (2 * h), 1, (surfaceAt(lx, -DIST - h) - surfaceAt(lx, -DIST + h)) / (2 * h)).normalize();
      }
      const sub = Math.min(1, Math.max(0, (under + 0.5) / 1.5));
      beam.surf.value = ly + under;
      beam.sub.value = sub;
      beam.near.value = group.visible && under > -40 ? 1 : 0;
      beam.src.value.set(lx, ly + Math.max(under, 0) * sub, -DIST);
      const w3 = Math.tan(3 * beam.spread.value);
      beam.wedge.value = w3 + (ESCAPE_SIDE - w3) * sub;
      beam.top.value = LIFT + (ESCAPE_TOP - LIFT) * sub;
      steps.value = Math.round(settings.beamSteps * (1 + 0.25 * sub));
      beam.keepLen.value = keepLenAt(textDist, camY - ly);
      drown.value = Math.min(1, Math.max(0, (under + 1) / 4));
      murk.value = Math.exp(-Math.max(under, 0) / beam.clarity.value);

      // At a 12 s turn and 48° apart, A faces the viewer on a strong beat and B 1.6 s later, on the third (weak) beat
      const toEye = Math.atan2(DIST, -lx);
      const t0 = (0.5 / BEATS.length - BAR_SHIFT) * BAR_S;
      const spin = (2 * Math.PI * (t - t0)) / settings.beamTurn;
      const sy = beam.src.value.y, el = Math.hypot(lx, camY - sy, DIST);
      const ex = -lx / el, ey = (camY - sy) / el, ez = DIST / el;
      let facing = 0;
      for (let k = 0; k < BEAMS; k++) {
        const a = toEye + spin - k * settings.beamPair * Math.PI / 180;
        axes[k].set(Math.cos(a), 0, Math.sin(a));
        const gain = 1 - sub + sub * exitJs(axes[k], under, outs[k]);
        const o = outs[k].lerp(axes[k], 1 - sub).normalize();
        beam.out[k].value.set(o.x, o.y, o.z, gain);
        // The flash: the eye's offset from this beam's axis in lobe widths, framed as lightAt frames it
        const ca = ex * o.x + ey * o.y + ez * o.z;
        const rl = Math.hypot(o.x, o.z) || 1, rx = -o.z / rl, rz = o.x / rl;
        const side = (ex * rx + ez * rz) / Math.max(ca, 1e-3) / beam.spread.value;
        const lift = (ex * -rz * o.y + ey * (rz * o.x - rx * o.z) + ez * rx * o.y) / Math.max(ca, 1e-3) / LOBE;
        if (ca > 0) facing += Math.exp(-(side * side + lift * lift)) * gain;
      }
      beam.axes.value.set(axes[0].x, axes[0].z, axes[1].x, axes[1].z);
      beam.power.value = api.beam.intensity = group.visible ? settings.beam : 0;
      flare.value = settings.beamFlash * settings.beam * facing;

      // A drowned lamp's glow sits in the crest over it, shifted and stretched along the slope, brighter where the
      // face turns toward the eye and dark where it turns away
      const ce = ex * n.x + ey * n.y + ez * n.z;
      const toward = ce > 0 ? fresnelJs(ce, Math.sqrt(1 - (1 - ce * ce) / (ETA * ETA))) : 0;
      murk.value *= 1 - sub + sub * Math.min(3, toward * 6);
      const slope = -n.x / n.y;
      const size = 26 * (1 + u.rain.value) * (1 + 2 * drown.value);
      glare.position.set(shape.lampX, sy, 2);
      glare.scale.set(GLARE, GLARE, 1);
      glare.visible = flare.value > 1e-3;
      light.position.set(shape.lampX - slope * Math.max(under, 0) * (1 - 1 / ETA), ly + Math.max(under, 0), 0);
      light.scale.set(size * (1 + 2 * Math.abs(slope) * drown.value), size, 1);
      light.rotation.z = Math.atan(slope) * drown.value;
      streak.position.set(shape.lampX, -45, 1);
      streak.scale.set(18, 90, 1);
      fitBeam(shape.lampX, sy, -x, camY, settings.beamReach * 3, beam.top.value, beam.wedge.value);
    },
    dispose() {
      if (waves.lampLight === seaLight) delete waves.lampLight;
      geo.dispose();
      islandMat.dispose();
      for (const m of [light, streak, beamQuad, glare]) {
        m.geometry.dispose();
        m.material.dispose();
      }
    },
  };

  /* Sizes the beam quad on the lamp's plane to cover the reach's clipped outline as the camera at (cx, camY) sees it */
  function fitBeam(lx, ly, cx, camY, R, top, wedge) {
    let x0 = lx, x1 = lx, y0 = ly, y1 = ly;
    for (const [dx, dz] of [[R, 0], [-R, 0], [0, R], [0, -R]]) {
      for (const dy of [R * top, -R * LIFT]) {
        const k = DIST / (DIST - dz);
        const px = cx + (lx + dx - cx) * k, py = camY + (ly + dy - camY) * k;
        x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py);
      }
    }
    // Padded so the feathered rim lands outside the reach; a refracted fan spreads wider
    const pad = 1.5 + wedge;
    beamQuad.position.set((x0 + x1) / 2, (y0 + y1) / 2, 0.5);
    beamQuad.scale.set((x1 - x0) * pad, (y1 - y0) * pad + 60, 1);
  }

  group.userData.beacon = api;
  return api;
}
