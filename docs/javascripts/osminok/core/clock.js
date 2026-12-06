import { uniform, renderGroup, round, sin, fract, float } from 'three/tsl';

/* Shaders never see raw seconds: float32 time loses precision as it grows. uCycle wraps 0→1 every
   PERIOD s, and anything that moves makes whole turns per period (cycles(), laps()), so the wrap never shows. */
export const PERIOD = 4096;
export const TAU = Math.PI * 2;
// Frame-wide kit uniforms sit in renderGroup: r184 uploads object-group uniforms once per draw, ~0.05 ms each in Firefox
export const uCycle = uniform(0).setGroup(renderGroup);
export const uDt = uniform(1 / 60).setGroup(renderGroup);

const asNode = (v) => (typeof v === 'number' ? float(v) : v);

/* Turns made at `hz`, rounded to a whole number per period; hz may differ per instance */
export const cycles = (hz) => uCycle.mul(typeof hz === 'number' ? Math.round(hz * PERIOD) : round(hz.mul(PERIOD)));

/* fract() first: phone GPUs lose sin() accuracy on arguments of thousands of radians */
export const wave = (hz, phase = 0) => sin(fract(cycles(hz).add(phase)).mul(TAU));

/* Window phase of something moving `speed` m/s across a `span` m window that wraps around it */
export const laps = (speed, span) => uCycle.mul(typeof speed === 'number' && typeof span === 'number'
  ? Math.round((speed * PERIOD) / span)
  : round(asNode(speed).mul(PERIOD).div(span)));

export class Clock {
  constructor() {
    this.seconds = 0;
    this.scale = 1;
    this.last = null;
  }

  /* dt is clamped, so a tab back from the background resumes where it stopped */
  tick(nowMs) {
    // three's Animation.start() runs the loop once with no timestamp
    const t = (Number.isFinite(nowMs) ? nowMs : performance.now()) / 1000;
    const dt = this.last === null ? 0 : Math.min(Math.max(t - this.last, 0), 0.1) * this.scale;
    this.last = t;
    this.seconds += dt;
    uCycle.value = (this.seconds % PERIOD) / PERIOD;
    uDt.value = dt;
    return dt;
  }
}
