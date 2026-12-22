// fp2 1.7 (fork): change plans. A plan (floorplan/plans/<slug>.json) says how a change that isn't built yet alters the
// map. The build checks it and puts it in graph.plans, next to the map and never in it. The viewer draws it over the
// map, and delta.mjs --plan compares it with what the code change did. Everything here is a made-up library that
// lends out books.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { SKILL, lib, makeProject, run, scanAndBuild, readJson, writeJson, readGraph, cleanup } from './helpers.mjs';

const { PLAN_SCHEMA, STATUSES, OPS, NODE_KINDS, LINK_KINDS, readPlans, resolvePlan } = await lib('plans.mjs');
const { scriptBlocks, withoutPlans } = await import(new URL('../skills/floorplan/assets/page-safety.mjs', import.meta.url));
const ELK = createRequire(import.meta.url)(path.join(SKILL, 'assets', 'vendor', 'elk.bundled.js'));

const FILES = {
  'package.json': JSON.stringify({ name: 'book-room', type: 'module' }),
  'web/loans/page.js': `import { lend } from '../../server/loans/desk.js';\nexport const page = () => lend();\n`,
  'web/shelves/page.js': `export const shelves = () => [];\n`,
  'server/loans/desk.js': `import { today } from '../../common/dates.js';\nexport const lend = () => today();\n`,
  'server/loans/desk.test.js': `import { lend } from './desk.js';\nimport { find } from '../shelves/find.js';\nlend(find);\n`,
  'server/shelves/find.js': `export const find = () => null;\n`,
  'common/dates.js': `export const today = () => 0;\n`,
};
const ARCH = {
  git: 'authored',
  project: { name: 'Book room', summary: 'Neighbours borrow books.' },
  lanes: [{ id: 'web', label: 'Web', kind: 'ui' }, { id: 'server', label: 'Server', kind: 'service' }, { id: 'common', label: 'Common', kind: 'library' }],
  nodes: [
    { id: 'room', label: 'Book room', kind: 'service', summary: 'Everything.' },
    { id: 'room.loans', parent: 'room', label: 'Loans', kind: 'feature', summary: 'Borrowing.' },
    { id: 'room.loans.pages', parent: 'room.loans', label: 'Loan pages', lane: 'web', summary: 'Pages.', paths: ['web/loans/**'] },
    { id: 'room.loans.desk', parent: 'room.loans', label: 'Desk', lane: 'server', summary: 'Who has what.', paths: ['server/loans/**'] },
    { id: 'room.shelves', parent: 'room', label: 'Shelves', kind: 'feature', summary: 'Finding a book.' },
    { id: 'room.shelves.pages', parent: 'room.shelves', label: 'Shelf pages', lane: 'web', summary: 'Pages.', paths: ['web/shelves/**'] },
    { id: 'room.shelves.find', parent: 'room.shelves', label: 'Finder', lane: 'server', summary: 'Finds books.', paths: ['server/shelves/**'] },
    { id: 'room.dates', parent: 'room', label: 'Dates', lane: 'common', role: 'shared', summary: 'The calendar.', paths: ['common/**'] },
    { id: 'post', label: 'Post office', kind: 'external', summary: 'Sends letters.', hosts: ['post.example.com'] },
  ],
};
const FINES = { id: 'room.loans.fines', parent: 'room.loans', lane: 'server', label: 'Late fees', summary: 'What a late book costs.' };
const add = (node, more = {}) => ({ op: 'add', node, ...more });
const link = (from, to, kind = 'import', op = 'link') => ({ op, from, to, kind });
const planOf = (ops, more = {}) => ({ $schema: PLAN_SCHEMA, title: 'Charge late fees', request: 'Charge people who are late.', status: 'proposed', ops, ...more });
const DEMO = planOf([add(FINES, { note: 'Fees have rules of their own.' }), { ...link('room.loans.desk', 'room.loans.fines'), note: 'The desk asks what is due.' }]);

const planFile = (root, slug) => path.join(root, 'floorplan', 'plans', `${slug}.json`);
const build = (root) => JSON.parse(run('build.mjs', root, '--no-claude-md', '--json'));
const query = (root, ...args) => execFileSync(process.execPath, [path.join(root, 'floorplan', 'query.mjs'), ...args], { encoding: 'utf8' });
const write = (root, p, text) => { fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true }); fs.writeFileSync(path.join(root, p), text); };

// ---------- one plan against a map, without a build ----------
let root, base; // the library without plans, and its graph
before(() => { root = makeProject(FILES, { arch: ARCH }); scanAndBuild(root); base = readGraph(root); });
after(() => cleanup(root));
const resolve = (ops, graph = base, opts = {}) => resolvePlan({ id: 'demo', file: 'plans/demo.json', title: 'Demo', request: '', status: 'proposed', ops }, graph, opts);
const clean = (ops, ...rest) => { const r = resolve(ops, ...rest); assert.deepEqual(r.warnings, []); return r.plan; };

test('every kind of op: what it becomes, and that none has landed on a map it does not match', () => {
  const p = clean([
    add(FINES, { note: 'Why.' }), { op: 'change', node: 'room.loans.desk', interface: true }, { op: 'change', node: 'room.dates' }, { op: 'remove', node: 'room.shelves.pages' },
    link('room.loans.fines', 'room.dates'), link('room.loans.desk', 'room.dates', 'import', 'unlink'),
  ]);
  assert.deepEqual(p.ops, [
    { op: 'add', node: 'room.loans.fines', text: 'New module: Late fees', landed: false, note: 'Why.' },
    { op: 'change', node: 'room.loans.desk', interface: true, text: 'Change Desk, and what other parts use in it', landed: null },
    { op: 'change', node: 'room.dates', text: 'Change Dates', landed: null },
    { op: 'remove', node: 'room.shelves.pages', text: 'Remove Shelf pages', landed: false },
    { op: 'link', from: 'room.loans.fines', to: 'room.dates', kind: 'import', text: 'New link Late fees → Dates (import)', landed: false },
    { op: 'unlink', from: 'room.loans.desk', to: 'room.dates', kind: 'import', text: 'Remove the link Desk → Dates (import)', landed: false },
  ]);
  assert.deepEqual(p.nodes, [{ id: 'room.loans.fines', parent: 'room.loans', label: 'Late fees', kind: 'service', summary: 'What a late book costs.', lane: 'server', level: 'module', role: 'product' }]);
  assert.deepEqual(p.links, [{ a: 'n:room.loans.fines', b: 'n:room.dates', k: 'import', op: 4 }]);
  assert.equal(p.landed, 0);
  // a new area with a part in it, written in either order, and a new outside service
  const area = clean([add({ id: 'room.clubs.list', parent: 'room.clubs', lane: 'web', label: 'Club list' }), add({ id: 'room.clubs', parent: 'room', label: 'Clubs' }), add({ id: 'bank', label: 'Bank', kind: 'external' })]);
  assert.deepEqual(area.nodes.map((n) => [n.id, n.level, n.kind]).sort(), [['bank', undefined, 'external'], ['room.clubs', 'domain', 'feature'], ['room.clubs.list', 'module', 'ui']]);
});

test('landed, per op: the map already matches it', () => {
  const one = (op, ...rest) => clean([op], ...rest).ops[0].landed;
  const desk = { id: 'room.loans.desk', parent: 'room.loans', lane: 'server', label: 'Desk' };
  assert.equal(one(add(desk)), true);
  assert.equal(one({ op: 'remove', node: 'room.attic' }), true);
  assert.equal(one(link('room.loans.pages', 'room.loans.desk')), true);
  assert.equal(one(link('room.loans', 'room.dates')), true, 'a link between two areas is a link between parts in them');
  assert.equal(one(link('room.loans.pages', 'room.loans.desk', 'rpc')), false, 'another kind of link');
  assert.equal(one(link('room.loans.desk', 'room.shelves.find')), false, 'only a test links these two');
  assert.equal(one(link('room.shelves.pages', 'room.dates', 'import', 'unlink')), true);
  // a change shows in a delta, never in the map alone
  const files = (more) => ({ added: [], removed: [], edited: [], moved: [], renamed: [], ...more });
  const delta = { nodes: { added: [], removed: [], changed: [] }, interfaces: [], files: files({ edited: [{ path: 'server/loans/desk.js', node: 'room.loans.desk' }] }) };
  assert.equal(one({ op: 'change', node: 'room.loans.desk' }, base, { delta }), true);
  assert.equal(one({ op: 'change', node: 'room.loans' }, base, { delta }), true, 'a part of it changed');
  assert.equal(one({ op: 'change', node: 'room.dates' }, base, { delta }), false);
  const iface = { op: 'change', node: 'room.loans.desk', interface: true };
  assert.equal(one(iface, base, { delta }), false, 'the code changed, and not what it exports');
  assert.equal(one(iface, base, { delta: { ...delta, interfaces: [{ path: 'server/loans/desk.js', node: 'room.loans.desk', added: ['x'], removed: [], usedBy: ['room.loans.pages'] }] } }), true);
  // there, but not as planned: no ghost, and it has not landed
  const r = resolve([add({ ...desk, parent: 'room.shelves' })]);
  assert.deepEqual([r.plan.ops[0].landed, r.plan.ops[0].differs, r.plan.nodes], [false, ['parent'], []]);
  assert.match(r.warnings[0], /^plans\/demo\.json ops\[0\] "room\.loans\.desk" is on the map, but with another parent than planned$/);
});

test('altitude: one plan per row of the table, and it stays the same once the ops have landed', () => {
  const at = (ops, graph) => { const p = clean(ops, graph); return [p.altitude, p.why]; };
  assert.deepEqual(at([add({ id: 'bank', label: 'Bank', kind: 'external' })]), ['system', ['New external: Bank']]);
  assert.deepEqual(at([link('room.loans.desk', 'post', 'http')]), ['system', ['New link between systems: Book room → Post office (http)']]);
  assert.deepEqual(at([add({ id: 'room.clubs', parent: 'room', label: 'Clubs' })]), ['domain', ['New domain: Clubs']]);
  assert.deepEqual(at([link('room.loans.desk', 'room.shelves.find')]), ['domain', ['New link between domains: Loans → Shelves (import)']]);
  assert.deepEqual(at(DEMO.ops), ['module', ['New module: Late fees', 'New link between modules: Desk → Late fees (import)']]);
  assert.deepEqual(at([link('room.loans.pages', 'room.loans.desk', 'import', 'unlink')]), ['module', ['Removed link between modules: Loan pages → Desk (import)']]);
  assert.deepEqual(at([{ op: 'change', node: 'room.loans.desk', interface: true }]), ['module', ['Changes what other parts use in Desk']]);
  assert.deepEqual(at([{ op: 'change', node: 'room.loans.desk' }]), ['code', ['Changes the code of Desk']]);
  assert.deepEqual(at([]), ['none', ['It has no ops.']]);
  // removing a part takes its links along, so removing the only one between two areas reaches the areas
  assert.deepEqual(at([{ op: 'remove', node: 'room.loans.desk' }]), ['domain', ['Removed link between domains: Loans → Dates (import)']]);
  // on a map where it is all done
  const done = structuredClone(base);
  done.nodes.push({ ...FINES, kind: 'service', level: 'module', role: 'product' });
  done.files.push({ p: 'server/loans/fines.js', n: FINES.id });
  done.links.push({ a: 'f:server/loans/desk.js', b: 'f:server/loans/fines.js', k: 'import', w: 1 });
  assert.deepEqual(at(DEMO.ops, done), at(DEMO.ops));
  assert.equal(clean(DEMO.ops, done).landed, 2);
  const gone = { ...base, nodes: base.nodes.filter((n) => n.id !== 'room.shelves.pages'), files: base.files.filter((f) => f.n !== 'room.shelves.pages') };
  assert.equal(at([{ op: 'remove', node: 'room.shelves.pages' }], gone)[0], 'module');
  assert.equal(at([link('room.loans.pages', 'room.loans.desk', 'import', 'unlink')], { ...base, links: [] })[0], 'module');
});

test('a bad reference or value leaves out that op alone, or that value, with a warning that names the file', () => {
  const left = (op, message) => { const r = resolve([op, { op: 'change', node: 'room.dates' }]); assert.equal(r.plan.ops.length, 1); assert.equal(r.plan.leftOut, 1); assert.match(r.warnings[0], message); assert.ok(r.warnings[0].startsWith('plans/demo.json ops[0] ')); };
  left({ op: 'change', node: 'room.nowhere' }, /is left out: "node" "room\.nowhere" is not on the map/);
  left({ op: 'change' }, /"node" nothing is not on the map/);
  left({ op: 'remove', node: '<b>' }, /is not on the map/);
  left(link('room.loans.desk', 'room.nowhere'), /"to" "room\.nowhere" is not on the map/);
  left(link('room.dates', 'room.dates'), /links "room\.dates" to itself/);
  left(link('room.dates', 'room.loans', 'magic'), /kind "magic" is not one of import, call/);
  left(add('room.x'), /"add" needs a "node" object/);
  left(add({ id: 'a b', label: 'X' }), /node\.id "a b" is not an id/);
  left(add({ id: 'room.x' }), /needs a label/);
  left(add({ id: 'room.x', parent: 'room.nowhere', label: 'X' }), /its parent "room\.nowhere" is not on the map/);
  // parts that name each other as parent would go round for ever
  const loop = resolve([add({ id: 'a', parent: 'b', label: 'A' }), add({ id: 'b', parent: 'a', label: 'B' }), add({ id: 'c', label: 'C' }), add({ id: 'c', label: 'C again' })]);
  assert.deepEqual([loop.plan.nodes.map((n) => n.label), loop.warnings.length], [['C'], 3]);
  // a value that can't be used is dropped, and the part stays
  const odd = resolve([add({ ...FINES, lane: 'cellar', role: 'king', kind: 'thing', level: 'system' })]);
  assert.equal(odd.warnings.length, 4);
  assert.deepEqual(odd.plan.nodes, [{ id: 'room.loans.fines', parent: 'room.loans', label: 'Late fees', kind: 'feature', summary: 'What a late book costs.', level: 'module', role: 'product' }]);
});

test('an "add" whose parents lead back to itself is left out with a warning, and nothing loops', () => {
  // in a process of its own, so a loop is a failure and not a test run that never ends
  const libs = path.join(SKILL, 'scripts', 'lib');
  const at = (file) => JSON.stringify(new URL(`file://${path.join(libs, file)}`).href);
  const inChild = (body, input) => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', `import fs from 'node:fs';\nimport { resolvePlan } from ${at('plans.mjs')};\nimport { compareMaps } from ${at('delta.mjs')};\nconst input = JSON.parse(fs.readFileSync(0, 'utf8'));\n${body}`], { input: JSON.stringify(input), encoding: 'utf8', timeout: 20000 }));
  const node = (id, parent) => add({ id, parent, label: id });
  const cases = {
    itself: [node('room.loans', 'room.loans')],
    'each other': [node('room.loans', 'room.shelves'), node('room.shelves', 'room.loans')],
    'its own part': [node('room.loans', 'room.loans.desk')],
    'through a new part': [node('room.loans', 'room.new'), node('room.new', 'room.loans')],
    // with the first one left out, the map's own parent of it closes a second ring
    'a second ring': [node('room.loans.desk', 'room.loans.desk'), node('room.loans', 'room.loans.desk')],
  };
  const results = inChild(`const out = {};
    for (const [name, ops] of Object.entries(input.cases)) out[name] = resolvePlan({ id: 'x', file: 'plans/x.json', title: 'X', request: '', status: 'proposed', ops: [...ops, { op: 'change', node: 'room.dates' }] }, input.graph);
    console.log(JSON.stringify(out));`, { cases, graph: base });
  for (const [name, ops] of Object.entries(cases)) {
    const { plan, warnings } = results[name];
    assert.deepEqual([plan.leftOut, plan.ops.map((o) => o.op), plan.nodes, plan.altitude], [ops.length, ['change'], [], 'code'], name);
    for (const w of warnings) assert.match(w, /is left out: its parents lead back to "room\.[a-z.]+" itself$/, name);
    assert.equal(warnings.length, ops.length, name);
  }
  // a ghost under a part that is left out, where the part is on the map: the ghost stays
  const under = resolve([node('room.loans', 'room.loans'), add(FINES)]);
  assert.deepEqual([under.plan.nodes.map((n) => n.id), under.plan.leftOut], [[FINES.id], 1]);
  // and the comparison stands a ring in the graphs it is given
  const ring = { ...base, nodes: base.nodes.map((n) => (n.id === 'room.loans' ? { ...n, level: 'module', parent: 'room.shelves' } : n.id === 'room.shelves' ? { ...n, level: 'module', parent: 'room.loans' } : n)) };
  assert.ok(inChild('console.log(JSON.stringify(compareMaps(input.base, input.ring).altitude));', { base, ring }));
});

test('the kinds a plan may use are the build\'s own', () => {
  const src = fs.readFileSync(path.join(SKILL, 'scripts', 'build.mjs'), 'utf8');
  const list = (name) => JSON.parse(new RegExp(`export const ${name} = (\\[[^\\]]*\\])`).exec(src)[1].replace(/'/g, '"'));
  assert.deepEqual([NODE_KINDS, LINK_KINDS], [list('NODE_KINDS'), list('EDGE_KINDS')]);
  const doc = fs.readFileSync(path.join(SKILL, 'references', 'schema.md'), 'utf8');
  for (const word of [...STATUSES, ...OPS]) assert.ok(doc.includes(`\`${word}\``), `schema.md names ${word}`);
});

// ---------- a build ----------
/** Runs `body` on a built library that has these plans: { slug: plan object or file text }. */
function withPlans(plans, body, arch = ARCH) {
  const dir = makeProject(FILES, { arch });
  try {
    for (const [slug, p] of Object.entries(plans)) if (typeof p === 'string') write(dir, `floorplan/plans/${slug}.json`, p); else writeJson(planFile(dir, slug), p);
    run('scan.mjs', dir);
    const result = build(dir);
    return body(dir, result, readGraph(dir));
  } finally { cleanup(dir); }
}
const mapOnly = ({ meta, plans, ...g }) => g;

test('ghosts are in graph.plans and nowhere else: not on the map, in Health, in the counts or in a lookup', () => {
  withPlans({ demo: DEMO }, (dir, result, g) => {
    assert.deepEqual([result.ok, result.warnings.filter((w) => /plan/.test(w))], [true, []]);
    assert.deepEqual([g.plans[0].nodes.map((n) => n.id), g.plans[0].links.length, g.plans[0].altitude], [['room.loans.fines'], 1, 'module']);
    assert.deepEqual(result.plans, [{ id: 'demo', status: 'proposed', altitude: 'module', landed: 0, ops: 2 }]);
    assert.ok(result.report.includes('PLANS  1 change plan\n  demo (proposed): altitude module · 0 of 2 ops landed'));
    // nodes, files, links, test links, Health and Screens are the ones of a map without plans
    assert.deepEqual(mapOnly(g), mapOnly(base));
    const overview = JSON.parse(query(dir, 'overview'));
    assert.deepEqual(overview.plans, [{ id: 'demo', title: 'Charge late fees', status: 'proposed', altitude: 'module', landed: 0, ops: 2 }]);
    delete overview.plans;
    assert.deepEqual(overview, JSON.parse(query(root, 'overview')));
    for (const args of [['find', 'late fees'], ['find', 'fines'], ['show', 'n:room.loans'], ['show', 'n:room.loans.desk'], ['path', 'room.loans.pages', 'room.dates']]) {
      const out = query(dir, ...args);
      assert.equal(out, query(root, ...args), args.join(' '));
      assert.ok(!out.includes('room.loans.fines'));
    }
    assert.throws(() => query(dir, 'show', 'room.loans.fines'), 'a planned part can\'t be looked up');
  });
});

test('a refresh keeps the plan files and the map', () => {
  withPlans({ demo: DEMO }, (dir, _, g) => {
    const text = fs.readFileSync(planFile(dir, 'demo'), 'utf8');
    run('refresh.mjs', dir);
    assert.equal(fs.readFileSync(planFile(dir, 'demo'), 'utf8'), text);
    const now = readGraph(dir);
    assert.deepEqual([mapOnly(now), now.plans], [mapOnly(g), g.plans]);
  });
});

test('a bad plan file is a warning that names it, and the other plans still load', () => {
  const plans = {
    broken: '{ "ops": [', other: { ...DEMO, $schema: 'floorplan/plan@1' }, list: '[]', opless: planOf('none'), unknown: planOf([{ op: 'rename', node: 'room' }]),
    demo: { ...DEMO, id: 'another', status: 'someday' }, half: planOf([{ op: 'change', node: 'room.nowhere' }, { op: 'change', node: 'room.dates' }]),
  };
  withPlans(plans, (dir, result, g) => {
    assert.deepEqual([result.ok, result.errors], [true, []]);
    assert.deepEqual(g.plans.map((p) => p.id), ['demo', 'half']);
    const said = (start) => { const w = result.warnings.filter((x) => x.startsWith(start)); assert.equal(w.length, 1, `${start}: ${result.warnings.join('\n')}`); return w[0]; };
    assert.match(said('plans/broken.json is left out'), /not valid JSON/);
    assert.match(said('plans/other.json is left out'), /\$schema is "floorplan\/plan@1", not "floorplan\/change-plan@1"/);
    said('plans/list.json is left out');
    assert.match(said('plans/opless.json is left out'), /"ops" must be a list/);
    assert.match(said('plans/unknown.json is left out'), /ops\[0\] has the op "rename"/);
    said('plans/demo.json has the id "another"');
    said('plans/demo.json has the status "someday"');
    assert.equal(g.plans[0].status, 'proposed');
    said('plans/half.json ops[0] is left out');
    assert.ok(result.report.includes('half (proposed): altitude code · 0 of 1 op landed · 1 left out'));
  });
});

test('a map without lanes gives one warning and ignores the plans, and says nothing without a plans folder', () => {
  const plain = { project: ARCH.project, nodes: [{ id: 'room', label: 'Book room', kind: 'service', summary: 'Everything.', paths: ['**'] }] };
  withPlans({ demo: DEMO, broken: '{' }, (dir, result, g) => {
    assert.equal(g.plans, undefined);
    assert.deepEqual(result.warnings.filter((w) => /plan/.test(w)), ['plans/ is ignored: a change plan needs a map with lanes, and architecture.json declares no "lanes" (references/schema.md, "Change plans")']);
    fs.rmSync(path.join(dir, 'floorplan', 'plans'), { recursive: true });
    const again = build(dir);
    assert.doesNotMatch(JSON.stringify([again.warnings, again.report]), /PLANS|change plan|plans\//);
    assert.equal(again.plans, undefined);
  }, plain);
});

test('secret-looking text in a plan is masked on the map, and the warning names the field', () => {
  const key = ['sk', 'live', 'a1B2c3D4e5F6g7H8i9J0k1L2'].join('_');
  withPlans({ demo: planOf([add({ ...FINES, summary: `Pays with ${key}` }, { note: `Use ${key}` })], { title: `Fees ${key}`, request: `Use ${key}` }) }, (dir, result, g) => {
    for (const f of ['graph.json', 'index.html', 'query.mjs']) assert.ok(!fs.readFileSync(path.join(dir, 'floorplan', f), 'utf8').includes(key), f);
    assert.match(g.plans[0].title, /«hidden»/);
    assert.ok(result.warnings[0].startsWith('secret-looking text in plans/demo.json (title, request, ops[0].note, ops[0].node.summary)'), result.warnings[0]);
    assert.ok(!JSON.stringify(result).includes(key));
  });
});

// ---------- delta.mjs --plan ----------
const git = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=Map Tester', '-c', 'user.email=map-tester@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=.git/no-hooks', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
/** Commits the library with a plan, makes a change, and returns what `delta.mjs --plan demo` says. */
function deltaWith(plan, change, body = () => {}) {
  const dir = makeProject(FILES, { arch: ARCH });
  try {
    writeJson(planFile(dir, 'demo'), plan);
    scanAndBuild(dir);
    git(dir, 'init', '-q'); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'Open the book room');
    change(dir);
    const r = JSON.parse(run('delta.mjs', dir, '--plan', 'demo', '--json'));
    assert.deepEqual(readJson(path.join(dir, 'floorplan', '.cache', 'delta.json')), r.delta);
    body(dir, r);
    return r.delta;
  } finally { cleanup(dir); }
}
const setArch = (dir, change) => { const f = path.join(dir, 'floorplan', 'architecture.json'), a = readJson(f); change(a.nodes); writeJson(f, a); };
function buildFees(dir) {
  write(dir, 'server/fees/due.js', 'export const due = () => 3;\n');
  fs.appendFileSync(path.join(dir, 'server/loans/desk.js'), `import { due } from '../fees/due.js';\nconst owed = () => due();\n`);
  setArch(dir, (nodes) => nodes.push({ ...FINES, paths: ['server/fees/**'] }));
}
const texts = (list) => list.map((e) => e.text);

test('delta.mjs --plan: a change that matches its plan leaves nothing unplanned or untouched, and the ops land', () => {
  const d = deltaWith(DEMO, buildFees, (dir, r) => {
    assert.match(r.report, /PLAN {2}demo: 2 of 2 ops landed · planned altitude module\n {2}unplanned \(done, and not in the plan\): nothing\n {2}untouched \(in the plan, and not done\): nothing/);
    const g = readGraph(dir);
    assert.deepEqual([g.plans[0].landed, g.plans[0].altitude, g.plans[0].nodes, g.plans[0].links], [2, 'module', [], []]);
    assert.deepEqual([g.delta.plan.id, g.delta.unplanned, g.delta.untouched], ['demo', [], []]);
    assert.match(build(dir).report, /demo \(proposed\): altitude module · 2 of 2 ops landed · set its status to "done"/);
    // the comparison goes once the plan is another one
    writeJson(planFile(dir, 'demo'), { ...DEMO, ops: DEMO.ops.slice(0, 1) });
    assert.match(build(dir).report, /the plan "demo" has changed since the delta was compared with it/);
    const after = readGraph(dir).delta;
    assert.equal(after.altitude, 'module');
    assert.deepEqual([after.plan, after.unplanned, after.untouched], [undefined, undefined, undefined]);
  });
  assert.deepEqual([d.unplanned, d.untouched], [[], []]);
  assert.deepEqual([d.plan.id, d.plan.title, d.plan.altitude, d.plan.landed, d.plan.ops], ['demo', 'Charge late fees', 'module', 2, 2]);
});

test('delta.mjs --plan: a change that does more', () => {
  const d = deltaWith(DEMO, (dir) => {
    buildFees(dir);
    fs.appendFileSync(path.join(dir, 'common/dates.js'), 'export const late = () => true;\n');
    fs.appendFileSync(path.join(dir, 'web/shelves/page.js'), `import { find } from '../../server/shelves/find.js';\nexport const one = () => find();\n`);
    write(dir, 'server/post/letter.js', 'export const letter = 1;\n');
    setArch(dir, (nodes) => nodes.push({ id: 'room.letters', parent: 'room', label: 'Letters', lane: 'server', summary: 'Reminders.', paths: ['server/post/**'] }));
    write(dir, 'server/loans/desk.test.js', '// tests are not compared\n');
  });
  assert.deepEqual(d.untouched, []);
  assert.deepEqual(d.unplanned, [
    { op: 'add', node: 'room.letters', text: 'New domain: Letters' },
    { op: 'link', from: 'room.shelves.pages', to: 'room.shelves.find', kind: 'import', text: 'New link Shelf pages → Finder (import)' },
    { op: 'change', node: 'room.dates', files: ['common/dates.js'], interface: true, text: 'Changed Dates (1 file: common/dates.js; what other parts use: +late)' },
    { op: 'change', node: 'room.shelves.pages', files: ['web/shelves/page.js'], text: 'Changed Shelf pages (1 file: web/shelves/page.js)' },
  ]);
});

test('delta.mjs --plan: a change that does less, or something else', () => {
  const plan = planOf([...DEMO.ops, { op: 'remove', node: 'room.shelves.pages' }, link('room.loans.pages', 'room.loans.desk', 'import', 'unlink'), { op: 'change', node: 'room.dates' }]);
  const d = deltaWith(plan, (dir) => {
    fs.rmSync(path.join(dir, 'web/shelves'), { recursive: true });
    setArch(dir, (nodes) => { nodes.splice(nodes.findIndex((n) => n.id === 'room.shelves.pages'), 1); nodes.find((n) => n.id === 'room.shelves.find').lane = 'common'; });
  });
  assert.deepEqual(d.untouched, [
    { op: 'add', node: 'room.loans.fines', text: 'New module: Late fees' },
    { op: 'link', from: 'room.loans.desk', to: 'room.loans.fines', kind: 'import', text: 'New link Desk → Late fees (import)' },
    { op: 'unlink', from: 'room.loans.pages', to: 'room.loans.desk', kind: 'import', text: 'Remove the link Loan pages → Desk (import)' },
    { op: 'change', node: 'room.dates', text: 'Change Dates' },
  ]);
  assert.deepEqual(d.unplanned, [{ op: 'change', node: 'room.shelves.find', fields: ['lane', 'kind'], text: 'Changed Finder (its lane and kind)' }]);
  assert.equal(d.plan.landed, 1);
});

test('delta.mjs --plan: a plan that is not there, has no name, or is broken stops with a reason', () => {
  const dir = makeProject(FILES, { arch: ARCH });
  try {
    git(dir, 'init', '-q'); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'Open');
    writeJson(planFile(dir, 'demo'), DEMO);
    write(dir, 'floorplan/plans/broken.json', '{');
    const stop = (...args) => { try { run('delta.mjs', dir, '--json', ...args); } catch (e) { return JSON.parse(e.stdout).errors[0]; } return assert.fail('it went on'); };
    assert.equal(stop('--plan', 'other'), 'There is no change plan "other" in floorplan/plans/. There is: demo.');
    assert.match(stop('--plan', '../architecture'), /^There is no change plan/);
    assert.match(stop('--plan'), /^--plan needs the name of a change plan/);
    assert.match(stop('--plan', 'broken'), /^plans\/broken\.json is left out: it is not valid JSON/);
  } finally { cleanup(dir); }
});

// ---------- the Changes board ----------
/** Runs a built map's own model, layout and drawing code in Node, with 26-changes.js on top and the browser stood in for. */
function openPage(dir) {
  const html = fs.readFileSync(path.join(dir, 'floorplan', 'index.html'), 'utf8');
  const scripts = scriptBlocks(html).map((b) => b.body);
  const data = scripts.find((s) => s.startsWith('window.FLOORPLAN = '));
  const G = JSON.parse(data.slice('window.FLOORPLAN = '.length, -1));
  const cutOut = (from, to) => { const a = html.indexOf(from), b = html.indexOf(to, a + 1); assert.ok(a >= 0 && b > a, `the page has "${from}"`); return html.slice(a, b); };
  const engine = new ELK();
  const element = (tag, attrs = {}) => ({ tag, attrs, innerHTML: '', textContent: '', handlers: {}, classes: new Set(),
    classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], after() {} });
  const drawn = [];
  const document = { body: element('body'), head: element('head'), createElement: (tag) => ({ ...element(tag), getContext: () => ({ measureText: (s) => ({ width: String(s).length * 7 }) }) }), getElementById: () => panel };
  const put = [];
  const panel = { querySelector: () => ({ after: (box) => put.push(box.innerHTML) }) };
  const browser = {
    G, document, KINDS: LINK_KINDS, technical: () => false, PLAN: false, EXPORTED: null, store: { get: (_, d) => d, set() {} },
    dirname: (p) => p.slice(0, p.lastIndexOf('/')), plural: (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`, clamp: (v, a, b) => Math.max(a, Math.min(b, v)), symIcon: () => 'function',
    icon: (k) => `<svg data-icon="${k}"></svg>`, elk: { layout: (graph) => engine.layout(graph) }, vp: element('g'), moveTip() {}, hideTip() {},
    el: (tag, attrs) => { const e = element(tag, attrs); drawn.push(e); return e; },
  };
  const names = Object.keys(browser);
  const page = new Function(...names, `${scripts.find((s) => s.includes('function createGraphQuery('))}\nreturn (function () { 'use strict';
${cutOut('const h = (s) =>', '// ---------- when the browser says no')}
const Q = createGraphQuery(G);
${cutOut('// ======================= model =======================', '// ======================= render =======================')}
${cutOut('function roundedPath(', '// ======================= tooltips =======================')}
return { h, hk, Q, nodes, chain, state, setPlanned, buildView, layout, draw, visibleKids }; })();`)(...names.map((n) => browser[n]));
  const buttons = [], sections = {}, listeners = {}, shown = [];
  const SC = {
    graph: G, state: page.state, nodes: page.nodes, chain: page.chain, setPlanned: page.setPlanned, h: page.h, hk: page.hk, icons: {}, iconI: browser.icon, plural: browser.plural,
    go: (container) => { page.state.container = container; page.state.selected = null; }, reveal() {}, select() {}, render() {}, refreshPanel() {}, showPanel: (text) => shown.push(text),
    addHeaderButton: (b) => { buttons.push(b); return element('button'); }, on: (event, fn) => { listeners[event] = fn; }, addPanelSection: (where, fn) => { sections[where] = fn; },
  };
  const window = { Floorplan: SC };
  const ext = scripts.find((s) => s.startsWith('/* ui/26-changes.js */'));
  assert.ok(ext, 'the page carries 26-changes.js');
  new Function('window', 'document', ext)(window, document);
  /** Lays out and draws the board the page is on; its cards by id, and its lines with their classes. */
  const board = async (container = page.state.container) => {
    page.state.container = container;
    drawn.length = 0;
    const view = page.buildView(container), res = await page.layout(view);
    page.draw(view, res);
    const cards = drawn.filter((e) => e.tag === 'foreignObject').map((e) => e.innerHTML);
    return { view, res, cards: new Map(res.children.map((c, i) => [c.id, cards[i]])), lines: drawn.filter((e) => e.tag === 'g' && /^edge /.test(e.attrs.class)).map((e) => e.attrs.class) };
  };
  const panelText = () => { put.length = 0; listeners.panel({ selected: null, container: page.state.container }); return put.join(''); };
  return { ...page, G, html, scripts, buttons, sections, board, panelText, shown, changes: window.FloorplanChanges };
}
const classOf = (card) => /<div class="card ([^"]*)"/.exec(card)[1];

test('the Changes board: planned cards and links are dashed, what goes is marked, and the panel gives the altitude and why', async () => {
  const ops = [...DEMO.ops, { op: 'remove', node: 'room.shelves.pages' }, link('room.loans.pages', 'room.loans.desk', 'import', 'unlink')];
  await withPlansAsync({ demo: planOf(ops), done: { ...DEMO, status: 'done' }, dropped: { ...DEMO, status: 'dropped' } }, async (dir) => {
    const page = openPage(dir);
    assert.deepEqual(page.buttons.map((b) => b.label), ['Changes']);
    assert.deepEqual(page.changes.plans.map((p) => p.id), ['demo'], 'done and dropped plans are not drawn');
    const before = JSON.stringify(page.G);
    page.buttons[0].onClick();
    assert.equal(page.state.container, 'q:answer');
    assert.equal(page.state.answer.kind, 'Change plan, module altitude');
    const b = await page.board();
    assert.deepEqual([...b.cards.keys()].sort(), ['n:room.loans.desk', 'n:room.loans.fines', 'n:room.loans.pages', 'n:room.shelves.pages']);
    assert.match(classOf(b.cards.get('n:room.loans.fines')), /\bplan-add\b/);
    assert.match(b.cards.get('n:room.loans.fines'), /<span class="rw plan">Planned<\/span>/);
    assert.doesNotMatch(b.cards.get('n:room.loans.fines'), /0 files/);
    assert.match(classOf(b.cards.get('n:room.shelves.pages')), /\bplan-remove\b/);
    assert.doesNotMatch(classOf(b.cards.get('n:room.loans.desk')), /plan-/);
    for (const box of b.res.children) assert.ok(Number.isFinite(box.x) && Number.isFinite(box.y));
    // a line is drawn twice: itself and its two ends
    assert.deepEqual(b.lines.sort(), ['edge k-import plan-add', 'edge k-import plan-add', 'edge k-import plan-remove', 'edge k-import plan-remove']);
    const text = page.panelText();
    assert.match(text, /<div class="ch-alt">module<\/div><ul class="ch-why"><li>New module: Late fees<\/li>/);
    assert.match(text, /Planned steps <span class="c">4<\/span>/);
    // the real board of the area has the planned part too, in its lane's column
    const area = await page.board('n:room.loans');
    assert.match(classOf(area.cards.get('n:room.loans.fines')), /\bplan-add\b/);
    const at = (id) => area.res.children.find((c) => c.id === id).x;
    assert.ok(at('n:room.loans.pages') < at('n:room.loans.fines'), 'right of the web lane');
    assert.equal(area.view.edges.filter((e) => e.plan === 'add').length, 1);
    const top = await page.board('n:room');
    assert.match(top.cards.get('n:room.loans'), /1 planned inside/);
    // the plan is in the page's memory only, and goes when it is hidden
    assert.equal(JSON.stringify(page.G), before);
    assert.equal(page.Q.exists('n:room.loans.fines'), false);
    page.changes.hide();
    assert.deepEqual([page.nodes.has('room.loans.fines'), page.visibleKids('n:room.loans')], [false, ['n:room.loans.pages', 'n:room.loans.desk']]);
    const after = await page.board('n:room.loans');
    assert.ok([...after.cards.values(), ...after.lines].every((x) => !/plan-/.test(x)));
  });
});

test('the board\'s level follows the altitude, another level can be asked for, and it holds 24 cards at most', async () => {
  const clubs = planOf([add({ id: 'room.clubs', parent: 'room', label: 'Clubs' }), add({ id: 'room.clubs.list', parent: 'room.clubs', lane: 'web', label: 'Club list' }), link('room.clubs.list', 'room.shelves.find')], { title: 'Reading clubs' });
  const bank = planOf([add({ id: 'bank', label: 'Bank', kind: 'external' }), link('room.loans.desk', 'bank', 'http')], { title: 'Pay by card' });
  const many = planOf(Array.from({ length: 30 }, (_, i) => add({ id: `room.loans.m${i}`, parent: 'room.loans', lane: 'web', label: `Part ${i}` })));
  await withPlansAsync({ bank, clubs, many }, async (dir) => {
    const page = openPage(dir);
    const [b, c, m] = page.changes.plans;
    page.changes.show(); // the first one
    assert.deepEqual([...(await page.board()).cards.keys()].sort(), ['n:bank', 'n:room']);
    page.changes.show(c);
    const domains = await page.board();
    assert.deepEqual([...domains.cards.keys()].sort(), ['n:room.clubs', 'n:room.shelves']);
    assert.ok(domains.lines.includes('edge k-import plan-add'), 'the link between the parts shows between the areas');
    assert.equal(page.nodes.has('bank'), false, 'one plan at a time');
    page.changes.show(c, 'module');
    assert.deepEqual([...(await page.board()).cards.keys()].sort(), ['n:room.clubs', 'n:room.clubs.list', 'n:room.shelves.find']);
    page.changes.show(m);
    assert.equal((await page.board()).cards.size, 24);
    assert.match(page.panelText(), /6 cards more than fit/);
    assert.match(page.panelText(), new RegExp(`Other plans[\\s\\S]*${b.title}`));
  });
});

test('a hostile plan file cannot break the page', async () => {
  const evil = `</script><script>alert(1)</script><!--<script> <img src=x onerror=alert(1)> [[n:room]] "'\u2028\u202E`;
  const plan = planOf([
    add({ ...FINES, label: evil, summary: evil }, { note: evil }), { op: 'change', node: 'room.loans.desk', note: evil }, { op: 'remove', node: evil }, link('room.loans.desk', 'room.loans.fines'),
    add({ id: evil, label: evil }), add({ id: '__proto__', label: 'constructor' }), link(evil, 'room.dates', evil),
  ], { id: evil, title: evil, request: evil, status: evil });
  await withPlansAsync({ demo: plan, 'a<img src=x onerror=1>': DEMO }, async (dir, result) => {
    assert.equal(result.ok, true);
    const page = openPage(dir);
    for (const body of page.scripts) assert.doesNotThrow(() => new vm.Script(body));
    const mine = page.G.plans.find((p) => p.id === 'demo');
    assert.deepEqual([mine.title, mine.ops.length, mine.status], [evil, 4, 'proposed'], 'the text is on the map exactly as written, and the ops with hostile ids are not');
    page.changes.show(mine);
    const b = await page.board();
    const out = [...b.cards.values(), page.panelText(), page.sections.overview().html, page.sections.item('n:room.loans.desk').html].join('\n');
    assert.ok(out.includes('&lt;img src=x'));
    assert.doesNotMatch(out, /<img|<script|<!--|\u202E/);
    for (const line of b.lines) assert.match(line, /^edge k-[a-z]+( plan-(add|remove))?$/);
  });
});

test('no copy to share carries a plan, or what a delta says about one', () => {
  deltaWith(DEMO, buildFees, (dir) => {
    assert.ok(readGraph(dir).plans && readGraph(dir).delta.plan);
    const out = path.join(dir, 'copy.html');
    execFileSync(process.execPath, [path.join(dir, 'floorplan', 'serve.mjs'), '--export', out, '--include', 'flows,notes,recent,health'], { encoding: 'utf8' });
    const data = scriptBlocks(fs.readFileSync(out, 'utf8')).map((b) => b.body).find((s) => s.startsWith('window.FLOORPLAN = '));
    const g = JSON.parse(data.slice('window.FLOORPLAN = '.length, -1));
    assert.equal(g.delta.altitude, 'module', 'the delta is recent work, which was asked for');
    assert.deepEqual([g.plans, g.delta.plan, g.delta.unplanned, g.delta.untouched], [undefined, undefined, undefined, undefined]);
    assert.ok(!data.includes('Charge late fees'));
  });
});

test('the copy for the Claude app (--artifact) carries no plan either, and the map on disk keeps them', () => {
  deltaWith(DEMO, buildFees, (dir) => {
    run('build.mjs', dir, '--no-claude-md', '--artifact');
    const page = (file) => {
      const data = scriptBlocks(fs.readFileSync(path.join(dir, 'floorplan', file), 'utf8')).map((b) => b.body).find((s) => s.startsWith('window.FLOORPLAN = '));
      return { data, g: JSON.parse(data.slice('window.FLOORPLAN = '.length, -1)) };
    };
    const { data, g } = page('artifact.html');
    assert.equal(g.delta.altitude, 'module', 'what the change did is still there');
    assert.deepEqual([g.plans, g.delta.plan, g.delta.unplanned, g.delta.untouched], [undefined, undefined, undefined, undefined]);
    assert.ok(!data.includes('Charge late fees'));
    const own = page('index.html').g;
    assert.ok(own.plans.length && own.delta.plan && own.delta.unplanned && own.delta.untouched);
  });
});

test('withoutPlans: one function for every copy to share, which leaves the graph it was given alone', () => {
  const graph = { nodes: [], plans: [{ id: 'demo' }], delta: { altitude: 'code', plan: { id: 'demo' }, unplanned: [], untouched: [] } };
  const before = structuredClone(graph);
  assert.deepEqual(withoutPlans(graph), { nodes: [], delta: { altitude: 'code' } });
  assert.deepEqual(graph, before);
  assert.deepEqual(withoutPlans({ nodes: [] }), { nodes: [] }, 'a map with neither gets no new keys');
});

test('readPlans reads a folder that is not there as no plans', () => {
  assert.deepEqual(readPlans(path.join(root, 'floorplan')), { plans: [], warnings: [] });
});

/** withPlans, for a body that waits. */
async function withPlansAsync(plans, body) {
  const dir = makeProject(FILES, { arch: ARCH });
  try {
    for (const [slug, p] of Object.entries(plans)) writeJson(planFile(dir, slug), p);
    run('scan.mjs', dir);
    await body(dir, build(dir));
  } finally { cleanup(dir); }
}
