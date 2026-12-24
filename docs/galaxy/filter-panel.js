import * as mapFilter from './map-filter.js';
import { escapeHtml } from './escape-html.js';

const KIND_LABELS = {
  star: 'Stars', planet: 'Planets', moon: 'Moons',
  port: 'Ports', fueling: 'Fueling', military: 'Military',
  recreation: 'Recreation', science: 'Science', other: 'Other'
};

const button = document.getElementById('filter-toggle');
const badge = document.getElementById('filter-badge');
const panel = document.getElementById('filter-panel');
const groupsEl = document.getElementById('filter-groups');
const countEl = document.getElementById('filter-count');
const clearBtn = document.getElementById('filter-clear');

let data = null;

const isOpen = () => panel.classList.contains('open');

function chip(group, value, label, { title = '', color = '' } = {}) {
  return '<button type="button" class="gx-chip" data-group="' + group + '" data-value="' + escapeHtml(value) + '"' +
    (title ? ' title="' + escapeHtml(title) + '" aria-label="' + escapeHtml(title) + '"' : '') + ' aria-pressed="false">' +
    (color ? '<span class="gx-search-dot" style="background:' + escapeHtml(color) + '"></span>' : '') +
    '<span class="gx-chip-text">' + escapeHtml(label) + '</span></button>';
}

function group(name, cls, chips) {
  return '<div class="gx-filter-group" role="group" aria-label="' + name + '"><div class="gx-p-label" aria-hidden="true">' + name +
    '</div><div class="gx-chips ' + cls + '">' + chips.join('') + '</div></div>';
}

function build() {
  const bodies = Object.values(data.bodies);
  const letters = new Set(bodies.flatMap(mapFilter.classesOf));
  const factionIds = new Set(bodies.map(b => b.factionId));
  const kindChip = (kind) => chip('show', kind, KIND_LABELS[kind]);
  groupsEl.innerHTML =
    group('Show', 'gx-chips-3', [
      ...['star', 'planet', 'moon'].map(kindChip),
      chip('show', 'station', 'Space Stations'),
      ...mapFilter.STATION_KINDS.map(kindChip)
    ]) +
    group('Class', 'gx-chips-7', mapFilter.CLASS_RANK.filter(c => letters.has(c))
      .map(c => chip('class', c, c, { title: c + '-Class' }))) +
    group('Faction', 'gx-chips-2', Object.entries(data.factions).filter(([id]) => factionIds.has(id))
      .map(([id, f]) => chip('faction', id, f.name, { color: f.color })));
}

const valuesOf = (el) => el.dataset.value === 'station' ? mapFilter.STATION_KINDS : [el.dataset.value];

function sync() {
  if (!data) return;
  let lit = 0;
  for (const el of groupsEl.querySelectorAll('.gx-chip')) {
    const values = valuesOf(el);
    const on = values.filter(v => mapFilter.has(el.dataset.group, v)).length;
    const state = on === values.length ? 'true' : on ? 'mixed' : 'false';
    if (state === 'true') lit++;
    if (el.getAttribute('aria-pressed') !== state) el.setAttribute('aria-pressed', state);
  }
  const active = mapFilter.isOn();
  const bodies = Object.values(data.bodies);
  const text = bodies.filter(mapFilter.matches).length + ' of ' + bodies.length + ' shown';
  if (countEl.textContent !== text) countEl.textContent = text;
  button.classList.toggle('active', active);
  button.setAttribute('aria-label', active ? 'Filter the map, ' + lit + ' on' : 'Filter the map');
  badge.textContent = active ? lit : '';
  clearBtn.setAttribute('aria-disabled', String(!active));
}

export function close() {
  panel.classList.remove('open');
  button.setAttribute('aria-expanded', 'false');
}

export function init(galaxyData, { onOpen }) {
  data = galaxyData;
  build();
  sync();
  mapFilter.onChange(sync);

  button.addEventListener('click', () => {
    if (isOpen()) { close(); return; }
    build();
    sync();
    panel.classList.add('open');
    button.setAttribute('aria-expanded', 'true');
    onOpen();
  });

  groupsEl.addEventListener('click', (e) => {
    const el = e.target.closest('.gx-chip');
    if (el) mapFilter.pick(el.dataset.group, valuesOf(el), el.getAttribute('aria-pressed') !== 'true');
  });
  clearBtn.addEventListener('click', mapFilter.clear);

  /* The camera cancels Space on window, which stops a focused chip from clicking */
  const keepSpace = (e) => { if (e.key === ' ') e.stopPropagation(); };
  for (const el of [button, panel]) {
    el.addEventListener('keydown', keepSpace);
    el.addEventListener('keyup', keepSpace);
  }

  /* Capture, so the panel gets Escape first */
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !isOpen() || document.querySelector('dialog[open]')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    close();
    button.focus();
  }, true);
}
