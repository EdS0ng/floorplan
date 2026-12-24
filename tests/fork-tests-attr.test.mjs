// fp2 (fork): tests as an attribute. On a map whose architecture.json declares "lanes" a test file is not a
// card: it belongs to the module it tests, is counted there, and its links are kept apart in graph.testLinks.
// A map without lanes is built exactly as before. Everything here is a made-up corner shop.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { SKILL, lib, makeProject, scanAndBuild, run, readJson, readGraph, cleanup } from './helpers.mjs';

const { TEST_PATTERNS, PLACED, testPredicate, readTests, testHomes, placeTests, countTests, splitTestLinks, attachTests, testLines } = await lib('tests.mjs');
const { compileGlob, globProblem } = await lib('common.mjs');
const { deriveLevels } = await lib('model.mjs');

// ---------- which files are tests ----------
test('the built-in patterns: the usual names for a test, and nothing that only sounds like one', () => {
  const isTest = testPredicate();
  const yes = [
    'web/orders/list.test.js', 'web/orders/list.spec.tsx', 'server/till.live.test.ts', 'list.test.mjs',
    'tests/checkout.js', 'tests/helpers/basket.js', 'server/test/till.js', 'web/orders/__tests__/list.js', 'spec/till_spec.rb', 'e2e/checkout.ts',
    'src/test/java/shop/TillTest.java', 'Tests/ShopTests/TillTests.swift', 'ShopTests/Till.swift', 'Shop.Tests/Till.cs',
    'server/test_till.py', 'server/till_test.py', 'server/conftest.py', 'server/till_test.go', 'lib/till_spec.rb', 'lib/till_test.rb',
  ];
  const no = [
    'web/orders/list.js', 'server/contest/entry.js', 'server/latest.js', 'server/attest.py', 'web/protest/sign.js', 'server/testing.js',
    'web/orders/list.test-data.ts', 'web/orders/list.stories.js', 'fixtures/orders.js', '__mocks__/bank.js', 'server/inspect.js', 'specs/till.js',
    'server/Contests/entry.cs', 'test.js', 'spec.rb', 'web/tests.js',
  ];
  for (const p of yes) assert.equal(isTest(p), true, p);
  for (const p of no) assert.equal(isTest(p), false, p);
  assert.equal(isTest(undefined), false);
  // every built-in pattern is one the build's own matcher accepts
  for (const g of TEST_PATTERNS) assert.equal(globProblem(g), null, g);
});

test('"tests.patterns" adds names to the built-in ones', () => {
  const isTest = testPredicate(['**/*.test-data.{ts,tsx}', 'samples'].map(compileGlob));
  for (const p of ['web/orders/list.test-data.ts', 'samples/orders.js', 'web/orders/list.test.js']) assert.equal(isTest(p), true, p);
  assert.equal(isTest('web/orders/list.js'), false);
});

test('the "tests" key: an object with a list of patterns, and only on a map with lanes', () => {
  const on = { on: true }, off = { on: false };
  assert.deepEqual(readTests({ nodes: [] }, off), { patterns: [], exclude: [], errors: [] });
  assert.deepEqual(readTests({ tests: { patterns: ['samples/**'] } }, on), { patterns: ['samples/**'], exclude: [], errors: [] });
  assert.deepEqual(readTests({ tests: {} }, on), { patterns: [], exclude: [], errors: [] });
  assert.deepEqual(readTests({ tests: { patterns: ['samples/**'] } }, off).errors, ['architecture.json has "tests", but declares no "lanes". Add "lanes" at the top level to use tests, or take it out.']);
  for (const bad of [null, [], 'samples/**', 3]) assert.deepEqual(readTests({ tests: bad }, on).errors, ['tests must be an object like { "patterns": ["**/*.test-data.ts"] }']);
  assert.deepEqual(readTests({ tests: { patterns: 'samples/**' } }, on), { patterns: [], exclude: [], errors: ['tests.patterns must be an array of strings'] });
  assert.deepEqual(readTests({ tests: { patterns: ['samples/**', 7] } }, on).errors, ['tests.patterns must be an array of strings']);
  assert.deepEqual(readTests({ tests: { exclude: ['app/tests/**'] } }, on), { patterns: [], exclude: ['app/tests/**'], errors: [] });
  assert.deepEqual(readTests({ tests: { exclude: [7] } }, on), { patterns: [], exclude: [], errors: ['tests.exclude must be an array of strings'] });
  assert.deepEqual(readTests({ tests: { pattern: ['samples/**'] } }, on).errors, ['tests.pattern is not something tests can hold: its keys are "patterns" and "exclude"']);
});

// product code in folders with a test-like name: an exam app
const EXAMS = {
  'src/app/tests/page.tsx': 'exams.pages', 'src/app/home.tsx': 'exams.pages', 'api/tests/routes.ts': 'exams.api', 'api/main.ts': 'exams.api',
  'src/LabTests/order.ts': 'exams.labs', 'src/LabTests/order.test.ts': 'exams.labs', 'packages/spec/src/parser.ts': 'exams.spec',
};
test('"tests.exclude" brings product code back that a built-in pattern took for a test', () => {
  const taken = Object.keys(EXAMS).filter(testPredicate());
  assert.deepEqual(taken, ['src/app/tests/page.tsx', 'api/tests/routes.ts', 'src/LabTests/order.ts', 'src/LabTests/order.test.ts', 'packages/spec/src/parser.ts']);
  const exclude = ['src/app/tests/**', 'api/tests/**', 'src/LabTests/order.ts', 'packages/spec/**'].map(compileGlob);
  assert.deepEqual(Object.keys(EXAMS).filter(testPredicate([], exclude)), ['src/LabTests/order.test.ts']);
  // it goes before "tests.patterns" too
  assert.equal(testPredicate(['api/**'].map(compileGlob), exclude)('api/tests/routes.ts'), false);
});

// ---------- which module a test belongs to ----------
const NODES = [
  { id: 'shop', label: 'Shop', kind: 'service' },
  { id: 'shop.orders', parent: 'shop', label: 'Orders', kind: 'feature' },
  { id: 'shop.orders.pages', parent: 'shop.orders', label: 'Order pages', kind: 'ui' },
  { id: 'shop.orders.api', parent: 'shop.orders', label: 'Order requests', kind: 'service' },
  { id: 'shop.catalog', parent: 'shop', label: 'Catalog', kind: 'service' },
  { id: 'tools', label: 'Tools', kind: 'script' },
  { id: 'bank', label: 'Bank', kind: 'external' },
];
/** placeTests on a little shop: `owners` is { path: node id }, `imports` a list of [from, to]. */
const place = (owners, imports = [], nodes = NODES) => {
  const owner = new Map(Object.entries(owners));
  const placed = placeTests({ nodes, levels: deriveLevels(nodes), files: Object.keys(owners).map((p) => ({ path: p })), owner, edges: imports.map(([from, to]) => ({ from, to, count: 1 })), isTest: testPredicate() });
  assert.deepEqual(Object.fromEntries(owner), owners, 'placeTests changes nothing');
  return Object.fromEntries(placed);
};

test('a test may belong to a module, or to a node of ours that has no smaller parts', () => {
  assert.deepEqual([...testHomes(NODES, deriveLevels(NODES))], ['shop.orders.pages', 'shop.orders.api', 'shop.catalog', 'tools']);
  // a module with modules in it is still a module
  const nested = [...NODES, { id: 'shop.orders.api.refunds', parent: 'shop.orders.api', label: 'Refunds', kind: 'service' }];
  assert.ok(testHomes(nested, deriveLevels(nested)).has('shop.orders.api'));
  assert.deepEqual([...testHomes(null, new Map())], []);
});

test("a glob always wins: a test file that a module's glob claims stays with that module", () => {
  const r = place({
    'web/orders/list.js': 'shop.orders.pages', 'web/orders/list.test.js': 'shop.orders.pages',
    'server/orders/routes.js': 'shop.orders.api', 'server/catalog/items.js': 'shop.catalog', 'server/catalog/items.spec.js': 'shop.catalog',
  }, [['web/orders/list.test.js', 'server/orders/routes.js'], ['web/orders/list.test.js', 'server/catalog/items.js']]);
  assert.deepEqual(r, {
    'web/orders/list.test.js': { node: 'shop.orders.pages', placed: 'glob', from: 'shop.orders.pages' },
    'server/catalog/items.spec.js': { node: 'shop.catalog', placed: 'glob', from: 'shop.catalog' },
  });
});

test('a test on no node, or on a node with smaller parts, goes to the module that owns most of the files it imports', () => {
  const owners = {
    'server/orders/routes.js': 'shop.orders.api', 'server/orders/totals.js': 'shop.orders.api', 'server/catalog/items.js': 'shop.catalog',
    'web/orders/list.js': 'shop.orders.pages', 'web/shell.js': 'shop', 'docs/notes.js': 'unassigned',
    'tests/checkout.test.js': 'unassigned', 'tests/helpers.js': 'unassigned', 'checks/shelves.test.js': 'shop', 'checks/vendors.test.js': 'bank',
  };
  const r = place(owners, [
    ['tests/checkout.test.js', 'server/orders/routes.js'], ['tests/checkout.test.js', 'server/orders/totals.js'], ['tests/checkout.test.js', 'server/catalog/items.js'],
    // none of these count: another test file, a file on a node with smaller parts, a file on no node, a file that is not on the map
    ['tests/checkout.test.js', 'tests/helpers.js'], ['tests/checkout.test.js', 'web/shell.js'], ['tests/checkout.test.js', 'docs/notes.js'], ['tests/checkout.test.js', 'elsewhere/gone.js'],
    ['checks/shelves.test.js', 'server/catalog/items.js'], ['checks/shelves.test.js', 'web/shell.js'],
    ['checks/vendors.test.js', 'web/orders/list.js'],
    // code that imports a test file says nothing about where the test belongs
    ['web/orders/list.js', 'tests/helpers.js'],
  ]);
  assert.deepEqual(r['tests/checkout.test.js'], { node: 'shop.orders.api', placed: 'imports', from: 'unassigned', files: 2, of: 3 });
  assert.deepEqual(r['checks/shelves.test.js'], { node: 'shop.catalog', placed: 'imports', from: 'shop', files: 1, of: 1 });
  assert.deepEqual(r['checks/vendors.test.js'], { node: 'shop.orders.pages', placed: 'imports', from: 'bank', files: 1, of: 1 }, 'an external node holds no tests');
  assert.equal(r['tests/helpers.js'].placed, 'directory', 'a helper that imports none of our code goes by its folder');
});

test('a test beside the file it is named after goes to the module of that file, whatever it imports', () => {
  const nodes = ['pay', 'db', 'other'].map((id) => ({ id, label: id, kind: 'service' }));
  const code = { 'pay/pay.ts': 'pay', 'pay/form.tsx': 'pay', 'pay/pay.py': 'pay', 'pay/pay.go': 'pay', 'pay/pay.rb': 'pay', 'db/a.ts': 'db', 'db/b.ts': 'db', 'db/pay.ts': 'db' };
  const at = (p, more = {}) => place({ ...code, ...more, [p]: 'unassigned' }, ['pay/pay.ts', 'db/a.ts', 'db/b.ts'].map((to) => [p, to]), nodes)[p];
  assert.deepEqual(at('pay/pay.test.ts'), { node: 'pay', placed: 'sibling', from: 'unassigned', subject: 'pay/pay.ts' });
  for (const [p, subject] of [
    ['pay/form.spec.tsx', 'pay/form.tsx'], ['pay/form.test.ts', 'pay/form.tsx'], ['pay/test_pay.py', 'pay/pay.py'], ['pay/pay_test.py', 'pay/pay.py'],
    ['pay/pay_test.go', 'pay/pay.go'], ['pay/pay_spec.rb', 'pay/pay.rb'], ['pay/__tests__/pay.test.ts', 'pay/pay.ts'], ['pay/__tests__/pay.ts', 'pay/pay.ts'],
  ]) assert.deepEqual([at(p).placed, at(p).subject], ['sibling', subject], p);
  // no file of that name beside it, one in another language, one a folder up from an ordinary folder: the imports decide
  for (const p of ['pay/till.test.ts', 'pay/pay.test.php', 'pay/tests/pay.test.ts']) assert.deepEqual([at(p).node, at(p).placed], ['db', 'imports'], p);
  // the same extension goes first, a glob still wins, and a subject no module owns says nothing
  assert.equal(at('pay/form.test.ts', { 'pay/form.ts': 'other' }).node, 'other');
  assert.equal(place({ ...code, 'pay/pay.test.ts': 'db' }, [], nodes)['pay/pay.test.ts'].placed, 'glob');
  assert.equal(at('pay/till.test.ts', { 'pay/till.ts': 'unassigned' }).placed, 'imports');
});

test('a test with more dots in its name goes by the closest name that exists beside it', () => {
  const nodes = ['pay', 'net', 'other'].map((id) => ({ id, label: id, kind: 'service' }));
  const code = { 'server/pay/rpc.ts': 'pay', 'shared/net/a.ts': 'net', 'shared/net/b.ts': 'net' };
  const at = (p, more = {}) => place({ ...code, ...more, [p]: 'unassigned' }, Object.keys(code).map((to) => [p, to]), nodes)[p];
  for (const p of ['server/pay/rpc.test.ts', 'server/pay/rpc.live.test.ts', 'server/pay/rpc.live.slow.test.ts', 'server/pay/__tests__/rpc.live.test.ts']) {
    assert.deepEqual(at(p), { node: 'pay', placed: 'sibling', from: 'unassigned', subject: 'server/pay/rpc.ts' }, p);
  }
  assert.equal(at('server/pay/rpc.live.test.ts', { 'server/pay/rpc.live.ts': 'other' }).subject, 'server/pay/rpc.live.ts', 'the exact name goes first');
  assert.equal(at('server/pay/__tests__/rpc.live.test.ts', { 'server/pay/rpc.live.ts': 'other', 'server/pay/__tests__/rpc.ts': 'pay' }).node, 'other', 'also when it is a folder up');
  for (const p of ['server/pay/rpcs.live.test.ts', 'server/pay/live.rpc.test.ts', 'server/pay/.rpc.test.ts']) assert.equal(at(p).placed, 'imports', p);
});

test('a guess by under half of the imports is marked weak, in the report and in the data, and listed first', () => {
  const owners = { 'server/orders/routes.js': 'shop.orders.api', 'server/orders/totals.js': 'shop.orders.api', 'server/catalog/items.js': 'shop.catalog', 'web/orders/list.js': 'shop.orders.pages', 'tools/seed.js': 'tools', 'tests/half.test.js': 'unassigned', 'tests/weak.test.js': 'unassigned' };
  for (let i = 0; i < 205; i++) owners[`checks/c${i}.test.js`] = 'unassigned';
  const { tests } = attach(owners, [
    ...['server/orders/routes.js', 'server/catalog/items.js'].map((to) => ['tests/half.test.js', to]),
    ...['server/orders/routes.js', 'server/orders/totals.js', 'server/catalog/items.js', 'web/orders/list.js', 'tools/seed.js'].map((to) => ['tests/weak.test.js', to]),
  ]);
  assert.equal(tests.report([])[1], '  tests/weak.test.js → shop.orders.api  (by imports, weak: 2 of the 5 files it imports)');
  const { placements } = tests.result([]);
  assert.deepEqual(placements[0], { file: 'tests/weak.test.js', node: 'shop.orders.api', placed: 'imports', from: 'unassigned', files: 2, of: 5, weak: true });
  assert.deepEqual(placements.filter((p) => 'weak' in p).length, 1, 'exactly half is not weak');
  assert.deepEqual(placements.slice(1, 3).map((p) => p.file), ['tests/half.test.js', 'checks/c0.test.js'], 'the others keep their order');
});

test('imports that tie: the nearer module wins, then the one declared first', () => {
  const owners = {
    'server/orders/routes.js': 'shop.orders.api', 'server/catalog/items.js': 'shop.catalog', 'web/orders/list.js': 'shop.orders.pages',
    'server/catalog/checks/both.test.js': 'unassigned', 'checks/both.test.js': 'unassigned',
  };
  const both = (from) => [[from, 'server/orders/routes.js'], [from, 'server/catalog/items.js']];
  const r = place(owners, [...both('server/catalog/checks/both.test.js'), ...both('checks/both.test.js')]);
  assert.deepEqual(r['server/catalog/checks/both.test.js'], { node: 'shop.catalog', placed: 'imports', from: 'unassigned', files: 1, of: 2 });
  // from the top folder both are as near, so the order in architecture.json decides
  assert.deepEqual(r['checks/both.test.js'], { node: 'shop.orders.api', placed: 'imports', from: 'unassigned', files: 1, of: 2 });
});

test('a test that imports none of our code goes to the module with the most code in the nearest folder that has any', () => {
  const r = place({
    'server/orders/routes.js': 'shop.orders.api', 'server/orders/refunds/a.js': 'shop.catalog', 'server/orders/refunds/b.js': 'shop.catalog',
    'web/orders/list.js': 'shop.orders.pages', 'web/orders/row.js': 'shop.orders.pages', 'web/orders/cell.js': 'shop.orders.pages',
    'scripts/seed.js': 'tools',
    'server/orders/__tests__/smoke.test.js': 'unassigned', 'server/test/all.test.js': 'unassigned', 'tests/smoke.test.js': 'unassigned', 'scripts/tests/seed.test.js': 'shop',
  });
  // code right in a folder counts before code deeper in it: routes.js, not the two files under refunds/
  assert.deepEqual(r['server/orders/__tests__/smoke.test.js'], { node: 'shop.orders.api', placed: 'directory', from: 'unassigned', dir: 'server/orders' });
  // nothing right in server/, so everything under it counts
  assert.deepEqual(r['server/test/all.test.js'], { node: 'shop.catalog', placed: 'directory', from: 'unassigned', dir: 'server' });
  assert.deepEqual(r['tests/smoke.test.js'], { node: 'shop.orders.pages', placed: 'directory', from: 'unassigned', dir: '' });
  assert.deepEqual(r['scripts/tests/seed.test.js'], { node: 'tools', placed: 'directory', from: 'shop', dir: 'scripts' });
});

test('a test that no rule can place stays where the globs left it, and says so', () => {
  // no module owns any code: the only code is on a node with smaller parts, and on no node
  const r = place({ 'web/shell.js': 'shop', 'docs/notes.js': 'unassigned', 'tests/smoke.test.js': 'unassigned', 'checks/shelves.test.js': 'shop' }, [['checks/shelves.test.js', 'web/shell.js']]);
  assert.deepEqual(r, {
    'tests/smoke.test.js': { node: 'unassigned', placed: 'none', from: 'unassigned' },
    'checks/shelves.test.js': { node: 'shop', placed: 'none', from: 'shop' },
  });
  assert.deepEqual(PLACED, ['glob', 'sibling', 'imports', 'directory', 'none']);
});

// ---------- counts and links ----------
test('test files leave files, loc and langs, and are counted as tests and testLoc all the way up', () => {
  const blank = () => ({ files: 0, loc: 0, langs: {}, repos: new Set() });
  const stats = new Map(['shop', 'shop.orders', 'shop.orders.api', 'shop.catalog', 'unassigned'].map((id) => [id, blank()]));
  const parentOf = (id) => ({ 'shop.orders': 'shop', 'shop.orders.api': 'shop.orders', 'shop.catalog': 'shop' })[id];
  const files = [
    { path: 'server/orders/routes.js', lang: 'javascript', loc: 40 }, { path: 'server/orders/routes.test.ts', lang: 'typescript', loc: 25 },
    { path: 'tests/checkout.test.js', lang: 'javascript', loc: 10 }, { path: 'server/catalog/items.js', lang: 'javascript', loc: 7 }, { path: 'tests/lost.test.js', lang: 'javascript', loc: 3 },
  ];
  const owner = new Map([['server/orders/routes.js', 'shop.orders.api'], ['server/orders/routes.test.ts', 'shop.orders.api'], ['tests/checkout.test.js', 'shop.orders.api'], ['server/catalog/items.js', 'shop.catalog'], ['tests/lost.test.js', 'unassigned']]);
  // the way build.mjs counts every file first
  for (const f of files) for (let id = owner.get(f.path); id; id = id === 'unassigned' ? null : parentOf(id)) { const s = stats.get(id); s.files++; s.loc += f.loc; s.langs[f.lang] = (s.langs[f.lang] || 0) + f.loc; }
  countTests(stats, files.filter((f) => /test/.test(f.path)), owner, parentOf);
  const got = Object.fromEntries([...stats].map(([id, s]) => [id, [s.files, s.loc, s.tests, s.testLoc, s.langs]]));
  assert.deepEqual(got, {
    shop: [2, 47, 2, 35, { javascript: 47 }],
    'shop.orders': [1, 40, 2, 35, { javascript: 40 }],
    'shop.orders.api': [1, 40, 2, 35, { javascript: 40 }],
    'shop.catalog': [1, 7, 0, 0, { javascript: 7 }],
    unassigned: [0, 0, 1, 3, {}],
  });
});

test('splitTestLinks moves every link with a test file at an end, whichever end, and keeps the order', () => {
  const graph = {
    files: [{ p: 'server/orders/routes.js' }, { p: 'server/orders/totals.js' }, { p: 'tests/checkout.test.js', t: 1 }, { p: 'tests/helpers.js', t: 1 }],
    links: [
      { a: 'f:server/orders/routes.js', b: 'f:server/orders/totals.js', k: 'import', w: 1 },
      { a: 'f:tests/checkout.test.js', b: 'f:server/orders/routes.js', k: 'import', w: 2, names: ['default'] },
      { a: 'f:server/orders/routes.js', b: 'n:bank', k: 'http', w: 1 },
      { a: 'f:tests/checkout.test.js', b: 'f:tests/helpers.js', k: 'import', w: 1 },
      { a: 'f:server/orders/totals.js', b: 'f:tests/helpers.js', k: 'import', w: 1 },
      { a: 'f:tests/checkout.test.js', b: 'n:bank', k: 'http', w: 1 },
      { a: 'n:shop', b: 'n:bank', k: 'call', w: 1 },
    ],
  };
  const all = graph.links.slice();
  assert.equal(splitTestLinks(graph), graph);
  assert.deepEqual(graph.links, [all[0], all[2], all[6]]);
  assert.deepEqual(graph.testLinks, [all[1], all[3], all[4], all[5]]);
  // with no test files it still leaves an empty list, so a reader never has to ask whether the key is there
  assert.deepEqual(splitTestLinks({ files: [{ p: 'a.js' }], links: [all[0]] }).testLinks, []);
});

// ---------- what the build asks for ----------
const globsAt = (list) => list.map(compileGlob);
const attach = (owners, imports = [], { on = true, arch = {}, nodes = NODES } = {}) => {
  const owner = new Map(Object.entries(owners));
  const files = Object.keys(owners).map((p) => ({ path: p, lang: 'javascript', loc: 2 }));
  const model = { on, levels: on ? deriveLevels(nodes) : new Map() };
  return { owner, tests: attachTests({ arch, model, nodes, files, owner, edges: imports.map(([from, to]) => ({ from, to })), globsAt }) };
};

test('on a map without lanes nothing happens: no test files, no fields, no report', () => {
  const { owner, tests } = attach({ 'server/orders/routes.js': 'shop.orders.api', 'tests/checkout.test.js': 'unassigned' }, [['tests/checkout.test.js', 'server/orders/routes.js']], { on: false });
  assert.equal(tests.on, false);
  assert.equal(owner.get('tests/checkout.test.js'), 'unassigned');
  assert.equal(tests.is('tests/checkout.test.js'), false);
  assert.deepEqual(tests.fileFields('tests/checkout.test.js'), {});
  assert.deepEqual([tests.errors, tests.warnings, tests.report([]), tests.result([])], [[], [], [], null]);
  const stats = new Map([['shop', { files: 1, loc: 2, langs: {} }]]);
  tests.intoStats(stats, () => undefined);
  assert.deepEqual(stats.get('shop'), { files: 1, loc: 2, langs: {} });
  assert.match(attach({}, [], { on: false, arch: { tests: {} } }).tests.errors[0], /declares no "lanes"/);
});

test('on a map with lanes: the owner of each test file, its fields, the TESTS lines and the --json data', () => {
  const { owner, tests } = attach({
    'server/orders/routes.js': 'shop.orders.api', 'server/orders/totals.js': 'shop.orders.api', 'server/orders/routes.test.js': 'shop.orders.api',
    'server/catalog/items.js': 'shop.catalog', 'samples/orders.js': 'unassigned', 'tests/checkout.test.js': 'unassigned', 'tests/smoke.test.js': 'shop',
  }, [['tests/checkout.test.js', 'server/orders/routes.js'], ['tests/checkout.test.js', 'server/catalog/items.js'], ['tests/checkout.test.js', 'server/orders/totals.js'], ['samples/orders.js', 'server/catalog/items.js']],
  { arch: { tests: { patterns: ['samples'] } } });
  assert.equal(tests.on, true);
  assert.deepEqual([tests.errors, tests.warnings], [[], []]);
  assert.deepEqual(['tests/checkout.test.js', 'tests/smoke.test.js', 'samples/orders.js', 'server/orders/routes.test.js'].map((p) => owner.get(p)), ['shop.orders.api', 'shop.orders.api', 'shop.catalog', 'shop.orders.api']);
  assert.deepEqual(tests.fileFields('tests/checkout.test.js'), { t: 1, placed: 'imports' });
  assert.deepEqual(tests.fileFields('server/orders/routes.test.js'), { t: 1, placed: 'glob' });
  assert.deepEqual(tests.fileFields('server/orders/routes.js'), {});
  assert.deepEqual([tests.is('samples/orders.js'), tests.is('server/catalog/items.js')], [true, false]);
  const links = [{ a: 'f:tests/checkout.test.js', b: 'f:server/orders/routes.js' }, { a: 'f:server/orders/routes.js', b: 'f:server/orders/totals.js' }, { a: 'f:samples/orders.js', b: 'n:bank' }];
  assert.deepEqual(tests.report(links), [
    'TESTS  4 of 4 test files placed (1 by glob, 2 by imports, 1 by directory) · 2 links kept off the map',
    '  samples/orders.js → shop.catalog  (by imports: 1 of the 1 file it imports)',
    '  tests/checkout.test.js → shop.orders.api  (by imports: 2 of the 3 files it imports)',
    '  tests/smoke.test.js → shop.orders.api  (by directory: the nearest code is in the top folder)',
  ]);
  assert.deepEqual(tests.result(links), {
    files: 4, placed: 4, by: { glob: 1, sibling: 0, imports: 2, directory: 1, none: 0 }, links: 2, folders: [],
    placements: [
      { file: 'samples/orders.js', node: 'shop.catalog', placed: 'imports', from: 'unassigned', files: 1, of: 1 },
      { file: 'tests/checkout.test.js', node: 'shop.orders.api', placed: 'imports', from: 'unassigned', files: 2, of: 3 },
      { file: 'tests/smoke.test.js', node: 'shop.orders.api', placed: 'directory', from: 'shop', dir: '' },
    ],
  });
  assert.deepEqual(attach({ 'server/orders/routes.js': 'shop.orders.api' }).tests.report([]), ['TESTS  0 test files']);
});

test('a sibling is counted in the TESTS line and not listed; folders that may hold product code are named', () => {
  const { tests } = attach({ 'server/orders/routes.js': 'shop.orders.api', 'server/orders/routes.test.js': 'unassigned', 'server/orders/__tests__/helper.js': 'unassigned' });
  assert.deepEqual(tests.report([]), [
    'TESTS  2 of 2 test files placed (1 by sibling, 1 by directory) · 0 links kept off the map',
    '  server/orders/__tests__/helper.js → shop.orders.api  (by directory: the nearest code is in server/orders/)',
  ]);
  assert.equal(tests.result([]).by.sibling, 1);
  assert.deepEqual(tests.fileFields('server/orders/routes.test.js'), { t: 1, placed: 'sibling' });

  const nodes = [...new Set(Object.values(EXAMS))].map((id) => ({ id, label: id, kind: 'service' }));
  const exams = (arch) => attach(EXAMS, [['api/main.ts', 'api/tests/routes.ts'], ['src/LabTests/order.test.ts', 'src/LabTests/order.ts']], { nodes, arch }).tests;
  const taken = exams({});
  assert.equal(taken.report([])[1], '  tests by folder name only: api/tests/ (1 file, used by code), src/app/tests/ (1 file), src/LabTests/ (1 file), packages/spec/ (1 file). Is any of it product code? List it in "tests.exclude".');
  assert.deepEqual(taken.result([]).folders[0], { folder: 'api/tests', files: 1, used: true });
  assert.match(taken.warnings.join('\n'), /node "exams\.spec" holds only test files \(1\)\..* If it is product code in a folder with a test-like name, list it in "tests\.exclude"\./);
  const fixed = exams({ tests: { exclude: ['src/app/tests/**', 'api/tests/**', 'src/LabTests/order.ts', 'packages/spec/**'] } });
  assert.deepEqual([fixed.warnings, fixed.report([])], [[], ['TESTS  1 of 1 test file placed (1 by glob) · 0 links kept off the map']]);
  // "tests.patterns" is the author's word, so nothing is asked about it
  assert.deepEqual(exams({ tests: { patterns: ['src/**', 'api/**', 'packages/**'] } }).result([]).folders, []);
});

test('testLines finds the TESTS lines of a report, and only those', () => {
  assert.deepEqual(testLines('LINKS  1\nTESTS  2 of 2\n  a → b\n  … and 5 more\nDESCRIPTIONS  x\n  y'), ['TESTS  2 of 2', '  a → b', '  … and 5 more']);
  assert.deepEqual([testLines('LINKS  1'), testLines('TESTS  0 test files')], [[], ['TESTS  0 test files']]);
});

test('a test that cannot be placed is a warning that names it, and a line in the report', () => {
  const { owner, tests } = attach({ 'web/shell.js': 'shop', 'tests/smoke.test.js': 'unassigned', 'checks/shelves.test.js': 'shop' });
  assert.deepEqual([owner.get('tests/smoke.test.js'), owner.get('checks/shelves.test.js')], ['unassigned', 'shop']);
  assert.deepEqual(tests.warnings, ['2 test files could not be placed: no module owns any code yet, so there is nothing to place them by. They stay where the globs left them: tests/smoke.test.js, checks/shelves.test.js']);
  assert.deepEqual(tests.report([]), [
    'TESTS  0 of 2 test files placed · 0 links kept off the map',
    '  tests/smoke.test.js  (not placed: it stays unassigned)',
    '  checks/shelves.test.js  (not placed: it stays on shop)',
  ]);
  assert.deepEqual(tests.fileFields('tests/smoke.test.js'), { t: 1, placed: 'none' });
});

test('a part whose globs claim only tests is a warning: on a map with lanes it would show up empty', () => {
  const nodes = [...NODES, { id: 'shop.checks', parent: 'shop', label: 'Checks', kind: 'test' }];
  const { tests } = attach({ 'server/orders/routes.js': 'shop.orders.api', 'server/orders/routes.test.js': 'shop.orders.api', 'tests/a.test.js': 'shop.checks', 'tests/b.test.js': 'shop.checks' }, [], { nodes });
  assert.deepEqual(tests.warnings, ['node "shop.checks" holds only test files (2). On a map with lanes a test is counted on the module it tests and is not drawn, so this part shows up empty: take it out, and its tests go to the modules they import.']);
  // a module that keeps the tests of the modules inside it is not empty
  const nested = [...NODES, { id: 'shop.orders.api.refunds', parent: 'shop.orders.api', label: 'Refunds', kind: 'service' }];
  assert.deepEqual(attach({ 'server/orders/refunds/back.js': 'shop.orders.api.refunds', 'server/orders/__tests__/all.test.js': 'shop.orders.api' }, [], { nodes: nested }).tests.warnings, []);
});

test('the report spells out 200 placements at most, and says where the rest are', () => {
  const owners = { 'server/orders/routes.js': 'shop.orders.api' };
  for (let i = 0; i < 205; i++) owners[`tests/t${String(i).padStart(3, '0')}.test.js`] = 'unassigned';
  const { tests } = attach(owners);
  const lines = tests.report([]);
  assert.equal(lines.length, 202);
  assert.equal(lines[0], 'TESTS  205 of 205 test files placed (205 by directory) · 0 links kept off the map');
  assert.equal(lines[201], '  … and 5 more: "tests.placements" in the output of build.mjs --check --json lists them all');
  assert.equal(tests.result([]).placements.length, 205, 'the --json result has all of them');
});

// ---------- end to end ----------
const LANES = [
  { id: 'web', label: 'Website', kind: 'ui' },
  { id: 'server', label: 'Server', kind: 'service' },
  { id: 'common', label: 'Shared code', kind: 'library' },
];
const CORNER_SHOP = {
  'package.json': JSON.stringify({ name: 'corner-shop', type: 'module', dependencies: { express: '^4.19.0' } }),
  'web/main.js': `import { listOrders } from './orders/list.js';\nlistOrders();\n`,
  'web/orders/list.js': `import { asMoney } from '../../common/money.js';\n/** Shows every order. */\nexport const listOrders = () => fetch('/api/orders').then((r) => r.json()).then((o) => o.map((x) => asMoney(x.total)));\n`,
  // next to its module, and claimed by the module's glob
  'web/orders/list.test.js': `import { listOrders } from './list.js';\nimport { asMoney } from '../../common/money.js';\nimport { items } from '../../server/catalog/items.js';\nimport { sampleOrders } from './list.stories.js';\nconsole.assert(listOrders && asMoney(100) === '1.00' && items().length && sampleOrders.length);\n`,
  // a test only because "tests.patterns" says so
  'web/orders/list.stories.js': `/** Orders to show in the gallery. */\nexport const sampleOrders = [{ total: 250 }];\n`,
  'server/main.js': `import express from 'express';\nimport orders from './orders/routes.js';\nimport { items } from './catalog/items.js';\nconst app = express();\napp.use('/api', orders);\napp.listen(3000, () => items());\n`,
  'server/orders/routes.js': `import { Router } from 'express';\nimport { orderTotal } from './totals.js';\nconst router = Router();\nrouter.get('/orders', async (req, res) => { res.json([{ total: orderTotal([5]) }]); });\nexport default router;\n`,
  'server/orders/totals.js': `import { asMoney } from '../../common/money.js';\n/** Adds up an order. */\nexport const orderTotal = (lines) => asMoney(lines.reduce((a, b) => a + b, 0));\n`,
  'server/catalog/items.js': `/** Everything on the shelves. */\nexport const items = () => ['tea', 'bread'];\n`,
  // on a domain that holds its files itself
  'server/catalog/items.spec.js': `import { items } from './items.js';\nconsole.assert(items().includes('tea'));\n`,
  'common/money.js': `/** Pence as pounds and pence. */\nexport const asMoney = (pence) => (pence / 100).toFixed(2);\n`,
  // a top-level tests folder that no node claims: one test of two modules, one that imports nothing, and a helper
  'tests/helpers.js': `/** A basket to test with. */\nexport const basket = () => [120, 80];\n`,
  'tests/checkout.test.js': `import router from '../server/orders/routes.js';\nimport { orderTotal } from '../server/orders/totals.js';\nimport { asMoney } from '../common/money.js';\nimport { basket } from './helpers.js';\nconsole.assert(router && orderTotal(basket()) === asMoney(200));\n`,
  'tests/smoke.test.js': `console.assert(1 + 1 === 2);\n`,
  // claimed by the glob of the system, which has smaller parts
  'checks/shelves.test.js': `import { items } from '../server/catalog/items.js';\nconsole.assert(items().length === 2);\n`,
  // on no node, and a test only by "tests.patterns"
  'samples/orders.js': `import { asMoney } from '../common/money.js';\n/** Orders to try things with. */\nexport const orders = [{ total: asMoney(250) }];\n`,
};
const CORNER_NODES = [
  { id: 'shop', label: 'Shop', kind: 'service', summary: 'The whole shop.', paths: ['checks/**'] },
  { id: 'shop.start', parent: 'shop', label: 'Starting up', kind: 'feature', role: 'root', summary: 'Where each side starts.' },
  { id: 'shop.start.web', parent: 'shop.start', label: 'Website start', lane: 'web', summary: 'Starts the website.', paths: ['web/main.js'] },
  { id: 'shop.start.server', parent: 'shop.start', label: 'Server start', lane: 'server', summary: 'Starts the server.', paths: ['server/main.js'] },
  { id: 'shop.orders', parent: 'shop', label: 'Orders', kind: 'feature', summary: 'Taking and listing orders.' },
  { id: 'shop.orders.pages', parent: 'shop.orders', label: 'Order pages', lane: 'web', summary: 'The order pages.', paths: ['web/orders/**'] },
  { id: 'shop.orders.api', parent: 'shop.orders', label: 'Order requests', lane: 'server', kind: 'feature', summary: 'Answers order requests.', paths: ['server/orders/**'] },
  { id: 'shop.catalog', parent: 'shop', label: 'Catalog', lane: 'server', summary: 'What is on the shelves.', paths: ['server/catalog/**'] },
  { id: 'shop.kit', parent: 'shop', label: 'Kit', kind: 'library', role: 'shared', summary: 'Helpers every side uses.' },
  { id: 'shop.kit.money', parent: 'shop.kit', label: 'Money', lane: 'common', summary: 'Prices as text.', paths: ['common/**'] },
];
const CORNER_ARCH = {
  project: { name: 'Corner shop', summary: 'A made-up shop.' },
  lanes: LANES,
  tests: { patterns: ['samples/**', '**/*.stories.js'] },
  nodes: CORNER_NODES,
};
const TEST_FILES = {
  'web/orders/list.test.js': ['shop.orders.pages', 'glob'],
  'web/orders/list.stories.js': ['shop.orders.pages', 'glob'],
  'server/catalog/items.spec.js': ['shop.catalog', 'glob'],
  'tests/checkout.test.js': ['shop.orders.api', 'imports'],
  'checks/shelves.test.js': ['shop.catalog', 'imports'],
  'samples/orders.js': ['shop.kit.money', 'imports'],
  'tests/helpers.js': ['shop.orders.api', 'directory'],
  'tests/smoke.test.js': ['shop.orders.api', 'directory'],
};
const writeArch = (root, arch) => fs.writeFileSync(path.join(root, 'floorplan', 'architecture.json'), JSON.stringify(arch));
const query = (root, ...args) => JSON.parse(execFileSync(process.execPath, [path.join(root, 'floorplan', 'query.mjs'), ...args], { encoding: 'utf8' }));
const linkText = (l) => `${l.a} > ${l.b} ${l.k}`;
/** build.mjs on a project that should fail: what it printed, and its JSON result. */
const failedBuild = (root) => {
  let printed = '';
  try { run('build.mjs', root, '--no-claude-md'); assert.fail('the build should have failed'); } catch (e) { assert.equal(e.status, 1); printed = e.stdout; }
  let result;
  try { run('build.mjs', root, '--no-claude-md', '--json'); } catch (e) { result = JSON.parse(e.stdout); }
  return { printed, result };
};

let shop, graph, output, html;
before(() => {
  shop = makeProject(CORNER_SHOP, { arch: CORNER_ARCH });
  output = scanAndBuild(shop);
  graph = readGraph(shop);
  html = fs.readFileSync(path.join(shop, 'floorplan', 'index.html'), 'utf8');
});
after(() => cleanup(shop));

test('a map with lanes: every test file is flagged, sits on a module, and says how it got there', () => {
  assert.doesNotMatch(output, /✗|error\(s\)|warning\(s\)/);
  assert.equal(graph.meta.counts.unassigned, 0, 'tests/ and samples/ are on no node, and still nothing is unassigned');
  assert.ok(!graph.nodes.some((n) => n.id === 'unassigned'));
  const flagged = Object.fromEntries(graph.files.filter((f) => f.t).map((f) => [f.p, [f.n, f.placed]]));
  assert.deepEqual(flagged, TEST_FILES);
  for (const f of graph.files) {
    if (f.p in TEST_FILES) assert.equal(f.t, 1, f.p);
    else assert.ok(!('t' in f) && !('placed' in f), `${f.p} is code`);
  }
  // the code is where its globs put it
  assert.deepEqual(Object.fromEntries(graph.files.filter((f) => !f.t).map((f) => [f.p, f.n])), {
    'common/money.js': 'shop.kit.money', 'server/catalog/items.js': 'shop.catalog', 'server/main.js': 'shop.start.server',
    'server/orders/routes.js': 'shop.orders.api', 'server/orders/totals.js': 'shop.orders.api', 'web/main.js': 'shop.start.web', 'web/orders/list.js': 'shop.orders.pages',
  });
});

test('a map with lanes: the links with a test file at an end are in graph.testLinks, and none of them is in graph.links', () => {
  const isTestEnd = (id) => id.startsWith('f:') && id.slice(2) in TEST_FILES;
  assert.deepEqual(graph.links.filter((l) => isTestEnd(l.a) || isTestEnd(l.b)), []);
  assert.ok(graph.testLinks.every((l) => isTestEnd(l.a) || isTestEnd(l.b)));
  assert.deepEqual(graph.links.map(linkText).sort(), [
    'f:server/main.js > f:server/catalog/items.js import',
    'f:server/main.js > f:server/orders/routes.js import',
    'f:server/orders/routes.js > f:server/orders/totals.js import',
    'f:server/orders/totals.js > f:common/money.js import',
    'f:web/main.js > f:web/orders/list.js import',
    'f:web/orders/list.js > f:common/money.js import',
    'f:web/orders/list.js > f:server/orders/routes.js http',
  ]);
  assert.deepEqual(graph.testLinks.map(linkText).sort(), [
    'f:checks/shelves.test.js > f:server/catalog/items.js import',
    'f:samples/orders.js > f:common/money.js import',
    'f:server/catalog/items.spec.js > f:server/catalog/items.js import',
    'f:tests/checkout.test.js > f:common/money.js import',
    'f:tests/checkout.test.js > f:server/orders/routes.js import',
    'f:tests/checkout.test.js > f:server/orders/totals.js import',
    'f:tests/checkout.test.js > f:tests/helpers.js import',
    'f:web/orders/list.test.js > f:common/money.js import',
    'f:web/orders/list.test.js > f:server/catalog/items.js import',
    'f:web/orders/list.test.js > f:web/orders/list.js import',
    'f:web/orders/list.test.js > f:web/orders/list.stories.js import',
  ]);
  // a test link has the shape of any other link
  assert.deepEqual(graph.testLinks.find((l) => l.a === 'f:tests/checkout.test.js' && l.b === 'f:server/orders/totals.js'), { a: 'f:tests/checkout.test.js', b: 'f:server/orders/totals.js', k: 'import', w: 1, names: ['orderTotal'] });
  assert.match(output, /^LINKS  18 \(import 17, http 1\)$/m, 'the LINKS line counts them all: 7 on the map and 11 kept apart');
});

test('a map with lanes: a link between two modules that only tests back is gone, and one that code also backs stays', () => {
  // the order pages reach the catalog only from list.test.js, and the money module from list.js as well
  const pages = query(shop, 'show', 'shop.orders.pages');
  assert.deepEqual(pages.dependsOn.map((d) => [d.id, d.via, d.weight]), [['n:shop.kit.money', 'import', 1], ['n:shop.orders.api', 'http', 1]]);
  assert.deepEqual(pages.usedBy.map((d) => d.id), ['n:shop.start.web']);
  // the catalog is used by the server start, not by the three tests that import it
  assert.deepEqual(query(shop, 'show', 'shop.catalog').usedBy.map((d) => [d.id, d.weight]), [['n:shop.start.server', 1]]);
  // and no chain of imports runs through a test
  assert.equal(query(shop, 'path', 'shop.orders.pages', 'shop.catalog').found, false);
});

test('a map with lanes: every node counts its tests apart from its files, all the way up', () => {
  const stats = Object.fromEntries(graph.nodes.map((n) => [n.id, [n.stats.files, n.stats.tests, n.stats.loc, n.stats.testLoc]]));
  const loc = (...paths) => paths.reduce((sum, p) => sum + graph.files.find((f) => f.p === p).loc, 0);
  assert.deepEqual(stats, {
    shop: [7, 8, loc('web/main.js', 'web/orders/list.js', 'server/main.js', 'server/orders/routes.js', 'server/orders/totals.js', 'server/catalog/items.js', 'common/money.js'), loc(...Object.keys(TEST_FILES))],
    'shop.start': [2, 0, loc('web/main.js', 'server/main.js'), 0],
    'shop.start.web': [1, 0, loc('web/main.js'), 0],
    'shop.start.server': [1, 0, loc('server/main.js'), 0],
    'shop.orders': [3, 5, loc('web/orders/list.js', 'server/orders/routes.js', 'server/orders/totals.js'), loc('web/orders/list.test.js', 'web/orders/list.stories.js', 'tests/checkout.test.js', 'tests/helpers.js', 'tests/smoke.test.js')],
    'shop.orders.pages': [1, 2, loc('web/orders/list.js'), loc('web/orders/list.test.js', 'web/orders/list.stories.js')],
    'shop.orders.api': [2, 3, loc('server/orders/routes.js', 'server/orders/totals.js'), loc('tests/checkout.test.js', 'tests/helpers.js', 'tests/smoke.test.js')],
    'shop.catalog': [1, 2, loc('server/catalog/items.js'), loc('server/catalog/items.spec.js', 'checks/shelves.test.js')],
    'shop.kit': [1, 1, loc('common/money.js'), loc('samples/orders.js')],
    'shop.kit.money': [1, 1, loc('common/money.js'), loc('samples/orders.js')],
  });
  for (const n of graph.nodes) assert.equal(Object.values(n.stats.langs).reduce((a, b) => a + b, 0), n.stats.loc, `${n.id}: langs add up to loc`);
  // the map as a whole still covers every file
  assert.equal(graph.meta.counts.files, 15);
});

test('a map with lanes: the build report has a TESTS line, and a line for each test that was placed by a guess', () => {
  const lines = output.split('\n');
  const at = lines.findIndex((l) => l.startsWith('TESTS'));
  assert.deepEqual(lines.slice(at, at + 7), [
    'TESTS  8 of 8 test files placed (3 by glob, 3 by imports, 2 by directory) · 11 links kept off the map',
    '  tests by folder name only: tests/ (1 file). Is any of it product code? List it in "tests.exclude".',
    '  checks/shelves.test.js → shop.catalog  (by imports: 1 of the 1 file it imports)',
    '  samples/orders.js → shop.kit.money  (by imports: 1 of the 1 file it imports)',
    '  tests/checkout.test.js → shop.orders.api  (by imports: 2 of the 3 files it imports)',
    '  tests/helpers.js → shop.orders.api  (by directory: the nearest code is in the top folder)',
    '  tests/smoke.test.js → shop.orders.api  (by directory: the nearest code is in the top folder)',
  ]);
  assert.match(lines[at + 7], /^LEAVES/);
  assert.match(lines[at - 1], /^LINKS/);
  // --check prints it too, and --json carries the same facts as data
  assert.match(run('build.mjs', shop, '--check'), /^TESTS  8 of 8 test files placed/m);
  const result = JSON.parse(run('build.mjs', shop, '--no-claude-md', '--json'));
  assert.deepEqual({ ...result.tests, placements: result.tests.placements.map((p) => [p.file, p.node, p.placed, p.from]) }, {
    files: 8, placed: 8, by: { glob: 3, sibling: 0, imports: 3, directory: 2, none: 0 }, links: 11, folders: [{ folder: 'tests', files: 1, used: false }],
    placements: [
      ['checks/shelves.test.js', 'shop.catalog', 'imports', 'shop'],
      ['samples/orders.js', 'shop.kit.money', 'imports', 'unassigned'],
      ['tests/checkout.test.js', 'shop.orders.api', 'imports', 'unassigned'],
      ['tests/helpers.js', 'shop.orders.api', 'directory', 'unassigned'],
      ['tests/smoke.test.js', 'shop.orders.api', 'directory', 'unassigned'],
    ],
  });
  assert.match(result.report, /^TESTS  8 of 8/m);
  // refresh.mjs passes every one of them on
  const refreshed = run('refresh.mjs', shop, '--no-claude-md').split('\n'), from = refreshed.findIndex((l) => l.startsWith('TESTS'));
  assert.deepEqual(refreshed.slice(from, from + 7), lines.slice(at, at + 7));
});

test('a map with lanes: query.mjs show returns the tests of a node, apart from its files', () => {
  const api = query(shop, 'show', 'shop.orders.api');
  assert.deepEqual(api.size, { files: 2, loc: graph.nodes.find((n) => n.id === 'shop.orders.api').stats.loc });
  assert.deepEqual(api.files.map((f) => f.id).sort(), ['f:server/orders/routes.js', 'f:server/orders/totals.js']);
  assert.deepEqual({ ...api.tests, files: api.tests.files.map((f) => [f.id, f.placed]).sort() }, {
    count: 3, loc: graph.nodes.find((n) => n.id === 'shop.orders.api').stats.testLoc,
    files: [['f:tests/checkout.test.js', 'imports'], ['f:tests/helpers.js', 'directory'], ['f:tests/smoke.test.js', 'directory']],
  });
  assert.deepEqual(Object.keys(api.tests.files[0]).sort(), ['description', 'id', 'name', 'placed']);
  // a node above counts and lists the tests of everything in it; a node with none says so
  const orders = query(shop, 'show', 'shop.orders');
  assert.deepEqual([orders.tests.count, orders.tests.files.length, orders.files.length], [5, 5, 3]);
  assert.deepEqual(query(shop, 'show', 'shop.start.web').tests, { count: 0, loc: 0, files: [] });
  // a test file says that it is one, where it belongs and how it got there
  const checkout = query(shop, 'show', 'tests/checkout.test.js');
  assert.deepEqual([checkout.test, checkout.placed, checkout.module.id], [true, 'imports', 'n:shop.orders.api']);
  const routes = query(shop, 'show', 'server/orders/routes.js');
  assert.ok(!('test' in routes) && !('placed' in routes));
});

test('a map with lanes: Health and Screens read the links before the test links leave', async () => {
  // in build.mjs the move comes after all three readers, and before graph.json is written
  const src = fs.readFileSync(path.join(SKILL, 'scripts', 'build.mjs'), 'utf8');
  const at = (text) => { const i = src.indexOf(text); assert.ok(i >= 0, text); return i; };
  const split = at('splitTestLinks(graph);');
  for (const reader of ['buildHealth({ graph, scan, arch, root })', 'buildScreens({ graph, scan, arch, root })', 'buildPlanHealth({ graph, scan })']) assert.ok(at(reader) < split, `${reader} runs first`);
  assert.ok(split < at("fs.writeFileSync(path.join(outDir, 'graph.json')"), 'and graph.json is written after');

  // A screen that reaches a request only through a file "tests.patterns" calls a test: Screens can only know
  // about the request if it read the link from the page to that file, which is a test link.
  const root = makeProject({
    'package.json': JSON.stringify({ name: 'corner-shop', type: 'module', dependencies: { express: '^4.19.0', react: '^18.3.0', 'react-router-dom': '^6.0.0' } }),
    'web/main.jsx': `import { createBrowserRouter } from 'react-router-dom';\nimport OrdersPage from './orders/page.jsx';\nexport const router = createBrowserRouter([\n  { path: '/orders', element: <OrdersPage /> },\n]);\n`,
    'web/orders/page.jsx': `import { loadSamples } from '../../samples/orders.js';\n/** The orders page. */\nexport default function OrdersPage() { return <button onClick={() => loadSamples()}>Samples</button>; }\n`,
    'samples/orders.js': `/** Orders to try things with. */\nexport const loadSamples = () => fetch('/api/samples').then((r) => r.json());\n`,
    'server/main.js': `import express from 'express';\nconst app = express();\napp.get('/api/samples', async (req, res) => { res.json([{ total: 1 }]); });\napp.listen(3000);\n`,
  }, { arch: {
    project: { name: 'Corner shop', summary: 'A made-up shop.' },
    lanes: LANES,
    tests: { patterns: ['samples/**'] },
    nodes: [
      { id: 'shop', label: 'Shop', kind: 'service', summary: 'The whole shop.' },
      { id: 'shop.pages', parent: 'shop', label: 'Pages', lane: 'web', summary: 'The pages.', paths: ['web/**'] },
      { id: 'shop.server', parent: 'shop', label: 'Server', lane: 'server', summary: 'Answers requests.', paths: ['server/**'] },
    ],
  } });
  try {
    scanAndBuild(root);
    const g = readGraph(root);
    assert.deepEqual(g.testLinks.map(linkText), ['f:web/orders/page.jsx > f:samples/orders.js import', 'f:samples/orders.js > f:server/main.js http']);
    assert.deepEqual(g.links.map(linkText), ['f:web/main.jsx > f:web/orders/page.jsx import']);
    const behind = (screens) => screens.map((sc) => [sc.url, sc.behind.map((x) => x.id)]);
    assert.deepEqual(behind(g.screens), [['/orders', ['f:web/orders/page.jsx', 'f:samples/orders.js', 'r:0', 'f:server/main.js']]]);
    // run again here: on the links that are left they find less, and on all of them they find what the build found
    const { buildHealth } = await lib('health.mjs');
    const { buildScreens } = await lib('screens.mjs');
    const scan = readJson(path.join(root, 'floorplan', '.cache', 'scan.json'));
    const arch = readJson(path.join(root, 'floorplan', 'architecture.json'));
    const { health, screens, testLinks, ...rest } = g;
    const again = (fn, links) => JSON.parse(JSON.stringify(fn({ graph: { ...rest, links }, scan, arch, root })));
    assert.deepEqual(behind(again(buildScreens, g.links)), [['/orders', ['f:web/orders/page.jsx']]]);
    assert.deepEqual(again(buildScreens, [...g.links, ...testLinks]), screens);
    assert.ok(health.issues.length > 0);
    assert.deepEqual(again(buildHealth, [...g.links, ...testLinks]), health);
  } finally { cleanup(root); }
  // and on the shop above
  const scan = readJson(path.join(shop, 'floorplan', '.cache', 'scan.json'));
  const { buildHealth } = await lib('health.mjs');
  const { health, screens, testLinks, ...rest } = graph;
  assert.deepEqual(JSON.parse(JSON.stringify(buildHealth({ graph: { ...rest, links: [...graph.links, ...testLinks] }, scan, arch: CORNER_ARCH, root: shop }))), health);
});

// The viewer has no browser tests, so its model, its search list and its card footer are run here, on the graph.
const pageScripts = (page) => [...page.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
const viewerPart = (from, to) => { const a = html.indexOf(from), b = html.indexOf(to, a); assert.ok(a >= 0 && b > a, `${from} … ${to}`); return html.slice(a, b); };
const viewerModel = () => {
  const src = [
    'const dirname = (p) => p.includes(\'/\') ? p.slice(0, p.lastIndexOf(\'/\')) : \'\';',
    'const plural = (n, w) => `${n} ${w}${n === 1 ? \'\' : \'s\'}`;',
    'const symIcon = () => \'function\';',
    fs.readFileSync(path.join(SKILL, 'assets', 'leaves-ext.js'), 'utf8'), 'const Leaf = floorplanLeaves();',
    viewerPart('// ======================= model =======================', 'const chainCache'),
    viewerPart('function cardFoot(item) {', '/** Extra height a card needs'),
    viewerPart('const index = [', 'const pal = '),
    '({ parentOf, kids, files, dirs, index, cardFoot })',
  ].join('\n');
  const info = (item) => ({ type: 'node', n: graph.nodes.find((n) => n.id === item.slice(2)) });
  return vm.runInNewContext(src, { G: graph, info, statsOf: (item) => info(item).n.stats, recentOf: () => null, recentIn: new Map(), recentLabel: () => '', planned: { marks: new Map() }, h: (s) => `<${s}>` });
};

test('a map with lanes: the viewer keeps test files off every board and out of the search, and still knows them', () => {
  const v = viewerModel();
  // (through JSON, because the page's lists come from another realm)
  const kids = JSON.parse(JSON.stringify([...v.kids]));
  const cards = Object.fromEntries(kids.map(([parent, list]) => [parent, list.filter((k) => k.startsWith('f:')).map((k) => k.slice(2))]).filter(([, list]) => list.length));
  assert.deepEqual(cards, {
    'n:shop.start.web': ['web/main.js'], 'n:shop.start.server': ['server/main.js'], 'n:shop.orders.pages': ['web/orders/list.js'],
    'n:shop.orders.api': ['server/orders/routes.js', 'server/orders/totals.js'], 'n:shop.catalog': ['server/catalog/items.js'], 'n:shop.kit.money': ['common/money.js'],
  });
  for (const p of Object.keys(TEST_FILES)) {
    assert.ok(!v.parentOf.has('f:' + p), `${p} is on no board`);
    assert.ok(v.files.has(p), `${p} can still be named by a flow, a health issue or an answer`);
    assert.ok(!v.index.some((x) => x.path === p), `${p} and what is in it are not in the search`);
  }
  // the exports of code are in the search, the exports of tests are not
  assert.ok(v.index.some((x) => x.id.startsWith('s:server/orders/totals.js#')));
  assert.ok(!v.index.some((x) => x.id.startsWith('s:tests/helpers.js#') || x.id.startsWith('s:samples/orders.js#')));
  assert.equal(v.index.filter((x) => x.kind === 'file').length, 7);
});

test('a map with lanes: a card says how many tests the part has, through the escaping helper', () => {
  const v = viewerModel();
  // h is a stand-in here that wraps what it is given, to show that the count goes through it
  assert.equal(v.cardFoot('n:shop.orders.api'), '<div class="foot"><span class="meta">2 files · <3 tests></span></div>');
  assert.equal(v.cardFoot('n:shop.orders'), '<div class="foot"><span class="meta">2 modules · <5 tests></span></div>');
  assert.equal(v.cardFoot('n:shop.kit.money'), '<div class="foot"><span class="meta">1 file · <1 test></span></div>');
  assert.equal(v.cardFoot('n:shop.start.web'), '<div class="foot"><span class="meta">1 file</span></div>', 'no tests, no count');
  assert.equal(html.match(/\/\/ fp2: the tests of this part and of the parts in it/g)?.length, 1);
});

test('a map with lanes: every script of the page still parses', () => {
  const scripts = pageScripts(html);
  assert.ok(scripts.length >= 3);
  for (const code of scripts) assert.doesNotThrow(() => new vm.Script(code));
});

// ---------- a map without lanes ----------
test('a map without lanes builds as before: test files are cards, their links are links, and nothing says "tests"', () => {
  const nodes = CORNER_NODES.map(({ lane, role, kind, ...n }) => ({ ...n, kind: kind || { web: 'ui', server: 'service', common: 'library' }[lane] }));
  const root = makeProject(CORNER_SHOP, { arch: { project: CORNER_ARCH.project, nodes } });
  try {
    const out = scanAndBuild(root);
    const g = readGraph(root);
    assert.doesNotMatch(out, /^TESTS/m);
    assert.ok(!('testLinks' in g));
    assert.equal(g.links.length, 18);
    assert.match(out, /^LINKS  18 \(import 17, http 1\)$/m);
    for (const f of g.files) assert.ok(!('t' in f) && !('placed' in f), f.p);
    for (const n of g.nodes) assert.deepEqual(Object.keys(n.stats).sort(), ['files', 'langs', 'loc', 'repos'], n.id);
    // the files are where the globs put them, and the ones no glob claims are unassigned
    const owner = Object.fromEntries(g.files.map((f) => [f.p, f.n]));
    assert.deepEqual([owner['web/orders/list.test.js'], owner['checks/shelves.test.js'], owner['tests/checkout.test.js'], owner['samples/orders.js']], ['shop.orders.pages', 'shop', 'unassigned', 'unassigned']);
    assert.equal(g.meta.counts.unassigned, 4);
    assert.equal(g.nodes.find((n) => n.id === 'shop.orders.pages').stats.files, 3);
    const result = JSON.parse(run('build.mjs', root, '--no-claude-md', '--json'));
    assert.ok(!('tests' in result));
    const pages = query(root, 'show', 'shop.orders.pages');
    assert.ok(!('tests' in pages));
    assert.deepEqual(pages.files.map((f) => f.id).sort(), ['f:web/orders/list.js', 'f:web/orders/list.stories.js', 'f:web/orders/list.test.js']);
    assert.ok(pages.dependsOn.some((d) => d.id === 'n:shop.catalog'), 'the link that only a test backs is drawn, as before');
    assert.ok(!('test' in query(root, 'show', 'tests/checkout.test.js')));
  } finally { cleanup(root); }
});

test('"tests" on a map without lanes stops the build, and says what to add', () => {
  const nodes = CORNER_NODES.map(({ lane, role, kind, ...n }) => ({ ...n, kind: kind || 'service' }));
  const root = makeProject(CORNER_SHOP, { arch: { project: CORNER_ARCH.project, tests: CORNER_ARCH.tests, nodes } });
  try {
    run('scan.mjs', root);
    const { printed, result } = failedBuild(root);
    const message = 'architecture.json has "tests", but declares no "lanes". Add "lanes" at the top level to use tests, or take it out.';
    assert.deepEqual(result.errors, [message]);
    assert.ok(printed.includes(`  - ${message}`));
    assert.ok(!fs.existsSync(path.join(root, 'floorplan', 'graph.json')));
  } finally { cleanup(root); }
});

// ---------- mistakes and leftovers on a map with lanes ----------
test('a map with lanes: "tests.exclude" puts product code back on the boards, with its links, and a bad glob in it is named', () => {
  const arch = { ...CORNER_ARCH, tests: { ...CORNER_ARCH.tests, exclude: ['server/tests/**'] }, nodes: [...CORNER_NODES, { id: 'shop.quality', parent: 'shop', label: 'Food checks', lane: 'server', summary: 'Checks the food.', paths: ['server/tests/**'] }] };
  const files = { ...CORNER_SHOP, 'server/tests/food.js': `import { items } from '../catalog/items.js';\nexport const checkFood = () => items();\n` };
  const root = makeProject(files, { arch });
  try {
    scanAndBuild(root);
    const g = readGraph(root);
    assert.ok(!('t' in g.files.find((f) => f.p === 'server/tests/food.js')));
    assert.ok(g.links.some((l) => linkText(l) === 'f:server/tests/food.js > f:server/catalog/items.js import'));
    writeArch(root, { ...arch, tests: { exclude: ['server/['] } });
    assert.match(failedBuild(root).result.errors[0], /^tests\.exclude\[0\] "server\/\[" is not a valid pattern/);
  } finally { cleanup(root); }
});

test('refresh.mjs passes on every placement, also when there are more than 40', () => {
  const files = { ...CORNER_SHOP };
  for (let i = 0; i < 60; i++) files[`checks/more/c${i}.test.js`] = `console.assert(${i} >= 0);\n`;
  const root = makeProject(files, { arch: CORNER_ARCH });
  try {
    const built = testLines(scanAndBuild(root));
    assert.equal(built.filter((l) => /→/.test(l)).length, 65);
    const out = run('refresh.mjs', root, '--no-claude-md');
    assert.deepEqual(testLines(out), built);
    assert.match(out, /^DESCRIPTIONS/m);
  } finally { cleanup(root); }
});

test('a map with lanes: a "tests" key that is wrong stops the build, each mistake named where it is', () => {
  const root = makeProject(CORNER_SHOP, { arch: { ...CORNER_ARCH, tests: { patterns: ['samples/[', '**/*.stories.js'], pattern: [] } } });
  try {
    run('scan.mjs', root);
    const { printed, result } = failedBuild(root);
    assert.deepEqual(result.errors, [
      'tests.patterns[0] "samples/[" is not a valid pattern: it has a "[" with no "]" to close it',
      'tests.pattern is not something tests can hold: its keys are "patterns" and "exclude"',
    ]);
    for (const e of result.errors) assert.ok(printed.includes(`  - ${e}`), e);
  } finally { cleanup(root); }
});

test('a map with lanes: a part kept only for tests is a warning, and its tests stay where its glob puts them', () => {
  const root = makeProject(CORNER_SHOP, { arch: { ...CORNER_ARCH, nodes: [...CORNER_NODES, { id: 'shop.checks', parent: 'shop', label: 'Checks', kind: 'test', lane: 'server', summary: 'The checks.', paths: ['tests/**'] }] } });
  try {
    const out = scanAndBuild(root);
    assert.match(out, /node "shop\.checks" holds only test files \(3\)\./);
    assert.match(out, /^TESTS  8 of 8 test files placed \(6 by glob, 2 by imports\)/m);
    const g = readGraph(root);
    assert.deepEqual(g.files.filter((f) => f.n === 'shop.checks').map((f) => [f.p, f.placed]), [['tests/checkout.test.js', 'glob'], ['tests/helpers.js', 'glob'], ['tests/smoke.test.js', 'glob']]);
    assert.deepEqual([g.nodes.find((n) => n.id === 'shop.checks').stats.files, g.nodes.find((n) => n.id === 'shop.checks').stats.tests], [0, 3]);
  } finally { cleanup(root); }
});

test('a map with lanes: a test that no rule can place stays where it was, flagged and counted, and the report says so', () => {
  // no node has a glob, so no module owns any code to place a test by
  const nodes = [{ id: 'shop', label: 'Shop', kind: 'service', summary: 'The whole shop.' }, { id: 'shop.orders', parent: 'shop', label: 'Orders', kind: 'feature', summary: 'Taking orders.' }];
  const root = makeProject(CORNER_SHOP, { arch: { project: CORNER_ARCH.project, lanes: LANES, nodes } });
  try {
    const out = scanAndBuild(root);
    assert.match(out, /  - 6 test files could not be placed: no module owns any code yet, so there is nothing to place them by\. They stay where the globs left them: checks\/shelves\.test\.js, /);
    assert.match(out, /^TESTS  0 of 6 test files placed · 10 links kept off the map\n  tests by folder name only: tests\/ \(1 file\)[^\n]*\n  checks\/shelves\.test\.js  \(not placed: it stays unassigned\)$/m);
    const g = readGraph(root);
    assert.deepEqual(g.files.filter((f) => f.t).map((f) => [f.n, f.placed]), Array(6).fill(['unassigned', 'none']));
    const unassigned = g.nodes.find((n) => n.id === 'unassigned');
    assert.deepEqual([unassigned.stats.files, unassigned.stats.tests, g.meta.counts.unassigned], [9, 6, 15]);
    assert.equal(g.testLinks.length, 10);
  } finally { cleanup(root); }
});

test('a map with lanes: a module is not told to split because of the tests it holds', () => {
  const files = { 'package.json': JSON.stringify({ name: 'till', type: 'module' }) };
  for (let i = 0; i < 14; i++) files[`server/till/part${i}.js`] = `export const part${i} = ${i};\n`;
  for (let i = 0; i < 14; i++) files[`checks/till/part${i}.test.js`] = `import { part${i} } from '../../server/till/part${i}.js';\nconsole.assert(part${i} === ${i});\n`;
  const nodes = [{ id: 'till', label: 'Till', lane: 'server', summary: 'Takes the money.', paths: ['server/till/**', 'checks/till/**'] }];
  const withLanes = makeProject(files, { arch: { project: { name: 'Till', summary: 'A made-up till.' }, lanes: LANES, nodes } });
  const without = makeProject(files, { arch: { project: { name: 'Till', summary: 'A made-up till.' }, nodes: [{ ...nodes[0], lane: undefined, kind: 'service' }] } });
  try {
    // 28 files in two folders: with the tests counted as cards it would be told to split
    assert.match(scanAndBuild(without), /node "till" holds 28 files and no smaller parts/);
    const out = scanAndBuild(withLanes);
    assert.doesNotMatch(out, /holds \d+ files and no smaller parts/);
    assert.match(out, /^TESTS  14 of 14 test files placed \(14 by glob\) · 14 links kept off the map$/m);
    assert.deepEqual(readGraph(withLanes).nodes.map((n) => [n.id, n.stats.files, n.stats.tests]), [['till', 14, 14]]);
  } finally { cleanup(withLanes); cleanup(without); }
});
