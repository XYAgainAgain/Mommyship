import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import {
  Fn, abs, attribute, cameraProjectionMatrix, cameraViewMatrix, clamp, cos, dot, exp, float, length, max, mix, positionLocal, pow,
  select, sin, smoothstep, uniform, varyingProperty, vec2, vec3, vec4,
} from 'three/tsl';

const MOST = 3200;
/* Shares of the flight; inner stars land first */
const LEAVES = 0.06, LANDS = 0.62, SPREAD = 0.14, LOOSE = 0.1;
const STRIDE = 3;
const BINS = 720;
const FADE_MS = 250;
/* World units; a flight that ends nearer lifts the veil early */
const CLOSE = 112;

export async function createStreaks(renderer, camera, scene, target, disk, aim) {
  const U = {
    t: uniform(0), near: uniform(1), ratio: uniform(1), brake: uniform(1), sec: uniform(0),
    spin: uniform(0), aim: uniform(new THREE.Vector3()), half: uniform(new THREE.Vector2(1, 1)),
    settle: uniform(1), cross: uniform(0), veil: uniform(0), fade: uniform(0), unit: uniform(1)
  };
  const tints = Array.from({ length: 5 }, () => uniform(new THREE.Vector4(1, 1, 1, 0)));

  const ends = attribute('ends', 'vec4');   // inner x, y, outer x, y: CSS px from the middle, y down
  const look = attribute('look', 'vec4');   // width, alpha, landing time, growth over the coast
  const hue = attribute('hue', 'vec4');     // r, g, b, and 1 if tinted
  const star = attribute('star', 'vec4');   // place, and distance from the disk's middle
  const glow = attribute('glow', 'vec4');   // r, g, b, brightness
  const size = attribute('size', 'float');
  const vAt = varyingProperty('vec3', 'vStreakAt');     // along, across, half length
  const vShape = varyingProperty('vec4', 'vStreakShape'); // width, star's width, streak's alpha, star's alpha
  const vHue = varyingProperty('vec4', 'vStreakHue'), vPx = varyingProperty('vec2', 'vStreakPx'), vGlow = varyingProperty('vec3', 'vStreakGlow');

  const easeIn = (u) => u.mul(u).mul(float(3).sub(u.mul(2)));
  const tintAt = (rho) => tints.slice(1).reduce((color, to, i) => mix(color, to.xyz, clamp(rho.sub(tints[i].w).div(max(to.w.sub(tints[i].w), 0.0001)), 0, 1)), tints[0].xyz);

  const vertex = Fn(() => {
    const lands = look.z, at = max(U.t, lands), u = clamp(U.t.sub(LEAVES).div(lands.sub(LEAVES)), 0, 1).toVar();

    /* Mirrors galaxy-disk.tsl.js at the moment the streak lands */
    const speed = float(0.06).add(float(0.008).div(star.w.add(60))).add(exp(star.w.mul(-0.05)).mul(0.3));
    const angle = U.spin.add(at.mul(U.sec)).mul(speed), cs = cos(angle), sn = sin(angle);
    const place = vec3(star.x.mul(cs).sub(star.z.mul(sn)), star.y, star.x.mul(sn).add(star.z.mul(cs)));
    const seen = cameraViewMatrix.mul(vec4(place.sub(U.aim), 0)).xyz.sub(vec3(0, 0, U.near.mul(pow(U.ratio, pow(float(1).sub(at), U.brake))))).toVar();
    const clip = cameraProjectionMatrix.mul(vec4(seen, 1)).toVar(), goal = clip.xy.div(clip.w).mul(U.half).mul(vec2(1, -1));
    const dist = length(seen), tilt = smoothstep(0.02, 0.35, abs(dot(seen, cameraViewMatrix.mul(vec4(0, 1, 0, 0)).xyz)).div(dist));
    const light = glow.w.mul(mix(1, mix(0.33, 1, tilt), smoothstep(60, 250, dist)));
    const wide = clamp(size.mul(dist).mul(0.004), size.mul(0.06), 2.5).mul(cameraProjectionMatrix.element(1).y).mul(U.half.y).div(clip.w);

    const grown = look.w.mul(U.settle).add(1);
    const inner = mix(ends.xy.mul(grown), goal, easeIn(u)).toVar(), outer = mix(ends.zw.mul(grown), goal, easeIn(pow(u, 1.3))).toVar();
    const line = outer.sub(inner), long = length(line), way = select(long.greaterThan(0.01), line.div(max(long, 0.01)), vec2(1, 0)).toVar();
    const width = mix(look.x.mul(grown), wide, u), room = max(width, wide).mul(0.5).add(1);
    const along = positionLocal.x.mul(2).mul(long.mul(0.5).add(room)), across = positionLocal.y.mul(2).mul(room);
    const mid = inner.add(outer).mul(0.5), px = mid.add(way.mul(along)).add(vec2(way.y.negate(), way.x).mul(across));

    const star1 = smoothstep(0.7, 1, u);
    vAt.assign(vec3(along, across, long.mul(0.5)));
    vShape.assign(vec4(width, wide, look.y.mul(star1.oneMinus()).mul(mix(1, U.cross, hue.w.oneMinus())), light.mul(star1).mul(U.veil)).mul(vec4(1, 1, U.fade, U.fade)));
    vHue.assign(vec4(mix(hue.xyz, glow.xyz, u), hue.w.mul(u.oneMinus())));
    vPx.assign(px);
    vGlow.assign(glow.xyz);
    /* Clips a landed star behind the camera */
    return select(seen.z.lessThan(-1), vec4(px.div(U.half).mul(vec2(1, -1)), 0.5, 1), vec4(0, 0, 2, 1));
  });

  const fragment = Fn(() => {
    const away = length(vec2(max(abs(vAt.x).sub(vAt.z), 0), vAt.y));
    /* Mirrors brush() in arrive-warp.js */
    const thin = vShape.x.mul(0.32), stroke = (w) => clamp(w.mul(0.5).sub(away).add(0.5), 0, 1);
    const streak = stroke(vShape.x).mul(0.15).add(stroke(max(thin, 1)).mul(clamp(thin, 0.1, 1))).mul(vShape.z);
    const color = vHue.xyz.mul(mix(vec3(1), tintAt(length(vPx).div(U.unit)), vHue.w));
    const q = away.div(max(vShape.y, 0.001)), point = smoothstep(0.05, 0.3, q).oneMinus().add(smoothstep(0.15, 0.5, q).oneMinus().mul(0.2)).mul(vShape.w);
    return vec4(color.mul(streak).add(vGlow.mul(point)), 1);
  });

  const base = new THREE.PlaneGeometry(1, 1), geometry = new THREE.InstancedBufferGeometry();
  geometry.index = base.index;
  geometry.setAttribute('position', base.getAttribute('position'));
  const data = {};
  for (const [name, n] of [['ends', 4], ['look', 4], ['hue', 4], ['star', 4], ['glow', 4], ['size', 1]]) {
    data[name] = new Float32Array(MOST * n);
    geometry.setAttribute(name, new THREE.InstancedBufferAttribute(data[name], n));
  }
  geometry.instanceCount = 1;

  function material(blending) {
    const m = new MeshBasicNodeMaterial();
    m.transparent = true;
    m.blending = blending;
    m.depthTest = m.depthWrite = false;
    return m;
  }
  const streakMat = material(THREE.AdditiveBlending), veilMat = material(THREE.NormalBlending);
  streakMat.vertexNode = vertex();
  streakMat.fragmentNode = fragment();
  streakMat.side = THREE.DoubleSide;
  streakMat.forceSinglePass = true;
  /* Black over the map, so its stars show only as streaks land */
  veilMat.vertexNode = vec4(positionLocal.xy.mul(2), 0.5, 1);
  veilMat.fragmentNode = vec4(0, 0, 0, U.veil.mul(U.fade));
  const veil = new THREE.Mesh(base, veilMat), streaks = new THREE.Mesh(geometry, streakMat), group = new THREE.Group();
  for (const mesh of [veil, streaks]) mesh.frustumCulled = false;
  veil.renderOrder = 2000;
  streaks.renderOrder = 2001;
  group.add(veil, streaks);
  scene.add(group);

  function dispose() {
    scene.remove(group);
    geometry.dispose();
    base.dispose();
    streakMat.dispose();
    veilMat.dispose();
  }

  try {
    renderer.setRenderTarget(target);
    const compiled = renderer.compileAsync(group, camera, scene);
    renderer.setRenderTarget(null);
    await compiled;
  } catch (e) {
    dispose();
    throw e;
  }

  const V = new THREE.Vector3(), turn = new THREE.Quaternion();
  /* Where disk stars will be on the screen when streaks land, binned by direction from the middle */
  function landings(flight, spin, sec, w, h) {
    const { array: at } = disk.getAttribute('aOffset'), { array: radii } = disk.getAttribute('aRadius');
    const bins = Array.from({ length: BINS }, () => []);
    turn.copy(camera.quaternion).invert();
    for (let i = 0; i < radii.length; i += STRIDE) {
      const r = radii[i], lands = LANDS + SPREAD * r / 450 + LOOSE * Math.random();
      const angle = (spin + lands * sec) * (0.06 + 0.008 / (r + 60) + 0.3 * Math.exp(-0.05 * r)), cs = Math.cos(angle), sn = Math.sin(angle);
      const x = at[i * 3], y = at[i * 3 + 1], z = at[i * 3 + 2];
      V.set(x * cs - z * sn, y, x * sn + z * cs).sub(U.aim.value).applyQuaternion(turn);
      V.z -= flight.near * flight.times(lands);
      if (V.z > -1) continue;
      V.applyMatrix4(camera.projectionMatrix);
      if (Math.abs(V.x) > 1 || Math.abs(V.y) > 1) continue;
      const px = V.x * w / 2, py = -V.y * h / 2;
      bins[Math.floor((Math.atan2(py, px) / Math.PI / 2 + 1) * BINS) % BINS].push({ i, lands, far: Math.hypot(px, py) });
    }
    return bins;
  }
  const weigh = (c) => disk.getAttribute('aSize').array[c.i] * disk.getAttribute('aBrightness').array[c.i];
  /* Prefers a bright star nearer than inside, then the one nearest the middle */
  function pick(bin, inside) {
    let best = -1, rank = -Infinity;
    for (let tries = 0; tries < 14 && bin.length; tries++) {
      const k = Math.floor(Math.random() * bin.length), score = bin[k].far < inside ? weigh(bin[k]) : -bin[k].far;
      if (score > rank) { best = k; rank = score; }
    }
    return best < 0 ? null : bin.splice(best, 1)[0];
  }

  let fading = 0, flight = null, coast = 1;

  return {
    dispose,
    /* lines: from handover() in arrive-warp.js. tint: [r, g, b, share of unit] per stop. */
    begin(way, { lines, tint, unit, coasting }, spin, running) {
      flight = way;
      coast = coasting;
      U.aim.value.copy(aim);
      const { innerWidth: w, innerHeight: h } = window, sec = running ? flight.ms / 1000 : 0;
      U.near.value = flight.near; U.ratio.value = flight.far / flight.near; U.brake.value = flight.brake; U.sec.value = sec;
      U.half.value.set(w / 2, h / 2);
      U.unit.value = unit;
      tints.forEach((u, i) => u.value.fromArray(tint[Math.min(i, tint.length - 1)] ?? [1, 1, 1, 0]));
      const bins = landings(flight, spin, sec, w, h), put = (name, i, values) => data[name].set(values, i * values.length);
      const at = disk.getAttribute('aOffset').array, color = disk.getAttribute('color').array, radii = disk.getAttribute('aRadius').array;
      const lit = disk.getAttribute('aBrightness').array, sizes = disk.getAttribute('aSize').array;
      let n = 0;
      for (const l of lines) {
        const bin = bins[Math.floor((Math.atan2(l.outer[1], l.outer[0]) / Math.PI / 2 + 1) * BINS) % BINS], found = n < MOST && pick(bin, Math.hypot(...l.inner));
        if (!found) continue;
        const { i } = found;
        put('ends', n, [...l.inner, ...l.outer]);
        put('look', n, [l.width, l.alpha, found.lands, l.growth]);
        put('hue', n, [...l.color, l.tinted ? 1 : 0]);
        put('star', n, [at[i * 3], at[i * 3 + 1], at[i * 3 + 2], radii[i]]);
        put('glow', n, [color[i * 3], color[i * 3 + 1], color[i * 3 + 2], lit[i]]);
        data.size[n++] = sizes[i];
      }
      for (const name in data) geometry.getAttribute(name).needsUpdate = true;
      geometry.instanceCount = n;
      /* With nothing to land, the veil must not hide the map */
      U.fade.value = n ? 1 : 0;
    },
    /* False once there is nothing left to draw */
    update(spin) {
      if (!flight) return true;
      const t = flight.done, close = flight.near < CLOSE, ease = (a, b) => THREE.MathUtils.smoothstep(t, a, b), left = Math.max(0, 1 - t / coast);
      U.t.value = t;
      U.aim.value.copy(aim);
      U.spin.value = spin - t * U.sec.value;
      U.settle.value = 1 - left ** 3;
      U.cross.value = 1 - left;
      U.veil.value = 1 - (close ? ease(0.15, 0.55) : ease(0.42, 0.92));
      if (fading && U.fade.value) U.fade.value = Math.max(0, 1 - (performance.now() - fading) / FADE_MS);
      return t < 1 && U.fade.value > 0;
    },
    fade() { fading ||= performance.now(); }
  };
}
