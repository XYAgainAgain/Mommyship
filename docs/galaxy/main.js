import * as ui from './galaxy-ui.js';
import { createGalaxyData } from './galaxy-data.js';
import { clock, bindClock, showReadout, readSession, writeSession, mark3DOpen } from './session.js';
import { readAddress, writeAddress, hashFor, bodyPlace, sassyPlace } from './address.js';
import { openSearch, presentSearch, dropSearch, getPlace, onPlaceChange, guardPage } from './spoogle-link.js';
import { editorMode } from './galaxy-editor.js';
import { showLoading, liftLoading, painted } from './loading.js';
import { galaxyFilesChanged, showNotice } from '../javascripts/pwa.js';

const start = window.gxStart;
const params = new URLSearchParams(location.search);
const forceWebGL = params.get('webgl') === '1';
const isBooth = params.has('booth');

const TEXT = {
  opening3d: 'Loading the galaxy engine...',
  failed: 'The 3D view didn\u2019t load, so here\u2019s the 2D map. Pick 3D to try again.',
  lost: 'The graphics card dropped the 3D view, so here\u2019s the 2D map. Pick 3D to load it again.',
  unsaved: 'This browser\u2019s storage is full, so your edits aren\u2019t saved. Export them to keep them.',
  crashed: 'The 3D view closed without warning, so here\u2019s the 2D map.',
  unknown: (id) => 'This map has no place called \u201c' + (id.length > 40 ? id.slice(0, 40).trim() + '\u2026' : id) + '\u201d.'
};

let data = null;
let started = false, leaving = false;
/* A first open leaves the address as the visitor typed it */
let quiet = true;
/* showing is null until a view opens, and while 3D loads */
let want = start.view, showing = null;
let view3d = null, building = null;
/* 3D builds at most once per page, because most of its memory can't be freed. A second build is a reload. */
let spent = false;
let pose3d = null;
/* { search, sassy, since } from a link, until a view is on screen to show it */
let arrival = null;
/* { id, cancel } while a sassy link plays */
let joke = null;

const hasBody = (id) => Object.hasOwn(data.getData().bodies, id ?? '');

function placeNow() {
  if (arrival?.sassy) return sassyPlace(arrival.sassy);
  const id = joke?.id ?? ui.getSelectedId();
  return id ? bodyPlace(id) : getPlace();
}
const keepAddress = (view = showing) => writeAddress(view, placeNow());

const showCoords = document.getElementById('show-coords');
const showFps = document.getElementById('show-fps');

let running = false, last = 0;
let fps = 0, fpsFrames = 0, fpsTime = 0;

function updateReadout() {
  const c = showCoords.checked && ui.get2DCamera();
  showReadout([showFps.checked && 'FPS: ' + fps, c && 'X: ' + c.cx.toFixed(1) + '  Z: ' + c.cz.toFixed(1)]
    .filter(Boolean).join('  \u00b7  '));
}

function mapFrame() {
  if (showing !== '2d') { running = false; return; }
  const now = performance.now();
  const delta = Math.min((now - last) / 1000, 0.1);
  last = now;
  fpsFrames++;
  fpsTime += delta;
  if (fpsTime >= 0.5) {
    fps = Math.round(fpsFrames / fpsTime);
    fpsFrames = 0;
    fpsTime = 0;
    updateReadout();
  }
  if (!clock.paused) clock.time += delta;
  running = ui.frame2d(delta, clock.time, !clock.paused) || !clock.paused;
  if (running) requestAnimationFrame(mapFrame);
  else updateReadout();
}

function wakeMap() {
  if (running || showing !== '2d') return;
  running = true;
  last = performance.now();
  requestAnimationFrame(mapFrame);
}

function saveSession(reloading = false) {
  if (!started || leaving || isBooth) return;
  const camera3d = view3d ? view3d.getPose() : pose3d;
  writeSession({ ...ui.saveState(), camera3d, arriving: !!arrival }, reloading);
}

/* Saves for the next page. False when that would lose edits. */
function handOver() {
  ui.finishEdit();
  if (data.saveFailed()) data.autosave();
  if (data.saveFailed()) {
    showNotice(TEXT.unsaved);
    return false;
  }
  saveSession(true);
  mark3DOpen(false);
  leaving = true;
  window.onbeforeunload = null;
  return true;
}

function reloadInto(view) {
  if (handOver()) {
    keepAddress(view);
    location.reload();
    return;
  }
  want = '2d';
  if (showing !== '2d') show2D();
  keepAddress('2d');
}

function arrive() {
  if (!arrival) return;
  const { search, sassy, since } = arrival;
  arrival = null;
  if (search) presentSearch(since, TEXT.unknown);
  else tellJoke(sassy);
}

async function tellJoke(text) {
  const { bodies } = data.getData(), named = text.toLowerCase();
  const id = hasBody(named) ? named : ui.findBodies(text)[0]?.[0];
  if (!id) {
    showNotice(TEXT.unknown(text));
    return;
  }
  dropSearch();
  if (editorMode) { ui.pickResult(id); return; }

  let play = null, stop = null;
  const go = () => {
    joke = null;
    stop?.();
    ui.pickResult(id);
  };
  /* From the start, so a press during a slow load counts */
  const guard = guardPage(go);
  const mine = joke = { id, cancel() { stop?.(); guard.release(); } };
  ui.deselectBody();
  try { ({ play } = await import('./let-me-spoogle.js')); } catch (e) { console.warn('Let Me Spoogle not loaded:', e); }
  if (joke !== mine) return;
  const end = () => { go(); guard.release(); };
  const onPick = () => {
    mine.id = null;
    guard.release();
    ui.pickResult(id);
  };
  if (!play || document.querySelector('dialog[open]')) { end(); return; }
  stop = play({ id, text: id === named ? bodies[id].name : text, touch: start.touch, closeList: ui.closeResults, onPick, onEnd: end });
}

function show2D() {
  if (showing === '3d') view3d?.sleep();
  mark3DOpen(false);
  showing = '2d';
  ui.showView('2d');
  wakeMap();
  liftLoading();
  arrive();
}

function show3D() {
  /* Before wake(), whose first frame needs the focus placed */
  ui.showView('3d');
  const arriving = document.documentElement.classList.contains('gx-warp');
  const flight = view3d.wake({ selectedId: ui.getSelectedId(), trackedId: ui.getTrackedId(), arriving });
  window.gxArrival = flight;
  showing = '3d';
  liftLoading();
  ui.saveView('3d');
  if (!quiet) keepAddress();
  /* Ready before a press of 2. A phone reloads into 2D instead. */
  if (!start.touch) Promise.resolve(flight?.landed).then(() => setTimeout(ui.makeMap, 1000));
  arrive();
}

function tryShow3D() {
  try { show3D(); } catch (e) {
    console.error('Galaxy 3D view failed:', e);
    drop3D(TEXT.failed);
  }
}

function drop3D(text) {
  const wasWanted = want === '3d', wasBuilt = !!view3d;
  spent = true;
  want = '2d';
  if (view3d) {
    pose3d = view3d.getPose();
    view3d.dispose();
    view3d = null;
  }
  data.attach3D(null);
  document.body.classList.add('map-only');
  /* Or the next visit opens the view that just died */
  if (start.touch) ui.saveView('2d');
  if (!wasWanted) return;
  show2D();
  if (!quiet || wasBuilt) keepAddress();
  showNotice(text);
}

async function build3D(firstLoad) {
  /* A fresh page can't be behind the site; the check after the import covers a release in between */
  if (!firstLoad) {
    await painted();
    if (await galaxyFilesChanged()) return 'stale';
  }
  await data.settled();
  window.gxBoot.stage('Waking up the GPU...');
  const adapter = forceWebGL ? null
    : await (firstLoad && start.adapter || navigator.gpu?.requestAdapter({ featureLevel: 'compatibility' }).catch(() => null));
  if (!adapter && !forceWebGL) return 'no adapter';

  const { createView3D } = await import('./galaxy.js');
  const changed = galaxyFilesChanged();
  let lose, gone = false;
  const lost = new Promise((_, reject) => { lose = reject; });
  lost.catch(() => {});
  const view = await Promise.race([lost, createView3D({
    data, adapter, forceWebGL, pose: pose3d,
    onLost: () => {
      gone = true;
      lose(new Error('GPU device lost'));
      if (view3d) drop3D(TEXT.lost);
    }
  })]);
  if (await changed) { view.dispose(); data.attach3D(null); return 'stale'; }
  if (gone) throw new Error('GPU device lost');
  view3d = view;
  return 'built';
}

async function open3D({ firstLoad = false, asked = true } = {}) {
  want = '3d';
  if (showing === '3d') return;
  if (view3d) { tryShow3D(); return; }
  if (!building && spent) { reloadInto('3d'); return; }
  if (!navigator.gpu && !forceWebGL) { stayIn2D(asked); return; }

  ui.finishEdit();
  saveSession();
  showing = null;
  showLoading(TEXT.opening3d, !firstLoad || start.touch ? close3D : null);
  if (start.touch) mark3DOpen(true);
  if (building) return;

  ui.lockEdits(true);
  let result;
  building = build3D(firstLoad);
  try {
    result = await building;
  } catch (e) {
    console.error('Galaxy 3D view failed:', e);
    result = 'failed';
  }
  building = null;
  ui.lockEdits(false);
  if (leaving) return;

  if (result === 'built') {
    document.body.classList.remove('map-only');
    ui.on3DBuilt();
    if (want === '3d') tryShow3D();
  } else if (result === 'no adapter') {
    if (want === '3d') stayIn2D(asked);
  } else if (result === 'stale') {
    spent = true;
    if (want === '3d') reloadInto('3d');
  } else {
    drop3D(TEXT.failed);
  }
}

/* The saved view stays as it was, since nobody picked 2D here */
function stayIn2D(asked) {
  want = '2d';
  if (showing !== '2d') show2D();
  if (asked) ui.offerSlow3d();
}

function close3D() {
  if (want === '2d' && showing === '2d') return;
  ui.saveView('2d');
  if (start.touch && (building || view3d)) { reloadInto('2d'); return; }
  want = '2d';
  show2D();
  keepAddress();
}

function requestView(view) {
  quiet = false;
  if (view === '3d') open3D();
  else close3D();
}

window.addEventListener('hashchange', (e) => {
  if (!started) return;
  const { view, id, search, sassy } = readAddress(), known = hasBody(id);
  if (!ui.isMuseOn()) {
    joke?.cancel();
    joke = null;
    arrival = search || sassy ? { search, sassy, since: e.timeStamp } : null;
    if (search) {
      ui.finishEdit();
      openSearch(search);
      ui.deselectBody();
      ui.setTracking(false);
    } else dropSearch();
    if (known) {
      ui.selectBody(id);
      /* A view that has yet to open starts on the tracked body */
      if (!showing || (view && view !== want)) ui.setTracking(true, id);
    }
    if (view && view !== want) requestView(view);
    if (leaving) return;
    if (search && showing) ui.resetView();
    if (known && showing) ui.flyToBody(id);
    if (id && !known) showNotice(TEXT.unknown(id));
    if (showing) arrive();
  }
  if (showing) keepAddress();
});

document.addEventListener('visibilitychange', () => {
  const hidden = document.visibilityState === 'hidden';
  if (hidden) saveSession();
  if (start.touch && want === '3d') mark3DOpen(!hidden);
});
/* Back brings a page out of the browser's cache as it was left */
window.addEventListener('pageshow', (e) => { if (e.persisted) leaving = false; });
window.addEventListener('pagehide', () => {
  saveSession();
  mark3DOpen(false);
});

async function init() {
  window.gxBoot.stage(want === '2d' ? 'Unfolding the star map...' : TEXT.opening3d);
  document.body.classList.add('map-only');
  const saved = isBooth ? null : readSession();
  const place = isBooth ? {} : readAddress();
  pose3d = saved?.camera3d ?? null;

  data = await createGalaxyData();
  const targetId = hasBody(place.id) ? place.id : null;
  bindClock(() => {
    view3d?.syncClock();
    wakeMap();
  });
  for (const box of [showCoords, showFps]) box.addEventListener('change', () => { if (showing === '2d') updateReadout(); });

  ui.init(data, {
    onView: requestView,
    onSelect: (id) => {
      if (showing === '3d') view3d.setSelected(id);
      if (started && showing) keepAddress();
    },
    onDeselect: () => {
      if (showing === '3d') view3d.setSelected(null);
      if (started && showing) keepAddress();
    },
    onFlyTo: (id) => view3d.flyTo(id),
    onFocus: (at) => view3d?.setFocus(at),
    onResetView: () => view3d.resetView(),
    onWake2D: wakeMap,
    onSlow3D: (url) => {
      if (!handOver()) return;
      url.hash = hashFor('3d', placeNow());
      location.assign(url);
    }
  }, { saved, targetId, wide: !!(place.search || place.sassy) });
  onPlaceChange(() => { if (started && showing) keepAddress(); });
  if (place.search) openSearch(place.search);
  /* A reload that the page asked for brings the search back without a new entrance */
  const again = saved?.reloading && !saved.arriving;
  if (place.sassy || (place.search && !again)) arrival = { ...place, since: 0 };
  started = true;

  const pressed = start.takeKeys();
  want = pressed ?? want;
  if (pressed) quiet = false;
  if (want === '3d') {
    await open3D({ firstLoad: true, asked: (pressed ?? start.asked) === '3d' });
  } else {
    show2D();
    /* A sassy link that names no view says nothing about the visitor's usual one */
    if (pressed || (!saved && (start.asked || !place.sassy))) ui.saveView('2d');
    if (!quiet) keepAddress();
  }
  const recovered = start.crashed && showing === '2d';
  if (place.id && !targetId) showNotice(TEXT.unknown(place.id));
  else if (recovered) showNotice(TEXT.crashed);
  if (recovered) keepAddress('2d');
}

init().catch((err) => {
  console.error('Galaxy init failed:', err);
  window.gxBoot.fail(err);
});
