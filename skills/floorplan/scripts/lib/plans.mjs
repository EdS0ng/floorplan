// floorplan change plans (fp2): what someone intends to do to the map, written before the code changes. A plan is an
// authored file, plans/<slug>.json (references/schema.md, "Change plans"). It is not a blueprint: that is plan.json,
// a whole system that isn't built yet, and lib/blueprint.mjs reads it.
//
//   readPlans(dir, opts)                  reads the files, and leaves out the ones whose form is wrong
//   resolvePlan(raw, graph, opts)         checks a plan against a map: which ops landed, its altitude, its ghosts
//   applyOps(graph, ops, ghosts)          a copy of a map with ops done to it
//   comparePlan(plan, delta, base, head)  what a code change did that the plan doesn't say, and the reverse
//   foldPlans(opts)                       build.mjs's side: graph.plans, the warnings and the PLANS lines
//
// A "ghost" is a planned part or link that isn't on the map yet. Ghosts stay in graph.plans and never enter
// graph.nodes, graph.files or graph.links. Nothing a plan file holds can fail a build: every problem is a warning.

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { readJsonFile } from './common.mjs';
import { maskSecrets } from './health.mjs';
import { LEVELS, ROLES, deriveLevels, effectiveRoles, levelFits, nodeFields } from './model.mjs';
import { ALTITUDES, compareMaps } from './delta.mjs';

export const PLAN_SCHEMA = 'floorplan/change-plan@1';
/** "proposed" and "approved" plans are open: the map draws them. "done" and "dropped" ones are only listed. */
export const STATUSES = ['proposed', 'approved', 'done', 'dropped'];
export const OPS = ['add', 'change', 'remove', 'link', 'unlink'];
// the same lists as build.mjs, which runs on import and so can't be imported (a test compares them)
export const NODE_KINDS = ['ui', 'service', 'worker', 'library', 'feature', 'data', 'config', 'test', 'script', 'infra', 'external'];
export const LINK_KINDS = ['import', 'call', 'http', 'rpc', 'event', 'queue', 'data', 'config'];

const UNASSIGNED = 'unassigned';
const ID_RULE = /^[A-Za-z0-9_.\-]+$/; // the rule build.mjs has for node ids
const isStr = (v) => typeof v === 'string' && v.length > 0;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const some = (list, max = 3) => (list.length > max ? `${list.slice(0, max).join(', ')} and ${list.length - max} more` : list.join(', '));
/** A value from a plan file as a warning quotes it: short, on one line. */
const shown = (v) => { const s = JSON.stringify(v) ?? 'nothing'; return s.length > 60 ? `${s.slice(0, 57)}…` : s; };
const maskFields = (obj, keys) => { for (const k of keys) if (typeof obj?.[k] === 'string') obj[k] = maskSecrets(obj[k]); };

// ---------- reading ----------

const planFiles = (dir) => { try { return fs.readdirSync(path.join(dir, 'plans')).filter((n) => n.endsWith('.json')).sort(); } catch { return []; } };

/**
 * Reads plans/*.json in a map folder. Returns { plans, warnings }: each plan as { id, file, title, request, status,
 * ops, hash }, with the ops as written and `hash` over them. A plan is known by its file name, so that is its id.
 * A file that isn't valid JSON, has another $schema, or holds an op this version doesn't know is left out whole:
 * half a plan would be a different plan. `scrubFields(obj, keys, file, where)` masks secret-looking text in place.
 */
export function readPlans(dir, { scrubFields = maskFields } = {}) {
  const plans = [], warnings = [];
  for (const name of planFiles(dir)) {
    const file = `plans/${name}`, id = name.slice(0, -'.json'.length);
    const leaveOut = (why) => warnings.push(`${file} is left out: ${why}`);
    let p;
    try { p = readJsonFile(path.join(dir, 'plans', name)); } catch (e) { leaveOut(`it is not valid JSON (${e.message})`); continue; }
    if (!isObj(p)) { leaveOut('it must be an object'); continue; }
    if (p.$schema !== PLAN_SCHEMA) { leaveOut(`its $schema is ${shown(p.$schema)}, not "${PLAN_SCHEMA}"`); continue; }
    if (!Array.isArray(p.ops)) { leaveOut('"ops" must be a list'); continue; }
    const odd = p.ops.findIndex((o) => !isObj(o) || !OPS.includes(o.op));
    if (odd >= 0) { leaveOut(`ops[${odd}] has the op ${shown(p.ops[odd]?.op)}, which is not one of ${OPS.join(', ')}`); continue; }
    if (p.id !== undefined && p.id !== id) warnings.push(`${file} has the id ${shown(p.id)}. A plan goes by its file name, so it is "${id}" on the map.`);
    if (!isStr(p.title)) warnings.push(`${file} has no title`);
    if (p.status !== undefined && !STATUSES.includes(p.status)) warnings.push(`${file} has the status ${shown(p.status)}, which is not one of ${STATUSES.join(', ')}. It is read as "proposed".`);
    const hash = createHash('sha256').update(JSON.stringify(p.ops)).digest('hex').slice(0, 16); // of the ops as written
    scrubFields(p, ['title', 'request'], file, '');
    p.ops.forEach((o, i) => { scrubFields(o, ['note'], file, `ops[${i}]`); if (isObj(o.node)) scrubFields(o.node, ['label', 'summary'], file, `ops[${i}].node`); });
    plans.push({
      id, file, title: isStr(p.title) ? p.title : id, request: isStr(p.request) ? p.request : '', status: STATUSES.includes(p.status) ? p.status : 'proposed', ops: p.ops, hash,
    });
  }
  return { plans, warnings };
}

// ---------- a map, and ops done to it ----------

/** Whether a node is `top` or sits somewhere under it. `parents` is a Map of id to parent id. */
function within(id, top, parents) {
  for (const seen = new Set(); id && !seen.has(id); id = parents.get(id)) { if (id === top) return true; seen.add(id); }
  return false;
}
const parentsOf = (nodes) => new Map(nodes.map((n) => [n.id, n.parent || null]));

/** Finds the links an op with { from, to, kind } means: that kind, from inside `from` to inside `to`. A test's links don't count. */
function linkFinder(graph) {
  const parents = parentsOf(graph.nodes), files = new Map(graph.files.map((f) => [f.p, f]));
  const owner = (end) => { if (!end.startsWith('f:')) return end.slice(2); const f = files.get(end.slice(2)); return f && !f.t ? f.n : null; };
  const ends = graph.links.map((l) => ({ l, a: owner(l.a), b: owner(l.b) })).filter((x) => x.a && x.b);
  return (op) => ends.filter(({ l, a, b }) => l.k === op.kind && within(a, op.from, parents) && within(b, op.to, parents)).map((x) => x.l);
}

/** A graph without a node, the parts in it, their files, and the links that end there. */
function without(graph, id) {
  const parents = parentsOf(graph.nodes);
  if (!parents.has(id)) return graph;
  const gone = new Set(graph.nodes.filter((n) => within(n.id, id, parents)).map((n) => n.id));
  const goneFiles = new Set(graph.files.filter((f) => gone.has(f.n)).map((f) => f.p));
  const left = (end) => (end.startsWith('f:') ? !goneFiles.has(end.slice(2)) : !gone.has(end.slice(2)));
  return { ...graph, nodes: graph.nodes.filter((n) => !gone.has(n.id)), files: graph.files.filter((f) => !goneFiles.has(f.p)), links: graph.links.filter((l) => left(l.a) && left(l.b)) };
}
const cut = (graph, op) => { const found = new Set(linkFinder(graph)(op)); return found.size ? { ...graph, links: graph.links.filter((l) => !found.has(l)) } : graph; };
const join = (graph, op) => ({ ...graph, links: [...graph.links, { a: `n:${op.from}`, b: `n:${op.to}`, k: op.kind, w: 1 }] });

/**
 * A copy of `graph` with ops done to it. `ghosts` is a Map of id to the node each "add" puts there. A part that is
 * removed takes the parts in it, its files and its links along. "change" alters nothing a graph shows.
 */
export function applyOps(graph, ops, ghosts) {
  let g = { ...graph, nodes: [...graph.nodes, ...ops.filter((o) => o.op === 'add').map((o) => ghosts.get(o.node))] };
  for (const o of ops) if (o.op === 'remove') g = without(g, o.node);
  for (const o of ops) if (o.op === 'unlink') g = cut(g, o);
  for (const o of ops) if (o.op === 'link') g = join(g, o);
  return g;
}

/** A graph as it was before the ops that landed. A part that is gone comes back as far as the delta or its id tells. */
function undoLanded(graph, ops, ghosts, delta) {
  let g = graph;
  for (const o of ops) if (o.op === 'add') g = without(g, o.node); // also one that is there but not as planned
  for (const o of ops) if (o.op === 'link' && o.landed) g = cut(g, o);
  for (const o of ops) {
    if (o.op !== 'remove' || !o.landed) continue;
    // ids are dotted by parent by convention, so without a delta the longest part of the id that is on the map is its parent
    const ids = new Set(g.nodes.map((n) => n.id)), parts = o.node.split('.');
    let parent = null;
    for (let i = parts.length - 1; i > 0 && !parent; i--) if (ids.has(parts.slice(0, i).join('.'))) parent = parts.slice(0, i).join('.');
    g = { ...g, nodes: [...g.nodes, delta?.nodes.removed.find((n) => n.id === o.node) || { id: o.node, parent, label: o.node, kind: 'feature', ...(parent ? {} : { level: 'module' }) }] };
  }
  for (const o of ops) if (o.op === 'unlink' && o.landed) g = join(g, o);
  return g;
}

/** The altitude of a plan and why: the delta's own rule, on the map before the plan and the map with all of it done. */
function altitudeOf(graph, ops, ghosts, delta, label) {
  const before = undoLanded(graph, ops, ghosts, delta);
  let { altitude, why } = compareMaps(before, applyOps(before, ops, ghosts));
  // a graph can't show a change inside a part, so what the plan says about it counts
  const changes = ops.filter((o) => o.op === 'change'), interfaces = changes.filter((o) => o.interface);
  const atLeast = (level, reason) => {
    if (ALTITUDES.indexOf(altitude) > ALTITUDES.indexOf(level)) { altitude = level; why = []; }
    if (altitude === level) why = [...why, reason];
  };
  if (interfaces.length) atLeast('module', `Changes what other parts use in ${some(interfaces.map((o) => label(o.node)))}`);
  if (changes.length) atLeast('code', `Changes the code of ${some(changes.map((o) => label(o.node)))}`);
  return { altitude, why: altitude === 'none' ? [ops.length ? 'Its ops leave the map as it is.' : 'It has no ops.'] : why };
}

// ---------- one plan against a map ----------

/** Whether a delta shows a part, or a part in it, changed. With `iface`, only a change to what other parts import. */
function changedIn(delta, id, iface, parents) {
  const all = new Map([...parentsOf(delta.nodes.removed), ...parents]);
  const inside = (x) => within(x, id, all);
  if (iface) return delta.interfaces.some((i) => inside(i.node));
  const f = delta.files;
  return [...f.added, ...f.edited, ...f.moved, ...f.renamed, ...f.removed].some((x) => inside(x.node) || (x.was && inside(x.was.node)))
    || [...delta.nodes.added, ...delta.nodes.removed, ...delta.nodes.changed].some((n) => inside(n.id));
}

/** The nodes a plan adds, checked, as { ghosts: Map of id to node, differs: Map of id to fields, bad: Set of op indexes }. */
function readAdds(raw, graph, byId, didYouMean, warn) {
  const lanes = new Map((graph.meta?.model?.lanes || []).map((l) => [l.id, l]));
  const ghosts = new Map(), differs = new Map(), bad = new Set(), waiting = new Map();
  raw.ops.forEach((o, i) => {
    if (o.op !== 'add') return;
    const n = o.node;
    const reject = (why) => { bad.add(i); warn(i, `is left out: ${why}`); };
    if (!isObj(n)) return reject('"add" needs a "node" object');
    if (!isStr(n.id) || !ID_RULE.test(n.id) || n.id === UNASSIGNED) return reject(`node.id ${shown(n.id)} is not an id a node can have`);
    if (waiting.has(n.id)) return reject(`the plan adds "${n.id}" twice`);
    if (!isStr(n.label)) return reject(`node "${n.id}" needs a label`);
    if (n.parent !== undefined && n.parent !== null && !isStr(n.parent)) return reject(`node.parent ${shown(n.parent)} is not a node id`);
    const pick = (key, ok, all) => { if (n[key] === undefined || ok(n[key])) return n[key]; warn(i, `node.${key} ${shown(n[key])} is ignored: it is not one of ${all.join(', ')}${didYouMean(String(n[key]), all)}`); return undefined; };
    const lane = pick('lane', (v) => lanes.has(v), [...lanes.keys()]);
    const kind = pick('kind', (v) => NODE_KINDS.includes(v), NODE_KINDS) ?? lanes.get(lane)?.kind ?? 'feature';
    const role = pick('role', (v) => ROLES.includes(v), ROLES), level = pick('level', (v) => LEVELS.includes(v), LEVELS);
    const node = { id: n.id, parent: n.parent || null, label: n.label, kind, summary: isStr(n.summary) ? n.summary : '' };
    waiting.set(n.id, { i, node: kind === 'external' ? node : { ...node, ...(level ? { level } : {}), ...(role ? { role } : {}), ...(lane ? { lane } : {}) } });
  });
  // a part inside itself would send every walk up the map round for ever. The plan's parents go before the map's
  // (and again without the ones left out: where the map has such a part may close another ring)
  for (let before = -1; waiting.size !== before;) {
    before = waiting.size;
    const planned = parentsOf([...byId.values(), ...[...waiting.values()].map((w) => w.node)]);
    for (const [id, { i }] of [...waiting].filter(([x]) => within(planned.get(x), x, planned))) { waiting.delete(id); bad.add(i); warn(i, `is left out: its parents lead back to "${id}" itself`); }
  }
  // a part goes in once its parent is there, so one whose parent isn't anywhere never does
  for (let before = -1; ghosts.size !== before;) {
    before = ghosts.size;
    for (const [id, { node }] of waiting) if (!ghosts.has(id) && (!node.parent || byId.has(node.parent) || ghosts.has(node.parent))) ghosts.set(id, node);
  }
  for (const [id, { i, node }] of waiting) if (!ghosts.has(id)) { bad.add(i); warn(i, `is left out: its parent "${node.parent}" is not on the map, and the plan does not add it${didYouMean(node.parent, [...byId.keys()])}`); }
  // level and role, by the rules every other node goes by
  const all = () => [...graph.nodes.filter((n) => !ghosts.has(n.id)), ...ghosts.values()];
  const above = deriveLevels(all());
  for (const n of ghosts.values()) if (n.level && !levelFits(n.level, above.get(n.parent))) { warn(waiting.get(n.id).i, `node.level "${n.level}" is ignored: it does not fit under "${n.parent}", which is a ${above.get(n.parent)}`); delete n.level; }
  const levels = deriveLevels(all()), roles = effectiveRoles(all());
  for (const n of ghosts.values()) {
    if (n.kind !== 'external') Object.assign(n, { level: levels.get(n.id), role: roles.get(n.id) });
    const now = byId.get(n.id);
    if (!now) continue;
    const fields = [...((now.parent || null) !== n.parent ? ['parent'] : []), ...(n.lane && now.lane !== n.lane ? ['lane'] : [])];
    if (fields.length) { differs.set(n.id, fields); warn(waiting.get(n.id).i, `"${n.id}" is on the map, but with another ${fields.join(' and ')} than planned`); }
  }
  return { ghosts, differs, bad };
}

/**
 * Checks a plan from readPlans against a map with lanes. `graph` needs meta.model.lanes, nodes, files ({ p, n, t })
 * and links ({ a, b, k }), as graph.json has them. `delta`, when there is one for this map, tells whether a "change"
 * was made: the map alone can't. Returns { plan, warnings }, with `plan` in the shape graph.plans holds:
 *   { id, file, title, request, status, altitude, why, landed, leftOut?, ops, nodes, links }
 *   ops    { op, node } or { op, from, to, kind }, with interface and note where written, `text` (the op in words),
 *          `landed` (true, false, or null when nothing tells) and `differs` (fields of a part that is there, but not
 *          as planned)
 *   nodes  the ghost parts: { id, parent, label, kind, summary, level, role, lane }
 *   links  the ghost links: { a, b, k, op }, with `op` the index in ops
 * `landed` counts the ops that landed, and `leftOut` the ones that couldn't be read.
 */
export function resolvePlan(raw, graph, { delta = null, didYouMean = () => '' } = {}) {
  const warnings = [];
  const warn = (i, text) => warnings.push(`${raw.file} ops[${i}] ${text}`);
  const mapNodes = graph.nodes.filter((n) => n.id !== UNASSIGNED);
  const map = { ...graph, nodes: mapNodes }, byId = new Map(mapNodes.map((n) => [n.id, n])), parents = parentsOf(mapNodes);
  const { ghosts, differs, bad } = readAdds(raw, map, byId, didYouMean, warn);
  const removes = new Set(raw.ops.filter((o) => o.op === 'remove' && isStr(o.node)).map((o) => o.node));
  const label = (id) => byId.get(id)?.label || ghosts.get(id)?.label || id;
  const linksOf = linkFinder(map);
  const ops = [];
  raw.ops.forEach((o, i) => {
    if (bad.has(i)) return;
    const note = isStr(o.note) ? { note: o.note } : {};
    const unknown = (field) => { warn(i, `is left out: "${field}" ${shown(o[field])} is not on the map${typeof o[field] === 'string' ? didYouMean(o[field], [...byId.keys(), ...ghosts.keys()]) : ''}`); };
    if (o.op === 'add') {
      const n = ghosts.get(o.node.id), fields = differs.get(n.id);
      ops.push({ op: 'add', node: n.id, text: `New ${n.level || 'outside service'}: ${n.label}`, landed: byId.has(n.id) && !fields, ...(fields ? { differs: fields } : {}), ...note });
    } else if (o.op === 'change') {
      if (!byId.has(o.node)) return unknown('node');
      const iface = o.interface === true;
      ops.push({ op: 'change', node: o.node, ...(iface ? { interface: true } : {}), text: `Change ${label(o.node)}${iface ? ', and what other parts use in it' : ''}`, landed: delta ? changedIn(delta, o.node, iface, parents) : null, ...note });
    } else if (o.op === 'remove') {
      if (!isStr(o.node) || !ID_RULE.test(o.node) || o.node === UNASSIGNED) return unknown('node');
      ops.push({ op: 'remove', node: o.node, text: `Remove ${label(o.node)}`, landed: !byId.has(o.node), ...note });
    } else {
      // an end may also be a part the same plan adds, or one it removes that is gone by now
      const field = ['from', 'to'].find((k) => !isStr(o[k]) || !ID_RULE.test(o[k]) || !(byId.has(o[k]) || ghosts.has(o[k]) || removes.has(o[k])));
      if (field) return unknown(field);
      if (o.from === o.to) return warn(i, `is left out: it links "${o.from}" to itself`);
      if (!LINK_KINDS.includes(o.kind)) return warn(i, `is left out: kind ${shown(o.kind)} is not one of ${LINK_KINDS.join(', ')}${didYouMean(String(o.kind), LINK_KINDS)}`);
      const there = linksOf(o).length > 0;
      ops.push({ op: o.op, from: o.from, to: o.to, kind: o.kind, text: `${o.op === 'link' ? 'New link' : 'Remove the link'} ${label(o.from)} → ${label(o.to)} (${o.kind})`, landed: o.op === 'link' ? there : !there, ...note });
    }
  });
  const drawn = (id) => byId.has(id) || ghosts.has(id);
  const plan = {
    id: raw.id, file: raw.file, title: raw.title, request: raw.request, status: raw.status, ...altitudeOf(map, ops, ghosts, delta, label),
    landed: ops.filter((o) => o.landed).length, ...(ops.length < raw.ops.length ? { leftOut: raw.ops.length - ops.length } : {}), ops,
    nodes: [...ghosts.values()].filter((n) => !byId.has(n.id)),
    links: ops.flatMap((o, op) => (o.op === 'link' && !o.landed && drawn(o.from) && drawn(o.to) ? [{ a: `n:${o.from}`, b: `n:${o.to}`, k: o.kind, op }] : [])),
  };
  return { plan, warnings };
}

// ---------- a plan against what the code change did ----------

/**
 * Compares a plan with a delta, both for the same change. `plan` is resolvePlan's, made on `head` with this delta;
 * `base` and `head` are the two graphs the delta compared. Returns { unplanned, untouched }, lists of entries that
 * read like ops and carry `text`:
 *   unplanned  what the change did and the plan doesn't say. { op: 'add' | 'remove', node } (or `lane` in place of
 *              node), { op: 'link' | 'unlink', from, to, kind }, and one { op: 'change', node, interface?, fields?,
 *              files? } per part whose code, exports, or place on the map changed.
 *   untouched  the plan's ops that are not on the map after the change, as { op, ... } without note or landed.
 * What follows from an op is planned too: everything inside a part the plan adds, the links that go with a part that
 * is removed, and code edits in the part a planned link starts from. Test files and files off the map don't count.
 */
export function comparePlan(plan, delta, base, head) {
  const parents = new Map([...parentsOf(base.nodes), ...parentsOf(head.nodes)]);
  const labels = new Map([...base.nodes, ...head.nodes].map((n) => [n.id, n.label]));
  const label = (id) => labels.get(id) || id;
  const idsOf = (op, key = 'node') => plan.ops.filter((o) => o.op === op).map((o) => o[key]);
  const under = (id, tops) => tops.some((top) => within(id, top, parents));
  const adds = idsOf('add'), removes = idsOf('remove'), changes = idsOf('change');
  const edits = [...adds, ...removes, ...changes, ...idsOf('link', 'from'), ...idsOf('unlink', 'from')];
  const interfaces = [...adds, ...removes, ...plan.ops.filter((o) => o.interface).map((o) => o.node)];
  const unplanned = [];

  for (const id of delta.lanes.added) unplanned.push({ op: 'add', lane: id, text: `New lane: ${id}` });
  for (const id of delta.lanes.removed) unplanned.push({ op: 'remove', lane: id, text: `Removed lane: ${id}` });
  const newParts = delta.nodes.added.filter((n) => !under(n.id, adds)), goneParts = delta.nodes.removed.filter((n) => !under(n.id, removes));
  for (const n of newParts) unplanned.push({ op: 'add', node: n.id, text: `New ${n.level || 'outside service'}: ${n.label}` });
  for (const n of goneParts) unplanned.push({ op: 'remove', node: n.id, text: `Removed ${n.level || 'outside service'}: ${n.label}` });

  const says = (op, l) => plan.ops.some((o) => o.op === op && o.kind === l.kind && within(l.from, o.from, parents) && within(l.to, o.to, parents));
  const gone = new Set(delta.nodes.removed.map((n) => n.id));
  const inOnePlanned = (l) => adds.some((top) => within(l.from, top, parents) && within(l.to, top, parents));
  for (const l of delta.links.module.added) if (!says('link', l) && !inOnePlanned(l)) unplanned.push({ op: 'link', ...l, text: `New link ${label(l.from)} → ${label(l.to)} (${l.kind})` });
  for (const l of delta.links.module.removed) if (!says('unlink', l) && !gone.has(l.from) && !gone.has(l.to)) unplanned.push({ op: 'unlink', ...l, text: `Removed link ${label(l.from)} → ${label(l.to)} (${l.kind})` });

  // one entry per part that changed, with everything about it that the plan leaves unsaid
  const listed = new Set([...newParts, ...goneParts].map((n) => n.id));
  const parts = new Map();
  const part = (id) => { if (!parts.has(id)) parts.set(id, { op: 'change', node: id }); return parts.get(id); };
  for (const n of delta.nodes.changed) if (!under(n.id, changes)) part(n.id).fields = Object.keys(n.fields);
  const f = delta.files;
  // a file that moves into a part the plan adds, or out of one it removes, is that op being done
  const moved = f.moved.filter((x) => !under(x.node, adds) && !under(x.was.node, removes));
  for (const x of [...f.added, ...f.edited, ...f.renamed, ...f.removed, ...moved, ...moved.map((m) => m.was)]) {
    if (under(x.node, edits) || listed.has(x.node)) continue;
    const p = part(x.node);
    p.files = [...new Set([...(p.files || []), x.path])];
  }
  for (const i of delta.interfaces) if (!under(i.node, interfaces) && !listed.has(i.node)) { const p = part(i.node); p.interface = true; p.exports = [...(p.exports || []), ...i.added.map((n) => `+${n}`), ...i.removed.map((n) => `−${n}`)]; }
  for (const { exports: names, ...p } of parts.values()) {
    const what = [
      ...(p.fields ? [`its ${p.fields.join(' and ')}`] : []), ...(p.files ? [`${plural(p.files.length, 'file')}: ${some(p.files)}`] : []), ...(p.interface ? [`what other parts use: ${some(names)}`] : []),
    ];
    unplanned.push({ ...p, text: `Changed ${p.node === UNASSIGNED ? 'Unassigned' : label(p.node)} (${what.join('; ')})` });
  }
  const untouched = plan.ops.filter((o) => !o.landed).map(({ note, landed, ...o }) => (o.differs ? { ...o, text: `${o.text} (it is there, with another ${o.differs.join(' and ')})` } : o));
  return { unplanned, untouched };
}

/** What delta.json says about the plan it was compared with. `hash` tells a later build whether the plan was edited since. */
export const planRef = (plan, raw) => ({ id: plan.id, title: plan.title, altitude: plan.altitude, landed: plan.landed, ops: plan.ops.length, hash: raw.hash });

// ---------- build.mjs's side ----------

/**
 * Reads the map folder's plans for a build. `files` are { p, n, t }, `links` { a, b, k }, and `delta` is the fresh
 * delta of this map or null. Returns { plans, delta, warnings, report, result }: `plans` for graph.plans, null when
 * there is none; the delta, without its comparison with a plan that was edited or taken away since; the PLANS lines;
 * and a short list for --json. A map without lanes, or a blueprint, gets one warning and no plans.
 */
export function foldPlans({ dir, model, blueprint, nodes, files, links, delta, scrubFields, didYouMean }) {
  const none = { plans: null, delta, warnings: [], report: [], result: null };
  if (!planFiles(dir).length && !delta?.plan) return none;
  if (!model.on || blueprint) return { ...none, warnings: [`plans/ is ignored: a change plan needs ${blueprint ? 'a map of code, and this map is a blueprint' : 'a map with lanes, and architecture.json declares no "lanes"'} (references/schema.md, "Change plans")`] };
  const { plans: raws, warnings } = readPlans(dir, { scrubFields });
  const graph = { meta: { model: { lanes: model.lanes } }, nodes: nodes.map((n) => ({ id: n.id, parent: n.parent || null, label: n.label, kind: n.kind, ...nodeFields(model, n) })), files, links };
  const plans = raws.flatMap((raw) => {
    try { const r = resolvePlan(raw, graph, { delta, didYouMean }); warnings.push(...r.warnings); return [r.plan]; }
    catch (e) { warnings.push(`${raw.file} is left out: ${e.message}`); return []; } // whatever it holds, the map is still built
  });
  const report = plans.length ? [`PLANS  ${plural(plans.length, 'change plan')}`, ...plans.map(planLine)] : [];
  if (delta?.plan && raws.find((r) => r.id === delta.plan.id)?.hash !== delta.plan.hash) {
    report.push(`  ! the plan "${delta.plan.id}" has changed since the delta was compared with it. Run delta.mjs --plan ${delta.plan.id} again.`);
    const { plan, unplanned, untouched, ...rest } = delta;
    delta = rest;
  }
  return { plans: plans.length ? plans : null, delta, warnings, report, result: plans.length ? plans.map((p) => ({ id: p.id, status: p.status, altitude: p.altitude, landed: p.landed, ops: p.ops.length })) : null };
}

function planLine(p) {
  const open = p.status === 'proposed' || p.status === 'approved';
  const all = p.ops.length > 0 && p.landed === p.ops.length && !p.leftOut;
  return `  ${p.id} (${p.status}): altitude ${p.altitude} · ${p.landed} of ${plural(p.ops.length, 'op')} landed${p.leftOut ? ` · ${p.leftOut} left out` : ''}${open && all ? ' · set its status to "done" to take it off the map' : ''}`;
}
