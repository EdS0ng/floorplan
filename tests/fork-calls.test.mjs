// fp2 4.4 (fork): call links from a SCIP index. calls.mjs has scip-typescript read a TypeScript project, and the map
// shows which declaration refers to which. The tests here never run the real indexer: tests/fixtures/toy-shop.scip is
// what it made of tests/fixtures/toy-shop, and fixtures/fake-cli/fake-scip-typescript.mjs hands that out in its place.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { execFileSync, spawnSync } from 'node:child_process';
import { REPO, SKILL, lib, makeProject, run, scanAndBuild, readJson, writeJson, readGraph, cleanup } from './helpers.mjs';

const { readIndex, ScipError, LIMITS } = await lib('scip.mjs');
const { mapCalls, nameInFile } = await lib('graph-calls.mjs');
const { loadGrammars, readLeaves } = await lib('leaves.mjs');
const { scriptBlocks } = await import(new URL('../skills/floorplan/assets/page-safety.mjs', import.meta.url));
const ELK = createRequire(import.meta.url)(path.join(SKILL, 'assets', 'vendor', 'elk.bundled.js'));
const FIXTURES = path.join(REPO, 'tests', 'fixtures');
const SCIP = path.join(FIXTURES, 'toy-shop.scip'), INDEX = fs.readFileSync(SCIP);
const EXT_SRC = fs.readFileSync(path.join(SKILL, 'assets', 'calls-ext.js'), 'utf8');
const WIN = process.platform === 'win32';

// ---------- a SCIP index by hand ----------
const varint = (n) => { const out = []; do { const b = n % 128; n = Math.floor(n / 128); out.push(n ? b | 0x80 : b); } while (n); return Buffer.from(out); };
const num = (field, n) => Buffer.concat([varint(field * 8), varint(n)]);
const bytes = (field, value) => { const b = Buffer.isBuffer(value) ? value : Buffer.from(value); return Buffer.concat([varint(field * 8 + 2), varint(b.length), b]); };
const all = (...parts) => Buffer.concat(parts);
const META = bytes(1, bytes(2, all(bytes(1, 'toy-indexer'), bytes(2, '9.9'))));
const plainRange = (...n) => bytes(1, all(...n.map(varint)));
const occurrence = (symbol, range, roles = 0) => bytes(2, all(range, bytes(2, symbol), ...(roles ? [num(3, roles)] : [])));
const documentOf = (p, ...occurrences) => bytes(2, all(bytes(1, p), ...occurrences));
const SYMBOL = 'scip-typescript npm toy 1.0.0 src/`a.ts`/run().';

test('the reader: the tool, the files, and each occurrence with its place and whether it defines', () => {
  const index = readIndex(all(META, documentOf('src/a.ts', occurrence(SYMBOL, plainRange(1, 2, 5), 1), occurrence(SYMBOL, plainRange(3, 300, 4, 1), 8), occurrence('local 7', plainRange(1, 2, 5)))));
  assert.deepEqual(index, { tool: 'toy-indexer', version: '9.9', documents: [{ path: 'src/a.ts', occurrences: [
    { symbol: SYMBOL, definition: true, range: [1, 2, 1, 5] },
    { symbol: SYMBOL, definition: false, range: [3, 300, 4, 1] },
  ] }] });
  const real = readIndex(INDEX);
  assert.deepEqual([real.tool, real.version, real.documents.length], ['scip-typescript', '0.6.2', 10]);
  assert.ok(real.documents.every((d) => d.occurrences.length && d.occurrences.every((o) => !o.symbol.startsWith('local '))));
});

test('the reader: both ways to write a range, and the typed one wins', () => {
  const read = (range) => readIndex(all(META, documentOf('a.ts', occurrence(SYMBOL, range)))).documents[0].occurrences[0]?.range;
  assert.deepEqual(read(bytes(8, all(num(1, 4), num(2, 5), num(3, 9)))), [4, 5, 4, 9]);
  assert.deepEqual(read(bytes(9, all(num(1, 4), num(2, 5), num(3, 6), num(4, 1)))), [4, 5, 6, 1]);
  assert.deepEqual(read(bytes(8, num(3, 9))), [0, 0, 0, 9], 'a zero is left out');
  assert.deepEqual(read(all(bytes(8, all(num(1, 4), num(3, 9))), plainRange(7, 7, 8))), [4, 0, 4, 9]);
  assert.deepEqual(read(all(plainRange(7, 7, 8), bytes(8, all(num(1, 4), num(3, 9))))), [4, 0, 4, 9]);
  assert.deepEqual(read(all(num(1, 7), num(1, 6), num(1, 8))), [7, 6, 7, 8], 'numbers that are not packed');
  assert.equal(read(Buffer.alloc(0)), undefined, 'no place, no occurrence');
});

test('the reader: an index cut off anywhere is an error or a shorter index, never a crash or a hang', () => {
  let failed = 0;
  const started = performance.now();
  for (let n = 0; n < INDEX.length; n += n < 2000 ? 1 : 37) {
    try { assert.ok(readIndex(INDEX.subarray(0, n)).documents.length <= 10); } catch (e) { assert.ok(e instanceof ScipError, `${n}: ${e.stack}`); failed++; }
  }
  assert.ok(failed > 2000);
  assert.ok(performance.now() - started < 30000);
});

test('the reader: bytes that lie are refused', () => {
  const inDoc = (part) => all(META, documentOf('a.ts', part));
  const cases = {
    'nothing': Buffer.alloc(0),
    'no metadata': documentOf('a.ts'),
    'text': Buffer.from('{"documents":[]}'),
    'a length far past the end': all(META, varint(2 * 8 + 2), varint(2 ** 40)),
    'a number without an end': all(META, Buffer.alloc(40, 0xff)),
    'field 0': all(META, Buffer.from([0x02, 0x00])),
    'a group, which has no length': all(META, Buffer.from([0x13])),
    'a document that is a number': all(META, num(2, 5)),
    'five numbers in a range': inDoc(occurrence(SYMBOL, plainRange(1, 2, 3, 4, 5))),
    'two numbers in a range': inDoc(occurrence(SYMBOL, plainRange(1, 2))),
    'a range that ends before it starts': inDoc(occurrence(SYMBOL, plainRange(5, 1, 4, 1))),
    'a huge line': inDoc(occurrence(SYMBOL, plainRange(2 ** 40, 1, 4))),
    'a negative line': inDoc(occurrence(SYMBOL, bytes(1, all(Buffer.from([...Array(9).fill(0xff), 1]), varint(1), varint(2))))),
    'a range cut inside a number': inDoc(occurrence(SYMBOL, bytes(1, Buffer.from([1, 2, 0x83])))),
  };
  for (const [what, b] of Object.entries(cases)) assert.throws(() => readIndex(b), ScipError, what);
  // a random byte changed: any outcome but a crash of another kind
  let seed = 11;
  const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (let i = 0; i < 400; i++) {
    const b = Buffer.from(INDEX);
    for (let k = 0; k < 3; k++) b[random(b.length)] = random(256);
    try { readIndex(b); } catch (e) { assert.ok(e instanceof ScipError, e.stack); }
  }
  const long = readIndex(inDoc(occurrence('x'.repeat(LIMITS.symbol + 1), plainRange(1, 2, 3))));
  assert.deepEqual(long.documents[0].occurrences, [], 'a symbol that is too long is left out');
});

// ---------- from the index to links ----------
test('what a symbol is called in its file, as a leaf is', () => {
  const name = (descriptors, file = 'src/a.ts', head = 'scip-typescript npm toy 1.0.0 ') => nameInFile(head + descriptors, file);
  assert.equal(name('src/`a.ts`/run().'), 'run');
  assert.equal(name('src/`a.ts`/Cart#total().'), 'Cart.total');
  assert.equal(name('src/`a.ts`/Cart#`<constructor>`().'), 'Cart.constructor');
  assert.equal(name('src/`a.ts`/Cart#`<get>size`().'), 'Cart.size');
  assert.equal(name('src/`a.ts`/run(+1).'), 'run');
  assert.equal(name('src/`a.ts`/', 'src/a.ts'), null, 'the file');
  assert.equal(name('src/`a.ts`/run().(first)'), null, 'a parameter');
  assert.equal(name('src/`a.ts`/key0:'), null, 'a key of an object');
  assert.equal(name('src/`b.ts`/run().'), null, 'another file');
  assert.equal(name('src/`a.ts`/run().', 'src/a.ts', 'scip-typescript npm two  words 1.0.0 '), 'run', 'a space in the package');
  for (const odd of ['', 'x', 'a b c d', '`'.repeat(50)]) assert.equal(nameInFile(odd, 'a.ts'), null);
});

const TOY = Object.fromEntries(fs.readdirSync(path.join(FIXTURES, 'toy-shop'), { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
  .map((e) => path.join(e.parentPath ?? e.path, e.name)).map((p) => [path.relative(path.join(FIXTURES, 'toy-shop'), p).replace(/\\/g, '/'), fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n')]));
await loadGrammars(['typescript', 'tsx']);
const leavesOf = (sources) => new Map(Object.entries(sources).filter(([p]) => /\.tsx?$/.test(p)).map(([p, src]) => [p, { leaves: readLeaves(src, p.endsWith('x') ? 'tsx' : 'typescript').leaves }]));
const said = (links, files) => links.map(([a, i, b, j, n]) => `${a} ${files.get(a).leaves[i].name} > ${b} ${files.get(b).leaves[j].name}${n > 1 ? ` ×${n}` : ''}`);

const LINKS = `src/cart.ts Cart.onChange > src/cart.ts Cart.total
src/cart.ts Cart.constructor > src/cart.ts Cart
src/cart.ts Cart.constructor > src/cart.ts Cart.add
src/cart.ts Cart.add > src/cart.ts Cart.onChange
src/cart.ts Cart.total > src/money.ts withTax
src/cart.ts Cart.total > src/money.ts zero
src/cart.ts Cart.label > src/cart.ts Cart.total
src/cart.ts Cart.label > src/money.ts format ×2
src/cart.ts Cart.label > src/money.ts parse
src/cart.ts open > src/cart.ts Cart
src/cart.ts open > src/cart.ts Cart.constructor
src/cart.ts Bag > src/cart.ts Cart
src/cart.ts Bag.total > src/cart.ts Cart.size
src/cart.ts Bag.total > src/cart.ts Cart.total
src/cart.ts makeBag > src/cart.ts Bag
src/cart.ts handlers > src/cart.ts Cart
src/cart.ts handlers > src/cart.ts Cart.add
src/cart.ts handlers > src/cart.ts open
src/cart.ts callbacks > src/cart.ts open
src/cart.ts callbacks > src/money.ts format
src/greet.ts greet > src/tiny.ts pong
src/money.ts withTax > src/money.ts round
src/money.ts format > src/money.ts round
src/tiny.ts ping > src/tiny.ts pong ×2
src/tiny.ts default > src/tiny.ts pong
src/view.tsx Price > src/money.ts format
src/view.tsx CartView > src/cart.ts Cart
src/view.tsx CartView > src/cart.ts Cart.total
src/view.tsx CartView > src/view.tsx Price
src/view.tsx demo > src/cart.ts open
src/view.tsx demo > src/view.tsx CartView
src/walk.ts describeCart > src/cart.ts Cart
src/walk.ts describeCart > src/cart.ts Cart.label
tests/cart.spec.ts Cart > adds tax > src/cart.ts Cart.total
tests/cart.spec.ts Cart > adds tax > src/money.ts withTax
tests/cart.spec.ts Cart > adds tax > tests/harness.d.ts it
tests/cart.spec.ts Cart > walks items > src/walk.ts walk
tests/cart.spec.ts Cart > walks items > tests/cart.spec.ts sample
tests/cart.spec.ts Cart > walks items > tests/harness.d.ts it`.split('\n');

test('the links of the toy shop: every one that is in the code, and no other', () => {
  const files = leavesOf(TOY), { links, seen } = mapCalls(readIndex(INDEX), files, () => '.');
  // among them: an alias, a namespace import, a function passed on, JSX, a getter, super, overloads (the one with the
  // body), and two functions on one line. Not among them: walk's use of itself, types, enums, and greet's `cart.size`
  assert.deepEqual(said(links, files), LINKS);
  assert.ok(!seen.has('scripts/release.ts') && seen.size === 10);
  const parse = links.find(([, , b, j]) => b === 'src/money.ts' && files.get(b).leaves[j].name === 'parse');
  assert.match(TOY['src/money.ts'].split('\n')[files.get('src/money.ts').leaves[parse[3]].line - 1], /string \| number/);
});

test('a file that two projects index is counted once, and a file that is not on the map has no links', () => {
  const files = leavesOf(TOY), index = readIndex(INDEX), once = mapCalls(index, files, () => '.').links;
  assert.deepEqual(mapCalls({ ...index, documents: [...index.documents, ...index.documents] }, files, () => '.').links, once);
  assert.deepEqual(mapCalls({ ...index, documents: index.documents.map((d) => ({ ...d, path: d.path.replace(/\//g, '\\') })) }, files, () => '.').links, once, 'Windows paths');
  files.delete('src/money.ts');
  const rest = mapCalls(index, files, () => '.').links;
  assert.deepEqual(said(rest, files), LINKS.filter((l) => !l.includes('src/money.ts')));
  assert.deepEqual(mapCalls({ documents: [{ path: '../../etc/passwd', occurrences: [] }, { path: '__proto__', occurrences: [] }] }, files, () => '.').links, []);
});

test('a symbol of a package without a name stays in its project, and one that two files define links to neither', () => {
  const src = 'export function run() {}\n', user = 'import { run } from "./a";\nexport const go = () => run();\n';
  const files = leavesOf({ 'one/a.ts': src, 'two/a.ts': src, 'one/b.ts': user, 'three/b.ts': user });
  const link = (symbol, projectOf) => {
    const at = (p, line, col, definition) => ({ path: p, occurrences: [{ symbol, definition, range: [line, col, line, col + 3] }] });
    return said(mapCalls({ documents: [at('one/a.ts', 0, 16, true), at('two/a.ts', 0, 16, true), at('one/b.ts', 1, 24, false), at('three/b.ts', 1, 24, false)] }, files, projectOf).links, files);
  };
  const byFolder = (p) => p.split('/')[0];
  assert.deepEqual(link('scip-typescript npm . . `a.ts`/run().', byFolder), ['one/b.ts go > one/a.ts run']);
  assert.deepEqual(link('scip-typescript npm toy 1.0.0 `a.ts`/run().', byFolder), ['one/b.ts go > one/a.ts run']);
  assert.deepEqual(link('scip-typescript npm toy 1.0.0 `a.ts`/run().', () => '.'), []);
  files.delete('two/a.ts');
  assert.deepEqual(link('scip-typescript npm toy 1.0.0 `a.ts`/run().', byFolder), ['one/b.ts go > one/a.ts run', 'three/b.ts go > one/a.ts run'], 'a named package can be used from another project');
  assert.deepEqual(link('scip-typescript npm . . `a.ts`/run().', byFolder), ['one/b.ts go > one/a.ts run']);
});

// ---------- calls.mjs ----------
const ARCH = {
  project: { name: 'Toy shop', summary: 'A made-up shop.' },
  lanes: [{ id: 'app', label: 'App', kind: 'service' }],
  nodes: [
    { id: 'shop', label: 'Shop', kind: 'service', summary: 'The whole shop.' },
    { id: 'shop.cart', parent: 'shop', label: 'Cart', lane: 'app', summary: 'What is in the basket.', paths: ['src/**'] },
    { id: 'shop.money', parent: 'shop', label: 'Money', lane: 'app', summary: 'Prices and tax.', paths: ['src/money.ts'] },
    { id: 'shop.release', parent: 'shop', label: 'Release', lane: 'app', summary: 'Ships it.', paths: ['scripts/**'] },
  ],
};
const PLAIN = { project: ARCH.project, nodes: ARCH.nodes.map(({ lane, ...n }) => ({ kind: 'service', ...n })) };
const inMap = (root, ...p) => path.join(root, 'floorplan', ...p);
const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'floorplan-bin-'));
const STUB = path.join(FIXTURES, 'fake-cli', 'fake-scip-typescript.mjs');
if (!WIN) {
  fs.writeFileSync(path.join(bin, 'scip-typescript'), `#!/bin/sh\nexec "${process.execPath}" "${STUB}" "$@"\n`, { mode: 0o755 });
  // a PATH without the machine's own indexer still needs git
  fs.symlinkSync(execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim(), path.join(bin, 'git'));
}
const noIndexer = fs.mkdtempSync(path.join(os.tmpdir(), 'floorplan-bin-'));
if (!WIN) fs.symlinkSync(fs.readlinkSync(path.join(bin, 'git')), path.join(noIndexer, 'git'));

/** Runs calls.mjs with only the stub on PATH, or with nothing. */
function calls(root, args = [], { mode = '', on = true, log } = {}) {
  const env = { ...process.env, PATH: on ? bin : noIndexer, FAKE_SCIP: SCIP, FAKE_SCIP_MODE: mode, ...(log ? { FAKE_SCIP_LOG: log } : {}) };
  const r = spawnSync(process.execPath, [path.join(SKILL, 'scripts', 'calls.mjs'), root, '--no-claude-md', ...args], { encoding: 'utf8', env, timeout: 60000 });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
const query = (root, ...args) => JSON.parse(execFileSync(process.execPath, [inMap(root, 'query.mjs'), ...args], { encoding: 'utf8' }));
const leafId = (g, p, name) => `s:${p}#${g.files.find((f) => f.p === p).s.findIndex((s) => s[0] === name)}`;
const toyShop = (arch = ARCH, more = {}) => { const root = makeProject({ ...TOY, ...more }, { arch }); scanAndBuild(root); return root; };

let shop, graph, first;
const posix = { skip: WIN && 'the stub is a shell script' };
before(() => {
  if (WIN) return;
  shop = toyShop();
  first = calls(shop, ['--json'], { log: path.join(bin, 'log.json') });
  graph = readGraph(shop);
});
after(() => { if (shop) cleanup(shop); cleanup(bin); cleanup(noIndexer); });

test('calls.mjs has the indexer read the projects, writes calls.json and builds the map', posix, () => {
  assert.equal(first.code, 0, first.err);
  const r = JSON.parse(first.out);
  assert.deepEqual({ ...r, ms: 0, build: 0, report: 0 }, {
    schema: 'floorplan/calls-result@1', ok: true, errors: [], on: true, file: 'floorplan/.cache/calls.json', indexer: { name: 'scip-typescript', version: '0.6.2' },
    projects: ['.'], links: 39, files: { indexed: 10, notIndexed: ['scripts/release.ts'], newerThanScan: [] }, ms: 0, build: 0, report: 0,
  });
  const saved = readJson(inMap(shop, '.cache', 'calls.json'));
  assert.deepEqual(Object.keys(saved), ['schema', 'at', 'leaves', 'indexer', 'projects', 'files', 'links']);
  assert.deepEqual(graph.calls, saved.links);
  assert.deepEqual(graph.calls.map(([a, i, b, j, n]) => `${a} ${graph.files.find((f) => f.p === a).s[i][0]} > ${b} ${graph.files.find((f) => f.p === b).s[j][0]}${n > 1 ? ` ×${n}` : ''}`), LINKS);
  assert.deepEqual(graph.meta.calls, { on: true, at: saved.at, indexer: saved.indexer, count: 39, fromTests: 6, files: 10, stale: { files: 0, links: 0 }, notIndexed: 1 });
  assert.deepEqual(r.build.calls, { ...graph.meta.calls, staleFiles: [], notIndexedFiles: ['scripts/release.ts'] });
  assert.match(r.report, /^CALLS {2}39 call links between declarations, 6 of them from test files$/m);
  assert.match(r.report, /^ {2}! 1 TypeScript file without call links, .*: scripts\/release\.ts$/m);
  assert.ok(!graph.links.some((l) => l.k === 'call'), 'apart from links');
});

test('the indexer is run in the project, on folders that can’t be taken for options, and its index goes away', posix, () => {
  const { cwd, argv } = readJson(path.join(bin, 'log.json'));
  assert.equal(cwd, fs.realpathSync(shop));
  assert.deepEqual([argv[0], argv[1], argv[2], ...argv.slice(4)], ['index', '--no-progress-bar', '--output', '.']);
  assert.equal(path.dirname(argv[3]), inMap(shop, '.cache'));
  assert.deepEqual(fs.readdirSync(inMap(shop, '.cache')).filter((n) => /scip|tmp/.test(n)), []);
  // one folder per tsconfig.json, the nearest one above each file
  const root = toyShop({ ...ARCH, nodes: [...ARCH.nodes, { id: 'shop.more', parent: 'shop', label: 'More', lane: 'app', summary: 'More.', paths: ['-odd/**', 'sp ace/**'] }] },
    { '-odd/tsconfig.json': '{}', '-odd/a.ts': 'export const a = 1;\n', 'sp ace/tsconfig.json': '{}', 'sp ace/deep/b.ts': 'export const b = 1;\n', 'unused/tsconfig.json': '{}' });
  try {
    assert.equal(calls(root, ['--no-build'], { log: path.join(bin, 'log2.json') }).code, 0);
    assert.deepEqual(readJson(path.join(bin, 'log2.json')).argv.slice(4), ['./-odd', '.', './sp ace']);
  } finally { cleanup(root); }
});

test('without an indexer call links are off, and that is no failure', posix, () => {
  const root = toyShop();
  try {
    const before = readGraph(root), r = calls(root, [], { on: false });
    assert.equal(r.code, 0);
    assert.match(r.out, /^CALLS {2}call links are off: scip-typescript is not installed\..*npm install -g @sourcegraph\/scip-typescript@/);
    assert.deepEqual(readGraph(root), before, 'the map is left alone');
    assert.ok(!('calls' in before));
    assert.deepEqual(before.meta.calls, { on: false, why: 'none' });
    const j = JSON.parse(calls(root, ['--json'], { on: false }).out);
    assert.deepEqual([j.ok, j.on, j.why, j.errors, j.build], [true, false, 'no-indexer', [], null]);
    assert.match(run('build.mjs', root, '--no-claude-md'), /^CALLS {2}call links are off: no calls\.json yet\./m);
  } finally { cleanup(root); }
});

test('an indexer that fails leaves the calls.json from before as it was', posix, () => {
  const file = inMap(shop, '.cache', 'calls.json'), was = fs.readFileSync(file, 'utf8');
  const failing = {
    fails: [/failed with exit code 1/, /Error: tsconfig\.json\(2,1\): error TS1005/],
    'fails-on-stdout': [/failed with exit code 1/, /error: no files got indexed/],
    truncated: [/ended well, but the index can't be read: it ends in the middle/],
    'writes-nothing': [/ended well, but it wrote no index/],
    hangs: [/was stopped because it took longer than 1 seconds/],
  };
  for (const [mode, says] of Object.entries(failing)) {
    const started = Date.now(), r = calls(shop, mode === 'hangs' ? ['--timeout', '1'] : [], { mode });
    assert.equal(r.code, 1, mode);
    for (const s of says) assert.match(r.err, s, mode);
    assert.doesNotMatch(r.err, /\u001b/, mode);
    assert.ok(Date.now() - started < 20000, mode);
    assert.equal(fs.readFileSync(file, 'utf8'), was, mode);
    assert.deepEqual(fs.readdirSync(inMap(shop, '.cache')).filter((n) => /scip|tmp/.test(n)), [], mode);
  }
  const j = JSON.parse(calls(shop, ['--json'], { mode: 'fails' }).out);
  assert.deepEqual([j.ok, j.on, j.errors.length, j.build], [false, false, 1, null]);
  for (const bad of ['0', 'soon', '-1']) assert.equal(calls(shop, [`--timeout=${bad}`]).code, 1, bad);
});

test('an indexer in node_modules is run, but not one that came with the repo', posix, () => {
  const root = toyShop(), at = path.join(root, 'node_modules', '.bin', 'scip-typescript'), git = (...a) => execFileSync('git', ['-C', root, ...a], { stdio: 'pipe' });
  try {
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.copyFileSync(path.join(bin, 'scip-typescript'), at);
    fs.chmodSync(at, 0o755);
    git('init', '-q');
    assert.equal(JSON.parse(calls(root, ['--json', '--no-build'], { on: false }).out).links, 39);
    git('add', '-f', 'node_modules');
    const r = calls(root, [], { on: false });
    assert.equal(r.code, 0);
    assert.match(r.out, /call links are off: the only scip-typescript here is node_modules\/\.bin\/scip-typescript, and this project keeps its node_modules in git/);
    assert.equal(JSON.parse(calls(root, ['--json', '--no-build']).out).links, 39, 'the one on PATH is still run');
  } finally { cleanup(root); }
});

test('a changed file takes its links with it, at both ends, until calls.mjs runs again', posix, () => {
  const root = toyShop();
  try {
    assert.equal(calls(root).code, 0);
    // a line above everything moves each declaration, so an old link would point at the wrong one
    fs.writeFileSync(path.join(root, 'src/money.ts'), `export const first = () => 1;\n${TOY['src/money.ts']}`);
    const out = run('refresh.mjs', root, '--no-claude-md'), kept = LINKS.filter((l) => !l.includes('src/money.ts')), g = readGraph(root);
    assert.match(out, new RegExp(`^CALLS {2}${kept.length} call links between declarations, 5 of them from test files · 1 file changed since, so ${LINKS.length - kept.length} links left out: run refresh\\.mjs, then calls\\.mjs$`, 'm'));
    assert.deepEqual([g.calls.length, g.calls.some(([a, , b]) => a === 'src/money.ts' || b === 'src/money.ts'), g.meta.calls.stale], [kept.length, false, { files: 1, links: LINKS.length - kept.length }]);
    assert.deepEqual(JSON.parse(run('build.mjs', root, '--no-claude-md', '--json')).calls.staleFiles, ['src/money.ts']);
    // a file that is gone counts too, and nothing breaks
    fs.rmSync(path.join(root, 'src/view.tsx'));
    run('refresh.mjs', root, '--no-claude-md');
    assert.deepEqual(readGraph(root).meta.calls.stale.files, 2);
  } finally { cleanup(root); }
});

test('a calls.json that can’t be used turns call links off, and the build goes on', posix, () => {
  const root = toyShop(), file = inMap(root, '.cache', 'calls.json');
  try {
    assert.equal(calls(root, ['--no-build']).code, 0);
    const good = readJson(file), build = (data) => { fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data)); run('build.mjs', root, '--no-claude-md'); return readGraph(root); };
    assert.equal(build({ ...good, leaves: 'another' }).meta.calls.why, 'version');
    for (const data of ['{', 'null', '[]', {}, { ...good, links: [['src/cart.ts', -1, 'src/cart.ts', 0, 1]] }, { ...good, links: 5 }, { ...good, files: [['a']] }]) {
      const g = build(data);
      assert.deepEqual([g.meta.calls, 'calls' in g], [{ on: false, why: 'unreadable' }, false], JSON.stringify(data).slice(0, 80));
    }
    // well-formed rows that point at nothing are left out
    const odd = build({ ...good, links: [['src/cart.ts', 999, 'src/cart.ts', 0, 1], ['nope.ts', 0, 'src/cart.ts', 0, 1], ['__proto__', 0, 'constructor', 0, 1], good.links[0]] });
    assert.deepEqual(odd.calls, [good.links[0]]);
  } finally { cleanup(root); }
});

test('a map without lanes has no CALLS line, no calls and the page it had', posix, () => {
  const root = toyShop(PLAIN);
  try {
    const before = readGraph(root), r = calls(root);
    assert.equal(r.code, 0);
    assert.match(r.out, /call links are off: they need a map with lanes/);
    // even with a calls.json from when the map had lanes
    fs.copyFileSync(inMap(shop, '.cache', 'calls.json'), inMap(root, '.cache', 'calls.json'));
    assert.doesNotMatch(run('build.mjs', root, '--no-claude-md'), /CALLS/);
    assert.ok(!('calls' in JSON.parse(run('build.mjs', root, '--no-claude-md', '--json'))));
    const g = readGraph(root);
    assert.deepEqual([Object.keys(g), Object.keys(g.meta), g.links], [Object.keys(before), Object.keys(before.meta), before.links]);
    assert.ok(!('calls' in g) && !('calls' in g.meta));
    const p = openPage(root), view = p.buildView('f:src/cart.ts');
    assert.ok(!view.edges.some((e) => e.k === 'call'));
  } finally { cleanup(root); }
});

// ---------- the page and query.mjs ----------
test('calls-ext.js is a plain script with one name of its own, carried by the page and query.mjs', posix, () => {
  const context = {};
  vm.runInNewContext(EXT_SRC, context);
  assert.deepEqual(Object.keys(context), ['floorplanCalls']);
  assert.deepEqual(EXT_SRC.split('\n').filter((line) => /^\S/.test(line) && !/^(\/\/|function floorplanCalls\(|\}$)/.test(line)), []);
  assert.doesNotMatch(EXT_SRC, /^import /m); // serve.mjs drops such lines
  for (const file of ['index.html', 'query.mjs']) assert.equal(fs.readFileSync(inMap(shop, file), 'utf8').split('function floorplanCalls(').length, 2, file);
});

test('query.mjs show gives who uses a declaration and what it uses', posix, () => {
  const show = (p, name) => query(shop, 'show', leafId(graph, p, name)), brief = (list) => list.map((c) => [c.name, c.count, ...(c.test ? ['test'] : [])]);
  const total = show('src/cart.ts', 'Cart.total');
  assert.deepEqual(brief(total.callees), [['withTax', 1], ['zero', 1]]);
  assert.deepEqual(brief(total.callers), [['Cart.onChange', 1], ['Cart.label', 1], ['Bag.total', 1], ['CartView', 1], ['Cart > adds tax', 1, 'test']]);
  assert.deepEqual(brief(show('src/money.ts', 'format').callers), [['Cart.label', 2], ['callbacks', 1], ['Price', 1]], 'the most used first');
});

/** A built page's own model, boards and layout, run in Node with only the browser stood in for. */
function openPage(root, { technical = true, G = readGraph(root) } = {}) {
  const html = fs.readFileSync(inMap(root, 'index.html'), 'utf8'), scripts = scriptBlocks(html).map((b) => b.body);
  for (const s of scripts) assert.doesNotThrow(() => new vm.Script(s));
  const cut = (from, to) => { const a = html.indexOf(from), b = html.indexOf(to, a + 1); assert.ok(a >= 0 && b > a, `the page has "${from}"`); return html.slice(a, b); };
  const code = [cut('const h = (s) =>', '// ---------- when the browser says no'), cut('// ======================= model =======================', '// ======================= render =======================')].join('\n');
  const browser = {
    G, KINDS: ['import', 'http', 'call'], KIND_LABEL: {}, METHODS: { GET: 1 }, PLAN: false, technical: () => technical, store: { get: (key, fallback) => fallback, set() {} },
    document: { body: { classList: { toggle() {} } }, createElement: () => ({ getContext: () => ({ measureText: (s) => ({ width: String(s).length * 7 }) }) }) },
    dirname: (p) => path.posix.dirname(p), plural: (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`, fmt: String, clamp: (v, a, b) => Math.max(a, Math.min(b, v)),
    symIcon: () => 'function', icon: () => '', iconI: () => '', editorUrl: () => null, elk: new ELK(),
  };
  const keys = Object.keys(browser), queryCode = scripts.find((s) => s.includes('function createGraphQuery('));
  return new Function(...keys, `${queryCode}\nreturn (function () { 'use strict';\n${code}\nreturn { buildView, layout, state }; })();`)(...keys.map((k) => browser[k]));
}
async function board(page, container) {
  page.state.container = container;
  const view = page.buildView(container);
  await page.layout(view);
  return view;
}
const callLines = (view) => view.edges.filter((e) => e.k === 'call');

test('a file’s board draws the call links between its declarations, and those with other files at its sides', posix, async () => {
  const view = await board(openPage(shop), 'f:src/cart.ts'), id = (n) => leafId(graph, 'src/cart.ts', n), lines = callLines(view);
  const has = (a, b) => lines.find((e) => e.a === a && e.b === b);
  assert.ok(has(id('Cart.label'), id('Cart.total')) && has(id('makeBag'), id('Bag')));
  const out = lines.filter((e) => e.b.startsWith('x:out:')), into = lines.filter((e) => e.a.startsWith('x:in:'));
  assert.deepEqual([...new Set(out.map((e) => e.a))].sort(), ['Cart.total', 'Cart.label', 'callbacks'].map(id).sort());
  assert.deepEqual([...new Set(into.map((e) => e.b))].sort(), ['Cart', 'Cart.total', 'Cart.label', 'open'].map(id).sort());
  assert.ok(!JSON.stringify(lines).includes('cart.spec.ts'), 'tests are on no board');
  for (const e of lines) assert.ok([e.a, e.b].every((x) => view.visible.includes(x) || view.connectors.some((c) => c.id === x)), `${e.a} > ${e.b}`);
  // one switch turns them off, and so does technical detail
  const page = openPage(shop); page.state.kinds.call = false;
  assert.deepEqual(callLines(await board(page, 'f:src/cart.ts')), []);
  assert.deepEqual(callLines(await board(openPage(shop, { technical: false }), 'f:src/cart.ts')), []);
});

test('a big file’s board is capped, so it is laid out in time', posix, async () => {
  const G = structuredClone(graph), N = 100, file = G.files.find((f) => f.p === 'src/greet.ts');
  file.s = Array.from({ length: N }, (_, i) => [`part${i}`, 'function', i + 1, 0, '', i + 1, 1, 'aaaaaaaaaaaa']);
  G.calls = file.s.flatMap((_, i) => [1, 7, 31, 53].map((step) => [file.p, i, file.p, (i + step) % N, 1]));
  const view = await board(openPage(shop, { G }), 'f:src/greet.ts');
  const cards = new Set(callLines(view).flatMap((e) => [e.a, e.b]));
  assert.ok(callLines(view).length > 20 && callLines(view).length <= 100, `${callLines(view).length} lines`);
  assert.ok(cards.size <= 40, `${cards.size} cards`);
});

/** What 28-calls.js adds to the panel of an item, with a stand-in for window.Floorplan. */
function panelOf(G, item) {
  let section = null;
  const h = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const info = (id) => { const m = /^s:(.*)#(\d+)$/.exec(id); return m ? { type: 'symbol', name: G.files.find((f) => f.p === m[1]).s[+m[2]][0], path: m[1] } : { type: 'file' }; };
  const context = { window: { Floorplan: { graph: G, h, hk: h, info, addPanelSection: (kind, fn) => { section = fn; } } } };
  vm.runInNewContext(`${EXT_SRC}\n${fs.readFileSync(path.join(SKILL, 'assets', 'ui', '28-calls.js'), 'utf8')}`, context);
  return section && section(item);
}

test('the side panel of a declaration lists what uses it, what it uses, and the tests', posix, () => {
  const { html } = panelOf(graph, leafId(graph, 'src/cart.ts', 'Cart.total'));
  assert.deepEqual([...html.matchAll(/<h3>([^<]*) <span class="c">(\d+)/g)].map((m) => `${m[1]} ${m[2]}`), ['Called from 4', 'Calls 2', 'Called from tests 1']);
  assert.match(html, /data-call-test="[^"]*cart\.spec\.ts/);
  assert.equal(panelOf(graph, 'f:src/cart.ts'), '');
  assert.equal(panelOf(graph, leafId(graph, 'src/types.ts', 'Item')), '');
  assert.equal(panelOf({ ...graph, calls: undefined }, 'f:src/cart.ts'), null, 'nothing is added without call links');
  // a name is free text
  const G = structuredClone(graph);
  G.files.find((f) => f.p === 'src/money.ts').s.forEach((s) => { s[0] = '<img src=x onerror=alert(1)>'; });
  assert.doesNotMatch(panelOf(G, leafId(G, 'src/cart.ts', 'Cart.total')).html, /<img/);
});

test('graph.calls holds paths and numbers only, in every copy of the map', posix, () => {
  const paths = new Set(graph.files.map((f) => f.p));
  for (const row of graph.calls) {
    assert.equal(row.length, 5);
    assert.ok(paths.has(row[0]) && paths.has(row[2]) && [row[1], row[3], row[4]].every(Number.isInteger), JSON.stringify(row));
  }
  run('build.mjs', shop, '--no-claude-md', '--artifact');
  const pages = fs.readdirSync(inMap(shop)).filter((n) => n.endsWith('.html'));
  assert.ok(pages.length >= 2, pages.join());
  for (const n of pages) {
    const html = fs.readFileSync(inMap(shop, n), 'utf8');
    assert.ok(html.includes(JSON.stringify(graph.calls[0]).slice(0, -1)), n);
    assert.ok(!html.includes('Math.round(value * 100)') && !html.includes('this.items.reduce'), `${n} has no source text`);
  }
});

test('the fixture names nobody’s machine, and git keeps it as bytes', () => {
  const text = INDEX.toString('latin1');
  assert.deepEqual([...new Set(text.match(/file:\/\/[^\x00-\x1f]*/g) || [])].filter((u) => !u.startsWith('file:///tmp/toy-shop')), []);
  assert.doesNotMatch(text, /\/home\/|\/Users\/|C:\\/);
  assert.match(fs.readFileSync(path.join(REPO, '.gitattributes'), 'utf8'), /^\*\.scip binary$/m);
});
