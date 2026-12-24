// fp2 (fork): leaves on the map (plan 1b, step 4.2). On a map with lanes, graph.json lists every declaration of a
// file and not only its exports, and the page, query.mjs, the worksheets, Screens and a refresh each read that
// list their own way. A map without lanes stays as it was. How the scan reads leaves is in fork-leaves.test.mjs, and
// what a delta makes of them in fork-delta.test.mjs. Everything here is a made-up corner shop.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { SKILL, lib, makeProject, run, scanAndBuild, readJson, writeJson, readGraph, cleanup } from './helpers.mjs';

const { exportChange, exportsIn, interfaceDiff, leafReport, rowsOf } = await lib('graph-leaves.mjs');
const { LEAVES_VERSION } = await lib('leaves.mjs');
const { scriptBlocks } = await import(new URL('../skills/floorplan/assets/page-safety.mjs', import.meta.url));
const ELK = createRequire(import.meta.url)(path.join(SKILL, 'assets', 'vendor', 'elk.bundled.js'));
const EXT_SRC = fs.readFileSync(path.join(SKILL, 'assets', 'leaves-ext.js'), 'utf8');
const Leaf = new Function(`${EXT_SRC}\nreturn floorplanLeaves();`)();

// ---------- the shop ----------
const RLO = '\u202E', MARKUP = '<img src=x onerror=alert(1)>';
/** A random-looking key in a well-known format, made now, so none is ever committed. */
const KEY = ['sk', 'live', crypto.randomBytes(18).toString('base64').replace(/[^A-Za-z0-9]/g, '').padEnd(24, 'Q7')].join('_');
const TILL = `import { round } from './round';
const LIMIT = 10;
function ask(path: string) {
  return fetch(path);
}
/** Adds it up. */
export function total(a: number): number;
export function total(a: string): number;
export function total(a: any) {
  return round(a);
}
export class Till {
  #count(n: number) { return n; }
  sell(id: string) {
    return fetch('/api/sales');
  }
}
function wrap() { return ask('/api/menu'); }
export { wrap as pack };
export { round };
export default function open() { return LIMIT; }
void LIMIT;
`;
const FILES = {
  'package.json': JSON.stringify({ name: 'corner-shop', type: 'module', dependencies: { express: '^4.19.0' } }),
  'web/till.ts': TILL,
  'web/round.ts': 'export const round = (n: number) => Math.round(n);\n',
  'web/page.ts': "import open, { total, pack, Till, round } from './till';\nopen(); total(1); pack(); new Till(); round(2);\n",
  'web/till.test.ts': `import { total } from './till';\nimport { describe, it } from 'node:test';\nconst sample = 1;\ndescribe('empty basket', () => {\n  it('costs ${MARKUP}${RLO} nothing', () => { total(sample); });\n  it('takes ${KEY} as a key', () => {});\n});\nvoid sample;\n`,
  'web/none.ts': '// nothing yet\n',
  'server/main.js': `import express from 'express';\nconst app = express();\nexport function menu(req, res) { res.json([]); }\napp.get('/api/menu', menu);\napp.get('/api/sales', (req, res) => { res.json([]); });\nexport function start() { app.listen(3000); }\nfunction hidden() {}\n`,
};
const NODES = [
  { id: 'shop', label: 'Shop', kind: 'service', summary: 'The whole shop.' },
  { id: 'shop.pages', parent: 'shop', label: 'Pages', lane: 'web', summary: 'The pages.', paths: ['web/**'] },
  { id: 'shop.server', parent: 'shop', label: 'Server', lane: 'server', summary: 'Answers requests.', paths: ['server/**'] },
];
const LANES = [{ id: 'web', label: 'Web', kind: 'ui' }, { id: 'server', label: 'Server', kind: 'service' }];
const ARCH = { project: { name: 'Corner shop', summary: 'A made-up shop.' }, lanes: LANES, nodes: NODES };
const PLAIN = { project: ARCH.project, nodes: NODES.map(({ lane, ...n }) => ({ ...n, kind: n.kind || LANES.find((l) => l.id === lane).kind })) };
const FLOWS = { flows: [{ id: 'mine', title: 'Mine', steps: ['total', 'Till.#count', 'pack', 'wrap', 'open', 'gone'].map((n) => ({ ref: `sym:web/till.ts#${n}`, note: n })) }] };

const query = (root, ...args) => JSON.parse(execFileSync(process.execPath, [path.join(root, 'floorplan', 'query.mjs'), ...args], { encoding: 'utf8' }));
const fileOf = (g, p) => g.files.find((f) => f.p === p);
const names = (g, p) => fileOf(g, p).s.map((s) => s[0]);
const idOf = (g, p, name, nth = 0) => `s:${p}#${fileOf(g, p).s.map((s, i) => [s[0], i]).filter(([n]) => n === name)[nth][1]}`;

let shop, graph, out, plain, plainGraph, plainOut;
before(() => {
  shop = makeProject(FILES, { arch: ARCH });
  writeJson(path.join(shop, 'floorplan', 'custom-flows.json'), FLOWS);
  out = scanAndBuild(shop); graph = readGraph(shop);
  plain = makeProject(FILES, { arch: PLAIN });
  writeJson(path.join(plain, 'floorplan', 'custom-flows.json'), FLOWS);
  plainOut = scanAndBuild(plain); plainGraph = readGraph(plain);
});
after(() => { cleanup(shop); cleanup(plain); });

// ---------- graph.json ----------
test('with lanes, `s` holds every declaration: the five slots it had, then end, exported and signature', () => {
  const rows = fileOf(graph, 'web/till.ts').s;
  assert.deepEqual(rows.map(([name, kind, line, isDefault, doc, end, exported, , as]) => [name, kind, line, isDefault, doc, end, exported, ...(as ? [as] : [])]), [
    ['LIMIT', 'const', 2, 0, '', 2, 0],
    ['ask', 'function', 3, 0, '', 5, 0],
    ['total', 'function', 7, 0, 'Adds it up.', 7, 1],
    ['total', 'function', 8, 0, 'Adds it up.', 8, 1],
    ['total', 'function', 9, 0, 'Adds it up.', 11, 1],
    ['Till', 'class', 12, 0, '', 17, 1],
    ['Till.#count', 'method', 13, 0, '', 13, 0],
    ['Till.sell', 'method', 14, 0, '', 16, 1],
    ['wrap', 'function', 18, 0, '', 18, 1, ['pack']],
    ['open', 'function', 21, 1, '', 21, 1, ['default']],
    // imported and exported again: declared elsewhere, so it has no signature, and it comes last
    ['round', 'export', 20, 0, '', 20, 1],
  ]);
  for (const r of rows.slice(0, -1)) assert.match(r[7], /^[0-9a-f]{12}$/);
  assert.equal(rows.at(-1)[7], '');
  assert.ok(!('s' in fileOf(graph, 'web/none.ts')), 'a file with no declaration has no list');
  // no grammar for JavaScript: its exports, as ever
  assert.deepEqual(fileOf(graph, 'server/main.js').s, [['menu', 'function', 3, 0, ''], ['start', 'function', 6, 0, '']]);
});

test('without lanes, `s` is what the scan’s regexes found, and nothing speaks of leaves', () => {
  const scan = readJson(path.join(plain, 'floorplan', '.cache', 'scan.json'));
  for (const f of plainGraph.files) assert.deepEqual(f.s, scan.files.find((x) => x.path === f.p).symbols?.map((s) => [s.name, s.kind, s.line, s.default ? 1 : 0, s.doc || '']), f.p);
  assert.ok(!('leaves' in plainGraph.meta));
  assert.doesNotMatch(plainOut, /LEAVES/);
  assert.ok(!('leaves' in JSON.parse(run('build.mjs', plain, '--no-claude-md', '--check', '--json'))));
  assert.deepEqual(plainGraph.flows[0].steps.map((s) => s.note), ['total', 'pack', 'open'], 'refs find exports only');
});

test('lanes taken out of architecture.json, and a build with no new scan: the map is the one without lanes', () => {
  const r = makeProject(FILES, { arch: ARCH });
  try {
    run('scan.mjs', r);
    writeJson(path.join(r, 'floorplan', 'architecture.json'), PLAIN);
    writeJson(path.join(r, 'floorplan', 'custom-flows.json'), FLOWS);
    assert.doesNotMatch(run('build.mjs', r, '--no-claude-md'), /LEAVES/);
    const g = readGraph(r), dir = path.join(r, 'floorplan');
    assert.ok(readJson(path.join(dir, '.cache', 'scan.json')).leaves, 'the scan still has them');
    assert.deepEqual(g.files.map((f) => f.s), plainGraph.files.map((f) => f.s));
    assert.deepEqual(g.flows, plainGraph.flows);
    assert.ok(!('leaves' in g.meta));
    for (const file of ['graph.json', 'index.html']) assert.ok(!fs.readFileSync(path.join(dir, file), 'utf8').includes(KEY), file);
  } finally { cleanup(r); }
});

test('no copy to share holds a signature, and its rows are otherwise the same', () => {
  const dir = path.join(shop, 'floorplan'), copy = path.join(shop, 'copy.html');
  run('build.mjs', shop, '--no-claude-md', '--artifact');
  execFileSync(process.execPath, [path.join(dir, 'serve.mjs'), '--export', copy, '--include', 'flows,notes,recent,health'], { cwd: shop });
  const local = readGraph(shop), sigs = local.files.flatMap((f) => (f.s || []).map((s) => s[7]).filter(Boolean));
  assert.equal(sigs.length, 14);
  for (const file of [copy, path.join(dir, 'artifact.html')]) {
    const html = fs.readFileSync(file, 'utf8'), block = scriptBlocks(html).find((b) => b.body.startsWith('window.FLOORPLAN = '));
    const { files } = JSON.parse(block.body.slice('window.FLOORPLAN = '.length, -1));
    for (const sig of sigs) assert.ok(!html.includes(sig), `${file} holds ${sig}`);
    assert.deepEqual(files.map((f) => f.s), local.files.map((f) => f.s?.map((s) => (s.length > 5 ? [...s.slice(0, 7), '', ...s.slice(8)] : s))));
  }
  for (const file of ['graph.json', 'index.html']) assert.ok(fs.readFileSync(path.join(dir, file), 'utf8').includes(sigs[0]), `${file} keeps them, for the delta`);
});

test('leaves from a scan that floorplan did not write: whole ones are made the right type, the rest is left out', () => {
  const ok = { name: 'a', kind: 'const', line: 1, end: 2, exported: true, sig: 'a'.repeat(12) }, row = ['a', 'const', 1, 0, '', 2, 1, ok.sig];
  assert.deepEqual(rowsOf({ leaves: [ok, { ...ok, line: '1', end: 2.9, exported: 'yes', more: 1 }] }), [row, ['a', 'const', 1, 0, '', 2, 0, ok.sig]]);
  const bad = [null, 7, {}, [], { ...ok, name: '' }, { ...ok, name: ['a'] }, { ...ok, kind: '<b>' }, { ...ok, kind: 'constructor' }, { ...ok, line: '1"><img>' }, { ...ok, line: 0 }, { ...ok, line: 5 }, { ...ok, end: null }, { ...ok, end: 1e99 }, { ...ok, sig: '<b>' }, { ...ok, sig: undefined }, { ...ok, as: 'b' }, { ...ok, as: [{}] }];
  assert.deepEqual(rowsOf({ leaves: [...bad, ok] }), [row]);
  assert.deepEqual(rowsOf({ leaves: 'x', symbols: [{ name: 'a', kind: 'const', line: 1 }] }), [['a', 'const', 1, 0, '']]);

  const r = makeProject(FILES, { arch: ARCH });
  try {
    run('scan.mjs', r);
    const file = path.join(r, 'floorplan', '.cache', 'scan.json'), scan = readJson(file);
    Object.assign(scan.files.find((f) => f.path === 'web/till.ts'), { leaves: bad, outside: '<b>' });
    Object.assign(scan.leaves, { skipped: [null, { path: 'web/round.ts', reason: '<b>' }, { path: 'web/page.ts', reason: 'constructor' }], partial: 'x' });
    writeJson(file, scan);
    run('build.mjs', r, '--no-claude-md');
    const g = readGraph(r);
    assert.deepEqual([g.meta.leaves.skipped, g.meta.leaves.partial, g.meta.leaves.outside], [[], [], 1]);
    assert.deepEqual(names(g, 'web/till.ts'), ['pack', 'round'], 'only the lists of names it exports, which are not leaves');
  } finally { cleanup(r); }
});

test('the LEAVES line and --json: the count, the tests, and the code outside, without the tests’ own', () => {
  assert.match(out, /^LEAVES  14 declarations in 5 files, 2 test blocks among them · 4 lines of code outside declarations and imports, tests not counted$/m);
  const r = JSON.parse(run('build.mjs', shop, '--no-claude-md', '--check', '--json')).leaves;
  assert.deepEqual(r, { version: r.version, files: 5, count: 14, tests: 2, exported: 8, outside: 4, skipped: [], partial: [], outsideFiles: [{ path: 'web/till.ts', lines: 3 }, { path: 'web/page.ts', lines: 1 }] });
  const { outsideFiles, ...meta } = r;
  assert.deepEqual(graph.meta.leaves, meta);
  // refresh.mjs passes the lines on
  assert.match(run('refresh.mjs', shop, '--no-claude-md'), /^LEAVES  14 declarations/m);
  assert.deepEqual(leafReport('TESTS  1\nLEAVES  2\n  ! a\nDESCRIPTIONS  x\n  y'), ['LEAVES  2', '  ! a']);
  assert.deepEqual(leafReport('TESTS  1'), []);
});

test('files the parser gave up on, or did not fully know, are named; the first keep their exports', () => {
  const r = makeProject({ 'web/deep.ts': `export const deep = ${'['.repeat(5000)}${']'.repeat(5000)};\n`, 'web/odd.ts': 'export function fine() {}\nexport const = ;\n' }, { arch: ARCH });
  try {
    const text = scanAndBuild(r), g = readGraph(r);
    assert.match(text, /^  ! no declarations read in 1 file, so only the exports show: web\/deep\.ts \(left out as a precaution: over 1,000 brackets open at once, also counting those in strings, comments and regular expressions\)$/m);
    assert.match(text, /^  ! 1 file with syntax the parser doesn't know, so a declaration may be missing: web\/odd\.ts$/m);
    assert.deepEqual(fileOf(g, 'web/deep.ts').s, [['deep', 'const', 1, 0, '']]);
    assert.deepEqual([g.meta.leaves.skipped, g.meta.leaves.partial], [[{ path: 'web/deep.ts', reason: 'too-deep' }], ['web/odd.ts']]);
  } finally { cleanup(r); }
});

test('a scan made before architecture.json has no leaves, and the build reads them itself', () => {
  const r = makeProject(FILES);
  try {
    run('scan.mjs', r);
    const scanFile = path.join(r, 'floorplan', '.cache', 'scan.json'), before = fs.readFileSync(scanFile, 'utf8');
    assert.ok(!('leaves' in JSON.parse(before)));
    writeJson(path.join(r, 'floorplan', 'architecture.json'), ARCH);
    assert.match(run('build.mjs', r, '--no-claude-md'), /^LEAVES  14 declarations in 5 files/m);
    assert.deepEqual(readGraph(r).files.map((f) => f.s), graph.files.map((f) => f.s));
    assert.equal(fs.readFileSync(scanFile, 'utf8'), before, 'the scan is left as it was');
    // leaves of another version of the reader are read again too
    const scan = JSON.parse(before);
    scan.leaves = { version: 0, files: 1, count: 1, tests: 0, skipped: [], partial: [] };
    for (const f of scan.files) if (/\.ts$/.test(f.path)) Object.assign(f, { leaves: [{ name: 'stale', kind: 'const', line: 1, end: 1, exported: true, sig: '0'.repeat(12) }], outside: 99 });
    writeJson(scanFile, scan);
    assert.match(run('build.mjs', r, '--no-claude-md'), /^LEAVES  14 declarations in 5 files.* · 4 lines of code outside/m);
    assert.deepEqual(readGraph(r).files.map((f) => f.s), graph.files.map((f) => f.s));
  } finally { cleanup(r); }
});

test('a blueprint with lanes has no leaves: its files do not exist', () => {
  const r = makeProject({}, { arch: ARCH });
  try {
    writeJson(path.join(r, 'floorplan', 'plan.json'), { files: [{ path: 'web/page.ts', name: 'Page', description: 'The page.' }, { path: 'server/main.ts', name: 'Server', description: 'Answers.' }], endpoints: [] });
    run('plan.mjs', r);
    assert.doesNotMatch(run('build.mjs', r, '--no-claude-md'), /LEAVES/);
    const g = readGraph(r);
    assert.ok(g.meta.blueprint && !('leaves' in g.meta) && g.files.every((f) => !('s' in f)));
  } finally { cleanup(r); }
});

test('sym: refs: the first of a name, a name with a "#", and the name importers use; the page agrees', () => {
  const steps = Object.fromEntries(graph.flows[0].steps.map((s) => [s.note, s.ref])), id = (n) => idOf(graph, 'web/till.ts', n);
  assert.deepEqual(steps, { total: id('total'), 'Till.#count': id('Till.#count'), pack: id('wrap'), wrap: id('wrap'), open: id('open') });
  const files = new Map(graph.files.map((f) => [f.p, f]));
  for (const s of FLOWS.flows[0].steps) assert.equal(Leaf.ref(s.ref, files), steps[s.note] ?? null, s.ref);
  const odd = new Map([['a#b.js', { p: 'a#b.js', s: [['x', 'function', 1, 0, '']] }]]);
  assert.equal(Leaf.ref('sym:a#b.js#x', odd), 's:a#b.js#0', 'a path with a "#", as before');
  assert.equal(Leaf.ref('sym:a#b.js', odd), null);
});

// ---------- the other readers ----------
test('exportsIn: Screens and the worksheets still see exports only, under the names importers use', () => {
  const rows = fileOf(graph, 'web/till.ts').s;
  assert.deepEqual(exportsIn(rows), [
    ['total', 'function', 7, 0, 'Adds it up.'], ['Till', 'class', 12, 0, ''], ['pack', 'function', 18, 0, ''], ['open', 'function', 21, 1, ''], ['round', 'export', 20, 0, ''],
  ]);
  const old = [['a', 'const', 1, 0, '']];
  assert.equal(exportsIn(old), old, 'rows that are no leaves come back as they are');
  assert.deepEqual(exportsIn(undefined), []);
  const sheets = (root) => { run('describe.mjs', root); const dir = path.join(root, 'floorplan', '.cache', 'worksheets'); return fs.readdirSync(dir, { recursive: true }).filter((n) => n.endsWith('.md')).map((n) => fs.readFileSync(path.join(dir, n), 'utf8')).join('\n'); };
  const defines = (text) => [...text.matchAll(/^defines: (.*)$/gm)].map((m) => m[1]).sort();
  assert.ok(defines(sheets(shop)).includes('total() (Adds it up.); Till; pack(); open(); round'));
  assert.ok(!defines(sheets(shop)).some((d) => /basket|ask|LIMIT/.test(d)));
});

test('a refresh notes changed exports, not declarations that were never exported', () => {
  const r = makeProject(FILES, { arch: ARCH });
  try {
    scanAndBuild(r);
    const store = path.join(r, 'floorplan', 'descriptions', 'web.json');
    writeJson(store, { files: { 'web/till.ts': { name: 'Till', description: 'The till.' } } });
    run('build.mjs', r, '--no-claude-md');
    fs.writeFileSync(path.join(r, 'web/till.ts'), `${TILL.replace('export { wrap as pack };\n', '')}export const late = 1;\n`);
    run('refresh.mjs', r, '--no-claude-md');
    assert.equal(readJson(store).files['web/till.ts'].review, 'new exports: late; removed exports: pack');
  } finally { cleanup(r); }
});

test('a refresh says nothing of exports when only one of the two maps has the declarations of a file', () => {
  // the regexes miss `price` and `tax`, so next to them the declarations always look as if there had been more
  const SRC = 'export const { price, tax } = shop;\nexport function sell() {}\n', deep = `const deep = ${'['.repeat(1500)}${']'.repeat(1500)};\n`;
  const r = makeProject({ ...FILES, 'web/sale.ts': SRC }, { arch: ARCH });
  try {
    scanAndBuild(r);
    const store = path.join(r, 'floorplan', 'descriptions', 'web.json');
    writeJson(store, { files: { 'web/sale.ts': { name: 'Sale', description: 'The sale.' } } });
    run('build.mjs', r, '--no-claude-md');
    const review = (src) => { fs.writeFileSync(path.join(r, 'web/sale.ts'), src); run('refresh.mjs', r, '--no-claude-md'); return readJson(store).files['web/sale.ts'].review; };
    assert.equal(review(`${SRC}export function late() {}\n${deep}`), 'its exports could not be compared with the last map');
    assert.equal(review(`${SRC}export function gone() {}\n`), 'new exports: gone; removed exports: late', 'the regexes on both sides');
    assert.equal(review(SRC), 'removed exports: gone');
  } finally { cleanup(r); }
  const f = { symbols: [{ name: 'b', kind: 'const', line: 1 }], leaves: [{ name: 'b', kind: 'const', line: 1, end: 1, exported: true, sig: '0'.repeat(12) }] };
  const was = [['a', 'const', 1, 0, '', 1, 1, '0'.repeat(12)]];
  assert.equal(exportChange(was, LEAVES_VERSION - 1, f), null, 'another version of the leaves');
  assert.deepEqual(exportChange(was, LEAVES_VERSION, f), { added: ['b'], removed: ['a'] });
  assert.deepEqual(exportChange(undefined, LEAVES_VERSION, f), { added: ['b'], removed: [] });
});

test('query.mjs: find and show give the kind, the lines and whether it is exported', () => {
  const found = query(shop, 'find', 'sell');
  assert.deepEqual(found.map(({ id, type, name, path: p, lines, exported }) => ({ id, type, name, p, lines, exported })), [
    { id: idOf(graph, 'web/till.ts', 'Till.sell'), type: 'method', name: 'Till.sell', p: 'web/till.ts:14', lines: [14, 16], exported: true },
  ]);
  const file = query(shop, 'show', 'web/till.ts');
  assert.ok(!('exports' in file));
  assert.equal(Object.keys(file).at(-1), 'declarations');
  assert.deepEqual(file.declarations.map((d) => d.name), names(graph, 'web/till.ts'));
  assert.deepEqual(file.declarations[1], { id: 's:web/till.ts#1', name: 'ask', kind: 'function', lines: [3, 5], exported: false });
  // who imports it: by the name importers use, and never for a declaration that is not exported
  const users = (n) => query(shop, 'show', idOf(graph, 'web/till.ts', n)).importedBy.map((x) => x.id);
  for (const n of ['total', 'Till', 'wrap', 'open', 'round']) assert.deepEqual(users(n), ['f:web/page.ts'], n);
  for (const n of ['LIMIT', 'ask', 'Till.sell']) assert.deepEqual(users(n), [], n);
  // a test's title is a sentence, so it turns up only when symbols are asked for
  assert.deepEqual(query(shop, 'find', 'empty basket'), []);
  assert.deepEqual(query(shop, 'find', 'empty basket', '--kind', 'symbol').map((x) => x.type), ['test', 'test']);
  // a file without leaves, and a map without lanes, as before
  assert.deepEqual(query(shop, 'show', 'server/main.js').exports, query(plain, 'show', 'server/main.js').exports);
  assert.ok(!('declarations' in query(shop, 'show', 'server/main.js')));
  const old = query(plain, 'show', 'web/till.ts');
  assert.ok(!('declarations' in old) && old.exports.length === plainGraph.files.find((f) => f.p === 'web/till.ts').s.length);
  assert.deepEqual(Object.keys(query(plain, 'find', 'total')[0]), ['id', 'type', 'name', 'description', 'path']);
});

// ---------- the page ----------
test('leaves-ext.js is a plain script with one name of its own, carried by the page and query.mjs', () => {
  const context = {};
  vm.runInNewContext(EXT_SRC, context);
  assert.deepEqual(Object.keys(context), ['floorplanLeaves']);
  assert.deepEqual(EXT_SRC.split('\n').filter((line) => /^\S/.test(line) && !/^(\/\/|function floorplanLeaves\(|\}$)/.test(line)), []);
  assert.doesNotMatch(EXT_SRC, /^import /m); // serve.mjs drops such lines
  for (const file of ['index.html', 'query.mjs']) assert.equal(fs.readFileSync(path.join(shop, 'floorplan', file), 'utf8').split('function floorplanLeaves(').length, 2, file);
});

/** A built page's own model, boards, layout and side panel, run in Node with only the browser stood in for. */
function openPage(root, technical = true, { file = path.join(root, 'floorplan', 'index.html'), G = readGraph(root) } = {}) {
  const html = fs.readFileSync(file, 'utf8');
  const scripts = scriptBlocks(html).map((b) => b.body);
  for (const s of scripts) assert.doesNotThrow(() => new vm.Script(s));
  const cut = (from, to) => { const a = html.indexOf(from), b = html.indexOf(to, a + 1); assert.ok(a >= 0 && b > a, `the page has "${from}"`); return html.slice(a, b); };
  const code = [
    cut('const h = (s) =>', '// ---------- when the browser says no'), cut('// ======================= model =======================', '// ======================= render ======================='),
    cut('const rowFor = (item', 'function renderPanel() {'), cut('function connections(item) {', 'function edgePanel(e) {'), cut('const stableRef = (id)', 'const toStored = '),
  ].join('\n');
  const engine = new ELK();
  const browser = {
    G, KINDS: [...new Set(G.links.map((l) => l.k))], KIND_LABEL: {}, METHODS: { GET: 1 }, PLAN: false, technical: () => technical, store: { get: (key, fallback) => fallback, set() {} },
    document: { body: { classList: { toggle() {} } }, createElement: () => ({ getContext: () => ({ measureText: (s) => ({ width: String(s).length * 7 }) }) }) },
    dirname: (p) => path.posix.dirname(p), plural: (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`, fmt: String, clamp: (v, a, b) => Math.max(a, Math.min(b, v)),
    symIcon: () => 'function', icon: () => '', iconI: () => '', editorUrl: () => null, elk: engine,
  };
  const keys = Object.keys(browser), queryCode = scripts.find((s) => s.includes('function createGraphQuery('));
  return new Function(...keys, `${queryCode}\nreturn (function () { 'use strict';\n${code}\nconst Q = createGraphQuery(G);\nreturn { buildView, layout, state, enclosingSymbol, itemPanel, cardHTML, stableRef, liveRef, files }; })();`)(...keys.map((k) => browser[k]));
}
async function board(page, container) {
  page.state.container = container;
  const view = page.buildView(container);
  await page.layout(view);
  return view;
}
const ends = (view) => view.edges.map((e) => `${e.a} > ${e.b} ${e.k}`).sort();

test('a file’s board: an import points at the exported declaration it names, a request leaves the one around its line', async () => {
  const page = openPage(shop), id = (n, nth) => idOf(graph, 'web/till.ts', n, nth), view = await board(page, 'f:web/till.ts');
  assert.deepEqual(view.visible, ['m:web/till.ts', ...names(graph, 'web/till.ts').map((_, i) => `s:web/till.ts#${i}`)]);
  assert.deepEqual(ends(view).filter((e) => e.endsWith('import') && e.startsWith('x:in')), ['open', 'total', 'Till', 'wrap', 'round'].map((n) => `x:in:f:web/page.ts > ${id(n)} import`).sort());
  assert.ok(ends(view).some((e) => e.startsWith(`${id('Till.sell')} > x:out:`) && e.endsWith('http')), ends(view).join('\n'));
  const f = page.files.get('web/till.ts');
  assert.deepEqual([4, 9, 12, 13, 15, 22, 1].map((line) => page.enclosingSymbol(f, line)), [id('ask'), id('total', 2), id('Till'), id('Till.#count'), id('Till.sell'), null, null]);
});

test('on a copy to share, where no row has a signature, a request still leaves the declaration around its line', async () => {
  const copy = path.join(shop, 'copy.html');
  execFileSync(process.execPath, [path.join(shop, 'floorplan', 'serve.mjs'), '--export', copy], { cwd: shop });
  const block = scriptBlocks(fs.readFileSync(copy, 'utf8')).find((b) => b.body.startsWith('window.FLOORPLAN = '));
  const G = JSON.parse(block.body.slice('window.FLOORPLAN = '.length, -1)), page = openPage(shop, true, { file: copy, G }), id = (n, nth) => idOf(graph, 'web/till.ts', n, nth);
  assert.ok(G.files.every((f) => (f.s || []).every((s) => !s[7])));
  const view = await board(page, 'f:web/till.ts');
  assert.ok(ends(view).some((e) => e.startsWith(`${id('Till.sell')} > x:out:`) && e.endsWith('http')), ends(view).join('\n'));
  // and line 20, `export { round };`, is in no declaration, here and on the map itself
  for (const f of [page.files.get('web/till.ts'), openPage(shop).files.get('web/till.ts')]) assert.deepEqual([4, 9, 15, 20].map((line) => Leaf.around(f, line)), [1, 4, 7, -1]);
});

test('with technical detail off, a board draws no line to a card that is not on it', async () => {
  // an endpoint makes the file open in this mode, and its request comes from a function that is not on the board
  const files = { ...FILES, 'server/relay.ts': "import express from 'express';\nexport function relay() { return fetch('/api/menu'); }\nconst app = express();\napp.get('/api/relay', (req, res) => { res.json([]); });\n" };
  for (const arch of [ARCH, PLAIN]) {
    const r = makeProject(files, { arch });
    try {
      scanAndBuild(r);
      const view = await board(openPage(r, false), 'f:server/relay.ts');
      assert.equal(view.visible.length, 2);
      assert.ok(ends(view).some((e) => e.startsWith('m:server/relay.ts > ') && e.endsWith('http')), ends(view).join('\n'));
    } finally { cleanup(r); }
  }
});

test('an answer’s board names the card an import means', async () => {
  const page = openPage(shop), id = (n) => idOf(graph, 'web/till.ts', n);
  page.state.answer = { items: ['f:web/page.ts', id('ask'), id('wrap'), id('Till.sell')].map((x) => ({ id: x, note: '' })) };
  const view = await board(page, 'q:answer');
  assert.deepEqual(ends(view).filter((e) => e.endsWith('import')), [`f:web/page.ts > ${id('wrap')} import`]);
});

test('the side panel lists every declaration and marks the exports; a map without lanes lists its exports', () => {
  const panel = openPage(shop).itemPanel('f:web/till.ts');
  assert.match(panel, /<h3>Declarations <span class="c">11<\/span>/);
  assert.match(panel, /<b>11<\/b><span>declarations<\/span>/);
  assert.match(panel, />ask<\/div><\/span><span class="rc">function · L3–5<\/span>/);
  assert.match(panel, />Till\.sell<\/div><\/span><span class="rc">method · L14–16 · exported<\/span>/);
  const old = openPage(plain).itemPanel('f:web/till.ts');
  assert.match(old, /<h3>Exports <span/);
  assert.match(old, /<span class="rc">class · L12<\/span>/);
  assert.doesNotMatch(old, /declarations|exported</);
  const page = openPage(shop), users = (n) => /<h3>Imported by/.test(page.itemPanel(idOf(graph, 'web/till.ts', n)));
  assert.deepEqual(['wrap', 'open', 'ask', 'Till.sell'].map(users), [true, true, false, false]);
  for (const n of ['total', 'Till.#count', 'wrap']) assert.equal(page.liveRef(page.stableRef(idOf(graph, 'web/till.ts', n))), idOf(graph, 'web/till.ts', n));
});

// ---------- names are free text ----------
test('a test title with markup, a reordering character or a secret is data: masked in the map, escaped on the page', () => {
  const titles = names(graph, 'web/till.test.ts');
  assert.deepEqual(titles, ['sample', `empty basket > costs ${MARKUP}${RLO} nothing`, 'empty basket > takes «hidden» as a key']);
  for (const file of ['graph.json', 'index.html']) assert.ok(!fs.readFileSync(path.join(shop, 'floorplan', file), 'utf8').includes(KEY), file);
  assert.ok(!out.includes(KEY));
  assert.match(out, /secret-looking text in web\/till\.test\.ts \(declaration on line 6\)/);
  const page = openPage(shop);
  for (const html of [page.itemPanel('f:web/till.test.ts'), page.itemPanel('s:web/till.test.ts#1'), page.cardHTML('s:web/till.test.ts#1')]) {
    assert.ok(!html.includes('<img') && !html.includes(RLO), html);
    assert.ok(html.includes('costs &lt;img src=x onerror=alert(1)&gt;[U+202E] nothing'), html);
  }
  // the data block ends where it should, with the title in it
  const block = scriptBlocks(fs.readFileSync(path.join(shop, 'floorplan', 'index.html'), 'utf8')).find((b) => b.body.startsWith('window.FLOORPLAN = '));
  assert.deepEqual(JSON.parse(block.body.slice('window.FLOORPLAN = '.length, -1)), readGraph(shop));
});

// ---------- what importers see change ----------
test('interfaceDiff: names and signatures, over every overload, by the names importers use', async () => {
  const { loadGrammars, readLeaves } = await lib('leaves.mjs');
  const { extract } = await lib('extract.mjs');
  await loadGrammars(['typescript']);
  const file = (src) => { const { symbols } = extract(src, 'typescript', 'a.ts'); return { s: rowsOf({ symbols, leaves: readLeaves(src, 'typescript').leaves }), names: symbols.map((s) => (s.default ? 'default' : s.name)) }; };
  const diff = (a, b, unsure = false) => interfaceDiff(file(a), file(b), unsure);
  const SELL = 'export function sell(n: number) { return n; }', changed = (...n) => ({ added: [], removed: [], changed: n });
  assert.equal(diff(SELL, SELL.replace('return n', 'return n + 1')), null, 'a body');
  assert.deepEqual(diff(SELL, SELL.replace('number', 'string')), changed('sell'));
  assert.equal(diff(SELL.slice(7), SELL.slice(7).replace('number', 'string')), null, 'not exported');
  assert.deepEqual(diff(SELL, SELL.replace('sell', 'give')), { added: ['give'], removed: ['sell'] });
  // the second overload only
  const OVER = 'export function f(a: number): void;\nexport function f(a: string): void;\nexport function f(a: any) {}';
  assert.deepEqual(diff(OVER, OVER.replace('string', 'boolean')), changed('f'));
  assert.deepEqual(diff(OVER, OVER.replace('export function f(a: string): void;\n', '')), changed('f'));
  // a method of a class, also of a default one whose own name changes
  const CLS = 'export default class Till { sell(n: number) {} }';
  assert.deepEqual(diff(CLS, CLS.replace('number', 'string')), changed('default.sell'));
  assert.equal(diff(CLS, CLS.replace('Till', 'Shelf')), null, 'importers name a default export themselves');
  assert.equal(diff('function a() {}\nexport { a as x };', 'function b() {}\nexport { b as x };'), null);
  // a name passed on from another file: gone is gone, declared here now is no change of signature
  const PASS = "import { a } from './a';\nexport { a };";
  assert.deepEqual(diff(`${PASS}\nexport const b = 1;`, 'export const b = 1;'), { added: [], removed: ['a'] });
  assert.equal(diff(PASS, 'export function a() {}'), null);
  // where the parser had a gap, only the names the regexes found count
  assert.equal(diff(SELL, SELL.replace('number', 'string'), true), null);
  assert.deepEqual(diff(SELL, `${SELL}\nexport const b = 1;`, true), { added: ['b'], removed: [] });
  // one side has no leaves at all: the file had no declaration, or its map has no lanes
  const PATTERN = 'export const { a } = b;\nexport function c() {}', flat = { s: [['c', 'function', 2, 0, '']], names: ['c'] };
  assert.equal(interfaceDiff(flat, file(PATTERN), false), null);
  assert.equal(interfaceDiff({ names: ['c'] }, file(PATTERN), false), null);
  assert.equal(interfaceDiff({ s: file(SELL).s }, { s: [['other', 'function', 1, 0, '']] }, false), null, 'and without those names nothing is said');
});
