import { createRng, hashString } from './rng.js';
import {
  TWO_PI, ORBIT_RADIUS, nudgeToResonance, generateOrbitalDefaults,
  orbitalOffsetInto, orbitalPointXZ,
  compareOrbits, realOrbitKm, keplerPeriod, logSpread, spaceOrbits,
} from './orbital.js';
import { parseMK } from './star-params.js';
import { parsePlanetType, findParentStar } from './planet-params.js';

const STORAGE_KEY = 'mommyship-galaxy-data';
const lsGet = (k) => { try { return localStorage.getItem(k); } catch (e) { console.error('Galaxy read from localStorage failed:', e); return null; } };
const lsRemove = (k) => { try { localStorage.removeItem(k); } catch { } };
export const MARKER_RADIUS = 2.5;

const SPHERE_VOL = (4 / 3) * Math.PI * Math.pow(MARKER_RADIUS, 3);
const CUBE_SMALL = Math.cbrt(SPHERE_VOL * 2 / 3);
const CUBE_FULL = Math.cbrt(SPHERE_VOL);
const FULL_SIZE_CUBES = new Set(['gas-n-gripe-alpha', 'gas-n-gripe-premium']);

export function isGasNGripe(id, body) {
  return id.startsWith('gas-n-gripe') && body?.type === 'station';
}

/* By hierarchy depth */
export const DEPTH_SCALE = [0.8, 0.24, 0.06, 0.015];

/* In crowded systems: the share of its distance a moon keeps, and the widest drawn eccentricity */
const MOON_PULL = 0.475;
const ELLIPSE_MAX = 0.276;

const SIZE_TO_RADIUS = { XXXS: 0.3, XXS: 0.5, XS: 0.7, S: 0.85, M: 1.0, L: 1.3, XL: 1.6, XXL: 2.0, XXXL: 3.0 };
function getBodyRadius(body) {
  const sz = body.stats?.size ?? body.visual?.size;
  if (typeof sz === 'string') return SIZE_TO_RADIUS[sz.toUpperCase()] ?? 1.0;
  if (typeof sz === 'number') return sz;
  return 1.0;
}

const _flatOff = { x: 0, y: 0, z: 0 };

function createEmptyGalaxy() {
  return {
    meta: { version: '1.0.0', name: 'The Known Galaxy',
      lastModified: new Date().toISOString(), authors: ['Sam', 'Jaz'] },
    zones: {}, factions: {}, bodies: {}, hyperlanes: {}, regions: {}
  };
}

/* Both views share this one copy, and nothing here may import Three.js */
export async function createGalaxyData() {
  let galaxyData = null;

  /* Body id → its outermost station, where its hyperlanes end */
  const preferStation = new Map();

  const bodyMeta = new Map();
  const systemMembers = new Map();
  let hierarchyBodies = null;
  /* The 3D view fills this every frame */
  const bodyWorldPos = new Map();
  const depthBuckets = [[], [], [], []];

  let view3d = null, sealed = false;

  /* Swaps the contents, because both views hold this object */
  function adoptData(next) {
    /* Browser saves and exported files can still use the old name */
    for (const body of Object.values(next.bodies)) if (body?.subtype === 'rocky') body.subtype = 'terrestrial';
    if (!galaxyData) { galaxyData = next; return; }
    for (const k of Object.keys(galaxyData)) delete galaxyData[k];
    Object.assign(galaxyData, next);
  }

  async function fetchSaved() {
    const resp = await fetch('galaxy/galaxy.json');
    if (!resp.ok) throw new Error('HTTP ' + resp.status + ' ' + resp.statusText);
    const saved = await resp.json();
    if (!saved?.bodies) throw new Error('it has no bodies');
    return saved;
  }

  async function loadData() {
    const saved = lsGet(STORAGE_KEY);
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        /* Matches double-encoded UTF-8 */
        if (!/\u00c3[\u0080-\u00bf]/.test(saved)) {
          if (parsed?.bodies) { adoptData(parsed); return; }
          console.error('Saved galaxy has no bodies — discarding it, re-fetching galaxy.json');
        }
        lsRemove(STORAGE_KEY);
      } catch (e) { console.error('Saved galaxy is unparseable, re-fetching:', e); }
    }
    try { adoptData(await fetchSaved()); } catch (e) {
      console.error('galaxy.json failed to load (' + e.message + ') — rendering an EMPTY galaxy');
      adoptData(createEmptyGalaxy());
    }
  }

  /* Every edit ends in autosave() or rebuildMarkers(), so both must notify */
  const dataListeners = [];
  function notifyDataChanged() {
    for (const fn of dataListeners) fn();
  }

  let saveFailed = false;
  function autosave() {
    galaxyData.meta.lastModified = new Date().toISOString();
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(galaxyData));
      saveFailed = false;
    } catch (e) {
      saveFailed = true;
      console.error('Galaxy autosave to localStorage failed:', e);
    }
    notifyDataChanged();
  }

  function exportJSON() {
    const blob = new Blob([JSON.stringify(galaxyData, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'galaxy-update.json'; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 500);
  }

  function importJSON(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = async (e) => {
        try {
          const next = JSON.parse(e.target.result);
          if (!next?.bodies) throw new Error('imported JSON has no bodies');
          adoptData(next);
          await view3d?.rebakeAtlases();
          rebuildMarkers();
          autosave();
          resolve(galaxyData);
        } catch (err) { reject(err); }
      };
      reader.onerror = reject;
      reader.readAsText(file);
    });
  }

  /* A 3D build waits for this through settled() */
  let reverting = null;
  /* Resolves to false, with every edit kept, when galaxy.json can't load */
  function revertToSaved(onLoaded) {
    reverting ??= (async () => {
      let saved;
      try { saved = await fetchSaved(); } catch (e) {
        console.error('Revert failed, galaxy.json: ' + e.message);
        return false;
      }
      adoptData(saved);
      lsRemove(STORAGE_KEY);
      saveFailed = false;
      onLoaded?.();
      await view3d?.rebakeAtlases();
      rebuildMarkers();
      return true;
    })().finally(() => { reverting = null; });
    return reverting;
  }

  function generateId(name) {
    const base = (name || 'unnamed-body')
      .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    if (!galaxyData.bodies[base]) return base;
    let n = 2;
    while (galaxyData.bodies[base + '-' + n]) n++;
    return base + '-' + n;
  }

  function drawnRadius(id) {
    const body = galaxyData.bodies[id];
    const { instanceScale } = bodyMeta.get(id);
    if (isGasNGripe(id, body)) return instanceScale * Math.sqrt(3) / 2;
    if (body.type === 'star') return MARKER_RADIUS * instanceScale * parseMK(body.spectralClass, body.visual?.size).radius;
    return MARKER_RADIUS * instanceScale * (body.type === 'station' ? 1 : getBodyRadius(body));
  }

  /* Deepest first, so planets make room for their moons */
  function placeRealOrbits(childrenOf) {
    const bodies = galaxyData.bodies;
    const reach = new Map();
    for (let depth = 3; depth > 0; depth--) {
      for (const parentId of depthBuckets[depth - 1]) {
        const { orbitScale } = bodies[bodyMeta.get(parentId).rootId];
        const crowded = orbitScale > 0;
        const scale = !crowded ? 1 : depth > 1 ? MOON_PULL : orbitScale;
        const margin = MARKER_RADIUS * DEPTH_SCALE[depth] * (crowded && depth === 1 ? Math.max(0.5, scale) : 0.5);
        const parentRadius = drawnRadius(parentId);
        const family = (childrenOf.get(parentId) || []).map(id => {
          const { orbital } = bodyMeta.get(id);
          /* A hand-set orbit keeps its drawn lap and ellipse */
          const handSet = !!bodies[id].orbital?.handSet;
          const km = handSet ? null : realOrbitKm(bodies[id], bodies[parentId]);
          const { a, e } = bodies[id].orbital ?? {};
          /* A hand-set distance may lie inside the parent */
          const inside = a != null && a < parentRadius + drawnRadius(id);
          const fixed = inside || handSet || (km === null && !crowded);
          const wanted = e ?? generateOrbitalDefaults(id, depth).e;
          return { id, orbital, km, inside, fixed, a: orbital.a, wide: crowded && e != null,
            radius: Math.max(drawnRadius(id), reach.get(id) ?? 0),
            e: fixed ? orbital.e : crowded ? Math.min(wanted, ELLIPSE_MAX) : wanted };
        });
        for (const o of family) {
          if (o.km !== null) o.orbital.period = keplerPeriod(o.km, bodies[o.id], bodies[parentId]);
        }
        const real = family.filter(o => o.km !== null);
        if (real.length || (crowded && family.length)) {
          const layout = real.map(o => o.a);
          const lo = Math.min(...layout) * (depth > 1 ? (1 + scale) / 2 : scale);
          const spread = logSpread(real.map(o => o.km), lo, Math.max(lo, Math.max(...layout) * scale));
          for (const o of family) {
            if (!o.fixed) o.a = o.km === null ? o.a * scale : spread[real.indexOf(o)];
          }
          family.sort((x, y) => x.a - y.a);

          /* Hand-set ellipses get room, except in a big moon swarm, whose orbits may cross */
          const swarm = depth > 1 && family.filter(o => o.wide).length > 3;
          const row = o => ({ a: o.a, fixed: o.fixed, size: o.radius + (o.fixed || (o.wide && !swarm) ? o.a * o.e : 0) });
          const rows = family.map(row);
          if (!family[0].inside) rows.unshift({ a: 0, size: parentRadius, fixed: true });
          const first = rows.length - family.length;
          let placed;
          /* A kept ellipse widens with distance, so the spacing iterates */
          for (let pass = crowded ? 40 : 1; pass > 0; pass--) {
            placed = spaceOrbits(rows, margin);
            family.forEach((o, i) => { rows[i + first].size = row({ ...o, a: placed[i + first] }).size; });
          }

          family.forEach((o, i) => {
            if (o.fixed) return;
            const at = i + first;
            const room = j => (Math.abs(placed[at] - placed[j]) - rows[at].size - rows[j].size - margin / 2) / 2;
            const free = Math.min(at > 0 ? room(at - 1) : Infinity, at < rows.length - 1 ? room(at + 1) : Infinity);
            o.orbital.e = o.wide ? o.e : Math.max(0, Math.min(o.e, free / placed[at]));
            o.orbital.a = placed[at];
          });
          family.forEach((o, i) => { bodyMeta.get(o.id).computedOrder = i + 1; });
        }
        reach.set(parentId, Math.max(0, ...family.map(o => o.orbital.a * (1 + o.orbital.e) + o.radius)));
      }
    }
  }

  function resolveHierarchy() {
    bodyMeta.clear();
    bodyWorldPos.clear();
    for (let d = 0; d < 4; d++) depthBuckets[d] = [];

    const bodies = galaxyData.bodies;
    const childrenOf = new Map();
    for (const [id, body] of Object.entries(bodies)) {
      if (body.parentId) {
        if (!childrenOf.has(body.parentId)) childrenOf.set(body.parentId, []);
        childrenOf.get(body.parentId).push(id);
      }
    }

    for (const [id, body] of Object.entries(galaxyData.bodies)) {
      if (!body.position || body.parentId) continue;
      const instanceScale = isGasNGripe(id, body)
        ? (FULL_SIZE_CUBES.has(id) ? CUBE_FULL : CUBE_SMALL) * DEPTH_SCALE[0] : DEPTH_SCALE[0];
      bodyMeta.set(id, {
        depth: 0, parentId: null, rootId: id, parentStarId: null, starRootId: id, orbital: null, instanceScale,
      });
      depthBuckets[0].push(id);
      bodyWorldPos.set(id, { x: 0, y: 0, z: 0 });
    }

    preferStation.clear();
    for (let depth = 1; depth < 4; depth++) {
      for (const parentId of depthBuckets[depth - 1]) {
        const childIds = (childrenOf.get(parentId) || []).filter(id => galaxyData.bodies[id]);
        if (childIds.length === 0) continue;

        let maxChildRadius = 1.0;
        for (const cid of childIds) {
          const r = getBodyRadius(galaxyData.bodies[cid]);
          if (r > maxChildRadius) maxChildRadius = r;
        }
        /* 2.8: the diameter plus 40% */
        const radiusPadding = MARKER_RADIUS * DEPTH_SCALE[Math.min(depth, 3)] * maxChildRadius * 2.8;

        let minR, spacing;
        if (depth === 1) {
          minR = ORBIT_RADIUS[1][0];
          spacing = Math.max(2.0, radiusPadding);
        } else {
          const parentA = bodyMeta.get(parentId)?.orbital?.a || 3;
          const maxR = parentA * 0.35;
          minR = maxR * 0.25;
          spacing = Math.max(radiusPadding, 0.15, (maxR - minR) / Math.max(childIds.length, 1));
        }

        const orbitals = childIds.map(id => {
          const body = galaxyData.bodies[id];
          const defaults = generateOrbitalDefaults(id, depth);
          return { id, orbital: body.orbital ? { ...defaults, ...body.orbital } : defaults };
        });
        orbitals.sort(compareOrbits(bodies));

        for (let i = 0; i < orbitals.length; i++) {
          const src = galaxyData.bodies[orbitals[i].id]?.orbital;
          const hasExplicitA = src?.a != null;
          const a = hasExplicitA ? orbitals[i].orbital.a : minR + (i + 0.5) * spacing;
          orbitals[i].orbital.a = a;
          if (src?.e == null)
            orbitals[i].orbital.e = Math.min(orbitals[i].orbital.e, spacing / (2 * a + spacing));
        }

        /* Weaker in big families, because the nudges compound outward */
        const resStrength = orbitals.length <= 4 ? 0.6 : 0.3;
        for (let i = 1; i < orbitals.length; i++) {
          if (galaxyData.bodies[orbitals[i].id]?.orbital?.a != null) continue;
          const inner = orbitals[i - 1].orbital.a;
          const outer = orbitals[i].orbital.a;
          const ratio = Math.pow(outer / inner, 1.5);
          const resRng = createRng(hashString(orbitals[i].id) + 314);
          const nudged = nudgeToResonance(ratio, resRng, resStrength);
          if (nudged === ratio) continue;
          const maxA = minR + (i + 0.5) * spacing * 1.5;
          const newA = Math.min(inner * Math.pow(nudged, 2 / 3), maxA);
          orbitals[i].orbital.a = newA;
          if (galaxyData.bodies[orbitals[i].id]?.orbital?.e == null)
            orbitals[i].orbital.e = Math.min(orbitals[i].orbital.e,
              spacing / (2 * newA + spacing));
        }

        /* After the nudges settle the radii */
        let outerStation = null, outerA = -Infinity;
        for (const o of orbitals) {
          if (galaxyData.bodies[o.id]?.type !== 'station') continue;
          if (o.orbital.a > outerA) { outerA = o.orbital.a; outerStation = o.id; }
        }
        if (outerStation) preferStation.set(parentId, outerStation);

        if (depth >= 2) {
          const parentOrb = bodyMeta.get(parentId)?.orbital;
          const poleRng = createRng(hashString(parentId) + 84);
          const baseTilt = (parentOrb?.incl || 0) + (10 + poleRng.next() * 20) * (Math.PI / 180);
          const baseAz = (parentOrb?.Omega || 0) + (poleRng.next() - 0.5) * 0.5;
          for (let i = 0; i < orbitals.length; i++) {
            const src = galaxyData.bodies[orbitals[i].id]?.orbital;
            const scatter = createRng(hashString(orbitals[i].id) + 199);
            if (src?.incl != null)
              orbitals[i].orbital.incl = src.incl * (Math.PI / 180);
            else
              orbitals[i].orbital.incl = Math.max(0, baseTilt + scatter.gauss() * 5 * (Math.PI / 180));
            if (src?.Omega != null)
              orbitals[i].orbital.Omega = src.Omega * (Math.PI / 180);
            else
              orbitals[i].orbital.Omega = baseAz + scatter.gauss() * 8 * (Math.PI / 180);
            if (src?.omega != null)
              orbitals[i].orbital.omega = src.omega * (Math.PI / 180);
            if (src?.M0 != null)
              orbitals[i].orbital.M0 = src.M0 * (Math.PI / 180);
          }
        } else {
          const poleRng = createRng(hashString(parentId) + 42);
          const parentBody = galaxyData.bodies[parentId];
          const poleTilt = parentBody?.poleAngle != null
            ? parentBody.poleAngle * (Math.PI / 180)
            : (15 + poleRng.next() * 35) * (Math.PI / 180);
          const poleAzimuth = poleRng.next() * TWO_PI;
          for (let i = 0; i < orbitals.length; i++) {
            const src = galaxyData.bodies[orbitals[i].id]?.orbital;
            const scatter = createRng(hashString(orbitals[i].id) + 99);
            if (src?.incl != null)
              orbitals[i].orbital.incl = src.incl * (Math.PI / 180);
            else
              orbitals[i].orbital.incl = Math.max(0, poleTilt + scatter.gauss() * 3 * (Math.PI / 180));
            if (src?.Omega != null)
              orbitals[i].orbital.Omega = src.Omega * (Math.PI / 180);
            else
              orbitals[i].orbital.Omega = poleAzimuth + scatter.gauss() * 2 * (Math.PI / 180);
            if (src?.omega != null)
              orbitals[i].orbital.omega = src.omega * (Math.PI / 180);
            if (src?.M0 != null)
              orbitals[i].orbital.M0 = src.M0 * (Math.PI / 180);
          }
        }

        const parentMeta = bodyMeta.get(parentId);
        const parentIsStar = bodies[parentId].type === 'star';
        const parentStarId = parentIsStar ? parentId : parentMeta.parentStarId;
        const depthFactor = DEPTH_SCALE[Math.min(depth, 3)];
        for (let oi = 0; oi < orbitals.length; oi++) {
          const o = orbitals[oi];
          const instanceScale = isGasNGripe(o.id, galaxyData.bodies[o.id])
            ? (FULL_SIZE_CUBES.has(o.id) ? CUBE_FULL : CUBE_SMALL) * depthFactor
            : depthFactor;
          bodyMeta.set(o.id, {
            depth, parentId, rootId: parentMeta.rootId, parentStarId,
            starRootId: parentIsStar ? parentMeta.starRootId : o.id,
            orbital: o.orbital, instanceScale, computedOrder: oi + 1,
          });
          depthBuckets[depth].push(o.id);
          bodyWorldPos.set(o.id, { x: 0, y: 0, z: 0 });
        }
      }
    }

    placeRealOrbits(childrenOf);

    const starFamilies = new Map();
    for (const [id, meta] of bodyMeta) {
      if (bodies[id].type !== 'star') continue;
      const rootId = meta.starRootId;
      if (!starFamilies.has(rootId)) {
        // Breadth-first JSON order sets pool priority, even for stars past the render depth
        const family = [rootId];
        for (let i = 0; i < family.length; i++) {
          for (const childId of childrenOf.get(family[i]) || []) {
            if (bodies[childId].type === 'star') family.push(childId);
          }
        }
        starFamilies.set(rootId, family);
      }
      meta.starFamily = starFamilies.get(rootId);
    }

    systemMembers.clear();
    // Ship spawning needs JSON order, and unpositioned bodies too
    for (const id in bodies) {
      const meta = bodyMeta.get(id);
      let rootId = meta?.rootId ?? id;
      if (!meta) {
        let guard = 0;
        while (bodies[rootId] && bodies[rootId].parentId && guard++ < 16) rootId = bodies[rootId].parentId;
      }
      if (!systemMembers.has(rootId)) systemMembers.set(rootId, []);
      systemMembers.get(rootId).push(id);
    }
    for (const ids of systemMembers.values()) Object.freeze(ids);
    hierarchyBodies = bodies;

    const orphaned = depthBuckets[3].flatMap(id => childrenOf.get(id) || []);
    if (orphaned.length) {
      console.warn('Galaxy hierarchy deeper than 3 levels; not rendered: ' + orphaned.join(', '));
    }
  }

  function rebuildMarkers() {
    resolveHierarchy();
    view3d?.rebuildMarkers();
    notifyDataChanged();
  }

  /* null unless a planet or moon. Mirrors planetSpins in systems.js and detailSpin in planet-detail.js. */
  function autoSpin(id) {
    const body = galaxyData.bodies[id];
    if (body?.type !== 'planet' && body?.type !== 'moon') return null;
    const { mode, seed, lumpiness } = parsePlanetType(body, id, findParentStar(id, galaxyData.bodies), galaxyData.bodies);
    if (mode === 1 || mode === 8) {
      const rng = createRng(seed + 777), isLumpy = (lumpiness || 0) > 0.05;
      const tilt = isLumpy ? 15 + rng.next() * 75 : 5 + rng.next() * 25;
      rng.next();
      return { tilt: +tilt.toFixed(1), speed: +(isLumpy ? 0.06 + rng.next() * 0.18 : 0.03 + rng.next() * 0.08).toFixed(3) };
    }
    const rng = createRng(hashString(id) + 333);
    const tilt = body.axialTilt ?? (0.15 + rng.next() * 0.4) * 180 / Math.PI;
    rng.next();
    return { tilt: +tilt.toFixed(1), speed: +((0.08 + rng.next() * 0.12) * (rng.next() > 0.5 ? 1 : -1)).toFixed(3) };
  }

  /* Roots skip galactic rotation, because the 2D map's glow can't turn. Reuses out's entries. */
  function flattenPositionsInto(out, rotationTime) {
    for (const id of depthBuckets[0]) {
      const p = galaxyData.bodies[id]?.position;
      if (!p) continue;
      const e = out.get(id);
      if (e) { e.x = p.x; e.z = p.z; } else out.set(id, { x: p.x, z: p.z });
    }
    for (let d = 1; d < 4; d++) {
      for (const id of depthBuckets[d]) {
        const meta = bodyMeta.get(id);
        const pw = out.get(meta.parentId);
        if (!pw) continue;
        const off = orbitalOffsetInto(meta.orbital, rotationTime, _flatOff);
        const e = out.get(id);
        if (e) { e.x = pw.x + off.x; e.z = pw.z + off.z; } else out.set(id, { x: pw.x + off.x, z: pw.z + off.z });
      }
    }
    return out;
  }

  const flattenPositions = (rotationTime) => flattenPositionsInto(new Map(), rotationTime);

  /* Closed loop of [x, z] pairs relative to the parent */
  function sampleOrbitXZ(id, count = 64) {
    const orb = bodyMeta.get(id)?.orbital;
    if (!orb) return null;
    const pts = new Float32Array((count + 1) * 2);
    for (let i = 0; i <= count; i++) {
      const p = orbitalPointXZ(orb, (i / count) * TWO_PI);
      pts[i * 2] = p.x;
      pts[i * 2 + 1] = p.z;
    }
    return pts;
  }

  function addBody(id, body) {
    galaxyData.bodies[id] = body;
    rebuildMarkers();
    autosave();
  }

  function updateBody(id, changes) {
    if (!galaxyData.bodies[id]) return;
    Object.assign(galaxyData.bodies[id], changes);
    rebuildMarkers();
    autosave();
  }

  /* Takes the whole subtree; returns everything removed, for undo */
  function removeBody(id) {
    const doomed = new Set([id]);
    const queue = [id];
    while (queue.length > 0) {
      const parentId = queue.shift();
      for (const [cid, body] of Object.entries(galaxyData.bodies)) {
        if (body.parentId === parentId && !doomed.has(cid)) { doomed.add(cid); queue.push(cid); }
      }
    }
    const removed = { bodies: {}, lanes: {} };
    for (const doomedId of doomed) {
      removed.bodies[doomedId] = galaxyData.bodies[doomedId];
      delete galaxyData.bodies[doomedId];
    }
    for (const [hlId, hl] of Object.entries(galaxyData.hyperlanes)) {
      if (doomed.has(hl.fromId) || doomed.has(hl.toId)) {
        removed.lanes[hlId] = hl;
        delete galaxyData.hyperlanes[hlId];
      } else if (hl.via?.some(v => doomed.has(v))) {
        removed.lanes[hlId] = JSON.parse(JSON.stringify(hl));
        hl.via = hl.via.filter(v => !doomed.has(v));
      }
    }
    rebuildMarkers();
    autosave();
    return removed;
  }

  await loadData();
  resolveHierarchy();

  return {
    getData: () => galaxyData,
    addBody,
    updateBody,
    removeBody,
    generateId,
    exportJSON,
    importJSON,
    revertToSaved,
    settled: () => Promise.resolve(reverting).catch(() => {}),
    saveFailed: () => saveFailed,
    rebuildMarkers,
    autosave,
    autoSpin,
    rebakeSinglePlanet: (id) => view3d?.rebakeSinglePlanet(id),
    rebakeSingleStar: (id) => view3d?.rebakeSingleStar(id),
    setStations3DEnabled: (v) => view3d?.setStations3DEnabled(v),
    getBodyMeta: (id, bodies = hierarchyBodies) => bodies === hierarchyBodies ? bodyMeta.get(id) || null : null,
    getSystemMembers: (rootId) => hierarchyBodies === galaxyData.bodies ? systemMembers.get(rootId) ?? [] : null,
    flattenPositions,
    flattenPositionsInto,
    onDataChanged: (fn) => { dataListeners.push(fn); },
    sampleOrbitXZ,
    getPreferStation: (id) => preferStation.get(id) || id,
    /* null is final, so a build that outlives its device can't attach */
    attach3D: (hooks) => {
      sealed ||= !hooks;
      view3d = sealed ? null : hooks;
    },
    /* false between an import and the rebuild that follows it */
    isHierarchyCurrent: () => hierarchyBodies === galaxyData.bodies,
    bodyMeta, bodyWorldPos, depthBuckets, preferStation,
  };
}
