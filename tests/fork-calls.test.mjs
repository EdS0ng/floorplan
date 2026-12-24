// fp2 4.4 (fork): call links from a SCIP index. calls.mjs has scip-typescript read a TypeScript project, and the map
// shows which declaration refers to which. The tests here never run the real indexer: tests/fixtures/toy-shop.scip is
// what it made of tests/fixtures/toy-shop (toy-name.scip of toy-name), and fixtures/fake-cli/fake-scip-typescript.mjs hands that out in its place.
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
const { findIndexer, shippedWith } = await lib('indexer.mjs');
const { mapCalls, nameInFile } = await lib('graph-calls.mjs');
const { loadGrammars, readLeaves } = await lib('leaves.mjs');
const { scriptBlocks } = await import(new URL('../skills/floorplan/assets/page-safety.mjs', import.meta.url));
const ELK = createRequire(import.meta.url)(path.join(SKILL, 'assets', 'vendor', 'elk.bundled.js'));
const FIXTURES = path.join(REPO, 'tests', 'fixtures');
const SCIP = path.join(FIXTURES, 'toy-shop.scip'), INDEX = fs.readFileSync(SCIP);
const EXT_SRC = fs.readFileSync(path.join(SKILL, 'assets', 'calls-ext.js'), 'utf8');
const LEAF = new Function(`${fs.readFileSync(path.join(SKILL, 'assets', 'leaves-ext.js'), 'utf8')}\nreturn floorplanLeaves();`)();
const NAME_SCIP = path.join(FIXTURES, 'toy-name.scip'), NAME_INDEX = fs.readFileSync(NAME_SCIP);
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
  // SCIP asks for a space in a package's name to be doubled, and scip-typescript 0.6.2 writes it as it is
  for (const head of ['two words 1.0.0 ', 'two  words 1.0.0 ', 'a b/c `d` 1.0.0 ', '. . ']) assert.equal(name('src/`a.ts`/run().', 'src/a.ts', `scip-typescript npm ${head}`), 'run', head);
  assert.equal(name('src/`a b.ts`/run().', 'src/a b.ts'), 'run', 'a space in the file');
  for (const odd of ['', 'x', 'a b c d', '`'.repeat(50)]) assert.equal(nameInFile(odd, 'a.ts'), null);
});

const sourcesOf = (dir) => Object.fromEntries(fs.readdirSync(path.join(FIXTURES, dir), { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
  .map((e) => path.join(e.parentPath ?? e.path, e.name)).map((p) => [path.relative(path.join(FIXTURES, dir), p).replace(/\\/g, '/'), fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n')]));
const TOY = sourcesOf('toy-shop'), TOY_NAME = sourcesOf('toy-name');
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

test('the links of the toy shop', () => {
  const files = leavesOf(TOY), { links, seen } = mapCalls(readIndex(INDEX), files, () => '.');
  // among them: an alias, a namespace import, a function passed on, JSX, a getter, super, overloads (the one with the
  // body), and two functions on one line. Not among them: walk's use of itself, types, enums, greet's `cart.size`, and
  // what the beforeEach of cart.spec.ts calls, which is in no declaration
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
  assert.deepEqual(link('scip-typescript npm . . `a.ts`/run().', byFolder), [], 'nothing says which of the two is meant');
  assert.deepEqual(link('scip-typescript npm toy 1.0.0 `a.ts`/run().', byFolder), ['one/b.ts go > one/a.ts run']);
  assert.deepEqual(link('scip-typescript npm toy 1.0.0 `a.ts`/run().', () => '.'), []);
  files.delete('two/a.ts');
  assert.deepEqual(link('scip-typescript npm toy 1.0.0 `a.ts`/run().', byFolder), ['one/b.ts go > one/a.ts run', 'three/b.ts go > one/a.ts run'], 'a named package can be used from another project');
  assert.deepEqual(link('scip-typescript npm . . `a.ts`/run().', byFolder), ['one/b.ts go > one/a.ts run']);
});

test('a file that defines a name of a nameless package twice over: a call is not linked to the function next to it', () => {
  // two packages without a name, each with index.ts and a handler: the second one calls the first one's
  const files = leavesOf({ 'a/index.ts': 'export function handler() {}\n', 'b/index.ts': "import { handler as other } from '../a/index';\nexport function handler() {}\nexport function both() { return other(); }\n" });
  const symbol = 'scip-typescript npm . . `index.ts`/handler().', at = (line, col, definition) => ({ symbol, definition, range: [line, col, line, col + 7] });
  const documents = [{ path: 'a/index.ts', occurrences: [at(0, 16, true)] }, { path: 'b/index.ts', occurrences: [at(1, 16, true), at(2, 32, false)] }];
  const { links, unclear } = mapCalls({ documents }, files, (p) => p[0]);
  assert.deepEqual([links, unclear], [[], ['a/index.ts', 'b/index.ts']]);
  // when only one file defines it, there is no doubt
  assert.deepEqual(said(mapCalls({ documents: documents.slice(1) }, files, (p) => p[0]).links, files), ['b/index.ts both > b/index.ts handler']);
});

const NAME_LINKS = `src/doors.ts open > src/doors.ts latch
src/house.ts morning > src/doors.ts open
src/house.ts evening > src/doors.ts close
src/house.ts evening > src/paint.ts mix
src/house.ts sunday > src/paint.ts Brush
src/paint.ts Brush.make > src/paint.ts Brush`.split('\n');

test('a package with a space in its name has links, and two methods with one name have none', () => {
  const { 'src/lines.ts': lines, ...sources } = TOY_NAME, files = leavesOf(sources), index = readIndex(NAME_INDEX);
  assert.ok(index.documents.some((d) => d.occurrences.some((o) => o.symbol === 'scip-typescript npm toy name 1.0.0 src/`paint.ts`/Brush#make().')));
  // Brush has a static make and another make, and scip-typescript gives both one symbol. mix has overloads: that is one
  // function, and its links go to the last one, with the body
  const { links, unclear } = mapCalls(index, files, () => '.');
  assert.deepEqual(said(links, files), NAME_LINKS);
  assert.deepEqual(unclear, ['src/house.ts', 'src/paint.ts'], 'they use make, or declare it');
  const mix = links.find(([a, , b]) => a === 'src/house.ts' && b === 'src/paint.ts');
  assert.equal(files.get('src/paint.ts').leaves[mix[3]].line, 17);
});

test('two methods with one name next to each other are told apart, because the leaves say which is static', () => {
  // the symbol is the one toy-name.scip has for the two makes of its Brush, where another method is in between
  const src = 'class Brush {\n  static make() {}\n  make() {}\n  use() { this.make(); }\n}\n', symbol = 'scip-typescript npm toy 1.0.0 `a.ts`/Brush#make().';
  const files = leavesOf({ 'a.ts': src }), at = (line, col, definition) => ({ symbol, definition, range: [line, col, line, col + 4] });
  const links = () => said(mapCalls({ documents: [{ path: 'a.ts', occurrences: [at(1, 9, true), at(2, 2, true), at(3, 15, false)] }] }, files, () => '.').links, files);
  assert.deepEqual(files.get('a.ts').leaves.map((l) => l.static), [undefined, true, undefined, undefined]);
  assert.deepEqual(links(), []);
  delete files.get('a.ts').leaves[1].static;
  assert.deepEqual(links(), ['a.ts Brush.use > a.ts Brush.make'], 'else they are taken for overloads');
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

/** Runs calls.mjs with only the stub on PATH, or with nothing. `log` gets a line for each run of the stub. */
const envOf = ({ mode = '', on = true, log, scip = SCIP, edits } = {}) => ({ PATH: on ? bin : noIndexer, FAKE_SCIP: scip, FAKE_SCIP_MODE: mode, ...(log ? { FAKE_SCIP_LOG: log } : {}), ...(edits ? { FAKE_SCIP_EDITS: edits } : {}) });
function calls(root, args = [], how = {}) {
  const r = spawnSync(process.execPath, [path.join(SKILL, 'scripts', 'calls.mjs'), root, '--no-claude-md', ...args], { encoding: 'utf8', env: { ...process.env, ...envOf(how), ...how.env }, timeout: 60000 });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
const callsJson = (root, args, how) => { const { code, out, err } = calls(root, ['--json', ...args], how); assert.ok(out, err); return { code, ...JSON.parse(out) }; };
const runsIn = (log) => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const leftovers = (root) => fs.readdirSync(inMap(root, '.cache')).filter((n) => /scip|tmp/.test(n));
const query = (root, ...args) => JSON.parse(execFileSync(process.execPath, [inMap(root, 'query.mjs'), ...args], { encoding: 'utf8' }));
const leafId = (g, p, name) => `s:${p}#${g.files.find((f) => f.p === p).s.findIndex((s) => s[0] === name)}`;
const NAME_ARCH = { project: ARCH.project, lanes: ARCH.lanes, nodes: [{ id: 'house', label: 'House', kind: 'service', lane: 'app', summary: 'All of it.', paths: ['src/**'] }] };
const toyName = () => { const root = makeProject(TOY_NAME, { arch: NAME_ARCH }); scanAndBuild(root); return root; };
const linksOn = (g) => (g.calls || []).map(([a, i, b, j]) => `${a} ${g.files.find((f) => f.p === a).s[i][0]} > ${b} ${g.files.find((f) => f.p === b).s[j][0]}`);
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
    schema: 'floorplan/calls-result@1', ok: true, errors: [], on: true, file: 'floorplan/.cache/calls.json', upToDate: false, warnings: [], indexer: { name: 'scip-typescript', version: '0.6.2' },
    projects: ['.'], links: 39, files: { indexed: 10, notIndexed: ['scripts/release.ts'], newerThanScan: [] }, ms: 0, build: 0, report: 0,
  });
  const saved = readJson(inMap(shop, '.cache', 'calls.json'));
  assert.deepEqual(Object.keys(saved), ['schema', 'at', 'leaves', 'indexer', 'projects', 'files', 'others', 'imports', 'unclear', 'links']);
  assert.deepEqual(saved.unclear, []);
  assert.match(JSON.stringify(saved.projects), /^\[\["\.","[0-9a-f]{12}"\]\]$/);
  assert.deepEqual(saved.others.map(([p]) => p), ['scripts/release.ts']);
  assert.deepEqual(saved.imports.find(([p]) => p === 'src/greet.ts')?.[1].every((p) => TOY[p]), true);
  assert.deepEqual(graph.calls, saved.links);
  assert.deepEqual(graph.calls.map(([a, i, b, j, n]) => `${a} ${graph.files.find((f) => f.p === a).s[i][0]} > ${b} ${graph.files.find((f) => f.p === b).s[j][0]}${n > 1 ? ` ×${n}` : ''}`), LINKS);
  assert.deepEqual(graph.meta.calls, { on: true, at: saved.at, indexer: saved.indexer, count: 39, fromTests: 6, files: 10, stale: { files: 0, links: 0, projects: 0 }, notIndexed: 1, unknown: ['scripts/release.ts'] });
  assert.deepEqual(r.build.calls, { ...graph.meta.calls, staleFiles: [], staleProjects: [], notIndexedFiles: ['scripts/release.ts'] });
  assert.match(r.report, /^CALLS {2}39 call links between declarations, 6 of them from test files$/m);
  assert.match(r.report, /^ {2}! 1 TypeScript file without call links, .*: scripts\/release\.ts$/m);
  assert.ok(!graph.links.some((l) => l.k === 'call'), 'apart from links');
});

test('the indexer is run in the project, on folders that can’t be taken for options, and its index goes away', posix, () => {
  const { cwd, argv } = readJson(path.join(bin, 'log.json'));
  assert.equal(cwd, fs.realpathSync(shop));
  assert.deepEqual([argv[0], argv[1], argv[2], ...argv.slice(4)], ['index', '--no-progress-bar', '--output', '.']);
  assert.equal(path.dirname(argv[3]), inMap(shop, '.cache'));
  assert.deepEqual(leftovers(shop), []);
  // one folder per tsconfig.json, the nearest one above each file
  const root = toyShop({ ...ARCH, nodes: [...ARCH.nodes, { id: 'shop.more', parent: 'shop', label: 'More', lane: 'app', summary: 'More.', paths: ['-odd/**', 'sp ace/**'] }] },
    { '-odd/tsconfig.json': '{}', '-odd/a.ts': 'export const a = 1;\n', 'sp ace/tsconfig.json': '{}', 'sp ace/deep/b.ts': 'export const b = 1;\n', 'unused/tsconfig.json': '{}' });
  try {
    // an index with a file in each of them
    const scip = path.join(bin, 'more.scip'), one = (p) => documentOf(p, occurrence('scip-typescript npm toy 1.0.0 `a.ts`/a.', plainRange(0, 13, 14), 1));
    fs.writeFileSync(scip, all(INDEX, one('-odd/a.ts'), one('sp ace/deep/b.ts')));
    assert.equal(calls(root, ['--no-build'], { log: path.join(bin, 'log2.json'), scip }).code, 0);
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
    // the reason, and none of the stack trace under it
    fails: [/failed with exit code 1/, /Error: tsconfig\.json\(2,1\): error TS1005/],
    'fails-on-stdout': [/failed with exit code 1/, /error: no files got indexed/],
    truncated: [/ended well, but the index can't be read: it ends in the middle/],
    'writes-nothing': [/ended well, but it wrote no index/],
    hangs: [/was stopped because it took longer than 1 seconds/],
  };
  for (const [mode, says] of Object.entries(failing)) {
    const started = Date.now(), r = calls(shop, ['--force', ...(mode === 'hangs' ? ['--timeout', '1'] : [])], { mode });
    assert.equal(r.code, 1, mode);
    for (const s of says) assert.match(r.err, s, mode);
    assert.doesNotMatch(r.err, /\u001b|^\s+at /m, mode);
    assert.ok(Date.now() - started < 20000, mode);
    assert.equal(fs.readFileSync(file, 'utf8'), was, mode);
    assert.deepEqual(leftovers(shop), [], mode);
  }
  const j = callsJson(shop, ['--force'], { mode: 'fails' });
  assert.deepEqual([j.ok, j.on, j.errors.length, j.build], [false, false, 1, null]);
  for (const bad of ['0', 'soon', '-1']) assert.equal(calls(shop, [`--timeout=${bad}`]).code, 1, bad);
});

test('an index without one of the projects does not replace a good one', posix, () => {
  const arch = { ...ARCH, nodes: [...ARCH.nodes, { id: 'shop.more', parent: 'shop', label: 'More', lane: 'app', summary: 'More.', paths: ['more/**'] }] };
  const root = toyShop(arch, { 'more/tsconfig.json': '{}', 'more/a.ts': 'export const a = () => 1;\n' }), file = inMap(root, '.cache', 'calls.json');
  const scip = path.join(bin, 'half.scip'), config = path.join(root, 'more', 'tsconfig.json');
  try {
    fs.writeFileSync(scip, all(INDEX, documentOf('more/a.ts', occurrence('scip-typescript npm toy 1.0.0 `a.ts`/a.', plainRange(0, 13, 14), 1))));
    assert.equal(calls(root, ['--no-build'], { scip }).code, 0);
    const was = fs.readFileSync(file, 'utf8');
    assert.ok(was.includes('more/a.ts'));
    fs.writeFileSync(config, '{ "extends": "./missing.json" }');
    // the indexer reads the root all the same, whose index has a file under more/, and ends well
    const r = calls(root, [], { scip: SCIP });
    assert.equal(r.code, 1);
    assert.match(r.err, /read nothing in 1 of 2 TypeScript project\(s\): more\/tsconfig\.json\./);
    assert.match(r.err, /error TS5083: Cannot read file 'more\/missing\.json'/);
    assert.equal(fs.readFileSync(file, 'utf8'), was);
    // a tsconfig.json that is fine and covers no file: the indexer names no error, and the rest goes on
    fs.writeFileSync(config, '{ "include": ["nothing"] }');
    const empty = callsJson(root, [], { scip: SCIP });
    assert.deepEqual([empty.code, empty.on, empty.links, empty.files.notIndexed], [0, true, 39, ['more/a.ts', 'scripts/release.ts']]);
    assert.deepEqual(empty.warnings, ['1 TypeScript project(s) with no files: more/tsconfig.json. Such a tsconfig.json is valid and covers no file']);
    assert.match(empty.report, /^ {2}! 1 TypeScript project\(s\) with no files: more\/tsconfig\.json\./m);
    assert.equal(callsJson(root, [], { scip: SCIP }).upToDate, true, 'and is no reason to run again');
  } finally { cleanup(root); }
});

test('the indexer runs only when something changed since, or with --force', posix, () => {
  const root = toyShop(), log = path.join(bin, 'runs.json'), runs = () => runsIn(log).length, put = (p, text) => fs.writeFileSync(path.join(root, p), text);
  try {
    assert.equal(callsJson(root, [], { log }).upToDate, false);
    const first = readGraph(root).meta.calls;
    const again = callsJson(root, [], { log, on: false }); // it isn't even looked for
    assert.deepEqual([again.code, again.on, again.upToDate, again.links, again.build.ok, runs()], [0, true, true, 39, true, 1]);
    assert.match(again.report, /They are up to date: no file changed since, so the indexer was not run \(--force runs it\)/);
    assert.deepEqual(readGraph(root).meta.calls, first);
    let n = 1;
    const reruns = (why) => { assert.equal(callsJson(root, ['--no-build'], { log }).upToDate, false, why); assert.equal(runs(), ++n, why); assert.equal(callsJson(root, ['--no-build'], { log }).upToDate, true, why); };
    assert.equal(callsJson(root, ['--no-build', '--force'], { log }).upToDate, false); n++;
    put('src/tiny.ts', `${TOY['src/tiny.ts']}// more\n`); reruns('a file that is covered');
    put('scripts/release.ts', `${TOY['scripts/release.ts']}// more\n`); reruns('a file that is not covered');
    put('tsconfig.json', TOY['tsconfig.json'].replace('{', '{ ')); reruns('a tsconfig.json');
    put('src/new.ts', 'export const fresh = () => 1;\n'); run('scan.mjs', root); reruns('a file that is new on the map');
    const file = inMap(root, '.cache', 'calls.json');
    fs.writeFileSync(file, JSON.stringify({ ...readJson(file), schema: 'floorplan/calls@1' })); reruns('another version of the file');
    fs.writeFileSync(file, '{'); reruns('a file that can’t be read');
  } finally { cleanup(root); }
});

test('a first map and a refresh by workflow.json run the indexer once each, also when a refresh starts over', posix, () => {
  const W = readJson(path.join(SKILL, 'workflow.json')), step = W.procedures.call_links[0];
  assert.deepEqual([W.procedures.call_links.length, step.run, step.args], [1, 'calls.mjs', ['--json']], 'and never with --project-indexer');
  for (const flow of ['first_map', 'refresh']) assert.equal(W.workflows[flow].steps.filter((s) => s.use === 'call_links').length, 1, flow);
  // the scripts of a refresh whose NEXT is first_map, in order, without the steps that need a model
  const root = toyShop(), log = path.join(bin, 'workflow.json'), env = { ...process.env, ...W.conventions.environment, ...envOf({ log }) };
  try {
    const results = {};
    const go = (s) => {
      if (s.use) return W.procedures[s.use].forEach(go);
      const r = spawnSync(process.execPath, [path.join(SKILL, 'scripts', s.run), root, ...s.args], { encoding: 'utf8', env });
      results[s.save] = JSON.parse(r.stdout);
      assert.equal(r.status, 0, r.stdout.slice(0, 500));
    };
    for (const flow of ['first_map', 'refresh']) go(W.workflows[flow].steps.find((s) => s.use === 'call_links'));
    assert.equal(runsIn(log).length, 1);
    assert.deepEqual([results.calls.on, results.calls.upToDate, results.calls.build.calls.count], [true, true, 39]);
    // the refresh after that: nothing changed, then one file did
    go(W.workflows.refresh.steps[0]); go(W.workflows.refresh.steps.at(-1));
    assert.equal(runsIn(log).length, 1);
    fs.appendFileSync(path.join(root, 'src/tiny.ts'), '// more\n');
    go(W.workflows.refresh.steps[0]); go(W.workflows.refresh.steps.at(-1));
    assert.equal(runsIn(log).length, 2);
    assert.equal(readGraph(root).meta.calls.stale.files, 0);
  } finally { cleanup(root); }
});

// ---------- which program is run ----------
/** A folder with an indexer in its node_modules, in a git repo that keeps the files in `tracked`. */
function withOwnIndexer({ repo = true, tracked = [], folder = 'node_modules' } = {}) {
  const root = toyShop(), at = path.join(root, folder, '.bin', 'scip-typescript'), git = (...a) => execFileSync('git', ['-C', root, ...a], { stdio: 'pipe' });
  fs.mkdirSync(path.dirname(at), { recursive: true });
  fs.copyFileSync(path.join(bin, 'scip-typescript'), at);
  fs.chmodSync(at, 0o755);
  if (repo) git('init', '-q');
  if (tracked.length) git('add', '-f', ...tracked);
  return { root, at };
}

test('an indexer in the project is run only with --project-indexer, and never in unattended mode', posix, () => {
  const { root, at } = withOwnIndexer(), off = { on: false };
  try {
    const r = calls(root, [], off);
    assert.equal(r.code, 0);
    assert.match(r.out, /call links are off: the only scip-typescript here is node_modules\/\.bin\/scip-typescript, in the project itself\. .* only when a person asks for it with --project-indexer, and never in unattended mode\. To install it yourself: npm install -g /);
    assert.equal(callsJson(root, ['--unattended'], off).why, 'no-indexer');
    // `npm run` puts the project's own folder on PATH
    assert.equal(callsJson(root, [], { env: { PATH: `${path.dirname(at)}:${noIndexer}` } }).why, 'no-indexer');
    for (const how of [{ args: ['--unattended'] }, { args: [], env: { FLOORPLAN_UNATTENDED: '1' } }]) {
      const j = callsJson(root, ['--project-indexer', ...how.args], { ...off, env: how.env });
      assert.deepEqual([j.code, j.on], [1, false]);
      assert.match(j.errors[0], /^--project-indexer can't be used in unattended mode/);
    }
    assert.ok(!fs.existsSync(inMap(root, '.cache', 'calls.json')));
    assert.equal(callsJson(root, ['--project-indexer', '--no-build'], off).links, 39);
  } finally { cleanup(root); }
});

test('a copy that came with the repo is never run, nor one that git can’t speak for', posix, () => {
  const refuse = (root, how = { on: false }) => {
    const r = calls(root, ['--project-indexer'], how);
    assert.equal(r.code, 0);
    assert.match(r.out, /call links are off: the only scip-typescript here is node_modules\/\.bin\/scip-typescript, and git keeps it in the project, or can't say that it doesn't\. A program that comes with a repo is not run, also not with --project-indexer\./);
  };
  const own = withOwnIndexer({ tracked: ['node_modules'] });
  try {
    refuse(own.root);
    assert.equal(callsJson(own.root, ['--project-indexer', '--no-build']).links, 39, 'the one on PATH is still run');
  } finally { cleanup(own.root); }
  const noRepo = withOwnIndexer({ repo: false });
  try { refuse(noRepo.root); } finally { cleanup(noRepo.root); }
  // no git at all, and a git that fails
  const { root } = withOwnIndexer(), odd = fs.mkdtempSync(path.join(os.tmpdir(), 'floorplan-bin-'));
  try {
    refuse(root, { env: { PATH: odd } });
    fs.writeFileSync(path.join(odd, 'git'), '#!/bin/sh\nexit 128\n', { mode: 0o755 });
    refuse(root, { env: { PATH: odd } });
  } finally { cleanup(root); cleanup(odd); }
});

test('shippedWith: another spelling of node_modules, and a link to a file that git keeps', posix, () => {
  const { root } = withOwnIndexer(), git = (...a) => execFileSync('git', ['-C', root, ...a], { stdio: 'pipe' }), file = path.join(root, 'node_modules', '.bin', 'scip-typescript');
  try {
    assert.equal(shippedWith(root, [file]), false);
    // a disk that takes the two names for one opens this folder as node_modules
    git('update-index', '--add', '--cacheinfo', `100755,${execFileSync('git', ['-C', root, 'hash-object', '-w', file], { encoding: 'utf8' }).trim()},Node_Modules/.bin/scip-typescript`);
    assert.equal(shippedWith(root, [file]), true);
    git('rm', '-q', '--cached', 'Node_Modules/.bin/scip-typescript');
    assert.equal(shippedWith(root, [file]), false);
    fs.renameSync(file, path.join(root, 'tool.sh'));
    fs.symlinkSync('../../tool.sh', file);
    assert.equal(shippedWith(root, [file]), false);
    git('add', 'tool.sh');
    assert.equal(shippedWith(root, [file]), true);
  } finally { cleanup(root); }
});

test('the lookup on Windows: npm’s .cmd file stands for a script, which Node runs', () => {
  // only the lookup, with made-up folders: which program would be started, and with what
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'floorplan-test-')), other = fs.mkdtempSync(path.join(os.tmpdir(), 'floorplan-bin-'));
  const main = path.join('@toy', 'tool', 'main.js'), put = (...p) => { const f = path.join(...p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, '', { mode: 0o755 }); return f; };
  const find = (searchPath, more) => findIndexer({ root, name: 'tool', main, platform: 'win32', searchPath, ...more });
  try {
    assert.deepEqual(find(''), { program: null, args: [], left: null, why: null });
    put(other, 'global', 'tool.cmd');
    assert.equal(find(path.join(other, 'global')).program, null, 'a .cmd file without its script');
    const script = put(other, 'global', 'node_modules', main);
    assert.deepEqual(find(`relative;${path.join(other, 'none')};${path.join(other, 'global')}`), { program: process.execPath, args: [script], left: null, why: null });
    const exe = put(other, 'first', 'tool.exe');
    assert.deepEqual(find(`${path.join(other, 'first')};${path.join(other, 'global')}`).program, exe);
    // the project's own: found, and left alone; when asked for, no git repo means that nothing speaks for it
    const own = put(root, 'node_modules', '.bin', 'tool.cmd');
    const ownScript = put(root, 'node_modules', main);
    for (const fromProject of [false, true]) assert.deepEqual(find('', { fromProject }), { program: null, args: [], left: own, why: 'tracked' });
    execFileSync('git', ['init', '-q', root]);
    assert.deepEqual(find(''), { program: null, args: [], left: own, why: 'not-asked' });
    const got = find('', { fromProject: true });
    assert.deepEqual([got.program, path.resolve(got.args[0])], [process.execPath, ownScript]);
  } finally { cleanup(root); cleanup(other); }
});

test('what killed runs left behind goes away at the start of the next one', posix, () => {
  const root = toyShop(), put = (name) => { const f = inMap(root, '.cache', name); fs.writeFileSync(f, 'x'); return f; };
  try {
    const { pid: gone } = spawnSync(process.execPath, ['-e', '']);
    put(`index-${gone}.scip.tmp`);
    const old = put('index-1.scip.tmp'), ours = `index-${process.pid}.scip.tmp`;
    fs.utimesSync(old, new Date(0), new Date(0));
    put(ours); // a run that is still going
    calls(root, [], { on: false });
    assert.deepEqual(leftovers(root), [ours]);
  } finally { cleanup(root); }
});

test('--out, a scan that can’t be read, and an index that gives no link at all', posix, () => {
  const root = toyShop(), out = path.join(root, 'elsewhere');
  try {
    fs.cpSync(inMap(root), out, { recursive: true });
    assert.equal(callsJson(root, ['--out', out, '--no-build']).file, 'elsewhere/.cache/calls.json');
    assert.ok(fs.existsSync(path.join(out, '.cache', 'calls.json')));
    // every use is of something the index doesn't define
    const scip = path.join(bin, 'nothing.scip');
    fs.writeFileSync(scip, all(META, documentOf('src/cart.ts', ...Array.from({ length: 30 }, (_, i) => occurrence(SYMBOL, plainRange(i, 0, 1))))));
    const r = callsJson(root, ['--no-build'], { scip });
    assert.deepEqual([r.code, r.links, r.warnings.length], [0, 0, 1]);
    assert.match(r.report, /^ {2}! the index has 30 uses of names, and not one became a call link/m);
    for (const bad of ['{ "files": [', 'null', '{}']) {
      fs.writeFileSync(inMap(root, '.cache', 'scan.json'), bad);
      const { code, err } = calls(root);
      assert.equal(code, 1);
      assert.match(err, /^✗ The scan \(floorplan\/\.cache\/scan\.json\) can't be read\. Run refresh\.mjs/m, bad);
    }
  } finally { cleanup(root); }
});

// ---------- links that no longer hold ----------
test('a file in between that changed takes the links through it along, and leaves those that go straight', posix, () => {
  const root = toyName(), how = { scip: NAME_SCIP }, put = (p, text) => fs.writeFileSync(path.join(root, p), text), index = TOY_NAME['src/index.ts'];
  const refresh = () => { run('refresh.mjs', root, '--no-claude-md'); return readGraph(root); };
  try {
    assert.equal(calls(root, [], how).code, 0);
    assert.deepEqual(linksOn(readGraph(root)), NAME_LINKS);
    // house.ts uses doors.ts through index.ts. The two ends stay as they are, and the names now lead to windows.ts
    put('src/index.ts', index.replace('doors', 'windows'));
    const g = refresh(), through = NAME_LINKS.filter((l) => l.startsWith('src/house.ts') && l.includes('src/doors.ts'));
    assert.equal(through.length, 2);
    assert.deepEqual(linksOn(g), NAME_LINKS.filter((l) => !through.includes(l)));
    assert.deepEqual([g.meta.calls.stale, g.meta.calls.unknown], [{ files: 1, links: 2, projects: 0 }, ['src/doors.ts', 'src/house.ts', 'src/index.ts', 'src/lines.ts', 'src/paint.ts']]);
    // the same when the file in between is gone, or another one takes its place
    put('src/index.ts', index);
    assert.deepEqual(linksOn(refresh()), NAME_LINKS);
    fs.rmSync(path.join(root, 'src/index.ts'));
    assert.deepEqual(linksOn(refresh()), NAME_LINKS.filter((l) => !through.includes(l)));
    fs.mkdirSync(path.join(root, 'src/index'));
    put('src/index/index.ts', index.replace('./doors', '../windows'));
    assert.deepEqual(linksOn(refresh()), NAME_LINKS.filter((l) => !through.includes(l)));
  } finally { cleanup(root); }
});

test('a changed tsconfig.json makes every link doubtful', posix, () => {
  const root = toyName();
  try {
    assert.equal(calls(root, [], { scip: NAME_SCIP }).code, 0);
    fs.writeFileSync(path.join(root, 'tsconfig.json'), TOY_NAME['tsconfig.json'].replace('"strict"', '"baseUrl": ".", "strict"'));
    const out = run('refresh.mjs', root, '--no-claude-md'), g = readGraph(root);
    assert.deepEqual([g.calls, g.meta.calls.stale], [[], { files: 0, links: NAME_LINKS.length, projects: 1 }]);
    assert.deepEqual(g.meta.calls.unknown, Object.keys(TOY_NAME).filter((p) => p.endsWith('.ts')).sort(), 'every file');
    assert.match(out, new RegExp(`^CALLS {2}0 call links .* · 1 tsconfig\\.json changed since, so ${NAME_LINKS.length} links left out, .*: run calls\\.mjs to make them exact$`, 'm'));
  } finally { cleanup(root); }
});

test('a file with other line ends than the declarations count by has no links, and is named', posix, () => {
  assert.ok(TOY_NAME['src/lines.ts'].includes('\u2028'));
  const shifted = mapCalls(readIndex(NAME_INDEX), leavesOf(TOY_NAME), () => '.').links.filter(([a]) => a === 'src/lines.ts');
  assert.ok(shifted.length, 'read all the same, it would get links from the wrong lines');
  const root = toyName();
  try {
    const r = callsJson(root, [], { scip: NAME_SCIP });
    assert.deepEqual(r.files.notIndexed, ['src/lines.ts']);
    assert.deepEqual(readGraph(root).meta.calls.unknown, ['src/house.ts', 'src/lines.ts', 'src/paint.ts']);
    assert.equal(callsJson(root, [], { scip: NAME_SCIP }).upToDate, true, 'and is no reason to run again');
    // a carriage return alone, too
    fs.writeFileSync(path.join(root, 'src/doors.ts'), `// old\r${TOY_NAME['src/doors.ts']}`);
    assert.deepEqual(callsJson(root, ['--no-build'], { scip: NAME_SCIP }).files.notIndexed, ['src/doors.ts', 'src/lines.ts']);
  } finally { cleanup(root); }
});

test('a file that is saved while the indexer runs has no links, is named, and is read the next time', posix, () => {
  const root = toyName(), edits = path.join(root, 'src/doors.ts');
  try {
    const r = callsJson(root, [], { scip: NAME_SCIP, mode: 'edits', edits });
    assert.ok(r.files.notIndexed.includes('src/doors.ts'));
    assert.deepEqual(readGraph(root).meta.calls.unknown, ['src/doors.ts', 'src/house.ts', 'src/lines.ts', 'src/paint.ts']);
    const next = callsJson(root, [], { scip: NAME_SCIP });
    assert.deepEqual([next.upToDate, next.files.notIndexed], [false, ['src/lines.ts']]);
    // the map is still from the scan before, and a refresh is all it takes
    assert.match(next.report, /^CALLS .* 1 file changed since, so \d+ links left out, .*: run refresh\.mjs to read the files as they are now$/m);
    assert.match(run('refresh.mjs', root, '--no-claude-md'), new RegExp(`^CALLS {2}${NAME_LINKS.length} call links between declarations, 0 of them from test files$`, 'm'));
  } finally { cleanup(root); }
});

test('a changed file takes its links with it, at both ends, until calls.mjs runs again', posix, () => {
  const root = toyShop();
  try {
    assert.equal(calls(root).code, 0);
    // a line above everything moves each declaration, so an old link would point at the wrong one
    fs.writeFileSync(path.join(root, 'src/money.ts'), `export const first = () => 1;\n${TOY['src/money.ts']}`);
    const out = run('refresh.mjs', root, '--no-claude-md'), g = readGraph(root);
    // cart.spec.ts imports money.ts, so its links to files it doesn't import itself go too
    const kept = LINKS.filter((l) => !l.includes('src/money.ts') && (!l.startsWith('tests/cart.spec.ts') || l.includes(' > tests/cart.spec.ts ')));
    assert.match(out, new RegExp(`^CALLS {2}${kept.length} call links between declarations, \\d of them from test files · 1 file changed since, so ${LINKS.length - kept.length} links left out, by a best guess at which ones still hold: run calls\\.mjs to make them exact$`, 'm'));
    assert.deepEqual([g.calls.length, g.calls.some(([a, , b]) => a === 'src/money.ts' || b === 'src/money.ts'), g.meta.calls.stale], [kept.length, false, { files: 1, links: LINKS.length - kept.length, projects: 0 }]);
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
  assert.ok(callLines(view).length > 60 && callLines(view).length <= 100, `${callLines(view).length} lines`);
  assert.ok(cards.size <= 40, `${cards.size} cards`);
  assert.deepEqual([view.hidden, view.cut], [N - cards.size, N - cards.size]);
});

/** greet.ts with `names` as its functions and `rows` of [from, to, count] between them, on the toy shop's map. */
function greetWith(names, rows) {
  const G = structuredClone(graph), file = G.files.find((f) => f.p === 'src/greet.ts');
  file.s = names.map((n, i) => [n, 'function', i + 1, 0, '', i + 1, 1, 'aaaaaaaaaaaa']);
  G.calls = rows.map(([a, b, n = 1]) => [file.p, a, file.p, b, n]);
  return G;
}
const leftText = (view, G) => LEAF.left(G.files.find((f) => f.p === 'src/greet.ts'), view);

test('forty-one functions that share two helpers: lines are drawn, the most used first, and the page says what it left out', posix, async () => {
  const N = 41, names = [...Array.from({ length: N }, (_, i) => `part${i}`), 'one', 'two', 'alone'];
  const G = greetWith(names, Array.from({ length: N }, (_, i) => [[i, N], [i, N + 1, i === 40 ? 9 : 1]]).flat());
  const page = openPage(shop, { G }), view = await board(page, 'f:src/greet.ts'), lines = callLines(view);
  assert.equal(lines.length, 76, 'thirty-eight callers and both helpers');
  assert.ok(lines.some((e) => e.a.endsWith('#40') && e.w === 9));
  assert.deepEqual([view.hidden, view.cut], [4, 3]);
  assert.equal(leftText(view, G), 'This board shows the call links used most. 3 more declarations with call links are listed in the details panel. 1 more declaration has no connection of the kinds shown here; it\'s listed in the details panel.');
  // with "Calls" off nothing was cut, and nothing says that these are unused
  page.state.kinds.call = false;
  const off = await board(page, 'f:src/greet.ts');
  assert.deepEqual([off.cut, off.hidden], [0, 44]);
  assert.equal(leftText(off, G), "44 more declarations have no connection of the kinds shown here; they're listed in the details panel.");
  assert.equal(LEAF.left({ s: [['a', 'function', 1, 0, '']] }, { hidden: 3, cut: 0 }), "3 more exports aren't imported by name anywhere; they're listed in the details panel.");
  assert.equal(LEAF.left(undefined, { hidden: 0 }), '');
});

test('where a call line and an import line join the same two cards, the call line stays', posix, async () => {
  const page = openPage(shop), of = (view, k) => view.edges.filter((e) => e.k === k).map((e) => `${e.a} > ${e.b}`), view = await board(page, 'f:src/money.ts');
  assert.ok(of(view, 'call').length);
  assert.deepEqual(of(view, 'import').filter((x) => of(view, 'call').includes(x)), []);
  page.state.kinds.call = false;
  const off = await board(page, 'f:src/money.ts');
  assert.ok(of(off, 'import').some((x) => of(view, 'call').includes(x)), 'it is back when calls are not shown');
});

/** What 28-calls.js adds to the panel of an item, with a stand-in for window.Floorplan. */
function panelOf(G, item) {
  let section = null;
  const h = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const info = (id) => { const m = /^s:(.*)#(\d+)$/.exec(id), f = m && G.files.find((x) => x.p === m[1]); return m ? { type: 'symbol', f, name: f.s[+m[2]][0], path: m[1] } : { type: 'file' }; };
  const context = { document: { createElement: () => ({}), head: { appendChild() {} } }, window: { Floorplan: { graph: G, h, hk: h, info, addPanelSection: (kind, fn) => { section = fn; } } } };
  vm.runInNewContext(`${EXT_SRC}\n${fs.readFileSync(path.join(SKILL, 'assets', 'ui', '28-calls.js'), 'utf8')}`, context);
  return section && section(item);
}

test('the side panel of a declaration lists what uses it, what it uses, and the tests', posix, () => {
  const { html } = panelOf(graph, leafId(graph, 'src/cart.ts', 'Cart.total'));
  assert.deepEqual([...html.matchAll(/<h3>([^<]*) <span class="c">(\d+)/g)].map((m) => `${m[1]} ${m[2]}`), ['Called from 4', 'Calls 2', 'Called from tests 1']);
  assert.match(html, /data-call-test="[^"]*cart\.spec\.ts/);
  assert.equal(panelOf(graph, 'f:src/cart.ts'), '');
  assert.equal(panelOf(graph, leafId(graph, 'src/types.ts', 'Item')), '');
  const { calls: gone, ...rest } = graph;
  assert.equal(panelOf({ ...rest, meta: { ...graph.meta, calls: { on: false, why: 'none' } } }, 'f:src/cart.ts'), null, 'nothing is added without call links');
  // a name is free text
  const G = structuredClone(graph);
  G.files.find((f) => f.p === 'src/money.ts').s.forEach((s) => { s[0] = '<img src=x onerror=alert(1)>'; });
  assert.doesNotMatch(panelOf(G, leafId(G, 'src/cart.ts', 'Cart.total')).html, /<img/);
});

test('a declaration in a file whose links may be incomplete says so, on the panel and in query.mjs', posix, () => {
  const root = toyShop({ ...ARCH, nodes: [...ARCH.nodes, { id: 'shop.py', parent: 'shop', label: 'Jobs', lane: 'app', summary: 'Jobs.', paths: ['jobs/**'] }] }, { 'jobs/run.py': 'def run():\n    pass\n', 'jobs/old.js': 'export const old = 1;\n' });
  try {
    const missing = (g, p, name) => { const r = query(root, 'show', leafId(g, p, name)); return ['callers', 'callees', 'callsMissing'].filter((k) => k in r).map((k) => (k === 'callsMissing' ? r[k] : k)); };
    assert.deepEqual(missing(readGraph(root), 'src/tiny.ts', 'ping'), ['off']);
    assert.equal(calls(root).code, 0);
    fs.writeFileSync(path.join(root, 'src/money.ts'), `export const first = () => 1;\n${TOY['src/money.ts']}`);
    run('refresh.mjs', root, '--no-claude-md');
    const g = readGraph(root), NOTE = /call links of this file are out of date or missing, and running calls\.mjs/;
    assert.ok(g.meta.calls.unknown.includes('src/cart.ts') && !g.meta.calls.unknown.includes('src/tiny.ts'));
    assert.deepEqual(missing(g, 'src/money.ts', 'format'), ['unknown']);
    assert.deepEqual(missing(g, 'src/cart.ts', 'Cart.total'), ['unknown'], 'a file that called into it');
    assert.deepEqual(missing(g, 'src/tiny.ts', 'ping'), ['callers', 'callees']);
    assert.deepEqual([missing(g, 'jobs/run.py', 'run'), missing(g, 'jobs/old.js', 'old')], [['none'], ['none']]);
    assert.match(panelOf(g, leafId(g, 'src/money.ts', 'format')).html, NOTE);
    const total = panelOf(g, leafId(g, 'src/cart.ts', 'Cart.total')).html;
    assert.match(total, NOTE);
    assert.match(total, /<h3>Called from <span/, 'what is known is still listed');
    assert.doesNotMatch(panelOf(g, leafId(g, 'src/tiny.ts', 'pong')).html, NOTE);
    assert.deepEqual([panelOf(g, leafId(g, 'jobs/run.py', 'run')), panelOf(g, leafId(g, 'jobs/old.js', 'old'))], ['', '']);
    // also when no link at all is left
    assert.match(panelOf({ ...g, calls: [] }, leafId(g, 'src/money.ts', 'format')).html, NOTE);
  } finally { cleanup(root); }
});

test('a long list shows forty rows and a button for the rest', posix, () => {
  const G = greetWith(Array.from({ length: 64 }, (_, i) => `part${i}`), Array.from({ length: 63 }, (_, i) => [i, 63])), { html, bind } = panelOf(G, 's:src/greet.ts#63');
  const [shown, rest] = html.split('<div class="calls-rest" hidden>'), rowsIn = (s) => s.match(/class="row"/g).length;
  assert.deepEqual([rowsIn(shown), rowsIn(rest)], [40, 23]);
  assert.match(shown, /<button type="button" class="more calls-more" data-calls-more>Show 23 more<\/button>$/);
  let removed = false;
  const button = { nextElementSibling: { hidden: true }, remove() { removed = true; } };
  bind({ querySelectorAll: (q) => (q === '[data-calls-more]' ? [button] : []) });
  button.onclick();
  assert.deepEqual([button.nextElementSibling.hidden, removed], [false, true]);
});

test('a count that is not a number stays text on the panel and out of the lines', posix, async () => {
  const G = greetWith(['a', 'b'], [[0, 1, '9<img src=x>']]);
  assert.doesNotMatch(panelOf(G, 's:src/greet.ts#1').html, /<img/);
  assert.deepEqual(callLines(await board(openPage(shop, { G }), 'f:src/greet.ts')).map((e) => e.w), [0]);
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

test('the fixtures name nobody’s machine, and git keeps them as bytes', () => {
  for (const [name, index] of [['toy-shop', INDEX], ['toy-name', NAME_INDEX]]) {
    const text = index.toString('latin1');
    assert.deepEqual([...new Set(text.match(/file:\/\/[^\x00-\x1f]*/g) || [])].filter((u) => !u.startsWith(`file:///tmp/${name}`)), []);
    assert.doesNotMatch(text, /\/home\/|\/Users\/|C:\\/);
  }
  assert.match(fs.readFileSync(path.join(REPO, '.gitattributes'), 'utf8'), /^\*\.scip binary$/m);
});
