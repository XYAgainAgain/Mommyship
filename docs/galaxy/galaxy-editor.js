import { PLANET_SUBTYPES } from './planet-subtypes.js';
import { escapeHtml } from './escape-html.js';

/* Storage-blocked browsers throw SecurityError; a module-scope throw would kill the whole import chain */
const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { } };

let ctx = null;
const selectBody = (id) => ctx.selectBody(id);
const deselectBody = () => ctx.deselectBody();
const updatePanelHeader = (body) => ctx.updatePanelHeader(body);
const updateControlsVisibility = () => ctx.updateControlsVisibility();

function bindEditor(c) { ctx = c; }
function setEditorSystems(s) { editorSystems = s; }

/* Editor mode state — expires after 5 min of inactivity so it's opt-in each session */
const EDITOR_COOLDOWN_MS = 5 * 60 * 1000;
const lastEditTime = parseInt(lsGet('mommyship-galaxy-editor-ts') || '0', 10);
let editorMode = lsGet('mommyship-galaxy-editor') === 'true'
  && (Date.now() - lastEditTime < EDITOR_COOLDOWN_MS);
let editorSystems = null;
let editorDirty = false;
let colorPickerOpen = false;
let deleteTimer = null;

/* Keyed by body so a second body's edit flushes the first instead of canceling it */
let rebakePending = null;
function scheduleRebake(id) {
  if (rebakePending) {
    clearTimeout(rebakePending.timer);
    if (rebakePending.id !== id) rebakePending.run();
  }
  const run = () => {
    rebakePending = null;
    if (!editorSystems) return;
    if (ctx.galaxyData.bodies[id]?.type === 'star') editorSystems.rebakeSingleStar?.(id);
    else editorSystems.rebakeSinglePlanet?.(id);
    editorSystems.rebuildMarkers();
  };
  rebakePending = { id, run, timer: setTimeout(run, 100) };
}

/* Undo/redo — body state snapshots, 15-step circular buffer */
const UNDO_MAX = 15;
const undoStack = [];
let undoPos = -1;

/* Two entry shapes: single-body { id, state } and compound { bodies, lanes } for a
   cascade delete. A null state/lane in either map means "this key was absent". */
const cloneState = (v) => (v ? JSON.parse(JSON.stringify(v)) : null);

function pushEntry(entry) {
  undoStack.length = undoPos + 1;
  undoStack.push(entry);
  if (undoStack.length > UNDO_MAX) undoStack.shift();
  undoPos = undoStack.length - 1;
}

function pushUndo(bodyId) {
  const body = ctx.galaxyData.bodies[bodyId];
  if (!body) return;
  pushEntry({ id: bodyId, state: cloneState(body) });
}

/* removeBody cascades, so one entry has to carry the whole doomed subtree and its lanes */
function pushUndoRemoved(removed) {
  if (removed?.bodies) pushEntry({ bodies: removed.bodies, lanes: removed.lanes });
}

/* Live state of exactly the keys an entry covers, so applying it is the entry's inverse */
function snapshotOf(entry) {
  if (!entry.bodies) return { id: entry.id, state: cloneState(ctx.galaxyData.bodies[entry.id]) };
  const bodies = {}, lanes = {};
  for (const bid of Object.keys(entry.bodies)) bodies[bid] = cloneState(ctx.galaxyData.bodies[bid]);
  for (const lid of Object.keys(entry.lanes || {})) lanes[lid] = cloneState(ctx.galaxyData.hyperlanes[lid]);
  return { bodies, lanes };
}

function restoreState(entry) {
  if (!editorSystems) return;
  const ids = entry.bodies ? Object.keys(entry.bodies) : [entry.id];
  if (entry.bodies) {
    for (const [bid, state] of Object.entries(entry.bodies)) {
      if (state) ctx.galaxyData.bodies[bid] = cloneState(state);
      else delete ctx.galaxyData.bodies[bid];
    }
    for (const [lid, lane] of Object.entries(entry.lanes || {})) {
      if (lane) ctx.galaxyData.hyperlanes[lid] = cloneState(lane);
      else delete ctx.galaxyData.hyperlanes[lid];
    }
  } else if (entry.state) {
    ctx.galaxyData.bodies[entry.id] = cloneState(entry.state);
  } else {
    delete ctx.galaxyData.bodies[entry.id];
  }
  editorSystems.autosave();
  for (const bid of ids) {
    if (!ctx.galaxyData.bodies[bid]) continue;
    editorSystems.rebakeSinglePlanet?.(bid);
    editorSystems.rebakeSingleStar?.(bid);
  }
  editorSystems.rebuildMarkers();
  markDirty();
  /* Always re-select the undone body so the user sees the change */
  if (ctx.galaxyData.bodies[ids[0]]) selectBody(ids[0]);
  else deselectBody();
}

/* Invariant after any undo/redo: the applied state is undoStack[undoPos + 1]; undoPos is the next undo target */
function editorUndo() {
  if (undoPos < 0) return;
  const entry = undoStack[undoPos];
  /* Bank the live state unless the successor slot already holds it — consecutive undos of
     one body would otherwise insert duplicates and stretch the redo chain unboundedly */
  const live = snapshotOf(entry);
  const succ = undoStack[undoPos + 1];
  if (!succ || JSON.stringify(succ) !== JSON.stringify(live)) {
    undoStack.splice(undoPos + 1, 0, live);
    if (undoStack.length > UNDO_MAX * 2 && undoPos > 0) { undoStack.shift(); undoPos--; }
  }
  restoreState(entry);
  undoPos--;
}

function editorRedo() {
  if (undoPos + 2 >= undoStack.length) return;
  undoPos++;
  restoreState(undoStack[undoPos + 1]);
}

const PREDEFINED_TAGS = ['landmark', 'colony', 'settlement', 'port', 'uninhabited', 'destroyed', 'hostile', 'homeworld', 'ringed', 'picturesque'];

function markDirty() {
  lsSet('mommyship-galaxy-editor-ts', String(Date.now()));
  if (editorDirty) return;
  editorDirty = true;
  const btn = document.getElementById('ed-export-nav');
  if (btn) btn.classList.add('dirty');
  /* Warn before leaving with unexported changes */
  window.onbeforeunload = (e) => {
    e.preventDefault();
    return 'Your changes are saved locally but NOT exported!';
  };
}

/* Canonical subtype lists */
const PLANET_SUBTYPE_NAMES = PLANET_SUBTYPES.map(s => s.name);
const SUBTYPES = {
  star: ['red-dwarf', 'orange-dwarf', 'yellow-dwarf', 'yellow-subgiant', 'blue-giant', 'red-giant', 'red-supergiant', 'white-dwarf', 'brown-dwarf', 'wolf-rayet', 'pulsar', 'binary'],
  planet: [...PLANET_SUBTYPE_NAMES, 'constructed'],
  moon: [...PLANET_SUBTYPE_NAMES, 'constructed'],
  station: ['port', 'military', 'recreation', 'science', 'fueling'],
  belt: ['constructed'],
  megastructure: ['constructed'],
  /* Not selectable in v1 — included as canonical reference for future Place mode */
  anomaly: ['black-hole', 'grav-lensing', 'fast-radio-bursts', 'gamma-rays', 'cosmic-void', 'rogue-planet', 'wormhole', 'white-hole', 'rift'],
  nebula: ['emission', 'reflection', 'dark', 'planetary', 'supernova-remnants', 'molecular-cloud', 'Bok-globules', 'Wolf-Rayet']
};

const CLASSES = ['S', 'A', 'B', 'C', 'D', 'U', 'X'];

/* MK classification dropdown data */
/* Ordered coldest → hottest, then exotic/rare at the end */
const MK_TYPES = [
  { value: 'Y', label: 'Y — Brown Dwarf (icy)' },
  { value: 'T', label: 'T — Brown Dwarf (cold)' },
  { value: 'L', label: 'L — Brown Dwarf (cool)' },
  { value: 'M', label: 'M — Red Dwarf' },
  { value: 'K', label: 'K — Orange' },
  { value: 'G', label: 'G — Yellow (Sol-like)' },
  { value: 'F', label: 'F — Yellow-White' },
  { value: 'A', label: 'A — White' },
  { value: 'B', label: 'B — Blue-White' },
  { value: 'O', label: 'O — Blue' },
  { value: 'C', label: 'C — Carbon Star' },
  { value: 'WN', label: 'WN — Wolf-Rayet (nitrogen)' },
  { value: 'WC', label: 'WC — Wolf-Rayet (carbon)' },
  { value: 'WO', label: 'WO — Wolf-Rayet (oxygen)' },
  { value: 'DA', label: 'DA — White Dwarf (remnant)' },
  { value: 'DB', label: 'DB — White Dwarf (He)' },
  { value: 'SD', label: 'SD — Subdwarf' },
  { value: 'TT', label: 'TT — T Tauri (protostar)' },
  { value: 'PSR', label: 'PSR — Pulsar' },
];

/* Types that use numeric subclass 0–9 */
const MK_HAS_SUBCLASS = new Set(['O','B','A','F','G','K','M','L','T','Y','C','WN','WC','WO','DA','DB']);
/* Types that use luminosity class I–V */
const MK_HAS_LUMINOSITY = new Set(['O','B','A','F','G','K','M','L','T','Y','C']);

const MK_LUMINOSITIES = [
  { value: 'I', label: 'I — Supergiant' },
  { value: 'II', label: 'II — Bright Giant' },
  { value: 'III', label: 'III — Giant' },
  { value: 'IV', label: 'IV — Subgiant' },
  { value: 'V', label: 'V — Main Sequence' },
];

/* Human-readable MK descriptor for header: "K5V" → "Orange Dwarf" */
const MK_COLOR_NAMES = {
  O: 'Blue', B: 'Blue-White', A: 'White', F: 'Yellow-White',
  G: 'Yellow', K: 'Orange', M: 'Red',
  L: 'Brown Dwarf', T: 'Brown Dwarf', Y: 'Brown Dwarf',
  C: 'Carbon Star', WN: 'Wolf-Rayet', WC: 'Wolf-Rayet', WO: 'Wolf-Rayet',
  DA: 'White Dwarf', DB: 'White Dwarf', SD: 'Subdwarf',
  TT: 'T Tauri', PSR: 'Pulsar',
};
const MK_LUM_NAMES = { I: 'Supergiant', II: 'Bright Giant', III: 'Giant', IV: 'Subgiant', V: 'Dwarf' };
/* Approximate display colors for MK types — matches star-params atmoColor palette */
const MK_DISPLAY_COLORS = {
  O: '#99bbff', B: '#aaccff', A: '#eeeeff', F: '#ffffee',
  G: '#ffee88', K: '#ffaa44', M: '#ff6633',
  L: '#cc4422', T: '#994433', Y: '#664422',
  C: '#ff3322', WN: '#9933cc', WC: '#9933cc', WO: '#9933cc',
  DA: '#eeeeff', DB: '#eeeeff', SD: '#aabbcc',
  TT: '#ffcc66', PSR: '#aaddff',
};
function mkDescriptor(raw) {
  if (!raw) return '';
  const parsed = parseMKDropdown(raw);
  if (!parsed.type) return raw.toUpperCase();
  const color = MK_COLOR_NAMES[parsed.type] || parsed.type;
  /* Types that are self-describing (no luminosity suffix needed) */
  if (['L','T','Y','C','WN','WC','WO','DA','DB','TT','PSR','SD'].includes(parsed.type)) return color;
  const lum = MK_LUM_NAMES[parsed.lum] || '';
  return lum ? (color + ' ' + lum) : color;
}

/* Parse existing spectralClass string into dropdown values */
function parseMKDropdown(raw) {
  if (!raw) return { type: '', sub: '', lum: '' };
  const s = raw.trim().toUpperCase();
  if (s === 'PSR') return { type: 'PSR', sub: '', lum: '' };
  if (s.startsWith('TT')) return { type: 'TT', sub: '', lum: '' };
  if (s.startsWith('SD')) {
    const inner = parseMKDropdown(s.slice(2));
    return { type: 'SD', sub: inner.sub, lum: inner.lum };
  }
  /* Two-letter prefixes: WN, WC, WO, DA, DB */
  for (const prefix of ['WN', 'WC', 'WO', 'DA', 'DB']) {
    if (s.startsWith(prefix)) {
      const rest = s.slice(prefix.length);
      const digit = rest.match(/[0-9]/);
      return { type: prefix, sub: digit ? digit[0] : '', lum: '' };
    }
  }
  /* Standard single-letter type */
  const letter = s.charAt(0);
  const digit = s.match(/[0-9]/);
  const lumMatch = s.match(/(I{1,3}|IV|V)$/);
  return { type: letter, sub: digit ? digit[0] : '', lum: lumMatch ? lumMatch[0] : '' };
}

/* Build subclass <option> HTML based on spectral type */
function mkSubclassOptions(type, selected) {
  if (!type || !MK_HAS_SUBCLASS.has(type)) return '<option value="">--</option>';
  let html = '<option value="">--</option>';
  for (let i = 0; i <= 9; i++) {
    html += '<option value="' + i + '"' + (String(i) === String(selected) ? ' selected' : '') + '>' + i + '</option>';
  }
  return html;
}

/* Build luminosity <option> HTML based on spectral type */
function mkLumOptions(type, selected) {
  if (!type || !MK_HAS_LUMINOSITY.has(type)) return '<option value="">--</option>';
  let html = '<option value="">--</option>';
  MK_LUMINOSITIES.forEach(l => {
    html += '<option value="' + l.value + '"' + (l.value === selected ? ' selected' : '') + '>' + l.label + '</option>';
  });
  return html;
}

/* Assemble spectralClass string from dropdown values */
function assembleMK(type, sub, lum) {
  if (!type) return null;
  if (type === 'PSR' || type === 'TT') return type;
  let result = type;
  if (sub !== '') result += sub;
  if (lum && MK_HAS_LUMINOSITY.has(type)) result += lum;
  return result;
}
const SIZE_NAMES = ['XXXS', 'XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL'];

/* Build a <select> dropdown */
function edSelect(name, value, options, disabled) {
  let html = '<select class="gx-ed-select" data-field="' + escapeHtml(name) + '"' + (disabled ? ' disabled' : '') + '>';
  options.forEach(opt => {
    const selected = opt === value ? ' selected' : '';
    html += '<option value="' + escapeHtml(opt) + '"' + selected + '>' + escapeHtml(opt || 'None') + '</option>';
  });
  html += '</select>';
  return html;
}

/* Collect every tag used across all bodies + predefined list */
function getAllTags() {
  const set = new Set(PREDEFINED_TAGS);
  for (const b of Object.values(ctx.galaxyData.bodies)) {
    if (b.tags) b.tags.forEach(t => set.add(t));
  }
  return Array.from(set).sort();
}

/* Editor panel content */
function buildEditorPanel(body, id) {
  const stats = body.stats || {};
  const vis = body.visual || {};
  const isUneditable = body.type === 'anomaly' || body.type === 'nebula';
  const subtypeList = SUBTYPES[body.type] || [];

  /* Faction + zone dropdown options */
  const factionOpts = [''].concat(Object.keys(ctx.galaxyData.factions));
  const factionLabels = { '': 'None' };
  for (const [k, v] of Object.entries(ctx.galaxyData.factions)) factionLabels[k] = v.name;

  const zoneOpts = [''].concat(Object.keys(ctx.galaxyData.zones));
  const zoneLabels = { '': 'None' };
  for (const [k, v] of Object.entries(ctx.galaxyData.zones)) zoneLabels[k] = v.name;

  /* Size slider step — find index of current size */
  const curSize = (stats.size || '').toUpperCase();
  const sizeIdx = SIZE_NAMES.indexOf(curSize);

  let html = '';

  /* Collapsible section helper — open state persisted per session */
  function secOpen(key) {
    const stored = sessionStorage.getItem('gx-ed-' + key);
    if (stored != null) return stored === '1';
    return true;
  }
  function sec(label, key) {
    return '<details class="gx-ed-section gx-ed-details" data-sec="' + key + '"' + (secOpen(key) ? ' open' : '') + '>' +
      '<summary class="gx-ed-section-label gx-ed-summary">' + label + '</summary>';
  }
  const secEnd = '</details>';

  /* Identity section */
  html += sec('Identity', 'identity');
  html += '<div class="gx-ed-field" data-tooltip="Display name for labels &amp; Spoogle Search"><label>Name</label><input class="gx-ed-input" data-field="name" value="' + escapeHtml(body.name) + '"></div>';
  html += '<div class="gx-ed-field" data-tooltip="Informative descriptor shown below the name"><label>Subtitle</label><input class="gx-ed-input" data-field="subtitle" value="' + escapeHtml(body.subtitle) + '" placeholder="optional descriptor"></div>';

  /* Type dropdown */
  html += '<div class="gx-ed-field" data-tooltip="Body classification; changing type resets subtype"><label>Type</label>';
  html += edSelect('type', body.type, ['star', 'planet', 'moon', 'station', 'belt', 'megastructure', 'anomaly', 'nebula'], false);
  html += '</div>';

  /* Subtype dropdown — hidden for stars (MK classification handles it), disabled for anomaly/nebula */
  if (body.type !== 'star') {
    html += '<div class="gx-ed-field" data-tooltip="Determines visual appearance &amp; slider parameters"><label>Subtype</label>';
    html += edSelect('subtype', body.subtype || '', [''].concat(subtypeList), isUneditable);
    html += '</div>';
  }

  html += '<div class="gx-ed-field" data-tooltip="Safety/vibe rating; no visuals, but stations inherit as subtitle"><label>Class</label>';
  /* Class lives in two places historically; stats.class is the newer home */
  html += edSelect('stats.class', stats.class ?? body.class ?? '', [''].concat(CLASSES), false);
  html += '</div>';

  html += '<div class="gx-ed-field" data-tooltip="Political/corporate allegiance; sets default distant color"><label>Faction</label>';
  html += '<select class="gx-ed-select" data-field="factionId">';
  factionOpts.forEach(k => {
    const sel = k === (body.factionId || '') ? ' selected' : '';
    html += '<option value="' + escapeHtml(k) + '"' + sel + '>' + escapeHtml(factionLabels[k]) + '</option>';
  });
  html += '</select></div>';

  html += '<div class="gx-ed-field" data-tooltip="Galactic region this celestial body belongs to"><label>Zone</label>';
  html += '<select class="gx-ed-select" data-field="zoneId">';
  zoneOpts.forEach(k => {
    const sel = k === (body.zoneId || '') ? ' selected' : '';
    html += '<option value="' + escapeHtml(k) + '"' + sel + '>' + escapeHtml(zoneLabels[k]) + '</option>';
  });
  html += '</select></div>';

  /* MK Spectral Class — only for stars */
  const isStar = body.type === 'star';
  if (isStar) {
    const mkParsed = parseMKDropdown(body.spectralClass || '');
    html += '<div class="gx-ed-field" data-tooltip="Morgan-Keenan (MK) classification: Letter = temperature class (Y coldest → O hottest), Number = subclass (0 hottest → 9 coolest), Roman Numeral = luminosity (I supergiant → V main sequence)"><label>Spectral</label>';
    html += '<div class="gx-ed-mk-row">';
    html += '<select class="gx-ed-select gx-ed-mk-type" id="ed-mk-type">';
    html += '<option value="">--</option>';
    MK_TYPES.forEach(t => {
      html += '<option value="' + t.value + '"' + (t.value === mkParsed.type ? ' selected' : '') + '>' + t.label + '</option>';
    });
    html += '</select>';
    html += '<select class="gx-ed-select gx-ed-mk-sub" id="ed-mk-sub">';
    html += mkSubclassOptions(mkParsed.type, mkParsed.sub);
    html += '</select>';
    html += '<select class="gx-ed-select gx-ed-mk-lum" id="ed-mk-lum">';
    html += mkLumOptions(mkParsed.type, mkParsed.lum);
    html += '</select>';
    html += '</div></div>';
  }

  html += secEnd;

  const meta = editorSystems?.getBodyMeta(id);

  /* AUTO button helper — always visible, bright when auto, dim when overridden */
  function autoBtn(elId, isAuto) {
    return '<button class="gx-ed-auto-btn' + (isAuto ? ' active' : '') + '" id="' + elId + '-auto">AUTO</button>';
  }

  /* Orbit section — hidden for free-floating bodies (depth 0, no parent) */
  const hasOrbit = body.parentId || (meta && meta.depth > 0);
  if (hasOrbit) {
    html += sec('Orbit', 'orbit');

    /* Parent body — auto-suggest text input */
    const parentName = body.parentId ? (ctx.galaxyData.bodies[body.parentId]?.name || body.parentId) : '';
    html += '<div class="gx-ed-field" data-tooltip="Body this one orbits; empty = top-level/free-floating"><label>Parent</label>';
    html += '<div style="position:relative;flex:1;min-width:0">';
    html += '<input class="gx-ed-input" id="ed-parent-input" value="' + escapeHtml(parentName) + '" placeholder="none (root body)">';
    html += '<div class="gx-ed-autocomplete" id="ed-parent-autocomplete"></div>';
    html += '</div></div>';

    const computedA = meta?.orbital?.a;
    const computedIncl = meta?.orbital?.incl != null ? +(meta.orbital.incl * 180 / Math.PI).toFixed(1) : null;
    const computedE = meta?.orbital?.e != null ? +meta.orbital.e.toFixed(2) : null;

    const computedOrder = meta?.computedOrder;
    const orderIsAuto = body.orbital?.order == null;
    const orderDisplay = orderIsAuto ? (computedOrder ?? '') : body.orbital.order;
    html += '<div class="gx-ed-field" data-tooltip="Position in orbital sequence; lower = closer to parent"><label>Order</label>';
    html += '<input type="number" class="gx-ed-number" id="ed-orbit-order" min="1" value="' + escapeHtml(orderDisplay) + '">';
    if (computedOrder != null) html += autoBtn('ed-orbit-order', orderIsAuto);
    html += '</div>';

    /* Orbital sliders with AUTO buttons */
    function orbSlider(label, elId, explicit, computed, min, max, step, fmt, tip) {
      const isAuto = explicit == null;
      const val = isAuto ? (computed ?? (max - min) / 2) : explicit;
      html += '<div class="gx-ed-field"' + (tip ? ' data-tooltip="' + tip.replace(/"/g, '&quot;') + '"' : '') + '><label>' + label + '</label>';
      html += '<div class="gx-ed-slider-wrap">';
      html += '<input type="range" class="gx-ed-slider" id="' + elId + '" min="' + min + '" max="' + max + '" step="' + step + '" value="' + escapeHtml(val) + '">';
      html += '<span class="gx-ed-slider-val" id="' + elId + '-val">' + fmt(val) + '</span>';
      html += autoBtn(elId, isAuto);
      html += '</div></div>';
    }
    orbSlider('Distance', 'ed-orbit-radius', body.orbital?.a, computedA, 0, 60, 0.1,
      v => (+v).toFixed(1), 'Orbital radius in map units (1u = 69ly)');
    orbSlider('Eccentricity', 'ed-orbit-ecc', body.orbital?.e, computedE, 0, 0.99, 0.01,
      v => (+v).toFixed(2), 'Orbit shape; 0 = circle, 0.99 = silly ellipse');
    orbSlider('Tilt', 'ed-orbit-incl', body.orbital?.incl, computedIncl, 0, 180, 1,
      v => Math.round(v) + '\u00B0', 'Incline of orbital plane relative to parent');
    /* Speed slider — inverted: low period = fast, slider left = slow, right = fast */
    const computedPeriod = meta?.orbital?.period ?? 60;
    const explicitPeriod = body.orbital?.period;
    const speedVal = explicitPeriod ?? computedPeriod;
    const speedIsAuto = explicitPeriod == null;
    const fmtSpeed = v => {
      if (v <= 5) return 'Dizzying';
      if (v >= 200) return 'Sluggish';
      return '';
    };
    html += '<div class="gx-ed-field" data-tooltip="How fast the sucker goes round \'n\' round"><label>Rev. Speed</label>';
    html += '<div class="gx-ed-slider-wrap">';
    html += '<input type="range" class="gx-ed-slider" id="ed-orbit-speed" min="5" max="200" step="1" value="' + (205 - speedVal) + '">';
    html += '<span class="gx-ed-slider-val" id="ed-orbit-speed-val">' + (fmtSpeed(speedVal) || '') + '</span>';
    html += autoBtn('ed-orbit-speed', speedIsAuto);
    html += '</div></div>';

    html += secEnd;
  }

  /* Visuals section */
  html += sec('Visuals', 'visuals');

  /* Size slider — hidden for stars (they use MK spectral radius) */
  if (!isStar) {
    html += '<div class="gx-ed-field" data-tooltip="Display scale from XXXS\u2013XXXL"><label>Size</label>';
    html += '<div class="gx-ed-slider-wrap">';
    html += '<input type="range" class="gx-ed-slider" data-field="stats.size" min="0" max="8" step="1" value="' + (sizeIdx >= 0 ? sizeIdx : 4) + '">';
    html += '<span class="gx-ed-size-label">' + (sizeIdx >= 0 ? SIZE_NAMES[sizeIdx] : 'M') + '</span>';
    html += '</div></div>';
  }

  /* Axial tilt — body's spin axis, not orbital (stars don't have per-body spin yet) */
  if (!isStar) {
    const axialTilt = body.axialTilt;
    const computedTilt = meta?.computedAxialTilt;
    const tiltIsAuto = axialTilt == null;
    const tiltDisplay = tiltIsAuto && computedTilt != null ? computedTilt : (axialTilt ?? 0);
    html += '<div class="gx-ed-field" data-tooltip="Spin axis angle; tilts/rotates the body\'s poles"><label>Axial Tilt</label>';
    html += '<div class="gx-ed-slider-wrap">';
    html += '<input type="range" class="gx-ed-slider" id="ed-axial-tilt" min="0" max="180" step="1" value="' + escapeHtml(tiltDisplay) + '">';
    html += '<span class="gx-ed-slider-val" id="ed-axial-tilt-val">' + Math.round(tiltDisplay) + '\u00B0</span>';
    html += autoBtn('ed-axial-tilt', tiltIsAuto);
    html += '</div></div>';
  }

  /* Rot. Speed — planets/moons/stations only (stars don't have per-body spin yet) */
  if (!isStar) {
  const computedSpin = meta?.computedSpinSpeed;
  const explicitSpin = vis.spinSpeed;
  const spinIsAuto = explicitSpin == null;
  const spinDisplay = spinIsAuto ? (computedSpin ?? 0.1) : explicitSpin;
  const fmtSpin = v => {
    const n = +v;
    if (Math.abs(n) < 0.005) return 'Stopped';
    return (n > 0 ? '+' : '') + n.toFixed(2);
  };
  html += '<div class="gx-ed-field" data-tooltip="Axial spin rate; negative = reverse direction, 0 = tidally locked"><label>Rot. Speed</label>';
  html += '<div class="gx-ed-slider-wrap">';
  html += '<input type="range" class="gx-ed-slider" id="ed-spin-speed" min="-0.5" max="0.5" step="0.01" value="' + escapeHtml(spinDisplay) + '">';
  html += '<span class="gx-ed-slider-val" id="ed-spin-speed-val">' + (spinIsAuto ? '' : fmtSpin(spinDisplay)) + '</span>';
  html += autoBtn('ed-spin-speed', spinIsAuto);
  html += '</div></div>';
  }

  /* Visual parameter sliders — non-stars only */
  if (!isStar) {
    /* Visual slider helper — continuous range with label showing current value */
    function visSlider(label, elId, val, min, max, step, fmt, tip) {
      const isAuto = val == null;
      const v = isAuto ? (min + max) / 2 : val;
      const display = isAuto ? '' : fmt(v);
      html += '<div class="gx-ed-field"' + (tip ? ' data-tooltip="' + tip.replace(/"/g, '&quot;') + '"' : '') + '><label>' + label + '</label>';
      html += '<div class="gx-ed-slider-wrap">';
      html += '<input type="range" class="gx-ed-slider" id="' + elId + '" min="' + min + '" max="' + max + '" step="' + step + '" value="' + escapeHtml(v) + '">';
      html += '<span class="gx-ed-slider-val" id="' + elId + '-val">' + display + '</span>';
      html += autoBtn(elId, isAuto);
      html += '</div></div>';
    }
    const fmtPct = v => Math.round(v * 100) + '%';
    const fmtTemp = v => {
      if (v <= 0.01 || v >= 0.99) return "Don't Bother";
      const celsius = -270 + v * 1770;
      const fahr = celsius * 9 / 5 + 32;
      return celsius.toFixed(1) + '\u00B0C/' + Math.round(fahr) + '\u00B0F';
    };
    const fmtAtmo = v => (+v).toFixed(1);

    const sub = body.subtype || '';
    if (sub === 'rocky' || sub === 'ocean') {
      visSlider('Ocean Level', 'ed-ocean-level', vis.oceanLevel, 0, 1, 0.01, fmtPct,
        'Water coverage; 0 = Arrakis, 1 = Waterworld');
    }
    visSlider('Avg. Temp', 'ed-temperature', vis.temperature, 0, 1, 0.01, fmtTemp,
      'Shifts biome palette warm/cool; affects terrain color &amp; ice');
    visSlider('Atmosphere', 'ed-atmo-intensity', vis.atmosphereIntensity, 0, 2, 0.05, fmtAtmo,
      'Atmospheric glow ring brightness; 0 = no atmo, 2 = thick haze');
    visSlider('Roughness', 'ed-roughness', vis.roughness, 0, 1, 0.01, fmtPct,
      'Surface roughness; 0 = polished, 1 = matte');
    visSlider('Metalness', 'ed-metalness', vis.metalness, 0, 1, 0.01, fmtPct,
      'Metallic sheen; 0 = dirt, 1 = shiny as hell, but WARNING: high values darken the surface!');
  }

  /* Color — stars use MK-derived color (not editable), everything else gets the picker */
  const mkParsedType = isStar ? parseMKDropdown(body.spectralClass || '').type : '';
  const mkColor = mkParsedType ? (MK_DISPLAY_COLORS[mkParsedType] || '') : '';
  if (isStar) {
    const starColor = mkColor || '#aaaaaa';
    html += '<div class="gx-ed-field"><label>Color</label>';
    html += '<span class="gx-ed-color-swatch" style="background:' + starColor + '"></span>';
    html += '<span class="gx-ed-star-hex" id="ed-star-hex" title="Click to copy">' + starColor + '</span>';
    html += '<span class="gx-p-muted" style="font-size:9.5pt">(set by MK type)</span>';
    html += '</div>';
  } else {
    const hasExplicitColor = !!vis.color;
    const curColor = vis.color || '';
    const swatchStyle = curColor
      ? 'background:' + escapeHtml(curColor)
      : 'background:linear-gradient(135deg,#f00,#ff0,#0f0,#0ff,#00f,#f0f)';
    const colorLabel = escapeHtml(curColor || 'Not Set');
    html += '<div class="gx-ed-field" data-tooltip="Base color anchor for the terrain palette"><label>Color</label>';
    html += '<div class="gx-ed-color-field" id="ed-color-toggle">';
    html += '<span class="gx-ed-color-swatch" id="ed-color-swatch" style="' + swatchStyle + '"></span>';
    html += '<span class="gx-ed-color-hex' + (hasExplicitColor ? '' : ' gx-p-muted') + '" id="ed-color-hex">' + colorLabel + '</span>';
    html += autoBtn('ed-color', !hasExplicitColor);
    html += '</div></div>';

    /* Expandable color picker */
    html += '<div class="gx-ed-color-picker" id="ed-color-picker">';
    html += '<div class="gx-ed-color-picker-inner">';
    html += '<div class="gx-ed-sv-square" id="ed-sv-square"><div class="gx-ed-sv-cursor" id="ed-sv-cursor"></div></div>';
    html += '<div class="gx-ed-hue-bar" id="ed-hue-bar"><div class="gx-ed-hue-cursor" id="ed-hue-cursor"></div></div>';
    const pickerColor = escapeHtml(curColor || '#888888');
    html += '<div class="gx-ed-hex-row"><span class="gx-ed-hex-preview" id="ed-hex-preview" style="background:' + pickerColor + '"></span>';
    html += '<input class="gx-ed-hex-input" id="ed-hex-input" value="' + pickerColor + '" maxlength="7"></div>';
    html += '</div></div>';

    /* Atmosphere tint color — second picker */
    const atmoColor = vis.atmosphereTint || '';
    const atmoSwatchStyle = atmoColor
      ? 'background:' + escapeHtml(atmoColor)
      : 'background:linear-gradient(135deg,#88cc22,#4488ff,#cc44ff)';
    const atmoLabel = escapeHtml(atmoColor || 'Auto');
    html += '<div class="gx-ed-field" data-tooltip="Atmosphere glow ring color override; auto-picks from subtype"><label>Atmo Tint</label>';
    html += '<div class="gx-ed-color-field" id="ed-atmo-toggle">';
    html += '<span class="gx-ed-color-swatch" id="ed-atmo-swatch" style="' + atmoSwatchStyle + '"></span>';
    html += '<span class="gx-ed-color-hex' + (atmoColor ? '' : ' gx-p-muted') + '" id="ed-atmo-hex">' + atmoLabel + '</span>';
    html += autoBtn('ed-atmo', !atmoColor);
    html += '</div></div>';
    html += '<div class="gx-ed-color-picker" id="ed-atmo-picker">';
    html += '<div class="gx-ed-color-picker-inner">';
    html += '<div class="gx-ed-sv-square" id="ed-atmo-sv"><div class="gx-ed-sv-cursor" id="ed-atmo-sv-cursor"></div></div>';
    html += '<div class="gx-ed-hue-bar" id="ed-atmo-hue"><div class="gx-ed-hue-cursor" id="ed-atmo-hue-cursor"></div></div>';
    const atmoPickerColor = escapeHtml(atmoColor || '#88cc22');
    html += '<div class="gx-ed-hex-row"><span class="gx-ed-hex-preview" id="ed-atmo-preview" style="background:' + atmoPickerColor + '"></span>';
    html += '<input class="gx-ed-hex-input" id="ed-atmo-hex-input" value="' + atmoPickerColor + '" maxlength="7"></div>';
    html += '</div></div>';
  }

  html += secEnd;

  /* Stats section — pop/hab hidden for stars */
  if (!isStar) {
    html += sec('Stats', 'stats');
    html += '<div class="gx-ed-field"><label>Population</label><input type="number" class="gx-ed-number" data-field="stats.population" min="0" value="' + escapeHtml(stats.population != null ? stats.population : '') + '" placeholder="0"></div>';
    const habVal = stats.habitability ?? 0;
    html += '<div class="gx-ed-field" data-tooltip="Livability score; 0 = lethal, 100 = paradise"><label>Habitability</label>';
    html += '<div class="gx-ed-slider-wrap">';
    html += '<input type="range" class="gx-ed-slider" id="ed-habitability" min="0" max="100" step="1" value="' + escapeHtml(habVal) + '">';
    html += '<span class="gx-ed-slider-val" id="ed-habitability-val">' + escapeHtml(habVal) + '%</span>';
    html += '</div></div>';
    html += secEnd;
  }

  /* Tags section */
  html += sec('Tags', 'tags');
  html += '<div class="gx-ed-tag-wrap" id="ed-tag-wrap">';
  (body.tags || []).forEach(t => {
    const et = escapeHtml(t);
    html += '<span class="gx-ed-tag-pill" data-tag="' + et + '">' + et + ' <span class="gx-ed-tag-remove">x</span></span>';
  });
  html += '<span class="gx-ed-tag-add"><input class="gx-ed-tag-input" id="ed-tag-input" placeholder="+ add tag"></span>';
  html += '</div>';

  /* Checkboxes */
  html += '<div class="gx-ed-checkbox-row">';
  html += '<label><input type="checkbox" data-field="stats.toxic"' + (stats.toxic ? ' checked' : '') + '> Toxic</label>';
  html += '<label><input type="checkbox" data-field="hasFuddruckers"' + (body.hasFuddruckers ? ' checked' : '') + '> Has Fuddruckers</label>';
  html += '</div>' + secEnd;

  /* Text fields — default closed unless body has content */
  const hasText = body.description || body.notes;
  html += '<details class="gx-ed-section gx-ed-details" data-sec="text"' +
    (secOpen('text') || hasText ? ' open' : '') + '>';
  html += '<summary class="gx-ed-section-label gx-ed-summary">Text</summary>';
  html += '<div class="gx-ed-field" style="align-items:flex-start"><label style="padding-top:6px">Description</label>';
  html += '<textarea class="gx-ed-textarea" data-field="description" rows="4">' + escapeHtml(body.description) + '</textarea></div>';
  html += '<div class="gx-ed-field" style="align-items:flex-start"><label style="padding-top:6px">Notes</label>';
  html += '<textarea class="gx-ed-textarea" data-field="notes" rows="3">' + escapeHtml(body.notes) + '</textarea></div>';
  html += '</details>';

  /* Actions */
  html += '<div class="gx-ed-actions">';
  html += '<button class="gx-ed-btn gx-ed-btn-danger" id="ed-delete">Delete</button>';
  html += '<span class="spacer"></span>';
  html += '<button class="gx-ed-btn" id="ed-revert">Revert</button>';
  html += '</div>';

  return html;
}

/* Build nothing-selected state for editor mode */
function buildEditorEmpty() {
  const bodyCount = Object.keys(ctx.galaxyData.bodies).length;
  const factionCount = Object.keys(ctx.galaxyData.factions).length;
  let html = '<div class="gx-ed-empty">';
  html += '<div class="gx-ed-empty-stat">' + bodyCount + ' bodies</div>';
  html += '<div class="gx-ed-empty-stat">' + factionCount + ' factions</div>';
  html += '<div style="margin:16px 0;color:var(--gx-text-dim)">Click a body to edit its properties</div>';
  html += '<div class="gx-ed-actions" style="justify-content:center;border:none;margin:0;padding:0">';
  html += '<button class="gx-ed-btn" id="ed-revert">Revert</button>';
  html += '</div></div>';
  return html;
}

/* HSL ↔ hex conversion for the color picker */
function hexToHsl(hex) {
  let r = parseInt(hex.slice(1, 3), 16) / 255;
  let g = parseInt(hex.slice(3, 5), 16) / 255;
  let b = parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0, l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    else if (max === g) h = ((b - r) / d + 2) / 6;
    else h = ((r - g) / d + 4) / 6;
  }
  return [h * 360, s * 100, l * 100];
}

function hslToHex(h, s, l) {
  h /= 360; s /= 100; l /= 100;
  let r, g, b;
  if (s === 0) { r = g = b = l; }
  else {
    const hue2rgb = (p, q, t) => {
      if (t < 0) t += 1; if (t > 1) t -= 1;
      if (t < 1/6) return p + (q - p) * 6 * t;
      if (t < 1/2) return q;
      if (t < 2/3) return p + (q - p) * (2/3 - t) * 6;
      return p;
    };
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r = hue2rgb(p, q, h + 1/3);
    g = hue2rgb(p, q, h);
    b = hue2rgb(p, q, h - 1/3);
  }
  const toHex = v => { const h = Math.round(v * 255).toString(16); return h.length === 1 ? '0' + h : h; };
  return '#' + toHex(r) + toHex(g) + toHex(b);
}

/* Wire editor field events after panel HTML is inserted */
function wireEditorEvents(id) {
  const body = ctx.galaxyData.bodies[id];
  if (!body) return;

  /* Capture undo snapshot once per edit burst (1s debounce) */
  let undoSnapshotPending = true;
  let undoDebounce = 0;
  function captureUndo() {
    if (undoSnapshotPending) { pushUndo(id); undoSnapshotPending = false; }
    clearTimeout(undoDebounce);
    undoDebounce = setTimeout(() => { undoSnapshotPending = true; }, 1000);
  }

  /* autosave() last: a storage quota throw must not take rebuildMarkers/markDirty down with it */
  const save = () => { if (editorSystems) { editorSystems.rebuildMarkers(); markDirty(); editorSystems.autosave(); } };
  /* Debounced save — writes data immediately but delays expensive rebuildMarkers for spinner hold */
  let saveTimer = 0;
  const debouncedSave = () => {
    if (!editorSystems) return;
    editorSystems.autosave();
    markDirty();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => editorSystems.rebuildMarkers(), 150);
  };
  /* Lightweight single-body rebake — updates paramsCache then rebuilds markers to pick up new sizes */
  const rebakeVisuals = () => { if (editorSystems) scheduleRebake(id); };

  /* Star hex — click to copy */
  const starHex = document.getElementById('ed-star-hex');
  if (starHex) {
    starHex.addEventListener('click', () => {
      navigator.clipboard.writeText(starHex.textContent).then(() => {
        const orig = starHex.textContent;
        starHex.textContent = 'Copied!';
        setTimeout(() => { starHex.textContent = orig; }, 1200);
      });
    });
  }

  /* Text + select fields */
  document.querySelectorAll('.gx-ed-input, .gx-ed-select, .gx-ed-textarea, .gx-ed-number').forEach(el => {
    const field = el.dataset.field;
    if (!field) return;
    el.addEventListener('input', () => {
      captureUndo();
      let val = el.value;
      if (el.type === 'number') val = val === '' ? undefined : Number(val);

      /* Write to the correct nested path */
      if (field.startsWith('stats.')) {
        body.stats = body.stats || {};
        const key = field.slice(6);
        if (val === undefined || val === '') delete body.stats[key];
        else body.stats[key] = val;
        /* Station subtitles read the top-level `class`; keep both copies in step */
        if (key === 'class') {
          if (val === undefined || val === '') delete body.class;
          else body.class = val;
        }
      } else if (field === 'factionId' || field === 'zoneId') {
        body[field] = val || null;
      } else if (field === 'name') {
        if (!val) return;
        body.name = val;
      } else {
        body[field] = (field === 'description' || field === 'notes' || field === 'subtitle') ? val : (val || '');
      }
      /* Textareas (description/notes) defer save to blur — no visible UI to update mid-type */
      if (el.tagName === 'TEXTAREA') {
        if (editorSystems) { editorSystems.autosave(); markDirty(); }
      } else if (el.type === 'number') debouncedSave();
      else save();

      /* Live-update header for identity fields */
      if (field === 'name' || field === 'subtitle' || field === 'type' || field === 'subtype') {
        updatePanelHeader(body);
      }

      /* Trigger atlas rebake for visual-affecting fields */
      if (field === 'type' || field === 'subtype') rebakeVisuals();

      /* Update subtype dropdown when type changes — clear stale subtype from data model */
      if (field === 'type') {
        const subSel = document.querySelector('[data-field="subtype"]');
        if (subSel) {
          const isLocked = val === 'anomaly' || val === 'nebula';
          subSel.disabled = isLocked;
          const newList = SUBTYPES[val] || [];
          subSel.innerHTML = '<option value="">None</option>' +
            newList.map(s => '<option value="' + escapeHtml(s) + '">' + escapeHtml(s) + '</option>').join('');
          body.subtype = '';
          save();
        }
      }
    });
    /* Full rebuild on textarea blur — deferred during typing to avoid hitching */
    if (el.tagName === 'TEXTAREA') {
      el.addEventListener('blur', () => save());
    }
  });

  /* MK spectral class cascading dropdowns */
  const mkType = document.getElementById('ed-mk-type');
  const mkSub = document.getElementById('ed-mk-sub');
  const mkLum = document.getElementById('ed-mk-lum');
  if (mkType && mkSub && mkLum) {
    function applyMK() {
      captureUndo();
      body.spectralClass = assembleMK(mkType.value, mkSub.value, mkLum.value);
      save();
      rebakeVisuals();
      updatePanelHeader(body);
    }
    mkType.addEventListener('change', () => {
      mkSub.innerHTML = mkSubclassOptions(mkType.value, '');
      mkLum.innerHTML = mkLumOptions(mkType.value, '');
      mkSub.disabled = !MK_HAS_SUBCLASS.has(mkType.value);
      mkLum.disabled = !MK_HAS_LUMINOSITY.has(mkType.value);
      applyMK();
    });
    mkSub.addEventListener('change', applyMK);
    mkLum.addEventListener('change', applyMK);
  }

  /* Size slider */
  const slider = document.querySelector('[data-field="stats.size"]');
  const sizeLabel = document.querySelector('.gx-ed-size-label');
  if (slider) {
    slider.addEventListener('input', () => {
      captureUndo();
      const idx = parseInt(slider.value, 10);
      const name = SIZE_NAMES[idx];
      if (sizeLabel) sizeLabel.textContent = name;
      body.stats = body.stats || {};
      body.stats.size = name;
      save();
      rebakeVisuals();
    });
  }

  /* Visual parameter sliders — write to body.visual, debounce rebake */
  function wireVisSlider(elId, key, parser, fmt) {
    const el = document.getElementById(elId);
    if (!el) return;
    const valLabel = document.getElementById(elId + '-val');
    const autoEl = document.getElementById(elId + '-auto');
    el.addEventListener('input', () => {
      captureUndo();
      const val = parser(el.value);
      body.visual = body.visual || {};
      body.visual[key] = val;
      if (valLabel) valLabel.textContent = fmt(val);
      if (autoEl) autoEl.classList.remove('active');
      if (editorSystems) { editorSystems.autosave(); markDirty(); }
      rebakeVisuals();
    });
    if (autoEl) autoEl.addEventListener('click', () => {
      captureUndo();
      if (body.visual) delete body.visual[key];
      autoEl.classList.add('active');
      if (valLabel) valLabel.textContent = '';
      if (editorSystems) { editorSystems.autosave(); markDirty(); }
      rebakeVisuals();
      /* Re-render panel to pick up new computed defaults */
      setTimeout(() => { if (ctx.selectedId === id) selectBody(id); }, 120);
    });
  }
  const fmtPct = v => Math.round(v * 100) + '%';
  const fmtTemp = v => {
    if (v <= 0.01 || v >= 0.99) return "Don't Bother";
    const celsius = -270 + v * 1770;
    const fahr = celsius * 9 / 5 + 32;
    return celsius.toFixed(1) + '\u00B0C/' + Math.round(fahr) + '\u00B0F';
  };
  wireVisSlider('ed-ocean-level', 'oceanLevel', parseFloat, fmtPct);
  wireVisSlider('ed-temperature', 'temperature', parseFloat, fmtTemp);
  wireVisSlider('ed-atmo-intensity', 'atmosphereIntensity', parseFloat, v => (+v).toFixed(1));
  wireVisSlider('ed-roughness', 'roughness', parseFloat, fmtPct);
  wireVisSlider('ed-metalness', 'metalness', parseFloat, fmtPct);

  /* Checkboxes */
  document.querySelectorAll('.gx-ed-checkbox-row input[type="checkbox"]').forEach(cb => {
    const field = cb.dataset.field;
    if (!field) return;
    cb.addEventListener('change', () => {
      captureUndo();
      if (field.startsWith('stats.')) {
        body.stats = body.stats || {};
        body.stats[field.slice(6)] = cb.checked;
      } else {
        body[field] = cb.checked;
      }
      save();
      if (field === 'stats.toxic') updatePanelHeader(body);
    });
  });

  /* Color picker toggle */
  const colorToggle = document.getElementById('ed-color-toggle');
  const colorPicker = document.getElementById('ed-color-picker');
  if (colorToggle && colorPicker) {
    colorPickerOpen = false;
    colorToggle.addEventListener('click', () => {
      colorPickerOpen = !colorPickerOpen;
      colorPicker.classList.toggle('open', colorPickerOpen);
      if (colorPickerOpen) initColorPicker(body, id, null, captureUndo);
    });
  }

  /* Color AUTO button */
  const colorAutoEl = document.getElementById('ed-color-auto');
  if (colorAutoEl) {
    colorAutoEl.addEventListener('click', (e) => {
      e.stopPropagation();
      captureUndo();
      if (body.visual) delete body.visual.color;
      colorAutoEl.classList.add('active');
      if (editorSystems) { editorSystems.autosave(); markDirty(); }
      rebakeVisuals();
      setTimeout(() => { if (ctx.selectedId === id) selectBody(id); }, 120);
    });
  }

  /* Atmosphere tint picker toggle */
  const atmoToggle = document.getElementById('ed-atmo-toggle');
  const atmoPicker = document.getElementById('ed-atmo-picker');
  let atmoPickerOpen = false;
  if (atmoToggle && atmoPicker) {
    atmoToggle.addEventListener('click', () => {
      atmoPickerOpen = !atmoPickerOpen;
      atmoPicker.classList.toggle('open', atmoPickerOpen);
      if (atmoPickerOpen) initColorPicker(body, id, {
        key: 'atmosphereTint',
        svId: 'ed-atmo-sv', svCursorId: 'ed-atmo-sv-cursor',
        hueId: 'ed-atmo-hue', hueCursorId: 'ed-atmo-hue-cursor',
        hexInputId: 'ed-atmo-hex-input', hexPreviewId: 'ed-atmo-preview',
        swatchId: 'ed-atmo-swatch', hexLabelId: 'ed-atmo-hex',
      }, captureUndo);
    });
  }

  /* Atmo Tint AUTO button */
  const atmoAutoEl = document.getElementById('ed-atmo-auto');
  if (atmoAutoEl) {
    atmoAutoEl.addEventListener('click', (e) => {
      e.stopPropagation();
      captureUndo();
      if (body.visual) delete body.visual.atmosphereTint;
      atmoAutoEl.classList.add('active');
      if (editorSystems) { editorSystems.autosave(); markDirty(); }
      rebakeVisuals();
      setTimeout(() => { if (ctx.selectedId === id) selectBody(id); }, 120);
    });
  }

  /* Tag system */
  wireTagEditor(body, id);

  /* Parent body auto-suggest */
  wireParentEditor(body, id);

  const orderInput = document.getElementById('ed-orbit-order');
  if (orderInput) {
    const orderAutoEl = document.getElementById('ed-orbit-order-auto');
    orderInput.addEventListener('input', () => {
      captureUndo();
      const val = orderInput.value === '' ? undefined : parseInt(orderInput.value, 10);
      body.orbital = body.orbital || {};
      if (val === undefined) delete body.orbital.order;
      else body.orbital.order = Math.max(1, Math.min(99, val));
      if (orderAutoEl) orderAutoEl.classList.remove('active');
      debouncedSave();
    });
    if (orderAutoEl) orderAutoEl.addEventListener('click', () => {
      captureUndo();
      delete (body.orbital || {}).order;
      orderAutoEl.classList.add('active');
      const co = editorSystems?.getBodyMeta(id)?.computedOrder;
      orderInput.value = co ?? '';
      debouncedSave();
    });
  }

  /* Orbital sliders — Distance, Eccentricity, Tilt */
  /* Wire orbital slider + AUTO button pair */
  function wireOrbSlider(elId, key, parser, fmt, isAngle) {
    const el = document.getElementById(elId);
    if (!el) return;
    const valLabel = document.getElementById(elId + '-val');
    const autoEl = document.getElementById(elId + '-auto');
    el.addEventListener('input', () => {
      captureUndo();
      const val = parser(el.value);
      body.orbital = body.orbital || {};
      body.orbital[key] = val;
      if (valLabel) valLabel.textContent = fmt(val);
      if (autoEl) autoEl.classList.remove('active');
      debouncedSave();
    });
    if (autoEl) autoEl.addEventListener('click', () => {
      captureUndo();
      delete (body.orbital || {})[key];
      autoEl.classList.add('active');
      /* Revert slider to computed value */
      const m = editorSystems?.getBodyMeta(id);
      if (m?.orbital?.[key] != null) {
        const raw = m.orbital[key];
        const display = isAngle ? +(raw * 180 / Math.PI).toFixed(1) : +raw.toFixed(2);
        el.value = display;
        if (valLabel) valLabel.textContent = fmt(display);
      }
      debouncedSave();
    });
  }
  wireOrbSlider('ed-orbit-radius', 'a', parseFloat, v => (+v).toFixed(1));
  wireOrbSlider('ed-orbit-ecc', 'e', parseFloat, v => (+v).toFixed(2));
  wireOrbSlider('ed-orbit-incl', 'incl', parseFloat, v => Math.round(v) + '\u00B0', true);

  /* Habitability slider */
  const habSlider = document.getElementById('ed-habitability');
  if (habSlider) {
    const habLabel = document.getElementById('ed-habitability-val');
    habSlider.addEventListener('input', () => {
      captureUndo();
      const val = parseInt(habSlider.value, 10);
      body.stats = body.stats || {};
      body.stats.habitability = val;
      if (habLabel) habLabel.textContent = val + '%';
      debouncedSave();
    });
  }
  /* Speed slider — inverted period */
  const speedSlider = document.getElementById('ed-orbit-speed');
  if (speedSlider) {
    const speedLabel = document.getElementById('ed-orbit-speed-val');
    const fmtSpd = v => {
      if (v <= 5) return 'Dizzying';
      if (v >= 200) return 'Sluggish';
      return '';
    };
    const speedAuto = document.getElementById('ed-orbit-speed-auto');
    speedSlider.addEventListener('input', () => {
      captureUndo();
      const period = 205 - parseInt(speedSlider.value, 10);
      body.orbital = body.orbital || {};
      body.orbital.period = period;
      if (speedLabel) speedLabel.textContent = fmtSpd(period) || '';
      if (speedAuto) speedAuto.classList.remove('active');
      debouncedSave();
    });
    if (speedAuto) speedAuto.addEventListener('click', () => {
      captureUndo();
      delete (body.orbital || {}).period;
      speedAuto.classList.add('active');
      const m = editorSystems?.getBodyMeta(id);
      const cp = m?.orbital?.period ?? 60;
      speedSlider.value = 205 - cp;
      if (speedLabel) speedLabel.textContent = fmtSpd(cp) || '';
      debouncedSave();
    });
  }

  /* Axial tilt slider — body-level property. Rebakes visuals since it affects spin. */
  const tiltSlider = document.getElementById('ed-axial-tilt');
  if (tiltSlider) {
    const tiltLabel = document.getElementById('ed-axial-tilt-val');
    const tiltAutoEl = document.getElementById('ed-axial-tilt-auto');
    tiltSlider.addEventListener('input', () => {
      captureUndo();
      const val = parseFloat(tiltSlider.value);
      body.axialTilt = val;
      if (tiltLabel) tiltLabel.textContent = Math.round(val) + '\u00B0';
      if (tiltAutoEl) tiltAutoEl.classList.remove('active');
      if (editorSystems) { editorSystems.autosave(); markDirty(); }
      rebakeVisuals();
    });
    if (tiltAutoEl) tiltAutoEl.addEventListener('click', () => {
      captureUndo();
      delete body.axialTilt;
      tiltAutoEl.classList.add('active');
      const ct = editorSystems?.getBodyMeta(id)?.computedAxialTilt ?? 0;
      tiltSlider.value = ct;
      if (tiltLabel) tiltLabel.textContent = Math.round(ct) + '\u00B0';
      if (editorSystems) { editorSystems.autosave(); markDirty(); }
      rebakeVisuals();
    });
  }

  /* Rot. Speed slider — stored in body.visual.spinSpeed, rebakes to update spin */
  const spinSlider = document.getElementById('ed-spin-speed');
  if (spinSlider) {
    const spinLabel = document.getElementById('ed-spin-speed-val');
    const spinAutoEl = document.getElementById('ed-spin-speed-auto');
    const fmtSpinEv = v => {
      const n = +v;
      if (Math.abs(n) < 0.005) return 'Stopped';
      return (n > 0 ? '+' : '') + n.toFixed(2);
    };
    spinSlider.addEventListener('input', () => {
      captureUndo();
      body.visual = body.visual || {};
      body.visual.spinSpeed = parseFloat(spinSlider.value);
      if (spinLabel) spinLabel.textContent = fmtSpinEv(spinSlider.value);
      if (spinAutoEl) spinAutoEl.classList.remove('active');
      if (editorSystems) { editorSystems.autosave(); markDirty(); }
      rebakeVisuals();
    });
    if (spinAutoEl) spinAutoEl.addEventListener('click', () => {
      captureUndo();
      if (body.visual) delete body.visual.spinSpeed;
      spinAutoEl.classList.add('active');
      const cs = editorSystems?.getBodyMeta(id)?.computedSpinSpeed ?? 0.1;
      spinSlider.value = cs;
      if (spinLabel) spinLabel.textContent = '';
      if (editorSystems) { editorSystems.autosave(); markDirty(); }
      rebakeVisuals();
    });
  }

  /* Delete button */
  const delBtn = document.getElementById('ed-delete');
  if (delBtn) {
    let confirming = false;
    delBtn.addEventListener('click', () => {
      if (!confirming) {
        confirming = true;
        delBtn.textContent = 'Really?';
        delBtn.classList.add('confirming');
        clearTimeout(deleteTimer);
        deleteTimer = setTimeout(() => {
          confirming = false;
          delBtn.textContent = 'Delete';
          delBtn.classList.remove('confirming');
        }, 3000);
      } else {
        clearTimeout(deleteTimer);
        /* Direct push, not captureUndo(): a delete must snapshot even mid-edit-burst */
        if (editorSystems) pushUndoRemoved(editorSystems.removeBody(id));
        deselectBody();
      }
    });
  }

  const revBtn = document.getElementById('ed-revert');
  if (revBtn) revBtn.addEventListener('click', () => {
    if (!confirm('Revert all changes to the last saved version?')) return;
    if (editorSystems) {
      editorSystems.revertToSaved();
      if (ctx.selectedId) selectBody(ctx.selectedId);
    }
  });
}

/* Color picker interaction — cfg overrides element IDs and visual key for reuse (atmo tint) */
function initColorPicker(body, bodyId, cfg, onBeforeEdit) {
  const key = cfg?.key || 'color';
  const svSquare = document.getElementById(cfg?.svId || 'ed-sv-square');
  const svCursor = document.getElementById(cfg?.svCursorId || 'ed-sv-cursor');
  const hueBar = document.getElementById(cfg?.hueId || 'ed-hue-bar');
  const hueCursor = document.getElementById(cfg?.hueCursorId || 'ed-hue-cursor');
  const hexInput = document.getElementById(cfg?.hexInputId || 'ed-hex-input');
  const hexPreview = document.getElementById(cfg?.hexPreviewId || 'ed-hex-preview');
  const swatch = document.getElementById(cfg?.swatchId || 'ed-color-swatch');
  const hexLabel = document.getElementById(cfg?.hexLabelId || 'ed-color-hex');
  if (!svSquare || !hueBar) return;

  const mkT = !cfg && body.type === 'star' ? parseMKDropdown(body.spectralClass || '').type : '';
  const curColor = body.visual?.[key] || (mkT && MK_DISPLAY_COLORS[mkT]) || '#888888';
  let [hue, sat, light] = hexToHsl(curColor);
  /* Convert HSL to HSV for the SV square */
  let sv_s, sv_v;
  { const l = light / 100; const s = sat / 100;
    sv_v = l + s * Math.min(l, 1 - l);
    sv_s = sv_v === 0 ? 0 : 2 * (1 - l / sv_v);
  }

  function updateSvBackground() {
    svSquare.style.background = 'linear-gradient(to top, #000, transparent), ' +
      'linear-gradient(to right, #fff, hsl(' + hue + ',100%,50%))';
  }

  function applyColor() {
    if (onBeforeEdit) onBeforeEdit();
    /* Convert HSV back to HSL */
    const l = sv_v * (1 - sv_s / 2);
    const s = (l === 0 || l === 1) ? 0 : (sv_v - l) / Math.min(l, 1 - l);
    const hex = hslToHex(hue, s * 100, l * 100);
    if (swatch) swatch.style.background = hex;
    if (hexLabel) hexLabel.textContent = hex;
    if (hexPreview) hexPreview.style.background = hex;
    if (hexInput) hexInput.value = hex;

    body.visual = body.visual || {};
    body.visual[key] = hex;
    if (editorSystems) {
      editorSystems.rebuildMarkers();
      markDirty();
      editorSystems.autosave();
      scheduleRebake(bodyId);
    }
  }

  updateSvBackground();
  /* Position cursors */
  hueCursor.style.left = (hue / 360 * 100) + '%';
  svCursor.style.left = (sv_s * 100) + '%';
  svCursor.style.top = ((1 - sv_v) * 100) + '%';

  /* SV square drag */
  function onSvMove(e) {
    const rect = svSquare.getBoundingClientRect();
    sv_s = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    sv_v = Math.max(0, Math.min(1, 1 - (e.clientY - rect.top) / rect.height));
    svCursor.style.left = (sv_s * 100) + '%';
    svCursor.style.top = ((1 - sv_v) * 100) + '%';
    applyColor();
  }
  svSquare.onpointerdown = (e) => {
    e.preventDefault();
    svSquare.setPointerCapture(e.pointerId);
    onSvMove(e);
    svSquare.onpointermove = onSvMove;
    svSquare.onpointerup = () => { svSquare.onpointermove = null; };
  };

  /* Hue bar drag */
  function onHueMove(e) {
    const rect = hueBar.getBoundingClientRect();
    hue = Math.max(0, Math.min(360, (e.clientX - rect.left) / rect.width * 360));
    hueCursor.style.left = (hue / 360 * 100) + '%';
    updateSvBackground();
    applyColor();
  }
  hueBar.onpointerdown = (e) => {
    e.preventDefault();
    hueBar.setPointerCapture(e.pointerId);
    onHueMove(e);
    hueBar.onpointermove = onHueMove;
    hueBar.onpointerup = () => { hueBar.onpointermove = null; };
  };

  /* Hex input */
  if (hexInput) {
    hexInput.addEventListener('change', () => {
      let val = hexInput.value.trim();
      if (!val.startsWith('#')) val = '#' + val;
      if (/^#[0-9a-fA-F]{6}$/.test(val)) {
        [hue, sat, light] = hexToHsl(val);
        const l = light / 100; const s = sat / 100;
        sv_v = l + s * Math.min(l, 1 - l);
        sv_s = sv_v === 0 ? 0 : 2 * (1 - l / sv_v);
        hueCursor.style.left = (hue / 360 * 100) + '%';
        svCursor.style.left = (sv_s * 100) + '%';
        svCursor.style.top = ((1 - sv_v) * 100) + '%';
        updateSvBackground();
        applyColor();
      }
    });
  }
}

/* Tag autocomplete system */
/* Floating autocomplete — appended to body to escape overflow:auto clipping */
let floatingDropdown = null;
function getFloatingDropdown() {
  if (!floatingDropdown) {
    floatingDropdown = document.createElement('div');
    floatingDropdown.className = 'gx-ed-autocomplete';
    document.body.appendChild(floatingDropdown);
  }
  return floatingDropdown;
}

function positionDropdown(input) {
  const dd = getFloatingDropdown();
  const rect = input.getBoundingClientRect();
  dd.style.position = 'fixed';
  dd.style.left = rect.left + 'px';
  dd.style.top = rect.bottom + 2 + 'px';
  dd.style.width = Math.max(rect.width, 160) + 'px';
}

function wireTagEditor(body, id) {
  const wrap = document.getElementById('ed-tag-wrap');
  const input = document.getElementById('ed-tag-input');
  if (!wrap || !input) return;
  const dropdown = getFloatingDropdown();

  const save = () => { if (editorSystems) { editorSystems.rebuildMarkers(); markDirty(); editorSystems.autosave(); } };

  function closeDropdown() { dropdown.classList.remove('open'); dropdown.innerHTML = ''; }

  function addTag(tag) {
    tag = tag.trim().toLowerCase();
    if (!tag) return;
    body.tags = body.tags || [];
    if (body.tags.includes(tag)) return;
    pushUndo(id);
    body.tags.push(tag);
    save();
    const pill = document.createElement('span');
    pill.className = 'gx-ed-tag-pill';
    pill.dataset.tag = tag;
    pill.innerHTML = escapeHtml(tag) + ' <span class="gx-ed-tag-remove">x</span>';
    pill.querySelector('.gx-ed-tag-remove').addEventListener('click', () => removeTag(tag, pill));
    wrap.insertBefore(pill, wrap.querySelector('.gx-ed-tag-add'));
    input.value = '';
    closeDropdown();
  }

  function removeTag(tag, pill) {
    if (!body.tags) return;
    pushUndo(id);
    body.tags = body.tags.filter(t => t !== tag);
    save();
    pill.remove();
  }

  /* Wire existing remove buttons */
  wrap.querySelectorAll('.gx-ed-tag-remove').forEach(btn => {
    const pill = btn.closest('.gx-ed-tag-pill');
    btn.addEventListener('click', () => removeTag(pill.dataset.tag, pill));
  });

  /* Show matching tags — called on both focus and input */
  function showTagSuggestions() {
    const val = input.value.trim().toLowerCase();
    const allTags = getAllTags();
    const existing = new Set(body.tags || []);
    const matches = val
      ? allTags.filter(t => t.includes(val) && !existing.has(t))
      : allTags.filter(t => !existing.has(t));
    if (matches.length === 0) { closeDropdown(); return; }

    dropdown.innerHTML = '';
    matches.forEach(tag => {
      const item = document.createElement('div');
      item.className = 'gx-ed-autocomplete-item';
      item.textContent = tag;
      item.addEventListener('mousedown', (e) => { e.preventDefault(); addTag(tag); });
      dropdown.appendChild(item);
    });
    positionDropdown(input);
    dropdown.classList.add('open');
  }

  input.addEventListener('focus', showTagSuggestions);
  input.addEventListener('input', showTagSuggestions);

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      addTag(input.value);
    } else if (e.key === 'Escape') {
      closeDropdown();
    }
  });

  input.addEventListener('blur', () => { setTimeout(closeDropdown, 150); });
}

/* Parent body auto-suggest — floating dropdown like tag autocomplete */
let parentDropdown = null;
function getParentDropdown() {
  if (!parentDropdown) {
    parentDropdown = document.createElement('div');
    parentDropdown.className = 'gx-ed-autocomplete';
    document.body.appendChild(parentDropdown);
  }
  return parentDropdown;
}

function wireParentEditor(body, id) {
  const input = document.getElementById('ed-parent-input');
  if (!input) return;
  const dropdown = getParentDropdown();
  const save = () => { if (editorSystems) { editorSystems.rebuildMarkers(); markDirty(); editorSystems.autosave(); } };

  function closeDD() { dropdown.classList.remove('open'); dropdown.innerHTML = ''; }

  /* A parent that is this body or one of its descendants makes a cycle, which poisons every root-walk */
  function wouldCycle(candidateId) {
    let walk = candidateId, guard = 0;
    while (walk && guard++ < 32) {
      if (walk === id) return true;
      walk = ctx.galaxyData.bodies[walk]?.parentId || null;
    }
    return false;
  }

  function setParent(newParentId) {
    if (newParentId && wouldCycle(newParentId)) {
      input.value = ctx.galaxyData.bodies[body.parentId]?.name || '';
      closeDD();
      return;
    }
    pushUndo(id);
    body.parentId = newParentId || null;
    if (!newParentId) body.position = body.position || { x: 0, y: 0, z: 0 };
    save();
    closeDD();
  }

  input.addEventListener('input', () => {
    const q = input.value.trim().toLowerCase();
    if (!q) { closeDD(); return; }

    /* Search all bodies except self — sorted by name match quality */
    const matches = [];
    for (const [bid, b] of Object.entries(ctx.galaxyData.bodies)) {
      if (bid === id) continue;
      const name = b.name.toLowerCase();
      if (name.includes(q)) matches.push({ id: bid, name: b.name, type: b.type, exact: name === q });
    }
    matches.sort((a, b) => (b.exact ? 1 : 0) - (a.exact ? 1 : 0) || a.name.localeCompare(b.name));

    if (matches.length === 0) { closeDD(); return; }

    dropdown.innerHTML = '';
    matches.slice(0, 15).forEach(m => {
      const item = document.createElement('div');
      item.className = 'gx-ed-autocomplete-item';
      item.textContent = m.name + ' ';
      const typeSpan = document.createElement('span');
      typeSpan.style.color = 'var(--gx-text-muted)';
      typeSpan.style.fontSize = '9.5pt';
      typeSpan.textContent = m.type;
      item.appendChild(typeSpan);
      item.addEventListener('mousedown', (e) => {
        e.preventDefault();
        input.value = m.name;
        setParent(m.id);
      });
      dropdown.appendChild(item);
    });

    /* "None" option to make it a root body */
    const noneItem = document.createElement('div');
    noneItem.className = 'gx-ed-autocomplete-item';
    noneItem.innerHTML = '<span style="color:var(--gx-text-muted)">None (root body)</span>';
    noneItem.addEventListener('mousedown', (e) => {
      e.preventDefault();
      input.value = '';
      setParent(null);
    });
    dropdown.appendChild(noneItem);

    const rect = input.getBoundingClientRect();
    dropdown.style.position = 'fixed';
    dropdown.style.left = rect.left + 'px';
    dropdown.style.top = rect.bottom + 2 + 'px';
    dropdown.style.width = Math.max(rect.width, 200) + 'px';
    dropdown.classList.add('open');
  });

  input.addEventListener('blur', () => { setTimeout(closeDD, 150); });
}

/* A picker or tag dropdown must not survive into the next body's panel */
function resetEditorPopups() {
  colorPickerOpen = false;
  if (floatingDropdown) floatingDropdown.classList.remove('open');
}

function escapeColorPicker() {
  if (colorPickerOpen) {
    const picker = document.getElementById('ed-color-picker');
    if (picker) { picker.classList.remove('open'); colorPickerOpen = false; }
  }
}

function toggleEditorMode() {
  editorMode = !editorMode;
  lsSet('mommyship-galaxy-editor', String(editorMode));
  if (editorMode) lsSet('mommyship-galaxy-editor-ts', String(Date.now()));
  const navExport = document.getElementById('ed-export-nav');
  if (navExport) navExport.classList.toggle('visible', editorMode);
  updateControlsVisibility();
  /* Galaxy Forge syncs with editor mode */
  const forgeTitle = document.getElementById('forge-title');
  if (forgeTitle) forgeTitle.classList.toggle('visible', editorMode);
  if (ctx.selectedId) selectBody(ctx.selectedId);
  else deselectBody();
}

function wireExportNav() {
  /* Nav export button — wired once, visibility toggled with editor mode */
  const navExport = document.getElementById('ed-export-nav');
  if (navExport) {
    if (editorMode) navExport.classList.add('visible');
    navExport.addEventListener('click', () => {
      if (editorSystems) editorSystems.exportJSON();
      editorDirty = false;
      navExport.classList.remove('dirty');
      window.onbeforeunload = null;
    });
  }
}

export {
  lsGet, lsSet, bindEditor, setEditorSystems, editorMode, editorSystems,
  mkDescriptor, buildEditorPanel, buildEditorEmpty, wireEditorEvents, editorUndo, editorRedo,
  toggleEditorMode, resetEditorPopups, escapeColorPicker, wireExportNav
};
