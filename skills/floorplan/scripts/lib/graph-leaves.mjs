// floorplan leaves on the map (fp2): how the leaves of a scan (lib/leaves.mjs) get into graph.json, and how the
// other scripts read them back.
//
// A file's entry in graph.files lists its symbols in `s`, one row each. Without leaves (a map without lanes, a
// language without a grammar, a file the parser gave up on) a row is an export the scan's regexes found:
//   [name, kind, line, default, doc]
// With leaves every declaration has a row, in the order of the file, exported or not:
//   [name, kind, line, default, doc, end, exported, sig, as?]
//     default, exported  1 or 0
//     end                last line; `line` is the first
//     sig                hash of what the declaration offers, without a value (lib/leaves.mjs). '' on a row for a name the file imports and exports
//                        again, which is declared elsewhere. Those rows come last, so a leaf's index is its place in
//                        the scan's `leaves`
//     as                 the names importers use, only when that is not just `name`
// A copy of the map to share has '' for every sig (forSharing in assets/page-safety.mjs).
// A row with more than five slots is a leaf, and the rows of one file are all of one shape.
//
// prepareLeaves(opts)   build.mjs's side: fills in what the scan lacks, and gives rows, refs, the report and --json
// exportsIn(s)          the rows of a file as the list of exports that readers from before leaves expect
// exportChange(…)       which exports a file gained and lost since the last map (refresh.mjs)
// interfaceDiff(…)      what changed in what a file offers to importers (lib/delta.mjs)
// leafReport(report)    the LEAVES lines of a build report

import { LEAF_KINDS, LEAVES_VERSION, SKIPPED, addLeaves } from './leaves.mjs';

const plural = (n, word) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;
const some = (list) => `${list.slice(0, 5).join(', ')}${list.length > 5 ? ` … and ${list.length - 5} more` : ''}`;

export const isLeaf = (row) => row.length > 5;
/** A member of a class or namespace: Till.sell. An importer reaches it through its owner, never by its own name. */
const isMember = (row) => row[0].includes('.');

const symbolRow = (s) => [s.name, s.kind, s.line, s.default ? 1 : 0, s.doc || ''];

/** A line number, or null. */
const lineOf = (v) => { const n = Math.trunc(Number(v)); return Number.isSafeInteger(n) && n > 0 ? n : null; };
const isName = (v) => typeof v === 'string' && v !== '';
/**
 * The leaves of a file of a scan, or null. scan.json is a file like any other, and a repo can bring one along, so
 * nothing but a whole leaf gets on the map: another value is made the right type, or its leaf is left out.
 */
function leavesOf(f) {
  if (!Array.isArray(f.leaves)) return null;
  return f.leaves.flatMap((l) => {
    const line = lineOf(l?.line), end = lineOf(l?.end);
    if (!isName(l?.name) || !LEAF_KINDS.includes(l.kind) || !line || !end || end < line || !/^[0-9a-f]{12}$/.test(l.sig)) return [];
    if (l.as !== undefined && !(Array.isArray(l.as) && l.as.length && l.as.every(isName))) return [];
    return [{ name: l.name, kind: l.kind, line, end, exported: l.exported === true, sig: String(l.sig), ...(l.as ? { as: [...l.as] } : {}) }];
  });
}

/** The rows of one file of a scan, or undefined when it has none. */
export function rowsOf(f) {
  const leaves = leavesOf(f);
  if (!leaves) return f.symbols?.map(symbolRow);
  const symbols = f.symbols || [], byName = new Map();
  for (const s of symbols) if (!byName.has(s.name) || s.doc) byName.set(s.name, s);
  const offered = new Set(); // every name importers can use
  const rows = leaves.map((l) => {
    const names = l.as || [l.name];
    const twin = l.exported && !l.name.includes('.') ? [...names, l.name].map((n) => byName.get(n)).find(Boolean) : null;
    if (l.exported) for (const n of names) offered.add(n);
    return [l.name, l.kind, l.line, l.exported && (names.includes('default') || twin?.default) ? 1 : 0, twin?.doc || '', l.end, l.exported ? 1 : 0, l.sig, ...(l.as ? [l.as] : [])];
  });
  // `import { a } from './a'; export { a };` declares nothing here, and is still something this file offers
  for (const s of symbols) {
    if (s.kind !== 'export' && s.kind !== 'default') continue;
    const name = s.name.replace(/^type\s+/, ''), as = s.default ? 'default' : name;
    if (offered.has(as)) continue;
    offered.add(as);
    const line = lineOf(s.line) ?? 1;
    rows.push([name, s.kind, line, s.default ? 1 : 0, s.doc || '', line, 1, '', ...(as === name ? [] : [[as]])]);
  }
  return rows.length ? rows : undefined;
}

/**
 * The exports in a file's rows, in the five-slot shape and under the names the scan's regexes give them. Screens,
 * the worksheets and the refresh read exports, and leaves must not change what they find. Rows that are not leaves
 * come back as they are.
 */
export function exportsIn(s) {
  if (!s?.length || !isLeaf(s[0])) return s || [];
  const out = [], seen = new Set();
  for (const row of s) {
    if (!row[6] || isMember(row)) continue;
    const other = (row[8] || [row[0]]).filter((n) => n !== 'default');
    for (const name of other.length ? other : [row[0]]) {
      if (seen.has(name)) continue; // an overload
      seen.add(name);
      out.push([name, ...row.slice(1, 5)]);
    }
  }
  return out;
}

// ---------- the refresh ----------
/**
 * The exports a file gained and lost since the last map, as { added, removed }, or null when that can't be said. `was`
 * are its rows on that map, `readBy` the version of the leaves there, and `f` the file in the scan now. The leaves and
 * the scan's regexes don't find quite the same exports, and neither do two versions of the leaves, so rows from one
 * are never compared with rows from another.
 */
export function exportChange(was, readBy, f) {
  const leafy = !!was?.length && isLeaf(was[0]);
  if (leafy && (!f.leaves || readBy !== LEAVES_VERSION)) return null;
  const names = (rows) => new Set(exportsIn(rows).map((s) => s[0]));
  const b = names(was), h = names(leafy ? rowsOf(f) : f.symbols?.map(symbolRow));
  return { added: [...h].filter((n) => !b.has(n)), removed: [...b].filter((n) => !h.has(n)) };
}

// ---------- the delta ----------
/** The names a file exports. A default export counts as "default", whatever it is called inside the file. */
const exportedNames = (s) => new Set((s || []).map(([name, , , isDefault]) => (isDefault ? 'default' : name)));
/** The same, from a file of a scan: what the regexes found, whatever the parser made of it. */
export const scannedNames = (f) => [...exportedNames((f.symbols || []).map(symbolRow))];

/** What a file offers: a Map of the name importers use to the declarations behind it, as [{ own, sig }]. */
function offers(s) {
  const out = new Map(), renamed = new Map();
  for (const r of s || []) if (r[1] === 'class' && r[6] && r[8] && !renamed.has(r[0])) renamed.set(r[0], r);
  for (const r of s || []) {
    if (!r[6]) continue;
    // a method of a class that is exported under another name (or as the default) goes by that name too
    let owner = null;
    for (let at = r[0].indexOf('.'); renamed.size && !owner && at > 0; at = r[0].indexOf('.', at + 1)) owner = renamed.get(r[0].slice(0, at));
    const names = owner ? owner[8].map((n) => n + r[0].slice(owner[0].length)) : r[8] || [r[0]];
    for (const n of names) { if (!out.has(n)) out.set(n, []); out.get(n).push({ own: owner ? '' : r[0], sig: r[7] }); }
  }
  return out;
}
const textOf = (list, key) => [...new Set(list.map((d) => d[key]))].sort().join(' ');
/**
 * Whether two sets of declarations behind one name have other signatures. Every overload counts. When the
 * declaration has another name of its own, its hash differs for that alone, so nothing can be said; the same goes
 * for a name that is declared in another file.
 */
const differs = (was, now) => ![...was, ...now].some((d) => !d.sig) && textOf(was, 'own') === textOf(now, 'own') && textOf(was, 'sig') !== textOf(now, 'sig');

/** The files of a graph whose leaves can't be relied on: the parser skipped them, or met syntax it doesn't know. */
export const unsureOf = (graph) => new Set([...(graph.meta?.leaves?.skipped || []).map((s) => s.path), ...(graph.meta?.leaves?.partial || [])]);

/**
 * What changed between two versions of a file for whoever imports it: { added, removed, changed? } with sorted
 * names, or null. `changed` holds the names whose signature is another one, and is there only when there are any.
 * Without leaves on either side only names are compared. So are they, by what the regexes found (`names`, which
 * delta.mjs puts on both files), when only one side has leaves, or when `unsure` says that a side's may be missing or
 * incomplete: a gap in the parser, or a map that has no leaves, must not show up as a changed interface.
 */
export function interfaceDiff(was, now, unsure) {
  const leafy = (f) => !!f.s?.length && isLeaf(f.s[0]);
  let b, h, changed = [];
  if (!leafy(was) && !leafy(now)) { b = exportedNames(was.s); h = exportedNames(now.s); }
  else if (!unsure && leafy(was) && leafy(now)) {
    b = offers(was.s); h = offers(now.s);
    changed = [...h.keys()].filter((n) => b.has(n) && differs(b.get(n), h.get(n))).sort();
  } else if (was.names && now.names) { b = new Set(was.names); h = new Set(now.names); }
  else return null;
  const added = [...h.keys()].filter((n) => !b.has(n)).sort(), removed = [...b.keys()].filter((n) => !h.has(n)).sort();
  return added.length || removed.length || changed.length ? { added, removed, ...(changed.length ? { changed } : {}) } : null;
}

// ---------- the build ----------
/**
 * Everything build.mjs needs for leaves. `files` are the scan's files that are on the map, `isTest(path)` says
 * which are tests, and `scrub(text, file, field)` is the build's masking of secrets: a test title is free text.
 *
 * On a map with lanes whose scan has no leaves (the first scan, made before architecture.json was written, and
 * both scans of delta.mjs) or older ones, the leaves are read here. A blueprint's files don't exist, so it has none. A
 * map without lanes has none either, also when its scan was made while it still had lanes.
 * Returns:
 *   rows(f)           the `s` of a file's entry in graph.files, or undefined
 *   resolve(ref)      the item id of "sym:<path>#<name>", or null
 *   meta              { leaves } for graph.meta, {} without leaves
 *   report()          the LEAVES lines
 *   result()          the same as data, for --json: null without leaves
 */
export async function prepareLeaves({ model, scan, root, files, isTest, scrub }) {
  const byPath = new Map(files.map((f) => [f.path, f])), cache = new Map();
  const on = model.on && !scan.blueprint;
  const rows = (f) => { if (!cache.has(f)) cache.set(f, rowsOf(on ? f : { symbols: f.symbols })); return cache.get(f); };
  /** A path and a name can both hold a "#" (Till.#count), so each one is tried. */
  const resolve = (ref) => {
    for (let at = ref.indexOf('#', 4); at >= 0; at = ref.indexOf('#', at + 1)) {
      const f = byPath.get(ref.slice(4, at)), name = ref.slice(at + 1), list = f ? rows(f) || [] : [];
      let i = list.findIndex((s) => s[0] === name);
      if (i < 0) i = list.findIndex((s) => s[6] && s[8]?.includes(name));
      if (i >= 0) return `s:${f.path}#${i}`;
    }
    return null;
  };
  if (!on) return { rows, resolve, meta: {}, report: () => [], result: () => null };

  const marker = scan.leaves?.version === LEAVES_VERSION ? scan.leaves : await addLeaves(root, files);
  for (const f of files) if (f.leaves) { f.leaves = leavesOf(f); f.outside = lineOf(f.outside) ?? 0; }
  const read = files.filter((f) => f.leaves);
  for (const f of read) for (const l of f.leaves) {
    l.name = scrub(l.name, f.path, `declaration on line ${l.line}`);
    if (l.as) l.as = l.as.map((n) => scrub(n, f.path, `declaration on line ${l.line}`));
  }
  const list = (v) => (Array.isArray(v) ? v : []);
  const all = read.flatMap((f) => f.leaves);
  const outside = read.filter((f) => f.outside && !isTest(f.path)).map((f) => ({ path: f.path, lines: f.outside })).sort((a, b) => b.lines - a.lines);
  const facts = {
    version: marker.version, files: read.length, count: all.length, tests: all.filter((l) => l.kind === 'test').length,
    exported: all.filter((l) => l.exported).length, outside: outside.reduce((n, f) => n + f.lines, 0),
    skipped: list(marker.skipped).filter((s) => byPath.has(s?.path) && Object.hasOwn(SKIPPED, s.reason)).map(({ path, reason }) => ({ path, reason })),
    partial: list(marker.partial).filter((p) => byPath.has(p)),
  };
  return {
    rows, resolve, meta: { leaves: facts },
    report() {
      const { skipped, partial } = facts;
      const out = [`LEAVES  ${plural(facts.count, 'declaration')} in ${plural(facts.files, 'file')}, ${plural(facts.tests, 'test block')} among them · ${plural(facts.outside, 'line')} of code outside declarations and imports, tests not counted`];
      if (skipped.length) out.push(`  ! no declarations read in ${plural(skipped.length, 'file')}, so only the exports show: ${some(skipped.map((s) => `${s.path} (${SKIPPED[s.reason]})`))}`);
      if (partial.length) out.push(`  ! ${plural(partial.length, 'file')} with syntax the parser doesn't know, so a declaration may be missing: ${some(partial)}`);
      return out;
    },
    result: () => ({ ...facts, outsideFiles: outside }),
  };
}

/** The LEAVES lines of a build's report: that line, and the ones under it. Another `head` gives another line's. */
export function leafReport(report, head = 'LEAVES ') {
  const lines = String(report).split('\n'), at = lines.findIndex((l) => l.startsWith(head));
  if (at < 0) return [];
  const end = lines.findIndex((l, i) => i > at && !l.startsWith('  '));
  return lines.slice(at, end < 0 ? undefined : end);
}
