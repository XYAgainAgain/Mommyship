import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const MAX_ORIGIN_DIST = 900;
const PAN_SPEED_WASD = 150;
const ROTATE_SPEED_QE = 1.5;
const REVEAL_MS = 400;
/* CSS px; mirrors map2d.js */
const REVEAL_EDGE = 12;
/* ms; world units; the power its distance eases out by */
const ARRIVAL = { ms: 3500, from: 4500, brake: 2.5 };

const CAPTURED_KEYS = new Set([
  'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'KeyC',
  'Space', 'ShiftLeft', 'ShiftRight'
]);

const _forward = new THREE.Vector3();
const _right   = new THREE.Vector3();
const _move    = new THREE.Vector3();

export function createCamera(renderer) {
  const camera = new THREE.PerspectiveCamera(
    60, window.innerWidth / window.innerHeight, 0.1, 3000
  );
  camera.position.set(0, 350, 550);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 0, 0);
  controls.enableDamping = true;
  controls.dampingFactor = 0.06;
  controls.zoomSpeed = 0.8;
  controls.rotateSpeed = 0.5;
  controls.panSpeed = 1.0;

  const TRACK_MIN_DIST_BASE = 0.5;
  const TRACK_SPEED_RAMP = 60;

  let museMode = false;
  let trackMode = false;
  let trackMinDist = TRACK_MIN_DIST_BASE;
  let museAnim = null;
  let museExit = null;
  let preMuse = null;

  /* ms; lands a quarter note (120 BPM) before the downbeat at 2730 */
  const SUCK_DURATION = 2230;
  const SUCK_TARGET_DIST = 1;
  const SUCK_REVOLUTIONS = 1.5;

  let awake = false;
  function setAwake(v) {
    awake = v;
    if (v) snapSlide = true;
    else landNow();
    for (const k in keys) keys[k] = false;
  }

  const listeners = new AbortController(), { signal } = listeners;
  function dispose() {
    listeners.abort();
    controls.dispose();
  }

  function restorePose({ position, target }) {
    camera.position.fromArray(position);
    controls.target.fromArray(target);
    maxDist = camera.position.length();
    maxTargetDist = controls.target.length();
    endArrival();
    seeTo(maxDist);
  }

  function seeTo(dist) {
    camera.far = Math.max(camera.far, dist + 1000);
    camera.updateProjectionMatrix();
  }

  const keys = {};
  window.addEventListener('keydown', e => {
    if (!awake || e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
    revealAnim = null;
    if (CAPTURED_KEYS.has(e.code)) e.preventDefault();
    keys[e.code] = true;
  }, { signal });
  window.addEventListener('keyup', e => {
    if (!awake) return;
    if (CAPTURED_KEYS.has(e.code)) e.preventDefault();
    keys[e.code] = false;
  }, { signal });
  /* Alt-Tab swallows the keyup */
  window.addEventListener('blur', () => { for (const k in keys) keys[k] = false; }, { signal });

  /* Past MAX_ORIGIN_DIST only after reveal(), restorePose(), or an arrival, until the camera moves back in */
  let maxDist = MAX_ORIGIN_DIST, maxTargetDist = MAX_ORIGIN_DIST * 0.8;
  function enforceBounds() {
    const dist = camera.position.length();
    maxDist = Math.max(MAX_ORIGIN_DIST, Math.min(maxDist, dist));
    if (dist > maxDist) camera.position.setLength(maxDist);
    const targetDist = controls.target.length();
    maxTargetDist = Math.max(MAX_ORIGIN_DIST * 0.8, Math.min(maxTargetDist, targetDist));
    if (targetDist > maxTargetDist) controls.target.setLength(maxTargetDist);
  }

  function handleKeyboard(delta) {
    const trackDist = trackMode ? camera.position.distanceTo(controls.target) : 0;
    const trackDamp = trackMode ? Math.max(0.5, Math.min(1, trackDist / (TRACK_SPEED_RAMP * 0.35))) : 1;

    const orbitDir = (keys['KeyE'] ? 1 : 0) - (keys['KeyQ'] ? 1 : 0)
      + (trackMode ? (keys['KeyD'] ? 1 : 0) - (keys['KeyA'] ? 1 : 0) : 0);
    if (orbitDir) {
      const angle = orbitDir * ROTATE_SPEED_QE * delta * trackDamp;
      const offset = camera.position.clone().sub(controls.target);
      offset.applyAxisAngle(camera.up, angle);
      camera.position.copy(controls.target).add(offset);
    }

    if (trackMode) {
      const vertDir = (keys['Space'] ? 1 : 0) - (keys['KeyC'] ? 1 : 0);
      if (vertDir) {
        const angle = vertDir * ROTATE_SPEED_QE * delta * trackDamp;
        const offset = camera.position.clone().sub(controls.target);
        _forward.crossVectors(offset, camera.up).normalize();
        offset.applyAxisAngle(_forward, angle);
        const polar = offset.angleTo(camera.up);
        if (polar > 0.1 && polar < Math.PI - 0.1)
          camera.position.copy(controls.target).add(offset);
      }
    }

    if (museMode) return;

    const sprint = keys['ShiftLeft'] || keys['ShiftRight'] ? 1.75 : 1.0;
    const speed = PAN_SPEED_WASD * delta * sprint;

    if (trackMode) {
      const dolly = (keys['KeyW'] ? 1 : 0) - (keys['KeyS'] ? 1 : 0);
      if (dolly) {
        const offset = camera.position.clone().sub(controls.target);
        const dist = offset.length();
        const newDist = Math.max(trackMinDist, dist - dolly * speed * 0.5 * trackDamp);
        offset.setLength(newDist);
        camera.position.copy(controls.target).add(offset);
      }
    } else {
      camera.getWorldDirection(_forward);
      _forward.y = 0;
      if (_forward.lengthSq() < 0.001) {
        const az = controls.getAzimuthalAngle();
        _forward.set(-Math.sin(az), 0, -Math.cos(az));
      }
      _forward.normalize();
      _right.crossVectors(_forward, camera.up).normalize();

      _move.set(0, 0, 0);
      if (keys['KeyW']) _move.add(_forward);
      if (keys['KeyS']) _move.sub(_forward);
      if (keys['KeyD']) _move.add(_right);
      if (keys['KeyA']) _move.sub(_right);
      if (keys['Space']) _move.y += 1;
      if (keys['KeyC']) _move.y -= 1;

      if (_move.lengthSq() > 0) {
        _move.normalize().multiplyScalar(speed);
        camera.position.add(_move);
        controls.target.add(_move);
      }
    }
  }

  /* CSS px; centers a tracked body in what the info panel leaves free */
  const slide = { x: 0, y: 0, step: 0 };
  let focusAt = { x: null, y: null };
  let snapSlide = true;
  const calm = matchMedia('(prefers-reduced-motion: reduce)');

  const slideTo = () => ({
    toX: trackMode && focusAt.x !== null ? focusAt.x - window.innerWidth / 2 : 0,
    toY: trackMode && focusAt.y !== null ? focusAt.y - window.innerHeight / 2 : 0
  });

  function applySlide() {
    const { innerWidth: w, innerHeight: h } = window;
    if (slide.x || slide.y) camera.setViewOffset(w, h, -slide.x, -slide.y, w, h);
    else if (camera.view?.enabled) camera.clearViewOffset();
  }

  /* Mirrors stepFocus and BOOST_TAU in map2d.js */
  function stepSlide() {
    const { toX, toY } = slideTo();
    if (slide.x === toX && slide.y === toY) return false;
    const now = performance.now(), dt = slide.step ? Math.min(0.1, (now - slide.step) / 1000) : 0;
    const ease = 1 - Math.exp(-dt / 0.12);
    slide.step = now;
    slide.x += (toX - slide.x) * ease;
    slide.y += (toY - slide.y) * ease;
    if (snapSlide || calm.matches || Math.hypot(toX - slide.x, toY - slide.y) < 0.25) {
      slide.x = toX;
      slide.y = toY;
      slide.step = 0;
    }
    applySlide();
    return true;
  }

  function setFocus(at) {
    focusAt = at;
  }

  let revealAnim = null;
  controls.addEventListener('start', () => { revealAnim = null; });

  /* Pans a place out from under the info panel. radius: world units. */
  function reveal(wp, radius) {
    if (trackMode || museMode || flyAnim || museExit) return;
    const { innerWidth: w, innerHeight: h } = window;
    _move.set(wp.x, wp.y, wp.z).applyMatrix4(camera.matrixWorldInverse);
    const perPx = -_move.z * 2 * Math.tan(camera.fov * Math.PI / 360) / h;
    if (perPx <= 0) return;
    /* Ignores the slide, which ends at zero with nothing tracked */
    const x = _move.x / perPx, y = -_move.y / perPx, r = Math.min(REVEAL_EDGE, radius / perPx);
    if (!(x + w / 2 + r > focusAt.right || y + h / 2 + r > focusAt.bottom)) return;
    const toX = focusAt.x === null ? 0 : focusAt.x - w / 2, toY = focusAt.y === null ? 0 : focusAt.y - h / 2;
    /* Leftover damping overshoots, and OrbitControls r188 drops it only in reset(), which moves the camera */
    controls._sphericalDelta.set(0, 0, 0);
    controls._panOffset.set(0, 0, 0);
    const shift = new THREE.Vector3((x - toX) * perPx, (toY - y) * perPx, 0).applyQuaternion(camera.quaternion);
    endArrival();
    revealAnim = { shift, done: 0, start: performance.now() };
  }

  function stepReveal() {
    const { shift, done, start } = revealAnim;
    const raw = calm.matches ? 1 : Math.min(1, (performance.now() - start) / REVEAL_MS);
    const t = raw * raw * (3 - 2 * raw);
    camera.position.addScaledVector(shift, t - done);
    controls.target.addScaledVector(shift, t - done);
    maxDist = Math.max(maxDist, camera.position.length());
    maxTargetDist = Math.max(maxTargetDist, controls.target.length());
    revealAnim.done = t;
    if (raw >= 1) revealAnim = null;
  }

  let arrival = null;

  /* Waits far out until start(performance.now()). null when the camera sits on its target. */
  function holdFar() {
    const offset = camera.position.clone().sub(controls.target), near = offset.length();
    if (!near) return null;
    const { ms, from, brake } = ARRIVAL;
    /* A close-up starts nearer, or its speed hides the galaxy */
    const far = Math.max(near * 4, Math.min(from, near * 16));
    seeTo(far + controls.target.length());
    const flight = arrival = {
      ms, near, far, brake, offset, began: null, done: 0, over: false,
      /* Distance at t (0–1), as a multiple of the final one */
      times: (t) => (far / near) ** ((1 - t) ** brake),
      start(at) { flight.began = at; },
      land() { if (arrival === flight) landArrival(); },
      cut() { if (arrival === flight) endArrival(); }
    };
    stepArrival();
    return flight;
  }

  function stepArrival() {
    const { began, ms, offset, times } = arrival;
    const t = arrival.done = began === null ? 0 : Math.min(1, Math.max(0, (performance.now() - began) / ms));
    camera.position.copy(offset).multiplyScalar(times(t)).add(controls.target);
    maxDist = camera.position.length();
    if (t === 1) endArrival();
  }

  /* Anything that takes the camera must call this; galaxy.js finishes the arrival when it sees over */
  function endArrival() {
    if (arrival) arrival.over = true;
    arrival = null;
  }

  function landArrival() {
    camera.position.copy(arrival.offset).add(controls.target);
    maxDist = camera.position.length();
    arrival.done = 1;
    endArrival();
  }

  const _suckSph = new THREE.Spherical();

  /* True when the picture slid with the camera in place */
  function update(delta) {
    updateFly();

    if (museAnim) {
      const raw = Math.min(1, (performance.now() - museAnim.start) / SUCK_DURATION);

      const r = museAnim.startR + (SUCK_TARGET_DIST - museAnim.startR) * raw;
      const spin = raw * raw * SUCK_REVOLUTIONS * Math.PI * 2;
      const theta = museAnim.startTheta - spin;

      _suckSph.set(r, museAnim.startPhi, theta);
      camera.position.setFromSpherical(_suckSph);
      controls.target.set(0, 0, 0);

      if (raw >= 1) {
        museAnim = null;
        controls.enabled = true;
        controls.minDistance = 0.5;
        controls.maxDistance = 40;
      }
    }

    if (museExit) {
      const raw = Math.min(1, (performance.now() - museExit.start) / 1000);
      const t = raw * (2 - raw);
      camera.position.lerpVectors(museExit.from, museExit.to, t);
      controls.target.lerpVectors(museExit.fromTarget, museExit.toTarget, t);
      if (raw >= 1) {
        museExit = null;
        controls.enabled = true;
      }
    }

    if (museMode) controls.target.set(0, 0, 0);
    if (revealAnim) stepReveal();
    if (arrival) stepArrival();

    handleKeyboard(delta);
    controls.update();
    enforceBounds();
    const slid = stepSlide();
    snapSlide = false;
    return slid;
  }

  function setMuseMode(enabled) {
    museMode = enabled;
    revealAnim = null;
    endArrival();
    if (enabled) {
      /* Re-entry mid-exit: the exit ease fights the spiral, and ends at the true pre-Muse pose */
      const exiting = museExit;
      museExit = null;
      preMuse = {
        pos: exiting ? exiting.to : camera.position.clone(),
        target: exiting ? exiting.toTarget : controls.target.clone(),
        minDist: controls.minDistance,
        maxDist: controls.maxDistance
      };
      controls.enablePan = false;
      /* Live controls clamp the spiral */
      controls.enabled = false;

      const sph = new THREE.Spherical().setFromVector3(camera.position);
      museAnim = {
        startR: sph.radius,
        startPhi: sph.phi,
        startTheta: sph.theta,
        start: performance.now()
      };
    } else {
      museAnim = null;
      controls.enablePan = true;
      controls.minDistance = preMuse ? preMuse.minDist : 0;
      controls.maxDistance = preMuse ? preMuse.maxDist : Infinity;

      if (preMuse) {
        controls.enabled = false;
        museExit = {
          from: camera.position.clone(),
          to: preMuse.pos,
          fromTarget: controls.target.clone(),
          toTarget: preMuse.target,
          start: performance.now()
        };
        preMuse = null;
      }
    }
  }

  /* While tracking, galaxy.js moves controls.target, so this eases only the offset */
  let flyAnim = null;

  function flyTo(target, distance) {
    if (museMode) return;
    endArrival();
    const d = distance || 30;
    /* Not from controls.target, which may be on another body */
    const startOffset = camera.position.clone().sub(target);
    const endOffset = startOffset.clone().normalize().multiplyScalar(d);

    flyAnim = {
      startOffset,
      endOffset,
      targetPos: target.clone(),
      startTarget: controls.target.clone(),
      start: performance.now(),
      duration: 1200
    };
  }

  function updateFly() {
    if (!flyAnim) return;
    const raw = (performance.now() - flyAnim.start) / flyAnim.duration;
    const t = raw >= 1 ? 1 : raw * raw * (3 - 2 * raw);

    const offset = flyAnim.startOffset.clone().lerp(flyAnim.endOffset, t);

    if (trackMode) {
      camera.position.copy(controls.target).add(offset);
    } else {
      controls.target.lerpVectors(flyAnim.startTarget, flyAnim.targetPos, t);
      camera.position.copy(controls.target).add(offset);
    }

    if (raw >= 1) flyAnim = null;
  }

  /* Moves run on the wall clock, so one left open jumps after a sleep */
  function landNow() {
    revealAnim = null;
    if (arrival) landArrival();
    if (flyAnim) {
      flyAnim.start = -Infinity;
      updateFly();
    }
    if (museExit) {
      camera.position.copy(museExit.to);
      controls.target.copy(museExit.toTarget);
      museExit = null;
      controls.enabled = true;
    }
  }

  function resize() {
    camera.aspect = window.innerWidth / window.innerHeight;
    applySlide();
    camera.updateProjectionMatrix();
  }

  function setTrackMode(v, bodyRadius) {
    trackMode = v;
    if (v) {
      revealAnim = null;
      /* Keyboard dolly only; the wheel goes all the way in */
      trackMinDist = Math.max(TRACK_MIN_DIST_BASE, (bodyRadius || 2) * 0.5);
      controls.minDistance = 0;
    } else if (!museMode) {
      trackMinDist = TRACK_MIN_DIST_BASE;
      controls.minDistance = 0;
    }
  }

  function snapToOrbit() {
    if (!trackMode || museMode || flyAnim) return;
    endArrival();
    const target = controls.target;
    const dist = Math.max(trackMinDist * 2.5, 15);
    const phi = Math.PI / 6;
    const theta = camera.position.clone().sub(target);
    const currentTheta = Math.atan2(theta.x, theta.z);
    const endOffset = new THREE.Vector3(
      dist * Math.cos(phi) * Math.sin(currentTheta),
      dist * Math.sin(phi),
      dist * Math.cos(phi) * Math.cos(currentTheta)
    );
    flyAnim = {
      startOffset: camera.position.clone().sub(target),
      endOffset,
      targetPos: target.clone(),
      startTarget: target.clone(),
      start: performance.now(),
      duration: 600
    };
  }

  function flyHome() {
    if (museMode) return;
    revealAnim = null;
    endArrival();
    const homePos = new THREE.Vector3(0, 350, 550);
    flyAnim = {
      startOffset: camera.position.clone().sub(controls.target),
      endOffset: homePos.clone(),
      targetPos: new THREE.Vector3(0, 0, 0),
      startTarget: controls.target.clone(),
      start: performance.now(),
      duration: 1200
    };
  }

  return { camera, controls, update, resize, setFocus, reveal, restorePose, setMuseMode, setTrackMode, holdFar, flyTo, flyHome, snapToOrbit, setAwake, dispose };
}
