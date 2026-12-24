/* Levels run from 0 (full quality) to 4; galaxy.js decides what each one cuts */

const BUCKET_WIDTH = 2;
const BUCKET_COUNT = 20;
const WINDOW_FRAMES = 120;
const DEGRADE_COOLDOWN = 3000;
const RESTORE_COOLDOWN = 12000;
const RESTORE_COOLDOWN_MAX = 192000;
/* A restore undone this soon makes the next one wait four times as long */
const REGRET_MS = 10000;
/* Longer gaps are a hidden tab or the 2D map */
const GAP_MS = 1000;
const P95_DEGRADE = 18;
/* The first frames after loading stutter on any hardware */
const SETTLE_MS = 3000;

export function createPerfMonitor(onLevelChange) {
  const histogram = new Uint8Array(BUCKET_COUNT);
  const recent = new Uint8Array(WINDOW_FRAMES);
  let seen = 0;
  let currentLevel = 0;
  let changedAt = 0;
  let restoredAt = 0;
  let restoreWait = RESTORE_COOLDOWN;
  let bypassed = false;
  let settledAt = 0;

  function clear() {
    histogram.fill(0);
    seen = 0;
  }

  function change(level, direction, p95, now) {
    currentLevel = level;
    changedAt = now;
    clear();
    onLevelChange(level, direction, p95);
  }

  function sample(frameTimeMs) {
    if (bypassed) return;
    if (!(frameTimeMs >= 0 && frameTimeMs < GAP_MS)) return clear();
    const now = performance.now();
    settledAt ||= now + SETTLE_MS;
    if (now < settledAt) return;

    const slot = seen % WINDOW_FRAMES;
    if (seen >= WINDOW_FRAMES) histogram[recent[slot]]--;
    recent[slot] = Math.min((frameTimeMs / BUCKET_WIDTH) | 0, BUCKET_COUNT - 1);
    histogram[recent[slot]]++;
    seen++;

    if (seen < WINDOW_FRAMES) return;

    let left = Math.floor(WINDOW_FRAMES * 0.95), bucket = 0;
    while ((left -= histogram[bucket]) > 0) bucket++;
    const p95 = (bucket + 1) * BUCKET_WIDTH;

    if (p95 > P95_DEGRADE) {
      if (currentLevel === 4 || now - changedAt < DEGRADE_COOLDOWN) return;
      if (restoredAt) {
        restoreWait = now - restoredAt < REGRET_MS ? Math.min(restoreWait * 4, RESTORE_COOLDOWN_MAX) : RESTORE_COOLDOWN;
        restoredAt = 0;
      }
      change(currentLevel + 1, 'degrade', p95, now);
    } else if (currentLevel > 0 && now - changedAt > restoreWait) {
      restoredAt = now;
      change(currentLevel - 1, 'restore', p95, now);
    }
  }

  function setBypass(on) {
    bypassed = on;
    if (!on) clear();
  }

  return {
    sample,
    getLevel: () => currentLevel,
    setBypass
  };
}
