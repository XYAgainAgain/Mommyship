// Streamed loops stall without an event (an unanswered play(), a dropped download, lost audio focus), so this checks motion

const FIRST_WAIT = 2;
const MAX_WAIT = 30;

function bufferedEnd(el) {
  try {
    const b = el.buffered;
    return b?.length ? b.end(b.length - 1) : 0;
  } catch {
    return 0;
  }
}

export class MediaWatch {
  constructor() {
    this.reset();
  }

  /** For when the element legitimately stops. */
  reset() {
    this.time = NaN;
    this.buffered = NaN;
    this.still = 0;
    this.tries = 0;
  }

  /** Call every frame while `el` should sound. Answers null, 'retry' (play it again), or 'rebuild' (a fresh element). */
  check(el, dt, failed = false) {
    if (!failed) {
      const time = el.currentTime;
      const buffered = bufferedEnd(el);
      const playing = !el.paused && time !== this.time;
      // A growing download counts as progress, so a slow phone isn't restarted mid-fetch
      const loading = el.readyState < 3 && buffered !== this.buffered;
      this.time = time;
      this.buffered = buffered;
      if (playing) {
        this.still = 0;
        this.tries = 0;
        return null;
      }
      if (loading) {
        this.still = 0;
        return null;
      }
    }
    this.still += dt;
    if (this.still < Math.min(MAX_WAIT, FIRST_WAIT * 2 ** this.tries)) return null;
    this.still = 0;
    return this.tries++ === 0 && !failed && !el.error ? 'retry' : 'rebuild';
  }
}
