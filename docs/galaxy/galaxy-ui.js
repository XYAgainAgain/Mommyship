/* Galaxy UI — search, context panel, 2D map delegation, settings, status bar */

import { createMap2D } from './map2d.js';
import { keepAwake, getOpenPage, setOpenPage, getGalaxyOfflineStatus, downloadGalaxy } from '../javascripts/pwa.js';
import {
  lsGet, lsSet, bindEditor, setEditorSystems, editorMode, editorSystems, mkDescriptor,
  buildEditorPanel, buildEditorEmpty, wireEditorEvents, editorUndo, editorRedo,
  toggleEditorMode, resetEditorPopups, escapeColorPicker, wireExportNav
} from './galaxy-editor.js';
import {
  bindNavicomputer, buildSystemTree, renderTreeHTML, updateNavicomputer, naviPush, naviStep,
  naviHistory, IS_MAC, hideNaviIndex
} from './navicomputer.js';
import { escapeHtml } from './escape-html.js';
import {
  NICE_KG, KG_PER_LB, escapeSpeed, density, habitableZone, myWeight,
  fmtGravity, fmtSpeed, fmtPressure, fmtDensity, fmtWeight, fmtBrightness, fmtAU
} from './body-physics.js';

let galaxyData = null;
let selectedId = null;
let callbacks = {};
let isTracking = false;

/* 2D canvas map (map2d.js) — created in init() */
let map2dView = null;

const map2d = document.getElementById('map-2d');

map2d.addEventListener('contextmenu', (e) => e.preventDefault());

/* Context panel */

/* Biohazard SVG path for toxic indicator */
const TOXIC_SVG = '<svg class="gx-p-toxic" viewBox="0 0 988.6 988.6" xmlns="http://www.w3.org/2000/svg">' +
  '<path d="M556.8,602.8c-3.8-6.6-12-9.3-19-6.3c-13.3,5.8-28,8.9-43.4,8.9s-29.9-3.2-43.2-8.9c-7-3-15.2-.4-19,6.3l-106,184.7c-4.3,7.4-1.5,16.9,6.1,20.8c25.7,13.2,85.3,38.9,161.2,39.3h1.8c75.3-.4,135.3-26.1,161.2-39.3c7.6-3.9,10.5-13.4,6.2-20.8z"/>' +
  '<path d="M385.5,483.8c3.6-30.6,19.7-57.8,43-75.5c6.1-4.6,7.8-13,3.9-19.5L325,205c-4.3-7.4-14-9.7-21.1-5c-24.3,15.8-76.4,55-114.2,120.2l-.8,1.4c-37.3,65.9-44.8,130.7-46.1,159.6c-.4,8.6,6.4,15.7,15,15.7h213c7.3.1,13.7-5.6,14.6-13.1z"/>' +
  '<path d="M799.8,321.6c-.1-.2-.3-.5-.4-.7l-.4-.7c-37.8-65.2-89.9-105-114.2-120.8c-7.2-4.7-16.8-2.4-21.1,5L556.2,388.8c-3.8,6.6-2.1,14.9,3.9,19.5c23.3,17.7,39.4,44.9,43,75.5c.9,7.5,7.3,13.2,14.9,13.2h213c8.6,0,15.4-7.1,15-15.7c-1.4-28.9-8.8-93.7-46.2-159.7z"/>' +
  '<circle cx="494.3" cy="496" r="73.5"/>' +
  '<path d="M843.8,144.8C753.5,54.5,633.2,0,494.3,0S235.1,54.5,144.8,144.8C54.5,235.1,0,355.4,0,494.3s54.5,259.2,144.8,349.5S355.4,988.6,494.3,988.6s259.2-54.5,349.5-144.8c90.3-90.3,144.8-210.6,144.8-349.5S934.1,235.1,843.8,144.8zM862.3,649.7c-20.1,47.5-48.9,90.2-85.6,126.9s-79.4,65.5-126.9,85.6C600.6,883,548.3,893.6,494.4,893.6s-106.2-10.6-155.4-31.4c-47.5-20.1-90.2-48.9-126.9-85.6c-36.7-36.7-65.5-79.4-85.6-126.9C105.6,600.5,95,548.2,95,494.3s10.6-106.2,31.4-155.4c20.1-47.5,48.9-90.2,85.6-126.9s79.4-65.5,126.9-85.6C388.2,105.6,440.5,95,494.4,95s106.2,10.6,155.4,31.4c47.5,20.1,90.2,48.9,126.9,85.6c36.7,36.7,65.5,79.4,85.6,126.9c20.8,49.2,31.4,101.5,31.4,155.4S883.1,600.5,862.3,649.7z"/>' +
  '</svg>';

/* Getters keep both modules reading live values; bound at load, before init() */
const uiCtx = {
  get galaxyData() { return galaxyData; },
  get selectedId() { return selectedId; },
  selectBody, deselectBody, flyToBody, updatePanelHeader, updateControlsVisibility
};
bindEditor(uiCtx);
bindNavicomputer(uiCtx);

const TYPE_COLORS = {
  star: 'var(--gx-warning)', planet: '#6688cc', moon: '#888899',
  station: 'var(--gx-success)', belt: '#aa8866', megastructure: 'var(--gx-accent)',
  anomaly: 'var(--gx-accent)', nebula: '#aa66cc'
};

/* Editor tooltips — 1250ms hover delay */
let tooltipEl = null;
let tooltipTimer = 0;
function wireTooltips() {
  if (!tooltipEl) {
    tooltipEl = document.createElement('div');
    tooltipEl.className = 'gx-ed-tooltip';
    document.body.appendChild(tooltipEl);
  }
  document.querySelectorAll('[data-tooltip]').forEach(el => {
    el.addEventListener('pointerenter', () => {
      clearTimeout(tooltipTimer);
      tooltipTimer = setTimeout(() => {
        tooltipEl.textContent = el.dataset.tooltip;
        const rect = el.getBoundingClientRect();
        tooltipEl.style.left = rect.left + 'px';
        tooltipEl.style.top = (rect.top - 6) + 'px';
        tooltipEl.style.transform = 'translateY(-100%)';
        tooltipEl.classList.add('visible');
      }, 1250);
    });
    el.addEventListener('pointerleave', () => {
      clearTimeout(tooltipTimer);
      tooltipEl.classList.remove('visible');
    });
  });
}

/* C.U.C.K. stations open CUCKBLOX; the button shows a random piece drawn in the game's block style */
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

/* Shared header update — used by both view and editor modes */
function updatePanelHeader(body) {
  const typeEl = document.getElementById('panel-type');
  typeEl.style.color = TYPE_COLORS[body.type] || 'var(--gx-text-dim)';
  /* MK spectral fills in subtype for stars */
  let typeText = escapeHtml(body.type.toUpperCase());
  if (body.spectralClass) {
    const mk = body.spectralClass.toUpperCase();
    const desc = mkDescriptor(body.spectralClass);
    const mkTip = 'Morgan-Keenan Classification: Letter = temp class, Number = subclass, Roman = luminosity';
    typeText += ' / <span data-tooltip="' + mkTip + '">' + escapeHtml(mk) + (desc ? ' (' + escapeHtml(desc.toUpperCase()) + ')' : '') + '</span>';
  } else if (body.subtype) {
    typeText += ' / ' + escapeHtml(body.subtype.toUpperCase());
  }
  typeEl.innerHTML = typeText + (body.stats?.toxic ? ' ' + TOXIC_SVG : '');

  const nameEl = document.getElementById('panel-name');
  if (body.colonizedCode != null) {
    nameEl.innerHTML = escapeHtml(body.name) + ' <span class="gx-colony-badge" title="Colonization order: System ' +
      escapeHtml(body.colonizedCode) + '"><svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">' +
      '<polygon points="12,1 15.6,10.4 22,18.2 12,16.7 2,18.2 8.4,10.4" fill="#f0a030"/>' +
      '</svg><span class="gx-colony-num">' + escapeHtml(body.colonizedCode) + '</span></span>';
  } else {
    nameEl.textContent = body.name;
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

/* Callers pass escaped HTML; a null value drops the item */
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

function buildPhysicsItems(body) {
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

  const weightText = g != null ? fmtWeight(g, myWeight.get().kg) : null;
  if (weightText != null) {
    const open = weditOpen.get();
    const { unit } = myWeight.get();
    html += '<div class="gx-p-meta-item gx-p-weight"><span class="gx-p-wlabel">Your Weight Here' +
      '<button type="button" class="gx-p-mine" aria-expanded="' + open + '" aria-controls="gx-wedit" aria-label="Use my weight" title="Use my weight"><span aria-hidden="true">✎</span></button></span>' +
      '<div class="value" data-gx-weight="' + escapeHtml(String(g)) + '">' + escapeHtml(weightText) + '</div>' +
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
  return html;
}

function buildStarlight(body) {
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
  return html + '</div></div>';
}

/* Updates value text only, so the field keeps focus and caret while typing */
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
    /* The stored weight, not the rounded field, so toggling back and forth never drifts */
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

/* View-only panel content */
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
      html += '<div class="gx-p-meta-item"><label>Population</label><div class="value gx-p-mono">~' + body.stats.population.toLocaleString() + '</div></div>';
    }
  }
  html += buildPhysicsItems(body);

  html += '</div></div>';
  html += buildStarlight(body);

  if (body.description) {
    html += '<div class="gx-p-section"><div class="gx-p-label">Description</div>';
    html += '<div class="gx-p-text">' + escapeHtml(body.description) + '</div></div>';
  }
  if (body.notes) {
    html += '<div class="gx-p-section"><div class="gx-p-label">Notes</div>';
    html += '<div class="gx-p-text">' + escapeHtml(body.notes) + '</div></div>';
  }

  /* System hierarchy tree — hover-expand for children */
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
  if (id !== selectedId) hideNaviIndex();
  selectedId = id;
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

  /* Persist section collapse state per session */
  if (editorMode) {
    document.querySelectorAll('.gx-ed-details[data-sec]').forEach(det => {
      det.addEventListener('toggle', () => {
        sessionStorage.setItem('gx-ed-' + det.dataset.sec, det.open ? '1' : '0');
      });
    });
    wireEditorEvents(id);
  } else {
    /* Wire tree items + hyperlanes: L-click selects, R-click tracks. Scoped to the context
       panel: the Navicomputer's items share these classes and wire themselves */
    const panelBody = document.getElementById('panel-body');
    wireWeightEditor(panelBody);
    panelBody.querySelectorAll('.gx-nav-item[data-id], .gx-p-lane[data-id]').forEach(el => {
      el.addEventListener('click', () => selectBody(el.dataset.id));
      el.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        selectBody(el.dataset.id);
        flyToBody(el.dataset.id);
      });
    });
    /* Hover-expand collapsed tree branches with 200ms collapse delay */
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
  wireTooltips();

  if (callbacks.onSelect) callbacks.onSelect(id, body);
}

function deselectBody() {
  selectedId = null;
  const panel = document.getElementById('context-panel');
  panel.classList.remove('open');
  panel.classList.remove('gx-editor-active');
  document.getElementById('panel-subtitle').textContent = '';
  setPanelPortrait(null);
  map2dView?.setSelected(null);

  /* Show system index in navicomputer when nothing is selected */
  updateNavicomputer(null);

  /* Show nothing-selected editor state if editor mode is on */
  if (editorMode) {
    panel.classList.add('open');
    panel.classList.add('gx-editor-active');
    document.getElementById('panel-type').textContent = '';
    document.getElementById('panel-name').textContent = 'The Known Galaxy';
    document.getElementById('panel-subtitle').textContent = '';
    document.getElementById('panel-body').innerHTML = buildEditorEmpty();
    const revBtn = document.getElementById('ed-revert');
    if (revBtn) revBtn.addEventListener('click', () => {
      if (!confirm('Revert all changes to the last saved version?')) return;
      if (editorSystems) editorSystems.revertToSaved();
    });
  }

  if (callbacks.onDeselect) callbacks.onDeselect();
}

/* Fly to body — dispatches to 2D or 3D */
function flyToBody(id) {
  if (viewMode === '2d') {
    map2dView?.flyTo(id);
  } else if (callbacks.onFlyTo) {
    callbacks.onFlyTo(id);
  }
}

/* Search */
const searchInput = document.getElementById('search-input');
const searchResults = document.getElementById('search-results');

searchInput.addEventListener('input', () => {
  const q = searchInput.value.trim().toLowerCase();
  if (!q || !galaxyData) { searchResults.classList.remove('open'); return; }

  const qNum = /^\d+$/.test(q) ? parseInt(q) : null;
  const matches = Object.entries(galaxyData.bodies)
    .filter(([id, b]) => {
      if (qNum !== null && b.colonizedCode === qNum) return true;
      /* Pure-number queries only match colonization codes, not name substrings */
      if (qNum !== null) return false;
      return b.name.toLowerCase().includes(q) || id.includes(q);
    })
    .sort((a, b) => {
      const aCode = qNum !== null && a[1].colonizedCode === qNum ? 0 : 1;
      const bCode = qNum !== null && b[1].colonizedCode === qNum ? 0 : 1;
      return aCode - bCode;
    })
    .slice(0, 15);

  if (!matches.length) { searchResults.classList.remove('open'); return; }

  searchHighlight = -1;
  searchResults.innerHTML = matches.map(([id, b]) => {
    const faction = b.factionId ? galaxyData.factions[b.factionId] : null;
    const color = faction ? faction.color : '#555';
    const codeTag = b.colonizedCode != null
      ? '<span class="gx-search-code">System ' + escapeHtml(b.colonizedCode) + '</span>' : '';
    return '<div class="gx-search-item" data-id="' + escapeHtml(id) + '">' +
      '<span class="gx-search-dot" style="background:' + escapeHtml(color) + '"></span>' +
      '<span class="gx-search-name">' + escapeHtml(b.name) + '</span>' +
      codeTag +
      '<span class="gx-search-type">' + escapeHtml(b.type) + '</span></div>';
  }).join('');
  searchResults.classList.add('open');
});

let searchHighlight = -1;

function updateSearchHighlight() {
  const items = searchResults.querySelectorAll('.gx-search-item');
  items.forEach((el, i) => el.classList.toggle('highlighted', i === searchHighlight));
}

function confirmSearch() {
  const items = searchResults.querySelectorAll('.gx-search-item');
  const target = searchHighlight >= 0 && searchHighlight < items.length
    ? items[searchHighlight] : items[0];
  if (!target) return;
  const id = target.dataset.id;
  selectBody(id);
  flyToBody(id);
  searchInput.value = '';
  searchInput.blur();
  searchResults.classList.remove('open');
  searchHighlight = -1;
}

searchResults.addEventListener('click', e => {
  const item = e.target.closest('.gx-search-item');
  if (!item) return;
  const id = item.dataset.id;
  selectBody(id);
  flyToBody(id);
  searchInput.value = '';
  searchResults.classList.remove('open');
  searchHighlight = -1;
});

searchInput.addEventListener('keydown', (e) => {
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
  } else if (e.key === 'Escape') {
    searchInput.value = '';
    searchInput.blur();
    searchResults.classList.remove('open');
    searchHighlight = -1;
  }
});

searchInput.addEventListener('blur', () => {
  setTimeout(() => { searchResults.classList.remove('open'); searchHighlight = -1; }, 150);
});

/* Settings dropdown */
document.getElementById('settings-toggle').addEventListener('click', () => {
  document.getElementById('settings-dropdown').classList.toggle('open');
});

document.addEventListener('click', e => {
  if (!e.target.closest('#settings-toggle') && !e.target.closest('#settings-dropdown')) {
    document.getElementById('settings-dropdown').classList.remove('open');
  }
});

/* Controls popup */
document.getElementById('controls-toggle').addEventListener('click', () => {
  document.getElementById('controls-popup').classList.toggle('open');
});

function updateControlsVisibility() {
  const activeModes = new Set();
  activeModes.add(viewMode);           // '3d' or '2d'
  if (viewMode === '3d' && isTracking) activeModes.add('track');
  if (editorMode) activeModes.add('edit');

  document.querySelectorAll('#controls-popup [data-mode]').forEach(el => {
    const modes = el.getAttribute('data-mode').split(',');
    el.style.display = modes.some(m => activeModes.has(m)) ? '' : 'none';
  });
}

/* Screenshot mode — hides all UI for clean screen captures */
const screenshotBtn = document.getElementById('btn-screenshot');

function toggleScreenshot() {
  const active = document.body.classList.toggle('screenshot-active');
  screenshotBtn.classList.toggle('active', active);
}

screenshotBtn.addEventListener('click', toggleScreenshot);
document.addEventListener('keydown', (e) => {
  /* Editor toggle — works even when focused on inputs */
  if (e.ctrlKey && e.altKey && e.shiftKey && e.code === 'KeyE') {
    e.preventDefault();
    toggleEditorMode();
    return;
  }
  /* Undo/redo — works even when focused on inputs */
  if (editorMode && e.ctrlKey && e.key === 'z' && !e.shiftKey) { e.preventDefault(); editorUndo(); return; }
  if (editorMode && e.ctrlKey && (e.key === 'Z' || (e.key === 'z' && e.shiftKey))) { e.preventDefault(); editorRedo(); return; }
  const editable = ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName);
  /* Alt+←/→ steps the Navicomputer history; once there is history, the galaxy owns the keys
     (even at an end or in Spoogle) so an extra press can't navigate the page away */
  if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    /* On Mac, Option+Arrow is word-jump in text fields (browser back is Cmd+[) */
    if (editable && IS_MAC) return;
    if (naviHistory.length) {
      e.preventDefault();
      naviStep(e.key === 'ArrowLeft' ? -1 : 1);
    }
    return;
  }
  if (editable) return;
  /* Photo Mode's hide list only covers 3D chrome — in 2D it half-strips the UI with no visible undo */
  if (e.key === 'F2' && viewMode === '3d') { e.preventDefault(); toggleScreenshot(); }
  /* Bare 1/2/3 only (Ctrl+2 is a browser tab switch), and never mid-Muse — 2D hides Muse's exit affordance */
  const museOn = document.getElementById('btn-muse')?.classList.contains('active');
  if (!e.ctrlKey && !e.altKey && !e.metaKey && !museOn) {
    if (e.key === '1') resetView();
    else if (e.key === '2') setViewMode('2d');
    else if (e.key === '3') setViewMode('3d');
  }
  /* Close color picker on Escape */
  if (e.key === 'Escape') escapeColorPicker();
});

/* Reset view — lerp back to default position */
function resetView() {
  deselectBody();
  if (viewMode === '2d') {
    map2dView?.resetView();
  } else if (callbacks.onResetView) {
    callbacks.onResetView();
  }
}

/* Panel close */
document.getElementById('panel-close').addEventListener('click', deselectBody);
document.getElementById('context-panel').addEventListener('contextmenu', e => e.preventDefault());

/* Status bar */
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

/* View mode */
let viewMode = '3d';
const VIEW_KEY = 'mommyship-galaxy-view';

function setViewMode(mode) {
  lsSet(VIEW_KEY, mode);
  viewMode = mode;
  document.getElementById('btn-3d').classList.toggle('active', mode === '3d');
  document.getElementById('btn-2d').classList.toggle('active', mode === '2d');
  map2d.classList.toggle('active', mode === '2d');
  document.body.classList.toggle('view-2d', mode === '2d');
  map2dView?.setActive(mode === '2d');
  updateControlsVisibility();
  updateStatus();

  if (callbacks.onViewChange) callbacks.onViewChange(mode);
}

document.getElementById('btn-3d').addEventListener('click', () => setViewMode('3d'));
/* Same gate as the 1/2/3 keys: 2D hides Muse's exit affordance */
document.getElementById('btn-2d').addEventListener('click', () => {
  if (document.getElementById('btn-muse')?.classList.contains('active')) return;
  setViewMode('2d');
});

const STATIONS_3D_KEY = 'mommyship-galaxy-stations-3d';

function bindStationSettings(systems) {
  const grid = document.querySelector('#settings-dropdown .gx-settings-grid');
  if (!grid) return;
  let cb = document.getElementById('stations-3d');
  if (!cb) {
    const row = document.createElement('label');
    row.className = 'gx-settings-row';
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

/* App settings: on-open page and the galaxy offline download */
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
    /* The load-time check can land after a click started a download; don't re-enable mid-save */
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

/* Fullscreen toggle */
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

export function init(data, cbs, systems) {
  galaxyData = data;
  callbacks = cbs || {};
  setEditorSystems(systems || null);
  updateStatus();

  map2dView = createMap2D({
    canvas: document.getElementById('map2d-canvas'),
    labelLayer: document.getElementById('map2d-labels'),
    systems,
    callbacks: {
      onSelect: selectBody,
      onDeselect: deselectBody,
      onTrack: (id) => { if (callbacks.onFlyTo) callbacks.onFlyTo(id); },
      onUntrack: () => { if (callbacks.onUntrack) callbacks.onUntrack(); },
      onWake: () => callbacks.onWake2D?.()
    }
  });
  /* Editor mode also works in 2D: any data mutation (edit, undo/redo, revert, import) must
     drop the map's position, orbit, lane, color, and label caches */
  systems?.onDataChanged?.(() => map2dView?.dataChanged());
  /* ?view=2d|3d (launcher + app shortcuts) beats the saved view; '2' pressed during load still counts */
  const urlView = new URLSearchParams(location.search).get('view');
  const savedView = lsGet(VIEW_KEY);
  const wanted = urlView === '2d' || urlView === '3d' ? urlView : savedView === '2d' ? '2d' : viewMode;
  if (wanted !== viewMode) setViewMode(wanted);
  else map2dView.setActive(viewMode === '2d');
  bindAppSettings();
  bindStationSettings(systems);
  keepAwake();

  wireExportNav();

  /* If editor mode was persisted, show the empty-state panel */
  if (editorMode && editorSystems) deselectBody();
  updateControlsVisibility();

  /* Compass rose toggle — click center to shrink/restore, persisted in localStorage */
  const compassEl = document.getElementById('gx-compass');
  const smbhCircle = compassEl?.querySelector('#SMBH');
  if (smbhCircle) {
    smbhCircle.style.cursor = 'pointer';
    smbhCircle.style.pointerEvents = 'auto';
    const COMPASS_KEY = 'mommyship-galaxy-compass-mini';
    let mini = lsGet(COMPASS_KEY) === 'true';
    function applyCompass() {
      compassEl.style.transform = mini ? 'scale(0.5) translate(-200px, -200px)' : '';
      compassEl.style.opacity = mini ? '0.85' : '';
    }
    applyCompass();
    smbhCircle.addEventListener('click', () => {
      mini = !mini;
      lsSet(COMPASS_KEY, String(mini));
      applyCompass();
    });
  }
}

export function getSelectedId() { return selectedId; }
export function getViewMode() { return viewMode; }
export function setTracking(v, id) {
  isTracking = v;
  updateControlsVisibility();
  /* Keep the 2D follow-cam honest: every 3D untrack path lands here */
  if (!map2dView) return;
  if (!v) map2dView.clearTracking();
  else if (id) map2dView.setTracked(id);
}
/* Returns false once 2D has nothing left to draw, which lets the paused loop park */
export function frame2d(delta, rotationTime, rotating, cinema) { return map2dView ? map2dView.frame(delta, rotationTime, rotating, cinema) : true; }
export function get2DCamera() { return map2dView?.getCamera() || null; }

export { selectBody, deselectBody, setViewMode, flyToBody, naviPush as recordNaviStep };
