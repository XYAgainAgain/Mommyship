/* Mirror the sheet and side-panel queries in galaxy.css */
export const SHEET = matchMedia('(width < 600px) and (orientation: portrait)');
const SIDE = matchMedia('(height < 500px) and (orientation: landscape) and (pointer: coarse)');
const CALM = matchMedia('(prefers-reduced-motion: reduce)');

/* CSS px; room for a place with its label and neighbors */
const MIN_STRIP = 120;
/* CSS px; the place alone */
const MIN_SPOT = 48;
const DRAG_START = 6;
/* CSS px per ms */
const FLICK = 0.4;
/* A finger that rests this long before it lifts didn't flick */
const FLICK_MS = 80;
/* A drag's closing click comes sooner than this */
const CLICK_MS = 50;

const panel = document.getElementById('context-panel');
const body = document.getElementById('panel-body');
const header = panel.querySelector('.gx-panel-header');
const handle = document.getElementById('panel-handle');
const workspace = panel.parentElement;
const navi = document.getElementById('navicomputer-panel');
const dock = document.querySelector('.gx-nav-right');
const bar = document.querySelector('.gx-status');
const nav = document.querySelector('.gx-nav');

let onSpot = () => {};
let tall = false;
let moving = false;
/* CSS px; y is how far the sheet sits below full height */
let part = 0, full = 0, y = 0;
let roomAt = 0;
/* What the full height clamped off the scroll position */
let lost = 0;
/* off: the sheet changed under the finger */
let grip = null;
let dragEnd = -Infinity;

const isSheet = () => SHEET.matches && panel.offsetHeight > 0;
const naviOpen = () => document.body.classList.contains('gx-navi-open');

function measure() {
  const natural = header.offsetHeight + body.scrollHeight + panel.offsetHeight - panel.clientHeight;
  roomAt = workspace.clientHeight;
  full = Math.min(natural, roomAt - parseFloat(getComputedStyle(workspace).paddingTop));
  part = Math.min(full, parseFloat(getComputedStyle(panel).getPropertyValue('--gx-part')));
}

/* A disabled handle loses its focus */
function offerHandle(on) {
  if (!on && document.activeElement === handle) document.getElementById('panel-close').focus({ preventScroll: true });
  handle.disabled = !on;
}

let sheetVar = '';
function publish(height) {
  const next = height ? Math.round(height) + 'px' : '';
  if (next !== sheetVar) document.body.style.setProperty('--gx-sheet', sheetVar = next);
}

function measureDock() {
  if (!SHEET.matches && !SIDE.matches) return;
  for (const [name, el] of [SHEET.matches ? ['--gx-dock', dock] : ['--gx-nav', nav], ['--gx-bar', bar]]) {
    /* Photo Mode hides the bar */
    if (el.offsetHeight) document.body.style.setProperty(name, el.offsetHeight + 'px');
  }
}

/* Reads the layout, so never per drag frame */
function refresh() {
  const at = { x: null, y: null, right: Infinity, bottom: Infinity }, sheet = isSheet(), space = workspace.getBoundingClientRect();
  let height = 0;
  if (sheet) {
    if (!moving) measure();
    offerHandle(full - part >= 1);
    height = tall && space.height - full >= MIN_STRIP ? full : part;
  }
  /* Before navi is measured, because this caps its height */
  publish(height);
  const list = navi.getBoundingClientRect();
  if (sheet) {
    const bottom = space.bottom - height;
    const top = bottom - list.bottom >= MIN_STRIP ? Math.max(space.top, list.bottom) : space.top;
    if (bottom - top >= MIN_SPOT) {
      at.y = Math.round((top + bottom) / 2);
      at.bottom = bottom;
    }
  } else if (SIDE.matches && panel.offsetHeight) {
    const { left } = panel.getBoundingClientRect();
    if (left - list.right >= MIN_STRIP) {
      at.x = Math.round((list.right + left) / 2);
      at.right = left;
    }
  }
  onSpot(at);
}

function moveTo(next) {
  y = next;
  panel.style.translate = '0 ' + Math.round(y * devicePixelRatio) / devicePixelRatio + 'px';
  if (lost) body.style.setProperty('--gx-lag', -lost * y / (full - part) + 'px');
}

/* Lays out at full height and slides down, so a drag costs no layout */
function lift() {
  if (moving) {
    const now = parseFloat(getComputedStyle(panel).translate.split(' ')[1]) || 0;
    panel.classList.remove('gx-gliding');
    moveTo(now);
    return;
  }
  measure();
  const scrolled = body.scrollTop;
  moving = true;
  panel.classList.add('gx-tall', 'gx-moving');
  /* Reading scrollTop clamps it to the new layout */
  lost = scrolled - body.scrollTop;
  moveTo(tall ? 0 : full - part);
}

function land() {
  if (moving) {
    moving = false;
    panel.classList.remove('gx-moving', 'gx-gliding');
    panel.classList.toggle('gx-tall', tall);
    panel.style.translate = '';
    body.style.removeProperty('--gx-lag');
    if (!tall) body.scrollTop += lost;
    lost = 0;
  }
  refresh();
  if (tall && !handle.disabled && isSheet() && naviOpen()) toggle();
}

function abort() {
  if (grip) grip.off = true;
  land();
}

function settle(toTall, speed = 0) {
  tall = toTall;
  handle.setAttribute('aria-expanded', String(tall));
  if (tall && naviOpen()) document.getElementById('btn-navi').click();
  const to = tall ? 0 : full - part, left = Math.abs(to - y);
  if (left < 1 || CALM.matches) { land(); return; }
  /* Its layout reads also commit the glide's starting place */
  refresh();
  panel.style.setProperty('--gx-glide', Math.round(Math.min(280, Math.max(120, 2.5 * left / Math.max(Math.abs(speed), 0.01)))) + 'ms');
  panel.classList.add('gx-gliding');
  moveTo(to);
}

panel.addEventListener('transitionend', (e) => { if (e.target === panel && panel.classList.contains('gx-gliding')) land(); });

function toggle() {
  if (handle.disabled || !isSheet()) return;
  const to = !tall;
  lift();
  settle(to);
}

header.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !e.isPrimary || grip?.dragging || handle.disabled || !isSheet()) return;
  const control = e.target.closest('a, button');
  if (control && control !== handle) return;
  grip = { id: e.pointerId, at: e.clientY, from: 0, past: [{ t: e.timeStamp, at: e.clientY }], dragging: false, off: false };
});

function drag(e) {
  if (e.pointerId !== grip?.id) return;
  /* The button came up outside the page */
  if (!e.buttons && e.pointerType !== 'touch') { release(e); return; }
  if (grip.off) return;
  if (!grip.dragging) {
    if (Math.abs(e.clientY - grip.at) < DRAG_START) return;
    grip.dragging = true;
    grip.at = e.clientY;
    lift();
    grip.from = y;
    header.setPointerCapture(e.pointerId);
  }
  grip.past.push({ t: e.timeStamp, at: e.clientY });
  if (grip.past.length > 5) grip.past.shift();
  moveTo(Math.min(full - part, Math.max(0, grip.from + e.clientY - grip.at)));
}

function release(e) {
  if (e.pointerId !== grip?.id) return;
  const { past, dragging, off } = grip, last = past.at(-1);
  grip = null;
  if (!dragging && !off) return;
  dragEnd = e.timeStamp;
  if (off) return;
  const first = past.find(({ t }) => t < last.t && last.t - t < FLICK_MS) ?? past.at(-2);
  const speed = e.timeStamp - last.t < FLICK_MS && last.t > first.t ? (last.at - first.at) / (last.t - first.t) : 0;
  settle(Math.abs(speed) > FLICK ? speed < 0 : y < (full - part) / 2, speed);
}
/* On window, because a mouse can leave the header before the drag captures it */
addEventListener('pointermove', drag, true);
for (const type of ['pointerup', 'pointercancel']) addEventListener(type, release, true);
/* Touch captures to the handle first, which reports a loss when the header takes over */
header.addEventListener('lostpointercapture', (e) => { if (e.target === header) release(e); });

handle.addEventListener('click', (e) => {
  /* A key's click has no detail */
  if (e.detail && e.timeStamp - dragEnd < CLICK_MS) return;
  toggle();
});
/* The 3D view cancels Space on window, and a canceled Space presses no button */
for (const type of ['keydown', 'keyup']) handle.addEventListener(type, (e) => { if (e.code === 'Space') e.stopPropagation(); });

SHEET.addEventListener('change', () => { measureDock(); abort(); });
SIDE.addEventListener('change', measureDock);

/* In a frame: refresh() can resize the Navicomputer, and an observer must not resize what it watches */
let frame = 0;
const watch = new ResizeObserver(() => {
  frame ||= requestAnimationFrame(() => {
    frame = 0;
    measureDock();
    if (!moving) land();
    else if (!panel.offsetHeight || workspace.clientHeight !== roomAt) abort();
  });
});

/* CSS px. x, y: where a place goes (null: middle). right, bottom: the panel's edge (Infinity: clear). */
export function bindSheet(onChange) {
  onSpot = onChange;
  for (const el of [panel, workspace, navi, dock, bar, nav]) watch.observe(el);
}

export { refresh as placeFocus };

let parts = [];
export function showPlace(isNew) {
  abort();
  if (isNew && SHEET.matches) body.scrollTop = 0;
  /* A child can grow with the panel's size unchanged */
  for (const el of parts) watch.unobserve(el);
  parts = [...body.children];
  for (const el of parts) watch.observe(el);
}

export function closeSheet() {
  tall = false;
  handle.setAttribute('aria-expanded', 'false');
  abort();
  panel.classList.remove('gx-tall');
}
