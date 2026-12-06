import * as THREE from 'three/webgpu';
import { Fn, uniform, renderGroup, vec4, uv, exp, dot, smoothstep, mix, float, min } from 'three/tsl';
import { swatch, mulberry32 } from '../core/index.js';
import { aboveLine, hazeColor, hazeAt } from './common.js';
import { lineAt } from './surface.js';
import { hash } from './storm.js';

export const BEACON_ISLANDS = ['Threshold Crag', 'Storm\'s End', 'Reaching Stone', 'Big Wound', 'Twin Spires'];
const DIST = 2600; // m
const COLUMNS = 28;
const BAR_S = 4; // one bar of five beats, a small light far under the flash-rate limit
const BEATS = [1, 0.4, 0.4, 0, 0.4]; // the Osminoki's 5/4: strong, weak, weak, rest, weak

export function createBeacon(u, waves, seed) {
  const seen = () => aboveLine(lineAt(waves).x);
  const group = new THREE.Group();
  group.name = 'osminok-sky-beacon';
  const glow = uniform(0).setGroup(renderGroup);
  const rock = uniform(swatch(0x07080b));
  const lamp = uniform(swatch(0xffd27a));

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
  const light = sprite(() => {
    const p = uv().sub(0.5).mul(2);
    const r2 = dot(p, p);
    const core = exp(r2.mul(-90)).mul(2.5);
    const halo = exp(r2.mul(-6)).mul(u.rain.mul(0.35).add(0.12));
    return vec4(lamp.mul(core.add(halo)).mul(glow).mul(seen()).mul(fog().mul(-0.5).add(1)), 1);
  });
  // uv().y is 1 at the waterline and 0 at the streak's foot
  const streak = sprite(() => {
    const p = uv().sub(0.5).mul(2);
    const k = exp(p.x.mul(p.x).mul(-14)).mul(exp(p.y.oneMinus().mul(-1.6))).mul(smoothstep(-1, -0.7, p.y));
    return vec4(lamp.mul(k).mul(glow).mul(0.5).mul(seen()), 1);
  });
  group.add(island, light, streak);

  const shape = { xFrac: 0, width: 0, height: 0 };
  function reseed(s) {
    const rng = mulberry32(Math.floor(hash(s, 5, 55) * 4294967296));
    shape.xFrac = (rng() - 0.5) * 1.3;
    shape.width = 180 + 160 * rng();
    shape.height = 30 + 40 * rng();
    const peak = 0.3 + 0.4 * rng();
    for (let i = 0; i <= COLUMNS; i++) {
      const t = i / COLUMNS;
      const hump = Math.max(0, 1 - Math.abs(t - peak) / Math.max(peak, 1 - peak)) ** 0.8;
      const crag = 0.75 + 0.5 * rng();
      const top = shape.height * hump * crag * Math.min(1, Math.min(t, 1 - t) * 8);
      const x = (t - 0.5) * shape.width;
      positions.set([x, -2, 0, x, Math.max(top, 0), 0], i * 6);
    }
    geo.attributes.position.needsUpdate = true;
    shape.lampX = (peak - 0.5) * shape.width;
    shape.lampY = shape.height + 6;
  }
  reseed(seed);

  return {
    group,
    reseed,
    update(t, camY, viewM, aspect, textDist) {
      const halfW = (viewM / (2 * textDist)) * aspect * DIST;
      const x = shape.xFrac * halfW;
      group.position.set(x, 0, -DIST);
      // Each beat's pulse is centered mid-beat, so the Gaussian is near 0 at both edges
      const beats = ((((t / BAR_S + 0.77) % 1) + 1) % 1) * BEATS.length;
      const beat = Math.floor(beats);
      glow.value = BEATS[beat] * Math.exp(-(((beats - beat - 0.5) / 0.2) ** 2));
      const size = 26 * (1 + u.rain.value);
      light.position.set(shape.lampX, shape.lampY, 0);
      light.scale.set(size, size, 1);
      streak.position.set(shape.lampX, -45, 1);
      streak.scale.set(18, 90, 1);
      group.visible = camY + viewM / 2 > -10;
    },
    dispose() {
      geo.dispose();
      islandMat.dispose();
      for (const m of [light, streak]) {
        m.geometry.dispose();
        m.material.dispose();
      }
    },
  };
}
