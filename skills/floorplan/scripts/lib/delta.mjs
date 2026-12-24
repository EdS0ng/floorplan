// floorplan change delta (fp2): what a code change does to the map. scripts/delta.mjs makes one, build.mjs draws it.
//
// The comparison (pure: two graphs in, plain data out)
//   compareMaps(base, head, { changes })  what changed on the map and at which altitude
//   deltaTask(delta, labelOf)             the same as one recent-work task, for the pills, counts and board
// Reading git
//   resolveBase(root, ref)                the commit to compare with
//   changedFiles(root, commit, mapDir)    the files git says changed since that commit
// Preparing and folding
//   comparableArch(arch, scan)            an architecture.json that builds against another commit's files
//   writeGraphOnly(graph, dir, hasTests)  build.mjs --graph-only
//   fingerprint({ scan, arch, changes })  what a delta was made from
//   staleReason(delta, now)               why a delta no longer fits the map being built, or null
//   foldDelta(opts), withDeltaTask(rw, fold)  build.mjs's side: read delta.json, check it, hand it over
//
// Levels, roles and lanes come from lib/model.mjs, so a delta needs a map that declares "lanes".

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { compileGlob, globProblem, gitRun, readJsonFile } from './common.mjs';
import { deriveLevels, effectiveRoles } from './model.mjs';
import { outsideMap } from './tracked.mjs';
import { splitTestLinks } from './tests.mjs';
import { interfaceDiff, isLeaf, unsureOf } from './graph-leaves.mjs';

export const DELTA_SCHEMA = 'floorplan/delta@1';
/** Altitudes, highest first. compareMaps takes the first one that matches. */
export const ALTITUDES = ['system', 'domain', 'module', 'code', 'none'];
/** The delta's file in the map folder. It is generated, so git never sees it. */
export const deltaFile = (dir) => path.join(dir, '.cache', 'delta.json');

const UNASSIGNED = 'unassigned';
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
/** A few names, then how many more there are. */
const some = (list, max = 3) => (list.length > max ? `${list.slice(0, max).join(', ')} and ${list.length - max} more` : list.join(', '));
export const shortCommit = (c) => String(c || '').slice(0, 7);
/** A delta's base in words: "main (1a2b3c4)", or only "1a2b3c4" when the ref is that commit's own hash, short or whole. */
export const baseName = ({ ref, commit }) => (/^[0-9a-f]{4,}$/i.test(ref) && commit.startsWith(ref.toLowerCase()) ? shortCommit(commit) : `${ref} (${shortCommit(commit)})`);

// ---------- the comparison ----------

/** One graph, indexed: its nodes (without "Unassigned") with their level and role, and which node owns each file. */
function indexGraph(graph) {
  const nodes = (graph.nodes || []).filter((n) => n.id !== UNASSIGNED);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const levels = deriveLevels(nodes), roles = effectiveRoles(nodes);
  const files = new Map((graph.files || []).map((f) => [f.p, f]));
  const isExternal = (id) => byId.get(id)?.kind === 'external';
  /** The part an item counts as at a level, or null. "module" is the part that owns the code, whatever its level. */
  const at = (id, level) => {
    if (!byId.has(id)) return null;
    if (isExternal(id)) return level === 'domain' ? null : id;
    if (level === 'module') return id;
    let n = byId.get(id);
    for (const seen = new Set(); n && levels.get(n.id) !== level; n = byId.get(n.parent)) { if (seen.has(n.id)) return null; seen.add(n.id); }
    return n?.id ?? null;
  };
  const ownerOf = (ref) => (ref.startsWith('f:') ? files.get(ref.slice(2))?.n : ref.startsWith('n:') ? ref.slice(2) : null);
  return {
    graph, byId, levels, roles, files, at, ownerOf,
    lanes: graph.meta?.model?.lanes || null,
    owners: new Set([...files.values()].map((f) => f.n)),
    idsAt: (level) => nodes.filter((n) => levels.get(n.id) === level).map((n) => n.id),
    externals: nodes.filter((n) => isExternal(n.id)).map((n) => n.id),
  };
}

const setDiff = (base, head) => {
  const b = new Set(base), h = new Set(head);
  return { added: [...h].filter((x) => !b.has(x)).sort(byText), removed: [...b].filter((x) => !h.has(x)).sort(byText) };
};

/** The links between parts at one level, as a Map of key to { from, to, kind }. A link with a test at an end is left out. */
function linksAt(ix, level, isTest) {
  const out = new Map();
  for (const l of ix.graph.links || []) {
    if ([l.a, l.b].some((x) => x.startsWith('f:') && isTest(x.slice(2)))) continue;
    const from = ix.at(ix.ownerOf(l.a), level), to = ix.at(ix.ownerOf(l.b), level);
    if (!from || !to || from === to) continue;
    out.set(`${from}|${to}|${l.k}`, { from, to, kind: l.k });
  }
  return out;
}

/**
 * Files under this many bytes are not taken for moved: with so little in them, the same content says nothing about
 * where a file came from. Every empty __init__.py is the same file, and so is every `export {};`, `pass` or
 * `module.exports = {};`. A line of real code, with a name in it, is mostly longer than 32 bytes.
 */
export const MIN_PAIR_BYTES = 32;
/** Whether a graph file is too small to pair. delta.mjs adds `bytes`; without it only an empty file is known to be. */
const tooSmall = (f) => (typeof f.bytes === 'number' ? f.bytes < MIN_PAIR_BYTES : f.loc === 0);

/**
 * Which file at the base is which file now, as a Map of path now to path at the base, for files whose path
 * changed: git's renames first, then a file that left and one that came with the same content (git does not
 * pair a file it does not track yet). A pair with a file that is too small counts as one removed and one added,
 * whoever paired it, unless `small` is true.
 */
function renamesOf(base, head, changes, small = false) {
  const out = new Map();
  const gone = new Set([...base.files.keys()].filter((p) => !head.files.has(p)));
  const came = new Set([...head.files.keys()].filter((p) => !base.files.has(p)));
  const pair = (from, to) => { out.set(to, from); gone.delete(from); came.delete(to); };
  const fits = (from, to) => small || !(tooSmall(base.files.get(from)) || tooSmall(head.files.get(to)));
  for (const r of changes?.renamed || []) if (gone.has(r.from) && came.has(r.to) && fits(r.from, r.to)) pair(r.from, r.to);
  const byHash = (ix, paths) => { const m = new Map(); for (const p of paths) { const h = ix.files.get(p).h; if (h) m.set(h, [...(m.get(h) || []), p]); } return m; };
  const left = byHash(base, gone), arrived = byHash(head, came);
  for (const [h, from] of left) if (from.length === 1 && arrived.get(h)?.length === 1 && fits(from[0], arrived.get(h)[0])) pair(from[0], arrived.get(h)[0]);
  return out;
}

/**
 * The base's graph when it was mapped with today's architecture.json, with what today's globs can't know filled in:
 *   - a file they left unassigned that has another path now counts as in the part that owns it now. Small files too:
 *     here a wrong pair costs nothing, and a missed one (a one-line index file) loses the links through it.
 *   - a test placed by a guess was placed on that half-known map, so it goes where it is now
 *   - a part that owns code now and owned none at the base is taken out, so it shows as added
 * Returns { graph, uncovered, renamed, parts }: how many files the globs left unassigned, how many of those were
 * filled in, and the ids of the parts that were taken out. Changes neither graph.
 */
export function inferBase(baseGraph, headGraph, changes) {
  const base = indexGraph(baseGraph), head = indexGraph(headGraph);
  const nowAt = new Map([...renamesOf(base, head, changes, true)].map(([to, from]) => [from, to]));
  let uncovered = 0, renamed = 0;
  const files = baseGraph.files.map((f) => {
    const n = head.files.get(nowAt.get(f.p) ?? f.p)?.n;
    const there = n && n !== UNASSIGNED && base.byId.has(n);
    if (f.t && f.placed !== 'glob') return there ? { ...f, n } : f;
    if (f.n !== UNASSIGNED) return f;
    uncovered++;
    if (!there) return f;
    renamed++;
    return { ...f, n };
  });
  /** The parts that own code, themselves or in a part inside them. */
  const owning = (ix, list) => {
    const out = new Set();
    for (const f of list) if (!f.t) for (let id = f.n; ix.byId.has(id) && !out.has(id); id = ix.byId.get(id).parent) out.add(id);
    return out;
  };
  const then = owning(base, files), now = owning(head, headGraph.files);
  const parts = new Set([...now].filter((id) => base.byId.has(id) && !then.has(id)));
  // a part with no code at either side may sit inside one that goes, and goes along
  for (let size = -1; size !== parts.size;) { size = parts.size; for (const n of base.byId.values()) if (parts.has(n.parent) && n.kind !== 'external') parts.add(n.id); }
  const kept = files.map((f) => (parts.has(f.n) ? { ...f, n: UNASSIGNED } : f)); // only a test can be left on one
  return { graph: { ...baseGraph, nodes: baseGraph.nodes.filter((n) => !parts.has(n.id)), files: kept }, uncovered, renamed, parts };
}

const emptyFiles = () => ({ added: [], removed: [], edited: [], moved: [], renamed: [] });
const NODE_FIELDS = ['parent', 'level', 'role', 'lane', 'kind'];

/**
 * Compares two graphs of the same project and returns what changed:
 *   { altitude, why, warnings, lanes, nodes, links, files, tests, interfaces, touched }
 * `interfaces` holds the files whose exports changed and that another part imports: by name, and on a file with leaves
 * by signature too (interfaceDiff). `warnings` names the edited files whose signatures could not be compared.
 * `base` and `head` are graph.json objects. `changes` is what changedFiles returned; without it a file counts as
 * edited when its content hash differs, and nothing is known about files that are not on the map.
 * `inferred` holds the ids of parts that are only taken to be new (inferBase): they are marked, and `why` says so.
 * Works on any two graphs, so a graph with a plan's changes applied compares the same way.
 */
export function compareMaps(baseGraph, headGraph, { changes = null, inferred = new Set() } = {}) {
  const base = indexGraph(baseGraph), head = indexGraph(headGraph);
  const warnings = [];
  const isTest = (p) => !!(base.files.get(p)?.t || head.files.get(p)?.t);
  const nodeAt = (id) => head.byId.get(id) || base.byId.get(id);
  const label = (id) => (id === UNASSIGNED ? 'Unassigned' : nodeAt(id)?.label || id);
  if (!base.lanes) warnings.push('The map at the base declares no lanes, so its levels were worked out from each part\'s parent, and roles and lanes were not compared.');

  // lanes and nodes
  const lanes = setDiff((base.lanes || []).map((l) => l.id), (head.lanes || []).map((l) => l.id));
  const fieldsOf = (ix, id) => { const n = ix.byId.get(id); return { parent: n.parent || null, level: ix.levels.get(id) || null, role: ix.roles.get(id) || null, lane: n.lane || null, kind: n.kind }; };
  const nodeInfo = (ix, id) => ({ id, label: ix.byId.get(id).label, ...fieldsOf(ix, id) });
  const nodeSet = setDiff(base.byId.keys(), head.byId.keys());
  const compared = base.lanes ? NODE_FIELDS : ['parent', 'level', 'kind'];
  const changed = [];
  for (const id of [...head.byId.keys()].filter((x) => base.byId.has(x)).sort(byText)) {
    const was = fieldsOf(base, id), now = fieldsOf(head, id);
    const fields = Object.fromEntries(compared.filter((k) => was[k] !== now[k]).map((k) => [k, { from: was[k], to: now[k] }]));
    if (Object.keys(fields).length) changed.push({ id, label: label(id), level: now.level, fields });
  }
  const nodes = { added: nodeSet.added.map((id) => ({ ...nodeInfo(head, id), ...(inferred.has(id) ? { inferred: true } : {}) })), removed: nodeSet.removed.map((id) => nodeInfo(base, id)), changed };

  // links
  const links = {};
  for (const level of ['system', 'domain', 'module']) {
    const b = linksAt(base, level, isTest), h = linksAt(head, level, isTest);
    const d = setDiff(b.keys(), h.keys());
    links[level] = { added: d.added.map((k) => h.get(k)), removed: d.removed.map((k) => b.get(k)) };
  }

  // files
  const files = emptyFiles(), tests = emptyFiles(), interfaces = [];
  const renames = renamesOf(base, head, changes);
  const renamedFrom = new Set(renames.values());
  // signatures are compared only when both maps have declarations, and all of them for the file
  const unsure = [unsureOf(baseGraph), unsureOf(headGraph)], bothRead = !!baseGraph.meta?.leaves && !!headGraph.meta?.leaves;
  const byName = [], unread = []; // edited files whose signatures, or whose exports, were not compared
  const gitEdited = changes && new Set([...changes.edited, ...changes.renamed.filter((r) => r.edited).map((r) => r.to)]);
  /** The other parts that import a file, in one graph. */
  const users = (ix, p) => (ix.graph.links || []).filter((l) => l.k === 'import' && l.b === `f:${p}` && l.a.startsWith('f:') && !isTest(l.a.slice(2)))
    .map((l) => ix.ownerOf(l.a)).filter((id) => id && id !== UNASSIGNED && id !== ix.files.get(p).n);
  for (const p of [...head.files.keys()].sort(byText)) {
    const now = head.files.get(p), wasPath = renames.get(p) ?? (base.files.has(p) ? p : null);
    const test = isTest(p) || (wasPath !== null && isTest(wasPath));
    const list = test ? tests : files;
    if (wasPath === null) { list.added.push({ path: p, node: now.n }); continue; }
    const was = base.files.get(wasPath), from = { path: wasPath, node: was.n };
    if (was.n !== now.n) list.moved.push({ path: p, node: now.n, was: from });
    else if (wasPath !== p) list.renamed.push({ path: p, node: now.n, was: from });
    const edited = gitEdited ? gitEdited.has(p) : was.h !== now.h;
    if (edited) list.edited.push({ path: p, node: now.n });
    if (test) continue;
    const gap = unsure[0].has(wasPath) || unsure[1].has(p) || (!bothRead && [was, now].some((f) => f.s?.length && isLeaf(f.s[0])));
    if (was.tooLarge || now.tooLarge) { if (edited) unread.push(p); continue; } // a file too large to read has no known exports
    if (edited && gap) byName.push(p);
    const names = interfaceDiff(was, now, gap || !bothRead);
    if (!names) continue;
    const usedBy = [...new Set([...users(base, wasPath), ...users(head, p)])].sort(byText);
    if (usedBy.length) interfaces.push({ path: p, node: now.n, ...names, usedBy });
  }
  for (const p of [...base.files.keys()].sort(byText)) if (!head.files.has(p) && !renamedFrom.has(p)) (isTest(p) ? tests : files).removed.push({ path: p, node: base.files.get(p).n });
  const manyFiles = (list) => `${plural(list.length, 'edited file')} (${some(list, 10)})`;
  if (byName.length) warnings.push(`Compared by the names of their exports only: ${manyFiles(byName)}. Their declarations are missing or incomplete on one side, so a changed signature there does not show.`);
  if (unread.length) warnings.push(`Too large to read, so what they export was not compared: ${manyFiles(unread)}.`);
  // what git saw change that neither map holds: docs, config, a lock file
  const onMap = (p) => base.files.has(p) || head.files.has(p);
  files.offMap = !changes ? [] : [
    ...['added', 'removed', 'edited'].flatMap((k) => changes[k].filter((p) => !onMap(p)).map((p) => ({ path: p, change: k }))),
    ...changes.renamed.filter((r) => !onMap(r.from) && !onMap(r.to)).map((r) => ({ path: r.to, change: 'renamed', was: r.from })),
  ].sort((a, b) => byText(a.path, b.path));

  // the parts and domains the code change touched
  const modules = new Set(), domains = new Set();
  const touch = (ix, id) => {
    if (!ix.byId.has(id) || !ix.levels.get(id)) return;
    if (ix.levels.get(id) === 'module' || ix.owners.has(id)) modules.add(id);
    const d = ix.at(id, 'domain');
    if (d) domains.add(d);
  };
  for (const k of ['added', 'edited', 'moved', 'renamed']) for (const f of files[k]) { touch(head, f.node); if (f.was) touch(base, f.was.node); }
  for (const f of files.removed) touch(base, f.node);
  for (const n of [...nodes.added, ...nodes.changed]) touch(head, n.id);
  for (const n of nodes.removed) touch(base, n.id);
  const touched = { modules: [...modules].sort(byText), domains: [...domains].sort(byText) };

  // altitude: the first row that has a reason
  const link = (l) => `${label(l.from)} → ${label(l.to)} (${l.kind})`;
  const linkWhy = (level, name) => [
    ...(links[level].added.length ? [`New ${name}: ${some(links[level].added.map(link))}`] : []),
    ...(links[level].removed.length ? [`Removed ${name}: ${some(links[level].removed.map(link))}`] : []),
  ];
  /** Reasons for a set of nodes that differs: new ones, removed ones, and ones that changed level. */
  const setWhy = (word, b, h) => {
    const d = setDiff(b, h);
    const fresh = d.added.filter((id) => !base.byId.has(id)), gone = d.removed.filter((id) => !head.byId.has(id));
    const into = d.added.filter((id) => base.byId.has(id)), out = d.removed.filter((id) => head.byId.has(id));
    return [
      ...(fresh.length ? [`New ${word}: ${some(fresh.map(label))}`] : []), ...(gone.length ? [`Removed ${word}: ${some(gone.map(label))}`] : []),
      ...(into.length ? [`Now a ${word}: ${some(into.map(label))}`] : []), ...(out.length ? [`No longer a ${word}: ${some(out.map(label))}`] : []),
    ];
  };
  const value = (k, v) => (v === null ? 'none' : k === 'parent' ? label(v) : v);
  const fieldWhy = (k, list) => list.filter((n) => n.fields[k]).map((n) => `${n.label} changed ${k}: ${value(k, n.fields[k].from)} → ${value(k, n.fields[k].to)}`);
  const atLevel = (level) => changed.filter((n) => base.levels.get(n.id) === level && n.level === level);
  const few = (lines, max = 4) => (lines.length > max ? [...lines.slice(0, max), `… and ${lines.length - max} more like this`] : lines);
  const fileWhy = (list, word) => ['added', 'removed', 'edited', 'moved', 'renamed'].filter((k) => list[k].length).map((k) => `${plural(list[k].length, word)} ${k}: ${some(list[k].map((f) => f.path))}`);
  const rows = {
    system: () => [
      ...(lanes.added.length ? [`New lane: ${some(lanes.added)}`] : []), ...(lanes.removed.length ? [`Removed lane: ${some(lanes.removed)}`] : []),
      ...setWhy('system', base.idsAt('system'), head.idsAt('system')), ...setWhy('external', base.externals, head.externals),
      ...linkWhy('system', 'link between systems'),
    ],
    domain: () => [
      ...setWhy('domain', base.idsAt('domain'), head.idsAt('domain')),
      ...few([...fieldWhy('parent', atLevel('domain')), ...fieldWhy('role', atLevel('domain'))]), ...linkWhy('domain', 'link between domains'),
    ],
    module: () => [
      ...setWhy('module', base.idsAt('module'), head.idsAt('module')),
      // a domain that owns files is a module too, so its lane counts here
      ...few([...fieldWhy('parent', atLevel('module')), ...fieldWhy('lane', changed)]),
      ...few(files.moved.map((f) => `${f.path} moved from ${label(f.was.node)} to ${label(f.node)}`)), ...linkWhy('module', 'link between modules'),
      ...few(interfaces.map((i) => `${i.path} changed what it exports (${exportsText(i)}), and ${some(i.usedBy.map(label))} ${i.usedBy.length === 1 ? 'imports' : 'import'} it`)),
    ],
    code: () => [...fileWhy(files, 'file'), ...fileWhy(tests, 'test file'), ...(files.offMap.length ? [`${plural(files.offMap.length, 'changed file')} not on the map`] : [])],
    none: () => (changed.length
      ? few(changed.map((n) => `${n.label} changed ${Object.keys(n.fields).join(' and ')}, which sets no altitude`))
      : ['No file changed, and no part of the map changed.']),
  };
  let altitude, why;
  for (altitude of ALTITUDES) if ((why = rows[altitude]()).length) break;
  const guessed = nodes.added.filter((n) => n.inferred).map((n) => n.label);
  if (guessed.length) why = [...why, `Inferred, because the base has no committed map: ${some(guessed)} ${guessed.length === 1 ? 'is' : 'are'} new, with code now and none at the base`];
  return { altitude, why, warnings, lanes, nodes, links, files, tests, interfaces, touched };
}

/** The names in an interface change: "+refund", "−total", and "pay changed" for a new signature. */
export const exportsList = (i) => [...i.added.map((n) => `+${n}`), ...i.removed.map((n) => `−${n}`), ...(i.changed || []).map((n) => `${n} changed`)];
const exportsText = (i) => some(exportsList(i), 4);

// ---------- as recent work ----------

/**
 * A delta as one recent-work task ({ title, request, summary, generated, items }), in the shape recent-work.json
 * holds, or null when nothing changed. `labelOf(id)` gives a node's label on the map being built, or undefined
 * when it isn't there: what is gone (a removed file or part) is noted on the part it was in. Test files have no
 * card, so they are noted on their module.
 */
export function deltaTask(delta, labelOf) {
  if (!delta || delta.altitude === 'none') return null;
  const items = new Map();
  const add = (ref, change, note) => {
    if (ref.startsWith('n:') && labelOf(ref.slice(2)) === undefined) return;
    const it = items.get(ref) || { ref, change: 'changed', notes: [] };
    if (change === 'new') it.change = 'new';
    it.notes.push(note);
    items.set(ref, it);
  };
  const name = (id) => (id === UNASSIGNED ? 'Unassigned' : labelOf(id) ?? delta.nodes.removed.find((n) => n.id === id)?.label ?? id);
  for (const n of delta.nodes.added) add(`n:${n.id}`, 'new', `New ${n.level || n.kind}${n.inferred ? ' (inferred)' : ''}`);
  for (const n of delta.nodes.changed) add(`n:${n.id}`, 'changed', `Changed ${Object.entries(n.fields).map(([k, v]) => `${k}: ${v.from ?? 'none'} → ${v.to ?? 'none'}`).join(', ')}`);
  for (const n of delta.nodes.removed) if (n.parent) add(`n:${n.parent}`, 'changed', `Removed part: ${n.label}`);
  for (const l of delta.links.module.added) add(`n:${l.from}`, 'changed', `Now uses ${name(l.to)} (${l.kind})`);
  for (const l of delta.links.module.removed) add(`n:${l.from}`, 'changed', `No longer uses ${name(l.to)} (${l.kind})`);
  for (const f of delta.files.added) add(`f:${f.path}`, 'new', 'New file');
  for (const f of delta.files.moved) add(`f:${f.path}`, 'changed', `Moved here from ${name(f.was.node)}${f.was.path === f.path ? '' : ` (was ${f.was.path})`}`);
  for (const f of delta.files.renamed) add(`f:${f.path}`, 'changed', `Renamed (was ${f.was.path})`);
  for (const f of delta.files.edited) add(`f:${f.path}`, 'changed', 'Edited');
  for (const i of delta.interfaces) add(`f:${i.path}`, 'changed', `Changed exports: ${exportsText(i)}. Used by ${some(i.usedBy.map(name))}`);
  const perNode = (list, text) => { const by = new Map(); for (const f of list) by.set(f.node, [...(by.get(f.node) || []), f.path]); for (const [id, paths] of by) add(`n:${id}`, 'changed', text(paths)); };
  perNode(delta.files.removed, (p) => `${plural(p.length, 'file')} removed: ${some(p)}`);
  for (const k of ['added', 'removed', 'edited', 'moved', 'renamed']) perNode(delta.tests[k], (p) => `${plural(p.length, 'test file')} ${k}`);
  return {
    title: `Changes since ${baseName(delta.base)}`, request: '',
    summary: [`Altitude: ${delta.altitude}.`, ...[...delta.why, ...delta.warnings].map((w) => (/[.…]$/.test(w) ? w : `${w}.`))].join(' '),
    generated: 'delta',
    items: [...items.values()].map(({ ref, change, notes }) => ({ ref, change, note: notes.join('. ') })),
  };
}

// ---------- git ----------

/** Why a ref from the command line can't be used, or null. It must not start with "-", which git would read as an option. */
export function refProblem(ref) {
  if (typeof ref !== 'string' || !ref.trim()) return 'it is empty';
  if (ref.startsWith('-')) return 'it starts with "-"';
  if (/[\x00-\x1f\x7f]/.test(ref)) return 'it holds a control character';
  return null;
}

/**
 * The commit to compare with, as { ref, how, commit }, or { error }. With `ref`, that commit ("given"). Without,
 * the merge base of HEAD and the default branch ("merge-base"): on a branch that is the whole change, commits and
 * uncommitted work alike; on the default branch itself it is what has not been pushed or committed. A repo with
 * no such branch compares with HEAD ("head").
 */
export function resolveBase(root, ref = null) {
  const commitOf = (r) => gitRun(root, ['rev-parse', '--verify', '--quiet', `${r}^{commit}`]).out || null;
  if (ref !== null) {
    const problem = refProblem(ref);
    if (problem) return { error: `"${ref}" can't be the base: ${problem}` };
    const commit = commitOf(ref);
    return commit ? { ref, how: 'given', commit } : { error: `git knows no commit called "${ref}" here` };
  }
  const head = commitOf('HEAD');
  if (!head) return { error: 'this repo has no commit yet, so there is nothing to compare with' };
  const remote = gitRun(root, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']).out;
  for (const full of [remote, 'refs/remotes/origin/main', 'refs/remotes/origin/master', 'refs/heads/main', 'refs/heads/master']) {
    if (!full || !commitOf(full)) continue;
    const commit = gitRun(root, ['merge-base', 'HEAD', full]).out;
    if (commit) return { ref: full.replace(/^refs\/(remotes|heads)\//, ''), how: 'merge-base', commit: commit.split('\n')[0] };
  }
  return { ref: 'HEAD', how: 'head', commit: head };
}

/**
 * What changed in the working tree since a commit, committed or not, as sorted lists of paths:
 * { added, removed, edited, renamed: [{ from, to, edited }] }. The map folder is left out. Throws when git fails.
 */
export function changedFiles(root, commit, mapDir) {
  const list = (args) => {
    const { out, error } = gitRun(root, ['--no-optional-locks', ...args, ...outsideMap(root, mapDir)]);
    if (out === null) throw new Error(`git ${args[0]} failed: ${error}`);
    return out.split('\0');
  };
  const added = new Set(), removed = new Set(), edited = new Set(), renamed = [];
  const words = list(['diff', '--name-status', '-z', '-M', '--no-ext-diff', commit]);
  for (let i = 0; i < words.length && words[i];) {
    const status = words[i++], p = words[i++];
    if (status[0] === 'R') renamed.push({ from: p, to: words[i++], edited: status !== 'R100' });
    else if (status[0] === 'C') added.add(words[i++]);
    else (status[0] === 'A' ? added : status[0] === 'D' ? removed : edited).add(p);
  }
  for (const p of list(['ls-files', '--others', '--exclude-standard', '-z'])) {
    if (!p) continue;
    // taken out of git, and still here
    if (removed.delete(p)) edited.add(p); else added.add(p);
  }
  const sorted = (set) => [...set].sort(byText);
  return { added: sorted(added), removed: sorted(removed), edited: sorted(edited), renamed: renamed.sort((a, b) => byText(a.to, b.to)) };
}

// ---------- the two builds ----------

/**
 * An architecture.json for a build that is only compared: without the parts that name files and don't shape the
 * map (flows, tour, annotations, entry points), and without the edges that end at a file this scan doesn't hold.
 * A build stops on a name it can't find, and an older commit doesn't have every file. An edge between files that
 * are there is kept, so an edge both maps have isn't taken for a new one. Returns a copy.
 */
export function comparableArch(arch, scan) {
  const { flows, tour, annotations, git, editor, audience, ...out } = structuredClone(arch);
  if (isObj(out.project)) delete out.project.entrypoints;
  if (!Array.isArray(out.edges)) return out;
  const include = Array.isArray(out.include) ? out.include : ['code'];
  const ignore = (Array.isArray(out.ignore) ? out.ignore : []).filter((g) => !globProblem(g)).map(compileGlob);
  const files = new Set(scan.files.filter((f) => include.includes(f.category) && !ignore.some((g) => g.test(f.path))).map((f) => f.path));
  const ids = new Set((Array.isArray(out.nodes) ? out.nodes : []).map((n) => n?.id));
  const there = (ref) => typeof ref === 'string' && (ids.has(ref) || files.has(ref.replace(/^file:/, '')));
  out.edges = out.edges.filter((e) => there(e?.from) && there(e?.to));
  return out;
}

/**
 * build.mjs --graph-only: writes graph.json into `dir` and nothing else, with its test links moved out as in any
 * other build (`hasTests`, a map with lanes), so two graphs compare. Returns the file's path.
 */
export function writeGraphOnly(graph, dir, hasTests) {
  if (hasTests) splitTestLinks(graph);
  const file = path.join(dir, 'graph.json');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(graph));
  return file;
}

const hashOf = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 16);

/**
 * What the delta was made from, as three hashes: `code`, everything of the scan the comparison reads (which files
 * there are, the content of code, and the links found in it); `arch`, the parts of architecture.json that shape
 * the map (not summaries, flows, the tour or notes); and `changes`, the list of files git says changed.
 */
export function fingerprint({ scan, arch, changes }) {
  const rows = (list, f) => (list || []).map(f).sort();
  const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o?.[k] !== undefined).map((k) => [k, o[k]]));
  return {
    code: hashOf([
      rows(scan.files, (f) => [f.path, f.category, f.h || ''].join('\0')), rows(scan.edges, (e) => [e.from, e.to].join('\0')),
      rows(scan.http, (h) => [h.from, h.to].join('\0')), rows(scan.extEdges, (e) => [e.from, e.pkg].join('\0')), rows(scan.hosts, (h) => [h.from, h.host].join('\0')),
    ]),
    arch: hashOf({
      ...pick(arch, ['lanes', 'tests', 'include', 'ignore']),
      nodes: (arch.nodes || []).map((n) => pick(n, ['id', 'parent', 'label', 'kind', 'role', 'lane', 'level', 'paths', 'exclude', 'packages', 'hosts'])),
      edges: (arch.edges || []).map((e) => pick(e, ['from', 'to', 'kind'])),
    }),
    changes: hashOf(changes),
  };
}

/**
 * Why a delta must not be drawn on the map being built, in plain words, or null when it is fresh. It is fresh
 * when all of these hold, and stale otherwise, also when git can't answer:
 *   - its base still names the same commit (for the default base: the merge base is still that commit)
 *   - git lists the same files as changed since that commit
 *   - the scan the map is built from holds the same code and links the delta was made from
 *   - the parts of architecture.json that shape the map are the same
 * So committing the change leaves a delta fresh unless that moves its base, which it does for a base of HEAD.
 */
export function staleReason(delta, { root, dir, scan, arch }) {
  if (delta?.schema !== DELTA_SCHEMA || !isObj(delta.fingerprint) || !isObj(delta.base)) return 'it is not a delta this version can read';
  const base = resolveBase(root, delta.base.how === 'given' ? delta.base.ref : null);
  if (base.commit !== delta.base.commit) return `its base ${delta.base.ref} is another commit now`;
  let changes;
  try { changes = changedFiles(root, base.commit, dir); } catch (e) { return e.message; }
  const now = fingerprint({ scan, arch, changes });
  if (now.changes !== delta.fingerprint.changes) return 'other files have changed since it was made';
  if (now.code !== delta.fingerprint.code) return 'the code on the map is not the code it was made from';
  if (now.arch !== delta.fingerprint.arch) return 'architecture.json has changed since it was made';
  return null;
}

const NO_FOLD = { delta: null, task: null, at: null, report: [] };

/**
 * build.mjs's side: reads .cache/delta.json and returns { delta, task, at, report }. `delta` goes into
 * graph.delta and `task` next to the tasks of recent-work.json, both null when there is no fresh delta. `report`
 * is the DELTA line for the build's report, and empty when there is no delta.json (git is not asked then).
 * graph.delta is delta.json without its fingerprint, and with a count in place of the files that aren't on the map.
 */
export function foldDelta({ root, dir, scan, archFile, labelOf }) {
  const file = deltaFile(dir);
  if (scan.blueprint || !fs.existsSync(file)) return NO_FOLD;
  const stale = (reason) => ({ ...NO_FOLD, report: [`DELTA  ! not drawn: ${reason}. Run delta.mjs again to see the change on the map.`] });
  try {
    const saved = readJsonFile(file);
    // read again from disk: by now the build has filled in and masked parts of its own copy
    const reason = staleReason(saved, { root, dir, scan, arch: readJsonFile(archFile) });
    if (reason) return stale(reason);
    const { fingerprint: made, ...delta } = saved;
    const { offMap, ...files } = delta.files;
    return {
      delta: { ...delta, files: { ...files, offMapCount: offMap.length } }, task: deltaTask(delta, labelOf), at: delta.at,
      report: [`DELTA  altitude ${delta.altitude} since ${baseName(delta.base)}`, ...delta.why.map((w) => `  ${w}`), ...delta.warnings.map((w) => `  ! ${w}`)],
    };
  } catch (e) { return stale(`delta.json can't be read (${e.message})`); }
}

/** recent-work.json's content with the delta's task after the user's own. `rw` is null when there is no such file. */
export function withDeltaTask(rw, { task, at }) {
  if (!task || (rw && !Array.isArray(rw.tasks))) return rw;
  const updatedAt = typeof rw?.updatedAt === 'string' && Date.parse(rw.updatedAt) > Date.parse(at) ? rw.updatedAt : at;
  return { ...rw, updatedAt, tasks: [...(rw?.tasks || []), task] };
}
