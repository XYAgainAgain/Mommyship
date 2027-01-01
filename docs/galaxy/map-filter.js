import { typeMatch } from './body-types.js';

export const STATION_KINDS = ['port', 'fueling', 'military', 'recreation', 'science', 'other'];
export const CLASS_RANK = ['S', 'A', 'B', 'C', 'D', 'U', 'X'];
/* For bodies with no surface to show, while faction colors are hidden */
export const STEEL = '#c3ccd9';

/* Radius ÷ distance. Each ends at that detail mesh's SIZE_RELEASE, so a dissolve never meets a shrunken marker. */
export const STAR_REVEAL = [0.0113, 0.0427];
/* Narrower, because PULSAR_VISUAL_RADIUS would clear the star band at map distance */
export const PULSAR_REVEAL = [0.035, 0.0427];
export const BODY_REVEAL = [0.005, 0.0178];

const FADE_MS = 250;
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

const picks = { show: new Set(), class: new Set(), faction: new Set() };
let data = null, selectedId = null, trackedId = null;
/* A link's searchFor() test, or null */
let search = null;

/* Only bodies that are fading or hidden */
const fades = new Map();
const plainFade = { from: 0, to: 0, v: 0, start: 0 };
let moving = false, rev = 0;
const listeners = [];

/* The filter alone, without a link's search */
export const isOn = () => picks.show.size + picks.class.size + picks.faction.size > 0;
export const isHiding = () => fades.size > 0;
export const has = (group, value) => picks[group].has(value);

const kindOf = (body) => body.type !== 'station' ? body.type
  : STATION_KINDS.includes(body.subtype) ? body.subtype : 'other';

/* The two can differ: the panel shows stats.class, station labels show class */
export const classesOf = (body) => [body.class, body.stats?.class].filter(Boolean);

export function matches(body) {
  return (!picks.show.size || picks.show.has(kindOf(body))) &&
    (!picks.class.size || classesOf(body).some(c => picks.class.has(c))) &&
    (!picks.faction.size || picks.faction.has(body.factionId));
}

/* null for a blank search. Digits alone mean a colonization number.
   Scores 3 for a name or id, 2 for a type, 1 for a mix, and 0 for no match. */
export function searchFor(text) {
  const q = text.trim().toLowerCase();
  if (!q) return null;
  if (/^\d+$/.test(q)) return (id, body) => body.colonizedCode === parseInt(q) ? 3 : 0;
  return (id, body) => body.name.toLowerCase().includes(q) || id.includes(q) ? 3 : typeMatch(body, q);
}

export function shown(id) {
  if (!(isOn() || search) || id === selectedId || id === trackedId) return true;
  const body = data?.bodies[id];
  return !body || !!body.tags?.includes('landmark') || (matches(body) && (!search || search(id, body)));
}

const hits = new Set();
export const found = (id) => hits.has(id);

export const alpha = (id) => fades.get(id)?.v ?? 1;
/* 0–1, 1 = faction colors hidden */
export const plain = () => plainFade.v;
export const animating = () => moving;

function aim(fade, to, now) {
  if (fade.to === to) return;
  fade.from = fade.v;
  fade.to = to;
  fade.start = now;
  moving = true;
}

function ease(fade, now) {
  const t = reducedMotion.matches ? 1 : Math.min(1, (now - fade.start) / FADE_MS);
  fade.v = fade.from + (fade.to - fade.from) * t * t * (3 - 2 * t);
  return t < 1;
}

/* Returns a revision that changes on every frame the fades move */
export function step() {
  if (!moving) return rev;
  const now = performance.now();
  moving = false;
  for (const [id, fade] of fades) {
    if (fade.v === fade.to) continue;
    if (ease(fade, now)) moving = true;
    else if (fade.to === 1) fades.delete(id);
  }
  if (plainFade.v !== plainFade.to && ease(plainFade, now)) moving = true;
  return ++rev;
}

function notify() {
  for (const fn of listeners) fn();
}

export function refresh() {
  if (!data) return;
  const now = performance.now();
  for (const id of fades.keys()) if (!data.bodies[id]) fades.delete(id);
  hits.clear();
  for (const id in data.bodies) {
    if (search?.(id, data.bodies[id]) && matches(data.bodies[id])) hits.add(id);
    const to = shown(id) ? 1 : 0;
    let fade = fades.get(id);
    if (!fade) {
      if (to) continue;
      fades.set(id, fade = { from: 1, to: 1, v: 1, start: now });
    }
    aim(fade, to, now);
  }
  notify();
}

export function setData(next) { data = next; }

export function pick(group, values, on) {
  for (const v of values) picks[group][on ? 'add' : 'delete'](v);
  refresh();
}

export const savePicks = () => Object.fromEntries(Object.entries(picks).map(([group, set]) => [group, [...set]]));
export function restorePicks(saved) {
  for (const [group, values] of Object.entries(saved)) for (const v of values) picks[group]?.add(v);
  if (isOn()) refresh();
}

export function setLink(next, test) {
  for (const [group, set] of Object.entries(picks)) {
    set.clear();
    for (const v of next[group]) set.add(v);
  }
  search = test;
  refresh();
}

export function setSearch(test) {
  if (test === search) return;
  search = test;
  refresh();
}

export function clear() {
  if (!isOn()) return;
  for (const set of Object.values(picks)) set.clear();
  refresh();
}

export function setSelected(id) {
  if (id === selectedId) return;
  selectedId = id;
  if (isOn() || search) refresh();
}

export function setTracked(id) {
  if (id === trackedId) return;
  trackedId = id;
  if (isOn() || search) refresh();
}

export function setFactionColors(on) {
  aim(plainFade, on ? 0 : 1, performance.now());
  notify();
}

export function reveal(id, apparentSize, [low, high]) {
  const a = alpha(id);
  if (a >= 1) return 1;
  const t = Math.max(0, Math.min(1, (apparentSize - low) / (high - low)));
  return Math.max(a, t * t * (3 - 2 * t));
}

export function onChange(fn) { listeners.push(fn); }
