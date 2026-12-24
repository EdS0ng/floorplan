// floorplan call links (fp2): which declaration refers to which. scripts/calls.mjs has a SCIP indexer read the
// project, mapCalls turns its index into links between leaves (lib/leaves.mjs), and calls.mjs saves them in
// floorplan/.cache/calls.json. A build reads that file back and puts the links that still hold in graph.calls.
//
//   calls.json:   { schema, at, leaves, indexer: { name, version }, projects, files, others, imports, unclear, links: [row] }
//     projects   [[dir, hash of its tsconfig.json]]
//     files      [[path, hash]]: the files the links were made from
//     others     [[path, hash]]: TypeScript files on the map that the index lacks, and other code that `files` import.
//                The hash is null for a file that was edited while the indexer ran
//     imports    [[path, [path]]]: what each of `files` imported, by the scan
//     unclear    [path]: files at either end of a use whose declaration couldn't be told from another one
//   a row, there and in graph.calls:   [from path, from leaf, to path, to leaf, count]
//
// A leaf is named by its place in the file's `s`, so a row only means something for the very text it was made from.
// That is why calls.json has the hash of every file it covers, and the version of the leaves. What a name leads to
// can also depend on a file in between, such as an index.ts that exports it again. For that there is a rule of thumb
// (stillHolds in prepareCalls), and only another run of calls.mjs is exact.
//
// mapCalls(index, files, projectOf)  the links in an index
// readCalls(dir)                     calls.json, checked
// isUpToDate(saved, now)             whether another run of the indexer could find anything new
// prepareCalls(opts)                 build.mjs's side: the links that still hold, the report and --json
// callReport(report)                 the CALLS lines of a build report

import fs from 'node:fs';
import path from 'node:path';
import { readJsonFile } from './common.mjs';
import { LEAVES_VERSION, grammarOf, hash } from './leaves.mjs';
import { leafReport } from './graph-leaves.mjs';

export const CALLS_SCHEMA = 'floorplan/calls@2';
export const callsFile = (dir) => path.join(dir, '.cache', 'calls.json');
/** What a link can lead to. By the leaf's kind: an arrow function in a const is a function, a member of an interface is in a type. */
export const TARGETS = new Set(['function', 'method', 'class']);
/** The files an indexer for TypeScript can read, out of those with leaves. */
export const isTypeScript = (f) => ['typescript', 'tsx'].includes(grammarOf(f));

/** The hash of a file's text, as the scan makes it, or null when it can't be read. */
export const hashOf = (root, p) => { try { return hash(fs.readFileSync(path.join(root, p), 'utf8')); } catch { return null; } };
/** The hash of a project's tsconfig.json. */
export const configHash = (root, dir) => hashOf(root, path.posix.join(dir, 'tsconfig.json'));

/** What each file imports, as a Map of path to sorted paths, from the edges of a scan. */
export function importsOf(edges = []) {
  const out = new Map();
  for (const { from, to } of edges) {
    if (!out.has(from)) out.set(from, new Set());
    out.get(from).add(to);
  }
  return new Map([...out].map(([p, set]) => [p, [...set].sort()]));
}

// ---------- from an index to links ----------
const DESCRIPTOR = /(?:`((?:[^`]|``)*)`|([\w+$-]+))(\/|#|\.|:|!|\([\w+$-]*\)\.)|\[(?:`(?:[^`]|``)*`|[\w+$-]+)\]|\((?:`(?:[^`]|``)*`|[\w+$-]+)\)/y;

/**
 * What a symbol is called inside its file, the way a leaf is: "Cart.total" for
 *   scip-typescript npm toy-shop 1.0.0 src/`cart.ts`/Cart#total().
 * null for what is no declaration of its own (the file, a parameter, a key of an object).
 *
 * Nothing marks where the package ends and the path starts: scip-typescript writes a space in a package's name as it
 * is, though SCIP asks for two. So each space is tried, until what follows reads as a path to this very file.
 */
export function nameInFile(symbol, file) {
  const base = path.posix.basename(file);
  for (let at = symbol.indexOf(' '); at >= 0; at = symbol.indexOf(' ', at + 1)) {
    const names = descriptorsFrom(symbol, at + 1, base);
    if (names) return names.length ? names.join('.') : null;
  }
  return null;
}

/** The names after the file, or null when the text from `at` on is no path through a file called `base`. */
function descriptorsFrom(symbol, at, base) {
  const names = [];
  let inFile = false, last = '';
  DESCRIPTOR.lastIndex = at;
  while (DESCRIPTOR.lastIndex < symbol.length) {
    const m = DESCRIPTOR.exec(symbol);
    if (!m) return null;
    if (!m[3] || m[3] === ':' || m[3] === '!') return inFile ? [] : null; // a parameter or a key: no declaration
    const name = m[1] === undefined ? m[2] : m[1].replaceAll('``', '`');
    if (!inFile) { inFile = m[3] === '/' && name === base; continue; }
    names.push(name.replace(/^<constructor>$/, 'constructor').replace(/^<[gs]et>/, '').replace(/^(['"])(.*)\1$/s, '$2'));
    last = m[3];
  }
  return inFile ? (last === '/' ? [] : names) : null;
}

/** A symbol of a project whose package.json has no name says nothing about which project it is from. */
const isNameless = (symbol) => /^[^ ]+ [^ ]+ \.? /.test(symbol);

/**
 * The leaf that code uses, out of all the leaves one symbol stands for, or -1 when that can't be told. They are the
 * overloads of one function, and then the last one has the body, or two things with one name: scip-typescript has one
 * symbol for a static method and an instance method of the same name. Overloads have nothing between them.
 */
function theOneUsed(leaves, list) {
  const targets = list.filter((i) => TARGETS.has(leaves[i].kind)).sort((a, b) => a - b);
  if (!targets.length) return list[0];
  const overloads = targets.every((x, n) => !n || (x === targets[n - 1] + 1 && !!leaves[x].static === !!leaves[x - 1].static));
  return overloads ? targets.at(-1) : -1;
}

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
 * `projectOf(path)` the project a file is in. Returns { links, seen, unclear }: `seen` is the paths the index covers,
 * and `unclear` the paths at both ends of each use that was left out because its symbol has more than one meaning.
 *
 * A link goes from the innermost leaf around a reference to the leaf that declares the symbol, which must be a
 * function, a method or a class. The declaration has to be the leaf itself: a plain property is written inside its
 * class, and reading it is no use of the class. Left out: a reference outside every leaf (all imports), a leaf's
 * references to itself, and a symbol that could be from more than one file or stand for more than one declaration.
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

  const found = new Map(); // symbol -> Map of path to the leaves it stands for there
  for (const [p, doc] of docs) {
    for (const o of doc.occurrences.values()) {
      if (!o.definition) continue;
      const name = nameInFile(o.symbol, p);
      const leaf = name === null ? -1 : doc.places.named(name, o.range[0] + 1, o.range[1]);
      if (leaf < 0) continue;
      if (!found.has(o.symbol)) found.set(o.symbol, new Map());
      const at = found.get(o.symbol);
      if (!at.has(p)) at.set(p, new Set());
      at.get(p).add(leaf);
    }
  }
  const defined = new Map([...found].map(([symbol, at]) => [symbol, new Map([...at].map(([p, set]) => [p, theOneUsed(docs.get(p).leaves, [...set])]))]));
  const UNCLEAR = [null, -1], unclear = new Set();
  const targetOf = (symbol, from) => {
    const at = defined.get(symbol);
    if (!at) return null;
    if (at.size > 1 && isNameless(symbol)) return UNCLEAR; // each could be another package's
    if (at.has(from)) return [from, at.get(from)];
    const near = [...at.keys()].filter((p) => projectOf(p) === projectOf(from));
    const list = near.length || isNameless(symbol) ? near : [...at.keys()];
    return list.length === 1 ? [list[0], at.get(list[0])] : UNCLEAR;
  };

  const rows = new Map();
  for (const [p, doc] of docs) {
    const counted = new Set(); // one place can have two symbols of one leaf
    for (const o of doc.occurrences.values()) {
      if (o.definition) continue;
      const to = targetOf(o.symbol, p);
      if (!to) continue;
      const from = doc.places.around(o.range[0] + 1, o.range[1]);
      if (to[1] < 0) { if (from >= 0) for (const x of [p, ...defined.get(o.symbol).keys()]) unclear.add(x); continue; }
      if (!TARGETS.has(docs.get(to[0]).leaves[to[1]].kind)) continue;
      if (from < 0 || (p === to[0] && from === to[1])) continue;
      const key = JSON.stringify([p, from, ...to]), once = `${o.range[0]}:${o.range[1]}:${key}`;
      if (counted.has(once)) continue;
      counted.add(once);
      if (rows.has(key)) rows.get(key)[4]++;
      else rows.set(key, [p, from, ...to, 1]);
    }
  }
  const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  return { links: [...rows.values()].sort((a, b) => order(a[0], b[0]) || a[1] - b[1] || order(a[2], b[2]) || a[3] - b[3]), seen: new Set(docs.keys()), unclear: [...unclear].sort() };
}

// ---------- calls.json ----------
const isText = (x) => typeof x === 'string';
const listOf = (list, ok) => Array.isArray(list) && list.every((x) => Array.isArray(x) && ok(x));

/** calls.json, or { why } when it can't be used. */
export function readCalls(dir) {
  const file = callsFile(dir);
  if (!fs.existsSync(file)) return { why: 'none' };
  let saved;
  try { saved = readJsonFile(file); } catch { return { why: 'unreadable' }; }
  if (saved?.schema !== CALLS_SCHEMA || saved.leaves !== LEAVES_VERSION) return { why: saved?.schema ? 'version' : 'unreadable' };
  const ok = listOf(saved.projects, ([p, h]) => isText(p) && isText(h)) && listOf(saved.files, ([p, h]) => isText(p) && isText(h))
    && listOf(saved.others, ([p, h]) => isText(p) && (h === null || isText(h))) && listOf(saved.imports, ([p, to]) => isText(p) && Array.isArray(to) && to.every(isText)) && Array.isArray(saved.unclear) && saved.unclear.every(isText)
    && listOf(saved.links, (x) => isText(x[0]) && isText(x[2]) && [x[1], x[3], x[4]].every((n) => Number.isSafeInteger(n) && n >= 0));
  return ok ? saved : { why: 'unreadable' };
}

/**
 * Whether calls.json (from readCalls) is made from what is on disk now. `projects` are the folders to index, `files`
 * the TypeScript files on the map, `imports` what files import by the scan (importsOf), `isScanned(path)` whether the
 * scan has read a file's text as it is now, and `hasText(path)` whether the scan has a hash for it.
 */
export function isUpToDate(saved, { root, projects, files, imports, isScanned, hasText }) {
  if (saved.why) return false;
  const covered = new Set(saved.files.map(([p]) => p)), known = new Set([...covered, ...saved.others.map(([p]) => p)]), then = new Map(saved.imports), now = new Set(files);
  const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
  return same(saved.projects.map(([p]) => p), projects) && saved.projects.every(([p, h]) => configHash(root, p) === h)
    && files.every((p) => known.has(p)) && [...covered].every((p) => now.has(p))
    && [...saved.files, ...saved.others].every(([p, h]) => h !== null && hashOf(root, p) === h)
    && [...covered].filter(isScanned).every((p) => same(then.get(p) || [], (imports.get(p) || []).filter(hasText)));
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

/**
 * Everything build.mjs needs for call links. `dir` is the map folder, `files` are the scan's files on the map,
 * `rows(f)` gives a file's `s` (prepareLeaves) and `isTest(path)` says which are tests. A link is used only while both
 * of its files are the text it was made from, and nothing in between seems to have changed. Returns:
 *   links     graph.calls, or null when call links are off
 *   meta      { calls } for graph.meta, {} on a map without lanes
 *   report()  the CALLS lines
 *   result()  the same as data, for --json: null on a map without lanes
 */
export function prepareCalls({ model, scan, root, dir, files, rows, isTest }) {
  if (!model.on || scan.blueprint) return { links: null, meta: {}, report: () => [], result: () => null };
  const onMap = files.filter(isTypeScript), ts = onMap.filter((f) => f.h);
  const saved = ts.length ? readCalls(dir) : { why: 'no-typescript' };
  if (saved.why) return { links: null, meta: { calls: { on: false, why: saved.why } }, report: () => [`CALLS  call links are off: ${OFF[saved.why]}`], result: () => ({ on: false, why: saved.why }) };

  const now = new Map(files.map((f) => [f.path, f])), then = new Map(saved.files), known = new Map([...saved.others, ...saved.files]);
  const same = (p) => then.has(p) && now.get(p)?.h === then.get(p);
  const configs = saved.projects.filter(([p, h]) => configHash(root, p) !== h).map(([p]) => p);
  // what a file imports now and what it imported then: a file that is gone is only in the second
  const scanned = new Map(scan.files.map((f) => [f.path, f])), importsNow = importsOf(scan.edges), importsThen = new Map(saved.imports);
  const between = new Map(); // path -> { direct: the files it imports, moved: whether one of them changed }
  const importsFrom = (p) => {
    if (!between.has(p)) {
      const direct = new Set([...(importsNow.get(p) || []), ...(importsThen.get(p) || [])]);
      between.set(p, { direct, moved: [...direct].some((x) => (scanned.get(x)?.h ?? null) !== (known.get(x) ?? null)) });
    }
    return between.get(p);
  };
  /**
   * The two ends are as they were, and a file in between, which decides what a name leads to, doesn't seem to have
   * changed. That is a rule of thumb: an index.ts that only another index.ts leads to is not looked at.
   */
  const stillHolds = ([a, , b]) => same(a) && same(b) && !configs.length && (a === b || importsFrom(a).direct.has(b) || !importsFrom(a).moved);
  const isTarget = (row) => !!row?.[7] && TARGETS.has(row[1]);
  const fresh = saved.links.filter(stillHolds);
  const links = fresh.filter(([a, i, b, j]) => rows(now.get(a))?.[i]?.[7] && isTarget(rows(now.get(b))?.[j]));

  const changed = saved.files.map(([p]) => p).filter((p) => !same(p)), missing = ts.map((f) => f.path).filter((p) => !then.has(p));
  const kept = new Set(links), unsure = new Set([...changed, ...missing, ...saved.unclear, ...saved.links.filter((l) => !kept.has(l)).flatMap(([a, , b]) => [a, b])]);
  const facts = {
    on: true, at: saved.at, indexer: saved.indexer, count: links.length, fromTests: links.filter(([a]) => isTest(a)).length,
    files: saved.files.length, stale: { files: changed.length, links: saved.links.length - fresh.length, projects: configs.length }, notIndexed: missing.length,
    unknown: onMap.filter((f) => configs.length || unsure.has(f.path) || f.tooLarge).map((f) => f.path).sort(),
  };
  /** What brings the links up to date. The scan can be behind the disk, and then calls.json can be ahead of the scan. */
  const remedy = () => {
    const disk = new Map(changed.map((p) => [p, hashOf(root, p)]));
    if (!configs.length && changed.length && changed.every((p) => disk.get(p) === then.get(p))) return 'run refresh.mjs to read the files as they are now';
    return `run ${changed.some((p) => disk.get(p) !== (now.get(p)?.h ?? null)) ? 'refresh.mjs, then ' : ''}calls.mjs to make them exact`;
  };
  return {
    links, meta: { calls: facts },
    report() {
      const { stale } = facts;
      const what = [stale.files && plural(stale.files, 'file'), stale.projects && plural(stale.projects, 'tsconfig.json')].filter(Boolean).join(' and ');
      const out = [`CALLS  ${plural(facts.count, 'call link')} between declarations, ${facts.fromTests.toLocaleString('en-US')} of them from test files${what || stale.links ? ` · ${what || 'an imported file'} changed since, so ${plural(stale.links, 'link')} left out, by a best guess at which ones still hold: ${remedy()}` : ''}`];
      if (missing.length) out.push(`  ! ${plural(missing.length, 'TypeScript file')} without call links, because no tsconfig.json covers them, they are new, or they can't be matched by line: ${some(missing)}`);
      return out;
    },
    result: () => ({ ...facts, staleFiles: changed, staleProjects: configs, notIndexedFiles: missing }),
  };
}

/** The CALLS lines of a build's report. */
export const callReport = (report) => leafReport(report, 'CALLS ');
