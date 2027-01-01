import * as mapFilter from './map-filter.js';
import { linkTo, searchPlace } from './address.js';
import { showNotice } from '../javascripts/pwa.js';

const TEXT = {
  copy: 'Copy Link?',
  copySassy: 'Copy Sassy Link?',
  copied: 'Copied!',
  time: (length) => 'Spoogle search completed in ' + length,
  ribecs: (ms) => Math.max(0.1, ms / 1000).toFixed(1) + ' ribecs',
  spandec: '1 spandec'
};
const SPANDEC_ODDS = 1 / 8;
const HOLD_MS = 500, COPIED_MS = 1500;
/* px */
const HOLD_SLOP = 24;

const box = document.getElementById('gx-search');
const input = document.getElementById('search-input');
const list = document.getElementById('search-results');
const linkBtn = document.getElementById('search-link');

let ui = null, onPlace = null;
/* True while a link's search stands unchanged */
let live = false;
let place = null;
/* { before, after }: the filter before the link, and as the link set it */
let undo = null;

const picksKey = () => JSON.stringify(mapFilter.savePicks());
/* null once the filter is changed by hand */
const picksBefore = () => undo && (live || picksKey() === undo.after) ? undo.before : null;

function currentPlace() {
  const picks = mapFilter.savePicks();
  if (mapFilter.STATION_KINDS.every((kind) => picks.show.includes(kind))) {
    picks.show = [...picks.show.filter((kind) => !mapFilter.STATION_KINDS.includes(kind)), 'station'];
  }
  return searchPlace(input.value.trim(), picks);
}

function sync() {
  const now = currentPlace();
  linkBtn.classList.toggle('on', !!now);
  live &&= !!now;
  const next = live ? now : null;
  if (next === place) return;
  place = next;
  onPlace?.();
}

/* null unless a link's search is live */
export const getPlace = () => place;
export const saveSearch = () => ({ text: live ? input.value.trim() : '', undo });

export function endSearch() {
  live = false;
  mapFilter.setSearch(null);
  sync();
}

function clearSearch() {
  box.querySelector('.gx-search-time')?.remove();
  input.value = '';
  ui.closeResults();
  endSearch();
}

/* Also puts back the filter that the link replaced */
export function dropSearch() {
  const before = picksBefore();
  undo = null;
  if (live) clearSearch();
  if (before) mapFilter.setLink(before, null);
}

/* A test that matches nothing hides the whole galaxy */
function usableTest(text) {
  const test = mapFilter.searchFor(text);
  return test && Object.entries(ui.data.bodies).some(([id, body]) => test(id, body)) ? test : null;
}

function knownPicks({ show, class: classes, faction }) {
  const bodies = Object.values(ui.data.bodies);
  const kinds = ['star', 'planet', 'moon', ...mapFilter.STATION_KINDS];
  const letters = new Set(bodies.flatMap(mapFilter.classesOf)), owners = new Set(bodies.map((b) => b.factionId));
  const pick = (values, asked) => values.filter((v) => asked.includes(v.toLowerCase()));
  return {
    show: show.includes('station') ? [...new Set([...pick(kinds, show), ...mapFilter.STATION_KINDS])] : pick(kinds, show),
    class: pick(mapFilter.CLASS_RANK.filter((c) => letters.has(c)), classes),
    faction: pick(Object.keys(ui.data.factions).filter((id) => owners.has(id)), faction)
  };
}

export function openSearch({ text, picks }) {
  const before = picksBefore() ?? mapFilter.savePicks();
  input.value = text;
  mapFilter.setLink(knownPicks(picks), usableTest(text));
  undo = { before, after: picksKey() };
  live = true;
  sync();
}

export function recheckSearch() {
  if (live) mapFilter.setSearch(usableTest(input.value));
}

export function restoreSearch(saved) {
  undo = saved?.undo ?? null;
  const text = saved?.text;
  if (!text) return;
  input.value = text;
  mapFilter.setSearch(usableTest(text));
  live = true;
  sync();
}

/* Without focus, which raises a phone's keyboard and takes the map's keys. since: when the link was opened. */
export function presentSearch(since, unknownText) {
  if (!live) return;
  const text = input.value.trim();
  if (text && !usableTest(text)) showNotice(unknownText(text));
  box.classList.add('gx-timed');
  ui.showResults();

  box.querySelector('.gx-search-time')?.remove();
  const line = document.createElement('div');
  line.className = 'gx-search-time';
  line.setAttribute('role', 'status');
  line.addEventListener('animationend', () => line.remove());
  box.append(line);
  /* With no list open, the line goes below buttons that a narrow screen puts under the bar */
  const buttons = box.parentElement.querySelector('.gx-nav-right').getBoundingClientRect(), bar = box.getBoundingClientRect();
  if (buttons.top >= bar.bottom) line.style.setProperty('--gx-time-drop', buttons.bottom - bar.bottom + 4 + 'px');
  const show = (ms) => {
    line.textContent = TEXT.time(Math.random() < SPANDEC_ODDS ? TEXT.spandec : TEXT.ribecs(ms));
    line.classList.add('on');
  };
  if (document.hidden) {
    const took = performance.now() - since;
    document.addEventListener('visibilitychange', () => show(took), { once: true });
  } else {
    requestAnimationFrame(() => show(performance.now() - since));
  }
}

/* Covers the page until release(); the first key or press goes only to onPress */
export function guardPage(onPress) {
  const stage = document.createElement('div');
  stage.style.cssText = 'position: fixed; inset: 0; z-index: 8000; touch-action: none';
  let pressed = false;
  function release() {
    window.removeEventListener('keydown', onKey, true);
    stage.remove();
  }
  function onKey(e) {
    if (document.querySelector('dialog[open]')) return;
    /* Browser shortcuts pass through, but count as a press */
    if (!e.ctrlKey && !e.altKey && !e.metaKey && !/^F\d+$/.test(e.key)) e.preventDefault();
    e.stopImmediatePropagation();
    release();
    onPress();
  }
  stage.addEventListener('pointerdown', (e) => {
    if (pressed) return;
    pressed = true;
    try { stage.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
    window.removeEventListener('keydown', onKey, true);
    onPress();
  });
  /* Outlives the press, or its click lands on whatever is underneath */
  for (const type of ['pointerup', 'pointercancel']) stage.addEventListener(type, () => { if (pressed) setTimeout(release, 100); });
  stage.addEventListener('contextmenu', (e) => e.preventDefault());
  window.addEventListener('keydown', onKey, true);
  document.body.append(stage);
  return { release };
}

/* sassyOf: for Shift+click and a held finger */
export function bindCopy(button, placeOf, sassyOf = null) {
  const label = button.ariaLabel;
  let copiedTimer = 0, holdTimer = 0, held = false;
  let near = false, shift = false, startX = 0, startY = 0;

  const ask = () => {
    /* A rebuilt panel takes the button out without a blur */
    if (near && !copiedTimer && button.matches(':hover, :focus-visible')) ui.showTooltip(button, sassyOf && shift ? TEXT.copySassy : TEXT.copy, true);
  };
  const settle = () => {
    clearTimeout(copiedTimer);
    copiedTimer = 0;
    button.ariaLabel = label;
    ui.hideTooltip();
  };
  async function copy(sassy) {
    const link = linkTo(sassy ? sassyOf() : placeOf());
    try {
      await navigator.clipboard.writeText(link);
    } catch {
      settle();
      showNotice(link);
      return;
    }
    ui.showTooltip(button, TEXT.copied, true);
    button.ariaLabel = TEXT.copied;
    clearTimeout(copiedTimer);
    copiedTimer = setTimeout(settle, COPIED_MS);
  }

  button.addEventListener('pointerenter', (e) => {
    if (e.pointerType !== 'mouse') return;
    near = true;
    shift = e.shiftKey;
    ask();
  });
  button.addEventListener('focus', () => {
    if (!button.matches(':focus-visible')) return;
    near = true;
    ask();
  });
  for (const type of ['pointerleave', 'blur']) button.addEventListener(type, () => {
    near = false;
    if (!copiedTimer) ui.hideTooltip();
  });
  /* Some browsers leave shiftKey off a click that comes from Enter */
  button.addEventListener('click', (e) => copy(!!sassyOf && (e.shiftKey || (e.detail === 0 && shift))));
  /* The 3D camera cancels Space on window */
  for (const type of ['keydown', 'keyup']) button.addEventListener(type, (e) => { if (e.key === ' ') e.stopPropagation(); });

  if (!sassyOf) return;
  for (const type of ['keydown', 'keyup']) window.addEventListener(type, (e) => {
    if (e.key !== 'Shift' || e.repeat) return;
    shift = type === 'keydown';
    ask();
  });
  window.addEventListener('blur', () => { shift = false; });

  let finger = null;
  const tracked = (touches) => [...touches].find((t) => t.identifier === finger);
  const letGo = () => {
    clearTimeout(holdTimer);
    if (held) ui.hideTooltip();
    held = false;
  };
  button.addEventListener('touchstart', (e) => {
    if (tracked(e.touches)) return;
    letGo();
    ({ identifier: finger, clientX: startX, clientY: startY } = e.changedTouches[0]);
    holdTimer = setTimeout(() => {
      settle();
      held = true;
      ui.showTooltip(button, TEXT.copySassy, true);
    }, HOLD_MS);
  }, { passive: true });
  button.addEventListener('touchmove', (e) => {
    const touch = tracked(e.changedTouches);
    if (touch && Math.hypot(touch.clientX - startX, touch.clientY - startY) > HOLD_SLOP) letGo();
  }, { passive: true });
  button.addEventListener('touchcancel', (e) => {
    if (!tracked(e.changedTouches)) return;
    finger = null;
    letGo();
  });
  /* Copies here, because browsers allow it only as the finger lifts */
  button.addEventListener('touchend', (e) => {
    if (!tracked(e.changedTouches)) return;
    finger = null;
    clearTimeout(holdTimer);
    if (!held) return;
    held = false;
    /* Or a click follows and copies the plain link */
    if (e.cancelable) e.preventDefault();
    copy(true);
  });
  /* A hold also opens a menu, which flies to the body from the name around the button */
  button.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); });
}

export function bindSpoogle(context) {
  ui = context;
  bindCopy(linkBtn, currentPlace);
  mapFilter.onChange(sync);
  input.addEventListener('input', endSearch);
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || document.querySelector('dialog[open]')) return;
    if (live) clearSearch();
    else sync();
  });
  /* A list open without focus gets no blur to close it */
  document.addEventListener('pointerdown', (e) => {
    if (list.classList.contains('open') && document.activeElement !== input && !e.target.closest('#gx-search, dialog')) ui.closeResults();
  }, true);
}

export function onPlaceChange(fn) { onPlace = fn; }
