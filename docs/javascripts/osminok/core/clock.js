import { uniform, renderGroup, round, sin, fract, float } from 'three/tsl';

/* Raw seconds outgrow float32, so uCycle wraps 0→1 every PERIOD s; motion makes whole turns per period to hide the wrap */
export const PERIOD = 4096;
export const TAU = Math.PI * 2;
// renderGroup, because Three.js uploads object-group uniforms once per draw, ~0.05 ms each in Firefox
export const uCycle = uniform(0).setGroup(renderGroup);
export const uDt = uniform(1 / 60).setGroup(renderGroup);

const asNode = (v) => (typeof v === 'number' ? float(v) : v);

export const cycles = (hz) => uCycle.mul(typeof hz === 'number' ? Math.round(hz * PERIOD) : round(hz.mul(PERIOD)));

/* fract() first: phone GPUs lose sin() accuracy at thousands of radians */
export const wave = (hz, phase = 0) => sin(fract(cycles(hz).add(phase)).mul(TAU));

/* Phase of something moving `speed` m/s across a wrapping `span` m window */
export const laps = (speed, span) => uCycle.mul(typeof speed === 'number' && typeof span === 'number'
  ? Math.round((speed * PERIOD) / span)
  : round(asNode(speed).mul(PERIOD).div(span)));

export class Clock {
  constructor() {
    this.seconds = 0;
    this.scale = 1;
    this.last = null;
  }

  /* dt is clamped, so a background tab resumes where it stopped */
  tick(nowMs) {
    // Three.js r188's Animation.start() runs the loop once with no timestamp
    const t = (Number.isFinite(nowMs) ? nowMs : performance.now()) / 1000;
    const dt = this.last === null ? 0 : Math.min(Math.max(t - this.last, 0), 0.1) * this.scale;
    this.last = t;
    this.seconds += dt;
    uCycle.value = (this.seconds % PERIOD) / PERIOD;
    uDt.value = dt;
    return dt;
  }
}
