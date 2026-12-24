// floorplan call links (fp2): which declaration refers to which. scripts/calls.mjs has a SCIP indexer read the
// project, mapCalls turns its index into links between leaves (lib/leaves.mjs), and calls.mjs saves them in
// floorplan/.cache/calls.json. A build reads that file back and puts the links that still hold in graph.calls.
//
//   calls.json:   { schema, at, leaves, indexer: { name, version }, projects: [dir], files: [[path, hash]], links: [row] }
//   a row, there and in graph.calls:   [from path, from leaf, to path, to leaf, count]
//
// A leaf is named by its place in the file's `s`, so a row only means something for the very text it was made from.
// That is why calls.json has the hash of every file it covers, and the version of the leaves.
//
// mapCalls(index, files, projectOf)  the links in an index
// prepareCalls(opts)                 build.mjs's side: the links that still hold, the report and --json
// callReport(report)                 the CALLS lines of a build report

import fs from 'node:fs';
import path from 'node:path';
import { readJsonFile } from './common.mjs';
import { LEAVES_VERSION, grammarOf } from './leaves.mjs';
import { leafReport } from './graph-leaves.mjs';

export const CALLS_SCHEMA = 'floorplan/calls@1';
export const callsFile = (dir) => path.join(dir, '.cache', 'calls.json');
/** What a link can lead to. By the leaf's kind: an arrow function in a const is a function, a member of an interface is in a type. */
export const TARGETS = new Set(['function', 'method', 'class']);
/** The files an indexer for TypeScript can read, out of those with leaves. */
export const isTypeScript = (f) => ['typescript', 'tsx'].includes(grammarOf(f));

// ---------- from an index to links ----------
const DESCRIPTOR = /(?:`((?:[^`]|``)*)`|([\w+$-]+))(\/|#|\.|:|!|\([\w+$-]*\)\.)|\[(?:`(?:[^`]|``)*`|[\w+$-]+)\]|\((?:`(?:[^`]|``)*`|[\w+$-]+)\)/y;

/**
 * What a symbol is called inside its file, the way a leaf is: "Cart.total" for
 *   scip-typescript npm toy-shop 1.0.0 src/`cart.ts`/Cart#total().
 * null for what is no declaration of its own (the file, a parameter, a key of an object).
 */
export function nameInFile(symbol, file) {
  const start = /^(?:(?:[^ ]|  )* ){4}/.exec(symbol)?.[0].length; // scheme, manager, package and version; a space in one is doubled
  if (!start) return null;
  const names = [], base = path.posix.basename(file);
  let inFile = false, last = '';
  DESCRIPTOR.lastIndex = start;
  while (DESCRIPTOR.lastIndex < symbol.length) {
    const m = DESCRIPTOR.exec(symbol);
    if (!m || !m[3] || m[3] === ':' || m[3] === '!') return null;
    const name = m[1] === undefined ? m[2] : m[1].replaceAll('``', '`');
    if (!inFile) { inFile = m[3] === '/' && name === base; continue; }
    names.push(name.replace(/^<constructor>$/, 'constructor').replace(/^<[gs]et>/, '').replace(/^(['"])(.*)\1$/s, '$2'));
    last = m[3];
  }
  return names.length && last !== '/' ? names.join('.') : null;
}

/** A symbol of a project whose package.json has no name says nothing about which project it is from. */
const isNameless = (symbol) => /^(?:[^ ]|  )* (?:[^ ]|  )* \.? /.test(symbol);

/** Finds the leaf at a place in one file. Leaves know their lines and not their columns. */
function placesIn(leaves) {
  const byName = new Map(), inner = [], known = new Map(), sorted = new Map();
  leaves.forEach((l, i) => {
    if (!byName.has(l.name)) byName.set(l.name, []);
    byName.get(l.name).push(i);
    // on each line, the leaves of the smallest range around it: more than one when they have the same lines
    for (let n = l.line; n <= l.end; n++) {
      const best = inner[n] && leaves[inner[n][0]];
      if (best && best.line === l.line && best.end === l.end) inner[n].push(i);
      else if (!best || l.line > best.line || (l.line === best.line && l.end < best.end)) inner[n] = [i];
    }
  });
  return {
    /** The leaf that a definition with this name on this line is. Two can match: one that code can call goes first. */
    named(name, line, column) {
      const list = (byName.get(name) || []).filter((i) => leaves[i].line <= line && leaves[i].end >= line)
        .sort((a, b) => TARGETS.has(leaves[b].kind) - TARGETS.has(leaves[a].kind) || leaves[b].line - leaves[a].line || leaves[a].end - leaves[b].end);
      const i = list.find((x) => !known.has(x)) ?? list[0]; // a getter and a setter on one line have one name
      if (i !== undefined && !known.has(i)) known.set(i, [line, column]);
      return i ?? -1;
    },
    /**
     * The innermost leaf around a place. Of several on the same lines, the one whose name comes last before it.
     * Only for use once every definition has gone through `named`.
     */
    around(line, column) {
      const list = inner[line];
      if (!list) return -1;
      if (list.length === 1) return list[0];
      if (!sorted.has(list)) sorted.set(list, list.filter((i) => known.has(i)).map((i) => [...known.get(i), i]).sort((a, b) => a[0] - b[0] || a[1] - b[1]));
      const names = sorted.get(list);
      let low = 0, high = names.length; // how many names are before the place
      while (low < high) { const mid = (low + high) >> 1; if (names[mid][0] < line || (names[mid][0] === line && names[mid][1] <= column)) low = mid + 1; else high = mid; }
      return low ? names[low - 1][2] : list.findLast((i) => !known.has(i)) ?? list[0];
    },
  };
}

/**
 * The links in an index, as sorted rows. `files` is a Map of path to { leaves } for the files to link, and
 * `projectOf(path)` the project a file is in. Returns { links, seen }: `seen` is the paths the index covers.
 *
 * A link goes from the innermost leaf around a reference to the leaf that declares the symbol, which must be a
 * function, a method or a class. The declaration has to be the leaf itself: a plain property is written inside its
 * class, and reading it is no use of the class. Left out: a reference outside every leaf (all imports), a leaf's
 * references to itself, and a symbol that could be from more than one file.
 */
export function mapCalls(index, files, projectOf) {
  // one file can be in two projects, and then its occurrences may be there twice
  const docs = new Map();
  for (const d of index.documents) {
    const p = d.path.replace(/\\/g, '/'), leaves = files.get(p)?.leaves;
    if (!leaves) continue;
    if (!docs.has(p)) docs.set(p, { places: placesIn(leaves), leaves, occurrences: new Map() });
    const { occurrences } = docs.get(p);
    for (const o of d.occurrences) occurrences.set(`${o.range[0]}:${o.range[1]}:${o.definition ? 1 : 0}:${o.symbol}`, o);
  }

  const defined = new Map(); // symbol -> Map of path to the leaf that declares it
  for (const [p, doc] of docs) {
    for (const o of doc.occurrences.values()) {
      if (!o.definition) continue;
      const name = nameInFile(o.symbol, p);
      const leaf = name === null ? -1 : doc.places.named(name, o.range[0] + 1, o.range[1]);
      if (leaf < 0) continue;
      if (!defined.has(o.symbol)) defined.set(o.symbol, new Map());
      const at = defined.get(o.symbol), was = at.get(p);
      // a function with overloads is defined once for each. The last one has the body
      if (was === undefined || TARGETS.has(doc.leaves[leaf].kind) >= TARGETS.has(doc.leaves[was].kind)) at.set(p, leaf);
    }
  }
  const targetOf = (symbol, from) => {
    const at = defined.get(symbol);
    if (!at) return null;
    if (at.has(from)) return [from, at.get(from)];
    const near = [...at.keys()].filter((p) => projectOf(p) === projectOf(from));
    const list = near.length || isNameless(symbol) ? near : [...at.keys()];
    return list.length === 1 ? [list[0], at.get(list[0])] : null;
  };

  const rows = new Map();
  for (const [p, doc] of docs) {
    const counted = new Set(); // one place can have two symbols of one leaf
    for (const o of doc.occurrences.values()) {
      if (o.definition) continue;
      const to = targetOf(o.symbol, p);
      if (!to || !TARGETS.has(docs.get(to[0]).leaves[to[1]].kind)) continue;
      const from = doc.places.around(o.range[0] + 1, o.range[1]);
      if (from < 0 || (p === to[0] && from === to[1])) continue;
      const key = JSON.stringify([p, from, ...to]), once = `${o.range[0]}:${o.range[1]}:${key}`;
      if (counted.has(once)) continue;
      counted.add(once);
      if (rows.has(key)) rows.get(key)[4]++;
      else rows.set(key, [p, from, ...to, 1]);
    }
  }
  const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  return { links: [...rows.values()].sort((a, b) => order(a[0], b[0]) || a[1] - b[1] || order(a[2], b[2]) || a[3] - b[3]), seen: new Set(docs.keys()) };
}

// ---------- the build ----------
const OFF = {
  none: 'no calls.json yet. calls.mjs makes it, with scip-typescript installed',
  'no-typescript': 'they are for TypeScript, and the map has none',
  version: 'calls.json is from another version of floorplan. Run calls.mjs again',
  unreadable: 'calls.json can\'t be read. Run calls.mjs again',
};
const plural = (n, word) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;
const some = (list) => `${list.slice(0, 5).join(', ')}${list.length > 5 ? ` … and ${list.length - 5} more` : ''}`;

/** calls.json, or { why } when it can't be used. */
function readCalls(dir) {
  const file = callsFile(dir);
  if (!fs.existsSync(file)) return { why: 'none' };
  let saved;
  try { saved = readJsonFile(file); } catch { return { why: 'unreadable' }; }
  if (saved?.schema !== CALLS_SCHEMA || saved.leaves !== LEAVES_VERSION) return { why: saved?.schema ? 'version' : 'unreadable' };
  const pairs = Array.isArray(saved.files) && saved.files.every((x) => Array.isArray(x) && typeof x[0] === 'string' && typeof x[1] === 'string');
  const rows = Array.isArray(saved.links) && saved.links.every((x) => Array.isArray(x) && typeof x[0] === 'string' && typeof x[2] === 'string' && [x[1], x[3], x[4]].every((n) => Number.isSafeInteger(n) && n >= 0));
  return pairs && rows ? saved : { why: 'unreadable' };
}

/**
 * Everything build.mjs needs for call links. `dir` is the map folder, `files` are the scan's files on the map,
 * `rows(f)` gives a file's `s` (prepareLeaves) and `isTest(path)` says which are tests. A link is used only when
 * both of its files are still the text it was made from. Returns:
 *   links     graph.calls, or null when call links are off
 *   meta      { calls } for graph.meta, {} on a map without lanes
 *   report()  the CALLS lines
 *   result()  the same as data, for --json: null on a map without lanes
 */
export function prepareCalls({ model, scan, dir, files, rows, isTest }) {
  if (!model.on || scan.blueprint) return { links: null, meta: {}, report: () => [], result: () => null };
  const ts = files.filter((f) => isTypeScript(f) && f.h);
  const saved = ts.length ? readCalls(dir) : { why: 'no-typescript' };
  if (saved.why) return { links: null, meta: { calls: { on: false, why: saved.why } }, report: () => [`CALLS  call links are off: ${OFF[saved.why]}`], result: () => ({ on: false, why: saved.why }) };

  const now = new Map(files.map((f) => [f.path, f])), then = new Map(saved.files);
  const same = (p) => then.has(p) && now.get(p)?.h === then.get(p);
  const isTarget = (row) => !!row?.[7] && TARGETS.has(row[1]);
  const fresh = saved.links.filter(([a, , b]) => same(a) && same(b));
  const links = fresh.filter(([a, i, b, j]) => rows(now.get(a))?.[i]?.[7] && isTarget(rows(now.get(b))?.[j]));
  const changed = saved.files.map(([p]) => p).filter((p) => !same(p)), missing = ts.map((f) => f.path).filter((p) => !then.has(p));
  const facts = {
    on: true, at: saved.at, indexer: saved.indexer, count: links.length, fromTests: links.filter(([a]) => isTest(a)).length,
    files: saved.files.length, stale: { files: changed.length, links: saved.links.length - fresh.length }, notIndexed: missing.length,
  };
  return {
    links, meta: { calls: facts },
    report() {
      const { stale } = facts;
      const out = [`CALLS  ${plural(facts.count, 'call link')} between declarations, ${facts.fromTests.toLocaleString('en-US')} of them from test files${stale.files ? ` · ${plural(stale.files, 'file')} changed since, so ${plural(stale.links, 'link')} left out: run refresh.mjs, then calls.mjs` : ''}`];
      if (missing.length) out.push(`  ! ${plural(missing.length, 'TypeScript file')} without call links, because no tsconfig.json covers them or they are new: ${some(missing)}`);
      return out;
    },
    result: () => ({ ...facts, staleFiles: changed, notIndexedFiles: missing }),
  };
}

/** The CALLS lines of a build's report. */
export const callReport = (report) => leafReport(report, 'CALLS ');
