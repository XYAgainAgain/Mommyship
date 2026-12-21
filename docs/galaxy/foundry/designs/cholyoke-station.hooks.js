import * as THREE from 'three';

// Limits (rad) come from a swept-pose crossing test against the hull, tentacles, bell, and neighbor petals.
const TILT_MIN = -0.35, TILT_MAX = 0.85;
const twistLimit = (tilt) => (tilt <= 0.2 ? 0.8 : Math.max(0.1, 0.8 - 1.4 * (tilt - 0.2)));
const REST_TILT = 0.685;
const PETAL_RATE = 1.6;
const PIVOT_RATE = 0.7;
const PIVOT_MAX = 0.21;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const _spine = new THREE.Vector3();
const _sun = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _pivot = new THREE.Quaternion();

// Critically damped spring step (Game Programming Gems 4, ch. 1.10); updates s[k] and its velocity s[k + 1].
function damp(s, k, target, omega, dt) {
  const x = omega * dt, e = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const change = s[k] - target, temp = (s[k + 1] + omega * change) * dt;
  s[k + 1] = (s[k + 1] - omega * temp) * e;
  s[k] = target + (change + temp) * e;
}

export function mountPetal(rollingHull, mesh, matrix) {
  mesh.userData.track = 'sun';
  mesh.userData.yaw = Math.atan2(matrix[8], matrix[10]);
  mesh.userData.aim = new Float64Array(4);
  mesh.userData.aimed = false;
  mesh.rotation.set(REST_TILT, mesh.userData.yaw, 0, 'YXZ');
  rollingHull.add(mesh);
}

/* Hinge tilt plus a twist along the petal point each panel's +Y face at the sun; dt < 0 snaps. */
export function trackSun(rollingHull, sunDirWorld, dt = -1) {
  if (!rollingHull) return;
  rollingHull.updateWorldMatrix(true, false);
  const e = rollingHull.matrixWorld.elements;
  const x = e[0] * sunDirWorld.x + e[1] * sunDirWorld.y + e[2] * sunDirWorld.z;
  const y = e[4] * sunDirWorld.x + e[5] * sunDirWorld.y + e[6] * sunDirWorld.z;
  const z = e[8] * sunDirWorld.x + e[9] * sunDirWorld.y + e[10] * sunDirWorld.z;
  const inv = 1 / (Math.hypot(x, y, z) || 1);
  const step = Math.min(dt, 0.25);
  for (const mesh of rollingHull.children) {
    if (mesh.userData.track !== 'sun') continue;
    const { yaw, aim } = mesh.userData;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const sx = (x * c - z * s) * inv, sy = y * inv, sz = (x * s + z * c) * inv;
    const tilt = clamp(Math.atan2(sz, sy), TILT_MIN, TILT_MAX);
    const lim = twistLimit(tilt);
    const twist = clamp(Math.atan2(-sx, sy * Math.cos(tilt) + sz * Math.sin(tilt)), -lim, lim);
    if (!mesh.userData.aimed || !(step >= 0)) {
      aim[0] = tilt; aim[1] = 0; aim[2] = twist; aim[3] = 0;
      mesh.userData.aimed = true;
    } else {
      damp(aim, 0, tilt, PETAL_RATE, step);
      damp(aim, 2, twist, PETAL_RATE, step);
    }
    // Mid-ease the twist can exceed the limit for the eased tilt.
    const now = clamp(aim[0], TILT_MIN, TILT_MAX), nowLim = twistLimit(now);
    mesh.rotation.set(now, yaw, clamp(aim[2], -nowLim, nowLim), 'YXZ');
  }
}

/* Sunflower lean: node = pivot * baseQuat, tilting the spine at most PIVOT_MAX toward the sun. Assumes an unrotated parent. */
export function pivotStation(node, baseQuat, sunDirWorld, dt = -1) {
  const state = node.userData.pivot ??= { v: new Float64Array(6), ready: false };
  const v = state.v;
  _spine.set(0, 1, 0).applyQuaternion(baseQuat);
  _sun.copy(sunDirWorld).normalize();
  _axis.crossVectors(_spine, _sun);
  const sinA = _axis.length();
  const angle = Math.min(PIVOT_MAX, Math.atan2(sinA, _spine.dot(_sun)));
  if (sinA > 1e-6) _axis.multiplyScalar(angle / sinA);
  else _axis.set(0, 0, 0);
  const step = Math.min(dt, 0.25);
  if (!state.ready || !(step >= 0)) {
    v.fill(0);
    v[0] = _axis.x; v[2] = _axis.y; v[4] = _axis.z;
    state.ready = true;
  } else {
    damp(v, 0, _axis.x, PIVOT_RATE, step);
    damp(v, 2, _axis.y, PIVOT_RATE, step);
    damp(v, 4, _axis.z, PIVOT_RATE, step);
  }
  _axis.set(v[0], v[2], v[4]);
  const a = _axis.length();
  if (a > 1e-9) _pivot.setFromAxisAngle(_axis.divideScalar(a), a);
  else _pivot.identity();
  node.quaternion.multiplyQuaternions(_pivot, baseQuat);
}
