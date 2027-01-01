import * as THREE from 'three/webgpu';
import {
  Fn, attribute, uniform, varyingProperty, positionLocal, uv, texture,
  vec2, vec3, vec4, float, sin, cos, mix, clamp, smoothstep, min, max, abs, floor, pow, sqrt, exp, length, dot, select, log2,
} from 'three/tsl';
import { hermite } from './hermite.js';
import { PageSnapshot, without } from './page-snapshot.js';

const LENGTH = 16.9;        // s
const ABOVE = '.hyper-lever, .jump-ask, .jump-light'; // never fly
const KIND_BOX = 0, KIND_SCREEN = 1, KIND_GLOW = 2, KIND_LETTER = 3;
const TILE = 48;            // css px
const SHEET_LIGHT = 0.45;   // box opacity in full swirl
const BAND = 256;           // atlas rows per step
const SLICE_MS = 3, URGENT_MS = 9;
const REST_FRAMES = 5;      // frames still after the swap, to hide its cost
const REST_PX = 0.12;       // px of swirl that counts as landed
const CLOUD_SCALE = 0.5;    // of the screen's CSS size
const GLOW_ROOM = 400;      // css px of atlas under the stacked layers
const ARM_PULL = 0.6;       // at 1 the page folds over itself
const RED_FROM = 0.41;      // share of the way out
const SWIRL_SHARE = 0.775;  // middle of the nebula arms' 0.55–1 range

const clampJS = (x, a, b) => (x < a ? a : x > b ? b : x);
function smoothJS(a, b, x) { const t = clampJS((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }
function hash(n) { let t = Math.imul(n ^ 0x9E3779B9, 0x85EBCA6B); t ^= t >>> 13; t = Math.imul(t, 0xC2B2AE35); return ((t ^ (t >>> 16)) >>> 0) / 4294967296; }
const nextFrame = () => new Promise((r) => requestAnimationFrame(r));

export function createPageWarp(host) {
  const { renderer, scene, camera, canvas, U, C, additiveQuadMaterial, lever } = host;
  const root = document.documentElement;
  const MAX_PIECES = host.phone ? 6000 : 24000;
  const CRUISING = 1 - (C.warpAttack + C.warpRelease) / 2; // share of the jump that covers the same distance at full warp

  const P = {
    uTravel: uniform(0),  // laps flown, whole at rest
    uSwirl: uniform(0),   // radians at the center
    uLoose: uniform(0), uScatter: uniform(0), uShow: uniform(1),
    uCloudTurn: uniform(0), uCloudPhase: uniform(0),
    uRipple: uniform(new THREE.Vector4(0, 0, 0, 0)), // ring radius and strength: entry, then exit
    uView: uniform(new THREE.Vector2(1, 1)),
    uAtlas: uniform(new THREE.Vector4(1, 1, 1, 1)), // 1/atlas size, half the canvas in css px
    uDpr: uniform(1),
  };

  /* Mirrored by .gx-warp-tinted::after in galaxy.html */
  const dopplerTint = Fn(([color, r, strength]) => {
    const rho = clamp(r.div(U.uMaxR), float(0), float(1));
    const lum = dot(color, vec3(0.3, 0.5, 0.2));
    const pale = mix(vec3(0.4, 0.66, 1.25), vec3(0.88, 0.76, 1.28), smoothstep(float(0.14), float(0.55), rho));
    const shifted = mix(pale, vec3(1.25, 0.42, 0.58), smoothstep(float(RED_FROM), float(RED_FROM + 0.35), rho));
    return mix(color, shifted.mul(lum.mul(0.75).add(0.25)), U.uWarp.mul(strength));
  });
  const tint = (color, r) => dopplerTint(color, r, float(0.72));

  /* Negated: the nebulae turn their lookup, which moves the picture the other way */
  const swirlAngle = Fn(([rho]) => {
    const inner = pow(float(1).sub(clamp(rho, float(0), float(1))), float(C.nebTwistFalloff));
    return P.uSwirl.mul(inner.mul(0.75).add(0.25)).negate();
  });
  const rippleShift = Fn(([rho]) => {
    const a = rho.sub(P.uRipple.x).mul(7), b = rho.sub(P.uRipple.z).mul(7);
    return a.mul(exp(a.mul(a).negate())).mul(P.uRipple.y).add(b.mul(exp(b.mul(b).negate())).mul(P.uRipple.w));
  });
  const turned = (v, cs, sn) => vec2(v.x.mul(cs).sub(v.y.mul(sn)), v.x.mul(sn).add(v.y.mul(cs)));

  const p0 = attribute('p0', 'vec4'); // home center, half size
  const p1 = attribute('p1', 'vec4'); // atlas offset, kind, _
  const p2 = attribute('p2', 'vec4'); // pivot, seed, _
  const vUv = varyingProperty('vec2', 'vPUv'), vLight = varyingProperty('vec4', 'vPLight'), vTint = varyingProperty('vec3', 'vPTint');

  const pieceVert = Fn(() => {
    const home = p0.xy.add(positionLocal.xy.mul(p0.zw).mul(2));
    const pivot = p2.xy, seed = p2.z, kind = p1.z;
    const letter = select(kind.greaterThan(1.5), float(1), float(0));
    const z0 = length(pivot).div(U.uMaxR), ahead = P.uTravel.add(seed.sub(0.5).mul(P.uScatter).mul(letter));
    const raw = z0.add(ahead), lap = floor(raw), z = raw.sub(lap);
    /* A sheet's corners each follow the swirl, so neighboring tiles never part */
    const point = mix(home, pivot, letter), r0 = max(length(point), float(0.001));
    const zp = r0.div(U.uMaxR).add(ahead).sub(lap), rho = zp.add(rippleShift(zp)), r = U.uMaxR.mul(max(rho, float(0)));
    /* sin 3θ: three arms */
    const dir = point.div(r0), arms = dir.y.mul(3).sub(dir.y.mul(dir.y).mul(dir.y).mul(4));
    const angle = swirlAngle(rho).sub(arms.mul(P.uLoose).mul(ARM_PULL / 3)), cs = cos(angle), sn = sin(angle);
    const grow = z.mul(0.55).add(0.45).div(z0.mul(0.55).add(0.45)).mul(mix(float(1), float(host.phone ? 1.1 : 1.5), P.uLoose));
    const flown = turned(dir, cs, sn).mul(r).add(turned(home.sub(pivot), cs, sn).mul(grow).mul(letter));

    const own = r0.div(U.uMaxR);
    const edge = smoothstep(float(0), clamp(own, float(0.002), float(0.16)), zp).mul(float(1).sub(smoothstep(max(own, float(0.8)), max(own, float(1)).add(0.001), zp)));
    const mouth = mix(float(1), smoothstep(float(0.03), float(0.34), zp), P.uLoose);
    const glow = select(abs(kind.sub(KIND_GLOW)).lessThan(0.5), float(1).sub(smoothstep(float(0), float(0.5), P.uLoose)), float(1));
    const alpha = edge.mul(mouth).mul(glow).mul(mix(mix(float(1), float(SHEET_LIGHT), P.uLoose), float(1), letter)).mul(P.uShow);

    vUv.assign(vec2(home.x.add(P.uAtlas.z).mul(P.uDpr).add(p1.x), P.uAtlas.w.sub(home.y).mul(P.uDpr).add(p1.y)).mul(P.uAtlas.xy));
    vLight.assign(vec4(alpha, mix(float(1), mix(float(0), float(0.9), letter), P.uLoose), log2(max(float(1).div(grow), float(1))), select(abs(kind.sub(KIND_SCREEN)).lessThan(0.5), float(1), float(0))));
    vTint.assign(dopplerTint(vec3(1), r, float(0.5)));
    const shown = select(alpha.greaterThan(0.004), float(1), float(0));
    return vec3(mix(pivot, flown, shown), float(0));
  });
  const pieceFrag = (map) => Fn(() => {
    const t = texture(map, vUv, vLight.z);
    const a = mix(t.a, dot(t.rgb, vec3(1 / 3)), vLight.w);
    return vec4(t.rgb.mul(vTint).mul(vLight.x), a.mul(vLight.x).mul(vLight.y));
  });

  const upright = (target) => texture(target.texture, vec2(uv().x, float(1).sub(uv().y)));

  function overMaterial(posNode, fragNode) {
    const m = new THREE.MeshBasicNodeMaterial();
    m.positionNode = posNode;
    m.fragmentNode = fragNode;
    m.transparent = true;
    m.blending = THREE.CustomBlending;
    m.blendEquation = THREE.AddEquation;
    m.blendSrc = THREE.OneFactor;
    m.blendDst = THREE.OneMinusSrcAlphaFactor;
    m.depthTest = false;
    m.depthWrite = false;
    return m;
  }

  function pieceGeometry(count) {
    const plane = new THREE.PlaneGeometry(1, 1), geo = new THREE.InstancedBufferGeometry();
    geo.index = plane.index;
    geo.setAttribute('position', plane.getAttribute('position'));
    for (const name of ['p0', 'p1', 'p2']) geo.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4));
    geo.instanceCount = 1;
    return geo;
  }
  let kit = null;
  let load = null;    // atlas and snapshot, freed when idle
  let state = 'idle'; // idle | arming | ready | flying
  let prepRun = null, stale = false, urgent = false, firing = false, called = false, staleTimer = 0;
  let settling = false, paused = [], flight = null, tinted = false;
  let sharp = false, wantSharp = false;

  function blankTexture(w, h, mips) {
    const t = new THREE.Texture({ width: w, height: h });
    t.source.dataReady = false;
    t.generateMipmaps = mips;
    t.mipmapsAutoUpdate = false;
    t.minFilter = mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
    t.flipY = false;
    t.needsUpdate = true;
    return t;
  }

  async function buildKit() {
    const atlas = blankTexture(4, 4, true);
    renderer.initTexture(atlas);
    const map = texture(atlas);
    const pieceMat = overMaterial(pieceVert(), pieceFrag(map)());
    const geometry = pieceGeometry(MAX_PIECES);
    const direct = new THREE.Mesh(geometry, pieceMat), sharp = new THREE.Mesh(geometry, pieceMat);
    const starMat = additiveQuadMaterial(host.makeStarVert(tint)(), host.starFrag());
    const under = new THREE.RenderTarget(4, 4, { depthBuffer: false, generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    const backdrop = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicNodeMaterial());
    backdrop.material.fragmentNode = upright(under);
    backdrop.material.depthTest = backdrop.material.depthWrite = false;
    const sharpScene = new THREE.Scene(), sharpCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
    sharpCam.position.z = 10;
    const starTwin = new THREE.Mesh(host.stars().geometry, starMat);
    const galaxyTwin = new THREE.Mesh(host.galaxies.geometry, additiveQuadMaterial(host.makeGalVert(tint, true)(), host.galFrag()));
    const cloudLayer = cloudPass();
    /* Before the core's glow, which multiplies what lies under it */
    starTwin.renderOrder = galaxyTwin.renderOrder = -0.5;
    const twins = [starTwin, galaxyTwin, ...cloudLayer.quads];
    direct.renderOrder = sharp.renderOrder = 3;
    for (const m of [direct, sharp, backdrop, ...twins]) m.frustumCulled = false;
    for (const m of [direct, ...twins]) { m.visible = false; scene.add(m); }
    sharpScene.add(backdrop, sharp);

    await compile(null, [direct, ...twins]);
    renderer.setRenderTarget(cloudLayer.target);
    const job = renderer.compileAsync(cloudLayer.scene, camera);
    renderer.setRenderTarget(null);
    await job;
    kit = { atlas, map, geometry, direct, sharp, starTwin, twins, cloudLayer, under, backdrop, sharpScene, sharpCam, sharpReady: false };
  }
  /* nebulaSwirl in warp-bg.js without its atan; exact only while nebSpiralArms is 1 */
  const quickSwirl = Fn(([at]) => {
    const len = max(length(at), float(0.000001)), r = min(len, float(1)), inner = float(1).sub(r);
    const p = r.mul(9).sub(P.uCloudPhase), wave = at.y.mul(cos(p)).sub(at.x.mul(sin(p))).div(len).mul(0.5).add(0.5);
    const falloff = C.nebTwistFalloff === 2.5 ? inner.mul(inner).mul(sqrt(inner)) : C.nebTwistFalloff === 1.5 ? inner.mul(sqrt(inner)) : pow(inner, float(C.nebTwistFalloff));
    const angle = P.uCloudTurn.mul(falloff.mul(0.75).add(0.25)).mul(wave.mul(0.45).add(0.55));
    return turned(at, cos(angle), sin(angle)).sub(at).mul(2.2);
  });
  /* rgb: the bright clouds; alpha: what the dark ones take from green */
  function cloudPass() {
    const target = new THREE.RenderTarget(4, 4, { depthBuffer: false, generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    const { bright, dark } = host.makeNebulaMaterials(quickSwirl), only = new THREE.Scene();
    bright.blendSrcAlpha = THREE.ZeroFactor;
    bright.blendDstAlpha = THREE.OneFactor;
    dark.blending = THREE.CustomBlending;
    dark.premultipliedAlpha = false;
    dark.blendSrc = THREE.ZeroFactor;
    dark.blendDst = THREE.OneFactor;
    dark.blendSrcAlpha = THREE.OneFactor;
    dark.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
    dark.fragmentNode = vec4(vec3(0), float(1).sub(dark.fragmentNode.g));
    [bright, dark].forEach((material, i) => {
      const mesh = new THREE.Mesh(host.nebulae[i].geometry, material);
      mesh.frustumCulled = false;
      only.add(mesh);
    });
    const sky = upright(target), shade = host.nebulaDarkColor(), cover = vec3(positionLocal.xy.mul(P.uView), float(0));
    const quads = [host.screenQuadMaterial(cover, vec4(sky.rgb, 1)), host.multiplyQuadMaterial(cover, vec4(mix(vec3(1), shade, sky.a.div(float(1).sub(shade.g))), 1))]
      .map((material) => new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material));
    quads.forEach((quad, i) => { quad.renderOrder = host.nebulae[i].renderOrder; });
    return { target, scene: only, quads };
  }

  async function compile(target, meshes) {
    renderer.setRenderTarget(target);
    const jobs = meshes.map((m) => {
      m.visible = true;
      const job = renderer.compileAsync(m, camera, scene);
      m.visible = false;
      return job;
    });
    renderer.setRenderTarget(null);
    await Promise.all(jobs);
  }
  /* A pipeline fits one kind of target, so off-screen drawing needs a second set */
  async function buildSharp() {
    await compile(kit.under, kit.twins);
    await renderer.compileAsync(kit.sharpScene, kit.sharpCam);
    kit.sharpReady = true;
  }

  async function pace(gen, alive) {
    try {
      for (;;) {
        const end = performance.now() + (urgent ? URGENT_MS : SLICE_MS);
        do { if (gen.next().done) return; } while (performance.now() < end);
        await nextFrame();
        if (!alive()) throw new Stale();
      }
    } finally { gen.return(); }
  }
  class Stale extends Error {}

  function* paintLayer(layer) {
    const { snap, atlas, brush, at } = load;
    for (let y = 0; y < snap.h; y += BAND) {
      const h = Math.min(BAND, snap.h - y);
      if (snap.paint(brush.ctx, layer, 0, y, snap.w, h)) {
        yield;
        send(brush, atlas, snap.w, h, at[layer][0], at[layer][1] + y);
      }
      yield;
    }
  }
  const region = new THREE.Box2(), corner = new THREE.Vector2();
  function send(brush, atlas, w, h, x, y) {
    brush.texture.needsUpdate = true;
    region.min.set(0, 0); region.max.set(w, h);
    renderer.copyTextureToTexture(brush.texture, atlas, region, corner.set(x, y));
  }
  function makeBrush(w, h) {
    const el = document.createElement('canvas');
    el.width = w; el.height = h;
    const ctx = el.getContext('2d', { willReadFrequently: true });
    const t = new THREE.CanvasTexture(el);
    t.flipY = false; t.premultiplyAlpha = true; t.generateMipmaps = false;
    t.minFilter = t.magFilter = THREE.LinearFilter;
    return { el, ctx, texture: t };
  }

  const unpainted = (g) => g.ax !== undefined && !g.done;
  function* paintGlows() {
    const { snap, atlas } = load;
    for (const g of snap.glows) {
      if (!unpainted(g)) continue;
      const brush = makeBrush(g.x1 - g.x0, g.y1 - g.y0);
      try {
        yield* snap.paintGlow(brush.ctx, g);
        send(brush, atlas, g.x1 - g.x0, g.y1 - g.y0, g.ax, g.ay);
        g.done = true;
      } finally { brush.texture.dispose(); }
      yield;
    }
  }

  async function prepare() {
    const token = {};
    load = { token };
    const alive = () => load?.token === token && !stale;
    /* Early, because adding a node restyles the whole page in Chromium */
    placeShield();
    if (!kit) await buildKit();
    if (!alive()) throw new Stale();
    const { W, H } = host.size(), width = Math.min(W, innerWidth), height = Math.min(H, innerHeight), dpr = density(width, height);
    if (dpr !== 1 && !kit.sharpReady) await buildSharp();
    if (!alive()) throw new Stale();
    /* The tray's box is only right once it has slid in */
    await Promise.all([...openTops()].flatMap((el) => el.getAnimations().map((a) => a.finished.catch(() => {}))));
    if (!alive()) throw new Stale();
    const snap = new PageSnapshot({ width, height, dpr, skip: ABOVE });
    load.snap = snap; load.dpr = dpr;
    await pace(snap.collect(), alive);
    await Promise.all(snap.pending);
    if (!alive()) throw new Stale();

    /* Atlas: boxes, letters, then a shelf of glows */
    let glowH = 0, shelfX = 0, shelfH = 0;
    const limit = maxTexture(), stacked = snap.w <= limit && snap.h * 2 + GLOW_ROOM * dpr <= limit;
    const across = stacked ? snap.w : snap.w * 2;
    for (const g of snap.glows) {
      const w = g.x1 - g.x0, h = g.y1 - g.y0;
      if (w > across) continue;
      if (shelfX + w > across) { glowH += shelfH; shelfX = shelfH = 0; }
      g.ax = shelfX; g.ay = glowH; shelfX += w; shelfH = Math.max(shelfH, h);
    }
    glowH += shelfH;
    const base = stacked ? snap.h * 2 : snap.h, tall = Math.min(base + glowH, limit);
    for (const g of snap.glows) if (g.ax !== undefined) { g.ay += base; if (g.ay + g.y1 - g.y0 > tall) g.ax = undefined; }
    load.at = [[0, 0], stacked ? [0, snap.h] : [snap.w, 0]];
    load.atlas = blankTexture(across, tall, true);
    renderer.initTexture(load.atlas);
    kit.map.value = load.atlas;
    P.uAtlas.value.set(1 / across, 1 / tall, W / 2, H / 2);
    P.uDpr.value = dpr;
    load.brush = makeBrush(snap.w, BAND);
    /* On a Mac, canvas text takes its smoothing from the element's style, so the element has to be in the page */
    if (/^Mac/.test(navigator.platform)) {
      load.brush.el.style.cssText = `display:none;-webkit-font-smoothing:${getComputedStyle(document.body).webkitFontSmoothing}`;
      shield.replaceChildren(load.brush.el);
    }
    await pace(paintLayer(0), alive);
    await pace(paintLayer(1), alive);
    if (paused.length) await pace(paintGlows(), alive);
    renderer.backend.generateMipmaps(load.atlas);
    fillPieces();
    warmDraw();
  }

  const maxTexture = () => {
    const { device, gl } = renderer.backend;
    return Math.min(device?.limits.maxTextureDimension2D ?? gl.getParameter(gl.MAX_TEXTURE_SIZE), 16384);
  };
  /* Capped so both layers fit in one texture */
  function density(w, h) {
    const limit = maxTexture() - 2; // rounding
    return Math.min(devicePixelRatio, Math.max(Math.min(limit / w, limit / (h * 2 + GLOW_ROOM)), Math.min(limit / (w * 2), limit / h)));
  }

  /* In paint order: boxes, glow, letters */
  function fillPieces() {
    const { snap, dpr, at } = load, { W, H } = host.size();
    const { p0: A, p1: B, p2: D } = kit.geometry.attributes;
    let n = 0;
    const put = (x0, y0, x1, y1, u, v, kind, px, py, seed) => {
      if (n >= MAX_PIECES) return;
      const i = n++ * 4;
      A.array[i] = (x0 + x1) / 2 / dpr - W / 2; A.array[i + 1] = H / 2 - (y0 + y1) / 2 / dpr;
      A.array[i + 2] = (x1 - x0) / 2 / dpr; A.array[i + 3] = (y1 - y0) / 2 / dpr;
      B.array[i] = u; B.array[i + 1] = v; B.array[i + 2] = kind;
      D.array[i] = px / dpr - W / 2; D.array[i + 1] = H / 2 - py / dpr; D.array[i + 2] = seed;
    };
    const size = Math.round(TILE * dpr), cols = Math.ceil(snap.w / size), rows = Math.ceil(snap.h / size);
    const cells = new Float32Array(cols * rows * 5);
    for (let i = 0; i < cells.length; i += 5) { cells[i] = cells[i + 1] = 1e9; cells[i + 2] = cells[i + 3] = -1; }
    const { boxes } = snap;
    for (let b = 0; b < boxes.length; b += 5) {
      const [x0, y0, x1, y1] = [boxes[b], boxes[b + 1], boxes[b + 2], boxes[b + 3]];
      for (let r = Math.floor(y0 / size); r * size < y1 && r < rows; r++) {
        for (let c = Math.floor(x0 / size); c * size < x1 && c < cols; c++) {
          const i = (r * cols + c) * 5;
          cells[i] = Math.min(cells[i], Math.max(x0, c * size)); cells[i + 1] = Math.min(cells[i + 1], Math.max(y0, r * size));
          cells[i + 2] = Math.max(cells[i + 2], Math.min(x1, (c + 1) * size)); cells[i + 3] = Math.max(cells[i + 3], Math.min(y1, (r + 1) * size));
          if (boxes[b + 4]) cells[i + 4] = 1;
        }
      }
    }
    const sheet = ([x0, y0, x1, y1], kind) => put(x0, y0, x1, y1, at[0][0], at[0][1], kind, (x0 + x1) / 2, (y0 + y1) / 2, 0.5);
    for (let i = 0; i < cells.length; i += 5) {
      if (cells[i + 2] <= cells[i]) continue;
      const r = [cells[i], cells[i + 1], cells[i + 2], cells[i + 3]];
      if (!cells[i + 4]) { sheet(r, KIND_BOX); continue; }
      /* The header and tray cover a screen-blended image without blending */
      for (const q of without([r], snap.lids)) sheet(q, KIND_SCREEN);
      for (const { box } of snap.lids) {
        const lid = [Math.max(r[0], box[0]), Math.max(r[1], box[1]), Math.min(r[2], box[2]), Math.min(r[3], box[3])];
        if (lid[2] > lid[0] && lid[3] > lid[1]) sheet(lid, KIND_BOX);
      }
    }
    const letterSeed = (x, y) => hash(Math.round(x * 7) * 8191 + Math.round(y));
    for (const g of snap.glows) {
      if (!g.done) continue;
      g.cuts.forEach((c, i) => {
        const x0 = i ? Math.round((g.cuts[i - 1][1] + c[0]) / 2) : g.x0, x1 = i < g.cuts.length - 1 ? Math.round((c[1] + g.cuts[i + 1][0]) / 2) : g.x1;
        if (x1 > x0) put(x0, g.y0, x1, g.y1, g.ax - g.x0, g.ay - g.y0, KIND_GLOW, c[2], c[3], letterSeed(c[2], c[3]));
      });
    }
    const { letters } = snap;
    for (let l = 0; l < letters.length; l += 4) {
      const cx = (letters[l] + letters[l + 2]) / 2, cy = (letters[l + 1] + letters[l + 3]) / 2;
      put(letters[l], letters[l + 1], letters[l + 2], letters[l + 3], at[1][0], at[1][1], KIND_LETTER, cx, cy, letterSeed(cx, cy));
    }
    for (const a of [A, B, D]) { a.clearUpdateRanges(); a.addUpdateRange(0, n * 4); a.needsUpdate = true; }
    if (n === MAX_PIECES) throw new Error('too many letters in view');
    kit.geometry.instanceCount = n;
    load.count = n;
  }

  /* An unseen draw uploads the buffers before the jump */
  function warmDraw() {
    setRest();
    if (sharp !== (load.dpr !== 1)) return;
    P.uShow.value = 0;
    showPieces(true);
    load.warm = true;
  }

  function setRest() {
    P.uTravel.value = 0; P.uSwirl.value = 0; P.uLoose.value = 0; P.uScatter.value = 0; P.uShow.value = 1;
    P.uRipple.value.set(0, 0, 0, 0);
  }

  /* A scroll offset between two device pixels is drawn slightly off its layout position */
  function settleScroll() {
    const d = devicePixelRatio, y = Math.round(scrollY * d) / d, x = Math.round(scrollX * d) / d;
    if (Math.abs(y - scrollY) < 0.02 && Math.abs(x - scrollX) < 0.02) return;
    settling = true;
    scrollTo({ left: x, top: y, behavior: 'instant' });
    requestAnimationFrame(() => requestAnimationFrame(() => { settling = false; }));
  }

  function startPrep() {
    if (prepRun) return prepRun;
    clearTimeout(staleTimer);
    drop();
    settleScroll();
    stale = false;
    state = 'arming';
    prepRun = prepare().then(() => { state = 'ready'; }, (e) => {
      drop();
      if (!(e instanceof Stale)) throw e;
    }).finally(() => { prepRun = null; });
    return prepRun;
  }

  function drop() {
    if (kit) { showPieces(false); kit.map.value = kit.atlas; }
    if (load) {
      load.atlas?.dispose();
      load.brush?.texture.dispose();
      load.brush?.el.remove();
      load = null;
    }
    if (state !== 'flying') state = 'idle';
  }

  function pauseGlow() {
    if (paused.length) return;
    paused = document.getAnimations().filter((a) => a.animationName && a.playState === 'running');
    for (const a of paused) a.pause();
  }
  function resumeGlow() { for (const a of paused) a.play(); paused = []; }

  function arm(grabbed) {
    if (flight || firing || host.reducedMotion || !supported()) return;
    if (grabbed) pauseGlow();
    if (state === 'ready' && !stale) {
      if (grabbed) finishGlow();
      return;
    }
    startPrep()?.catch((e) => console.warn('Page jump could not prepare:', e));
  }
  let glowRun = null;
  function finishGlow() {
    const mine = load;
    if (glowRun || !mine?.snap?.glows.some(unpainted)) return glowRun;
    glowRun = pace(paintGlows(), () => load === mine && !stale).then(() => {
      if (load !== mine || stale) return;
      renderer.backend.generateMipmaps(mine.atlas);
      fillPieces();
    }).catch((e) => {
      if (e instanceof Stale) return;
      console.warn('Page jump could not add the glow:', e);
      if (load === mine) drop();
    }).finally(() => { glowRun = null; });
    return glowRun;
  }
  const supported = () => document.body.getAttribute('data-md-color-scheme') === 'slate';

  function invalidate() {
    if (settling || state === 'idle') return;
    stale = true;
    clearTimeout(staleTimer);
    if (!flight) staleTimer = setTimeout(restale, 200);
  }
  async function restale() {
    if (flight || firing) return;
    await prepRun?.catch(() => {});
    if (flight || firing || !stale) return;
    drop();
    if (trayOpen()) host.arm(paused.length > 0);
  }

  const openTops = () => [...document.querySelectorAll(':popover-open')].filter((el) => !el.matches(ABOVE));
  const tray = document.getElementById('header-tray');
  const trayOpen = () => !!tray?.matches(':popover-open');
  function trayMoved() {
    const top = load?.snap?.top, now = openTops();
    return !!top && (top.length !== now.length || top.some((el, i) => el !== now[i]));
  }
  /* Resolves to true once the page has left, or false when called off first */
  let fireRun = null;
  function fire() {
    if (flight) return Promise.resolve(true);
    if (host.reducedMotion) return fading ??= fade().finally(() => { fading = null; });
    called = urgent = true;
    return fireRun ??= takeOff().finally(() => { fireRun = null; });
  }
  async function takeOff() {
    firing = true;
    try {
      pauseGlow();
      for (let tries = 0; tries < 5 && called; tries++) {
        if (stale || trayMoved()) { await prepRun?.catch(() => {}); drop(); }
        if (state !== 'ready') await startPrep();
        if (state !== 'ready') continue;
        await (glowRun ?? finishGlow());
        wantSharp = load?.dpr !== 1;
        await nextFrame();
        if (called && state === 'ready' && !stale && !trayMoved()) { launch(); return true; }
      }
      if (called) throw new Error('the page would not hold still');
      resumeGlow();
      wantSharp = false;
      if (!trayOpen()) drop();
      return false;
    } catch (e) {
      resumeGlow();
      wantSharp = false;
      drop();
      throw e;
    } finally { firing = urgent = called = false; }
  }

  function launch() {
    settleVeil();
    state = 'flying';
    load.warm = false;
    const { W, H } = host.size();
    const length = LENGTH, laps = Math.max(Math.round(C.galDrift * C.warpSpeedMult * CRUISING * length), 1);
    flight = {
      stage: 'rest', frames: 0, length, laps, goal: laps, extra: 0, cut: null, home: false,
      swirl: 0, clock: 0, out: -1,
      focus: document.activeElement, scrollX, scrollY, tray: load.snap.top.filter((el) => el.matches(':popover-open')),
    };
    setRest();
    guard(true);
  }

  /* Inline: a class change this high restyles the whole page under the site's :has() rules */
  let veiled = [];
  const boxes = () => [...document.body.children, ...openTops()]
    .filter((el) => el !== canvas && el !== shield && !el.matches(`${ABOVE}, script`));
  const inTray = () => [...tray.children].filter((el) => el !== shield && !el.matches(ABOVE));
  /* Not 0: an undrawn page loses its layers, and repainting them stalls the landing */
  const FADED = { opacity: '0.001' };
  const BARE = { 'background-color': 'transparent', 'border-color': 'transparent', 'box-shadow': 'none' };
  function veil() {
    const hide = (el, css) => {
      veiled.push({ el, was: ['transition', ...Object.keys(css)].map((k) => [k, el.style.getPropertyValue(k), el.style.getPropertyPriority(k)]) });
      el.style.setProperty('transition', 'none', 'important');
      for (const k in css) el.style.setProperty(k, css[k], 'important');
    };
    for (const el of boxes()) if (el !== tray) hide(el, FADED);
    if (!trayOpen()) return;
    hide(tray, BARE);
    for (const el of inTray()) hide(el, FADED);
    lever.setAloft(true);
  }
  function unveil() {
    for (const { el, was } of veiled) for (const [k] of was) if (k !== 'transition') el.style.removeProperty(k);
    lever.setAloft(false);
  }
  function settleVeil() {
    for (const { el, was } of veiled) for (const [k, v, p] of was) { if (v) el.style.setProperty(k, v, p); else el.style.removeProperty(k); }
    veiled = [];
  }
  const shield = document.createElement('div');
  shield.setAttribute('aria-hidden', 'true');
  /* In the open tray, because a click outside closes it; the tray's translate rules out position: fixed */
  function placeShield() {
    const home = trayOpen() ? tray : document.body;
    if (shield.parentNode === home) return;
    shield.style.cssText = `display:none;${home === tray ? 'position:absolute;inset:-200vmax' : 'position:fixed;inset:0;z-index:40'}`;
    home.append(shield);
  }

  /* Sizing empties the canvas, so a repaint must follow */
  function setSharp(on) {
    sharp = on;
    const { W, H } = host.size();
    if (!on) { renderer.setSize(W, H, false); kit.under.setSize(4, 4); return; }
    const d = load?.dpr ?? devicePixelRatio, bw = Math.round(W * d), bh = Math.round(H * d), cam = kit.sharpCam;
    kit.under.setSize(W, H);
    renderer.setSize(bw, bh, false);
    cam.left = -W / 2; cam.right = -W / 2 + bw / d; cam.top = H / 2; cam.bottom = H / 2 - bh / d;
    cam.updateProjectionMatrix();
    kit.backdrop.scale.set(W, H, 1);
  }
  function showPieces(v) { kit.direct.visible = v && !wantSharp; kit.sharp.visible = v && wantSharp; }

  /* One submit for every pass: on a small screen the submits outcost the drawing. No buffer may change between passes */
  const { queue } = renderer.backend.device ?? {}, submit = queue?.submit.bind(queue);
  function draw() {
    if (kit && sharp !== wantSharp) setSharp(wantSharp);
    if (!queue || !tinted && !sharp) { paint(); return; }
    const held = [];
    queue.submit = (list) => { held.push(...list); };
    try { paint(); } finally { queue.submit = submit; submit(held); }
  }
  function paint() {
    if (tinted) {
      /* Every frame, because the ending outlives a resize; an unchanged size rebuilds nothing */
      const { W, H } = host.size();
      P.uView.value.set(W, H);
      kit.cloudLayer.target.setSize(Math.ceil(W * CLOUD_SCALE), Math.ceil(H * CLOUD_SCALE));
      renderer.setClearColor(0x000000, 0);
      renderer.setRenderTarget(kit.cloudLayer.target);
      renderer.render(kit.cloudLayer.scene, camera);
      renderer.setRenderTarget(null);
      renderer.setClearColor(0x000000, 1);
    }
    if (!sharp) renderer.render(scene, camera);
    else {
      renderer.setRenderTarget(kit.under);
      renderer.render(scene, camera);
      renderer.setRenderTarget(null);
      renderer.render(kit.sharpScene, kit.sharpCam);
    }
    if (load?.warm) { load.warm = false; showPieces(false); P.uShow.value = 1; }
  }

  /* The twins match the plain meshes while the warp is 0 */
  function setTint(on) {
    tinted = on;
    for (const m of [host.stars(), host.galaxies, ...host.nebulae]) m.visible = !on;
    for (const m of kit.twins) m.visible = on;
  }

  const swirlGate = (warp) => smoothJS(0, 1, smoothJS(0, C.nebTwistSnap, warp));
  /* run.t: 0–1; dt: s */
  function pose(run, dt) {
    const f = flight;
    if (tinted) {
      if (!f && !run.active) setTint(false);
      else {
        kit.starTwin.geometry = host.stars().geometry;
        P.uCloudTurn.value = Math.PI * 2 * (C.nebWarpTwist + U.uNebTwistT.value) * swirlGate(U.uNebWarp.value);
        P.uCloudPhase.value = Math.PI * 2 * U.uNebTwistT.value;
      }
    }
    if (!f || f.stage !== 'jump') return;
    f.clock += dt;
    if (f.out < 0 && (!run.active || run.t > 1 - C.warpRelease)) f.out = 0;
    else if (f.out >= 0) f.out += dt;
    /* Mirrors the nebulae's lag in warp-bg.js */
    f.swirl += (run.warp - f.swirl) * (1 - Math.exp(-(run.warp > f.swirl ? 2.6 : 1.8) * dt));

    const turns = C.nebWarpTwist + U.uNebTwistT.value, gate = swirlGate(f.swirl);
    const swirl = Math.PI * 2 * SWIRL_SHARE * turns * gate, loose = smoothJS(0.04, 0.6, f.swirl);
    f.home = !run.active && swirl * 0.28 * host.size().maxR < REST_PX;
    if (f.home) { setRest(); return; }
    P.uSwirl.value = swirl;
    P.uTravel.value = !run.active ? f.goal : f.cut ? hermite((run.t - 1) / C.warpRelease + 1, f.cut.from, f.cut.speed, f.goal) : f.laps * flown(run.t) + f.extra;
    P.uLoose.value = loose;
    P.uScatter.value = 0.12 * smoothJS(0.3, 0.95, f.swirl);
    const r = P.uRipple.value, a = (f.clock - 0.3) / 1.5, b = f.out / 1.7;
    r.set(a * 1.25, a > 0 && a < 1 ? 0.12 * Math.sin(a * Math.PI) : 0, b * 1.25, b > 0 && b < 1 ? -0.1 * Math.sin(b * Math.PI) : 0);
  }
  /* 0–1, the area under the warp curve */
  function flown(t) {
    const a = C.warpAttack, r = C.warpRelease, area = (u) => u ** 3 - u ** 4 / 2;
    if (t < a) return a * area(t / a) / CRUISING;
    if (t <= 1 - r) return (t - a / 2) / CRUISING;
    const u = Math.min((t - 1) / r + 1, 1);
    return (1 - r - a / 2 + r * (u - area(u))) / CRUISING;
  }

  function tick() {
    const f = flight;
    if (!f) return;
    if (scrollX !== f.scrollX || scrollY !== f.scrollY) scrollTo({ left: f.scrollX, top: f.scrollY, behavior: 'instant' });
    if (f.stage === 'rest') {
      if (f.frames === 0) { setTint(true); showPieces(true); veil(); }
      if (++f.frames > REST_FRAMES) { f.stage = 'jump'; host.start(f.length); }
    } else if (f.home) { restore(!stale); host.ended(); }
  }

  /* t (0–1) and warp are from the moment of the call */
  function cut(t, warp) {
    const f = flight;
    if (f?.stage !== 'jump') return;
    const from = f.laps * flown(t) + f.extra;
    f.goal = Math.ceil(from - 0.25);
    f.cut = { from, speed: f.laps * warp / CRUISING * C.warpRelease };
  }
  /* True when nothing had moved, so there is no ending to play */
  function standDown() {
    if (firing) { called = urgent = false; return true; }
    if (flight?.stage !== 'rest') return false;
    restore(!stale);
    host.ended();
    return true;
  }

  /* Safe to call from any state */
  function restore(keep) {
    const f = flight;
    flight = null;
    state = 'idle';
    guard(false);
    unveil();
    requestAnimationFrame(() => requestAnimationFrame(() => { if (!flight) settleVeil(); }));
    resumeGlow();
    setRest();
    if (kit) showPieces(false);
    if (tinted && !host.jumping()) setTint(false);
    if (f) {
      for (const el of f.tray) if (el.isConnected && !el.matches(':popover-open')) el.showPopover();
      if (f.focus?.isConnected && document.activeElement !== f.focus) f.focus.focus({ preventScroll: true });
    }
    if (!keep || !load || !trayOpen()) { drop(); return; }
    state = 'ready';
    for (const g of load.snap.glows) g.done = false;
  }

  function abort() {
    /* A turned phone still leaves for the picked view */
    if (flight && host.leaving()) { host.depart(); return; }
    stale = state !== 'idle';
    called = wantSharp = false;
    if (!flight) { drop(); resumeGlow(); return; }
    restore();
    if (host.jumping()) host.cruise(); else host.ended();
  }

  const onLever = (e) => e.target instanceof Element && lever.root.contains(e.target);
  const spared = (e) => onLever(e) || host.asks(e.target);
  const block = (e) => { if (e.cancelable) e.preventDefault(); e.stopImmediatePropagation(); };
  const swallow = (e) => { if (!spared(e)) block(e); };
  const onKey = (e) => {
    if (e.key === 'Escape') { block(e); if (e.type === 'keydown') host.cruise(); return; }
    if (e.key === 'Tab') { block(e); if (e.type === 'keydown') lever.input.focus({ preventScroll: true }); return; }
    if (e.ctrlKey || e.metaKey || e.altKey || /^F\d/.test(e.key)) return;
    swallow(e);
  };
  const onHidden = () => { if (document.hidden && !host.leaving()) abort(); };
  const onTray = (e) => { if (e.newState === 'closed' && flight?.tray.includes(e.target) && e.target.isConnected) queueMicrotask(() => { if (flight && !e.target.matches(':popover-open')) e.target.showPopover(); }); };
  const HELD = ['wheel', 'touchstart', 'touchmove', 'pointerdown', 'mousedown', 'click', 'auxclick', 'contextmenu', 'dragstart'];
  function guard(on) {
    const how = on ? 'addEventListener' : 'removeEventListener', opts = { capture: true, passive: false };
    for (const type of HELD) window[how](type, swallow, opts);
    for (const type of ['keydown', 'keyup', 'keypress']) window[how](type, onKey, opts);
    /* The shield reaches far past the tray, so the tray mustn't scroll */
    if (shield.parentNode === tray) tray.style.overflow = on ? 'visible' : '';
    shield.style.display = on ? 'block' : 'none';
    root.style.scrollbarColor = on ? 'transparent transparent' : '';
    document[how]('visibilitychange', onHidden);
    document[how]('toggle', onTray, true);
  }

  let fading = null;
  async function fade() {
    const all = boxes().flatMap((el) => (el === tray ? inTray() : [el]));
    await Promise.allSettled(all.map((el) => el.animate({ opacity: [1, 0, 0, 1], offset: [0, 0.35, 0.65, 1] }, { duration: 900, easing: 'ease-in-out' }).finished));
    return true;
  }

  /* Captured: the sidebars scroll too */
  document.addEventListener('scroll', invalidate, { passive: true, capture: true });
  window.addEventListener('resize', () => { if (flight) abort(); else invalidate(); });
  document.fonts.addEventListener('loadingdone', invalidate);
  document.addEventListener('load', (e) => { if (e.target instanceof HTMLImageElement) invalidate(); }, true);
  new MutationObserver(() => { if (!supported()) abort(); }).observe(document.body, { attributes: true, attributeFilter: ['data-md-color-scheme'] });
  const textScale = () => root.style.getPropertyValue('--md-text-scale');
  let scale = textScale();
  new MutationObserver(() => { if (scale !== (scale = textScale())) invalidate(); }).observe(root, { attributes: true, attributeFilter: ['style'] });

  return {
    arm, fire, pose, tick, draw, cut, standDown, abort,
    /* share: of the jump, waited at full warp */
    linger(share) { if (flight) flight.extra += flight.laps * share / CRUISING; },
    get busy() { return !!flight || firing && called; },
    choose() { if (state === 'ready') wantSharp = load.dpr !== 1; },
    calm() { if (wantSharp && !flight && !firing && !lever.held()) wantSharp = false; },
    release() {
      if (flight || firing) return;
      resumeGlow();
      wantSharp = false;
      for (const g of load?.snap?.glows ?? []) g.done = false;
    },
    standAside() {
      this.release();
      if (prepRun || glowRun) stale = true;
    },
    /* With the tray shut, page changes go unseen */
    trayClosed() {
      if (flight || firing) return;
      resumeGlow();
      drop();
    },
    beforeResize() { drop(); if (sharp) { wantSharp = false; setSharp(false); } },
  };
}
