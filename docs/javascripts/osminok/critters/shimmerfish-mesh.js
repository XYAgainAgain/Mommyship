import * as THREE from 'three/webgpu';

/* Tail tip at x = −0.5, nose at +0.5, back up +y; 40 flat-shaded triangles. Hexagonal rings keep a
   vertical flank facet, so only a rolled fish glints. */
const RINGS = [
  { x: 0.3, top: 0.12, bot: 0.11, w: 0.055 },
  { x: 0.02, top: 0.17, bot: 0.15, w: 0.065 },
  { x: -0.3, top: 0.045, bot: 0.04, w: 0.02 },
];
const NOSE = [0.5, -0.01, 0];
const TAIL = { tip: [-0.5, 0.17, 0], notch: [-0.42, 0, 0], low: [-0.5, -0.15, 0], rootTop: [-0.3, 0.04, 0], rootBot: [-0.3, -0.035, 0] };

const ringPoints = ({ x, top, bot, w }) => [
  [x, top, 0], [x, top * 0.45, w], [x, -bot * 0.4, w], [x, -bot, 0], [x, -bot * 0.4, -w], [x, top * 0.45, -w],
];

export function fishGeometry() {
  const out = [];
  const v = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  /* Winds each triangle so its normal points away from `inside` */
  const tri = (p, q, r, inside) => {
    a.fromArray(p); b.fromArray(q); c.fromArray(r);
    const n = v.copy(c).sub(a).cross(b.clone().sub(a)).negate();
    const mid = a.clone().add(b).add(c).divideScalar(3).sub(inside);
    out.push(...(n.dot(mid) >= 0 ? [p, q, r] : [p, r, q]));
  };
  const rings = RINGS.map(ringPoints);
  const axis = (x) => new THREE.Vector3(x, 0, 0);
  for (let i = 0; i < 6; i++) tri(NOSE, rings[0][i], rings[0][(i + 1) % 6], axis(0.4));
  for (let r = 0; r < rings.length - 1; r++) {
    const A = rings[r], B = rings[r + 1], mid = axis((RINGS[r].x + RINGS[r + 1].x) / 2);
    for (let i = 0; i < 6; i++) {
      const j = (i + 1) % 6;
      tri(A[i], A[j], B[j], mid);
      tri(A[i], B[j], B[i], mid);
    }
  }
  const last = rings[rings.length - 1];
  for (let i = 1; i < 5; i++) tri(last[0], last[i], last[i + 1], axis(0));
  const fin = [[TAIL.rootTop, TAIL.tip, TAIL.notch], [TAIL.rootTop, TAIL.notch, TAIL.rootBot], [TAIL.rootBot, TAIL.notch, TAIL.low]];
  for (const [p, q, r] of fin) out.push(p, q, r, p, r, q);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(out.flat(), 3));
  geo.computeVertexNormals();
  return geo;
}
