import { escapeHtml } from './escape-html.js';

let ctx = null;
const selectBody = (id) => ctx.selectBody(id);
const flyToBody = (id) => ctx.flyToBody(id);

/* Walk from any body up to the system root, then build a tree of that entire system */
function buildSystemTree(bodyId) {
  if (!ctx.galaxyData?.bodies[bodyId]) return null;
  /* Depth-guarded: a cyclic parentId would otherwise freeze the tab */
  let rootId = bodyId, rootGuard = 0;
  while (ctx.galaxyData.bodies[rootId]?.parentId && rootGuard++ < 16) rootId = ctx.galaxyData.bodies[rootId].parentId;
  /* Build children map for the whole system */
  const childrenOf = new Map();
  for (const [id, b] of Object.entries(ctx.galaxyData.bodies)) {
    if (!b.parentId) continue;
    if (!childrenOf.has(b.parentId)) childrenOf.set(b.parentId, []);
    childrenOf.get(b.parentId).push(id);
  }
  /* Sort children by orbital order */
  for (const [, kids] of childrenOf) {
    kids.sort((a, b) => (ctx.galaxyData.bodies[a]?.orbital?.order ?? 999) - (ctx.galaxyData.bodies[b]?.orbital?.order ?? 999));
  }
  /* Build ancestry set for highlight path */
  const ancestry = new Set();
  let walk = bodyId, walkGuard = 0;
  while (walk && walkGuard++ < 16) { ancestry.add(walk); walk = ctx.galaxyData.bodies[walk]?.parentId || null; }

  /* Depth cap matches the walk guards: a cycle would otherwise recurse until the stack blows */
  function buildNode(id, depth = 0) {
    const body = ctx.galaxyData.bodies[id];
    const kids = depth < 16 ? (childrenOf.get(id) || []) : [];
    return { id, name: body?.name || id, type: body?.type || '?', body, children: kids.map(k => buildNode(k, depth + 1)) };
  }
  /* Root might be a star system with sibling stars at the same level */
  return { root: buildNode(rootId), ancestry, selectedId: bodyId };
}

/* Render a system tree as HTML — expandMode: 'hover' (view) or 'full' (editor) */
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
    /* In hover mode, depth-0 children (planets) always visible, deeper levels on hover/ancestry */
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

/* All-systems list for navicomputer when nothing is selected */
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
  /* Stars sorted by colonization order; uncolonized (Osminok) last */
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

/* Navicomputer — floating left panel (both views) with the full system tree or the index */
let naviOpen = false;
let naviIndexShown = false;

function updateNavicomputer(bodyId) {
  const panel = document.getElementById('navicomputer-panel');
  const container = document.getElementById('navicomputer-body');
  if (!panel || !container) return;
  panel.classList.toggle('open', naviOpen);
  if (!naviOpen) return;
  const tree = bodyId && !naviIndexShown ? buildSystemTree(bodyId) : null;
  /* Nothing selected (or the title was clicked) — all systems by colonization order */
  if (!tree) { container.innerHTML = buildSystemIndex(); return; }
  let html = renderTreeHTML(tree, 'full');
  /* Hyperlanes for the root star — lets you hop to adjacent systems */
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
}

/* Browser-style history of selected bodies: the cursor entry is the current step */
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

/* Next live entry in a direction; editor deletions can leave dead ids behind */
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


function hideNaviIndex() { naviIndexShown = false; }

/* Called at module load so the panel answers clicks before init() */
function bindNavicomputer(c) {
  ctx = c;
  document.getElementById('btn-navi').addEventListener('click', () => setNaviOpen(!naviOpen));
  document.getElementById('navi-back').addEventListener('click', () => naviStep(-1));
  document.getElementById('navi-forward').addEventListener('click', () => naviStep(1));
  document.getElementById('navi-title').addEventListener('click', () => {
    naviIndexShown = true;
    updateNavicomputer(ctx.selectedId);
  });
  /* Delegated once — the body's innerHTML is rebuilt on every selection.
     L-click selects, R-click tracks (consistent with 3D scene behavior) */
  const naviBodyEl = document.getElementById('navicomputer-body');
  naviBodyEl.addEventListener('click', (e) => {
    const el = e.target.closest('[data-id]');
    if (!el) return;
    naviIndexShown = false;
    selectBody(el.dataset.id);
  });
  naviBodyEl.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const el = e.target.closest('[data-id]');
    if (!el) return;
    naviIndexShown = false;
    selectBody(el.dataset.id);
    flyToBody(el.dataset.id);
  });
}

export { bindNavicomputer, buildSystemTree, renderTreeHTML, updateNavicomputer, naviPush, naviStep, naviHistory, IS_MAC, hideNaviIndex };
