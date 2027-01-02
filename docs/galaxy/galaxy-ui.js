import { createMap2D, openingCamera } from './map2d.js';
import { keepAwake, getOpenPage, setOpenPage, getGalaxyOfflineStatus, downloadGalaxy } from '../javascripts/pwa.js';
import { bodyPlace, sassyPlace } from './address.js';
import { typeName } from './body-types.js';
import { bindSpoogle, bindCopy, endSearch, saveSearch, restoreSearch, recheckSearch } from './spoogle-link.js';
import {
  lsGet, lsSet, bindEditor, setEditorSystems, editorMode, editorSystems,
  buildEditorPanel, buildEditorEmpty, wireEditorEvents, editorUndo, editorRedo,
  toggleEditorMode, resetEditorPopups, escapeColorPicker, wireExportNav,
  finishEdit, lockEdits, saveEdits, restoreEdits, revertEdits
} from './galaxy-editor.js';
import {
  bindNavicomputer, buildSystemTree, renderTreeHTML, updateNavicomputer, naviPush, naviStep,
  naviHistory, IS_MAC, hideNaviIndex, saveNavi, restoreNavi
} from './navicomputer.js';
import { escapeHtml } from './escape-html.js';
import * as mapFilter from './map-filter.js';
import * as filterPanel from './filter-panel.js';
import { bindSheet, showPlace, closeSheet, placeFocus } from './panel-sheet.js';
import {
  NICE_KG, KG_PER_LB, escapeSpeed, density, habitableZone, myWeight,
  fmtGravity, fmtSpeed, fmtPressure, fmtDensity, fmtWeight, fmtBrightness, fmtAU,
  AU_KM, zoneVerdict, lapSeconds, hillKm, stripRange, placeLabels, fmtDistance, fmtDays, fmtReach
} from './body-physics.js';
import { realOrbitKm, generateOrbitalDefaults } from './orbital.js';
import { surfaceColor } from './planet-params.js';

let galaxyData = null;
let selectedId = null;
let callbacks = {};
let trackedId = null;

let map2dView = null;

const map2d = document.getElementById('map-2d');

map2d.addEventListener('contextmenu', (e) => e.preventDefault());

const TOXIC_SVG = '<svg class="gx-p-toxic" viewBox="0 0 988.6 988.6" xmlns="http://www.w3.org/2000/svg">' +
  '<path d="M556.8,602.8c-3.8-6.6-12-9.3-19-6.3c-13.3,5.8-28,8.9-43.4,8.9s-29.9-3.2-43.2-8.9c-7-3-15.2-.4-19,6.3l-106,184.7c-4.3,7.4-1.5,16.9,6.1,20.8c25.7,13.2,85.3,38.9,161.2,39.3h1.8c75.3-.4,135.3-26.1,161.2-39.3c7.6-3.9,10.5-13.4,6.2-20.8z"/>' +
  '<path d="M385.5,483.8c3.6-30.6,19.7-57.8,43-75.5c6.1-4.6,7.8-13,3.9-19.5L325,205c-4.3-7.4-14-9.7-21.1-5c-24.3,15.8-76.4,55-114.2,120.2l-.8,1.4c-37.3,65.9-44.8,130.7-46.1,159.6c-.4,8.6,6.4,15.7,15,15.7h213c7.3.1,13.7-5.6,14.6-13.1z"/>' +
  '<path d="M799.8,321.6c-.1-.2-.3-.5-.4-.7l-.4-.7c-37.8-65.2-89.9-105-114.2-120.8c-7.2-4.7-16.8-2.4-21.1,5L556.2,388.8c-3.8,6.6-2.1,14.9,3.9,19.5c23.3,17.7,39.4,44.9,43,75.5c.9,7.5,7.3,13.2,14.9,13.2h213c8.6,0,15.4-7.1,15-15.7c-1.4-28.9-8.8-93.7-46.2-159.7z"/>' +
  '<circle cx="494.3" cy="496" r="73.5"/>' +
  '<path d="M843.8,144.8C753.5,54.5,633.2,0,494.3,0S235.1,54.5,144.8,144.8C54.5,235.1,0,355.4,0,494.3s54.5,259.2,144.8,349.5S355.4,988.6,494.3,988.6s259.2-54.5,349.5-144.8c90.3-90.3,144.8-210.6,144.8-349.5S934.1,235.1,843.8,144.8zM862.3,649.7c-20.1,47.5-48.9,90.2-85.6,126.9s-79.4,65.5-126.9,85.6C600.6,883,548.3,893.6,494.4,893.6s-106.2-10.6-155.4-31.4c-47.5-20.1-90.2-48.9-126.9-85.6c-36.7-36.7-65.5-79.4-85.6-126.9C105.6,600.5,95,548.2,95,494.3s10.6-106.2,31.4-155.4c20.1-47.5,48.9-90.2,85.6-126.9s79.4-65.5,126.9-85.6C388.2,105.6,440.5,95,494.4,95s106.2,10.6,155.4,31.4c47.5,20.1,90.2,48.9,126.9,85.6c36.7,36.7,65.5,79.4,85.6,126.9c20.8,49.2,31.4,101.5,31.4,155.4S883.1,600.5,862.3,649.7z"/>' +
  '</svg>';

/* Getters, because both modules bind before init() */
const uiCtx = {
  get galaxyData() { return galaxyData; },
  get selectedId() { return selectedId; },
  get systems() { return editorSystems; },
  selectBody, deselectBody, flyToBody, updatePanelHeader, updateControlsVisibility
};
bindEditor(uiCtx);
bindNavicomputer(uiCtx);

const TYPE_COLORS = {
  star: 'var(--gx-warning)', planet: '#6688cc', moon: '#888899',
  station: 'var(--gx-success)', belt: '#aa8866', megastructure: 'var(--gx-accent)',
  anomaly: 'var(--gx-accent)', nebula: '#aa66cc'
};

const copyBtn = document.getElementById('panel-link');

let tooltipEl = null;
let tooltipTimer = 0;
function showTooltip(el, text, centered = false) {
  if (!tooltipEl) {
    tooltipEl = document.createElement('div');
    tooltipEl.className = 'gx-ed-tooltip';
    document.body.appendChild(tooltipEl);
  }
  tooltipEl.textContent = text;
  const rect = el.getBoundingClientRect(), { offsetWidth } = tooltipEl;
  const left = centered ? rect.left + (rect.width - offsetWidth) / 2 : rect.left;
  tooltipEl.style.left = Math.max(8, Math.min(left, innerWidth - offsetWidth - 8)) + 'px';
  const fits = rect.top > tooltipEl.offsetHeight + 8;
  tooltipEl.style.top = (fits ? rect.top - 6 : rect.bottom + 6) + 'px';
  tooltipEl.style.transform = fits ? 'translateY(-100%)' : '';
  tooltipEl.classList.add('visible');
}

function hideTooltip() {
  clearTimeout(tooltipTimer);
  tooltipEl?.classList.remove('visible');
}

function wireTooltips() {
  document.querySelectorAll('[data-tooltip]').forEach(el => {
    el.addEventListener('pointerenter', () => {
      clearTimeout(tooltipTimer);
      tooltipTimer = setTimeout(() => showTooltip(el, el.dataset.tooltip), 1250);
    });
    el.addEventListener('pointerleave', hideTooltip);
  });
}

const CUCKNOMINOS = [
  [[0, 0], [1, 0], [2, 0], [3, 0]], [[1, 0], [0, 1], [1, 1], [2, 1]], [[2, 0], [0, 1], [1, 1], [2, 1]],
  [[0, 0], [0, 1], [1, 1], [2, 1]], [[0, 0], [1, 0], [1, 1], [2, 1]], [[1, 0], [2, 0], [0, 1], [1, 1]],
  [[0, 0], [1, 0], [0, 1], [1, 1]],
];

function recTermLink() {
  const cells = CUCKNOMINOS[Math.floor(Math.random() * CUCKNOMINOS.length)];
  const ox = (4 - Math.max(...cells.map(([x]) => x)) - 1) / 2;
  const oy = (4 - Math.max(...cells.map(([, y]) => y)) - 1) / 2;
  const blocks = cells.map(([x, y]) => '<rect x="' + (x + ox + 0.06) + '" y="' + (y + oy + 0.06) + '" width="0.88" height="0.88"/>' +
    '<rect class="gx-recterm-core" x="' + (x + ox + 0.3) + '" y="' + (y + oy + 0.3) + '" width="0.4" height="0.4"/>').join('');
  return '<a class="gx-recterm" href="/cuckblox/" target="_blank" rel="noopener" aria-label="Open the C.U.C.K. recreation terminal">' +
    '<span class="gx-recterm-label" aria-hidden="true">REC<br>TERM</span>' +
    '<span class="gx-recterm-btn"><svg viewBox="0 0 4 4" aria-hidden="true">' + blocks + '</svg></span></a>';
}

function updatePanelHeader(body) {
  const typeEl = document.getElementById('panel-type');
  typeEl.style.color = TYPE_COLORS[body.type] || 'var(--gx-text-dim)';
  let typeText = escapeHtml(body.type.toUpperCase());
  if (body.spectralClass) {
    const mk = body.spectralClass.toUpperCase();
    const desc = typeName(body);
    const mkTip = 'Morgan-Keenan Classification: Letter = temp class, Number = subclass, Roman = luminosity';
    typeText += ' / <span data-tooltip="' + mkTip + '">' + escapeHtml(mk) + (desc ? ' (' + escapeHtml(desc.toUpperCase()) + ')' : '') + '</span>';
  } else if (body.subtype) {
    typeText += ' / ' + escapeHtml(body.subtype.replaceAll('-', ' ').toUpperCase());
  }
  typeEl.innerHTML = typeText + (body.stats?.toxic ? ' ' + TOXIC_SVG : '');

  const nameEl = document.getElementById('panel-name');
  const lastWord = body.name.lastIndexOf(' ') + 1;
  nameEl.innerHTML = '<span>' + escapeHtml(body.name.slice(0, lastWord)) +
    '<span class="gx-name-end">' + escapeHtml(body.name.slice(lastWord)) + '</span></span>';
  nameEl.querySelector('.gx-name-end').append(copyBtn);
  if (body.colonizedCode != null) {
    nameEl.insertAdjacentHTML('beforeend', ' <span class="gx-colony-badge" title="Colonization order: System ' +
      escapeHtml(body.colonizedCode) + '"><svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">' +
      '<polygon points="12,1 15.6,10.4 22,18.2 12,16.7 2,18.2 8.4,10.4" fill="#f0a030"/>' +
      '</svg><span class="gx-colony-num">' + escapeHtml(body.colonizedCode) + '</span></span>');
  }
  if (body.factionId === 'cuck' && body.type === 'station') nameEl.insertAdjacentHTML('beforeend', recTermLink());
  nameEl.style.cursor = 'context-menu';

  const subEl = document.getElementById('panel-subtitle');
  subEl.textContent = body.subtitle || '';
  setPanelPortrait(body.visual?.portrait);
}

function setPanelPortrait(src) {
  const el = document.getElementById('panel-portrait');
  let url = '';
  try { if (src) url = new URL(src, import.meta.url).href; } catch { /* bad path */ }
  el.hidden = !url;
  el.style.backgroundImage = url ? 'url("' + url + '")' : '';
}

const PHYS_TEXT = {
  noPressure: 'Vacuum',
  offChart: 'Off the chart',
  noSurface: 'No Surface',
  malton: 'malton units',
  days: 'days',
  zone: {
    in: ['Within Habitable Zone!'],
    hotEdge: ['Within Habitable Zone!', 'hot edge'],
    coldEdge: ['Within Habitable Zone!', 'cold edge'],
    hot: ['Too Hot'],
    cold: ['Too Cold'],
  },
  key: [['in', 'Habitable'], ['maybe', 'Maybe'], ['hot', 'Too hot'], ['cold', 'Too cold']],
};
const WEDIT_KEY = 'gx-weight-edit';
let weditState = false;
try { weditState = sessionStorage.getItem(WEDIT_KEY) === '1'; } catch { /* memory only */ }
const weditOpen = {
  get() { return weditState; },
  set(open) {
    weditState = open;
    try { sessionStorage.setItem(WEDIT_KEY, open ? '1' : '0'); } catch { /* memory only */ }
  }
};

/* value must be escaped HTML */
function metaItem(label, value, cls = '') {
  if (value == null) return '';
  return '<div class="gx-p-meta-item"><label>' + label + '</label><div class="value' + (cls ? ' ' + cls : '') + '">' + value + '</div></div>';
}

const escOrNull = (s) => s == null ? null : escapeHtml(s);
const cubeGravity = (ng) => {
  const face = fmtGravity(ng.faceCenter), corner = fmtGravity(ng.corner);
  return face && corner ? escapeHtml(face + ' face, ' + corner + ' corner') : null;
};

function weightFieldValue() {
  const { kg, unit } = myWeight.get();
  return String(Math.round((unit === 'lb' ? kg / KG_PER_LB : kg) * 10) / 10);
}

function buildOrbitItems(body, id) {
  const host = galaxyData.bodies[body.parentId];
  const km = realOrbitKm(body, host);
  if (km == null) return '';
  /* Not the drawn eccentricity, which is capped to fit the map */
  const e = body.orbital.e ?? generateOrbitalDefaults(id, body.type === 'moon' ? 2 : 1).e;
  return metaItem('Year Length', escapeHtml(fmtDays(lapSeconds(km, body, host) / 86400) + ' ' + PHYS_TEXT.malton) +
      ' <span class="gx-p-censor" tabindex="0">' + PHYS_TEXT.days + '</span>') +
    metaItem('Moon Range', escOrNull(fmtReach(hillKm(km, e, body, host))));
}

function buildPhysicsItems(body, id) {
  let html = '';
  const g = body.surfaceGravity;
  const ng = body.shape === 'cube' ? body.naturalGravity : null;
  if (g != null) {
    if (body.type === 'station') {
      html += metaItem('Deck Gravity', escOrNull(fmtGravity(g)));
      if (ng) html += metaItem('Natural Gravity', cubeGravity(ng));
    } else {
      html += metaItem('Surface Gravity', (ng && cubeGravity(ng)) || escOrNull(fmtGravity(g)));
    }
  }
  const esc = escapeSpeed(body);
  if (esc != null) html += metaItem('Escape Speed', escOrNull(fmtSpeed(esc)));
  if (body.surfacePressure != null) {
    html += metaItem('Surface Pressure', escapeHtml(fmtPressure(body.surfacePressure) ?? PHYS_TEXT.noPressure));
  } else if (body.type === 'planet' || body.type === 'moon') {
    html += metaItem('Surface Pressure', PHYS_TEXT.noSurface, 'gx-p-muted');
  }
  const rho = density(body);
  if (rho != null) html += metaItem('Density', escOrNull(fmtDensity(rho)));
  return html + buildOrbitItems(body, id);
}

function buildWeight(body) {
  let html = '';
  const km = realOrbitKm(body, galaxyData.bodies[body.parentId]);
  const distance = km == null ? '' : metaItem('Distance', escapeHtml(fmtDistance(km, body.type === 'planet')));
  const g = body.surfaceGravity;
  const weightText = g != null ? fmtWeight(g, myWeight.get().kg) : null;
  if (weightText != null) {
    const open = weditOpen.get();
    const { unit } = myWeight.get();
    html += '<div class="gx-p-meta-item gx-p-weight"><div class="gx-p-wrow">' + distance +
      '<div><span class="gx-p-wlabel">Your Weight Here' +
      '<button type="button" class="gx-p-mine" aria-expanded="' + open + '" aria-controls="gx-wedit" aria-label="Use my weight" title="Use my weight"><span aria-hidden="true">✎</span></button></span>' +
      '<div class="value" data-gx-weight="' + escapeHtml(String(g)) + '">' + escapeHtml(weightText) + '</div></div></div>' +
      '<div class="gx-p-wedit" id="gx-wedit"' + (open ? '' : ' hidden') + '>' +
      '<label for="gx-wedit-in">My Weight IRL</label>' +
      '<input id="gx-wedit-in" type="text" inputmode="decimal" size="4" maxlength="6" autocomplete="off" value="' +
      weightFieldValue() + '" aria-describedby="gx-wedit-note">' +
      '<div class="gx-p-seg" role="group" aria-label="Unit">' +
      '<button type="button" data-unit="kg" aria-pressed="' + (unit !== 'lb') + '">kg</button>' +
      '<button type="button" data-unit="lb" aria-pressed="' + (unit === 'lb') + '">lb</button></div>' +
      '<button type="button" class="gx-p-reset" title="Back to ' + NICE_KG + ' kg">Reset</button>' +
      '<div class="gx-p-wnote" id="gx-wedit-note">Temporary. Private. Valid. ♥</div></div></div>';
  }
  return html || distance;
}

/* null without a star; a planet's moon takes the planet's distance */
function sunOf(id) {
  const { bodies } = galaxyData;
  const body = bodies[id];
  if (body.type !== 'planet' && body.type !== 'moon') return null;
  const worldId = body.type === 'moon' && bodies[body.parentId]?.type === 'planet' ? body.parentId : id;
  const starId = bodies[worldId].parentId;
  if (bodies[starId]?.type !== 'star') return null;
  const km = realOrbitKm(bodies[worldId], bodies[starId]);
  return km == null ? null : { worldId, starId, au: km / AU_KM };
}

/* SVG units */
const STRIP = { w: 336, x0: 22, x1: 330, y: 34, top: 18, h: 32 };
let stripText = null;

function labelWidth(text) {
  if (!stripText) {
    stripText = document.createElement('canvas').getContext('2d');
    stripText.font = '600 8.5pt ' + getComputedStyle(document.documentElement).getPropertyValue('--gx-font');
  }
  return stripText.measureText(text).width;
}

/* "Wodden IX" → "IX" */
function worldLabel(name, starName) {
  const rest = name.startsWith(starName + ' ') ? name.slice(starName.length + 1) : '';
  return /^[IVX]+$/.test(rest) ? rest : name;
}

function buildStrip(starId, ringId = null) {
  const { bodies } = galaxyData;
  const star = bodies[starId];
  const worlds = [];
  for (const [id, body] of Object.entries(bodies)) {
    const km = body.parentId === starId ? realOrbitKm(body, star) : null;
    if (km != null) worlds.push({ id, body, km, au: km / AU_KM });
  }
  if (!worlds.length) return '';
  worlds.sort((a, b) => a.au - b.au);

  const hz = habitableZone(star);
  const [lo, hi] = stripRange(worlds.map(w => w.au), hz);
  const { w: width, x0, x1, y, top, h } = STRIP;
  const xOf = (au) => x0 + (x1 - x0) * Math.log(au / lo) / Math.log(hi / lo);
  const band = (cls, from, to) => '<rect class="gx-strip-' + cls + '" x="' + from.toFixed(1) + '" y="' + top +
    '" width="' + (to - from).toFixed(1) + '" height="' + h + '"/>';

  let html = '<defs>' +
    '<radialGradient id="gx-strip-sun" gradientUnits="userSpaceOnUse" cx="6" cy="' + STRIP.y + '" r="24"><stop offset="0"/><stop offset="0.35"/><stop offset="1" stop-opacity="0"/></radialGradient>' +
    '<linearGradient id="gx-strip-heat"><stop offset="0" stop-opacity="0.22"/><stop offset="1" stop-opacity="0"/></linearGradient>' +
    '<linearGradient id="gx-strip-chill"><stop offset="0" stop-opacity="0"/><stop offset="1" stop-opacity="0.18"/></linearGradient>' +
    '<filter id="gx-strip-blur" x="-1" y="-1" width="3" height="3"><feGaussianBlur stdDeviation="2.2"/></filter></defs>';
  if (hz) {
    const [oi, oo] = hz.optimistic.map(xOf), [ci, co] = hz.conservative.map(xOf);
    html += band('hot', x0, oi) + band('cold', oo, x1) + band('maybe', oi, oo) + band('in', ci, co);
  }
  html += '<path class="gx-strip-line" d="M' + x0 + ' ' + y + 'H' + x1 + '"/>';

  const ticks = [];
  for (let p = Math.ceil(Math.log10(lo)); 10 ** p < hi; p++) ticks.push(p);
  const unitTick = ticks.includes(0) ? 0 : ticks[0];
  for (const p of ticks) {
    const x = xOf(10 ** p).toFixed(1);
    html += '<path class="gx-strip-mark" d="M' + x + ' ' + (top + h) + 'v4"/><text class="gx-strip-tick" x="' + x + '" y="65">' +
      (10 ** p).toFixed(Math.max(0, -p)) + (p === unitTick ? ' AU' : '') + '</text>';
  }
  html += '<rect x="0" y="10" width="30" height="48" fill="url(#gx-strip-sun)"/><circle class="gx-strip-star" cx="6" cy="' + y + '" r="7"/>';

  for (const w of worlds) {
    /* Worlds on one orbit stand side by side */
    const shared = worlds.filter(o => o.au === w.au);
    w.x = xOf(w.au) + (shared.indexOf(w) - (shared.length - 1) / 2) * 15;
    w.text = worldLabel(w.body.name, star.name);
    w.w = labelWidth(w.text);
  }
  if (!ringId) {
    placeLabels(worlds, width, 6).forEach(({ x, side }, i) => { worlds[i].labelX = x; worlds[i].labelY = side ? 76 : 13; });
  }
  for (const w of worlds) {
    const x = w.x.toFixed(1);
    const r = Math.min(8.5, Math.max(2.2, 4.35 * w.body.mass ** 0.16));
    const at = '" cx="' + x + '" cy="' + y + '" r="';
    const verdict = zoneVerdict(w.au, hz);
    let leader = '';
    if (!ringId && Math.abs(w.labelX - w.x) > w.w / 2) {
      const above = w.labelY < y;
      const endX = w.labelX - Math.sign(w.labelX - w.x) * w.w / 2;
      leader = '<path class="gx-strip-line" d="M' + x + ' ' + (above ? y - r : y + r).toFixed(1) + 'L' + endX.toFixed(1) + ' ' + (above ? 15 : 67) + '"/>';
    }
    html += '<g class="gx-strip-world' + (ringId && ringId !== w.id ? ' dim' : '') + '" data-id="' + escapeHtml(w.id) +
      '" style="--world:' + escapeHtml(surfaceColor(w.id, bodies)) + '"><title>' + escapeHtml(w.body.name + ', ' + fmtDistance(w.km, true)) + '</title>' +
      '<circle class="gx-strip-hit' + at + '9"/>' + leader +
      (verdict && verdict !== 'hot' && verdict !== 'cold' ? '<circle class="gx-strip-glow' + at + (r * 1.7).toFixed(1) + '"/>' : '') +
      (ringId === w.id ? '<circle class="gx-strip-ring' + at + (r + 4).toFixed(1) + '"/>' : '') +
      '<circle class="gx-strip-dot' + at + r.toFixed(1) + '"/>' +
      (ringId ? '' : '<text x="' + w.labelX.toFixed(1) + '" y="' + w.labelY + '">' + escapeHtml(w.text) + '</text>') + '</g>';
  }

  const label = star.name + ' system' + (hz ? ', habitable zone ' + fmtAU(hz.conservative) : '') + ': ' +
    worlds.map(w => w.body.name + ' ' + fmtDistance(w.km, true)).join(', ');
  const color = star.visual?.color || star.visual?.spectralColor || '#ffffff';
  return '<svg class="gx-strip" viewBox="0 0 ' + width + (ringId ? ' 68' : ' 78') + '" role="img" aria-label="' + escapeHtml(label) +
    '" style="--sun:' + escapeHtml(color) + '">' + html + '</svg>' +
    (hz && !ringId ? '<div class="gx-strip-key">' + PHYS_TEXT.key.map(([k, text]) =>
      '<span><i class="gx-strip-' + k + '"></i>' + text + '</span>').join('') + '</div>' : '');
}

function buildWorldStarlight(body, sun) {
  const verdict = zoneVerdict(sun.au, habitableZone(galaxyData.bodies[sun.starId]));
  const [text, note] = verdict ? PHYS_TEXT.zone[verdict] : [PHYS_TEXT.offChart];
  return '<div class="gx-p-section"><div class="gx-p-lit"><div class="gx-p-label">Starlight</div><div class="gx-p-zone gx-p-zone-' + (verdict ?? 'off') + '">' +
    text + (note ? ' <small>· ' + note + '</small>' : '') + '</div></div>' +
    buildStrip(sun.starId, sun.worldId) + buildWeight(body) + '</div>';
}

function buildStarlight(body, id) {
  if (body.type !== 'star') return '';
  let html = '<div class="gx-p-section"><div class="gx-p-label">Starlight</div><div class="gx-p-meta">';
  html += metaItem('Brightness', escOrNull(fmtBrightness(body.luminosity)), 'gx-p-warning');
  const hz = habitableZone(body);
  const hzText = hz && fmtAU(hz.conservative);
  if (hzText) {
    const optimistic = fmtAU(hz.optimistic);
    html += '<div class="gx-p-meta-item"' + (optimistic ? ' title="Optimistic: ' + escapeHtml(optimistic) + '"' : '') +
      '><label>Habitable Zone</label><div class="value gx-p-ok">' + escapeHtml(hzText) + '</div></div>';
  } else {
    html += metaItem('Habitable Zone', PHYS_TEXT.offChart, 'gx-p-muted');
  }
  return html + '</div>' + buildStrip(id) + '</div>';
}

/* Not a panel rebuild, which drops the field's focus and caret */
myWeight.onChange(() => {
  const { kg } = myWeight.get();
  document.querySelectorAll('#panel-body [data-gx-weight]').forEach(el => {
    el.textContent = fmtWeight(Number(el.dataset.gxWeight), kg) ?? el.textContent;
  });
});

function wireWeightEditor(panelBody) {
  const pencil = panelBody.querySelector('.gx-p-mine');
  if (!pencil) return;
  const editor = panelBody.querySelector('#gx-wedit');
  const input = editor.querySelector('input');
  const segs = editor.querySelectorAll('.gx-p-seg button');
  const syncSeg = () => {
    const { unit } = myWeight.get();
    segs.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.unit === unit)));
  };
  const parse = () => {
    const s = input.value.trim().replace(',', '.');
    return s === '' ? NaN : Number(s);
  };

  pencil.addEventListener('click', () => {
    const open = editor.hidden;
    editor.hidden = !open;
    pencil.setAttribute('aria-expanded', String(open));
    weditOpen.set(open);
    if (open) input.focus();
  });
  input.addEventListener('input', () => {
    const ok = myWeight.set(parse(), myWeight.get().unit);
    if (ok) input.removeAttribute('aria-invalid'); else input.setAttribute('aria-invalid', 'true');
  });
  segs.forEach(b => b.addEventListener('click', () => {
    const { kg, unit } = myWeight.get();
    const to = b.dataset.unit;
    if (to === unit) return;
    const inUnit = (fromKg) => (to === 'lb' ? fromKg / KG_PER_LB : fromKg);
    /* Not the field's value: it's rounded, so toggling it drifts */
    if (!myWeight.set(inUnit(kg), to)) return;
    input.value = String(Math.round(inUnit(myWeight.get().kg) * 10) / 10);
    input.removeAttribute('aria-invalid');
    syncSeg();
  }));
  editor.querySelector('.gx-p-reset').addEventListener('click', () => {
    myWeight.reset();
    input.value = weightFieldValue();
    input.removeAttribute('aria-invalid');
    syncSeg();
  });
}

function buildViewPanel(body, id) {
  const faction = body.factionId ? galaxyData.factions[body.factionId] : null;
  let html = '';

  html += '<div class="gx-p-section"><div class="gx-p-meta">';
  html += '<div class="gx-p-meta-item" data-tooltip="Political/corporate allegiance; sets default distant color"><label>Faction</label><div class="value">';
  if (faction) {
    html += '<span class="gx-p-faction-dot" style="background:' + escapeHtml(faction.color) + '"></span>' + escapeHtml(faction.name);
  } else {
    html += '<span class="gx-p-muted">None</span>';
  }
  html += '</div></div>';

  if (body.position) {
    html += '<div class="gx-p-meta-item"><label>Position</label><div class="value gx-p-mono">' +
      Math.round(body.position.x) + ', ' + Math.round(body.position.y) + ', ' + Math.round(body.position.z) + '</div></div>';
  } else if (body.parentId) {
    const parent = galaxyData.bodies[body.parentId];
    html += '<div class="gx-p-meta-item"><label>Orbits</label><div class="value gx-p-accent">' +
      escapeHtml(parent ? parent.name : body.parentId) + '</div></div>';
  }
  if (body.spectralClass) {
    html += '<div class="gx-p-meta-item" data-tooltip="Morgan-Keenan (MK) classification: Letter = temperature class (Y coldest → O hottest), Number = subclass (0 hottest → 9 coolest), Roman Numeral = luminosity (I supergiant → V main sequence)"><label>Spectral Class</label><div class="value gx-p-warning">' + escapeHtml(body.spectralClass) + '</div></div>';
  }
  if (body.visual && body.visual.color) {
    html += '<div class="gx-p-meta-item"><label>Color</label><div class="value"><span class="gx-p-swatch" style="background:' +
      escapeHtml(body.visual.color) + '"></span><span class="gx-p-mono">' + escapeHtml(body.visual.color) + '</span></div></div>';
  }

  if (body.stats) {
    if (body.stats.class) {
      html += '<div class="gx-p-meta-item" data-tooltip="Safety/vibe rating; no visuals, but stations inherit as subtitle"><label>Class</label><div class="value gx-p-warning">' + escapeHtml(body.stats.class) + '</div></div>';
    }
    if (body.stats.population != null) {
      const { population } = body.stats;
      const count = (population < 1000 ? '' : '~') + escapeHtml(population.toLocaleString());
      html += body.tags?.includes('destroyed') ? metaItem('Population', 'Formerly <span class="gx-p-mono">' + count + '</span>')
        : metaItem('Population', count, 'gx-p-mono');
    }
  }
  html += buildPhysicsItems(body, id);
  const sun = sunOf(id);
  if (!sun) html += buildWeight(body);

  html += '</div></div>';
  html += sun ? buildWorldStarlight(body, sun) : buildStarlight(body, id);

  if (body.description) {
    html += '<div class="gx-p-section"><div class="gx-p-label">Description</div>';
    html += '<div class="gx-p-text">' + escapeHtml(body.description) + '</div></div>';
  }
  if (body.notes) {
    html += '<div class="gx-p-section"><div class="gx-p-label">Notes</div>';
    html += '<div class="gx-p-text">' + escapeHtml(body.notes) + '</div></div>';
  }

  const tree = buildSystemTree(id);
  if (tree) {
    html += '<div class="gx-p-section"><div class="gx-p-label" style="color:#fff">NAVICOMPUTER</div>';
    html += '<div class="gx-nav-tree">' + renderTreeHTML(tree, 'hover') + '</div>';
    html += '</div>';
  }

  const lanes = Object.entries(galaxyData.hyperlanes)
    .filter(([, h]) => h.fromId === id || h.toId === id);
  if (lanes.length) {
    html += '<div class="gx-p-section"><div class="gx-p-label">Hyperlanes (' + lanes.length + ')</div><div>';
    lanes.forEach(([, h]) => {
      const otherId = h.fromId === id ? h.toId : h.fromId;
      const other = galaxyData.bodies[otherId];
      html += '<span class="gx-p-lane" data-id="' + escapeHtml(otherId) + '">' + escapeHtml(other ? other.name : otherId) + '</span>';
    });
    html += '</div></div>';
  }

  if (body.tags?.length) {
    html += '<div class="gx-p-section"><div class="gx-p-label">Tags</div><div>';
    body.tags.forEach(t => { html += '<span class="gx-p-tag">' + escapeHtml(t) + '</span>'; });
    html += '</div></div>';
  }

  if (body.hasFuddruckers) {
    html += '<div class="gx-p-section"><div class="gx-p-fuddruckers">' +
      '<input type="checkbox" checked disabled><label>Has Fuddruckers</label></div></div>';
  }

  return html;
}

function selectBody(id) {
  if (!galaxyData || !galaxyData.bodies[id]) return;
  const isNew = id !== selectedId;
  if (isNew) hideNaviIndex();
  selectedId = id;
  mapFilter.setSelected(id);
  naviPush(id);
  const body = galaxyData.bodies[id];
  const panel = document.getElementById('context-panel');
  panel.classList.add('open');
  panel.classList.toggle('gx-editor-active', editorMode);
  resetEditorPopups();

  map2dView?.setSelected(id);

  updatePanelHeader(body);
  document.getElementById('panel-name').oncontextmenu = (e) => { e.preventDefault(); flyToBody(id); };

  const html = editorMode ? buildEditorPanel(body, id) : buildViewPanel(body, id);
  document.getElementById('panel-body').innerHTML = html;

  if (editorMode) {
    document.querySelectorAll('.gx-ed-details[data-sec]').forEach(det => {
      det.addEventListener('toggle', () => {
        sessionStorage.setItem('gx-ed-' + det.dataset.sec, det.open ? '1' : '0');
      });
    });
    wireEditorEvents(id);
  } else {
    /* Scoped, because the Navicomputer wires items with the same classes */
    const panelBody = document.getElementById('panel-body');
    wireWeightEditor(panelBody);
    panelBody.querySelectorAll('.gx-nav-item[data-id], .gx-p-lane[data-id], .gx-strip-world[data-id]').forEach(el => {
      el.addEventListener('click', () => selectBody(el.dataset.id));
      el.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        selectBody(el.dataset.id);
        flyToBody(el.dataset.id);
      });
    });
    panelBody.querySelectorAll('.gx-nav-item[data-id]').forEach(el => {
      let collapseTimer = 0;
      const sibling = el.nextElementSibling;
      if (!sibling?.classList.contains('gx-nav-children')) return;
      const isAncestry = sibling.querySelector('.gx-nav-selected, .gx-nav-ancestor');
      el.addEventListener('mouseenter', () => { clearTimeout(collapseTimer); sibling.classList.add('open'); });
      el.addEventListener('mouseleave', () => {
        if (isAncestry) return;
        collapseTimer = setTimeout(() => sibling.classList.remove('open'), 500);
      });
      sibling.addEventListener('mouseenter', () => clearTimeout(collapseTimer));
      sibling.addEventListener('mouseleave', () => {
        if (isAncestry) return;
        collapseTimer = setTimeout(() => sibling.classList.remove('open'), 500);
      });
    });
  }
  updateNavicomputer(id);
  showPlace(isNew);
  wireTooltips();

  if (callbacks.onSelect) callbacks.onSelect(id, body);
}

function deselectBody() {
  selectedId = null;
  mapFilter.setSelected(null);
  const panel = document.getElementById('context-panel');
  panel.classList.remove('open');
  panel.classList.remove('gx-editor-active');
  document.getElementById('panel-subtitle').textContent = '';
  setPanelPortrait(null);
  closeSheet();
  map2dView?.setSelected(null);

  updateNavicomputer(null);

  if (editorMode) {
    panel.classList.add('open');
    panel.classList.add('gx-editor-active');
    document.getElementById('panel-type').textContent = '';
    document.getElementById('panel-name').textContent = 'The Known Galaxy';
    document.getElementById('panel-subtitle').textContent = '';
    document.getElementById('panel-body').innerHTML = buildEditorEmpty();
    document.getElementById('ed-revert')?.addEventListener('click', revertEdits);
  }

  if (callbacks.onDeselect) callbacks.onDeselect();
}

function flyToBody(id) {
  if (viewMode === '2d') {
    map2dView?.flyTo(id);
  } else if (callbacks.onFlyTo) {
    callbacks.onFlyTo(id);
  }
}

const searchInput = document.getElementById('search-input');
const searchResults = document.getElementById('search-results');

let blurTimer = 0;

function closeResults() {
  clearTimeout(blurTimer);
  searchResults.classList.remove('open');
  searchResults.innerHTML = '';
  searchResults.parentElement.classList.remove('gx-timed');
  clearHighlight();
}

/* [id, body] pairs, best first; a blank search finds what the filter shows */
function findBodies(text) {
  const test = mapFilter.searchFor(text), all = Object.entries(galaxyData.bodies);
  if (!test) return all.filter(([, b]) => mapFilter.matches(b)).sort(([, a], [, b]) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const typed = text.trim().toLowerCase(), exact = (id, b) => id === typed || b.name.toLowerCase() === typed;
  const rank = new Map(all.map(([id, b]) => [id, test(id, b)]));
  return all.filter(([id]) => rank.get(id)).sort(([idA, a], [idB, b]) =>
    exact(idB, b) - exact(idA, a) || rank.get(idB) - rank.get(idA) || mapFilter.matches(b) - mapFilter.matches(a)).slice(0, 60);
}

function showResults() {
  clearTimeout(blurTimer);
  filterPanel.close();
  if (!galaxyData || (!searchInput.value.trim() && !mapFilter.isOn())) { closeResults(); return; }

  const matches = findBodies(searchInput.value), test = mapFilter.searchFor(searchInput.value);
  if (!matches.length) { closeResults(); return; }

  searchResults.innerHTML = matches.map(([id, b], i) => {
    const faction = b.factionId ? galaxyData.factions[b.factionId] : null;
    const color = faction ? faction.color : '#555';
    const codeTag = b.colonizedCode != null
      ? '<span class="gx-search-code">System ' + escapeHtml(b.colonizedCode) + '</span>' : '';
    return '<div class="gx-search-item' + (mapFilter.matches(b) ? '' : ' gx-filtered') + '" role="option" id="search-option-' + i + '" aria-selected="false" data-id="' + escapeHtml(id) + '">' +
      '<span class="gx-search-dot" style="background:' + escapeHtml(color) + '"></span>' +
      '<span class="gx-search-name">' + escapeHtml(b.name) + '</span>' +
      codeTag +
      '<span class="gx-search-type">' + escapeHtml(test && test(id, b) < 3 ? typeName(b) : b.type) + '</span></div>';
  }).join('');
  searchResults.scrollTop = 0;
  searchResults.classList.add('open');
  clearHighlight();
}

/* A sassy link hides the list from screen readers while it types */
function clearHighlight() {
  searchHighlight = -1;
  searchInput.removeAttribute('aria-activedescendant');
  searchInput.setAttribute('aria-expanded', String(searchResults.matches('.open:not([aria-hidden="true"])')));
}

searchInput.addEventListener('input', showResults);
searchInput.addEventListener('focus', showResults);
/* Dragging the list's scrollbar must not blur the box */
searchResults.addEventListener('mousedown', (e) => e.preventDefault());

let searchHighlight = -1;

function updateSearchHighlight() {
  const items = searchResults.querySelectorAll('.gx-search-item');
  items.forEach((el, i) => {
    el.classList.toggle('highlighted', i === searchHighlight);
    el.setAttribute('aria-selected', String(i === searchHighlight));
  });
  const item = items[searchHighlight];
  if (!item) return;
  searchInput.setAttribute('aria-activedescendant', item.id);
  item.scrollIntoView({ block: 'nearest' });
}

function confirmSearch() {
  const items = searchResults.querySelectorAll('.gx-search-item');
  const target = searchHighlight >= 0 && searchHighlight < items.length
    ? items[searchHighlight] : searchInput.value.trim() ? items[0] : null;
  if (!target) return;
  pickResult(target.dataset.id);
}

function pickResult(id) {
  selectBody(id);
  flyToBody(id);
  searchInput.value = '';
  searchInput.blur();
  closeResults();
  endSearch();
}

searchResults.addEventListener('click', e => {
  const item = e.target.closest('.gx-search-item');
  if (item) pickResult(item.dataset.id);
});

searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    searchInput.value = '';
    searchInput.blur();
    closeResults();
    return;
  }
  const items = searchResults.querySelectorAll('.gx-search-item');
  if (!items.length) return;
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    searchHighlight = Math.min(searchHighlight + 1, items.length - 1);
    updateSearchHighlight();
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    searchHighlight = Math.max(searchHighlight - 1, 0);
    updateSearchHighlight();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    confirmSearch();
  }
});

searchInput.addEventListener('blur', () => {
  clearTimeout(blurTimer);
  blurTimer = setTimeout(closeResults, 150);
});

document.getElementById('settings-toggle').addEventListener('click', () => {
  document.getElementById('settings-dropdown').classList.toggle('open');
});

document.addEventListener('click', e => {
  if (!e.target.closest('#settings-toggle') && !e.target.closest('#settings-dropdown')) {
    document.getElementById('settings-dropdown').classList.remove('open');
  }
});

document.getElementById('controls-toggle').addEventListener('click', () => {
  document.getElementById('controls-popup').classList.toggle('open');
});

function updateControlsVisibility() {
  const activeModes = new Set();
  activeModes.add(viewMode);
  if (viewMode === '3d' && trackedId) activeModes.add('track');
  if (editorMode) activeModes.add('edit');

  document.querySelectorAll('#controls-popup [data-mode]').forEach(el => {
    const modes = el.getAttribute('data-mode').split(',');
    el.style.display = modes.some(m => activeModes.has(m)) ? '' : 'none';
  });
  document.querySelectorAll('#controls-popup section').forEach(el => {
    el.hidden = [...el.querySelectorAll('dl > div')].every(row => row.style.display === 'none');
  });
}

const screenshotBtn = document.getElementById('btn-screenshot');

function toggleScreenshot() {
  const active = document.body.classList.toggle('screenshot-active');
  screenshotBtn.classList.toggle('active', active);
}

screenshotBtn.addEventListener('click', toggleScreenshot);
document.addEventListener('keydown', (e) => {
  /* Before the editable check, so the editor keys work while typing */
  if (e.ctrlKey && e.altKey && e.shiftKey && e.code === 'KeyE') {
    e.preventDefault();
    toggleEditorMode();
    if (editorMode) mapFilter.clear();
    return;
  }
  /* Canceled even while edits are locked, or the browser undoes the last field */
  if (editorMode && e.ctrlKey && e.key === 'z' && !e.shiftKey) { e.preventDefault(); editorUndo(); return; }
  if (editorMode && e.ctrlKey && (e.key === 'Z' || (e.key === 'z' && e.shiftKey))) { e.preventDefault(); editorRedo(); return; }
  /* inert while loading */
  if (document.querySelector('.gx-ui').inert && e.key !== '2' && e.key !== '3') return;
  const editable = ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName);
  /* Canceled at either end of the history too, or an extra press leaves the page */
  if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    /* Option+Arrow jumps by word in Mac text fields */
    if (editable && IS_MAC) return;
    if (naviHistory.length) {
      e.preventDefault();
      naviStep(e.key === 'ArrowLeft' ? -1 : 1);
    }
    return;
  }
  if (e.key === 'Escape') escapeColorPicker();
  if (editable) return;
  /* In 2D, Photo Mode hides the button that ends it */
  if (e.key === 'F2' && viewMode === '3d') { e.preventDefault(); toggleScreenshot(); }
  if (!e.ctrlKey && !e.altKey && !e.metaKey && !isMuseOn()) {
    if (e.key === '1') resetView();
    else if (e.key === '2') callbacks.onView?.('2d');
    else if (e.key === '3') callbacks.onView?.('3d');
  }
  if (e.key?.toLowerCase() === 'f' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.repeat) factionBox.click();
});

function resetView() {
  deselectBody();
  if (viewMode === '2d') {
    map2dView?.resetView();
  } else if (callbacks.onResetView) {
    callbacks.onResetView();
  }
}

document.getElementById('panel-close').addEventListener('click', deselectBody);
document.getElementById('context-panel').addEventListener('contextmenu', e => e.preventDefault());

function updateStatus() {
  if (!galaxyData) return;
  const bodies = Object.values(galaxyData.bodies);
  const counts = { star: 0, planet: 0, moon: 0, station: 0, gng: 0 };
  bodies.forEach(b => {
    if (b.type === 'star') counts.star++;
    else if (b.type === 'planet') counts.planet++;
    else if (b.type === 'moon') counts.moon++;
    else if (b.type === 'station') {
      if (b.name && b.name.startsWith('Gas-N-Gripe')) counts.gng++;
      else counts.station++;
    }
  });
  const parts = [
    counts.star + ' star systems',
    counts.planet + ' planets',
    counts.moon + ' moons',
    counts.station + ' stations',
    counts.gng + ' Gas-N-Gripes',
    '80,000 rendered stars',
    '15,000 asteroids',
    viewMode === '2d' ? '1 galaxy' : '25 galaxies, only 1 important'
  ];
  document.getElementById('status-center').textContent = parts.join('  \u00b7  ');
}

let viewMode = '3d';
const VIEW_KEY = 'mommyship-galaxy-view';

const SLOW_3D_TEXT = {
  title: '3D Heads Up!',
  noWebGPU: 'This browser doesn\u2019t support WebGPU, the graphics tech the 3D galaxy map is built on. ',
  slow: 'You can still enjoy the 2D map, which has identical data but is easier to run.<br>If you want to try the 3D one anyway, you can give it a shot but it might take ages to load and run poorly. Go forth and explore!',
  unavailableTitle: 'No 3D Here',
  unavailable: 'It can\u2019t run the slower 3D view either, but everything on the 2D map still works.',
  load: ['Load 3D Anyway', '3D Me'],
  stay: ['2D For Safety', 'Stay 2D']
};
let slow3dDialog = null;

function hasWebGL2() {
  const gl = document.createElement('canvas').getContext('webgl2');
  gl?.getExtension('WEBGL_lose_context')?.loseContext();
  return !!gl;
}

function offerSlow3d() {
  if (!slow3dDialog) {
    const canLoad = hasWebGL2();
    const label = ([full, short]) => '<span class="gx-full">' + full + '</span><span class="gx-short">' + short + '</span>';
    slow3dDialog = document.createElement('dialog');
    slow3dDialog.className = 'gx-dialog';
    slow3dDialog.setAttribute('aria-labelledby', 'slow-3d-title');
    slow3dDialog.innerHTML = '<h2 class="gx-panel-name" id="slow-3d-title">' + (canLoad ? SLOW_3D_TEXT.title : SLOW_3D_TEXT.unavailableTitle) + '</h2>' +
      '<p>' + SLOW_3D_TEXT.noWebGPU + (canLoad ? SLOW_3D_TEXT.slow : SLOW_3D_TEXT.unavailable) + '</p>' +
      '<div class="gx-dialog-actions">' +
      (canLoad ? '<button type="button" class="gx-btn" id="slow-3d-load">' + label(SLOW_3D_TEXT.load) + '</button>' : '') +
      '<button type="button" class="gx-btn active" id="slow-3d-stay" autofocus>' + label(SLOW_3D_TEXT.stay) + '</button></div>';
    document.body.appendChild(slow3dDialog);
    const close = () => slow3dDialog.close();
    slow3dDialog.querySelector('#slow-3d-stay').addEventListener('click', close);
    slow3dDialog.querySelector('#slow-3d-load')?.addEventListener('click', () => {
      const url = new URL(location.href);
      url.searchParams.set('webgl', '1');
      close(); // Back can restore this page as it was left
      callbacks.onSlow3D(url);
    });
    /* Only the backdrop targets the dialog, because the padding sits on the children */
    slow3dDialog.addEventListener('click', (e) => { if (e.target === slow3dDialog) close(); });
    /* The map listens for its keys on window */
    slow3dDialog.addEventListener('keydown', (e) => e.stopPropagation());
  }
  map2dView?.releaseKeys();
  if (!slow3dDialog.open) slow3dDialog.showModal();
}

const saveView = (mode) => lsSet(VIEW_KEY, mode);

function showView(mode) {
  if (mode === '2d') makeMap();
  viewMode = mode;
  document.getElementById('btn-3d').classList.toggle('active', mode === '3d');
  document.getElementById('btn-2d').classList.toggle('active', mode === '2d');
  map2d.classList.toggle('active', mode === '2d');
  document.body.classList.toggle('view-2d', mode === '2d');
  if (mode === '2d' && document.body.classList.contains('screenshot-active')) toggleScreenshot();
  placeFocus();
  map2dView?.setActive(mode === '2d');
  updateControlsVisibility();
  updateStatus();
}

/* 2D hides the button that ends Muse */
const isMuseOn = () => document.getElementById('btn-muse').classList.contains('active');

document.getElementById('btn-3d').addEventListener('click', () => callbacks.onView?.('3d'));
document.getElementById('btn-2d').addEventListener('click', () => { if (!isMuseOn()) callbacks.onView?.('2d'); });

bindSpoogle({ get data() { return galaxyData; }, showResults, closeResults, showTooltip, hideTooltip });
bindCopy(copyBtn, () => bodyPlace(selectedId), () => sassyPlace(selectedId));

const FACTION_COLORS_KEY = 'mommyship-galaxy-faction-colors';
const factionBox = document.getElementById('faction-colors');
factionBox.checked = lsGet(FACTION_COLORS_KEY) !== 'false';
if (!factionBox.checked) mapFilter.setFactionColors(false);
factionBox.addEventListener('change', () => {
  lsSet(FACTION_COLORS_KEY, String(factionBox.checked));
  mapFilter.setFactionColors(factionBox.checked);
});

const STATIONS_3D_KEY = 'mommyship-galaxy-stations-3d';

function bindStationSettings(systems) {
  const grid = document.querySelector('#settings-dropdown .gx-settings-grid');
  if (!grid) return;
  let cb = document.getElementById('stations-3d');
  if (!cb) {
    const row = document.createElement('label');
    row.className = 'gx-settings-row gx-needs-3d';
    cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.id = 'stations-3d';
    row.append(cb, document.createTextNode(' 3D Stations'));
    grid.appendChild(row);
  }
  const initial = lsGet(STATIONS_3D_KEY) !== 'false';
  cb.checked = initial;
  systems?.setStations3DEnabled?.(initial);
  cb.addEventListener('change', () => {
    lsSet(STATIONS_3D_KEY, String(cb.checked));
    systems?.setStations3DEnabled?.(cb.checked);
    callbacks.onWake2D?.();
  });
}

function bindAppSettings() {
  const sel = document.getElementById('open-page-select');
  if (sel) {
    sel.value = getOpenPage();
    sel.addEventListener('change', () => setOpenPage(sel.value));
  }
  const btn = document.getElementById('offline-download');
  if (!btn) return;
  const toMB = (bytes) => Math.round(bytes / 1048576);
  let busy = false;
  const refresh = async () => {
    let status = null;
    try { status = await getGalaxyOfflineStatus(); } catch { }
    /* A click can start a download while the status loads */
    if (busy) return;
    if (!status) {
      btn.textContent = 'Offline download unavailable';
      btn.disabled = true;
    } else if (status.complete) {
      btn.textContent = `Offline Galaxy Map saved (${toMB(status.totalBytes)} MB)`;
      btn.disabled = true;
    } else {
      btn.textContent = `Offline Galaxy Map (${toMB(status.totalBytes - status.cachedBytes)} MB)`;
      btn.disabled = false;
    }
  };
  btn.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    btn.disabled = true;
    try {
      const { failed } = await downloadGalaxy(({ done, total }) => {
        btn.textContent = `Saving galaxy… ${total ? Math.floor(done / total * 100) : 0}%`;
      });
      busy = false;
      if (failed > 0) {
        btn.textContent = `${failed} file${failed === 1 ? '' : 's'} failed, try again`;
        btn.disabled = false;
      } else {
        await refresh();
      }
    } catch {
      busy = false;
      btn.textContent = 'Download failed, try again';
      btn.disabled = false;
    }
  });
  refresh();
}

const fullscreenBtn = document.getElementById('fullscreen-toggle');
if (fullscreenBtn) {
  if (!document.documentElement.requestFullscreen) fullscreenBtn.hidden = true;
  fullscreenBtn.addEventListener('click', () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen().catch(() => {});
  });
  document.addEventListener('fullscreenchange', () => {
    fullscreenBtn.textContent = document.fullscreenElement ? 'Exit Fullscreen' : 'Fullscreen';
  });
}

const mapStart = { camera: null, targetId: null };

/* Not in init(), because baking the map's sky slows a 3D load */
export function makeMap() {
  if (map2dView) return;
  map2dView = createMap2D({
    canvas: document.getElementById('map2d-canvas'),
    labelLayer: document.getElementById('map2d-labels'),
    systems: editorSystems,
    start: mapStart,
    callbacks: {
      onSelect: selectBody,
      onDeselect: deselectBody,
      onTrack: (id) => { trackedId = id; mapFilter.setTracked(id); },
      onUntrack: () => { trackedId = null; mapFilter.setTracked(null); },
      onWake: () => callbacks.onWake2D()
    }
  });
  if (selectedId) map2dView.setSelected(selectedId);
  if (trackedId) map2dView.setTracked(trackedId);
  placeFocus();
}

bindSheet((at) => {
  map2dView?.setFocus(at);
  callbacks.onFocus?.(at);
});

/* saved: from saveState(). targetId: the body a link names. wide: open on the whole galaxy. */
export function init(systems, cbs, { saved, targetId, wide } = {}) {
  galaxyData = systems.getData();
  mapFilter.setData(galaxyData);
  filterPanel.init(galaxyData, { onOpen: closeResults });
  callbacks = cbs;
  setEditorSystems(systems);
  updateStatus();
  /* A link to the selected body changes nothing */
  const linked = targetId !== saved?.selectedId ? targetId : null;
  mapStart.camera = saved?.camera2d ?? (wide ? { cx: 0, cz: 0, k: 0 } : null);
  mapStart.targetId = linked;

  systems.onDataChanged(() => { recheckSearch(); mapFilter.refresh(); map2dView?.dataChanged(); });
  bindAppSettings();
  bindStationSettings(systems);
  keepAwake();

  wireExportNav();

  if (editorMode) deselectBody();
  updateControlsVisibility();
  if (saved) restoreState(saved);
  if (linked) {
    selectBody(linked);
    setTracking(true, linked);
  }

  const compassEl = document.getElementById('gx-compass');
  const smbhCircle = compassEl?.querySelector('#SMBH');
  if (smbhCircle) {
    smbhCircle.style.cursor = 'pointer';
    smbhCircle.style.pointerEvents = 'auto';
    const COMPASS_KEY = 'mommyship-galaxy-compass-mini';
    const chosen = lsGet(COMPASS_KEY);
    let mini = chosen ? chosen === 'true' : matchMedia('(width < 600px), (height < 500px) and (pointer: coarse)').matches;
    function applyCompass() {
      compassEl.style.transform = mini ? 'scale(0.5) translate(-200px, -200px)' : '';
      compassEl.style.opacity = mini ? '0.85' : '';
      compassEl.classList.toggle('gx-mini', mini);
    }
    applyCompass();
    smbhCircle.addEventListener('click', () => {
      mini = !mini;
      lsSet(COMPASS_KEY, String(mini));
      applyCompass();
    });
  }
}

export function saveState() {
  return {
    selectedId, trackedId, camera2d: map2dView ? map2dView.getCamera() : openingCamera(editorSystems, mapStart),
    picks: mapFilter.savePicks(), search: saveSearch(), navi: saveNavi(), edits: saveEdits()
  };
}

function restoreState(saved) {
  const { bodies } = galaxyData;
  mapFilter.restorePicks(saved.picks);
  restoreSearch(saved.search);
  restoreEdits(saved.edits);
  if (bodies[saved.selectedId]) selectBody(saved.selectedId);
  /* After the selection, which records a step */
  restoreNavi(saved.navi);
  if (bodies[saved.trackedId]) setTracking(true, saved.trackedId);
}

export function on3DBuilt() {
  editorSystems.setStations3DEnabled(document.getElementById('stations-3d').checked);
}

export function getSelectedId() { return selectedId; }
export function getTrackedId() { return trackedId; }
export function setTracking(v, id) {
  trackedId = v ? id : null;
  mapFilter.setTracked(trackedId);
  updateControlsVisibility();
  if (!v) map2dView?.clearTracking();
  else map2dView?.setTracked(id);
}
/* Returns false once 2D has nothing left to draw */
export function frame2d(delta, rotationTime, rotating) { return map2dView.frame(delta, rotationTime, rotating); }
export function get2DCamera() { return map2dView.getCamera(); }

export {
  selectBody, deselectBody, showView, saveView, isMuseOn, offerSlow3d, flyToBody,
  finishEdit, lockEdits, resetView, findBodies, pickResult, closeResults, naviPush as recordNaviStep
};
