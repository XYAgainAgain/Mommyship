export const JUMP = 1, GALAXY = 3;
const CRUISE = 0;
const NOTCHES = ['Cruise', 'Jump', 'Jump, with the page', 'Jump into the galaxy'];
const LABEL = 'Hyperdrive lever', LOCKED_LABEL = `${LABEL} (max Galacticity only)`;

export function createLever({ onGrab, onChoose, onCancel, onFire, onCruise }) {
  const root = document.getElementById('hyper-lever');
  const input = document.getElementById('hyper-lever-input');
  if (!root || !input) return null;
  const arm = root.querySelector('.hyper-lever__arm');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let locked = true, busy = false, held = null, over = false, shown = CRUISE, home = CRUISE;
  let gleam = null;

  const notch = () => Number(input.value);
  /* Inline styles only, as in veil() in page-warp.js */
  function show(spring) {
    const n = notch();
    if (n === shown) return false;
    shown = n;
    arm.style.transition = spring && !reduced.matches ? 'translate 0.7s linear(0, 0.35 12%, 0.98 28%, 1.09 36%, 1 48%, 0.98 58%, 1 72%, 1)' : '';
    arm.style.translate = n ? `0 calc(var(--lever-travel) * ${-n / (NOTCHES.length - 1)})` : '';
    input.setAttribute('aria-valuetext', NOTCHES[n]);
    return true;
  }
  function set(n, spring) { input.value = String(n); show(spring); }
  function shine() {
    if (reduced.matches || locked || busy || !arm.checkVisibility()) return;
    gleam ??= arm.animate([{ translate: '0 0' }, { translate: '275% 0' }], { duration: 600, easing: 'ease-out', pseudoElement: '::after' });
    gleam.currentTime = 0;
    gleam.play();
  }

  function fire() {
    if (locked || busy) return;
    if (notch() === CRUISE) { onCancel(); return; }
    home = notch();
    gleam?.cancel();
    onFire(home);
  }
  function giveUp() {
    held = null;
    set(home, true);
    if (!busy) onCancel();
  }
  function rest() { home = CRUISE; if (held === null) set(CRUISE, true); }

  input.addEventListener('input', () => {
    /* Mid-jump, keys and screen readers can reach only the arm's place and CRUISE */
    if (busy && held === null) {
      const down = notch() < home;
      set(down ? CRUISE : home, true);
      if (down) { home = CRUISE; onCruise(); }
      return;
    }
    if (!show(false)) return;
    if (!busy) { shine(); onChoose(notch()); }
    else if (notch() === CRUISE) { home = CRUISE; onCruise(); }
  });
  input.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || locked || held !== null && !e.isPrimary) return;
    held = e.pointerId;
    if (!busy) onGrab();
  });
  window.addEventListener('pointerup', (e) => {
    if (held !== e.pointerId || e.button !== 0) return;
    /* Some touch browsers commit the value after pointerup */
    setTimeout(() => {
      if (held !== e.pointerId) return;
      held = null;
      if (busy) set(home, true); else fire();
    });
  }, true);
  window.addEventListener('pointercancel', (e) => { if (held === e.pointerId) giveUp(); }, true);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (!e.repeat && !busy && notch() !== CRUISE) fire();
    } else if (e.key === 'Escape' && (busy || held !== null || notch() !== CRUISE)) {
      e.preventDefault();
      if (busy) onCruise(); else giveUp();
    }
  });
  input.addEventListener('blur', () => { if (held === null && notch() !== home) giveUp(); });
  input.addEventListener('focus', () => { if (input.matches(':focus-visible')) shine(); });

  /* The input covers the handle, which gets no pointer events */
  input.addEventListener('pointermove', (e) => {
    const r = arm.getBoundingClientRect(), on = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    if (on && !over && !e.buttons) shine();
    over = on;
  });
  input.addEventListener('pointerleave', () => { over = false; });

  return {
    root, input,
    held: () => held !== null || (!busy && notch() !== CRUISE),
    setLocked(v) {
      if (v === locked) return;
      locked = input.disabled = v;
      root.classList.toggle('hyper-lever--locked', v);
      input.setAttribute('aria-label', v ? LOCKED_LABEL : LABEL);
      if (!v) shine();
      else if (!busy && (held !== null || notch() !== CRUISE)) { home = CRUISE; giveUp(); }
    },
    /* The input stays enabled, so it keeps the focus and CRUISE stays in reach */
    setBusy(v) {
      busy = v;
      if (v) gleam?.cancel(); else rest();
    },
    rest,
    setAloft(v) { root.style.setProperty('--lever-aloft', v ? '1' : '0'); },
  };
}
