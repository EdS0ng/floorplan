// floorplan tests as an attribute (fp2), for a map whose architecture.json declares "lanes".
//
// On such a map a test file is not a card. It belongs to the module it tests, is counted on that module
// ("3 tests"), and its links are kept apart from the links the map draws. So tests need no node of their own,
// and their imports no longer cross every board. A map without "lanes" is built as before: nothing here
// applies to it, except that "tests" in its architecture.json is told to declare lanes first.
//
// testLines(report)      — the TESTS lines of a build report, for refresh.mjs to pass on.
// attachTests(opts)      — build.mjs calls it once every file has its owner. It reads "tests", finds the test
//                          files and gives each one a module, then answers the rest of the build's questions.
// splitTestLinks(graph)  — build.mjs calls it after Health and Screens have read the links: the ones with a
//                          test file at an end move from graph.links to graph.testLinks.
//
// What graph.json carries on a map with lanes:
//   files[]:  t: 1 on a test file, and placed: one of PLACED (how it got its module)
//   nodes[]:  stats.tests and stats.testLoc, and stats.files, stats.loc and stats.langs without the test files
//   testLinks: the links with a test file at either end, in the shape of links[]
//
// Which files are tests is decided here and nowhere else. lib/health.mjs (TEST_FILE), lib/routes.mjs
// (TEST_FILE) and lib/screens.mjs (TESTY) keep their own lists: those gate other checks.

import { compileGlob } from './common.mjs';

/**
 * The names that mean "test" with no help from the map. Deliberately short: a file wrongly taken for a test
 * leaves the boards, while a test that is missed is a card somebody sees and adds a pattern for
 * ("tests": { "patterns": [...] } in architecture.json, for sample data, mocks, stories and the like).
 */
export const TEST_PATTERNS = [
  '**/*.{test,spec}.*',                      // cart.test.ts, cart.spec.jsx, cart.live.test.ts
  '**/{test,tests,__tests__,spec,e2e}/**',   // a tests folder, with the helpers and sample data in it
  '**/*Tests/**',                            // Tests/, ShopTests/, Shop.Tests/ (Swift, .NET)
  '**/test_*.py', '**/*_test.py', '**/conftest.py',
  '**/*_test.go',
  '**/*_{spec,test}.rb',
];
/** The built-in patterns that go by a folder's name, and so may take product code for a test (a page at app/tests/). */
const BY_FOLDER = TEST_PATTERNS.filter((g) => g.endsWith('/**')).map(compileGlob);
const BY_NAME = TEST_PATTERNS.filter((g) => !g.endsWith('/**')).map(compileGlob);
const BUILT_IN = [...BY_NAME, ...BY_FOLDER];

/** How a test file got its module. "none": no rule could place it, so it stays where the globs left it. */
export const PLACED = ['glob', 'sibling', 'imports', 'directory', 'none'];
/** At most this many guessed placements are spelled out in the report; all of them are in the --json result. */
const REPORT_LINES = 200;
/** At most this many folders are named in the line about folder names; all of them are in the --json result. */
const REPORT_FOLDERS = 8;

const isStr = (v) => typeof v === 'string' && v.length > 0;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isNode = (n) => isObj(n) && isStr(n.id);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * Whether a path is a test file: a built-in pattern matches, or one of `extra` does. `extra` holds compiled
 * globs ({ test(path) }), which build.mjs makes from "tests.patterns" with its own matcher. A file that one of
 * `exclude` matches ("tests.exclude") is never a test, whatever else matches it.
 */
export function testPredicate(extra = [], exclude = []) {
  const globs = [...BUILT_IN, ...extra];
  return (p) => typeof p === 'string' && !exclude.some((g) => g.test(p)) && globs.some((g) => g.test(p));
}

/**
 * The folders whose name alone made files tests, as [{ folder, files, used }], for an author to check for product
 * code: `files` counts the tests in it that neither their own name nor "tests.patterns" (`extra`) calls a test, and
 * `used` is true when code that is not a test imports one of them. Those come first, then the larger ones.
 * A __tests__ folder is left out: that name is never anything else.
 */
export function testFolders(tests, extra, edges) {
  const folders = new Map();
  for (const p of tests) {
    if (BY_NAME.some((g) => g.test(p)) || extra.some((g) => g.test(p))) continue;
    const parts = p.split('/').slice(0, -1);
    const i = parts.findIndex((_, k) => BY_FOLDER.some((g) => g.test(`${parts.slice(0, k + 1).join('/')}/x`)));
    if (i < 0 || parts[i] === '__tests__') continue;
    const folder = parts.slice(0, i + 1).join('/');
    folders.set(folder, [...(folders.get(folder) || []), p]);
  }
  const all = new Set(tests), used = new Set((Array.isArray(edges) ? edges : []).filter((e) => !all.has(e?.from)).map((e) => e?.to));
  return [...folders].map(([folder, list]) => ({ folder, files: list.length, used: list.some((p) => used.has(p)) }))
    .sort((a, b) => b.used - a.used || b.files - a.files);
}

/**
 * Checks the "tests" key of architecture.json: { patterns: string[], exclude: string[] }, both optional. Returns
 * { patterns, exclude, errors }. The globs are checked where they are compiled (build.mjs names one that is not valid).
 */
export function readTests(arch, model) {
  const none = { patterns: [], exclude: [] };
  const t = isObj(arch) ? arch.tests : undefined;
  if (t === undefined) return { ...none, errors: [] };
  if (!model?.on) return { ...none, errors: ['architecture.json has "tests", but declares no "lanes". Add "lanes" at the top level to use tests, or take it out.'] };
  if (!isObj(t)) return { ...none, errors: ['tests must be an object like { "patterns": ["**/*.test-data.ts"] }'] };
  const errors = Object.keys(t).filter((k) => !Object.hasOwn(none, k)).map((k) => `tests.${k} is not something tests can hold: its keys are "patterns" and "exclude"`);
  const read = (k) => {
    if (t[k] === undefined) return [];
    if (Array.isArray(t[k]) && t[k].every((p) => typeof p === 'string')) return t[k];
    errors.push(`tests.${k} must be an array of strings`);
    return [];
  };
  return { patterns: read('patterns'), exclude: read('exclude'), errors };
}

/**
 * The nodes a test file may belong to: every module, and every other node of ours that has no smaller parts
 * (a domain, or a system, that holds its files itself). `levels` is model.levels.
 */
export function testHomes(nodes, levels) {
  const list = (Array.isArray(nodes) ? nodes : []).filter(isNode);
  const hasParts = new Set(list.map((n) => n.parent).filter((p) => p !== undefined));
  return new Set(list.filter((n) => n.kind !== 'external' && (levels?.get(n.id) === 'module' || !hasParts.has(n.id))).map((n) => n.id));
}

/** The folders above a path, nearest first, ending at the top (''): a/b/c.js gives a/b, a, ''. */
const foldersAbove = (p) => { const parts = p.split('/').slice(0, -1); return [...parts.map((_, i) => parts.slice(0, parts.length - i).join('/')), '']; };

/** A path as { dir, stem, ext }: a/pay.ts gives a, pay, ts. */
const split = (p) => { const i = p.lastIndexOf('/'), name = p.slice(i + 1), dot = name.lastIndexOf('.'); return dot > 0 ? { dir: i < 0 ? '' : p.slice(0, i), stem: name.slice(0, dot), ext: name.slice(dot + 1) } : { dir: i < 0 ? '' : p.slice(0, i), stem: name, ext: '' }; };
const SCRIPT = new Set(['js', 'jsx', 'ts', 'tsx', 'mjs', 'cjs', 'mts', 'cts', 'vue', 'svelte', 'astro']);
/** What is left of a test's name (without its extension) once the part that says "test" is off, or null. */
function subjectName({ dir, stem, ext }) {
  const m = ext === 'py' ? /^test_(.+)$/.exec(stem) || /^(.+)_test$/.exec(stem) : ext === 'go' ? /^(.+)_test$/.exec(stem) : ext === 'rb' ? /^(.+)_(?:spec|test)$/.exec(stem) : null;
  // pay.test, and pay.test.helpers
  const dotted = m || /^(.+?)\.(?:test|spec)(?:\.|$)/.exec(stem);
  return dotted ? dotted[1] : /(^|\/)__tests__$/.test(dir) ? stem : null;
}
/**
 * The files a test may be about, going by its name, best first: pay.ts for pay.test.ts in the same folder, or for
 * __tests__/pay.test.ts one folder up. A name with more dots loses its last part until a file fits: rpc.live.test.ts
 * is about rpc.live.ts, or else about rpc.ts. `byStem` is a Map of "folder/name" (no extension) to paths. The language has
 * to be the same, and the very same extension goes first.
 */
function subjectsOf(p, byStem) {
  const at = split(p), names = [];
  for (let name = subjectName(at); name; name = name.slice(0, Math.max(0, name.lastIndexOf('.')))) names.push(name);
  const dirs = [at.dir, ...(/(^|\/)__tests__$/.test(at.dir) ? [at.dir.split('/').slice(0, -1).join('/')] : [])];
  return names.flatMap((name) => dirs.flatMap((dir) => {
    const list = (byStem.get(`${dir}/${name}`) || []).map((path) => ({ path, ext: split(path).ext }));
    return [...list.filter((f) => f.ext === at.ext), ...list.filter((f) => f.ext !== at.ext && SCRIPT.has(f.ext) && SCRIPT.has(at.ext))].map((f) => f.path);
  }));
}

/**
 * Gives every test file a module. Returns a Map of path to { node, placed, from, ... } in the order of `files`:
 *   placed "glob"       the globs put it on a module (see testHomes), and a glob always wins
 *   placed "sibling"    the module that owns the file it is named after, which sits beside it (`subject`)
 *   placed "imports"    the module that owns most of the files it imports. `files` of the `of` it imports are there.
 *   placed "directory"  it imports none of our code: the module with the most code in the nearest folder that
 *                       has any (`dir`). Code right in a folder counts before code deeper in it.
 *   placed "none"       no rule applies, which takes a map where no module owns any code: `node` is still
 *                       where the globs left it
 * `from` is where the globs left it: a node id, or "unassigned". A tie goes to the nearer module, then to the
 * one declared first. Reads `owner` (a Map of path to node id) and changes nothing.
 */
export function placeTests({ nodes, levels, files, owner, edges, isTest }) {
  const declared = new Map((Array.isArray(nodes) ? nodes : []).filter(isNode).map((n, i) => [n.id, i]));
  const homes = testHomes(nodes, levels);
  const paths = (Array.isArray(files) ? files : []).map((f) => f.path);
  const tests = new Set(paths.filter(isTest));
  const bump = (index, key, home) => { if (!index.has(key)) index.set(key, new Map()); index.get(key).set(home, (index.get(key).get(home) || 0) + 1); };
  // the code each module owns, by the folder it is right in and by every folder above it
  const rightIn = new Map(), below = new Map(), byStem = new Map();
  for (const p of paths) {
    const home = owner.get(p);
    if (tests.has(p) || !homes.has(home)) continue;
    const { dir, stem } = split(p), key = `${dir}/${stem}`;
    byStem.set(key, [...(byStem.get(key) || []), p]);
    const dirs = foldersAbove(p);
    bump(rightIn, dirs[0], home);
    for (const d of dirs) bump(below, d, home);
  }
  // the code of ours each test imports, by the module that owns it
  const imported = new Map();
  for (const e of Array.isArray(edges) ? edges : []) {
    const home = owner.get(e?.to);
    if (!tests.has(e?.from) || tests.has(e.to) || !homes.has(home)) continue;
    if (!imported.has(e.from)) imported.set(e.from, new Map());
    const m = imported.get(e.from);
    m.set(home, (m.get(home) || new Set()).add(e.to));
  }
  /** The modules with the highest count, among `allowed` when given. */
  const leaders = (counts, allowed) => {
    const list = [...counts].filter(([id]) => !allowed || allowed.has(id));
    const top = Math.max(0, ...list.map(([, n]) => n));
    return list.filter(([, n]) => n === top).map(([id]) => id);
  };
  const firstDeclared = (list) => list.slice().sort((a, b) => (declared.get(a) ?? 0) - (declared.get(b) ?? 0))[0];
  const nearest = (p, allowed) => {
    for (const dir of foldersAbove(p)) for (const index of [rightIn, below]) {
      const top = index.has(dir) ? leaders(index.get(dir), allowed) : [];
      if (top.length) return { node: firstDeclared(top), dir };
    }
    return null;
  };
  const placed = new Map();
  for (const p of paths) {
    if (!tests.has(p)) continue;
    const from = owner.get(p) ?? 'unassigned';
    if (homes.has(from)) { placed.set(p, { node: from, placed: 'glob', from }); continue; }
    const [subject] = subjectsOf(p, byStem);
    if (subject) { placed.set(p, { node: owner.get(subject), placed: 'sibling', from, subject }); continue; }
    const mine = imported.get(p);
    if (mine) {
      const counts = new Map([...mine].map(([id, set]) => [id, set.size]));
      const top = leaders(counts);
      const node = top.length === 1 ? top[0] : nearest(p, new Set(top))?.node ?? firstDeclared(top);
      placed.set(p, { node, placed: 'imports', from, files: counts.get(node), of: [...counts.values()].reduce((a, b) => a + b, 0) });
      continue;
    }
    const near = nearest(p);
    placed.set(p, near ? { node: near.node, placed: 'directory', from, dir: near.dir } : { node: from, placed: 'none', from });
  }
  return placed;
}

/**
 * Takes the test files out of files, loc and langs and counts them as tests and testLoc, on their module and
 * on everything above it. Every entry of `stats` gets both counts, 0 where there are no tests.
 * `stats` is build.mjs's Map of node id to { files, loc, langs, ... }; `parentOf(id)` is a node's parent id.
 */
export function countTests(stats, testFiles, owner, parentOf) {
  for (const s of stats.values()) { s.tests = 0; s.testLoc = 0; }
  for (const f of testFiles) {
    const lang = f.lang || f.category, loc = f.loc || 0;
    const seen = new Set();
    for (let id = owner.get(f.path); id && stats.has(id) && !seen.has(id); id = id === 'unassigned' ? null : parentOf(id)) {
      seen.add(id);
      const s = stats.get(id);
      s.files--; s.loc -= loc; s.tests++; s.testLoc += loc;
      if (Object.hasOwn(s.langs, lang)) { s.langs[lang] -= loc; if (!s.langs[lang]) delete s.langs[lang]; }
    }
  }
  return stats;
}

/** Whether a link has a test file at either end. `tests` is a Set of "f:<path>" ids. */
const testLink = (l, tests) => tests.has(l.a) || tests.has(l.b);

/**
 * Moves every link with a test file at an end from graph.links to graph.testLinks, in the order they had.
 * The links are the ones the build made: file to file, and file to node. A link between two modules is never
 * stored: the viewer and query.mjs work it out from the file links each time, so a module link that only tests
 * backed is gone from the map, and one that code also backs stays, lighter by the tests' share.
 * Call it once Health and Screens have run: both read graph.links and must see all of them.
 */
export function splitTestLinks(graph) {
  const tests = new Set((graph.files || []).filter((f) => f.t).map((f) => 'f:' + f.p));
  const links = graph.links || [];
  graph.links = links.filter((l) => !testLink(l, tests));
  graph.testLinks = links.filter((l) => testLink(l, tests));
  return graph;
}

/** The TESTS lines of a build's report: that line, and the ones under it. */
export function testLines(report) {
  const lines = String(report).split('\n'), at = lines.findIndex((l) => l.startsWith('TESTS '));
  if (at < 0) return [];
  const end = lines.findIndex((l, i) => i > at && !l.startsWith('  '));
  return lines.slice(at, end < 0 ? undefined : end);
}

const OFF = { on: false, errors: [], warnings: [], placed: new Map(), is: () => false, fileFields: () => ({}), intoStats: () => {}, report: () => [], result: () => null };

/**
 * Everything build.mjs needs for tests, once every file has its owner. On a map with lanes it finds the test
 * files, places each one (placeTests) and writes the module into `owner`. Takes
 * { arch, model, nodes, files, owner, edges, globsAt }: `files` are the included files of the scan, `edges`
 * its import edges, and `globsAt(list, where)` build.mjs's glob compiler, which reports a pattern that is not
 * valid as a build error. Returns:
 *   on                   false on a map without lanes, where the rest does nothing
 *   errors, warnings     for the build's own lists
 *   placed               the Map from placeTests
 *   is(path)             whether a path is a test file
 *   fileFields(path)     { t: 1, placed } for a test file's entry in graph.files, {} for any other file
 *   intoStats(stats, parentOf)  countTests, for the test files found here
 *   report(links)        the TESTS lines of the build report
 *   result(links)        the same as data, for --json. A placement has weak: true when its module owns under half of
 *                        the files the test imports.
 * `links` are the build's links ({ a, b }), so both can say how many are kept apart.
 */
export function attachTests({ arch, model, nodes, files, owner, edges, globsAt }) {
  const read = readTests(arch, model);
  if (!model?.on) return { ...OFF, errors: read.errors };
  const extra = globsAt(read.patterns, 'tests.patterns');
  const isTest = testPredicate(extra, globsAt(read.exclude, 'tests.exclude'));
  const placed = placeTests({ nodes, levels: model.levels, files, owner, edges, isTest });
  for (const [p, t] of placed) owner.set(p, t.node);
  const is = (p) => placed.has(p);
  const testFiles = files.filter((f) => is(f.path));
  const ids = new Set(testFiles.map((f) => 'f:' + f.path));
  const by = Object.fromEntries(PLACED.map((k) => [k, [...placed.values()].filter((t) => t.placed === k).length]));
  // the guesses, and the ones with no place: a glob and a sibling are sure enough to go unlisted
  // A module with under half of the files a test imports is a weak guess: marked, and first, so the cap never hides it.
  const checks = [...placed].filter(([, t]) => t.placed !== 'glob' && t.placed !== 'sibling')
    .map(([file, t]) => ({ file, ...t, ...(t.placed === 'imports' && t.files * 2 < t.of ? { weak: true } : {}) }))
    .sort((a, b) => !!b.weak - !!a.weak);
  const folders = testFolders([...placed.keys()], extra, edges);
  const linkCount = (links) => [...links].filter((l) => testLink(l, ids)).length;

  const warnings = [];
  const lost = checks.filter((c) => c.placed === 'none').map((c) => c.file);
  if (lost.length) warnings.push(`${plural(lost.length, 'test file')} could not be placed: no module owns any code yet, so there is nothing to place them by. They stay where the globs left them: ${lost.slice(0, 5).join(', ')}${lost.length > 5 ? '…' : ''}`);
  // a part whose globs claim nothing but tests: the "Tests" node of a map made before tests were an attribute
  const hasParts = new Set((Array.isArray(nodes) ? nodes : []).filter(isNode).map((n) => n.parent));
  const withCode = new Set(files.filter((f) => !is(f.path)).map((f) => owner.get(f.path)));
  const onlyTests = new Map();
  for (const t of placed.values()) if (t.placed === 'glob' && !withCode.has(t.node) && !hasParts.has(t.node)) onlyTests.set(t.node, (onlyTests.get(t.node) || 0) + 1);
  for (const [id, n] of onlyTests) warnings.push(`node "${id}" holds only test files (${n}). On a map with lanes a test is counted on the module it tests and is not drawn, so this part shows up empty: take it out, and its tests go to the modules they import.${[...placed].some(([p, t]) => t.node === id && folders.some((f) => p.startsWith(`${f.folder}/`))) ? ' If it is product code in a folder with a test-like name, list it in "tests.exclude".' : ''}`);

  const line = (c) => c.placed === 'imports' ? `${c.file} → ${c.node}  (by imports${c.weak ? ', weak' : ''}: ${c.files} of the ${plural(c.of, 'file')} it imports)`
    : c.placed === 'directory' ? `${c.file} → ${c.node}  (by directory: the nearest code is in ${c.dir ? `${c.dir}/` : 'the top folder'})`
      : `${c.file}  (not placed: it stays ${c.from === 'unassigned' ? 'unassigned' : `on ${c.from}`})`;
  return {
    on: true, errors: read.errors, warnings, placed, is,
    fileFields: (p) => (placed.has(p) ? { t: 1, placed: placed.get(p).placed } : {}),
    intoStats: (stats, parentOf) => countTests(stats, testFiles, owner, parentOf),
    report(links) {
      if (!placed.size) return ['TESTS  0 test files'];
      const how = PLACED.filter((k) => k !== 'none' && by[k]).map((k) => `${by[k]} by ${k}`).join(', ');
      const lines = [`TESTS  ${placed.size - by.none} of ${plural(placed.size, 'test file')} placed${how ? ` (${how})` : ''} · ${plural(linkCount(links), 'link')} kept off the map`];
      if (folders.length) {
        const named = folders.slice(0, REPORT_FOLDERS).map((f) => `${f.folder}/ (${plural(f.files, 'file')}${f.used ? ', used by code' : ''})`).join(', ');
        lines.push(`  tests by folder name only: ${named}${folders.length > REPORT_FOLDERS ? ` and ${folders.length - REPORT_FOLDERS} more` : ''}. Is any of it product code? List it in "tests.exclude".`);
      }
      for (const c of checks.slice(0, REPORT_LINES)) lines.push(`  ${line(c)}`);
      if (checks.length > REPORT_LINES) lines.push(`  … and ${checks.length - REPORT_LINES} more: "tests.placements" in the output of build.mjs --check --json lists them all`);
      return lines;
    },
    result: (links) => ({ files: placed.size, placed: placed.size - by.none, by, links: linkCount(links), folders, placements: checks }),
  };
}
