import { escapeHtml } from './escape-html.js';
import { SHEET } from './panel-sheet.js';

let ctx = null;
const selectBody = (id) => ctx.selectBody(id);
const flyToBody = (id) => ctx.flyToBody(id);

function buildSystemTree(bodyId) {
  if (!ctx.galaxyData?.bodies[bodyId]) return null;
  /* Depth caps here and below, because a cyclic parentId freezes the tab */
  let rootId = bodyId, rootGuard = 0;
  while (ctx.galaxyData.bodies[rootId]?.parentId && rootGuard++ < 16) rootId = ctx.galaxyData.bodies[rootId].parentId;
  const childrenOf = new Map();
  for (const [id, b] of Object.entries(ctx.galaxyData.bodies)) {
    if (!b.parentId) continue;
    if (!childrenOf.has(b.parentId)) childrenOf.set(b.parentId, []);
    childrenOf.get(b.parentId).push(id);
  }
  const drawnAt = (id) => ctx.systems?.getBodyMeta(id)?.orbital?.a ?? 999;
  for (const kids of childrenOf.values()) kids.sort((a, b) => drawnAt(a) - drawnAt(b));
  const ancestry = new Set();
  let walk = bodyId, walkGuard = 0;
  while (walk && walkGuard++ < 16) { ancestry.add(walk); walk = ctx.galaxyData.bodies[walk]?.parentId || null; }

  function buildNode(id, depth = 0) {
    const body = ctx.galaxyData.bodies[id];
    const kids = depth < 16 ? (childrenOf.get(id) || []) : [];
    return { id, name: body?.name || id, type: body?.type || '?', body, children: kids.map(k => buildNode(k, depth + 1)) };
  }
  return { root: buildNode(rootId), ancestry, selectedId: bodyId };
}

function renderTreeHTML(tree, expandMode) {
  if (!tree) return '';
  const { ancestry, selectedId } = tree;
  function renderNode(node, depth) {
    const body = node.body;
    const isSelected = node.id === selectedId;
    const isAncestor = ancestry.has(node.id);
    const cf = body?.factionId ? ctx.galaxyData.factions[body.factionId] : null;
    const dot = cf ? cf.color : (body?.visual?.color || '#555');
    const selClass = isSelected ? ' gx-nav-selected' : (isAncestor ? ' gx-nav-ancestor' : '');
    const hasKids = node.children.length > 0;
    const expanded = expandMode === 'full' || isAncestor || isSelected || depth === 0;
    let html = '<div class="gx-nav-item' + selClass + '" data-id="' + escapeHtml(node.id) + '" style="padding-left:' + (depth * 14 + 6) + 'px">';
    html += '<span class="gx-nav-dot" style="background:' + escapeHtml(dot) + '"></span>';
    html += '<span class="gx-nav-name">' + escapeHtml(node.name) + '</span>';
    html += '<span class="gx-nav-type">' + escapeHtml(node.type) + '</span>';
    html += '</div>';
    if (hasKids) {
      const groupClass = expanded ? ' open' : '';
      html += '<div class="gx-nav-children' + groupClass + '">';
      for (const child of node.children) html += renderNode(child, depth + 1);
      html += '</div>';
    }
    return html;
  }
  return renderNode(tree.root, 0);
}

function buildSystemIndex() {
  if (!ctx.galaxyData) return '';
  const stars = [];
  const freeFloat = [];
  for (const [id, b] of Object.entries(ctx.galaxyData.bodies)) {
    if (!b.position) continue;
    if (b.type === 'star') {
      stars.push({ id, name: b.name, code: b.colonizedCode });
    } else {
      freeFloat.push({ id, name: b.name, type: b.type });
    }
  }
  stars.sort((a, b) => {
    if (a.code != null && b.code != null) return a.code - b.code;
    if (a.code != null) return -1;
    if (b.code != null) return 1;
    return a.name.localeCompare(b.name);
  });
  freeFloat.sort((a, b) => a.name.localeCompare(b.name));
  let html = '';
  for (const s of stars) {
    const label = s.code != null ? 'System ' + s.code : 'System ?';
    html += '<div class="gx-nav-item" data-id="' + escapeHtml(s.id) + '">';
    html += '<span class="gx-nav-dot" style="background:var(--gx-warning)"></span>';
    html += '<span class="gx-nav-name">' + escapeHtml(s.name) + '</span>';
    html += '<span class="gx-nav-type">' + escapeHtml(label) + '</span>';
    html += '</div>';
  }
  if (freeFloat.length) {
    html += '<div class="gx-nav-lanes"><div class="gx-p-label">Free-Floating (' + freeFloat.length + ')</div></div>';
    for (const f of freeFloat) {
      html += '<div class="gx-nav-item" data-id="' + escapeHtml(f.id) + '">';
      html += '<span class="gx-nav-dot" style="background:var(--gx-text-muted)"></span>';
      html += '<span class="gx-nav-name">' + escapeHtml(f.name) + '</span>';
      html += '<span class="gx-nav-type">' + escapeHtml(f.type) + '</span>';
      html += '</div>';
    }
  }
  return html;
}

const title = document.getElementById('navi-title');
/* At 2× text size the title is wider than its column */
function fitTitle() {
  title.style.fontSize = '';
  const text = document.createRange();
  text.selectNodeContents(title);
  const need = text.getBoundingClientRect().width, room = title.clientWidth;
  if (room && need > room + 1) title.style.fontSize = parseFloat(getComputedStyle(title).fontSize) * room / need + 'px';
}
document.fonts?.ready.then(fitTitle);
window.addEventListener('resize', fitTitle);

let naviOpen = false;
let naviIndexShown = false;

function updateNavicomputer(bodyId) {
  const panel = document.getElementById('navicomputer-panel');
  const container = document.getElementById('navicomputer-body');
  if (!panel || !container) return;
  panel.classList.toggle('open', naviOpen);
  if (!naviOpen) return;
  const tree = bodyId && !naviIndexShown ? buildSystemTree(bodyId) : null;
  if (!tree) { container.innerHTML = buildSystemIndex(); return; }
  let html = renderTreeHTML(tree, 'full');
  const rootId = tree.root.id;
  const lanes = Object.entries(ctx.galaxyData.hyperlanes)
    .filter(([, h]) => h.fromId === rootId || h.toId === rootId);
  if (lanes.length) {
    html += '<div class="gx-nav-lanes"><div class="gx-p-label">Hyperlanes (' + lanes.length + ')</div><div>';
    lanes.forEach(([, h]) => {
      const otherId = h.fromId === rootId ? h.toId : h.fromId;
      const other = ctx.galaxyData.bodies[otherId];
      html += '<span class="gx-p-lane" data-id="' + escapeHtml(otherId) + '">' + escapeHtml(other ? other.name : otherId) + '</span>';
    });
    html += '</div></div>';
  }
  container.innerHTML = html;
}

function setNaviOpen(open) {
  naviOpen = open;
  naviIndexShown = false;
  const btn = document.getElementById('btn-navi');
  btn.classList.toggle('active', open);
  btn.setAttribute('aria-pressed', String(open));
  document.body.classList.toggle('gx-navi-open', open);
  updateNavicomputer(ctx.selectedId);
  if (open) fitTitle();
}

const NAVI_HISTORY_MAX = 10;
const IS_MAC = /Mac/i.test(navigator.userAgentData?.platform || navigator.platform || '');
const naviHistory = [];
let naviCursor = -1;
let naviStepping = false;

function naviPush(id) {
  if (naviStepping || !ctx.galaxyData?.bodies[id] || naviHistory[naviCursor] === id) return;
  naviHistory.length = naviCursor + 1;
  naviHistory.push(id);
  if (naviHistory.length > NAVI_HISTORY_MAX + 1) naviHistory.shift();
  naviCursor = naviHistory.length - 1;
  updateNaviButtons();
}

function naviTarget(dir) {
  let i = naviCursor + dir;
  while (i >= 0 && i < naviHistory.length && !ctx.galaxyData?.bodies[naviHistory[i]]) i += dir;
  return i >= 0 && i < naviHistory.length ? i : -1;
}

function updateNaviButtons() {
  document.getElementById('navi-back').disabled = naviTarget(-1) < 0;
  document.getElementById('navi-forward').disabled = naviTarget(1) < 0;
}

function naviStep(dir) {
  const i = naviTarget(dir);
  if (i < 0) return;
  naviCursor = i;
  const id = naviHistory[i];
  naviStepping = true;
  try {
    selectBody(id);
    flyToBody(id);
  } finally {
    naviStepping = false;
  }
  updateNaviButtons();
}

const saveNavi = () => ({ open: naviOpen, steps: naviHistory, at: naviCursor });
function restoreNavi({ open, steps, at }) {
  naviHistory.splice(0, Infinity, ...steps);
  naviCursor = at;
  updateNaviButtons();
  if (open) setNaviOpen(true);
}

function hideNaviIndex() { naviIndexShown = false; }

function pickAndFly(id) {
  if (SHEET.matches) setNaviOpen(false);
  selectBody(id);
  flyToBody(id);
}

/* Called at module load, so the panel answers clicks before init() */
function bindNavicomputer(c) {
  ctx = c;
  document.getElementById('btn-navi').addEventListener('click', () => setNaviOpen(!naviOpen));
  document.getElementById('navi-back').addEventListener('click', () => naviStep(-1));
  document.getElementById('navi-forward').addEventListener('click', () => naviStep(1));
  document.getElementById('navi-title').addEventListener('click', () => {
    naviIndexShown = true;
    updateNavicomputer(ctx.selectedId);
  });
  /* Delegated, because every selection rebuilds the body's innerHTML */
  const naviBodyEl = document.getElementById('navicomputer-body');
  naviBodyEl.addEventListener('click', (e) => {
    const el = e.target.closest('[data-id]');
    if (!el) return;
    naviIndexShown = false;
    /* The full-width panel covers the place */
    if (SHEET.matches) { pickAndFly(el.dataset.id); return; }
    selectBody(el.dataset.id);
  });
  naviBodyEl.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const el = e.target.closest('[data-id]');
    if (!el) return;
    naviIndexShown = false;
    pickAndFly(el.dataset.id);
  });
}

export { bindNavicomputer, buildSystemTree, renderTreeHTML, updateNavicomputer, naviPush, naviStep, naviHistory, IS_MAC, hideNaviIndex, saveNavi, restoreNavi };
