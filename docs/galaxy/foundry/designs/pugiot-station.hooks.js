import * as THREE from 'three';

const ROLL_PERIOD = 169; // s
const PITCH = 0.025; // rad
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();

/* A slow roll about the nose-to-tail line with a slight nod, as a pure function of time so both LODs agree. */
export function sway(quat, time) {
  _e.set(PITCH * Math.sin(time * 0.17 + 1), 0, 2 * Math.PI * time / ROLL_PERIOD);
  quat.multiply(_q.setFromEuler(_e));
}

/* Tractor beams on both faces of the landing pads, in design units. The pads ride the station's one spinning part. */
export const beams = { pads: ['dishA', 'dishB', 'dishC'], radius: 0.4, flare: 0.52, height: 1.6, lift: 0.085, spark: 0.055 };

// Design units. Two ARM links reach from a pivot DEPTH below the hull face to the back of a panel.
const ARM = 0.6, DEPTH = 0.25;
const HALF_W = 0.305, HALF_L = 1.22 / 2;
const ROW_PITCH = 1.386, ROW_MID = 0.819;
const LIFT = 0.12, LIFT_VARY = 0.05, ROW_STEP = 0.125;
const MAX_TILT = 0.87; // rad
const AIM_RATE = 0.7;
const SIDE_BAND = 0.3;
const RIPPLE_PERIOD = 69, CLOSE = 1.4, HOLD = 0.6, OPEN = 2.6; // s
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const { smoothstep } = THREE.MathUtils;
const _sun = new THREE.Vector3();
const _x = new THREE.Vector3();
const _y = new THREE.Vector3();
const _z = new THREE.Vector3();
const _p = new THREE.Vector3();
const _local = new THREE.Matrix4();

/* Eases aim.sun toward the sun's direction in the station's frame; dt < 0 snaps.
   aim.side is the end the sun is on, 1 fore to -1 aft, and holds through a band so the arms don't flip back and forth. */
export function aimPanels(aim, quat, sunDirWorld, dt = -1) {
  _sun.copy(sunDirWorld).applyQuaternion(_q.copy(quat).invert());
  const ease = dt < 0 ? 1 : 1 - Math.exp(-AIM_RATE * dt);
  if (dt < 0 || Math.abs(_sun.z) > SIDE_BAND) aim.sideGoal = _sun.z < 0 ? -1 : 1;
  aim.side = THREE.MathUtils.lerp(aim.side ?? aim.sideGoal, aim.sideGoal, ease);
  aim.sun.lerp(_sun, ease).normalize();
}

/* 0 folded to 1 open; a per-panel delay turns the periodic fold into a wave. */
function openness(time, delay) {
  const t = THREE.MathUtils.euclideanModulo(time - delay, RIPPLE_PERIOD) - (RIPPLE_PERIOD - CLOSE - HOLD - OPEN);
  return t < CLOSE + HOLD ? 1 - smoothstep(t, 0, CLOSE) : smoothstep(t, CLOSE + HOLD, CLOSE + HOLD + OPEN);
}

/* Station-frame matrix of one panel part: the panel itself, or a link of the arm that holds it. */
export function posePanel(out, group, aim, time) {
  const m = group.matrix, { sun } = aim;
  const sx = m[0] * sun.x + m[1] * sun.y + m[2] * sun.z;
  const sy = m[4] * sun.x + m[5] * sun.y + m[6] * sun.z;
  const sz = m[8] * sun.x + m[9] * sun.y + m[10] * sun.z;
  const flat = Math.hypot(sx, sz), aimed = flat > 1e-6;
  const ux = aimed ? sx / flat : 0, uz = aimed ? sz / flat : 1;
  const row = (m[14] - ROW_MID) / ROW_PITCH;
  const column = Math.sign(m[0] * m[12] + m[1] * m[13]);

  const lit = smoothstep(sy, -0.4, -0.1);
  const open = lit * openness(time, 0.7 * (1 - row) + 1.3 * Math.atan2(m[4], m[5]) + 0.25 * column);
  const angle = Math.min(Math.atan2(flat, sy), MAX_TILT) * smoothstep(open, 0.25, 1);
  const nx = ux * Math.sin(angle), nz = uz * Math.sin(angle);
  // Rows away from the sun stand taller, so the sunward ones don't shade them.
  const step = ROW_STEP * (1 - row * uz) * Math.min(flat, 1);
  const vary = LIFT_VARY * (0.5 + 0.5 * Math.sin(m[12] * 12.9 + m[13] * 78.2 + m[14] * 37.7));
  // The tilt terms keep the lowest corner from dipping into the hull.
  const height = (LIFT + vary + step) * smoothstep(open, 0, 0.5) + HALF_W * Math.abs(nx) + HALF_L * Math.abs(nz);

  if (group.spin.track === 'panel') {
    _local.makeRotationFromQuaternion(_q.setFromUnitVectors(Y_AXIS, _y.set(nx, Math.cos(angle), nz))).setPosition(0, height, 0);
  } else {
    // The elbow sits at the end away from the sun, where the tilted panel leaves it room.
    const half = Math.min((height + DEPTH) / 2, ARM * 0.999), reach = Math.sqrt(ARM * ARM - half * half);
    const turn = (aim.side ?? 1) * Math.PI / 2, ex = -Math.cos(turn), ez = -Math.sin(turn);
    const upper = group.spin.track === 'panelForearm', dir = upper ? -reach : reach;
    _y.set(ex * dir, half, ez * dir).divideScalar(ARM);
    _x.set(-ez, 0, ex);
    _z.crossVectors(_x, _y);
    _p.set(upper ? ex * reach : 0, upper ? half - DEPTH : -DEPTH, upper ? ez * reach : 0);
    _local.makeBasis(_x, _y, _z).setPosition(_p);
  }
  return out.fromArray(m).multiply(_local);
}
