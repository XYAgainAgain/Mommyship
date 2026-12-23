import * as THREE from 'three';
import { MeshPhysicalNodeMaterial } from 'three/webgpu';
import {
  Fn, attribute, uniform, varyingProperty, positionLocal, normalLocal, uv, dFdx, dFdy, normalView, positionView,
  vec2, vec3, vec4, float, int, ivec2, sin, cos, atan, mix, clamp, smoothstep,
  floor, fract, min, max, fwidth, length, normalize, cross, dot, abs, step, Loop, If,
  Discard, output, screenCoordinate, texture, transformNormalToView, mx_noise_float,
} from 'three/tsl';
import { DEFAULTS, createRng } from './station-tree.js';
import { METRIC_PLATE } from './station-flatten.js';

export const PARAM_TEXELS = 6;
export const MAX_STATION_SLOTS = 8;

const DEFAULT_SURF = { panel: 1.3, seam: 1.0, rivet: 0.5, relief: 0.95, contrast: 0.8, sub: 0.5, flat: 0 };
const PAINTED_SURF = { panel: 0.68, seam: 0.38, rivet: 0.15, relief: 0.18, contrast: 0.3, sub: 0, flat: 1 };
const FAMILY_SURF = {
  'corporate-showroom': { panel: 0.5, seam: 0.7, rivet: 0.1, relief: 0.7, contrast: 0.4, sub: 0.65, flat: 0 },
  'rustbelt-industrial': { panel: 1.8, seam: 1.3, rivet: 0.9, relief: 1.0, contrast: 0.9, sub: 0.3, flat: 0 },
  'franchise-strip': { panel: 1.0, seam: 1.0, rivet: 0.4, relief: 0.9, contrast: 0.8, sub: 0.5, flat: 1 },
  'vice-circuit': { panel: 1.3, seam: 1.1, rivet: 0.5, relief: 1.0, contrast: 1.0, sub: 0.8, flat: 0 },
  's-class-luxe': { panel: 0.6, seam: 0.8, rivet: 0.15, relief: 0.6, contrast: 0.55, sub: 0.5, flat: 0 },
  'junker-lash-up': { panel: 1.5, seam: 1.1, rivet: 0.85, relief: 1.1, contrast: 0.95, sub: 0.4, flat: 0 },
};

// Raw /255 like the lab's hexToRgb: THREE.Color.set would linearize and darken every slot color.
function hexToRgb(hex, fallback) {
  const v = typeof hex === 'string' && /^#[0-9a-f]{6}$/i.test(hex) ? hex : fallback;
  const n = parseInt(v.slice(1), 16);
  return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255];
}

const U = {
  uTime: uniform(0),
  uPanelScale: uniform(2.2),
  uPanelContrast: uniform(0.55),
  uSeamWidth: uniform(0.05),
  uSeamDark: uniform(0.55),
  uMetal: uniform(0.35),
  uRough: uniform(0.55),
  uStripeAmt: uniform(0.18),
  uNormalAmp: uniform(0.6),
  uWinScale: uniform(6.0),
  uWinDensity: uniform(0.55),
  uWinBright: uniform(1.6),
  uBlinkA: uniform(new THREE.Vector3(1.0, 0.231, 0.188)),
  uBlinkB: uniform(new THREE.Vector3(0.49, 1.0, 0.69)),
  uBlinkRate: uniform(1.4),
  uBlinkBright: uniform(3.0),
  uEngBright: uniform(1.6),
  uEngFlicker: uniform(0.35),
  uSolarScale: uniform(8 / METRIC_PLATE),
  uSolarCol: uniform(new THREE.Vector3(0.7, 0.34, 0.05)),
  uSolarFrame: uniform(new THREE.Vector3(1.0, 0.68, 0.24)),
  uSolarRough: uniform(0.69),
  uSolarMetal: uniform(0.9),
  uSolarBright: uniform(3.75),
  uSolarSheen: uniform(2.75),
  uPaintMetal: uniform(0.69),
  uSolarRipple: uniform(1),
  uSolarGloss: uniform(1),
  uSolarGlossRough: uniform(0.12),
};

/* Per-object uniforms let cached design geometry be shared across pool slots with zero material clones. */
const uPoolSlot = uniform(0).onObjectUpdate(({ object }) => object.userData.stationSlot ?? 0);
const uStationFade = uniform(1).onObjectUpdate(({ object }) => object.userData.stationFade ?? 1);

/* Samplerless float32 DataTexture: float32 is unfilterable on WebGPU and fails Firefox validation with a sampler. */
const paramData = new Float32Array(PARAM_TEXELS * 4 * MAX_STATION_SLOTS);
const paramTex = new THREE.DataTexture(paramData, PARAM_TEXELS, MAX_STATION_SLOTS, THREE.RGBAFormat, THREE.FloatType);
paramTex.minFilter = THREE.NearestFilter;
paramTex.magFilter = THREE.NearestFilter;
paramTex.generateMipmaps = false;
paramTex.needsUpdate = true;
const uParamTex = texture(paramTex).setSampler(false);

const vLPos = varyingProperty('vec3', 'vLPos');
const vLNrm = varyingProperty('vec3', 'vLNrm');
const vPart = varyingProperty('float', 'vPart');
const vMeta = varyingProperty('float', 'vMeta');
const vStyle = varyingProperty('float', 'vStyle');
const vEdge = varyingProperty('float', 'vEdge');
const vCavity = varyingProperty('float', 'vCavity');
const vWearMul = varyingProperty('float', 'vWearMul');
const vPartSize = varyingProperty('float', 'vPartSize');
const vSlot = varyingProperty('float', 'vSlot');

const hullVert = Fn(() => {
  const iA = attribute('aInfoA', 'vec4');
  const iB = attribute('aInfoB', 'vec4');
  vLPos.assign(positionLocal.xyz);
  vLNrm.assign(normalLocal.xyz);
  vPart.assign(iA.x); vMeta.assign(iA.y); vStyle.assign(iA.z); vEdge.assign(iA.w);
  vCavity.assign(iB.x); vWearMul.assign(iB.y); vPartSize.assign(iB.z); vSlot.assign(iB.w);
  return positionLocal;
});

const hash2 = Fn(([p]) => fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453)));

/* Per-axis bias prevents 45-degree faces from flipping triplanar plane picks on Firefox varying wobble. */
const triW = Fn(([nrm]) => {
  const an = abs(nrm).mul(vec3(1.0, 0.995, 0.99));
  const wx = step(an.y, an.x).mul(step(an.z, an.x));
  const wy = step(an.x, an.y).mul(step(an.z, an.y)).mul(float(1).sub(wx));
  const wz = clamp(float(1).sub(wx).sub(wy), float(0), float(1));
  return vec3(wx, wy, wz);
});
const triPick = (pos, w) => pos.zy.mul(w.x).add(pos.xz.mul(w.y)).add(pos.xy.mul(w.z));

const hexEdge = Fn(([pos, scale]) => {
  const SQRT3 = float(1.7320508), INV3 = float(0.5773503);
  const px = pos.x.mul(scale), py = pos.y.mul(scale).mul(SQRT3);
  const cAx = floor(px).add(0.5), cAy = floor(py.mul(INV3)).add(0.5);
  const cBx = floor(px.sub(0.5)).add(0.5), cBy = floor(py.mul(INV3).sub(INV3)).add(0.5);
  const uAx = px.sub(cAx), uAy = py.sub(cAy.mul(SQRT3));
  const uBx = px.sub(cBx).sub(0.5), uBy = py.sub(cBy.mul(SQRT3)).sub(SQRT3.mul(0.5));
  const dA = uAx.mul(uAx).add(uAy.mul(uAy));
  const dB = uBx.mul(uBx).add(uBy.mul(uBy));
  const useB = step(dB, dA);
  const lx = mix(uAx, uBx, useB), ly = mix(uAy, uBy, useB);
  const cx = mix(cAx, cBx.add(0.5), useB), cy = mix(cAy, cBy.add(0.5), useB);
  const radius = float(0.5);
  const he = radius.mul(INV3);
  const tAng = atan(ly, lx.add(float(1e-6))).mul(0.954929).add(0.5);
  const angle = floor(tAng).mul(1.047198);
  const ca = cos(angle), sa = sin(angle);
  const rx = lx.mul(ca).add(ly.mul(sa));
  const ry = lx.mul(sa).negate().add(ly.mul(ca));
  const oy = clamp(ry, he.negate(), he);
  const d = clamp(length(vec2(rx.sub(radius), ry.sub(oy))).div(radius), float(0), float(1));
  return vec3(d, cx, cy);
});

const panelInfo = Fn(([puv, meta, scale, seamW, hexPlate, subAmt]) => {
  const pc = puv.mul(scale).add(meta.mul(7.31).mul(float(1).sub(painted)));
  const cell = floor(pc);
  const f = fract(pc);
  const edge = min(min(f.x, float(1).sub(f.x)), min(f.y, float(1).sub(f.y))).toVar();
  const cellV = hash2(cell).toVar();
  const seamMul = float(1).toVar();
  If(hexPlate.greaterThan(0.5), () => {
    const hx = hexEdge(puv.add(meta.mul(3.7)), scale);
    edge.assign(hx.x.mul(0.5));
    cellV.assign(hash2(hx.yz));
  }).Else(() => {
    const subGate = step(float(1).sub(subAmt), hash2(cell.add(11.3)));
    const sf = fract(pc.mul(3.0));
    const subEdge = min(min(sf.x, float(1).sub(sf.x)), min(sf.y, float(1).sub(sf.y))).mul(0.3333);
    seamMul.assign(mix(float(1), smoothstep(float(0), seamW.mul(0.7), subEdge).mul(0.4).add(0.6), subGate));
    cellV.assign(cellV.mul(0.85).add(hash2(floor(pc.mul(3.0))).mul(0.15).mul(subGate)));
  });
  const seam = smoothstep(float(0), seamW, edge).mul(seamMul);
  const band = floor(pc.y.mul(0.5));
  const stripe = step(float(1).sub(U.uStripeAmt), hash2(vec2(band, meta.mul(3.7).add(1.0))));
  return vec3(cellV, seam, stripe);
});

const partIs = (k) => step(abs(vPart.sub(float(k))), float(0.25));
const styleIs = (k) => step(abs(vStyle.sub(float(k))), float(0.25));

const slotI = int(clamp(vSlot.add(uPoolSlot), float(0), float(MAX_STATION_SLOTS - 1)).add(0.5));
const pR0 = uParamTex.sample(ivec2(int(0), slotI));
const pR1 = uParamTex.sample(ivec2(int(1), slotI));
const pR2 = uParamTex.sample(ivec2(int(2), slotI));
const pR3 = uParamTex.sample(ivec2(int(3), slotI));
const pR4 = uParamTex.sample(ivec2(int(4), slotI));
const pR5 = uParamTex.sample(ivec2(int(5), slotI));
const slotHullBase = pR0.xyz, slotWeather = pR0.w;
const slotHullAccent = pR1.xyz, slotHueDrift = pR1.w;
const slotWinCol = pR2.xyz, slotWearBase = pR2.w;
const slotEngCol = pR3.xyz, slotHexPlate = pR3.w;
const slotPanelMul = pR4.x, slotSeamMul = pR4.y, slotRivet = pR4.z, slotReliefMul = pR4.w;
const slotContrast = pR5.x, slotSub = pR5.y, slotFlatHull = pR5.z, painted = pR5.w;

const sharedNrm = normalize(vLNrm);
const sharedW = triW(sharedNrm);
const sharedPuv = mix(triPick(vLPos, sharedW), uv(), painted);
/* Quantize flat meta varying so interpolator wobble is not amplified by the sin hash into speckle. */
const sharedMeta = vMeta.mul(255.0).add(0.5).floor().div(255.0);

// Painted habitats: style 3 is solid colored glass, 6 its bright trim, and any other style a lit window grid.
const paintedHabitat = painted.mul(partIs(1));
const tintedGlass = paintedHabitat.mul(max(styleIs(3), styleIs(6)));
// Painted hull in style 3 is an opening: matte black, so holes never mirror the sun.
const paintedVoid = painted.mul(partIs(0)).mul(styleIs(3));
const grazing = float(1).sub(clamp(dot(normalView, normalize(positionView.negate())), float(0), float(1)));

const wS1 = styleIs(1), wS2 = styleIs(2), wS3 = styleIs(3), wS5 = styleIs(5), wS6 = styleIs(6);
const wS0 = clamp(float(1).sub(wS1).sub(wS2).sub(wS3).sub(wS5).sub(wS6), float(0), float(1));
const byStyle = (a, b, c, d, e, g) =>
  wS0.mul(a).add(wS1.mul(b)).add(wS2.mul(c)).add(wS3.mul(d)).add(wS5.mul(e)).add(wS6.mul(g));
const effHexPlate = slotHexPlate.mul(wS2);
const winDamp = float(1).sub(partIs(1).mul(0.8));
const styleScaleMul = byStyle(1.0, 0.6, 1.05, 1.0, 0.95, 1.0);
const styleSeamMul = byStyle(1.0, 0.55, 1.2, 0.0, 0.9, 0.85);
const styleRivetMul = byStyle(0.85, 0.12, 1.0, 0.0, 0.45, 0.35).mul(winDamp);
const styleReliefMul = byStyle(1.0, 0.3, 1.25, 0.0, 0.65, 0.55).mul(winDamp);
const styleSubMul = byStyle(0.7, 0.25, 1.0, 0.0, 0.55, 0.5).mul(winDamp);
const effSeamMul = slotSeamMul.mul(styleSeamMul);
const effRivet = slotRivet.mul(styleRivetMul);
const effReliefSlot = slotReliefMul.mul(styleReliefMul);

const antiTile = mx_noise_float(vLPos.mul(0.33).add(slotHueDrift.mul(9.7))).mul(0.5).add(0.5);
const scaleDrift = mix(float(1).add(antiTile.sub(0.5).mul(0.25)), float(1), slotFlatHull);
// Painted metric UVs are snapped to whole METRIC_PLATE plates per face, so that scale is fixed.
const sharedScale = mix(U.uPanelScale.mul(scaleDrift).mul(slotPanelMul).mul(styleScaleMul), float(1 / METRIC_PLATE), painted);
const effSub = slotSub.mul(smoothstep(float(0.12), float(0.45), vPartSize)).mul(styleSubMul);
const sharedPanel = panelInfo(sharedPuv, sharedMeta, sharedScale,
  U.uSeamWidth.mul(effSeamMul).max(float(0.004)), effHexPlate, effSub);

const effWeather = clamp(
  slotWeather.mul(slotWearBase).mul(vWearMul)
    .mul(float(1).add(vCavity.mul(1.4)))
    .mul(float(1).sub(vEdge.mul(0.6)))
    .add(antiTile.sub(0.5).mul(0.15)),
  float(0), float(1));

const rustMask = Fn(([p, seed]) => {
  const out = float(0).toVar();
  If(abs(vStyle.sub(float(5))).lessThan(0.25), () => {
    const pos = p.mul(0.61).add(seed).toVar();
    const xamount = float(-0.3).mul(mx_noise_float(pos.mul(3.85)).add(4.0));
    const k = mx_noise_float(pos).toVar();
    Loop({ start: 0, end: 4 }, () => {
      pos.mulAssign(2.0);
      k.addAssign(mx_noise_float(pos));
    });
    const cov = clamp(k.sub(xamount), float(0), float(15)).mul(0.7);
    out.assign(float(1).sub(clamp(cov, float(0), float(1))));
  });
  return out;
});
const sharedRust = rustMask(vLPos, sharedMeta.mul(19.7));

const hue2rgb = Fn(([h]) => {
  const r = abs(h.mul(6.0).sub(3.0)).sub(1.0);
  const g = float(2).sub(abs(h.mul(6.0).sub(2.0)));
  const b = float(2).sub(abs(h.mul(6.0).sub(4.0)));
  return clamp(vec3(r, g, b), vec3(0), vec3(1));
});

// Thin-line mask on p's unit lattice, AA'd by footprint w and faded to mean coverage once lines go sub-pixel.
const gridLines = (p, w, width) => {
  const f = fract(p);
  const d = min(f, vec2(1).sub(f));
  const m = vec2(1).sub(smoothstep(vec2(width).sub(w), vec2(width).add(w), d));
  return mix(max(m.x, m.y), float(width * 3.6), smoothstep(float(0.3), float(0.8), max(w.x, w.y)));
};

/* Cells run along the metric-UV v axis (petal length); returns (frame, busbar, fine-cell gap, cell hash). */
const solarGrid = Fn(([puv]) => {
  const g = puv.mul(vec2(U.uSolarScale, U.uSolarScale.mul(0.75)));
  const fw = fwidth(g);
  const frame = gridLines(g, fw, 0.055);
  const s = fract(g.x.mul(3.0));
  const wb = fw.x.mul(3.0);
  const bus = mix(float(1).sub(smoothstep(float(0.05).sub(wb), float(0.05).add(wb), min(s, float(1).sub(s)))),
    float(0.1), smoothstep(float(0.3), float(0.8), wb));
  const gaps = gridLines(g.mul(vec2(4.0, 3.0)), fw.mul(vec2(4.0, 3.0)), 0.07);
  return vec4(frame, bus.mul(float(1).sub(frame)), gaps.mul(float(1).sub(frame)), hash2(floor(g)));
});
const sharedSolar = solarGrid(sharedPuv);
/* vEdge rims the part's bounding box, which on panels and the bell traces the outer frame. */
const solarRim = smoothstep(float(0.55), float(0.95), vEdge);

const hullHeight = Fn(([puv, p3, meta, scale, sw, hexPlate, rivetDen, subAmt]) => {
  const pc = puv.mul(scale).add(meta.mul(7.31).mul(float(1).sub(painted)));
  const cell = floor(pc);
  const f = fract(pc);
  const ex = min(f.x, float(1).sub(f.x)), ey = min(f.y, float(1).sub(f.y));
  const d = min(ex, ey).toVar();
  const rivetH = float(0).toVar();
  const subH = float(0).toVar();
  If(hexPlate.greaterThan(0.5), () => {
    const hx = hexEdge(puv.add(meta.mul(3.7)), scale);
    d.assign(hx.x.mul(0.5));
    const gate = step(float(1).sub(rivetDen.mul(0.6)), hash2(hx.yz.add(3.17)));
    rivetH.assign(smoothstep(float(0.43), float(0.49), d).mul(gate).mul(0.05));
  }).Else(() => {
    const subGate = step(float(1).sub(subAmt), hash2(cell.add(11.3)));
    const sf = fract(pc.mul(3.0));
    const subEdge = min(min(sf.x, float(1).sub(sf.x)), min(sf.y, float(1).sub(sf.y))).mul(0.3333);
    subH.assign(smoothstep(float(0), sw.mul(0.4), subEdge).sub(1.0).mul(0.04).mul(subGate));
    const cd = length(vec2(ex, ey));
    const gate = step(float(1).sub(rivetDen), hash2(cell.add(3.17)));
    rivetH.assign(float(1).sub(smoothstep(float(0), float(0.13), cd)).mul(gate).mul(0.11));
  });
  const valley = smoothstep(float(0), sw, d);
  const lip = float(1).sub(smoothstep(float(0), sw.mul(0.35), abs(d.sub(sw))));
  const seamH = valley.sub(1.0).mul(0.16).add(lip.mul(0.035));
  const nearSeam = float(1).sub(smoothstep(sw, sw.mul(2.0), d));
  const micro = mx_noise_float(p3.mul(13.0)).mul(0.012).mul(nearSeam)
    .add(mx_noise_float(p3.mul(34.0)).mul(0.006));
  return seamH.add(subH).add(rivetH).add(micro);
});

/* Perturbed normal from three tangent neighbors; length floor prevents NaN on degenerate crosses. */
const approximateNormal = Fn(([pos, posU, posV]) => {
  const c = cross(posU.sub(pos), posV.sub(pos));
  return transformNormalToView(c.div(length(c).max(float(1e-5))));
});

const hullNormal = Fn(() => {
  const N = sharedNrm;
  const upRef = mix(vec3(0, 1, 0), vec3(1, 0, 0), step(float(0.99), abs(N.y)));
  const T = normalize(cross(upRef, N));
  const B = cross(N, T);
  const eps = float(0.02);
  const amp = U.uNormalAmp.mul(effReliefSlot);
  const sw = float(0.06).mul(effSeamMul).max(float(0.004));
  // Invert the screen-to-surface Jacobian so relief follows the same unwrap as the paint.
  const dx = dFdx(vLPos), dy = dFdy(vLPos);
  const dualX = cross(dy, N), dualY = cross(N, dx);
  const det = dot(dx, dualX);
  const inv = det.div(det.mul(det).max(1e-24));
  const du = dFdx(uv()), dv = dFdy(uv());
  const offset = axis => mix(triPick(axis, sharedW),
    du.mul(dot(axis, dualX)).add(dv.mul(dot(axis, dualY))).mul(inv), painted).mul(eps);
  const dT = offset(T);
  const dB = offset(B);
  const h0 = hullHeight(sharedPuv, vLPos, sharedMeta, sharedScale, sw, effHexPlate, effRivet, effSub);
  const hT = hullHeight(sharedPuv.add(dT), vLPos.add(T.mul(eps)), sharedMeta, sharedScale, sw, effHexPlate, effRivet, effSub);
  const hB = hullHeight(sharedPuv.add(dB), vLPos.add(B.mul(eps)), sharedMeta, sharedScale, sw, effHexPlate, effRivet, effSub);
  // Solar foil ripples and each cell tilts a few degrees, so the key light's glint sweeps instead of flashing.
  const solarH = (q) => {
    const g = q.mul(vec2(U.uSolarScale, U.uSolarScale.mul(0.75)));
    const tilt = hash2(floor(g)).sub(0.5).mul(fract(g.x).sub(0.5)).div(U.uSolarScale).mul(0.12);
    return sin(q.y.mul(2.3)).mul(0.035).add(sin(q.x.mul(1.7).add(q.y.mul(0.9))).mul(0.02)).add(tilt)
      .mul(U.uSolarRipple).mul(partIs(4));
  };
  const pos = vLPos.add(N.mul(h0.mul(amp).add(solarH(sharedPuv))));
  const posT = vLPos.add(T.mul(eps)).add(N.mul(hT.mul(amp).add(solarH(sharedPuv.add(dT)))));
  const posB = vLPos.add(B.mul(eps)).add(N.mul(hB.mul(amp).add(solarH(sharedPuv.add(dB)))));
  return approximateNormal(pos, posT, posB);
});

const hullColor = Fn(() => {
  const puv = sharedPuv;
  const pi = sharedPanel;
  const s1 = styleIs(1), s2 = styleIs(2), s3 = styleIs(3);
  const s0 = clamp(float(1).sub(s1).sub(s2).sub(s3), float(0), float(1));

  const base = mix(slotHullBase, slotHullAccent, pi.z.mul(float(1).sub(painted)));
  const grid = base.mul(float(0.82).add(pi.x.mul(U.uPanelContrast).mul(slotContrast).mul(scaleDrift).mul(0.36)))
    .mul(mix(U.uSeamDark, float(1), pi.y));

  const gc = puv.mul(vec2(1.4, 5.5)).add(sharedMeta.mul(3.1));
  const gcell = floor(gc);
  const gf = fract(gc);
  const inset = step(hash2(gcell), float(0.14));
  const gmask = smoothstep(float(0.1), float(0.2), gf.x).mul(float(1).sub(smoothstep(float(0.8), float(0.9), gf.x)))
    .mul(smoothstep(float(0.2), float(0.35), gf.y)).mul(float(1).sub(smoothstep(float(0.65), float(0.8), gf.y)));
  const clean = mix(slotHullBase, vec3(0.93, 0.94, 0.97), float(0.72))
    .mul(float(1).sub(inset.mul(gmask).mul(0.35)));

  const armor = grid.mul(0.62);
  const glass = vec3(0.02, 0.03, 0.05);
  const styled = grid.mul(s0).add(clean.mul(s1)).add(armor.mul(s2)).add(glass.mul(s3)).toVar();

  const s5 = styleIs(5);
  const rustTone = mix(vec3(0.42, 0.19, 0.06), vec3(0.18, 0.08, 0.04),
    mx_noise_float(vLPos.mul(9.0)).mul(0.5).add(0.5));
  const rusted = mix(clean, rustTone, sharedRust.mul(effWeather));
  styled.assign(mix(styled, rusted, s5));

  const cellCol = U.uSolarCol.mul(float(0.85).add(sharedSolar.w.mul(0.3)));
  const cells = mix(cellCol, cellCol.mul(0.22), sharedSolar.z);
  const solar = mix(mix(mix(cells, vec3(0.82, 0.62, 0.32), sharedSolar.y), U.uSolarFrame, sharedSolar.x), U.uSolarFrame, solarRim);
  const orangeFoil = max(styleIs(2), step(vLNrm.y, float(-0.5)));
  const paintTint = mix(vec3(1.0, 1.1, 1.0), vec3(0.92, 0.62, 0.42), orangeFoil);
  // Grazing-angle gold lifts the albedo, so the sheen only shows where the key light reaches.
  const fres = grazing.pow(3.0);
  const foil = mix(solar, solar.mul(paintTint), painted).mul(mix(float(1.2), U.uSolarBright, painted))
    .add(U.uSolarFrame.mul(fres.mul(U.uSolarSheen)));
  const col = mix(styled, foil, partIs(4)).toVar();
  col.assign(mix(col, slotHullAccent.mul(float(0.75).add(pi.x.mul(0.25))), partIs(5)));
  col.assign(mix(col, vec3(0.03, 0.03, 0.035), clamp(partIs(2).add(partIs(3)), float(0), float(1))));

  col.assign(mix(col, slotWinCol.mul(0.1), paintedHabitat).mul(float(1).sub(paintedVoid.mul(0.8))));

  const chip = smoothstep(float(0.4), float(0.85), vEdge).mul(clamp(effWeather.add(float(0.12)), float(0), float(1)));
  col.assign(mix(col, mix(col, vec3(0.72, 0.74, 0.78), float(0.7)), chip.mul(0.6)));
  const grime = clamp(vCavity.mul(effWeather).mul(1.3), float(0), float(1));
  col.assign(col.mul(float(1).sub(grime.mul(0.5))));
  col.assign(col.mul(mix(vec3(1.03, 0.99, 0.97), vec3(0.97, 1.0, 1.04), antiTile)));
  return col.mul(float(1).add(painted.mul(2.45).mul(float(1).sub(partIs(4)))));
});

const hullRoughness = Fn(() => {
  const pi = sharedPanel;
  const base = U.uRough.add(pi.x.sub(0.5).mul(0.25));
  const styled = mix(
    mix(mix(base, float(0.48), styleIs(1)), clamp(base.add(float(0.18)), float(0), float(1)), styleIs(2)),
    float(0.12), styleIs(3)).toVar();
  styled.assign(mix(styled, clamp(float(0.5).add(sharedRust.mul(effWeather).mul(0.4)), float(0), float(1)), styleIs(5)));
  const solarR = mix(mix(mix(mix(U.uSolarRough, float(0.55), sharedSolar.z), float(0.3), sharedSolar.y),
    float(0.22), sharedSolar.x), float(0.16), solarRim);
  const worn = mix(styled, solarR, partIs(4)).sub(vEdge.mul(0.3)).add(vCavity.mul(effWeather).mul(0.35));
  return clamp(mix(mix(worn, float(0.12), tintedGlass), float(1), paintedVoid), float(0.05), float(1));
});

const hullMetalness = Fn(() => {
  const m = mix(mix(U.uMetal, float(0.2), styleIs(1)), float(0.05), styleIs(3)).toVar();
  m.assign(mix(m, max(m, U.uPaintMetal), painted));
  m.assign(mix(m, float(0.12), styleIs(5).mul(effWeather).mul(0.8)));
  m.assign(mix(m, float(0), max(paintedHabitat, paintedVoid)));
  m.assign(clamp(m.add(vEdge.mul(effWeather).mul(0.4)), float(0), float(1)));
  const solarM = mix(mix(mix(mix(U.uSolarMetal, float(0.15), sharedSolar.z), float(0.45), sharedSolar.y),
    float(0.5), sharedSolar.x), float(0.6), solarRim);
  return clamp(mix(m, solarM, partIs(4)), float(0), float(1));
});

const hullEmissive = Fn(() => {
  const puv = sharedPuv;
  const isGlass = styleIs(3);
  const wc = vec2(puv.x.mul(U.uWinScale), puv.y.mul(U.uWinScale).mul(2.2)).add(sharedMeta.mul(13.7));
  const wcell = floor(wc);
  const wf = fract(wc);
  const lit = step(hash2(wcell), U.uWinDensity);
  const mx = smoothstep(float(0.18), float(0.30), wf.x).mul(float(1).sub(smoothstep(float(0.70), float(0.82), wf.x)));
  const my = smoothstep(float(0.22), float(0.36), wf.y).mul(float(1).sub(smoothstep(float(0.64), float(0.78), wf.y)));
  const warm = mix(slotWinCol, slotWinCol.mul(vec3(1.15, 0.85, 0.6)), step(0.7, hash2(wcell.add(5.0))));
  const winE = warm.mul(lit).mul(mx).mul(my).mul(U.uWinBright).mul(partIs(1)).mul(float(1).sub(isGlass));

  const gpc = puv.mul(U.uWinScale.mul(0.35)).add(sharedMeta.mul(4.7));
  const gcell = floor(gpc);
  const gpf = fract(gpc);
  const mullion = smoothstep(float(0.04), float(0.09),
    min(min(gpf.x, float(1).sub(gpf.x)), min(gpf.y, float(1).sub(gpf.y))));
  const paneLit = float(0.35).add(hash2(gcell).mul(0.65));
  const glassTint = mix(slotWinCol, vec3(0.75, 0.9, 1.0), step(0.6, hash2(gcell.add(9.0))));
  const glassE = glassTint.mul(paneLit).mul(mullion).mul(U.uWinBright).mul(0.55).mul(isGlass).mul(partIs(1));

  const isHalf = styleIs(6);
  const hp = puv.mul(9.0);
  const hrow = floor(hp.y);
  const hx = hp.x.add(fract(hrow.mul(0.5)));
  const hcell = vec2(floor(hx), hrow);
  const hf = vec2(fract(hx), fract(hp.y)).sub(0.5);
  const puls = sin(U.uTime.mul(2.0).add(hcell.x.mul(0.6))).mul(0.08).add(0.36);
  const dotM = float(1).sub(smoothstep(puls.sub(0.1), puls, length(hf)));
  const hue = fract(U.uTime.mul(0.07).add(sharedMeta));
  const halfE = hue2rgb(hue).mul(dotM).mul(U.uEngBright).mul(isHalf).mul(partIs(2));

  const flick = float(1).add(mx_noise_float(vec3(U.uTime.mul(7.0), vMeta.mul(53.0), float(0))).mul(U.uEngFlicker));
  const engE = slotEngCol.mul(U.uEngBright).mul(flick).mul(partIs(2)).mul(float(1).sub(isHalf));

  // Blinker meta in (-2, -1] chases around the station; -3 alternates A/B each pulse.
  const alternate = step(vMeta, float(-2.5));
  const chase = step(vMeta, float(-0.5)).sub(alternate);
  const turns = U.uTime.mul(U.uBlinkRate).mul(mix(float(1), float(0.25), chase));
  const cyc = sin(turns.mul(6.2831).add(vMeta.mul(6.2831))).mul(0.5).add(0.5);
  // The narrower chase pulse keeps one tip of six lit at a time.
  const blink = smoothstep(mix(float(0.82), float(0.93), chase), mix(float(0.95), float(0.99), chase), cyc);
  // Alternating lights swap color on whole turns, while the pulse is dark.
  const pick = mix(mix(step(0.55, fract(sharedMeta.mul(9.173))), float(0), chase), step(0.5, fract(turns.mul(0.5))), alternate);
  const bcol = mix(U.uBlinkA, U.uBlinkB, pick);
  const blinkE = bcol.mul(U.uBlinkBright).mul(blink).mul(partIs(3));

  // Two panes per metric plate, so a one-by-two-plate panel shows a 2×4 window grid.
  const pane = puv.mul(2 / METRIC_PLATE);
  const paneF = abs(fract(pane).sub(0.5));
  const paneGap = float(1).sub(smoothstep(float(0.4), float(0.5), max(paneF.x, paneF.y)));
  const windows = slotWinCol.mul(paneGap.mul(0.75).add(0.25)).mul(hash2(floor(pane).add(17.0)).mul(0.5).add(0.6));
  const cyan = slotWinCol.add(vec3(0.0, 0.35, 0.1));
  // The edge channel runs 0 at a glass panel's center to 1 on its seams.
  const seamW = fwidth(vEdge).max(float(0.004));
  const seam = smoothstep(float(0.95).sub(seamW), float(0.95).add(seamW), vEdge);
  const glassBody = mix(slotWinCol.mul(0.34).add(vec3(0, 0.03, 0)), slotWinCol.mul(0.24), smoothstep(float(0.25), float(0.85), vEdge));
  const tinted = mix(mix(glassBody, cyan.mul(0.8), grazing.pow(2.5)), cyan.mul(0.8), max(styleIs(6), seam));
  const paintedE = mix(windows.mul(U.uWinBright).mul(0.7), tinted, tintedGlass).mul(partIs(1));

  return mix(winE.add(glassE), paintedE, painted).add(engE).add(halfE).add(blinkE);
});

/* IGN discard runs in outputNode after PBR derivatives so Firefox WGSL uniformity checks pass. */
const hullOutput = Fn(() => {
  const ign = fract(float(52.9829189).mul(
    fract(float(0.06711056).mul(screenCoordinate.x)
      .add(float(0.00583715).mul(screenCoordinate.y)))
  ));
  If(ign.greaterThanEqual(uStationFade), () => {
    Discard();
  });
  return output;
});

let sharedMaterial = null;

/* Single shared MeshPhysicalNodeMaterial across the galaxy; never cloned per station. */
export function getStationMaterial(lightsNode = null) {
  if (!sharedMaterial) {
    const m = new MeshPhysicalNodeMaterial();
    m.positionNode = hullVert();
    m.colorNode = hullColor();
    m.roughnessNode = hullRoughness();
    m.metalnessNode = hullMetalness();
    m.emissiveNode = hullEmissive();
    m.normalNode = hullNormal();
    // Clearcoat gives the solar foil a crisp second lobe; there is no env map, so the shine is all highlight.
    m.clearcoatNode = partIs(4).mul(U.uSolarGloss);
    m.clearcoatRoughnessNode = U.uSolarGlossRough;
    m.clearcoatNormalNode = m.normalNode;
    m.outputNode = hullOutput();
    /* FrontSide prevents buried greeble backfaces from z-fighting outer hull plates. */
    m.side = THREE.FrontSide;
    if (lightsNode) m.lightsNode = lightsNode;
    sharedMaterial = m;
    for (let i = 0; i < MAX_STATION_SLOTS; i++) {
      writeStationSlot(i, { rootParams: DEFAULTS, family: null, jitterSeed: i + 1 });
    }
  } else if (lightsNode && !sharedMaterial.lightsNode) {
    sharedMaterial.lightsNode = lightsNode;
  }
  return sharedMaterial;
}

export function setStationTime(t) {
  U.uTime.value = t;
}

export function writeStationSlot(slotIndex, { rootParams = DEFAULTS, family = null, jitterSeed = 0 } = {}) {
  if (slotIndex < 0 || slotIndex >= MAX_STATION_SLOTS) return;
  const base = hexToRgb(rootParams.hullBase, DEFAULTS.hullBase);
  const acc = hexToRgb(rootParams.hullAccent, DEFAULTS.hullAccent);
  const win = hexToRgb(rootParams.winCol, DEFAULTS.winCol);
  const eng = hexToRgb(rootParams.engCol, DEFAULTS.engCol);
  const isPainted = !!rootParams.painted;
  const surf = isPainted ? PAINTED_SURF : (family && FAMILY_SURF[family]) || DEFAULT_SURF;
  const rng = createRng((jitterSeed ^ 0x9e37) | 0);
  const hueDrift = (rng.next() - 0.5) * 0.6;
  const wearBase = 0.7 + rng.next() * 0.6;
  const weather = typeof rootParams.weather === 'number' ? rootParams.weather : 0.65;
  const hex = rootParams.hex ? 1 : 0;

  const o = slotIndex * PARAM_TEXELS * 4;
  paramData[o] = base[0]; paramData[o + 1] = base[1]; paramData[o + 2] = base[2]; paramData[o + 3] = weather;
  paramData[o + 4] = acc[0]; paramData[o + 5] = acc[1]; paramData[o + 6] = acc[2]; paramData[o + 7] = isPainted ? 0 : hueDrift;
  paramData[o + 8] = win[0]; paramData[o + 9] = win[1]; paramData[o + 10] = win[2]; paramData[o + 11] = wearBase;
  paramData[o + 12] = eng[0]; paramData[o + 13] = eng[1]; paramData[o + 14] = eng[2]; paramData[o + 15] = hex;
  paramData[o + 16] = surf.panel; paramData[o + 17] = surf.seam; paramData[o + 18] = surf.rivet; paramData[o + 19] = surf.relief;
  paramData[o + 20] = surf.contrast; paramData[o + 21] = surf.sub; paramData[o + 22] = surf.flat || 0; paramData[o + 23] = isPainted ? 1 : 0;
  paramTex.needsUpdate = true;
}

export function disposeStationMaterial() {
  if (sharedMaterial) {
    sharedMaterial.dispose();
    sharedMaterial = null;
  }
  paramTex.dispose();
}
