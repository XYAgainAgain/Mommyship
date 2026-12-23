/* Station Foundry tree data model: schema, inheritance, clamps, and reroll around authored edits.
   Pure data plus seeded RNG, no three.js; station-flatten.js turns a tree into geometry. */

export const SCHEMA_VERSION = 1;
export const GENERATOR_VERSION = 'foundry-0.1.0';

const TAU = Math.PI * 2;

/* rng.js verbatim (seed | 0, not >>> 0), so a tree seeded here draws the same numbers as the lab builders. */
export function createRng(seed) {
  let s = seed | 0;
  function next() {
    s |= 0; s = s + 0x6D2B79F5 | 0;
    var t = Math.imul(s ^ s >>> 15, 1 | s);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  }
  return { next };
}

function hashStr(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h | 0;
}

/* role is semantic; the aPart shader id is derived at flatten, never stored.
   blinker, solar, and accent carry the lab's nav lights, gold collectors, and accent bands. */
export const ROLE_PART = {
  hull: 0, dock: 0, weapon: 0, sensor: 0, tank: 0,
  habitat: 1, engine: 2, sign: 2, blinker: 3, solar: 4, accent: 5,
};
export const VALID_STYLES = new Set([0, 1, 2, 3, 5, 6]);

/* Full inheritable default set the root carries; resolve() layers overrides on it. */
export const DEFAULTS = {
  style: 1, weather: 0.5, metalness: 0.35, roughness: 0.55,
  hullBase: '#9aa2ad', hullAccent: '#c85a28', winCol: '#ffd9a0', engCol: '#66d9ff',
  winDensity: 0.55, hex: 0,
};

/* `params.lod`: false drops a node from the far LOD, true keeps it there with every profile or path row, and 'only'
   keeps it there but not in the detail model. `params.wear` (0–1) scales edge polish; a mesh's `edge` is per vertex. */

/* Per-primitive clamps: [min, max, fallback]. They keep any seed or hostile input in a sane range. */
const CLAMP = {
  box:    { w: [0.02, 60, 2], h: [0.02, 60, 2], d: [0.02, 60, 2] },
  cyl:    { r0: [0.01, 40, 1], r1: [0.01, 40, 1], h: [0.02, 80, 2], seg: [3, 64, 16] },
  cone:   { r: [0.02, 40, 1], h: [0.02, 80, 2], seg: [3, 64, 16] },
  sphere: { r: [0.02, 50, 1], wSeg: [4, 96, 24], hSeg: [3, 64, 16] },
  torus:  { R: [0.05, 50, 2], tube: [0.01, 20, 0.3], seg: [4, 64, 20], tubeSeg: [3, 32, 10] },
  tube: { seg: [3, 32, 6] },
  panel: { thickness: [0.005, 10, 0.05] },
  cyl_arc: { thetaLength: [0.05, TAU, TAU] },
};
const SEG_KEYS = new Set(['seg', 'wSeg', 'hSeg', 'tubeSeg']);

function clampNum(x, spec) {
  const [lo, hi, def] = spec;
  const v = (typeof x === 'number' && isFinite(x)) ? x : def;
  return v < lo ? lo : v > hi ? hi : v;
}

/* Returns a fresh, fully-sanitized param object. Unknown keys pass through untouched
   (unknown-field tolerance); known keys are clamped, segment counts rounded to ints. */
export function clampParams(primitive, params = {}) {
  const spec = CLAMP[primitive];
  const out = { ...params };
  if (primitive === 'mesh') return { ...out, ...sanitizeMesh(params) };
  if (primitive === 'lathe') {
    out.profile = sanitizeProfile(params.profile);
    out.seg = Math.round(clampNum(params.seg, [3, 64, 12]));
    return out;
  }
  if (!spec) return out;
  for (const key of Object.keys(spec)) {
    let v = clampNum(params[key], spec[key]);
    if (SEG_KEYS.has(key)) v = Math.round(v);
    out[key] = v;
  }
  if (primitive === 'tube' || primitive === 'panel') {
    const rows = [];
    for (const row of Array.isArray(params.path) ? params.path.slice(0, 128) : []) {
      if (!Array.isArray(row)) continue;
      const xyz = [0, 1, 2].map(i => clampNum(row[i], [-60, 60, 0]));
      const prev = rows.at(-1);
      if (prev && (primitive === 'panel' ? xyz[2] - prev[2] < 0.001 :
        Math.hypot(...xyz.map((v, i) => v - prev[i])) < 0.001)) continue;
      rows.push([...xyz, clampNum(row[3], [0.003, 20, 0.1])]);
    }
    out.path = rows.length >= 2 ? rows : [[0, 0, 0, 0.1], [0, 0, 1, 0.1]];
  }
  if (primitive === 'torus') out.tube = Math.min(out.tube, out.R * 0.98);
  if (primitive === 'cyl' && params.thetaLength != null) {
    out.thetaLength = clampNum(params.thetaLength, CLAMP.cyl_arc.thetaLength);
  }
  return out;
}

/* Drops triangles that name a missing vertex; an unusable mesh becomes one degenerate triangle. */
function sanitizeMesh({ pos, idx, edge }) {
  const p = (Array.isArray(pos) ? pos.slice(0, 6000) : []).map((v) => clampNum(v, [-60, 60, 0]));
  const count = Math.floor(p.length / 3);
  const i = Array.isArray(idx) ? idx.slice(0, 12000) : [];
  const tris = [];
  for (let t = 0; t + 2 < i.length; t += 3) {
    const tri = i.slice(t, t + 3);
    if (tri.every((v) => Number.isInteger(v) && v >= 0 && v < count)) tris.push(...tri);
  }
  if (!tris.length) return { pos: [0, 0, 0], idx: [0, 0, 0], edge: null };
  const e = Array.isArray(edge) ? Array.from({ length: count }, (_, k) => clampNum(edge[k], [0, 1, 0])) : null;
  return { pos: p.slice(0, count * 3), idx: tris, edge: e };
}

function sanitizeProfile(profile) {
  const clean = Array.isArray(profile)
    ? profile
        .map((p) => ({
          y: (typeof p?.y === 'number' && isFinite(p.y)) ? p.y : 0,
          r: Math.max(0.001, (typeof p?.r === 'number' && isFinite(p.r)) ? p.r : 0.001),
        }))
    : [];
  if (clean.length < 2) return [{ y: -1, r: 1 }, { y: 1, r: 1 }];
  return clean;
}

/* Resolves style/color/wear params by walking root→node over the default set; serialization stores only the overrides. */
export function resolve(tree, id) {
  const chain = [];
  let cur = id;
  const guard = new Set();
  while (cur != null) {
    if (guard.has(cur)) break;
    guard.add(cur);
    chain.push(cur);
    cur = tree.nodes[cur]?.parentId ?? null;
  }
  chain.reverse();
  const out = { ...DEFAULTS };
  for (const nid of chain) Object.assign(out, tree.nodes[nid]?.overrides || {});
  return out;
}

/* Child lists in insertion order, so emit order is deterministic. */
export function childrenOf(tree) {
  const kids = {};
  for (const id of Object.keys(tree.nodes)) kids[id] = [];
  for (const id of Object.keys(tree.nodes)) {
    const p = tree.nodes[id].parentId;
    if (p != null && kids[p]) kids[p].push(id);
  }
  return kids;
}

/* Warns on a schemaVersion mismatch; errors on parent cycles and dangling parents. */
export function validate(tree) {
  const errors = [];
  const warnings = [];
  if (!tree || typeof tree !== 'object' || !tree.nodes) {
    return { ok: false, errors: ['missing nodes'], warnings };
  }
  if (tree.schemaVersion !== SCHEMA_VERSION) {
    warnings.push(`schemaVersion ${tree.schemaVersion} != ${SCHEMA_VERSION}`);
  }
  if (!tree.nodes.root) errors.push('no root node');
  for (const id of Object.keys(tree.nodes)) {
    const node = tree.nodes[id];
    const p = node.parentId;
    if (p != null && !tree.nodes[p]) { errors.push(`${id}: parent ${p} missing`); continue; }
    let cur = p, hops = 0;
    const seen = new Set([id]);
    while (cur != null) {
      if (seen.has(cur)) { errors.push(`${id}: parent cycle`); break; }
      seen.add(cur);
      cur = tree.nodes[cur]?.parentId ?? null;
      if (++hops > 4096) { errors.push(`${id}: parent chain too deep`); break; }
    }
  }
  return { ok: errors.length === 0, errors, warnings };
}

function slotCount(slot, budget) {
  const raw = (slot.min ?? 0) + (slot.per ?? 0) * budget;
  const n = Math.round(raw);
  return Math.max(slot.min ?? 0, Math.min(slot.max ?? 64, n));
}
function slotSeed(tree, slot, i) {
  return (tree.seed ^ hashStr(slot.id) ^ Math.imul(i + 1, 2654435761)) | 0;
}

/* Removes live generated nodes and re-expands the template's slots around authored nodes,
   never resurrecting suppressed tombstones. Mutates and returns the tree. */
export function reroll(tree, template = tree._template) {
  if (!template) throw new Error('reroll needs a template');
  for (const id of Object.keys(tree.nodes)) {
    const n = tree.nodes[id];
    if (n.origin === 'generated' && !n.suppressed) delete tree.nodes[id];
  }
  const budget = tree.budget ?? 1;
  for (const slot of template.slots || []) {
    const count = slotCount(slot, budget);
    for (let i = 0; i < count; i++) {
      const nid = `${slot.id}#${i}`;
      if (tree.nodes[nid]) continue; // authored-promoted OR suppressed tombstone wins
      const rng = createRng(slotSeed(tree, slot, i));
      const spec = slot.emit(rng, i, count);
      if (!spec) continue; // slot may decline an index (e.g. blinkers on every other tank)
      tree.nodes[nid] = normalizeNode({
        id: nid, origin: 'generated', parentId: slot.parentId,
        seed: spec.seed ?? slotSeed(tree, slot, i), ...spec,
      });
    }
  }
  return tree;
}

/* Fills schema holes so downstream code never null-checks. */
function normalizeNode(n) {
  return {
    id: n.id,
    origin: n.origin || 'authored',
    seed: (typeof n.seed === 'number' ? n.seed : hashStr(n.id)) | 0,
    primitive: n.primitive || 'box',
    params: n.params || {},
    role: n.role || 'hull',
    parentId: n.parentId ?? null,
    anchor: n.anchor || (n.parentId == null ? null : { type: 'free' }),
    suppressed: !!n.suppressed,
    overrides: n.overrides || {},
    spin: n.spin || { axis: 'y', speed: 0 },
    symmetry: n.symmetry || null,
  };
}

/* Builds a live tree from a template: authored skeleton plus one deterministic expansion seeded from template.seed. */
export function buildFromTemplate(template, overrides = {}) {
  const tree = {
    schemaVersion: SCHEMA_VERSION,
    generatorVersion: GENERATOR_VERSION,
    id: template.id,
    name: template.name,
    factionId: template.factionId ?? null,
    family: template.family ?? null,
    seed: overrides.seed ?? template.seed ?? 0,
    budget: overrides.budget ?? template.budget ?? 1,
    slot: overrides.slot ?? 0,
    derelict: null,
    nodes: {},
    _template: template,
  };
  for (const s of template.skeleton) {
    tree.nodes[s.id] = normalizeNode({ origin: 'authored', ...s });
  }
  const root = tree.nodes.root;
  if (root) root.overrides = { ...DEFAULTS, ...(template.defaults || {}), ...(root.overrides || {}) };
  reroll(tree, template);
  return tree;
}

/* Serializes to a flat, object-keyed shape, dropping the template handle and shrinking suppressed nodes to tombstones. */
export function serialize(tree) {
  const nodes = {};
  for (const id of Object.keys(tree.nodes)) {
    const n = tree.nodes[id];
    if (n.suppressed) { nodes[id] = { suppressed: true, origin: n.origin, parentId: n.parentId }; continue; }
    nodes[id] = {
      origin: n.origin, seed: n.seed, primitive: n.primitive, params: n.params,
      role: n.role, parentId: n.parentId, anchor: n.anchor,
      overrides: n.overrides, spin: n.spin, symmetry: n.symmetry,
    };
  }
  return {
    schemaVersion: tree.schemaVersion, generatorVersion: tree.generatorVersion,
    id: tree.id, name: tree.name, factionId: tree.factionId, family: tree.family,
    seed: tree.seed, budget: tree.budget, slot: tree.slot, derelict: tree.derelict, nodes,
  };
}

/* Rehydrate a serialized tree, re-attaching its template so reroll stays available. */
export function deserialize(data, template = null) {
  const tree = { ...data, _template: template, nodes: {} };
  for (const id of Object.keys(data.nodes)) {
    tree.nodes[id] = normalizeNode({ id, ...data.nodes[id] });
  }
  return tree;
}

/* Editor mutators: touching a field promotes a generated node to authored, so reroll flows around it. */
function touch(tree, id) {
  const n = tree.nodes[id];
  if (n) n.origin = 'authored';
  return n;
}
export function setOverride(tree, id, key, value) {
  const n = touch(tree, id);
  if (n) n.overrides = { ...n.overrides, [key]: value };
  return n;
}
export function setParam(tree, id, key, value) {
  const n = touch(tree, id);
  if (n) n.params = { ...n.params, [key]: value };
  return n;
}
export function setSymmetryCount(tree, id, count) {
  const n = touch(tree, id);
  if (n) {
    const base = n.symmetry || { op: 'radialN', axis: 'y', vary: false };
    n.symmetry = { ...base, op: base.op || 'radialN', count };
  }
  return n;
}
/* Delete = tombstone for generated (survives reroll), hard-remove for authored. */
export function suppress(tree, id) {
  const n = tree.nodes[id];
  if (!n) return;
  if (n.origin === 'generated') n.suppressed = true;
  else delete tree.nodes[id];
}
