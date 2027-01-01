/* time is in map seconds */
export const clock = { time: 0, paused: false };

const pauseBtn = document.getElementById('btn-pause');

function showPaused() {
  pauseBtn.classList.toggle('active', clock.paused);
  pauseBtn.textContent = clock.paused ? 'Resume' : 'Pause';
  /* Stops the glowing titles, so a paused map leaves the browser nothing to paint */
  document.body.classList.toggle('gx-paused', clock.paused);
}

export function bindClock(onChange) {
  const set = (paused) => {
    clock.paused = paused;
    showPaused();
    onChange();
  };
  showPaused();
  pauseBtn.addEventListener('click', () => set(!clock.paused));

  const t0Btn = document.getElementById('btn-t0');
  t0Btn.addEventListener('click', () => {
    clock.time = 0;
    set(true);
    t0Btn.classList.add('active');
    setTimeout(() => t0Btn.classList.remove('active'), 300);
  });
}

const readoutEl = document.getElementById('status-readout');
let shownReadout = '';

export function showReadout(text) {
  if (text === shownReadout) return;
  shownReadout = text;
  readoutEl.innerHTML = text.replace(/(FPS|[XYZ]): (\S+)/g, '$1: <span class="gx-num-$1">$2</span>')
    .replace(/(  \u00b7  )?X: .*/, '<span class="gx-coords">$&</span>');
}

const SESSION_KEY = 'mommyship-galaxy-session';
const VERSION = 1;

/* reloading: the page asked for this reload, so the next load restores it whatever the browser calls it */
export function writeSession(state, reloading = false) {
  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify({ version: VERSION, reloading, clock, ...state }));
  } catch (e) { console.warn('Galaxy session not saved:', e); }
}

/* null on a fresh visit */
export function readSession() {
  let saved = null;
  try {
    saved = JSON.parse(sessionStorage.getItem(SESSION_KEY));
    if (saved?.reloading) sessionStorage.setItem(SESSION_KEY, JSON.stringify({ ...saved, reloading: false }));
  } catch { }
  const type = performance.getEntriesByType('navigation')[0]?.type;
  const returning = type === 'reload' || type === 'back_forward' || document.wasDiscarded;
  if (saved?.version !== VERSION || !(saved.reloading || returning)) return null;
  Object.assign(clock, saved.clock);
  return saved;
}

/* Set while 3D is on a phone's screen. A load that finds it means the phone closed the last page in 3D. */
const OPEN_3D_KEY = 'mommyship-galaxy-3d-open';

export function mark3DOpen(open) {
  try {
    if (open) sessionStorage.setItem(OPEN_3D_KEY, '1');
    else sessionStorage.removeItem(OPEN_3D_KEY);
  } catch { }
}
