import * as THREE from 'three/webgpu';
import { Fn, vec2, vec3, vec4, uv, exp, mix, normalize, positionLocal, step, smoothstep, min, max, length } from 'three/tsl';
import { instancedQuads, slot, uTextDist, PX_PER_M, uViewM, uAspect, disc, lightningColor } from '../core/index.js';
import { MAX_SEGMENTS } from './storm.js';
import { aboveLine, paletteNode } from './common.js';
import { lineAt } from './surface.js';

// World y (m) of the strike glows and the flash wash on the text plane, and their largest half height
const GLOW_Y = -14, WASH_Y = -10, GLOW_HALF = 30;
export const SEA_GLOW = [GLOW_Y - GLOW_HALF, WASH_Y + GLOW_HALF];

/* MAX_SEGMENTS quads per channel slot, rewritten when the slot takes a new strike: aSeg = (x0, y0, x1, y1)
   world m, aMeta = (z, weight, reveal 0–1 from the start, 1 for a crawler), aLive = (channel, reveal, tint r, 0) */
export function createBolts(u, waves, channels) {
  const count = channels * MAX_SEGMENTS;
  const geo = instancedQuads(count, ['aSeg', 'aMeta', 'aLive'], (rng, row) => {
    row[0] = [0, 0, 0, 0];
    row[1] = [-1000, 0, 2, 0];
    row[2] = [0, 0, 0, 0];
  });
  const segAttr = geo.getAttribute('aSeg'), metaAttr = geo.getAttribute('aMeta'), liveAttr = geo.getAttribute('aLive');
  const liveArr = liveAttr.array;
  const seg = slot('aSeg'), meta = slot('aMeta'), live = slot('aLive');
  const p0 = seg.xy, p1 = seg.zw;
  const dir = normalize(p1.sub(p0).add(vec2(0, 1e-4)));
  const perp = vec2(dir.y.negate(), dir.x);
  // m per CSS px at this distance, so a far bolt keeps a visible core
  const pxM = meta.x.negate().div(uTextDist).div(PX_PER_M);

  // `over` is the overhang past each end, in widths
  const ribbon = (widthPx, over) => {
    const w = pxM.mul(widthPx);
    const along = positionLocal.y.add(0.5);
    const xy = mix(p0.sub(dir.mul(w.mul(over))), p1.add(dir.mul(w.mul(over))), along).add(perp.mul(positionLocal.x).mul(w));
    return vec3(xy, meta.x);
  };
  // Bolts leave the cloud base softly; crawlers run along it
  const shown = step(meta.z, live.y).mul(meta.y).mul(max(meta.w, smoothstep(0, 0.1, meta.z)));
  const across = uv().x.sub(0.5).mul(2);
  const tint = paletteNode(live.z);

  // Double-sided: a bolt runs downward, which mirrors the quad and flips its winding
  // Additive with no depth write, so one pass matches two; r184's compileAsync also misses the two-pass pipeline
  const core = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide, forceSinglePass: true });
  core.blending = THREE.AdditiveBlending;
  const corePx = meta.y.mul(10).add(8);
  core.positionNode = ribbon(corePx, 0.3);
  core.colorNode = Fn(() => {
    const a2 = across.mul(across).mul(corePx.div(2).pow(2));
    // Linear over the overhang, so two segments sum to one at their joint and never bead
    const w = pxM.mul(corePx);
    const join = min(uv().y, uv().y.oneMinus()).mul(length(p1.sub(p0)).div(w).add(0.6)).div(0.6).clamp(0, 1);
    // White-hot at the center, so the strike's color shows in the edges and the glow
    const hot = mix(tint, vec3(1), exp(a2.mul(-1.5))).mul(exp(a2.mul(-0.9))).add(tint.mul(exp(across.mul(across).mul(-6)).mul(0.22)));
    return vec4(hot.mul(live.x.mul(shown).mul(join).mul(1.6)).mul(aboveLine(lineAt(waves).x)), 1);
  })();
  const mesh = new THREE.Mesh(geo, core);
  mesh.frustumCulled = false;
  mesh.renderOrder = -14;
  mesh.name = 'osminok-sky-bolts';

  const glow = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide, forceSinglePass: true });
  glow.blending = THREE.AdditiveBlending;
  const glowPx = meta.y.mul(30).add(18);
  glow.positionNode = ribbon(glowPx, 0.5);
  glow.colorNode = Fn(() => {
    // Fades over the half-width overhang past each end, in widths, so joints show no notch
    const w = pxM.mul(glowPx);
    const ends = min(uv().y, uv().y.oneMinus()).mul(length(p1.sub(p0)).add(w)).div(w);
    const k = disc(2.5, vec2(across, 0)).mul(smoothstep(0, 0.5, ends));
    return vec4(tint.mul(k).mul(live.x.mul(shown).mul(0.5)).mul(aboveLine(lineAt(waves).x)), 1);
  })();
  const lightMesh = new THREE.Mesh(geo, glow);
  lightMesh.frustumCulled = false;

  // Under each sea strike, plus one wide wash for in-cloud flashes: aG = (x, y, width, gain) on the text plane, aC its color
  const gGeo = instancedQuads(channels + 1, ['aG', 'aC'], (rng, row) => { row[0] = [0, WASH_Y, 1, 0]; row[1] = [1, 1, 1, 0]; });
  const gAttr = gGeo.getAttribute('aG'), cAttr = gGeo.getAttribute('aC');
  const G = slot('aG'), GC = slot('aC');
  const seaMat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false });
  seaMat.blending = THREE.AdditiveBlending;
  seaMat.positionNode = vec3(G.x.add(positionLocal.x.mul(G.z)), G.y.add(positionLocal.y.mul(G.z.min(GLOW_HALF * 2))), uTextDist.negate());
  seaMat.colorNode = Fn(() => vec4(GC.xyz.mul(disc(3)).mul(G.w).mul(aboveLine(lineAt(waves).x).oneMinus()), 1))();
  const seaGlow = new THREE.Mesh(gGeo, seaMat);
  seaGlow.frustumCulled = false;

  const drawn = Array(channels).fill(null), drawnX = Array(channels).fill(0);
  const put = (a, o, x, y, z, w) => { a[o] = x; a[o + 1] = y; a[o + 2] = z; a[o + 3] = w; };
  const col = new THREE.Color();
  return {
    mesh,
    lightMesh,
    seaGlow,
    /* `e` is the storm's channel entry or null; `x` the strike's world x (m), `seaGain` its glow under the sea */
    set(i, e, x, seaGain) {
      const base = i * MAX_SEGMENTS;
      const s = e ? e.strike : null;
      if (drawn[i] !== s || (s && drawnX[i] !== x)) {
        drawn[i] = s;
        drawnX[i] = x;
        const n = s ? Math.min(s.segments.length, MAX_SEGMENTS) : 0;
        for (let k = 0; k < MAX_SEGMENTS; k++) {
          const o = (base + k) * 4;
          if (k < n) {
            const [x0, y0, x1, y1, weight, rev] = s.segments[k];
            put(segAttr.array, o, x + x0, y0, x + x1, y1);
            put(metaAttr.array, o, -(s.target ? -s.target.z : s.dist), weight, rev, s.kind === 'crawl' ? 1 : 0);
          } else metaAttr.array[o + 1] = 0;
        }
        segAttr.needsUpdate = true;
        metaAttr.needsUpdate = true;
      }
      const ch = e ? e.channel : 0, rv = e ? e.reveal : 0, r = s ? s.tint ?? 0.25 : 0.25;
      for (let k = 0, o = base * 4; k < MAX_SEGMENTS; k++, o += 4) { liveArr[o] = ch; liveArr[o + 1] = rv; liveArr[o + 2] = r; }
      lightningColor(r, col);
      put(cAttr.array, i * 4, col.r, col.g, col.b, 0);
      const bolt = s && s.kind === 'bolt';
      const dist = s ? (s.target ? -s.target.z : s.dist) : 1;
      put(gAttr.array, i * 4, bolt ? ((x + s.seaDx) * uTextDist.value) / dist : 0, GLOW_Y, bolt ? 80 : 1, bolt ? seaGain : 0);
    },
    /* `color` is the flash light's mixed color */
    wash(gain, color) {
      put(gAttr.array, channels * 4, 0, WASH_Y, uViewM.value * uAspect.value * 0.7, gain);
      put(cAttr.array, channels * 4, color.r, color.g, color.b, 0);
    },
    flush() {
      liveAttr.needsUpdate = true;
      gAttr.needsUpdate = true;
      cAttr.needsUpdate = true;
    },
    dispose() {
      geo.dispose();
      core.dispose();
      glow.dispose();
      gGeo.dispose();
      seaMat.dispose();
    },
  };
}
